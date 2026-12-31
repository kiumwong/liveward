import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { chooseModel, dispatchBound } from "../src/generation.mjs";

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

function fixture() {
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
        choices: [{ finish_reason: "stop", message: { content: html } }],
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

test("actual JSON and NDJSON request bodies use the same canonical model preparation and one provider call", async () => {
  for (const stream of [false, true]) {
    const f = fixture();
    const res = await f.handle(request({ stream }));
    assert.match(res.headers.get("Cache-Control"), /no-store/);
    const result = await terminal(res);
    assert.equal(result.status, 200);
    assert.equal(result.data.status, "completed");
    assert.match(result.data.html, /Private studio/);
    assert.deepEqual(
      f.calls.map(([name]) => name),
      ["reserve", "claim", "provider", "finish"],
    );
    const [, reservation] = f.calls[0];
    const [, actual] = f.calls[2];
    const model = chooseModel(undefined, undefined);
    assert.equal(actual.id, model.id);
    assert.equal(reservation.neurons, dispatchBound(model, actual.options.messages));
    assert.equal(reservation.kind, "generate");
    assert.match(actual.options.messages[1].content, /Create a private studio/);
    assert.doesNotMatch(JSON.stringify(reservation), /Create a private studio/);
    assert.doesNotMatch(JSON.stringify(result), /sessionDigest|accountId|fingerprint/);
  }
});

test("validation, malformed UTF/JSON, oversized requests, caller policy fields and fallback cannot reach quota or provider", async () => {
  for (const req of [
    request({ raw: "{" }),
    request({ raw: " ".repeat(240001) }),
    request({ data: { prompt: " " } }),
    request({ data: { prompt: "x".repeat(4001) } }),
    request({ data: { prompt: "x", html: "<p>not a document</p>" } }),
    request({ data: { prompt: "x", html: "<html>" + "x".repeat(48000) + "</html>" } }),
    request({ data: { prompt: "x", model: "unknown" } }),
    request({ data: { prompt: "x", neurons: 1 } }),
    request({ data: { prompt: "x", kind: "refine" } }),
    request({ data: { prompt: "x", accountId } }),
    request({ data: { prompt: "x", allowExternalFallback: true } }),
    request({ data: { prompt: "x", references: [{ kind: "untrusted" }] } }),
  ]) {
    const f = fixture();
    assert.equal((await terminal(await f.handle(req))).status, 400);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  const malformed = new Request(origin + "/api/generate", {
    method: "POST",
    headers: request().headers,
    body: new Uint8Array([0xff, 0xfe]),
  });
  assert.equal((await terminal(await f.handle(malformed))).status, 400);
  assert.equal(f.calls.length, 0);
});

test("disabled, wrong origin, bearer and anonymous never enter the ledger", async () => {
  for (const [req, status] of [
    [request({ extra: { Origin: "https://attacker.example" } }), 403],
    [request({ extra: { Authorization: "Bearer pilot" } }), 403],
    [request({ extra: { Cookie: "" } }), 401],
    [request({ extra: { "X-Liveward-Operation": "invalid" } }), 400],
  ]) {
    const f = fixture();
    assert.equal((await terminal(await f.handle(req))).status, status);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal(
    (await terminal(await createAccountGenerationHttp({ ...f.options, mode: "public" })(request())))
      .status,
    404,
  );
  assert.equal(f.calls.length, 0);
});

test("refine class is server-derived and cannot replay the original Generate across transports", async () => {
  const f = fixture();
  const first = await terminal(await f.handle(request()));
  assert.equal(first.status, 200);
  const replay = await terminal(await f.handle(request({ stream: true })));
  assert.deepEqual(replay, { status: 409, data: { status: "replay" } });
  const mismatch = await terminal(
    await f.handle(request({ stream: true, data: { prompt: "Create a private studio", html } })),
  );
  assert.deepEqual(mismatch, { status: 409, data: { status: "conflict" } });
  assert.equal(f.calls.filter(([name]) => name === "provider").length, 1);
  const other = fixture();
  assert.equal(
    (await terminal(await other.handle(request({ data: { prompt: "Revise", html } })))).status,
    200,
  );
  assert.equal(other.calls[0][1].kind, "refine");
  assert.match(other.calls[2][1].options.messages[1].content, /Existing HTML to revise/);
});

test("concurrent JSON and NDJSON share one dispatch and no second charge", async () => {
  const f = fixture();
  const results = await Promise.all([f.handle(request()), f.handle(request({ stream: true }))]);
  const outcomes = await Promise.all(results.map(terminal));
  assert.deepEqual(outcomes.map((x) => x.status).sort(), [200, 409]);
  assert.equal(f.calls.filter(([name]) => name === "provider").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "claim").length, 1);
});

test("known rejected output counts; uncertain provider or claim/settlement acknowledgments never release or return a draft", async () => {
  for (const [mutate, expected, count] of [
    [
      (f) => {
        f.provider.run = async () => ({ choices: [{ finish_reason: "length" }] });
      },
      "failed_counted",
      502,
    ],
    [
      (f) => {
        f.provider.run = async () => {
          throw Error("network");
        };
      },
      "unknown",
      503,
    ],
    [
      (f) => {
        f.ledger.claim = async () => {
          throw Error("lost claim");
        };
      },
      "unknown",
      503,
    ],
    [
      (f) => {
        f.ledger.finish = async () => {
          throw Error("lost finish");
        };
      },
      "unknown",
      503,
    ],
  ]) {
    const f = fixture();
    mutate(f);
    const result = await terminal(await f.handle(request({ stream: true })));
    assert.deepEqual(result, { status: count, data: { status: expected } });
    assert.equal(f.calls.filter(([name]) => name === "provider").length <= 1, true);
  }
});

test("cancelling the stream after provider entry does not trigger a resend or refund", async () => {
  const f = fixture();
  let enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const original = f.provider.run;
  f.provider.run = async (...args) => {
    enter();
    await wait;
    return original(...args);
  };
  let finish;
  const finished = new Promise((resolve) => {
    finish = resolve;
  });
  const settle = f.ledger.finish;
  f.ledger.finish = async (...args) => {
    const result = await settle(...args);
    finish();
    return result;
  };
  const res = await f.handle(request({ stream: true }));
  await entered;
  await res.body.cancel();
  release();
  await finished;
  assert.equal((await terminal(await f.handle(request()))).status, 409);
  assert.equal(f.calls.filter(([name]) => name === "provider").length, 1);
  assert.equal(f.calls.filter(([name]) => name === "finish").length, 1);
});

test("a mutated session or operation header during body reading cannot change the admission actor", async () => {
  for (const header of ["Cookie", "X-Liveward-Operation"]) {
    const f = fixture();
    let push;
    const body = new ReadableStream({
      start(controller) {
        push = controller;
      },
    });
    const req = new Request(origin + "/api/generate", {
      method: "POST",
      headers: request().headers,
      body,
      duplex: "half",
    });
    const result = f.handle(req);
    // The first ingress digest is computed asynchronously. Wait for the
    // route to take the stream lock, proving preflight finished.
    while (!req.body.locked) await new Promise((resolve) => setImmediate(resolve));
    req.headers.set(
      header,
      header === "Cookie" ? "__Host-liveward_session=" + "B".repeat(42) + "A" : accountId,
    );
    push.enqueue(new TextEncoder().encode(JSON.stringify({ prompt: "Private content" })));
    push.close();
    assert.equal((await terminal(await result)).status, 403);
    assert.equal(f.calls.length, 0);
  }
});

test("missing or changed displayed account reference refuses both transports before admission", async () => {
  for (const stream of [false, true]) {
    for (const ref of ["", "w1_" + "B".repeat(43)]) {
      const f = fixture();
      const result = await terminal(
        await f.handle(request({ stream, extra: { "X-Liveward-Account-Ref": ref } })),
      );
      assert.deepEqual(result, { status: 401, data: { status: "session_changed" } });
      assert.equal(f.calls.length, 0);
    }
  }
});

test("signed-in Create offers the photo catalog in the prompt and embeds the picked photo", async () => {
  const f = fixture();
  const file = (r) => new URL("../public" + new URL(r.url).pathname, import.meta.url);
  let system;
  const handle = createAccountGenerationHttp({
    ...f.options,
    provider: {
      async run(id, options) {
        system = options.messages[0].content;
        return {
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: html.replace(
                  "</main>",
                  '<img data-liveward-asset="jars-of-honey" alt=""></main>',
                ),
              },
            },
          ],
          usage: { prompt_tokens: 200, completion_tokens: 100 },
        };
      },
    },
    photoOptions: { assets: { fetch: async (r) => new Response(readFileSync(file(r))) } },
  });
  const body = await (await handle(request())).json();
  assert.equal(body.status, "completed");
  assert.match(system, /jars-of-honey/);
  assert.match(body.html, /alt="Jars of honey" src="data:image\/webp;base64,/);
});
