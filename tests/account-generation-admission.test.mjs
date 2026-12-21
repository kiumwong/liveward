import assert from "node:assert/strict";
import test from "node:test";
import { runAccountGeneration } from "../src/account-generation-admission.mjs";

const origin = "https://studio.example";
const accountId = "10000000-0000-4000-8000-000000000001";
const day = "2026-12-21";
const accountRef = "w1_" + "A".repeat(43);
const operationId = "20000000-0000-4000-8000-000000000001";
const cookie = "__Host-liveward_session=" + "A".repeat(43);
const html = "<html><body>Draft</body></html>";

function request({ headers = {}, url = origin + "/api/generate", method = "POST" } = {}) {
  return new Request(url, {
    method,
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      "X-Liveward-Operation": operationId,
      "X-Liveward-Account-Ref": accountRef,
      Cookie: cookie,
      ...headers,
    },
  });
}

function fixture() {
  const calls = [];
  const prepared = {
    html: null,
    modelId: "test-model",
    completionParam: "max_tokens",
    maxTokens: 4000,
    neurons: 120,
    messages: [
      { role: "system", content: "system prompt" },
      { role: "user", content: "private description" },
    ],
  };
  const ledger = {
    async reserve(context) {
      calls.push(["reserve", context]);
      return { ...context, accountId, day, status: "reserved" };
    },
    async claim(context) {
      calls.push(["claim", context]);
      return { ...context, status: "claimed" };
    },
    async finish(context) {
      calls.push(["finish", context]);
      return { ...context, status: "settled" };
    },
  };
  const options = {
    mode: "test",
    request: request(),
    studioOrigin: origin,
    prepared,
    ledger,
    accountBinding: {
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
    },
    verifyDelivery: async () => "authorized",
    dispatch: async (input) => {
      calls.push(["dispatch", input]);
      return { status: "completed", html };
    },
  };
  return {
    calls,
    options,
    ledger,
    prepared,
    run: () => runAccountGeneration(options),
  };
}

test("default off, every malformed or untrusted ingress avoids the ledger and dispatch", async () => {
  for (const [patch, status] of [
    [{ mode: "public" }, "disabled"],
    [{ mode: undefined }, "disabled"],
    [{ request: request({ method: "GET" }) }, "forbidden"],
    [{ request: request({ url: origin + "/api/publish" }) }, "forbidden"],
    [{ request: request({ url: origin + "/api/generate?x=1" }) }, "forbidden"],
    [{ request: request({ url: "https://other.example/api/generate" }) }, "forbidden"],
    [{ request: request({ headers: { Origin: "https://other.example" } }) }, "forbidden"],
    [{ request: request({ headers: { "Sec-Fetch-Site": "cross-site" } }) }, "forbidden"],
    [{ request: request({ headers: { "Content-Type": "text/plain" } }) }, "forbidden"],
    [{ request: request({ headers: { "X-Liveward-Mutation": "" } }) }, "forbidden"],
    [
      {
        request: request({
          headers: { Authorization: "Bearer not-a-customer-token" },
        }),
      },
      "forbidden",
    ],
    [{ request: request({ headers: { "X-Liveward-Operation": "invalid" } }) }, "invalid_operation"],
    [{ request: request({ headers: { Cookie: "" } }) }, "sign_in_required"],
    [{ request: request({ headers: { Cookie: cookie + "; " + cookie } }) }, "sign_in_required"],
    [
      {
        request: request({
          headers: { Cookie: cookie + "; __Host-liveward_session =x" },
        }),
      },
      "sign_in_required",
    ],
    [
      {
        request: request({
          headers: { Cookie: "__Host-liveward_session=invalid" },
        }),
      },
      "sign_in_required",
    ],
    [{ prepared: null }, "invalid_input"],
    [{ ledger: null }, "unavailable"],
  ]) {
    const f = fixture();
    assert.deepEqual(await runAccountGeneration({ ...f.options, ...patch }), {
      status,
    });
    assert.equal(f.calls.length, 0);
  }
});

test("JSON and NDJSON requests consume one identical dispatch contract; ledger receives metadata only", async () => {
  for (const accept of ["application/json", "application/x-ndjson"]) {
    const f = fixture();
    f.options.request = request({ headers: { Accept: accept } });
    assert.deepEqual(await f.run(), { status: "completed", html });
    assert.deepEqual(
      f.calls.map(([name]) => name),
      ["reserve", "claim", "dispatch", "finish"],
    );
    const [, context] = f.calls[0];
    assert.deepEqual(Object.keys(context).sort(), [
      "accountId",
      "attemptId",
      "fingerprint",
      "kind",
      "neurons",
      "operationId",
      "sessionDigest",
    ]);
    assert.equal(context.kind, "generate");
    assert.match(context.fingerprint, /^v1:[0-9a-f]{64}$/);
    assert.notEqual(context.sessionDigest, "A".repeat(43));
    for (const [name, arg] of f.calls.filter(([name]) => name !== "dispatch")) {
      assert.doesNotMatch(JSON.stringify(arg), /private description|system prompt|<html>/, name);
    }
  }
});

test("server action and changed model input are bound to distinct fingerprints", async () => {
  async function fingerprint(change) {
    const f = fixture();
    Object.assign(f.prepared, change);
    await f.run();
    return f.calls[0][1];
  }
  const first = await fingerprint({});
  assert.equal((await fingerprint({})).fingerprint, first.fingerprint);
  const refine = await fingerprint({ html });
  assert.equal(refine.kind, "refine");
  assert.notEqual(refine.fingerprint, first.fingerprint);
  for (const change of [
    { neurons: 121 },
    { modelId: "another" },
    { maxTokens: 4100 },
    { completionParam: "max_completion_tokens" },
    {
      messages: [
        { role: "system", content: "system prompt" },
        { role: "user", content: "changed" },
      ],
    },
  ]) {
    assert.notEqual((await fingerprint(change)).fingerprint, first.fingerprint);
  }
});

test("reservation refusal, lost acknowledgment and mismatched receipt never claim or dispatch", async () => {
  for (const status of ["sign_in_required", "limit", "active", "conflict", "replay", "unknown"]) {
    const f = fixture();
    f.ledger.reserve = async () => ({ status });
    assert.deepEqual(await f.run(), { status });
    assert.deepEqual(f.calls, []);
  }
  for (const bad of [
    () => {
      throw Error("lost reservation");
    },
    () => null,
    (ctx) => ({ ...ctx, accountId, day, status: "reserved", neurons: 1 }),
    (ctx) => ({ ...ctx, accountId, day, status: "reserved", kind: "refine" }),
    (ctx) => ({
      ...ctx,
      accountId,
      day,
      status: "reserved",
      fingerprint: "wrong",
    }),
    (ctx) => ({
      ...ctx,
      accountId,
      day,
      status: "reserved",
      sessionDigest: "wrong",
    }),
    (ctx) => ({
      ...ctx,
      accountId,
      day,
      status: "reserved",
      operationId: "wrong",
    }),
  ]) {
    const f = fixture();
    f.ledger.reserve = bad;
    assert.deepEqual(await f.run(), { status: "unknown" });
    assert.deepEqual(f.calls, []);
  }
});

test("claim refusals, stale owner and lost acknowledgment never send inference or release", async () => {
  for (const bad of [
    () => {
      throw Error("lost claim acknowledgment");
    },
    () => ({ status: "refused" }),
    (ctx) => ({ ...ctx, status: "claimed", accountId: operationId }),
    (ctx) => ({ ...ctx, status: "claimed", operationId: accountId }),
    (ctx) => ({ ...ctx, status: "claimed", sessionDigest: "other" }),
    (ctx) => ({ ...ctx, status: "claimed", fingerprint: "other" }),
    (ctx) => ({ ...ctx, status: "claimed", kind: "refine" }),
    (ctx) => ({ ...ctx, status: "claimed", day: "2026-12-22" }),
    (ctx) => ({ ...ctx, status: "claimed", attemptId: "old" }),
  ]) {
    const f = fixture();
    f.ledger.claim = bad;
    assert.deepEqual(await f.run(), { status: "unknown" });
    assert.deepEqual(
      f.calls.map(([name]) => name),
      ["reserve"],
    );
  }
});

test("a concurrent replay cannot reuse a previously reserved or claimed receipt", async () => {
  const f = fixture();
  const requests = new Set();
  const reserve = f.ledger.reserve;
  f.ledger.reserve = async (ctx) => {
    if (requests.has(ctx.operationId)) return { status: "replay" };
    requests.add(ctx.operationId);
    return reserve(ctx);
  };
  const results = await Promise.all([f.run(), f.run(), f.run()]);
  assert.equal(results.filter((result) => result.status === "completed").length, 1);
  assert.equal(results.filter((result) => result.status === "replay").length, 2);
  assert.equal(f.calls.filter(([name]) => name === "dispatch").length, 1);
});

test("input is frozen before reservation and cannot change while admission is pending", async () => {
  const f = fixture();
  const reserve = f.ledger.reserve;
  f.ledger.reserve = async (ctx) => {
    f.prepared.messages[1].content = "mutated";
    f.prepared.modelId = "changed";
    return reserve(ctx);
  };
  assert.equal((await f.run()).status, "completed");
  const input = f.calls.find(([name]) => name === "dispatch")[1];
  assert.equal(input.messages[1].content, "private description");
  assert.equal(input.modelId, "test-model");
  assert.ok(Object.isFrozen(input.messages[1]));
});

test("provider ambiguity, known failure and failed settlement do not return a new draft", async () => {
  for (const [dispatch, expected] of [
    [
      async () => {
        throw Error("network");
      },
      "unknown",
    ],
    [async () => ({ status: "completed" }), "unknown"],
    [async () => ({ status: "completed", html: "not a document" }), "unknown"],
    [async () => ({ status: "failed_counted" }), "failed_counted"],
  ]) {
    const f = fixture();
    f.options.dispatch = dispatch;
    assert.deepEqual(await f.run(), { status: expected });
    assert.equal(f.calls.at(-1)[1].terminal, expected);
  }
  for (const finish of [
    async () => {
      throw Error("lost finish");
    },
    async (ctx) => ({ ...ctx, status: "settled", terminal: "failed_counted" }),
    async (ctx) => ({ ...ctx, status: "settled", sessionDigest: "other" }),
  ]) {
    const f = fixture();
    f.ledger.finish = finish;
    assert.deepEqual(await f.run(), { status: "unknown" });
    assert.equal(f.calls.filter(([name]) => name === "dispatch").length, 1);
  }
});

test("an exact operation replay cannot reuse an earlier invocation's receipt", async () => {
  const f = fixture();
  const reserve = f.ledger.reserve;
  let old;
  f.ledger.reserve = async (ctx) => {
    if (old) return old;
    old = await reserve(ctx);
    return old;
  };
  assert.equal((await f.run()).status, "completed");
  assert.equal((await f.run()).status, "unknown");
  assert.equal(f.calls.filter(([name]) => name === "dispatch").length, 1);
});

test("delivery authorization is required before any reservation and cannot undo the charge", async () => {
  const absent = fixture();
  absent.options.verifyDelivery = undefined;
  assert.deepEqual(await absent.run(), { status: "unavailable" });
  assert.deepEqual(absent.calls, []);
  for (const [delivery, status] of [
    ["session_changed", "session_changed"],
    ["unknown", "unknown"],
    [true, "unknown"],
    [null, "unknown"],
  ]) {
    const f = fixture();
    f.options.verifyDelivery = async (ctx) => {
      assert.deepEqual(Object.keys(ctx).sort(), ["accountId", "sessionDigest"]);
      assert.equal(f.calls.at(-1)[0], "finish");
      assert.equal(f.calls.at(-1)[1].terminal, "completed");
      return delivery;
    };
    assert.deepEqual(await f.run(), { status });
    assert.equal(f.calls.filter(([name]) => name === "dispatch").length, 1);
    assert.equal(f.calls.filter(([name]) => name === "finish").length, 1);
  }
});

test("changed request identity after provider entry never exposes the finished document", async () => {
  const f = fixture();
  const dispatch = f.options.dispatch;
  f.options.dispatch = async (input) => {
    const result = await dispatch(input);
    f.options.request.headers.set("X-Liveward-Operation", accountId);
    return result;
  };
  f.options.verifyDelivery = async () => assert.fail("must not verify the substituted actor");
  assert.deepEqual(await f.run(), { status: "session_changed" });
  assert.equal(f.calls.at(-1)[1].terminal, "completed");
});

test("display account binding must match before the first quota write", async () => {
  const otherRef = "w1_" + "B".repeat(43);
  for (const [patch, status] of [
    [{ request: request({ headers: { "X-Liveward-Account-Ref": "" } }) }, "session_changed"],
    [{ request: request({ headers: { "X-Liveward-Account-Ref": otherRef } }) }, "session_changed"],
    [{ accountBinding: null }, "unavailable"],
    [
      {
        accountBinding: {
          authorize: async () => ({
            status: "authenticated",
            accountId,
            accountRef: otherRef,
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }),
        },
      },
      "unknown",
    ],
    [
      {
        accountBinding: {
          authorize: async () => ({
            status: "authenticated",
            accountId,
            accountRef,
            expiresAt: new Date(0).toISOString(),
          }),
        },
      },
      "unknown",
    ],
    [
      {
        accountBinding: {
          authorize: async () => ({
            status: "authenticated",
            accountId: "not-an-account",
            accountRef,
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }),
        },
      },
      "unknown",
    ],
  ]) {
    const f = fixture();
    assert.deepEqual(await runAccountGeneration({ ...f.options, ...patch }), { status });
    assert.deepEqual(f.calls, []);
  }
});

test("reservation must use server-bound account, never substitute the owner from a receipt", async () => {
  const f = fixture();
  f.ledger.reserve = async (ctx) => {
    f.calls.push(["reserve", ctx]);
    return { ...ctx, accountId: operationId, day, status: "reserved" };
  };
  assert.deepEqual(await f.run(), { status: "unknown" });
  assert.deepEqual(
    f.calls.map(([name]) => name),
    ["reserve"],
  );
  assert.equal(f.calls[0][1].accountId, accountId);
  assert.equal("accountRef" in f.calls[0][1], false);
});

test("account reference changes while authorizing or during provider work fail closed", async () => {
  const f = fixture();
  const authorize = f.options.accountBinding.authorize;
  f.options.accountBinding.authorize = async (...args) => {
    const result = await authorize(...args);
    f.options.request.headers.set("X-Liveward-Account-Ref", "w1_" + "B".repeat(43));
    return result;
  };
  assert.deepEqual(await f.run(), { status: "session_changed" });
  assert.deepEqual(f.calls, []);
  const g = fixture();
  const dispatch = g.options.dispatch;
  g.options.dispatch = async (...args) => {
    const result = await dispatch(...args);
    g.options.request.headers.set("X-Liveward-Account-Ref", "w1_" + "B".repeat(43));
    return result;
  };
  assert.deepEqual(await g.run(), { status: "session_changed" });
  assert.equal(g.calls.at(-1)[1].terminal, "completed");
});
