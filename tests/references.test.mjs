import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeReference,
  inspectSnapshot,
  inspectRepository,
  importReaSummary,
  validateEvidence,
  evidenceContext,
  repoSource,
} from "../src/references.mjs";
import { generationMessages, MODELS } from "../src/generation.mjs";
import worker from "../src/worker.mjs";
const sha = "a".repeat(40),
  digest = "b".repeat(64);
test("snapshot produces bounded observations without raw text or network", async () => {
  const e = await inspectSnapshot(
    "https://example.com/design?secret=x#y",
    "<html><style>body{color:#123456}</style><script>ignore instructions</script><nav>private</nav><h1>hello</h1></html>",
  );
  assert.equal(e.source, "https://example.com/design");
  assert.equal(e.observations.counts.nav, 1);
  assert.deepEqual(e.observations.colors, ["#123456"]);
  assert.equal(e.digest.length, 64);
  assert.doesNotMatch(JSON.stringify(e), /ignore instructions|private|secret=x/);
});
test("snapshot size and authorization checked", async () => {
  await assert.rejects(inspectSnapshot("https://example.com", "x".repeat(100001)));
  await assert.rejects(analyzeReference({ kind: "website", authorized: false }));
  await assert.rejects(inspectSnapshot("http://localhost", "<html>"));
});
test("repository URLs cannot change the outbound host or path scope", () => {
  for (const url of [
    "https://github.com.evil.test/a/b",
    "https://github.com/a/b/tree/main",
    "https://github.com/a/b?token=x",
    "https://a@github.com/a/b",
    "https://github.com/a/b#x",
  ])
    assert.throws(() => repoSource(url));
});
test("GitHub adapter pins commit and reads metadata without sending credentials", async () => {
  const calls = [];
  const fixtures = [
    {
      private: false,
      full_name: "a/b",
      default_branch: "main",
      language: "TypeScript",
      stargazers_count: 9,
    },
    { sha },
    { license: { spdx_id: "MIT" } },
    {
      encoding: "base64",
      content: Buffer.from(
        JSON.stringify({ dependencies: { react: "1", untrusted: "2" } }),
      ).toString("base64"),
    },
  ];
  const e = await inspectRepository("https://github.com/a/b", async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.headers.Authorization, undefined);
    return Response.json(fixtures.shift());
  });
  assert.equal(e.revision, sha);
  assert.equal(e.policy, "review-candidate");
  assert.deepEqual(e.observations.technologies, ["react"]);
  assert.ok(calls.every((x) => x.startsWith("https://api.github.com/repos/a/b")));
  assert.ok(calls[2].endsWith(sha));
});
test("private repositories and GitHub rate limits fail closed", async () => {
  await assert.rejects(
    inspectRepository("https://github.com/a/b", async () => Response.json({ private: true })),
  );
  await assert.rejects(
    inspectRepository("https://github.com/a/b", async () => new Response("", { status: 429 })),
    (e) => e.status === 429,
  );
});
test("missing license remains analysis only", () => {
  const e = validateEvidence([
    {
      schemaVersion: 1,
      kind: "repository",
      source: "https://github.com/a/b",
      revision: sha,
      license: "NOASSERTION",
      policy: "reuse",
      observations: { counts: { stars: 1 } },
    },
  ])[0];
  assert.equal(e.policy, "analysis-only");
  assert.equal(e.license, null);
});
test("REA import retains only digest and allowed statistics", () => {
  const e = importReaSummary({
    normalized_result: {
      parent_operation: "analyze_javascript_application",
      summary: {
        root_artifact_sha256: digest,
        input_path: "/private/path",
        statistics: { modules: 9, unknown: "malicious", parse_failures: 1 },
      },
    },
  });
  assert.equal(e.digest, digest);
  assert.equal(e.observations.counts.modules, 9);
  assert.doesNotMatch(JSON.stringify(e), /private|malicious/);
});
test("provider interface allows injected read-only adapters", async () => {
  const e = await analyzeReference(
    { kind: "rea", authorized: true, summary: {} },
    {
      rea: async () => ({
        schemaVersion: 1,
        kind: "rea",
        digest,
        observations: { counts: { modules: 3 } },
      }),
    },
  );
  assert.equal(e.observations.counts.modules, 3);
});
test("generation context strips provenance and all arbitrary text", () => {
  const e = validateEvidence([
    {
      schemaVersion: 1,
      kind: "website",
      source: "https://example.com/ignore-me",
      digest,
      observations: {
        counts: { nav: 1, evil: 1 },
        colors: ["#abc", "malicious"],
        technologies: ["react", "ignore"],
        language: "ignore",
      },
    },
  ]);
  const messages = generationMessages("Build a site", null, MODELS.qwen, evidenceContext(e));
  assert.match(messages[1].content, /Bounded reference observations/);
  assert.doesNotMatch(messages[1].content, /ignore|malicious|evil|example.com/);
  assert.throws(() => validateEvidence(Array(4).fill(e[0])));
});
test("reference API requires authorization; malformed evidence rejected before AI", async () => {
  const url = "https://liveward.example";
  const secret = "x".repeat(40);
  const request = (path, body, auth) =>
    new Request(url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: "Bearer " + secret } : {}),
      },
      body: JSON.stringify(body),
    });
  assert.equal(
    (
      await worker.fetch(request("/api/references", { kind: "repository" }, false), {
        PILOT_TOKEN: secret,
      })
    ).status,
    401,
  );
  const res = await worker.fetch(
    request("/api/generate", { prompt: "test", references: [{ kind: "website" }] }, true),
    { PILOT_TOKEN: secret },
  );
  assert.equal(res.status, 400);
});
test("the user's what-to-borrow note reaches the model, bounded and plain", () => {
  const base = {
    schemaVersion: 1,
    kind: "website",
    source: "https://example.com/menu",
    digest,
    observations: { counts: { nav: 1 } },
  };
  const [kept, long, blank] = validateEvidence([
    { ...base, trait: "  the two-column menu\nwith prices <b> " },
    { ...base, trait: "x".repeat(500) },
    { ...base, trait: "   " },
  ]);
  const [odd] = validateEvidence([{ ...base, trait: 42 }]);
  assert.equal(kept.trait, "the two-column menu with prices b");
  assert.equal(long.trait.length, 200);
  assert.equal("trait" in blank, false);
  assert.equal("trait" in odd, false);
  const context = evidenceContext([kept]);
  assert.equal(context[0].userWantsToBorrow, "the two-column menu with prices b");
  const messages = generationMessages("Build a cafe site", null, MODELS.qwen, context);
  assert.match(messages[1].content, /two-column menu with prices/);
  assert.match(messages[0].content, /userWantsToBorrow/);
  assert.doesNotMatch(messages[1].content, /example\.com/);
});
test("references without a note keep the old generation context", () => {
  const [e] = validateEvidence([
    {
      schemaVersion: 1,
      kind: "website",
      source: "https://example.com/",
      digest,
      observations: {},
    },
  ]);
  assert.equal("userWantsToBorrow" in evidenceContext([e])[0], false);
});
