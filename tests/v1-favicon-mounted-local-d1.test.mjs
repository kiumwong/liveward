import test from "node:test";
import assert from "node:assert/strict";
import { prepareNewSavedFavicon } from "../public/v1-favicon.mjs";
import { stripSavedFaviconMarker } from "../public/v1-favicon-marker.mjs";
import { repairDocument } from "../public/design.js";
import { createHash } from "node:crypto";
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
import { createPageBuilder } from "../src/public-page.mjs";
import { publishable, BADGE_HTML } from "../src/badge.mjs";
import { artifactDigest, SCHEMA_PROJECTION } from "../src/publication.mjs";
import {
  createWorkspacePublisher,
  workspacePublicationSchema,
} from "../src/workspace/publication.mjs";

const uid = () => crypto.randomUUID();
const origin = "https://studio.example.invalid";
const html = (label) =>
  "<!doctype html><html><head><title>" +
  label +
  "</title></head><body><h1>" +
  label +
  "</h1></body></html>";
const icon = (result) => result.html.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];

test("actual local Workerd D1 router + Studio mount: favicon Save/Check, restore, confirmed download adapter", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lw60-d1-history-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "history-fixture",
          compatibilityDate: "2025-05-05",
          env: {
            DB: { type: "d1", id: "history-d1" },
            PUBLIC: { type: "d1", id: "local-projection" },
          },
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
  const projection = await mf.getD1Database("PUBLIC");
  await projection.batch(
    SCHEMA_PROJECTION.split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => projection.prepare(s)),
  );
  await db.batch(
    [
      ...googleAccountSchema,
      ...publicOAuthSchema,
      ...publicCallbackSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
      ...workspacePublicationSchema,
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
  let saveWrites = 0,
    dropSave = false;
  let restoreWrites = 0;
  const requests = [];
  const transport = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", "__Host-liveward_session=" + session);
    headers.set("Origin", origin);
    const method = init.method ?? "GET";
    requests.push({ path, method });
    const response = await route(new Request(origin + path, { ...init, headers }), env);
    if (method === "POST" && path.endsWith("/draft")) {
      saveWrites++;
      if (dropSave) {
        assert.equal(response.status, 200);
        dropSave = false;
        throw Error("Synthetic lost save response after commit");
      }
    }
    if (method === "POST" && path.endsWith("/restore")) {
      restoreWrites++;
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
          allowTransfer: (value) => mount.authorizeCloudDraftTransfer(value),
        }),
        journal,
        restoreTransport: captured.transport,
      };
    };
    const doc = fakeDoc();
    const create = doc.createElement;
    // Controlled fixture DOM, not a native browser parser. Keep the exact
    // source received for preview so this proves the real bound D1 read.
    let previewSource = null;
    doc.createElement = (tag) => {
      if (tag !== "template") return create(tag);
      const content = {
        childNodes: [],
        querySelector: () => ({
          textContent: "Orchard",
          namespaceURI: "http://www.w3.org/1999/xhtml",
        }),
      };
      return {
        content,
        set innerHTML(value) {
          previewSource = value;
          content.childNodes = [{ nodeType: 3, textContent: "Orchard" }];
        },
      };
    };
    const listeners = new Map();
    doc.addEventListener = (type, fn) => listeners.set(type, fn);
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
      dashboardV8Enabled: true,
      savedFaviconEnabled: true,
      applyFirstSaveHtml: (original, prepared, projectId) => {
        if (original !== draft || projectId !== project.id) return false;
        draft = prepared;
        return true;
      },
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
    listeners.get("liveward:stage")({ detail: "projects" });
    await mount.refreshProjects();
    const button = findText(
      doc.main,
      (await (await read(path)).json()).project.revisionId ? "Edit website" : "Continue idea",
    );
    assert.ok(button, "My websites contains the exact saved/empty card");
    const preview = findText(doc.main, "Preview");
    if (preview) {
      const beforePreview = requests.length;
      preview.click();
      const deadline = Date.now() + 3000;
      while (previewSource === null) {
        assert.ok(Date.now() < deadline, "Saved preview did not settle");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(requests.slice(beforePreview).every((row) => row.method === "GET"));
      assert.equal(requests.length - beforePreview, 1, "only selected website read");
      assert.equal(mount.readCanonicalHead(), null, "preview never opens the editor");
      const exact = (await (await read(path)).json()).project.revision.html;
      assert.equal(previewSource, exact, "preview source is exact confirmed saved HTML");
    } else {
      assert.equal((await (await read(path)).json()).project.revisionId, null);
    }
    button.click();
    const deadline = Date.now() + 3000;
    while (!mount.readCanonicalHead()) {
      assert.ok(Date.now() < deadline, "Continue idea did not settle");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(mount.readCanonicalHead().projectId, project.id);
    listeners.get("liveward:stage")({ detail: "editor" });
    return {
      mount,
      doc,
      controller,
      async download() {
        const confirmed = await mount.readConfirmedFaviconArtifact(repairDocument);
        const output = confirmed ?? repairDocument(stripSavedFaviconMarker(draft)).html;
        return { ok: confirmed !== null, html: output };
      },
      html: () => draft,
      // Generation commits directly to the app buffer before any explicit edit notification.
      receiveGenerated: (value) => {
        draft = value;
      },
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
  assert.equal(page.mount.readCanonicalHead().draftVersion, 0);
  assert.equal(page.mount.readCanonicalHead().revisionId, null);
  const generatedWithImage = html("Orchard").replace(
    "</body>",
    '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></body>',
  );
  const expected = await prepareNewSavedFavicon(generatedWithImage, { siteName: "Cafe" });
  page.receiveGenerated(generatedWithImage);
  assert.equal((await page.download()).html.includes("liveward-favicon-v1"), false);
  // #280: generated embedded pictures are included by pressing Save.
  // Before Save an idea record exists, but no website revision has been written.
  assert.equal(saveWrites, 0);
  const onlyIdea = (await (await read(path)).json()).project;
  assert.equal(onlyIdea.revisionId, null);
  assert.equal(onlyIdea.draftVersion, 0);
  assert.equal(onlyIdea.revision, null);
  assert.equal(page.doc.main.querySelector("#workspaceImageConsent"), null);
  // One explicit Save, even with a lost acknowledgement, persists the
  // exact website and picture bytes under the approved new flow.
  dropSave = true;
  assert.equal((await page.mount.save()).unknown, true);
  const record = await journal.read(project.id);
  assert.equal(record.contentHash, createHash("sha256").update(expected).digest("hex"));
  {
    const local = await page.download();
    assert.equal(local.ok, false);
    assert.equal(local.html.includes("liveward-favicon-v1"), false);
    assert.equal(icon(local), undefined);
  }
  assert.equal(saveWrites, 1);
  const committed = (await (await read(path)).json()).project;
  assert.equal(committed.revision.html, expected);
  const before = requests.length;
  const checked = await page.mount.checkSaveStatus();
  assert.equal(checked.unknown, false);
  assert.equal(await journal.read(project.id), null);
  assert.ok(requests.slice(before).every((row) => row.method === "GET"));
  assert.equal(saveWrites, 1);
  const firstDownload = await page.download();
  assert.equal(firstDownload.ok, true);
  const firstIcon = icon(firstDownload);
  assert.ok(firstIcon);
  assert.equal(firstDownload.html.includes("liveward-favicon-v1"), false);
  // Actual local publisher uses owner-scoped saved version and existing artifact
  // recorder/projection. No real deploy, network or public address check.
  const build = createPageBuilder({
    planOf: async () => "free",
    badge: publishable,
    savedFavicon: true,
  });
  const publisher = createWorkspacePublisher({
    db,
    projection,
    build,
    limits: async () => ({ accountSites: 1, totalSites: 10 }),
    check: () => {
      throw Error("No real hosting evidence in local fixture");
    },
  });
  const actor = { sessionDigest: digest, now };
  const originalHead = page.mount.readCanonicalHead();
  const originalRequest = { projectId: project.id, revisionId: originalHead.revisionId };
  const reviewed = await publisher.review(actor, originalRequest);
  assert.equal(icon(reviewed), firstIcon);
  assert.equal(reviewed.html.includes("liveward-favicon-v1"), false);
  assert.equal(reviewed.digest, await artifactDigest(reviewed.html));
  assert.equal(reviewed.html.split(BADGE_HTML).length - 1, 1);
  const ordinary = await createPageBuilder({ planOf: async () => "free", badge: publishable })(
    stripSavedFaviconMarker(expected),
    { owner: account },
  );
  const withoutIcon = reviewed.html.replace(
    /\n<link rel="icon" type="image\/png" sizes="32x32" data-liveward-favicon="v1" href="data:image\/png;base64,[A-Za-z0-9+/=]+">/,
    "",
  );
  assert.equal(withoutIcon, ordinary, "badge and ordinary repaired output unchanged");
  assert.equal((await projection.prepare("SELECT COUNT(*) n FROM public_sites").first()).n, 0);
  const req = {
    ...originalRequest,
    kind: "publish",
    expectedEpoch: 0,
    opKey: uid(),
    reviewedDigest: reviewed.digest,
    address: "orchard-fixture",
  };
  await assert.rejects(
    publisher.change(actor, { ...req, reviewedDigest: await artifactDigest(ordinary) }),
    { code: "review_changed" },
  );
  assert.equal((await projection.prepare("SELECT COUNT(*) n FROM public_sites").first()).n, 0);
  await publisher.change(actor, req);
  const projected = () =>
    projection.prepare("SELECT * FROM public_sites WHERE site_id='orchard-fixture'").first();
  const published = await projected();
  assert.equal(published.html, reviewed.html);
  assert.equal(published.revision_id, originalHead.revisionId);
  assert.equal(
    (
      await db
        .prepare("SELECT html FROM publication_artifacts WHERE op_key=?")
        .bind(req.opKey)
        .first()
    ).html,
    reviewed.html,
  );
  // A replay of the exact reviewed operation cannot change the published bytes.
  await publisher.change(actor, req);
  assert.equal((await projected()).html, reviewed.html);
  page.edit(expected.replace("<h1>Orchard</h1>", "<h1>Edited</h1>"));
  {
    const local = await page.download();
    assert.equal(local.ok, false);
    assert.equal(local.html.includes("liveward-favicon-v1"), false);
    assert.equal(icon(local), undefined);
  }
  assert.equal((await page.mount.save()).kind, "saved");
  assert.equal(saveWrites, 2);
  assert.equal((await projected()).html, reviewed.html, "private edit does not alter projection");
  const secondHead = page.mount.readCanonicalHead();
  const editedReview = await publisher.review(actor, {
    projectId: project.id,
    revisionId: secondHead.revisionId,
  });
  assert.match(editedReview.html, /<h1>Edited<\/h1>/);
  assert.equal(icon(editedReview), firstIcon);
  assert.notEqual(editedReview.digest, reviewed.digest);
  assert.equal((await projected()).html, reviewed.html, "private review remains read-only");
  assert.equal((await page.mount.history()).stale, false);
  findText(page.doc.main, "Preview version").click();
  await wait(() => {
    const el = findText(page.doc.main, "Restore as new draft");
    return el && !el.hidden;
  });
  findText(page.doc.main, "Restore as new draft").click();
  await wait(() => page.mount.readCanonicalHead()?.draftVersion === 3);
  assert.equal(restoreWrites, 1);
  assert.equal(page.html(), expected);
  assert.equal(icon(await page.download()), firstIcon);
  const restoredHead = page.mount.readCanonicalHead();
  assert.notEqual(restoredHead.revisionId, originalHead.revisionId);
  const restoredReview = await publisher.review(actor, {
    projectId: project.id,
    revisionId: restoredHead.revisionId,
  });
  assert.deepEqual(
    restoredReview,
    reviewed,
    "restored identical saved bytes have identical artifact/digest",
  );
  await publisher.change(actor, {
    projectId: project.id,
    revisionId: restoredHead.revisionId,
    kind: "publish",
    expectedEpoch: 1,
    opKey: uid(),
    reviewedDigest: restoredReview.digest,
  });
  assert.equal((await projected()).revision_id, restoredHead.revisionId);
  assert.equal((await projected()).html, reviewed.html);
  page.controller.dispose();
  const fresh = await makePage();
  assert.equal(fresh.html(), expected);
  assert.equal(icon(await fresh.download()), firstIcon);
  assert.equal((await (await read(path + "/history")).json()).revisions.length, 3);
  // Exact current-head mismatch must fall back to the old offline export
  // without the marker or generated icon; no read after owner invalidation.
  const stale = await write(path + "/draft", {
    operationId: uid(),
    baseRevisionId: fresh.mount.readCanonicalHead().revisionId,
    draftVersion: 3,
    document: { documentContractVersion: 1, html: html("Other") },
  });
  assert.equal(stale.status, 200);
  const newHead = (await stale.json()).revisionId;
  const legacy = await publisher.review(actor, { projectId: project.id, revisionId: newHead });
  assert.equal(icon(legacy), undefined);
  assert.equal(legacy.html.includes("liveward-favicon-v1"), false);
  assert.equal((await projected()).html, reviewed.html);
  const fallback = await fresh.download();
  assert.equal(fallback.ok, false);
  assert.equal(icon(fallback), undefined);
  assert.equal(fallback.html.includes("liveward-favicon-v1"), false);
  fresh.controller.invalidate();
  const noRead = requests.length;
  assert.equal(await fresh.mount.readConfirmedFaviconArtifact(repairDocument), null);
  assert.equal(requests.length, noRead);
  fresh.controller.dispose();
});
