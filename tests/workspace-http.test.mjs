import assert from "node:assert/strict";
import test from "node:test";
import { digestToken } from "../src/auth/session.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";

const origin = "https://studio.example.invalid";
const id = "00000000-0000-4000-8000-000000000001";
const operationId = "00000000-0000-4000-8000-000000000002";
const token = "A".repeat(43);
const session = "__Host-liveward_session=" + token;
const now = 1800000000000;
const project = {
  id,
  title: "Cafe",
  brief: "Hours",
  inputVersion: 1,
  revisionId: null,
  draftVersion: 0,
  revision: null,
};
const request = (path, method = "GET", body, extra = {}) =>
  new Request(origin + path, {
    method,
    headers: {
      Cookie: session,
      Origin: origin,
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
function fixture(overrides = {}, mode = "test") {
  const calls = [];
  const store = Object.fromEntries(
    ["list", "readCurrent", "create", "saveBrief"].map((name) => [
      name,
      async (value) => {
        calls.push({ name, value });
        if (overrides[name]) return overrides[name](value);
        return { status: "ok", project, projects: [project] };
      },
    ]),
  );
  return {
    calls,
    run: createWorkspaceHttp({ mode, studioOrigin: origin, store, clock: () => now }),
  };
}
test("default off and public mode do not call storage", async () => {
  for (const mode of ["off", "public", undefined]) {
    const { run, calls } = fixture({}, mode === undefined ? "unknown" : mode);
    assert.equal((await run(request("/api/projects"))).status, 404);
    assert.equal(calls.length, 0);
  }
});
test("missing and duplicate session cookies are rejected before storage", async () => {
  const { run, calls } = fixture();
  for (const Cookie of ["", session + "; " + session])
    assert.equal((await run(request("/api/projects", "GET", undefined, { Cookie }))).status, 401);
  assert.equal(calls.length, 0);
});
test("list and read delegate only digest, trusted time and validated project ID", async () => {
  const { run, calls } = fixture();
  const list = await run(request("/api/projects"));
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("Cache-Control"), "no-store, private");
  assert.equal((await list.json()).projects[0].brief, undefined);
  const read = await run(request("/api/projects/" + id));
  assert.equal((await read.json()).project.brief, "Hours");
  assert.deepEqual(calls[1], {
    name: "readCurrent",
    value: { sessionDigest: await digestToken(token), now, projectId: id },
  });
});
test("reject cross-origin writes and browser-supplied owner identifiers", async () => {
  const { run, calls } = fixture();
  const body = { operationId, title: "Cafe", brief: "Hours" };
  assert.equal(
    (await run(request("/api/projects", "POST", body, { Origin: "https://other.invalid" }))).status,
    403,
  );
  assert.equal(
    (await run(request("/api/projects", "POST", { ...body, owner: "other" }))).status,
    400,
  );
  assert.equal(calls.length, 0);
});
test("create and brief save forward idempotency key and expected version", async () => {
  const { run, calls } = fixture();
  const created = await run(
    request("/api/projects", "POST", { operationId, title: "Cafe", brief: "Hours" }),
  );
  assert.equal(created.status, 201);
  assert.equal(
    (
      await run(
        request("/api/projects/" + id, "PATCH", {
          operationId,
          expectedInputVersion: 1,
          brief: "New hours",
        }),
      )
    ).status,
    200,
  );
  assert.equal(calls[1].value.operationId, operationId);
  assert.equal(calls[1].value.expectedInputVersion, 1);
  assert.equal(calls[1].value.owner, undefined);
});
test("storage authorization and ambiguous acknowledgments fail closed", async () => {
  for (const [status, code] of [
    ["session_ended", 401],
    ["not_found", 404],
    ["conflict", 409],
    ["unknown", 503],
  ]) {
    const { run } = fixture({ readCurrent: () => ({ status }) });
    assert.equal((await run(request("/api/projects/" + id))).status, code);
  }
});
test("oversized input and raw HTML/revision mutations are not admitted", async () => {
  const { run, calls } = fixture();
  assert.equal(
    (
      await run(
        request("/api/projects", "POST", { operationId, title: "Cafe", brief: "x".repeat(33000) }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await run(
        request("/api/projects/" + id, "PATCH", {
          operationId,
          expectedInputVersion: 1,
          brief: "Hours",
          html: "<html></html>",
        }),
      )
    ).status,
    400,
  );
  assert.equal(calls.length, 0);
});
test("operation IDs must be strings, not coercible arrays", async () => {
  const { run, calls } = fixture();
  const response = await run(
    request("/api/projects", "POST", { operationId: [operationId], title: "Cafe", brief: "Hours" }),
  );
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});
test("authorization time is captured after consuming the mutation body", async () => {
  let time = now;
  const body = new ReadableStream({
    pull(controller) {
      time += 1000;
      controller.enqueue(
        new TextEncoder().encode(JSON.stringify({ operationId, title: "Cafe", brief: "Hours" })),
      );
      controller.close();
    },
  });
  let received;
  const run = createWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    clock: () => time,
    store: {
      create: async (value) => {
        received = value;
        return { status: "ok", project };
      },
    },
  });
  const response = await run(
    new Request(origin + "/api/projects", {
      method: "POST",
      duplex: "half",
      headers: {
        Cookie: session,
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
      },
      body,
    }),
  );
  assert.equal(response.status, 201);
  assert.equal(received.now, now + 1000);
});
test("omitted mode stays off without touching storage", async () => {
  const calls = [];
  const store = { list: async () => (calls.push("list"), { status: "ok", projects: [] }) };
  const run = createWorkspaceHttp({ studioOrigin: origin, store, clock: () => now });
  assert.equal((await run(request("/api/projects"))).status, 404);
  assert.equal(calls.length, 0);
});
test("missing mutation header, cross-site fetch and wrong content type are forbidden", async () => {
  const { run, calls } = fixture();
  const body = { operationId, title: "Cafe", brief: "Hours" };
  for (const extra of [
    { "X-Liveward-Mutation": "" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Content-Type": "text/plain" },
  ])
    assert.equal((await run(request("/api/projects", "POST", body, extra))).status, 403);
  assert.equal(calls.length, 0);
});
test("malformed storage results fail closed", async () => {
  for (const override of [
    { list: () => ({ status: "ok", projects: Array(51).fill(project) }) },
    { readCurrent: () => ({ status: "ok", project: { ...project, id: [id] } }) },
    { readCurrent: () => ({ status: "ok", project: { ...project, title: "x".repeat(121) } }) },
  ]) {
    const { run } = fixture(override);
    const path = override.list ? "/api/projects" : "/api/projects/" + id;
    assert.equal((await run(request(path))).status, 503);
  }
});
test("read and save reject a different returned project ID", async () => {
  const other = {
    ...project,
    id: "00000000-0000-4000-8000-000000000003",
    brief: "private fixture",
  };
  const { run, calls } = fixture({
    readCurrent: () => ({ status: "ok", project: other }),
    saveBrief: () => ({ status: "ok", project: other }),
  });
  const path = "/api/projects/" + id;
  const read = await run(request(path));
  const save = await run(
    request(path, "PATCH", {
      operationId,
      expectedInputVersion: 1,
      brief: "New hours",
    }),
  );
  for (const response of [read, save]) {
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "outcome_unconfirmed" });
  }
  assert.equal(calls.length, 2);
});

test("invalid Unicode and exhausted version reject before storage", async () => {
  const { run, calls } = fixture();
  for (const fields of [{ title: "\ud800" }, { title: "Cafe\0" }, { brief: "\udfff" }]) {
    const response = await run(
      request("/api/projects", "POST", {
        operationId,
        title: "Cafe",
        brief: "Hours",
        ...fields,
      }),
    );
    assert.equal(response.status, 400);
  }
  for (const fields of [{ brief: "\ud800" }, { expectedInputVersion: Number.MAX_SAFE_INTEGER }]) {
    const response = await run(
      request("/api/projects/" + id, "PATCH", {
        operationId,
        expectedInputVersion: 1,
        brief: "Hours",
        ...fields,
      }),
    );
    assert.equal(response.status, 400);
  }
  assert.equal(calls.length, 0);
});
test("malformed returned text fails closed", async () => {
  for (const fields of [{ title: "Cafe\0" }, { title: "\ud800" }, { brief: "\udfff" }]) {
    const { run } = fixture({
      readCurrent: () => ({
        status: "ok",
        project: { ...project, ...fields },
      }),
    });
    const response = await run(request("/api/projects/" + id));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "outcome_unconfirmed" });
  }
});

const revisionId = "11111111-2222-4333-8444-555555555555";
const manifest = (over = {}) => ({
  id: "rev-" + revisionId,
  sectionContractVersion: 1,
  sections: [{ id: "hero", kind: "hero", fields: { title: "Cafe" } }],
  ...over,
});
const populated = { ...project, revisionId, draftVersion: 3, revision: manifest() };

test("detail returns the canonical draft; list and acks never carry it", async () => {
  const { run } = fixture({
    readCurrent: () => ({ status: "ok", project: populated }),
    list: () => ({ status: "ok", projects: [populated] }),
    create: () => ({ status: "ok", project: populated }),
    saveBrief: () => ({ status: "ok", project: populated }),
  });
  const detail = await run(request("/api/projects/" + id));
  assert.equal(detail.status, 200);
  assert.deepEqual(await detail.json(), {
    project: {
      id,
      title: "Cafe",
      inputVersion: 1,
      revisionId,
      brief: "Hours",
      draftVersion: 3,
      revision: manifest(),
    },
  });
  const empty = await fixture().run(request("/api/projects/" + id));
  const emptyBody = (await empty.json()).project;
  assert.deepEqual(
    [emptyBody.revisionId, emptyBody.draftVersion, emptyBody.revision],
    [null, 0, null],
  );
  const acks = [
    await run(request("/api/projects")),
    await run(request("/api/projects", "POST", { operationId, title: "Cafe", brief: "Hours" })),
    await run(
      request("/api/projects/" + id, "PATCH", {
        operationId,
        expectedInputVersion: 1,
        brief: "Hours",
      }),
    ),
  ];
  for (const response of acks) {
    assert.ok(response.status === 200 || response.status === 201, String(response.status));
    const body = await response.json();
    for (const p of body.projects ?? [body.project]) {
      assert.equal(Object.hasOwn(p, "draftVersion"), false);
      assert.equal(Object.hasOwn(p, "revision"), false);
      assert.equal(Object.hasOwn(p, "brief"), false);
    }
  }
});

test("malformed canonical drafts return exactly 503", async () => {
  const big = { title: "x".repeat(4000) };
  const cases = {
    "null id, nonzero version": { ...project, draftVersion: 1 },
    "null id, manifest present": { ...project, revision: manifest() },
    "id, null manifest": { ...populated, revision: null },
    "id, zero version": { ...populated, draftVersion: 0 },
    "id, unsafe version": { ...populated, draftVersion: Number.MAX_SAFE_INTEGER },
    "id, mismatched manifest id": {
      ...populated,
      revision: manifest({ id: "rev-11111111-2222-4333-8444-555555555556" }),
    },
    "unsupported contract": { ...populated, revision: manifest({ sectionContractVersion: 2 }) },
    "unknown manifest key": { ...populated, revision: { ...manifest(), extra: 1 } },
    "unknown section metadata": {
      ...populated,
      revision: manifest({
        sections: [{ id: "hero", kind: "hero", fields: { title: "Cafe" }, meta: 1 }],
      }),
    },
    "invalid fields": {
      ...populated,
      revision: manifest({ sections: [{ id: "hero", kind: "hero", fields: { title: 7 } }] }),
    },
    "over 64 KiB": {
      ...populated,
      revision: manifest({
        sections: Array.from({ length: 20 }, (_, i) => ({
          id: "s" + i,
          kind: "text",
          fields: { heading: "h", body: big.title },
        })),
      }),
    },
    "wrong project id": { ...populated, id: operationId },
  };
  for (const [name, value] of Object.entries(cases)) {
    const { run } = fixture({ readCurrent: () => ({ status: "ok", project: value }) });
    const response = await run(request("/api/projects/" + id));
    assert.equal(response.status, 503, name);
    assert.deepEqual(await response.json(), { error: "outcome_unconfirmed" }, name);
  }
  for (const [status, code] of [
    ["session_ended", 401],
    ["not_found", 404],
    ["conflict", 409],
  ]) {
    const { run } = fixture({ readCurrent: () => ({ status }) });
    assert.equal((await run(request("/api/projects/" + id))).status, code, status);
  }
});
