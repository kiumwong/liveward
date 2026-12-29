import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { captureBoundStudioTransport } from "../src/workspace/studio-bound-transport.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { createStudioMount } from "../public/workspace-mount.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { fixtureRestoreJournal } from "./fixtures/project-restore-journal.mjs";
import { fakeDoc, findText } from "./fixtures/restore-mount-dom.mjs";

const uid = () => crypto.randomUUID();
const origin = "https://studio.example.invalid";
const html = (label) => "<html><body>" + label + "</body></html>";

test("actual local D1 candidate router and Studio history mount recover a lost restore receipt after reload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw60-d1-history-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "history-fixture",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "history-d1" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default {fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  await db.batch(
    [
      ...googleAccountSchema,
      ...publicOAuthSchema,
      ...publicCallbackSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
    ].map((sql) => db.prepare(sql)),
  );
  const account = uid(),
    session = Buffer.alloc(32, 7).toString("base64url"),
    digest = await digestToken(session),
    now = Date.now();
  const state = "synthetic-history";
  await db.batch([
    db
      .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
      .bind(account, "https://accounts.google.com", account),
    db
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
      .bind(digest, account, now + 300000),
    db
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
      .bind(state, "challenge", "proof", "browser", "", "", now - 1000, now + 300000),
    db.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").bind(state, digest),
  ]);
  // Actual candidate route composition and real Workerd D1 service; no generation.
  const route = createAccountWorkspaceCandidateRouter({
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32).fill(8),
    ledgerForRequest: () => {
      throw Error("No generation in history fixture");
    },
    readQuota: () => {
      throw Error("No quota calls in history fixture");
    },
    provider: {
      run: () => {
        throw Error("No provider calls in history fixture");
      },
    },
  });
  const env = {
    DB: db,
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_HISTORY_RESTORE_ENABLED: "true",
  };
  let restoreWrites = 0,
    dropRestore = false;
  const requests = [];
  const transport = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", "__Host-liveward_session=" + session);
    headers.set("Origin", origin);
    const method = init.method ?? "GET";
    requests.push({ path, method });
    const response = await route(new Request(origin + path, { ...init, headers }), env);
    if (method === "POST" && path.endsWith("/restore")) {
      restoreWrites++;
      if (dropRestore) {
        assert.equal(response.status, 200);
        throw Error("Synthetic lost response after commit");
      }
    }
    return response;
  };
  const binding = await (await transport("/api/workspace/account-binding")).json();
  const accountRef = binding.accountRef;
  assert.equal(binding.status, "authenticated");
  const write = (path, body) =>
    transport(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Account-Ref": accountRef,
      },
      body: JSON.stringify(body),
    });
  const read = (path) => transport(path, { headers: { "X-Liveward-Account-Ref": accountRef } });
  const created = await write("/api/projects", {
    operationId: uid(),
    title: "Cafe",
    brief: "Cafe",
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const path = "/api/projects/" + project.id;
  const first = await (
    await write(path + "/draft", {
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      document: { documentContractVersion: 1, html: html("One") },
    })
  ).json();
  const second = await (
    await write(path + "/draft", {
      operationId: uid(),
      baseRevisionId: first.revisionId,
      draftVersion: 1,
      document: { documentContractVersion: 1, html: html("Two") },
    })
  ).json();
  assert.equal(second.draftVersion, 2);

  // Same five-field journal port retained across the replacement page.
  // No claim of native IndexedDB/browser persistence in this fixture.
  const journal = fixtureRestoreJournal();
  const makePage = async () => {
    const controller = createStudioBindingController({
      mode: "test",
      clock: () => Date.now(),
      setTimer: () => 1,
      clearTimer: () => {},
      hide: () => {},
      readBinding: async () => (await transport("/api/workspace/account-binding")).json(),
    });
    await controller.refresh();
    const captureClient = async () => {
      const captured = captureBoundStudioTransport({ mode: "test", controller, transport });
      return {
        ...captured,
        client: createStudioSaveClient({
          mode: "test",
          ...captured,
          journal,
          allowTransfer: () => true,
        }),
        journal,
        restoreTransport: captured.transport,
      };
    };
    const doc = fakeDoc();
    let draft = "";
    const getIdentity = () => controller.readIdentity();
    const mount = createStudioMount({
      document: doc,
      fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }),
      flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
      now: () => Date.now(),
      events: doc.createElement("window"),
      storage: null,
      channel: null,
      timers: { setTimeout: () => 1, clearTimeout: () => {} },
      captureClient,
      historyRestoreEnabled: true,
      verifiedWorkspacePorts: {
        getIdentity,
        refresh: async () => getIdentity(),
        refreshState: () => null,
        readCreationPending: async () => ({ status: "none" }),
        currentBuffer: () => null,
      },
      getDraftHtml: () => draft,
      setDraftHtml: (value) => {
        draft = value;
      },
    });
    assert.equal((await mount.refreshIdentity()).accepted, true);
    assert.equal((await mount.refreshProjects()).action, "accept");
    assert.equal((await mount.open({ projectId: project.id })).action, "opened");
    return {
      mount,
      doc,
      controller,
      html: () => draft,
      edit: (value) => {
        draft = value;
        mount.edit(value);
      },
    };
  };
  const wait = async (predicate) => {
    const until = Date.now() + 3000;
    while (!predicate()) {
      assert.ok(Date.now() < until, "UI did not settle");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const page = await makePage();
  assert.equal(page.html(), html("Two"));
  assert.equal((await page.mount.history()).stale, false);
  findText(page.doc.main, "Preview version").click();
  await wait(() => {
    const el = findText(page.doc.main, "Restore as new draft");
    return el && !el.hidden;
  });
  dropRestore = true;
  findText(page.doc.main, "Restore as new draft").click();
  await wait(() => {
    const el = findText(page.doc.main, "Check restore status");
    return el && !el.hidden;
  });
  assert.equal(restoreWrites, 1);
  const record = await journal.read(project.id);
  assert.ok(record);
  assert.equal(page.html(), html("Two"));
  const committed = (await (await read(path)).json()).project;
  assert.equal(committed.draftVersion, 3);
  assert.equal(committed.revision.html, html("One"));
  // Simulate a fresh page/lease and Check an existing receipt after reload.
  page.controller.dispose();
  dropRestore = false;
  const fresh = await makePage();
  assert.equal(fresh.html(), html("One"));
  const before = requests.length;
  const checked = await fresh.mount.checkSaveStatus();
  assert.equal(checked.unknown, false);
  assert.equal(await journal.read(project.id), null);
  assert.ok(requests.slice(before).every((row) => row.method === "GET"));
  assert.equal(restoreWrites, 1);
  assert.ok(
    ["opened", "reloaded", "already_open"].includes(
      (await fresh.mount.open({ projectId: project.id })).action,
    ),
  );
  assert.equal(fresh.mount.readCanonicalHead().revisionId, committed.revisionId);
  fresh.edit(html("After reload"));
  assert.equal((await fresh.mount.save()).kind, "saved");
  const saved = (await (await read(path)).json()).project;
  assert.equal(saved.draftVersion, 4);
  assert.equal(saved.revision.html, html("After reload"));
  assert.equal((await (await read(path + "/history")).json()).revisions.length, 4);
  fresh.controller.dispose();
});
