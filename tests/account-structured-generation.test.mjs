import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { validateManifest } from "../src/section.mjs";

// #69 section-based generation on the signed-in account path. Mocked provider
// and ledger only; no inference. Fixture copied from account-generation-http.
const origin = "https://studio.example";
const accountId = "10000000-0000-4000-8000-000000000001";
const accountRef = "w1_" + "A".repeat(43);
const operationId = "20000000-0000-4000-8000-000000000001";
const cookie = "__Host-liveward_session=" + "A".repeat(43);
const html =
  "<!doctype html><html><head><title>Studio</title></head><body><main><h1>Private studio</h1></main></body></html>";

function request({
  data = { prompt: "Create a private studio" },
  raw,
  stream = false,
  extra = {},
  url = origin + "/api/generate",
} = {}) {
  return new Request(url, {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      "X-Liveward-Operation": operationId,
      "X-Liveward-Account-Ref": accountRef,
      Cookie: cookie,
      Accept: stream ? "application/x-ndjson" : "application/json",
      ...extra,
    },
    body: raw ?? JSON.stringify(data),
  });
}

function fixture({ reply = html, structuredGeneration } = {}) {
  const calls = [];
  const seen = new Map();
  const ledger = {
    async reserve(ctx) {
      calls.push(["reserve", ctx]);
      if (seen.has(ctx.operationId))
        return { status: seen.get(ctx.operationId) === ctx.fingerprint ? "replay" : "conflict" };
      seen.set(ctx.operationId, ctx.fingerprint);
      return { ...ctx, accountId, day: "2026-12-21", status: "reserved" };
    },
    async claim(ctx) {
      calls.push(["claim", ctx]);
      return { ...ctx, status: "claimed" };
    },
    async finish(ctx) {
      calls.push(["finish", ctx]);
      return { ...ctx, status: "settled" };
    },
  };
  const provider = {
    async run(id, options) {
      calls.push(["provider", { id, options }]);
      return {
        choices: [{ finish_reason: "stop", message: { content: reply } }],
        usage: { prompt_tokens: 200, completion_tokens: 100 },
      };
    },
  };
  const deliveryDb = {
    withSession(mode) {
      assert.equal(mode, "first-primary");
      return {
        prepare() {
          return {
            bind(session_digest, account_id) {
              return {
                all: async () => ({
                  success: true,
                  results: [{ session_digest, account_id, expires_at: Date.now() + 60000 }],
                }),
              };
            },
          };
        },
      };
    },
  };
  const accountBinding = {
    async authorize(raw, ref) {
      assert.equal(raw, cookie);
      return ref === accountRef
        ? {
            status: "authenticated",
            accountId,
            accountRef,
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }
        : { status: "session_changed" };
    },
  };
  const options = {
    mode: "test",
    studioOrigin: origin,
    ledger,
    provider,
    deliveryDb,
    accountBinding,
    ...(structuredGeneration === undefined ? {} : { structuredGeneration }),
  };
  return { calls, ledger, provider, options, handle: createAccountGenerationHttp(options) };
}

async function terminal(res) {
  if (res.headers.get("Content-Type").startsWith("application/x-ndjson")) {
    const lines = (await res.text()).trim().split("\n");
    assert.equal(lines.length, 1);
    const event = JSON.parse(lines[0]);
    assert.equal(event.type, "result");
    return { status: event.status, data: event.data };
  }
  return { status: res.status, data: await res.json() };
}

const sectionReply = JSON.stringify({
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: {
        title: "Corner Cafe",
        body: "Small-batch coffee and pastries.",
        ctaLabel: "Visit us",
        ctaTarget: "contact",
      },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso, croissants, soup." } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "Stop by any morning." } },
  ],
});
const structuredBody = { prompt: "Create a corner cafe site", structured: true };
const names = (f) => f.calls.map(([name]) => name);

test("switch off: a structured opt-in is refused before quota or provider", async () => {
  for (const structuredGeneration of [undefined, false, "on", 1]) {
    const f = fixture({ reply: sectionReply, structuredGeneration });
    const result = await terminal(await f.handle(request({ data: structuredBody })));
    assert.deepEqual([result.status, result.data], [400, { status: "invalid_input" }]);
    assert.deepEqual(names(f), []);
  }
});

test("switch on without the opt-in keeps the HTML path and its exact fingerprint", async () => {
  const off = fixture();
  const on = fixture({ structuredGeneration: true });
  const a = await terminal(await off.handle(request()));
  const b = await terminal(await on.handle(request()));
  assert.deepEqual(a, b);
  assert.equal(b.data.revision, undefined);
  assert.equal(off.calls[0][1].fingerprint, on.calls[0][1].fingerprint);
  assert.deepEqual(off.calls[2][1].options.messages, on.calls[2][1].options.messages);
});

test("switch on plus opt-in: one provider call returns rendered sections and the exact revision", async () => {
  for (const stream of [false, true]) {
    const f = fixture({ reply: sectionReply, structuredGeneration: true });
    const result = await terminal(await f.handle(request({ data: structuredBody, stream })));
    assert.equal(result.status, 200);
    assert.equal(result.data.status, "completed");
    assert.deepEqual(Object.keys(result.data).sort(), ["html", "revision", "status"]);
    assert.deepEqual(names(f), ["reserve", "claim", "provider", "finish"]);
    const [, reservation] = f.calls[0];
    assert.equal(reservation.kind, "generate");
    const [, provider] = f.calls[2];
    assert.match(provider.options.messages[0].content, /Return only one JSON object/);
    assert.match(provider.options.messages[1].content, /corner cafe/);
    assert.equal(f.calls[3][1].terminal, "completed");
    const { revision } = result.data;
    assert.equal(revision.id, "draft");
    validateManifest(revision);
    assert.deepEqual(
      revision.sections.map((s) => s.id),
      ["hero", "menu", "contact"],
    );
    assert.match(result.data.html, /^<!doctype html>/i);
    assert.match(result.data.html, /Corner Cafe/);
    assert.doesNotMatch(result.data.html, /<script/i);
  }
});

test("a structured fingerprint differs from the same prompt on the HTML path", async () => {
  const htmlRun = fixture({ structuredGeneration: true });
  const sectionRun = fixture({ reply: sectionReply, structuredGeneration: true });
  await htmlRun.handle(request({ data: { prompt: structuredBody.prompt } }));
  await sectionRun.handle(request({ data: structuredBody }));
  assert.notEqual(htmlRun.calls[0][1].fingerprint, sectionRun.calls[0][1].fingerprint);
});

test("refine, catalog picks and non-boolean opt-ins are refused, not silently changed", async () => {
  for (const data of [
    { ...structuredBody, html },
    { ...structuredBody, libraryFeatures: [{ id: "x" }] },
    { ...structuredBody, libraryFeatures: ["contact-form-form"] },
    { ...structuredBody, libraryFeatures: ["menu-list", "newsletter-signup"] },
    { ...structuredBody, structured: false },
    { ...structuredBody, structured: "true" },
    { ...structuredBody, structured: 1 },
  ]) {
    const f = fixture({ reply: sectionReply, structuredGeneration: true });
    const result = await terminal(await f.handle(request({ data })));
    assert.deepEqual([result.status, result.data], [400, { status: "invalid_input" }]);
    assert.deepEqual(names(f), []);
  }
});

test("an unusable section reply is a counted failure after exactly one provider call", async () => {
  for (const reply of [
    html,
    "not json",
    JSON.stringify({ sections: [] }),
    JSON.stringify({ sections: JSON.parse(sectionReply).sections, extra: 1 }),
    sectionReply.replace('"ctaTarget":"contact"', '"ctaTarget":"hero"'),
    sectionReply.replace("Menu", "<b>Menu</b>"),
  ]) {
    const f = fixture({ reply, structuredGeneration: true });
    const result = await terminal(await f.handle(request({ data: structuredBody })));
    assert.equal(result.data.status, "failed_counted", reply.slice(0, 40));
    assert.deepEqual(names(f), ["reserve", "claim", "provider", "finish"]);
    assert.equal(f.calls[3][1].terminal, "failed_counted");
    assert.equal(result.data.html, undefined);
  }
});

test("invented addresses and hours in section copy are replaced, the user's own facts kept", async () => {
  const reply = JSON.stringify({
    sections: [
      {
        id: "hero",
        kind: "hero",
        fields: {
          title: "Corner Cafe",
          body: "Open daily 7am to 9pm at 42 Elm Street.",
          ctaLabel: "Visit",
          ctaTarget: "contact",
        },
      },
      { id: "menu", kind: "menu", fields: { title: "Menu", body: "Coffee and cake." } },
      { id: "contact", kind: "contact", fields: { title: "Find us", body: "Call 555-0100." } },
    ],
  });
  const f = fixture({ reply, structuredGeneration: true });
  const result = await terminal(await f.handle(request({ data: structuredBody })));
  assert.equal(result.data.status, "completed");
  const text = JSON.stringify(result.data.revision);
  assert.doesNotMatch(text, /42 Elm Street|7am to 9pm|555-0100/);
  assert.equal(result.data.revision.sections[0].fields.ctaTarget, "contact");
});

test("renderer marker text that repair would splice fails closed as a counted failure", async () => {
  const reply = JSON.parse(sectionReply);
  reply.sections[1].fields.body = "liveward-asset:landscape";
  const f = fixture({ reply: JSON.stringify(reply), structuredGeneration: true });
  const result = await terminal(await f.handle(request({ data: structuredBody })));
  assert.equal(result.data.status, "failed_counted");
  assert.deepEqual(names(f), ["reserve", "claim", "provider", "finish"]);
  assert.equal(result.data.html, undefined);
});

// #69: Inspiration picks that map to sections keep section-based Create.
test("structured Create with sectionable catalog picks names each as a section", async () => {
  const f = fixture({ reply: sectionReply, structuredGeneration: true });
  const result = await terminal(
    await f.handle(
      request({
        data: { ...structuredBody, libraryFeatures: ["reviews-quotes", "hours-map-hours"] },
      }),
    ),
  );
  assert.equal(result.data.status, "completed");
  assert.ok(result.data.revision);
  const system = f.calls[2][1].options.messages[0].content;
  assert.match(system, /Return only one JSON object/);
  assert.match(system, /picked features from Liveward's catalog/);
  assert.match(system, /customer reviews/);
  assert.match(system, /opening hours/);
});
