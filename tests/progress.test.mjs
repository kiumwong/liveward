import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
const html = "<!doctype html><html><body>OK</body></html>";
const secret = "x".repeat(40);
const request = (path, body, env = {}, token = secret) =>
  worker.fetch(
    new Request("https://liveward.example/api/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/x-ndjson",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
const quota = {
  prepare() {
    return {
      bind(day, key, neurons) {
        return {
          all: async () => ({
            success: true,
            results: [
              { day, count: 1 },
              { day: key, count: neurons },
            ],
          }),
        };
      },
    };
  },
};
const records = async (r) =>
  (await r.text())
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
test("generation emits actual stages before inference resolves", async () => {
  let resolve;
  const pending = new Promise((r) => (resolve = r));
  const r = await request(
    "generate",
    { prompt: "Test" },
    { DB: quota, AI: { run: () => pending } },
  );
  assert.match(r.headers.get("content-type"), /application\/x-ndjson/);
  const reader = r.body.getReader(),
    decoder = new TextDecoder();
  const events = [];
  while (!events.some((x) => x.stage === "generate")) {
    const next = await reader.read();
    assert.equal(next.done, false);
    events.push(...decoder.decode(next.value).trim().split("\n").map(JSON.parse));
  }
  assert.ok(events.some((x) => x.stage === "quota"));
  resolve({ response: html, reasoning: "PRIVATE_MODEL_REASONING" });
  let rest = "";
  while (true) {
    const n = await reader.read();
    if (n.done) break;
    rest += decoder.decode(n.value, { stream: true });
  }
  const tail = rest.trim().split("\n").map(JSON.parse);
  assert.ok(tail.some((x) => x.stage === "validate-output"));
  assert.equal(tail.at(-1).data.html, html);
  assert.equal(tail.at(-1).status, 200);
  assert.doesNotMatch(rest, /PRIVATE_MODEL_REASONING/);
});
test("stream preserves errors and blocks unauthorized access", async () => {
  const denied = await request("generate", { prompt: "test" }, {}, "bad");
  assert.equal(denied.status, 401);
  const events = await records(await request("generate", { prompt: " " }));
  assert.equal(events.at(-1).status, 400);
  assert.equal(events.at(-1).type, "result");
  assert.ok(!events.some((x) => x.stage === "generate"));
  const failed = await records(
    await request(
      "generate",
      { prompt: "test" },
      {
        DB: quota,
        AI: {
          run: async () => ({
            choices: [{ finish_reason: "length", message: { content: "<html>" } }],
          }),
        },
      },
    ),
  );
  assert.equal(failed.at(-1).status, 502);
  assert.equal(failed.at(-1).data.code, "truncated");
  assert.ok(!failed.some((x) => x.stage === "ready"));
  // The "checking generated HTML" stage must not fire on a truncated run:
  // no complete HTML was produced to check, and announcing it first made
  // the truncation error look like a validation failure (the founder's
  // 2026-12-05 log showed the error surfacing at that stage).
  assert.ok(!failed.some((x) => x.stage === "validate-output"));
});
test("publish reports completion only after confirmed storage", async () => {
  const db = (success) => ({
    prepare() {
      return {
        bind() {
          return { run: async () => ({ success }) };
        },
      };
    },
  });
  const good = await records(await request("publish", { html }, { DB: db(true) }));
  assert.deepEqual(
    good.filter((x) => x.type === "progress").map((x) => x.stage),
    ["validate", "save", "release"],
  );
  assert.equal(good.at(-1).status, 201);
  assert.match(good.at(-1).data.url, /\/s\//);
  const bad = await records(await request("publish", { html }, { DB: db(false) }));
  assert.equal(bad.at(-1).status, 503);
  assert.ok(!bad.some((x) => x.stage === "release"));
});
