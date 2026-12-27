import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationClient } from "../public/account-generation-client.mjs";

const HTML = "<html><body>Exact café 🍵</body></html>";
const REF_A = "w1_" + "A".repeat(43),
  REF_B = "w1_" + "B".repeat(43);
const generate = { kind: "generate", prompt: "Design a café", model: "auto" };
const refine = { kind: "refine", prompt: "Refine", html: HTML };
const success = { status: "completed", html: HTML };
const json = (status, data) => Response.json(data, { status });
const nd = (status, data) =>
  new Response(JSON.stringify({ type: "result", status, data }) + "\n", {
    headers: { "Content-Type": "application/x-ndjson" },
  });
function fixture(handler = () => json(200, success)) {
  let time = 1000,
    identity = { status: "active", epoch: 1, accountRef: REF_A, expiresAt: 10000 },
    editor = 1;
  const calls = [];
  const client = createAccountGenerationClient({
    fetchFn: (path, init) => {
      calls.push({ path, init });
      return handler(path, init);
    },
    getIdentity: () => identity,
    captureEditor: () => editor,
    isEditorCurrent: (captured) => captured === editor,
    clock: () => time,
  });
  return {
    client,
    calls,
    identity: (value) => {
      identity = value;
    },
    editor: (value) => {
      editor = value;
    },
    time: (value) => {
      time = value;
    },
  };
}
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("exact account mutation envelope; no token, fallback or identity data in body", async () => {
  const f = fixture();
  const got = await f.client.submit(generate, { stream: false });
  assert.equal(got.status, "completed");
  assert.equal(got.html, HTML);
  assert.equal(got.canApply(), true);
  assert.equal(f.calls.length, 1);
  const { path, init } = f.calls[0];
  assert.equal(path, "/api/generate");
  assert.deepEqual(
    [init.method, init.credentials, init.cache, init.redirect, init.referrerPolicy],
    ["POST", "same-origin", "no-store", "error", "no-referrer"],
  );
  assert.equal(init.headers["X-Liveward-Account-Ref"], REF_A);
  assert.match(init.headers["X-Liveward-Operation"], /^[0-9a-f-]{36}$/);
  assert.equal(init.headers["X-Liveward-Mutation"], "1");
  assert.equal(init.headers.Accept, "application/json");
  assert.equal(Object.hasOwn(init.headers, "Authorization"), false);
  assert.deepEqual(JSON.parse(init.body), {
    prompt: generate.prompt,
    model: "auto",
    allowExternalFallback: false,
  });
  const later = await f.client.submit(refine);
  assert.notEqual(
    f.calls[1].init.headers["X-Liveward-Operation"],
    init.headers["X-Liveward-Operation"],
  );
  assert.equal(JSON.parse(f.calls[1].init.body).html, HTML);
  assert.equal(got.canApply(), false);
  assert.equal(later.canApply(), true);
});

for (const [label, mutate, expected] of [
  ["anonymous", (f) => f.identity({ status: "anonymous" }), "sign_in_required"],
  ["expired", (f) => f.time(10000), "sign_in_required"],
  ["missing editor", (f) => f.editor(null), "editor_changed"],
]) {
  test(label + " fails before dispatch", async () => {
    const f = fixture();
    mutate(f);
    assert.deepEqual(await f.client.submit(generate), { status: expected });
    assert.equal(f.calls.length, 0);
  });
}
for (const input of [
  { ...generate, authorization: "bearer" },
  { ...generate, accountId: "other" },
  { ...generate, allowExternalFallback: true },
  { ...generate, html: HTML },
  { ...refine, html: "<p>partial</p>" },
  { ...generate, prompt: "" },
  { ...generate, prompt: "x".repeat(4001) },
  { ...generate, references: "invalid" },
]) {
  test("invalid input is refused without network", async () => {
    const f = fixture();
    assert.deepEqual(await f.client.submit(input), { status: "invalid_input" });
    assert.equal(f.calls.length, 0);
  });
}

for (const [status, data, input] of [
  [429, { status: "limit", reason: "personal_generate" }, generate],
  [429, { status: "limit", reason: "personal_refine" }, refine],
  [429, { status: "limit", reason: "shared_attempts" }, generate],
  [429, { status: "limit", reason: "shared_compute" }, refine],
  [409, { status: "active" }, generate],
  [409, { status: "conflict" }, generate],
  [409, { status: "replay" }, generate],
  [401, { status: "session_changed" }, generate],
  [401, { status: "sign_in_required" }, generate],
  [503, { status: "unknown" }, generate],
  [503, { status: "unavailable" }, generate],
  [502, { status: "failed_counted" }, generate],
  [403, { status: "forbidden" }, generate],
]) {
  test(
    "authoritative " +
      data.status +
      " " +
      (data.reason ?? "") +
      " survives JSON and NDJSON, no retry",
    async () => {
      for (const transport of [json, nd]) {
        const f = fixture(() => transport(status, data));
        assert.deepEqual(await f.client.submit(input), data);
        assert.equal(f.calls.length, 1);
      }
    },
  );
}
for (const [name, respond] of [
  ["wrong HTTP status", () => json(201, success)],
  ["missing reason", () => json(429, { status: "limit" })],
  ["wrong personal bucket", () => json(429, { status: "limit", reason: "personal_refine" })],
  ["invented reason", () => json(429, { status: "limit", reason: "tomorrow" })],
  ["extra private fields", () => json(409, { status: "active", receipt: "private" })],
  ["partial HTML", () => json(200, { status: "completed", html: "<html>broken" })],
  ["unknown status", () => json(200, { status: ["completed"], html: HTML })],
  ["malformed JSON", () => new Response("{", { headers: { "Content-Type": "application/json" } })],
  [
    "untrusted content type",
    () => new Response(JSON.stringify(success), { headers: { "Content-Type": "text/html" } }),
  ],
  [
    "truncated NDJSON",
    () =>
      new Response(JSON.stringify({ type: "result", status: 200, data: success }), {
        headers: { "Content-Type": "application/x-ndjson" },
      }),
  ],
  [
    "duplicate terminal",
    () =>
      new Response(
        (JSON.stringify({ type: "result", status: 200, data: success }) + "\n").repeat(2),
        { headers: { "Content-Type": "application/x-ndjson" } },
      ),
  ],
  [
    "ambiguous NDJSON HTTP status",
    () =>
      new Response(JSON.stringify({ type: "result", status: 200, data: success }) + "\n", {
        status: 202,
        headers: { "Content-Type": "application/x-ndjson" },
      }),
  ],
  [
    "oversized response",
    () => new Response("x".repeat(1_000_001), { headers: { "Content-Type": "application/json" } }),
  ],
  [
    "invalid UTF-8",
    () => new Response(new Uint8Array([0xff]), { headers: { "Content-Type": "application/json" } }),
  ],
  [
    "network lost",
    () => {
      throw Error("network unavailable");
    },
  ],
]) {
  test(name + " stays unknown and never retries", async () => {
    const f = fixture(respond);
    assert.deepEqual(await f.client.submit(generate), { status: "unknown" });
    assert.equal(f.calls.length, 1);
  });
}

test("NDJSON split across UTF-8 chunks decodes exact document", async () => {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ type: "result", status: 200, data: success }) + "\n",
  );
  const f = fixture(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
            c.close();
          },
        }),
        { headers: { "Content-Type": "application/x-ndjson" } },
      ),
  );
  const got = await f.client.submit(generate);
  assert.equal(got.html, HTML);
  assert.equal(got.canApply(), true);
});
for (const [name, alter, status] of [
  [
    "different account",
    (f) => f.identity({ status: "active", epoch: 2, accountRef: REF_B, expiresAt: 10000 }),
    "session_changed",
  ],
  [
    "same-account new epoch",
    (f) => f.identity({ status: "active", epoch: 2, accountRef: REF_A, expiresAt: 10000 }),
    "session_changed",
  ],
  ["expiry", (f) => f.time(10000), "session_changed"],
  ["editor changed", (f) => f.editor(2), "editor_changed"],
  ["backward clock", (f) => f.time(999), "session_changed"],
]) {
  test("late " + name + " hides result and prohibits replay", async () => {
    const pending = deferred(),
      f = fixture(() => pending.promise);
    const submitted = f.client.submit(generate);
    assert.deepEqual(await f.client.submit(generate), { status: "local_busy" });
    alter(f);
    pending.resolve(nd(200, success));
    assert.deepEqual(await submitted, { status });
    assert.equal(f.calls.length, 1);
  });
}
test("staged result invalidates synchronously when editor or account changes", async () => {
  const f = fixture();
  const got = await f.client.submit(generate);
  assert.equal(got.canApply(), true);
  f.editor(2);
  assert.equal(got.canApply(), false);
  f.identity({ status: "active", epoch: 2, accountRef: REF_B, expiresAt: 10000 });
  assert.equal(got.canApply(), false);
});
test("account changes while response body is held; bytes not returned", async () => {
  let control;
  const f = fixture(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            control = c;
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  );
  const submitted = f.client.submit(generate);
  await new Promise((r) => setImmediate(r));
  f.identity({ status: "active", epoch: 2, accountRef: REF_B, expiresAt: 10000 });
  control.enqueue(new TextEncoder().encode(JSON.stringify(success)));
  control.close();
  assert.deepEqual(await submitted, { status: "session_changed" });
  assert.equal(f.calls.length, 1);
});

test("stop waiting while headers stall releases local busy without replay; late result ignored", async () => {
  const held = deferred();
  let count = 0;
  const f = fixture(() => (++count === 1 ? held.promise : nd(200, success)));
  const submitted = f.client.submit(generate);
  assert.deepEqual(await f.client.submit(generate), { status: "local_busy" });
  assert.equal(f.client.stopWaiting(), true);
  assert.equal(f.client.stopWaiting(), false);
  assert.deepEqual(await submitted, { status: "unknown" });
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.calls.length, 1);
  const later = await f.client.submit(refine);
  assert.equal(later.status, "completed");
  assert.equal(later.canApply(), true);
  assert.notEqual(
    f.calls[0].init.headers["X-Liveward-Operation"],
    f.calls[1].init.headers["X-Liveward-Operation"],
  );
  held.resolve(nd(200, success));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(later.canApply(), true);
  assert.equal(f.client.stopWaiting(), false);
  assert.equal(f.calls.length, 2);
});

test("stop waiting while terminal body stalls cancels local read even if cancellation hangs", async () => {
  let started,
    cancelled = 0;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const f = fixture(
    () =>
      new Response(
        new ReadableStream({
          pull() {
            started();
            return new Promise(() => {});
          },
          cancel() {
            cancelled++;
            return new Promise(() => {});
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  );
  const submitted = f.client.submit(generate);
  await ready;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.client.stopWaiting(), true);
  assert.deepEqual(await submitted, { status: "unknown" });
  assert.equal(cancelled, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.client.stopWaiting(), false);
});

test("stop waiting does not clear a later request or revive an earlier staged result", async () => {
  const abandoned = deferred(),
    next = deferred();
  let count = 0;
  const f = fixture(() =>
    ++count === 1 ? json(200, success) : count === 2 ? abandoned.promise : next.promise,
  );
  const earlier = await f.client.submit(generate);
  assert.equal(f.client.stopWaiting(), false);
  const pending = f.client.submit(refine);
  assert.equal(earlier.canApply(), false);
  assert.equal(f.client.stopWaiting(), true);
  assert.deepEqual(await pending, { status: "unknown" });
  const later = f.client.submit(refine);
  abandoned.resolve(json(200, success));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await f.client.submit(generate), { status: "local_busy" });
  next.resolve(json(409, { status: "active" }));
  assert.deepEqual(await later, { status: "active" });
  assert.equal(earlier.canApply(), false);
  assert.equal(f.calls.length, 3);
});

test("Unicode prompts and complete HTML preserve valid surrogate pairs", async () => {
  const f = fixture();
  const prompt = "設計 café 🍵";
  const got = await f.client.submit({ ...refine, prompt });
  assert.equal(got.status, "completed");
  assert.equal(got.html, HTML);
  assert.equal(JSON.parse(f.calls[0].init.body).prompt, prompt);
  assert.equal(JSON.parse(f.calls[0].init.body).html, HTML);
});

test("unpaired surrogates are rejected before dispatch or result application", async () => {
  for (const invalid of ["\ud800", "\udc00", "\ud800x", "\ud800\ud800"]) {
    const f = fixture();
    assert.deepEqual(await f.client.submit({ ...generate, prompt: invalid }), {
      status: "invalid_input",
    });
    const html = "<html><body>" + invalid + "</body></html>";
    assert.deepEqual(await f.client.submit({ ...refine, html }), { status: "invalid_input" });
    assert.equal(f.calls.length, 0);
    const remote = fixture(() => json(200, { status: "completed", html }));
    assert.deepEqual(await remote.client.submit(generate), { status: "unknown" });
    assert.equal(remote.calls.length, 1);
  }
});
