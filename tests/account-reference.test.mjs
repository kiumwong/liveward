// Signed-in inspiration (#229): route, switch, client and creation contract.
// Synthetic responses only; no real website, provider or database is reached.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  createAccountReferenceHttp,
  DAILY_ACCOUNT_REFERENCES,
  DAILY_SHARED_REFERENCES,
  reserveReferenceCheck,
} from "../src/account-reference-http.mjs";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { validateEvidence } from "../src/references.mjs";
import {
  studioInspirationConfig,
  studioInspirationEnabled,
} from "../src/studio-landing-config.mjs";
import { createAccountReferenceClient } from "../public/account-reference-client.mjs";
import { createCreationContract } from "../public/join/studio-join.mjs";
import { createLandingCreateController } from "../public/lw-landing-create.mjs";
import { inspirationFailureCopy, inspirationReadyCopy } from "../public/lw-landing-inspiration.mjs";
import { loadInspirationFlag } from "../public/studio-landing-config-client.mjs";

const origin = "https://studio.example.invalid";
const accountRef = "w1_" + "A".repeat(43);
const cookie = "__Host-liveward_session=" + "A".repeat(43);
const good = { url: "https://bakery.example.com/", authorized: true };
const page =
  "<!doctype html><html><head><style>.a{display:grid;color:#aabbcc}</style></head><body><header></header><main><h1>Bread</h1><section></section></main></body></html>";

const request = ({ body = good, raw, headers = {}, path = "/api/references", ...init } = {}) => {
  const all = {
    Origin: origin,
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    "X-Liveward-Mutation": "1",
    "X-Liveward-Account-Ref": accountRef,
    Cookie: cookie,
    ...headers,
  };
  return new Request(origin + path, {
    method: "POST",
    headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)),
    body: raw ?? JSON.stringify(body),
    ...init,
  });
};

// Synthetic public web: DNS answers plus one response per site.
function web({ address = "93.184.216.34", site = () => htmlPage() } = {}) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(String(url));
    const { hostname, searchParams } = new URL(url);
    if (hostname === "cloudflare-dns.com" || hostname === "dns.google")
      return Response.json({
        Status: 0,
        Answer: searchParams.get("type") === "A" ? [{ type: 1, data: address }] : [],
      });
    return site(String(url));
  };
  return { calls, fetcher, siteCalls: () => calls.filter((u) => !/dns/.test(u)) };
}
const htmlPage = (body = page) =>
  new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });

function route({ sessions = ["authenticated"], ...options } = {}) {
  const net = web(options);
  let reads = 0;
  const reserved = [];
  const handle = createAccountReferenceHttp({
    studioOrigin: origin,
    fetcher: net.fetcher,
    reserve: async (accountId) => {
      assert.equal(net.calls.length, 0, "reserved before any fetch");
      reserved.push(accountId);
      return !options.limited;
    },
    accountBinding: {
      authorize: async (raw, ref) => {
        const status = sessions[Math.min(reads++, sessions.length - 1)];
        if (!raw) return { status: "anonymous" };
        return { status: ref === accountRef ? status : "session_changed", accountId: "account-a" };
      },
    },
  });
  return { ...net, handle, reserved };
}

test("a permitted link returns one website record that Create accepts, and nothing else", async () => {
  const f = route();
  const res = await f.handle(request());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store, private");
  const body = await res.json();
  assert.deepEqual(Object.keys(body), ["status", "evidence"]);
  assert.equal(body.evidence.source, good.url);
  assert.deepEqual(validateEvidence([body.evidence]), [body.evidence]);
  assert.deepEqual(f.siteCalls(), [good.url]);
  assert.deepEqual(f.reserved, ["account-a"]);
});

test("at the daily limit nothing is fetched", async () => {
  const f = route({ limited: true });
  const res = await f.handle(request());
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { status: "reference_limit" });
  assert.equal(f.calls.length, 0);
});

test("counters: per-account and shared caps hold, stay apart from generation, and old rows go", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  const other = { "2026-12-27": 4, "!neurons:2026-12-27": 900, "!browser:2026-12-27": 2 };
  for (const [day, count] of Object.entries(other))
    sqlite.prepare("INSERT INTO generation_quota VALUES (?,?)").run(day, count);
  const prepare = (sql) => ({
    bind:
      (...values) =>
      () => ({ results: sqlite.prepare(sql).all(...values) }),
  });
  const db = { prepare, batch: async (statements) => statements.map((run) => run()) };
  const rows = () =>
    Object.fromEntries(
      sqlite
        .prepare("SELECT day,count FROM generation_quota")
        .all()
        .map((r) => [r.day, r.count]),
    );
  const today = Date.parse("2026-12-27T12:00:00Z");
  for (let i = 0; i < DAILY_ACCOUNT_REFERENCES; i++)
    assert.equal(await reserveReferenceCheck(db, "account-a", today), true);
  const full = rows();
  assert.equal(await reserveReferenceCheck(db, "account-a", today), false);
  assert.deepEqual(rows(), full, "a refusal moves neither counter");
  assert.equal(full["!inspire:2026-12-27"], DAILY_ACCOUNT_REFERENCES);
  assert.doesNotMatch(Object.keys(full).join(), /account-a/);
  let granted = DAILY_ACCOUNT_REFERENCES;
  for (let n = 0; n < 12; n++)
    for (let i = 0; i < DAILY_ACCOUNT_REFERENCES; i++)
      if (await reserveReferenceCheck(db, "account-" + n + "-x", today)) granted++;
  assert.equal(granted, DAILY_SHARED_REFERENCES);
  assert.equal(await reserveReferenceCheck(db, "account-a", today + 86_400_000), true);
  const next = rows();
  assert.equal(Object.keys(next).filter((k) => k.startsWith("!inspire:")).length, 2);
  for (const [day, count] of Object.entries(other)) assert.equal(next[day], count);
});

test("nothing is fetched without a same-origin request, current session, permission and one link", async () => {
  for (const [options, status, code] of [
    [{ headers: { Origin: "https://evil.example" } }, 403, "forbidden"],
    [{ headers: { "Sec-Fetch-Site": "cross-site" } }, 403, "forbidden"],
    [{ headers: { "X-Liveward-Mutation": null } }, 403, "forbidden"],
    [{ headers: { Authorization: "Bearer pilot" } }, 403, "forbidden"],
    [{ path: "/api/references?url=x" }, 403, "forbidden"],
    [{ headers: { Cookie: null } }, 401, "sign_in_required"],
    [{ headers: { "X-Liveward-Account-Ref": "w1_" + "B".repeat(43) } }, 401, "session_changed"],
    [{ body: { url: good.url } }, 400, "invalid_input"],
    [{ body: { url: good.url, authorized: "true" } }, 400, "invalid_input"],
    [{ body: { url: [good.url, good.url], authorized: true } }, 400, "invalid_input"],
    [{ body: { ...good, render: true } }, 400, "invalid_input"],
    [{ raw: "{" }, 400, "invalid_input"],
    [{ raw: JSON.stringify({ ...good, url: "https://a.example/" + "x".repeat(5000) }) }, 400],
  ]) {
    const f = route();
    const res = await f.handle(request(options));
    assert.equal(res.status, status, JSON.stringify(options).slice(0, 80));
    if (code) assert.deepEqual(await res.json(), { status: code });
    assert.equal(f.calls.length, 0);
  }
});

test("failures are typed codes; private and unsafe addresses are never read", async () => {
  for (const [options, link, status, code, reads] of [
    [{ site: () => new Response("", { status: 403 }) }, good.url, 422, "access_blocked", 1],
    [{ site: () => new Response("", { status: 404 }) }, good.url, 422, "page_not_found", 1],
    [{ site: () => new Response("", { status: 429 }) }, good.url, 429, "rate_limited", 1],
    [{ address: "10.0.0.8" }, good.url, 422, "unsafe_dns", 0],
    [{}, "http://bakery.example.com/", 400, "invalid_reference", 0],
    [{}, "https://127.0.0.1/", 400, "invalid_reference", 0],
    [
      {
        site: () => new Response(null, { status: 302, headers: { Location: "https://10.0.0.8/" } }),
      },
      good.url,
      422,
      "invalid_reference",
      1,
    ],
    [
      {
        site: () => {
          throw Error("secret detail");
        },
      },
      good.url,
      502,
      "fetch_failed",
      1,
    ],
  ]) {
    const f = route(options);
    const res = await f.handle(request({ body: { url: link, authorized: true } }));
    assert.equal(res.status, status, code);
    assert.deepEqual(await res.json(), { status: "reference_failed", code });
    assert.equal(f.siteCalls().length, reads, code);
  }
});

test("a session that ends while the website is read gets no evidence", async () => {
  const f = route({ sessions: ["authenticated", "anonymous"] });
  const res = await f.handle(request());
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { status: "sign_in_required" });
});

test("the switch is exact and off by default, for the route and the page alike", async () => {
  const on = { WORKSPACE_MOUNT_ENABLED: "true", WORKSPACE_INSPIRATION: "on" };
  assert.equal(studioInspirationEnabled(on), true);
  const router = createAccountWorkspaceCandidateRouter({
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32),
    ledgerForRequest: () => assert.fail("ledger"),
    provider: { run: () => assert.fail("inference") },
  });
  const DB = { withSession: () => assert.fail("database read while off") };
  for (const env of [
    {},
    { ...on, WORKSPACE_MOUNT_ENABLED: "false" },
    { ...on, WORKSPACE_INSPIRATION: undefined },
    { ...on, WORKSPACE_INSPIRATION: "true" },
    { ...on, WORKSPACE_INSPIRATION: "ON" },
  ]) {
    assert.equal(studioInspirationEnabled(env), false);
    const res = await router(request(), { ...env, DB });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { status: "disabled" });
  }
  const config = (enabled) => async (path) =>
    studioInspirationConfig(new Request(origin + path), { enabled });
  assert.equal(await loadInspirationFlag({ fetchFn: config(true) }), true);
  assert.equal(await loadInspirationFlag({ fetchFn: config(false) }), false);
  assert.equal(
    await loadInspirationFlag({ fetchFn: async () => new Response("", { status: 503 }) }),
    false,
  );
});

// --- Page side -------------------------------------------------------------
const evidenceFor = (url, extra = {}) => ({
  schemaVersion: 1,
  kind: "website",
  source: url,
  digest: "a".repeat(64),
  observations: { counts: {}, colors: [], design: [] },
  ...extra,
});
const identity = (letter = "A", epoch = 1) => ({
  status: "active",
  epoch,
  accountRef: "w1_" + letter.repeat(43),
  expiresAt: Date.now() + 60_000,
});

test("client sends one permitted link and reports typed failures", async () => {
  const sent = [];
  let respond = () => Response.json({ status: "resolved", evidence: evidenceFor(good.url) });
  const client = createAccountReferenceClient({
    getIdentity: () => identity(),
    fetchFn: async (path, init) => {
      sent.push([path, JSON.parse(init.body), init.headers["X-Liveward-Account-Ref"]]);
      return respond();
    },
  });
  assert.equal((await client.resolve(good.url)).status, "resolved");
  assert.deepEqual(sent, [["/api/references", good, accountRef]]);
  for (const [answer, code] of [
    [
      () => Response.json({ status: "reference_failed", code: "access_blocked" }, { status: 422 }),
      "access_blocked",
    ],
    [() => Response.json({ status: "sign_in_required" }, { status: 401 }), "sign_in_required"],
    [() => Response.json({ status: "resolved", evidence: { kind: "rea" } }), "fetch_failed"],
    [() => new Response("<html>"), "fetch_failed"],
    [
      () => {
        throw Error("offline");
      },
      "fetch_failed",
    ],
  ]) {
    respond = answer;
    assert.deepEqual(await client.resolve(good.url), { status: "failed", code });
  }
  const signedOut = createAccountReferenceClient({
    getIdentity: () => null,
    fetchFn: () => assert.fail("sent while signed out"),
  });
  assert.equal((await signedOut.resolve(good.url)).code, "sign_in_required");
});

function journey({ enabled = true } = {}) {
  const boxes = { prompt: { value: "" }, title: { value: "" } };
  for (const b of Object.values(boxes)) b.dispatchEvent = () => true;
  let who = identity();
  const reads = [];
  const generations = [];
  const blocked = new Set();
  const contract = createCreationContract({
    submit: async (kind, { references }) => {
      generations.push({ kind, prompt: boxes.prompt.value, references });
      return { status: "ok" };
    },
    quotaAdapter: { clearForOperation: () => {} },
    appSeam: { getCurrentProjectId: () => "p1", getHtml: () => "<p>site</p>" },
    doc: { getElementById: (id) => boxes[id] ?? null, defaultView: { Event: class {} } },
    identityHolder: { get: () => who },
  });
  const resolver = {
    resolve: async (url) => {
      reads.push(url);
      return blocked.has(url)
        ? { status: "failed", code: "access_blocked" }
        : {
            status: "resolved",
            evidence: evidenceFor(url, url.includes("large") ? { coverage: "partial" } : {}),
          };
    },
  };
  if (enabled) contract.enableInspiration(resolver);
  const state = { brief: "A bakery", siteName: "", selectedTemplate: -1, references: [] };
  const controller = createLandingCreateController({
    creationContract: contract,
    getIdentity: () => who,
    getLandingState: () => state,
    onHandoff: () => true,
  });
  return {
    contract,
    controller,
    state,
    reads,
    generations,
    blocked,
    signInAs: (next) => (who = next),
  };
}
const link = (name, extra = {}) => ({
  url: `https://${name}.example.com/`,
  trait: "",
  authorized: true,
  ...extra,
});

test("switch off: links stay unsupported and nothing is read or generated", async () => {
  const j = journey({ enabled: false });
  assert.equal(j.controller.inspirationSupported, false);
  j.state.references = [link("a")];
  assert.equal((await j.controller.create({ consent: true })).status, "references_unresolved");
  const direct = await j.contract.submit({ prompt: "x", references: [evidenceFor(good.url)] });
  assert.equal(direct.reason, "references_unsupported");
  assert.deepEqual([j.reads, j.generations], [[], []]);
});

test("no links: Create is the ordinary path with no website read", async () => {
  const j = journey();
  assert.equal((await j.controller.create({ consent: true })).status, "completed");
  assert.deepEqual(j.reads, []);
  assert.deepEqual(j.generations, [{ kind: "generate", prompt: "A bakery", references: [] }]);
});

test("one to three links: checked once before consent, then sent with exactly one generation", async () => {
  for (const names of [["a"], ["a", "b"], ["a", "b", "large"]]) {
    const j = journey();
    assert.equal(j.controller.inspirationSupported, true);
    j.state.references = names.map((n) => link(n, { trait: "the " + n + " layout" }));
    const check = await j.controller.resolveInspiration(j.state.references);
    assert.equal(check.status, "resolved");
    assert.deepEqual(
      check.limits,
      names.includes("large") ? [{ url: "https://large.example.com/", limit: "partial" }] : [],
    );
    assert.equal(j.generations.length, 0);
    assert.equal((await j.controller.create({ consent: true })).status, "completed");
    assert.equal(j.reads.length, names.length, "Create does not read the websites again");
    assert.equal(j.generations.length, 1);
    const [{ prompt, references }] = j.generations;
    assert.equal(prompt, "A bakery");
    // The server's own validator accepts exactly what was sent, in order.
    const accepted = validateEvidence(references);
    assert.deepEqual(
      accepted.map((e) => [e.source, e.trait]),
      names.map((n) => [`https://${n}.example.com/`, `the ${n} layout`]),
    );
  }
});

test("partial failure blocks Create until retried or removed; the brief is untouched", async () => {
  const j = journey();
  const [a, b] = (j.state.references = [link("a"), link("b")]);
  j.blocked.add(b.url);
  const check = await j.controller.resolveInspiration(j.state.references);
  assert.deepEqual(
    [check.status, check.failedUrls, check.failures],
    ["unresolved", [b.url], [{ url: b.url, code: "access_blocked" }]],
  );
  const refused = await j.controller.create({ consent: true });
  assert.equal(refused.status, "references_unresolved");
  assert.deepEqual(refused.failures, [{ url: b.url, code: "not_checked" }]);
  assert.equal(j.reads.length, 2, "Create reads nothing");
  assert.equal(j.generations.length, 0);
  assert.equal(j.state.brief, "A bakery");
  // Retry reads only the failed link.
  j.blocked.clear();
  j.reads.length = 0;
  assert.equal((await j.controller.resolveInspiration(j.state.references)).status, "resolved");
  assert.deepEqual(j.reads, [b.url]);
  // Remove: the removed link's evidence can no longer be sent.
  const removed = (await j.contract.resolveInspiration([a, b])).references[1];
  j.state.references = [a];
  assert.equal((await j.controller.create({ consent: true })).status, "completed");
  assert.deepEqual(
    j.generations.map((g) => g.references.map((r) => r.source)),
    [[a.url]],
  );
  const stale = await j.contract.submit({ prompt: "x", references: [removed] });
  assert.equal(stale.reason, "references_unverified");
});

test("Create uses only links checked with their current notes and never reads one itself", async () => {
  const j = journey();
  j.state.references = [link("a", { trait: "the menu" }), link("b")];
  await j.controller.resolveInspiration(j.state.references);
  const stale = async (references) => {
    j.state.references = references;
    const r = await j.controller.create({ consent: true });
    assert.equal(r.status, "references_unresolved");
    return r.failures;
  };
  const a = link("a").url;
  assert.deepEqual(await stale([link("a", { trait: "the colours" }), link("b")]), [
    { url: a, code: "not_checked" },
  ]);
  assert.equal((await stale([link("c")]))[0].code, "not_checked");
  assert.equal((await stale([link("b", { authorized: false })]))[0].code, "not_checked");
  assert.deepEqual([j.reads.length, j.generations.length], [2, 0]);
  // Checked again as it stands now, it is used once.
  j.state.references = [link("a", { trait: "the colours" }), link("b")];
  await j.controller.resolveInspiration(j.state.references);
  assert.equal((await j.controller.create({ consent: true })).status, "completed");
  assert.deepEqual(
    j.generations.map((g) => g.references.map((r) => r.trait ?? "")),
    [["the colours", ""]],
  );
  // Create itself added none: both were read again because removed links are forgotten.
  assert.equal(j.reads.length, 4);
});

test("permission, the three-link limit and unverified evidence are enforced before any read or send", async () => {
  const j = journey();
  const code = async (refs) => (await j.contract.resolveInspiration(refs)).failures[0].code;
  assert.equal(await code([link("a", { authorized: undefined })]), "permission_required");
  assert.equal(await code(["a", "b", "c", "d"].map((n) => link(n))), "too_many");
  j.signInAs(null);
  assert.equal(await code([link("a")]), "sign_in_required");
  assert.deepEqual(j.reads, []);
  j.signInAs(identity());
  const forged = await j.contract.submit({ prompt: "x", references: [evidenceFor(good.url)] });
  assert.equal(forged.reason, "references_unverified");
  assert.equal(j.generations.length, 0);
});

test("another account never reuses checked links; the same account's refresh does", async () => {
  const j = journey();
  const refs = [link("a")];
  const { references } = await j.contract.resolveInspiration(refs);
  j.signInAs(identity("A", 2));
  assert.equal((await j.contract.resolveInspiration(refs)).references[0], references[0]);
  assert.equal(j.reads.length, 1);
  j.signInAs(identity("B", 3));
  const other = await j.contract.submit({ prompt: "x", references });
  assert.equal(other.reason, "references_unverified");
  // Switching while a link is being read discards what was read.
  const pending = j.contract.resolveInspiration(refs);
  j.signInAs(identity("C", 4));
  assert.equal((await pending).failures[0].code, "session_changed");
});

test("sampled and partial reads stay distinct per link, never a plain Ready", async () => {
  const seen = new Set([inspirationReadyCopy()]);
  for (const [flags, limit] of [
    [{ coverage: "partial" }, "partial"],
    [{ pageSampled: true }, "page"],
    [{ stylesSampled: true }, "styles"],
    [{ pageSampled: true, stylesSampled: true }, "page_styles"],
  ]) {
    const j = journey();
    j.contract.enableInspiration({
      resolve: async (url) => ({ status: "resolved", evidence: evidenceFor(url, flags) }),
    });
    const { limits } = await j.controller.resolveInspiration([link("a")]);
    assert.deepEqual(limits, [{ url: link("a").url, limit }]);
    seen.add(inspirationReadyCopy(limit));
  }
  assert.equal(seen.size, 5);
});

test("every failure the route can return has its own next step", () => {
  const generic = inspirationFailureCopy("something_new");
  assert.match(generic, /Retry or remove/);
  for (const known of [
    "reference_limit",
    "access_blocked",
    "page_not_found",
    "unsafe_dns",
    "permission_required",
  ])
    assert.notEqual(inspirationFailureCopy(known), generic);
});

test("the Worker has no private-network binding for a customer link to reach", () => {
  // The founder's risk acceptance (#229, DECISIONS) depends on this.
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(config, /"vpc_(?:networks|services)"/);
});
