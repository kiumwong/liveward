import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.mjs";
import {
  changesFromReply,
  refineMessages,
  sectionRefineEnabled,
  validRefineRequest,
} from "../src/section-refine.mjs";

const secret = "a".repeat(40);
const revision = () => ({
  sectionContractVersion: 1,
  id: "rev-1",
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});
const ON = { SECTION_GENERATION: "on", SECTION_REFINE: "on" };
// Reservation calls are counted in `calls`; action claims (single-use
// "!section-action:<id>" rows) in `claims`.
function quotaDb(count = 1) {
  const calls = [];
  const claims = [];
  const used = new Set();
  return {
    calls,
    claims,
    released: [],
    setCount(next) {
      count = next;
    },
    prepare(sql) {
      if (sql.startsWith("DELETE FROM generation_quota"))
        return {
          bind: (key) => ({
            run: async () => {
              this.released.push(key);
              used.delete(key);
              return { success: true };
            },
          }),
        };
      if (sql.includes("DO NOTHING RETURNING count"))
        return {
          bind(key) {
            claims.push(key);
            return {
              all: async () => {
                const fresh = !used.has(key);
                used.add(key);
                return { success: true, results: fresh ? [{ count: 1 }] : [] };
              },
            };
          },
        };
      calls.push(sql);
      return {
        bind(day, key, neurons) {
          return {
            all: async () => ({
              success: true,
              results:
                count === null
                  ? []
                  : [
                      { day, count },
                      { day: key, count: neurons },
                    ],
            }),
          };
        },
      };
    },
  };
}
function ai(content, seen = [], finish = "stop") {
  return {
    run: async (id, options) => {
      seen.push({ id, options });
      return { choices: [{ message: { content }, finish_reason: finish }], usage: {} };
    },
  };
}
const refine = (body, env) =>
  worker.fetch(
    new Request("https://liveward.example/api/sections/refine", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
const body = (extra = {}) => ({
  revision: revision(),
  sectionId: "menu",
  instruction: "Make it warmer",
  actionId: crypto.randomUUID(),
  ...extra,
});

test("refinement needs both switches", () => {
  assert.equal(sectionRefineEnabled({}), false);
  assert.equal(sectionRefineEnabled({ SECTION_GENERATION: "on" }), false);
  assert.equal(sectionRefineEnabled({ SECTION_REFINE: "on" }), false);
  assert.equal(sectionRefineEnabled({ SECTION_GENERATION: "on", SECTION_REFINE: "yes" }), false);
  assert.equal(sectionRefineEnabled(ON), true);
});

test("the model sees only the selected section, its allowed keys and the instruction", () => {
  const messages = refineMessages(revision(), "hero", "Shorter");
  assert.match(
    messages[0].content,
    /Allowed keys for this hero section: title, body, ctaLabel, ctaTarget/,
  );
  // Only other sections are valid destinations (LW123 ChatGPT / Muse CTA P2).
  assert.match(messages[0].content, /ctaTarget must be one of: menu, contact\./);
  const alone = revision();
  alone.sections = alone.sections.slice(0, 1);
  const solo = refineMessages(alone, "hero", "Shorter")[0].content;
  assert.match(solo, /Allowed keys for this hero section: title, body, ctaLabel\./);
  assert.doesNotMatch(solo, /ctaTarget/, "no target offered without a destination");
  const user = JSON.parse(messages[1].content);
  assert.deepEqual(Object.keys(user), ["section", "instruction"]);
  assert.equal(user.section.id, "hero");
  assert.doesNotMatch(messages[1].content, /Espresso|1 Main St/, "other sections' text not sent");
  assert.doesNotMatch(refineMessages(revision(), "menu", "x")[0].content, /ctaTarget/);
});

test("only an exact patch of allowed string fields is accepted", () => {
  assert.deepEqual(changesFromReply('{"title":"Our menu"}', "menu"), { title: "Our menu" });
  assert.deepEqual(changesFromReply('```json\n{"body":"Tea"}\n```', "menu"), { body: "Tea" });
  for (const bad of [
    'Sure! {"title":"x"}',
    '{"ctaLabel":"Go"}',
    '{"title":1}',
    '{"title":"x","id":"evil"}',
    "{}",
    "[]",
    "null",
    "x".repeat(9000),
    undefined,
  ])
    assert.equal(changesFromReply(bad, "menu"), null, String(bad).slice(0, 30));
  assert.equal(changesFromReply('{"__proto__":{"title":"x"}}', "menu"), null);
});

test("request validation", () => {
  assert.equal(validRefineRequest(body()), true);
  assert.equal(validRefineRequest(body({ instruction: "  " })), false);
  assert.equal(validRefineRequest(body({ instruction: "x".repeat(501) })), false);
  assert.equal(validRefineRequest(body({ sectionId: "nope" })), false);
  assert.equal(validRefineRequest(body({ revision: { id: "rev-1" } })), false);
  assert.equal(validRefineRequest(null), false);
  assert.equal(validRefineRequest(body({ actionId: undefined })), false, "action id required");
  assert.equal(validRefineRequest(body({ actionId: "not-a-uuid" })), false);
});

test("one user action is charged and dispatched at most once (Dot, #69)", async () => {
  const seen = [];
  const DB = quotaDb(3);
  const same = body();
  const first = await refine(same, { AI: ai('{"title":"Our warm menu"}', seen), DB, ...ON });
  assert.equal(first.status, 200);
  const again = await refine(same, { AI: ai('{"title":"Our warm menu"}', seen), DB, ...ON });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, "duplicate_action");
  assert.equal(seen.length, 1, "no second inference");
  assert.equal(DB.calls.length, 1, "no second reservation");
  assert.deepEqual(DB.claims, [
    "!section-action:" + same.actionId,
    "!section-action:" + same.actionId,
  ]);
  // A new click (new id) is a new action.
  const next = await refine(body(), { AI: ai('{"title":"Warmer still"}', seen), DB, ...ON });
  assert.equal(next.status, 200);
  assert.equal(seen.length, 2);
  // An unreadable ledger fails closed: no reservation, no inference.
  const broken = {
    calls: [],
    prepare: () => ({ bind: () => ({ all: async () => ({ success: false }) }) }),
  };
  const closed = await refine(body(), { AI: ai("{}", seen), DB: broken, ...ON });
  assert.equal(closed.status, 503);
  const closedBody = await closed.json();
  assert.equal(closedBody.code, "action_unavailable");
  assert.match(closedBody.error, /not charged/);
  assert.equal(seen.length, 2);
  // A throwing ledger also fails closed.
  const throwing = {
    prepare: () => ({
      bind: () => ({
        all: async () => {
          throw Error("D1 down");
        },
      }),
    }),
  };
  const thrown = await refine(body(), { AI: ai("{}", seen), DB: throwing, ...ON });
  assert.equal(thrown.status, 503);
  assert.equal(seen.length, 2);
});

test("a cap-refused rewrite releases its claim, so the same id can be retried (Muse #123 P1)", async () => {
  const seen = [];
  const full = quotaDb(null);
  const same = body();
  const refused = await refine(same, { AI: ai('{"title":"Warm"}', seen), DB: full, ...ON });
  assert.equal(refused.status, 429);
  assert.deepEqual(full.released, ["!section-action:" + same.actionId]);
  assert.equal(seen.length, 0);
  // Same ledger, cap now has room: the same id is honoured, not a duplicate.
  full.setCount(3);
  const retry = await refine(same, { AI: ai('{"title":"Warm"}', seen), DB: full, ...ON });
  assert.equal(retry.status, 200);
  assert.equal(seen.length, 1);
  // A successful action keeps its claim: a third send is a duplicate.
  assert.equal(full.released.length, 1);
  const third = await refine(same, { AI: ai('{"title":"Warm"}', seen), DB: full, ...ON });
  assert.equal(third.status, 409);
  assert.equal(seen.length, 1);
});

test("a missing or malformed actionId names the problem", async () => {
  for (const actionId of [undefined, "x", crypto.randomUUID().toUpperCase()]) {
    const r = await refine(body({ actionId }), { AI: ai("{}"), DB: quotaDb(), ...ON });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, "invalid_action");
  }
});

test("off by default: 404 and no inference or quota", async () => {
  const seen = [];
  const DB = quotaDb();
  for (const env of [{}, { SECTION_GENERATION: "on" }]) {
    const r = await refine(body(), { AI: ai("{}", seen), DB, ...env });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).code, "refine_off");
  }
  assert.equal(seen.length, 0);
  assert.equal(DB.calls.length, 0);
});

test("a valid patch is charged first, rendered and returned as a preview", async () => {
  const seen = [];
  const DB = quotaDb(3);
  const r = await refine(body(), { AI: ai('{"title":"Our warm menu"}', seen), DB, ...ON });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(seen.length, 1, "one inference");
  assert.equal(DB.calls.length, 1, "quota reserved once");
  assert.match(data.revision.id, /^rev-[0-9a-f-]{36}$/);
  assert.equal(data.revision.sections[1].fields.title, "Our warm menu");
  assert.deepEqual(data.revision.sections[0], revision().sections[0]);
  assert.deepEqual(data.changes, ["title"]);
  assert.match(data.html, /Our warm menu/);
  assert.equal(data.attemptsRemaining, 22);
});

test("no quota means no inference", async () => {
  const seen = [];
  const r = await refine(body(), { AI: ai("{}", seen), DB: quotaDb(null), ...ON });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).code, "pilot_limit");
  assert.equal(seen.length, 0);
});

test("unusable or unsafe model output fails typed; the charge stays", async () => {
  for (const [reply, finish, status, code] of [
    ["Here you go", "stop", 502, "section_output"],
    ['{"title":"<script>x</script>"}', "stop", 502, "section_output"],
    ['{"title":"x".repeat}', "stop", 502, "section_output"],
    ['{"ctaLabel":"Go"}', "stop", 502, "section_output"],
    ['{"title":"x"}', "length", 502, "truncated"],
    ['{"title":"x"}', "content_filter", 422, "model_refusal"],
  ]) {
    const DB = quotaDb();
    const r = await refine(body(), { AI: ai(reply, [], finish), DB, ...ON });
    assert.equal(r.status, status, reply);
    const data = await r.json();
    assert.equal(data.code, code, reply);
    assert.equal(DB.calls.length, 1, "charged before dispatch");
    assert.doesNotMatch(JSON.stringify(data), /script|Espresso/);
  }
  // An allowed target yields an applyable preview.
  const ok = await refine(body({ sectionId: "hero" }), {
    AI: ai('{"ctaTarget":"menu"}'),
    DB: quotaDb(),
    ...ON,
  });
  assert.equal(ok.status, 200);
  const preview = await ok.json();
  assert.deepEqual(preview.changes, ["ctaTarget"]);
  assert.equal(preview.revision.sections[0].fields.ctaTarget, "menu");
  // The server still rejects a section pointing at itself.
  const self = await refine(body({ sectionId: "hero" }), {
    AI: ai('{"ctaTarget":"hero"}'),
    DB: quotaDb(),
    ...ON,
  });
  assert.equal(self.status, 502);
  // A CTA target outside the page fails the contract check.
  const r = await refine(body({ sectionId: "hero" }), {
    AI: ai('{"ctaTarget":"elsewhere"}'),
    DB: quotaDb(),
    ...ON,
  });
  assert.equal(r.status, 502);
});

test("bad requests are refused before any charge", async () => {
  const DB = quotaDb();
  const seen = [];
  const r = await refine(body({ instruction: "" }), { AI: ai("{}", seen), DB, ...ON });
  assert.equal(r.status, 400);
  assert.equal(DB.calls.length, 0);
  assert.equal(seen.length, 0);
});

test("health reports refinement as a boolean only", async () => {
  const h = (env) =>
    worker
      .fetch(new Request("https://liveward.example/api/health"), { PILOT_TOKEN: secret, ...env })
      .then((r) => r.json());
  assert.equal((await h({})).sectionRefine, false);
  assert.equal((await h(ON)).sectionRefine, true);
});

test("a reply that repeats current text is a typed no-change; only real changes are kept", async () => {
  let DB = quotaDb();
  let r = await refine(body(), { AI: ai('{"title":"Menu","body":"Espresso"}'), DB, ...ON });
  assert.equal(r.status, 422);
  assert.equal((await r.json()).code, "no_change");
  assert.equal(DB.calls.length, 1, "the completed inference stays charged");
  DB = quotaDb();
  r = await refine(body(), { AI: ai('{"title":"Menu","body":"Espresso and tea"}'), DB, ...ON });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.deepEqual(data.changes, ["body"]);
  assert.equal(data.revision.sections[1].fields.title, "Menu");
  assert.equal(data.revision.sections[1].fields.body, "Espresso and tea");
});

test("rewrite applies the Gemma reply contract", async () => {
  const run = (result) =>
    refine(body(), {
      AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
      AI: { run: async () => result },
      DB: quotaDb(),
      ...ON,
    });
  const content = '{"title":"Our menu"}';
  let r = await run({ choices: [{ message: { content }, finish_reason: "stop" }] });
  assert.equal((await r.json()).code, "usage_unknown");
  const usage = { prompt_tokens: 10, completion_tokens: 10 };
  r = await run({ choices: [{ message: { content }, finish_reason: "odd" }], usage });
  assert.equal((await r.json()).code, "provider_contract");
  r = await run({ choices: [{ message: { content }, finish_reason: "stop" }], usage });
  assert.equal(r.status, 200);
});

test("a rewrite gets the invented-fact guard; facts already on the page or in the instruction are kept", async () => {
  const invented = await refine(body({ sectionId: "contact", instruction: "Add our hours" }), {
    AI: ai('{"body":"1 Main St. Open Mon-Fri 7am-6pm. Call (555) 010-4477."}'),
    DB: quotaDb(3),
    ...ON,
  });
  assert.equal(invented.status, 200);
  const data = await invented.json();
  const text = data.revision.sections[2].fields.body;
  assert.match(text, /1 Main St/, "the address already on the page stays");
  assert.doesNotMatch(text, /7am|6pm|010-4477/);
  assert.match(text, /add yours/);
  assert.ok(data.quality.facts.times + data.quality.facts.claims >= 1);
  assert.ok(data.quality.facts.contact >= 1);

  const given = await refine(
    body({ sectionId: "contact", instruction: "Add our phone 212-555-0199" }),
    { AI: ai('{"body":"1 Main St. Call 212-555-0199."}'), DB: quotaDb(3), ...ON },
  );
  const kept = await given.json();
  assert.equal(kept.revision.sections[2].fields.body, "1 Main St. Call 212-555-0199.");
  assert.equal(kept.quality.facts, undefined);
});
