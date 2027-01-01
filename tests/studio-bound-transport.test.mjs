import assert from "node:assert/strict";
import test from "node:test";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { PRODUCTION_STUDIO_MODE } from "../src/workspace/studio-client-mode.mjs";
import { captureBoundStudioTransport } from "../src/workspace/studio-bound-transport.mjs";

const project = "/api/projects/11111111-1111-4111-8111-111111111111";
const receipt = project + "/draft/operations/22222222-2222-4222-8222-222222222222";
const ref = (owner) => "w1_" + owner.repeat(43);
function fixture() {
  let owner = "A",
    hides = 0,
    now = 1000;
  const controller = createStudioBindingController({
    mode: "test",
    clock: () => now,
    setTimer: () => 1,
    clearTimer: () => {},
    hide: () => hides++,
    readBinding: async () => ({
      status: "authenticated",
      accountRef: ref(owner),
      expiresAt: new Date(2000).toISOString(),
    }),
  });
  return {
    controller,
    setOwner: (x) => {
      owner = x;
    },
    time: (x) => {
      now = x;
    },
    hides: () => hides,
  };
}
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("all seven scoped routes use one captured ref, strict fetch options and no caller-selected headers", async () => {
  const f = fixture();
  const calls = [];
  const config = {
    mode: "test",
    controller: f.controller,
    transport: async (path, init) => {
      calls.push({ path, init });
      return Response.json({ ok: true });
    },
  };
  assert.equal(captureBoundStudioTransport(config), null);
  await f.controller.refresh();
  const captured = captureBoundStudioTransport(config);
  assert.equal(captureBoundStudioTransport({ ...config, mode: "public" }), null);
  for (const [path, method] of [
    ["/api/projects", "GET"],
    ["/api/projects", "POST"],
    [project, "GET"],
    [project + "/history", "GET"],
    [project, "PATCH"],
    [project + "/draft", "POST"],
    [receipt, "GET"],
    [project + "/revisions/" + "22222222-2222-4222-8222-222222222222", "GET"],
  ]) {
    const result = await captured.transport(path, {
      method,
      ...(method === "GET" ? {} : { body: "{}" }),
      headers: { "X-Liveward-Account-Ref": ref("B"), Authorization: "synthetic" },
      redirect: "follow",
      credentials: "include",
    });
    assert.deepEqual(await result.json(), { ok: true });
    const { init } = calls.at(-1);
    assert.equal(init.headers.get("X-Liveward-Account-Ref"), ref("A"));
    assert.equal(init.headers.get("Authorization"), null);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.get("X-Liveward-Mutation"), method === "GET" ? null : "1");
  }
  assert.equal((await captured.transport("https://external.invalid/api/projects")).status, 400);
  assert.equal((await captured.transport(project + "?owner=B")).status, 400);
  assert.equal(
    (await captured.transport(project + "/history", { method: "POST", body: "{}" })).status,
    400,
  );
  assert.equal(
    (
      await captured.transport(project + "/revisions/22222222-2222-4222-8222-222222222222", {
        method: "POST",
        body: "{}",
      })
    ).status,
    400,
    "#69: revision reads are GET only",
  );
  assert.equal(calls.length, 8);
});

test("old captured client never rebinds or dispatches after account switch or expiry", async () => {
  const f = fixture();
  await f.controller.refresh();
  let calls = 0;
  const capture = () =>
    captureBoundStudioTransport({
      mode: "test",
      controller: f.controller,
      transport: async () => {
        calls++;
        return Response.json({});
      },
    });
  const a = capture();
  f.setOwner("B");
  await f.controller.refresh();
  assert.equal(
    (await a.transport(project + "/draft", { method: "POST", body: "A bytes" })).status,
    409,
  );
  const b = capture();
  f.time(2000);
  assert.equal((await b.transport(project)).status, 409);
  assert.equal(calls, 0);
});

test("late response and late body cannot reveal old-account data or invalidate a new lease", async () => {
  const f = fixture();
  await f.controller.refresh();
  const late = deferred();
  const a = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: () => late.promise,
  });
  const p = a.transport(project);
  f.setOwner("B");
  await f.controller.refresh();
  late.resolve(Response.json({ error: "session_changed" }, { status: 409 }));
  assert.deepEqual(await (await p).json(), { error: "session_changed" });
  assert.ok(f.controller.current());
  const body = deferred();
  const b = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async () => ({ status: 200, json: () => body.promise }),
  });
  const parsing = b.transport(project);
  await Promise.resolve();
  f.setOwner("A");
  await f.controller.refresh();
  body.resolve({ html: "B private" });
  assert.deepEqual(await (await parsing).json(), { error: "session_changed" });
  assert.ok(f.controller.current());
});

test("server session changed hides captured account but conflict does not and no replay is sent", async () => {
  const f = fixture();
  await f.controller.refresh();
  let error = "conflict",
    calls = 0;
  const a = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async () => {
      calls++;
      return Response.json({ error }, { status: 409 });
    },
  });
  assert.equal((await a.transport(project + "/draft", { method: "POST", body: "{}" })).status, 409);
  assert.equal(a.contextIsCurrent(), true);
  error = "session_changed";
  assert.deepEqual(await (await a.transport(project)).json(), { error: "session_changed" });
  assert.equal(f.controller.current(), null);
  assert.equal(a.contextIsCurrent(), false);
  assert.equal((await a.transport(project)).status, 409);
  assert.equal(calls, 2);
});

test("save controller retains pending metadata after mismatched account dispatch, never auto-resends", async () => {
  const f = fixture();
  await f.controller.refresh();
  const projectId = project.split("/").at(-1);
  const operationId = receipt.split("/").at(-1);
  let pending = null,
    posts = 0;
  const captured = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async (path, init) => {
      assert.equal(init.headers.get("X-Liveward-Account-Ref"), ref("A"));
      if (init.method === "POST") {
        posts++;
        // Simulated server observes B's cookie while A is displayed.
        return Response.json({ error: "session_changed" }, { status: 409 });
      }
      return Response.json({
        project: { id: projectId, revisionId: null, draftVersion: 0, revision: null },
      });
    },
  });
  const client = createStudioSaveClient({
    mode: "test",
    ...captured,
    allowTransfer: () => true,
    newId: () => operationId,
    journal: {
      read: async () => pending,
      reserve: async (value) => {
        pending = value;
        return true;
      },
      clear: async () => {
        pending = null;
        return true;
      },
    },
  });
  const input = {
    projectId,
    baseRevisionId: null,
    draftVersion: 0,
    html: "<html><body>A private</body></html>",
  };
  assert.deepEqual(await client.save(input), { status: "session_changed" });
  assert.equal(pending.operationId, operationId);
  assert.equal(f.controller.current(), null);
  f.setOwner("B");
  await f.controller.refresh();
  assert.deepEqual(await client.save(input), { status: "session_changed" });
  assert.deepEqual(await client.check(projectId), { status: "session_changed" });
  assert.equal(pending.operationId, operationId);
  assert.equal(posts, 1);
});

function deadlineFixture(f, transport, extra = {}) {
  let now = 10;
  const timers = new Map();
  let next = 0;
  const capture = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport,
    deadlineMs: 100,
    clock: () => now,
    setTimer: (fn) => {
      timers.set(++next, fn);
      return next;
    },
    clearTimer: (timer) => timers.delete(timer),
    ...extra,
  });
  return {
    ...capture,
    time: (value) => {
      now = value;
    },
    expire: () => {
      now = 110;
      for (const fn of [...timers.values()]) fn();
    },
    timers: () => timers.size,
  };
}

for (const phase of ["headers", "body"]) {
  for (const reason of ["deadline", "invalidate", "refresh", "dispose"]) {
    test(`stalled ${phase}: ${reason} settles even if transport ignores AbortSignal`, async () => {
      const f = fixture();
      await f.controller.refresh();
      const pending = deferred();
      const entered = deferred();
      let signal,
        cancelled = 0;
      const response = {
        status: 200,
        body: {
          cancel: async () => {
            cancelled++;
          },
        },
        json: () => {
          entered.resolve();
          return pending.promise;
        },
      };
      const c = deadlineFixture(f, (_path, init) => {
        signal = init.signal;
        if (phase === "headers") {
          entered.resolve();
          return pending.promise;
        }
        return response;
      });
      const action = c.transport(project);
      await entered.promise;
      assert.equal(signal.aborted, false);
      if (reason === "deadline") c.expire();
      if (reason === "invalidate") f.controller.invalidate();
      if (reason === "refresh") {
        f.setOwner("B");
        await f.controller.refresh();
      }
      if (reason === "dispose") f.controller.dispose();
      const result = await action;
      assert.equal(result.status, reason === "deadline" ? 503 : 409);
      assert.deepEqual(await result.json(), {
        error: reason === "deadline" ? "outcome_unconfirmed" : "session_changed",
      });
      assert.equal(signal.aborted, true);
      assert.equal(c.timers(), 0);
      pending.resolve(phase === "headers" ? response : { html: "old private data" });
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(cancelled >= 1);
      if (reason === "refresh") assert.ok(f.controller.current());
      if (reason === "deadline") assert.equal(c.contextIsCurrent(), true);
    });
  }
}

for (const phase of ["headers", "body"]) {
  for (const time of [110, 9, NaN]) {
    test(`late ${phase} rejects elapsed deadline or invalid clock (${time}) without timer delivery`, async () => {
      const f = fixture();
      await f.controller.refresh();
      const pending = deferred(),
        entered = deferred();
      const response = {
        status: 200,
        json: () => {
          entered.resolve();
          return pending.promise;
        },
      };
      const c = deadlineFixture(f, () => {
        if (phase === "headers") {
          entered.resolve();
          return pending.promise;
        }
        return response;
      });
      const action = c.transport(project);
      await entered.promise;
      c.time(time);
      pending.resolve(phase === "headers" ? Response.json({ ok: true }) : { ok: true });
      assert.equal((await action).status, 503);
      assert.equal(c.contextIsCurrent(), true);
      assert.equal(c.timers(), 0);
    });
  }
}

test("a completed response remains fenced at consumption and its timer is removed", async () => {
  const f = fixture();
  await f.controller.refresh();
  const c = deadlineFixture(f, () => Response.json({ secret: "old" }));
  const response = await c.transport(project);
  assert.equal(c.timers(), 0);
  f.setOwner("B");
  await f.controller.refresh();
  assert.deepEqual(await response.json(), { error: "session_changed" });
});

test("invalid deadline or failed timer setup never dispatches", async () => {
  const f = fixture();
  await f.controller.refresh();
  let calls = 0;
  const transport = () => {
    calls++;
    return Response.json({});
  };
  for (const deadlineMs of [0, -1, 60001, 1.5, NaN])
    assert.throws(() => deadlineFixture(f, transport, { deadlineMs }), /deadline/);
  const c = deadlineFixture(f, transport, {
    setTimer: () => {
      throw Error("timer");
    },
  });
  assert.equal((await c.transport(project)).status, 503);
  assert.equal(calls, 0);
});

test("late server session-ended after timeout cannot invalidate the current verified account", async () => {
  const f = fixture();
  await f.controller.refresh();
  const pending = deferred();
  const c = deadlineFixture(f, () => pending.promise);
  const action = c.transport(project);
  c.expire();
  assert.equal((await action).status, 503);
  pending.resolve(Response.json({ error: "session_ended" }, { status: 401 }));
  await Promise.resolve();
  assert.equal(c.contextIsCurrent(), true);
});

test("timed-out POST keeps original receipt metadata and explicit check never replays", async () => {
  const f = fixture();
  await f.controller.refresh();
  const projectId = project.split("/").at(-1);
  const operationId = receipt.split("/").at(-1);
  let pending = null,
    posts = 0,
    checks = 0;
  const posted = deferred(),
    stalled = deferred();
  const c = deadlineFixture(f, (path, init) => {
    if (init.method === "POST") {
      posts++;
      posted.resolve();
      return stalled.promise;
    }
    if (path === receipt) {
      checks++;
      return Response.json({ status: "not_recorded" });
    }
    return Response.json({
      project: { id: projectId, revisionId: null, draftVersion: 0, revision: null },
    });
  });
  const client = createStudioSaveClient({
    mode: "test",
    ...c,
    allowTransfer: () => true,
    newId: () => operationId,
    journal: {
      read: async () => pending,
      reserve: async (value) => {
        pending = value;
        return true;
      },
      clear: async () => {
        pending = null;
        return true;
      },
    },
  });
  const input = {
    projectId,
    baseRevisionId: null,
    draftVersion: 0,
    html: "<html><body>A private</body></html>",
  };
  const saving = client.save(input);
  await posted.promise;
  c.expire();
  assert.deepEqual(await saving, { status: "outcome_unconfirmed" });
  assert.equal(pending.operationId, operationId);
  assert.equal("html" in pending, false);
  assert.deepEqual(await client.save(input), { status: "pending_operation" });
  assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
  assert.equal(posts, 1);
  assert.equal(checks, 1);
  assert.equal(pending.operationId, operationId);
  stalled.resolve(Response.json({ revisionId: projectId, draftVersion: 1 }));
  await Promise.resolve();
  assert.equal(pending.operationId, operationId);
});

test("pre-dispatch invalid clock cannot transfer a draft", async () => {
  const f = fixture();
  await f.controller.refresh();
  let calls = 0;
  const c = deadlineFixture(
    f,
    () => {
      calls++;
      return Response.json({});
    },
    { clock: () => NaN },
  );
  assert.equal((await c.transport(project + "/draft", { method: "POST", body: "{}" })).status, 503);
  assert.equal(calls, 0);
  assert.equal(c.timers(), 0);
});

test("expired binding cancels an outstanding read when the controller observes expiry", async () => {
  const f = fixture();
  await f.controller.refresh();
  const c = deadlineFixture(f, () => new Promise(() => {}));
  const action = c.transport(project);
  f.time(2000);
  assert.equal(f.controller.current(), null);
  assert.equal((await action).status, 409);
  assert.equal(c.timers(), 0);
});

test("explicit transport close aborts current request without invalidating a sibling capture", async () => {
  const f = fixture();
  await f.controller.refresh();
  let signal;
  const deferredResponse = deferred();
  const capture = (transport) =>
    captureBoundStudioTransport({ mode: "test", controller: f.controller, transport });
  const old = capture(async (_, init) => {
    signal = init.signal;
    return deferredResponse.promise;
  });
  const sibling = capture(async () => Response.json({ ok: true }));
  const request = old.transport(project);
  assert.equal(signal.aborted, false);
  old.close();
  old.close();
  assert.equal(signal.aborted, true);
  assert.equal(old.contextIsCurrent(), false);
  assert.deepEqual(await (await request).json(), { error: "session_changed" });
  assert.deepEqual(await (await old.transport(project)).json(), { error: "session_changed" });
  assert.deepEqual(await (await sibling.transport(project)).json(), { ok: true });
  assert.equal(sibling.contextIsCurrent(), true);
  deferredResponse.resolve(Response.json({ private: "old" }));
  sibling.close();
});

test("explicit close also fences a parsed response consumed later", async () => {
  const f = fixture();
  await f.controller.refresh();
  const capture = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async () => Response.json({ private: "old" }),
  });
  const result = await capture.transport(project);
  capture.close();
  assert.deepEqual(await result.json(), { error: "session_changed" });
  assert.ok(f.controller.capture());
});

test("close during submitted save retains original receipt for a fresh read-only check", async () => {
  const f = fixture();
  await f.controller.refresh();
  const id = project.split("/").at(-1);
  const op = "22222222-2222-4222-8222-222222222222";
  const revision = "33333333-3333-4333-8333-333333333333";
  const html = "<html><body>original edits</body></html>";
  let record = null,
    committed = false,
    posts = 0,
    signal;
  const entered = deferred(),
    response = deferred();
  const journal = {
    read: async () => record,
    reserve: async (value) => {
      if (record) return false;
      record = value;
      return true;
    },
    clear: async (_, operation) => {
      if (record?.operationId !== operation) return false;
      record = null;
      return true;
    },
  };
  const transport = async (path, init) => {
    if (init.method === "POST") {
      posts++;
      committed = true;
      signal = init.signal;
      entered.resolve();
      return response.promise;
    }
    if (path === receipt)
      return Response.json({ status: "recorded", revisionId: revision, draftVersion: 1 });
    return Response.json({
      project: {
        id,
        revisionId: committed ? revision : null,
        draftVersion: committed ? 1 : 0,
        revision: committed ? { id: "rev-" + revision, documentContractVersion: 1, html } : null,
      },
    });
  };
  const make = () => {
    const lease = captureBoundStudioTransport({
      mode: "test",
      controller: f.controller,
      transport,
    });
    return {
      lease,
      client: createStudioSaveClient({
        mode: "test",
        ...lease,
        journal,
        allowTransfer: () => true,
        newId: () => op,
      }),
    };
  };
  const first = make();
  const saving = first.client.save({ projectId: id, baseRevisionId: null, draftVersion: 0, html });
  await entered.promise;
  first.lease.close();
  assert.equal(signal.aborted, true);
  assert.deepEqual(await saving, { status: "session_changed" });
  assert.equal(record.operationId, op);
  assert.equal(posts, 1);
  response.resolve(Response.json({ revisionId: revision, draftVersion: 1 }));
  const fresh = make();
  assert.equal((await fresh.client.check(id)).status, "confirmed");
  assert.equal(record, null);
  assert.equal(posts, 1);
  fresh.lease.close();
});

test("dashboard representation forwards only the exact read-only list Accept", async () => {
  const f = fixture();
  await f.controller.refresh();
  const calls = [];
  const captured = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async (path, init) => {
      calls.push({ path, headers: init.headers });
      return Response.json({ ok: true });
    },
  });
  const headers = {
    Accept: "application/vnd.liveward.dashboard+json",
    Authorization: "synthetic",
    "X-Liveward-Account-Ref": ref("B"),
  };
  await captured.transport("/api/projects", { headers });
  assert.equal(calls.at(-1).headers.get("Accept"), headers.Accept);
  assert.equal(calls.at(-1).headers.get("Authorization"), null);
  assert.equal(calls.at(-1).headers.get("X-Liveward-Account-Ref"), ref("A"));
  await captured.transport(project, { headers });
  assert.equal(calls.at(-1).headers.get("Accept"), null);
  await captured.transport("/api/projects", { headers: { Accept: "text/html" } });
  assert.equal(calls.at(-1).headers.get("Accept"), null);
  captured.close();
});

test("reviewed production mode permits only exact version preview/restore paths", async () => {
  const f = fixture();
  await f.controller.refresh();
  const calls = [];
  const transport = async (path, init) => {
    calls.push({ path, method: init.method, ref: init.headers.get("X-Liveward-Account-Ref") });
    return Response.json({ ok: true });
  };
  const c = captureBoundStudioTransport({
    mode: PRODUCTION_STUDIO_MODE,
    controller: f.controller,
    transport,
  });
  const source = project + "/history/22222222-2222-4222-8222-222222222222";
  assert.equal((await c.transport(source, { method: "GET" })).status, 200);
  assert.equal(
    (await c.transport(source + "/restore", { method: "POST", body: "{}" })).status,
    200,
  );
  assert.equal((await c.transport(source + "/restore", { method: "GET" })).status, 400);
  assert.equal(
    (await c.transport(source + "/restore?other=1", { method: "POST", body: "{}" })).status,
    400,
  );
  assert.deepEqual(
    calls.map((x) => [x.method, x.ref]),
    [
      ["GET", ref("A")],
      ["POST", ref("A")],
    ],
  );
  assert.equal(
    captureBoundStudioTransport({ mode: "public", controller: f.controller, transport }),
    null,
  );
  c.close();
});

test("metadata transport allows only the scoped methods, preserves pause and fences identity", async () => {
  const f = fixture(),
    calls = [];
  await f.controller.refresh();
  const c = captureBoundStudioTransport({
    mode: "test",
    controller: f.controller,
    transport: async (path, init) => {
      calls.push([path, init]);
      return init.method === "PATCH"
        ? Response.json({ error: "metadata_paused" }, { status: 409 })
        : Response.json({ ok: true });
    },
  });
  const meta = project + "/metadata",
    operation = meta + "/operations/22222222-2222-4222-8222-222222222222";
  assert.equal((await c.transport(meta)).status, 200);
  assert.equal((await c.transport(operation)).status, 200);
  assert.equal((await c.transport(meta + "/check", { method: "POST", body: "{}" })).status, 200);
  assert.deepEqual(await (await c.transport(meta, { method: "PATCH", body: "{}" })).json(), {
    error: "metadata_paused",
  });
  for (const path of [meta + "/operations/not-an-id", meta + "?owner=B", meta + "/check"])
    assert.equal((await c.transport(path)).status, 400);
  assert.equal((await c.transport(operation, { method: "POST", body: "{}" })).status, 400);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c[1].headers.get("X-Liveward-Account-Ref") === ref("A")));
  f.setOwner("B");
  await f.controller.refresh();
  assert.deepEqual(await (await c.transport(meta)).json(), { error: "session_changed" });
  assert.equal(calls.length, 4);
});
