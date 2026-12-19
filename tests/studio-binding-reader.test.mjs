import assert from "node:assert/strict";
import test from "node:test";
import { createStudioBindingReader } from "../src/workspace/studio-binding-reader.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";

const origin = "https://studio.example.invalid";
const path = "/api/workspace/account-binding";
const now = 1800000000000;
const binding = (owner = "A", expires = now + 60000) => ({
  status: "authenticated",
  accountRef: "w1_" + owner.repeat(43),
  expiresAt: new Date(expires).toISOString(),
});
const unavailable = { status: "unavailable" };
const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store, private", ...headers } });
const reader = (transport, clock = () => now) =>
  createStudioBindingReader({ mode: "test", transport, clock });

test("local reader is explicit test-only and sends only a fixed credentialed GET", async () => {
  assert.throws(() => createStudioBindingReader({ mode: "public", transport: () => {} }));
  assert.throws(() => createStudioBindingReader({ mode: "test" }));
  const calls = [];
  const read = reader(async (...args) => {
    calls.push(args);
    return json(binding());
  });
  assert.deepEqual(await read({ accountId: "not permitted" }), binding());
  assert.ok(calls[0][1].signal instanceof AbortSignal);
  assert.deepEqual(calls, [
    [
      path,
      {
        method: "GET",
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: calls[0][1].signal,
      },
    ],
  ]);
});

test("status, exact envelope, content type, cache policy, redirects and expiry fail closed", async () => {
  for (const response of [
    json(binding(), 201),
    json(binding(), 401),
    json(binding(), 503),
    json({ status: "anonymous" }),
    json({ status: "anonymous", email: "private" }, 401),
    json({ ...binding(), accountId: "private" }),
    json({ ...binding(), accountRef: "untrusted" }),
    json({ ...binding(), expiresAt: "invalid" }),
    json(binding("A", now)),
    json({ ...binding(), expiresAt: "2027-01-15T08:01:00+00:00" }),
    json(binding(), 200, { "Content-Type": "text/html" }),
    json(binding(), 200, { "Cache-Control": "private, max-age=600" }),
    Response.redirect(origin + "/other"),
    new Response("no", {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    }),
  ]) {
    assert.deepEqual(await reader(async () => response)(), unavailable);
  }
  assert.deepEqual(await reader(async () => json({ status: "anonymous" }, 401))(), {
    status: "anonymous",
  });
  assert.deepEqual(
    await reader(
      async () => json(binding()),
      () => NaN,
    )(),
    unavailable,
  );
});

test("malformed UTF-8, oversized bodies and transport failures return unavailable", async () => {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const tooLarge = JSON.stringify(binding()) + " ".repeat(512);
  for (const body of [new Uint8Array([0xff]), tooLarge, "[", null]) {
    assert.deepEqual(await reader(async () => new Response(body, { headers }))(), unavailable);
  }
  assert.deepEqual(
    await reader(async () => {
      throw Error("network failed");
    })(),
    unavailable,
  );
});

test("actual unmounted HTTP response feeds the reader and lifecycle without trusting client identity", async () => {
  let next = binding();
  let hideCount = 0;
  let cookie = "__Host-liveward_session=" + "A".repeat(43);
  const http = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    clock: () => now,
    accountBinding: async () => next,
  });
  const read = reader((url, init) =>
    http(new Request(origin + url, { ...init, headers: { Cookie: cookie } })),
  );
  const controller = createStudioBindingController({
    mode: "test",
    readBinding: read,
    clock: () => now,
    hide: () => {
      hideCount++;
    },
    setTimer: () => 1,
    clearTimer: () => {},
  });
  const first = await controller.refresh();
  const draft = {
    projectId: "11111111-1111-4111-8111-111111111111",
    baseRevisionId: null,
    draftVersion: 0,
    html: "<html><body>Private</body></html>",
  };
  assert.equal(first.handle.retain(draft).status, "retained");
  next = binding("B");
  const second = await controller.refresh();
  assert.equal(first.handle.isCurrent(), false);
  assert.deepEqual(second.handle.read(draft.projectId), { status: "empty" });
  cookie = "";
  assert.deepEqual(await read(), { status: "anonymous" });
  assert.deepEqual(await controller.refresh(), unavailable);
  assert.equal(second.handle.isCurrent(), false);
  assert.equal(controller.current(), null);
  assert.ok(hideCount >= 3);
  controller.dispose();
});

test("a response delivered after invalidation cannot reactivate private state", async () => {
  let deliver;
  const read = reader(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const controller = createStudioBindingController({
    mode: "test",
    readBinding: read,
    clock: () => now,
    hide: () => {},
    setTimer: () => 1,
    clearTimer: () => {},
  });
  const pending = controller.refresh();
  controller.invalidate();
  deliver(json(binding()));
  assert.deepEqual(await pending, { status: "session_changed" });
  assert.equal(controller.current(), null);
  controller.dispose();
});

function controlledReader(transport) {
  let nextTimer = 0;
  const timers = new Map();
  const read = createStudioBindingReader({
    mode: "test",
    transport,
    clock: () => now,
    setTimer: (fn, delay) => {
      timers.set(++nextTimer, { fn, delay });
      return nextTimer;
    },
    clearTimer: (id) => timers.delete(id),
  });
  return { read, timers };
}

test("deadline settles an uncooperative transport, aborts it and ignores late authenticated response", async () => {
  let deliver, signal;
  const { read, timers } = controlledReader((_path, options) => {
    signal = options.signal;
    return new Promise((resolve) => {
      deliver = resolve;
    });
  });
  const pending = read();
  const deadline = [...timers.values()][0];
  assert.equal(deadline.delay, 8000);
  deadline.fn();
  assert.deepEqual(await pending, unavailable);
  assert.equal(signal.aborted, true);
  assert.equal(timers.size, 0);
  const late = json(binding());
  deliver(late);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(late.bodyUsed, true);
});

test("verification deadline includes a stalled body and cancels its reader", async () => {
  let cancelled = 0;
  const stream = new ReadableStream({
    start() {},
    cancel() {
      cancelled++;
    },
  });
  const { read, timers } = controlledReader(
    async () =>
      new Response(stream, {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      }),
  );
  const pending = read();
  await Promise.resolve();
  [...timers.values()][0].fn();
  assert.deepEqual(await pending, unavailable);
  assert.equal(cancelled, 1);
  assert.equal(timers.size, 0);
});

test("supersede and dispose cancel pending verification promptly despite ignored signals", async () => {
  const requests = [];
  const { read, timers } = controlledReader(
    (_path, { signal }) => new Promise((resolve) => requests.push({ signal, resolve })),
  );
  const controller = createStudioBindingController({
    mode: "test",
    readBinding: read,
    clock: () => now,
    hide: () => {},
    setTimer: () => 1,
    clearTimer: () => {},
  });
  const first = controller.refresh();
  const second = controller.refresh();
  assert.equal(requests[0].signal.aborted, true);
  assert.deepEqual(await first, { status: "session_changed" });
  requests[1].resolve(json(binding("B")));
  const latest = await second;
  assert.equal(latest.status, "authenticated");
  requests[0].resolve(json(binding("A")));
  await Promise.resolve();
  assert.equal(controller.current(), latest.handle);
  const third = controller.refresh();
  controller.dispose();
  assert.equal(requests[2].signal.aborted, true);
  assert.deepEqual(await third, { status: "session_changed" });
  assert.equal(controller.current(), null);
  assert.equal(timers.size, 0);
  requests[2].resolve(json(binding("A")));
});

test("already aborted caller avoids transport; timer setup failure fails closed", async () => {
  const aborter = new AbortController();
  aborter.abort();
  let calls = 0;
  const { read, timers } = controlledReader(async () => {
    calls++;
    return json(binding());
  });
  assert.deepEqual(await read({ signal: aborter.signal }), unavailable);
  assert.equal(calls, 0);
  assert.equal(timers.size, 0);
  const broken = createStudioBindingReader({
    mode: "test",
    transport: async () => {
      calls++;
      return json(binding());
    },
    setTimer: () => {
      throw Error("timer unavailable");
    },
  });
  assert.deepEqual(await broken(), unavailable);
  assert.equal(calls, 0);
  for (const deadlineMs of [0, 10001, NaN])
    assert.throws(() =>
      createStudioBindingReader({ mode: "test", transport: () => {}, deadlineMs }),
    );
});

test("a delayed timer cannot allow an already-late success or clock rollback", async () => {
  for (const end of [now + 8000, now - 1]) {
    let time = now,
      deliver;
    const read = createStudioBindingReader({
      mode: "test",
      transport: () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
      clock: () => time,
      setTimer: () => 1,
      clearTimer: () => {},
    });
    const pending = read();
    time = end;
    deliver(json(binding()));
    assert.deepEqual(await pending, unavailable);
  }
});
