import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkspaceMountFlag } from "../public/studio-config-client.mjs";

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store, private" };
const reply = (value, options = {}) => new Response(value, { headers, ...options });
const enabled = '{"workspaceMountEnabled":true}';

test("strict server enabled reply only, one private-data-free same-origin GET", async () => {
  const calls = [];
  assert.equal(
    await loadWorkspaceMountFlag({
      fetchFn: (path, init) => {
        calls.push({ path, init });
        return reply(enabled);
      },
    }),
    true,
  );
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(calls[0].init.signal.aborted, false);
  assert.deepEqual(calls, [
    {
      path: "/api/studio/config",
      init: {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json" },
        signal: calls[0].init.signal,
      },
    },
  ]);
});

for (const [name, response] of [
  ["false flag", () => reply('{"workspaceMountEnabled":false}')],
  ["string true", () => reply('{"workspaceMountEnabled":"true"}')],
  ["numeric 1", () => reply('{"workspaceMountEnabled":1}')],
  ["unknown field", () => reply('{"workspaceMountEnabled":true,"other":1}')],
  ["duplicate key", () => reply('{"workspaceMountEnabled":false,"workspaceMountEnabled":true}')],
  ["nested flag", () => reply('{"flags":{"workspaceMountEnabled":true}}')],
  ["array", () => reply('[{"workspaceMountEnabled":true}]')],
  ["malformed JSON", () => reply('{"workspaceMountEnabled":true')],
  ["oversized", () => reply(" ".repeat(129) + enabled)],
  ["bad byte", () => reply(Uint8Array.of(255))],
  [
    "missing cache policy",
    () => reply(enabled, { headers: { "Content-Type": "application/json" } }),
  ],
  [
    "cached",
    () =>
      reply(enabled, {
        headers: { "Content-Type": "application/json", "Cache-Control": "public,max-age=60" },
      }),
  ],
  [
    "wrong mime",
    () => reply(enabled, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } }),
  ],
  ["HTTP error despite true", () => reply(enabled, { status: 503 })],
  ["HTTP partial despite true", () => reply(enabled, { status: 206 })],
  ["redirected", () => Object.defineProperty(reply(enabled), "redirected", { value: true })],
  [
    "lost transport",
    () => {
      throw Error("offline");
    },
  ],
]) {
  test(name + " remains disabled", async () => {
    let calls = 0;
    assert.equal(
      await loadWorkspaceMountFlag({
        fetchFn: () => {
          calls++;
          return response();
        },
      }),
      false,
    );
    assert.equal(calls, 1);
  });
}

test("explicit cancellation before/after held headers fails closed", async () => {
  const controller = new AbortController();
  let calls = 0,
    release;
  const pending = loadWorkspaceMountFlag({
    signal: controller.signal,
    fetchFn: () => {
      calls++;
      return new Promise((r) => {
        release = r;
      });
    },
  });
  controller.abort();
  assert.equal(await pending, false);
  release(reply(enabled));
  assert.equal(
    await loadWorkspaceMountFlag({
      signal: controller.signal,
      fetchFn: () => {
        calls++;
        return reply(enabled);
      },
    }),
    false,
  );
  assert.equal(calls, 1);
});

test("abort while body is stalled returns disabled and does not wait on cancel acknowledgment", async () => {
  const controller = new AbortController();
  let reads;
  const ready = new Promise((r) => {
    reads = r;
  });
  const pending = loadWorkspaceMountFlag({
    signal: controller.signal,
    fetchFn: () =>
      reply(
        new ReadableStream({
          pull() {
            reads();
            return new Promise(() => {});
          },
          cancel() {
            return new Promise(() => {});
          },
        }),
      ),
  });
  await ready;
  controller.abort();
  assert.equal(await pending, false);
});
test("valid split response and legal JSON whitespace", async () => {
  const response = reply(
    new ReadableStream({
      start(c) {
        for (const char of " \n" + enabled + "\t") {
          c.enqueue(new TextEncoder().encode(char));
        }
        c.close();
      },
    }),
  );
  assert.equal(await loadWorkspaceMountFlag({ fetchFn: () => response }), true);
});

test("refused response does not retain a stalled body", async () => {
  let canceled = 0;
  const response = reply(
    new ReadableStream({
      cancel() {
        canceled++;
        return new Promise(() => {});
      },
    }),
    { status: 503 },
  );
  assert.equal(await loadWorkspaceMountFlag({ fetchFn: () => response }), false);
  assert.equal(canceled, 1);
});

test("default timeout aborts held configuration headers without retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let signal;
  const pending = loadWorkspaceMountFlag({
    fetchFn: (_path, init) => {
      calls++;
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  t.mock.timers.tick(10000);
  assert.equal(await pending, false);
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
});

test("caller signal does not bypass configuration deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const caller = new AbortController();
  let calls = 0;
  let transportSignal;
  const pending = loadWorkspaceMountFlag({
    signal: caller.signal,
    fetchFn: (_path, init) => {
      calls++;
      transportSignal = init.signal;
      return new Promise(() => {});
    },
  });
  t.mock.timers.tick(10000);
  assert.equal(await pending, false);
  assert.equal(transportSignal.aborted, true);
  assert.equal(caller.signal.aborted, false);
  assert.equal(calls, 1);
});
