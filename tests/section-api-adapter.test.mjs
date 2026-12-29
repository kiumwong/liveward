import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";

// Synthetic server double implementing Claude's #69 shapes as relayed
// (8096519010) + Dot's distinct nothing_to_undo code (8096628563).
// It is a test double, not the production API. Ordinary workflow
// fixture: hero changes.title, contact must stay identical.
const manifest = () => ({
  sections: [
    { id: "hero", kind: "hero", fields: { title: "Old heading", subtitle: "Sub" } },
    { id: "contact", kind: "contact", fields: { title: "Contact", body: "Call us" } },
  ],
});
const render = (m) =>
  m.sections.map((s) => `<section id="${s.id}"><h2>${s.fields.title}</h2></section>`).join("");

function createSyntheticServer({ structured = true } = {}) {
  const revisions = [{ id: "rev-1", manifest: manifest() }];
  let index = 0;
  let draftVersion = 1;
  let revSeq = 1;
  const receipts = new Map();
  const calls = [];
  const server = {
    calls,
    hooks: {}, // test injection: onCall(call) may return/throw to override
    get draftVersion() {
      return draftVersion;
    },
    get revisionId() {
      return revisions[index].id;
    },
    get manifest() {
      return structuredClone(revisions[index].manifest);
    },
    posts: (path) => calls.filter((c) => c.method === "POST" && c.path === path),

    async transport(call) {
      calls.push(structuredClone(call));
      if (server.hooks.onCall) {
        const override = await server.hooks.onCall(call, () => server.handle(call));
        if (override !== undefined) return override;
      }
      return server.handle(call);
    },

    handle({ method, path, body }) {
      if (method === "GET" && path.startsWith("revisions/")) {
        const wanted = decodeURIComponent(path.slice("revisions/".length));
        const rev = wanted ? revisions.find((r) => r.id === wanted) : revisions[index];
        if (!rev) return { status: 404, body: { error: "revision_not_found" } };
        // #244 shape: no draftVersion on revision read; caller supplies
        // it from the project draft pointer.
        if (!structured)
          return {
            status: 200,
            body: {
              projectId: "p1",
              revisionId: rev.id,
              revision: { id: rev.id, document: "<p>hi</p>" },
              html: "<p>hi</p>",
            },
          };
        return {
          status: 200,
          body: {
            projectId: "p1",
            revisionId: rev.id,
            revision: structuredClone(rev.manifest),
            html: render(rev.manifest),
          },
        };
      }
      if (method === "GET" && path.startsWith("draft/operations/")) {
        const receipt = receipts.get(decodeURIComponent(path.slice("draft/operations/".length)));
        return receipt
          ? { status: 200, body: receipt }
          : { status: 404, body: { error: "operation_not_found" } };
      }
      if (method === "POST" && path === "draft/section-preview") {
        if (!structured) return { status: 409, body: { error: "not_structured" } };
        if (body.baseRevisionId !== revisions[index].id)
          return {
            status: 409,
            body: {
              error: "conflict",
              currentRevisionId: revisions[index].id,
              currentDraftVersion: draftVersion,
            },
          };
        const bad = validate(body);
        if (bad) return bad;
        const candidate = structuredClone(revisions[index].manifest);
        Object.assign(candidate.sections.find((s) => s.id === body.sectionId).fields, body.changes);
        return { status: 200, body: { revision: candidate, html: render(candidate) } }; // unsaved
      }
      if (method === "POST" && path === "draft/section") {
        if (receipts.has(body.operationId))
          return { status: 200, body: receipts.get(body.operationId) }; // replay
        if (body.baseRevisionId !== revisions[index].id || body.draftVersion !== draftVersion)
          return {
            status: 409,
            body: {
              error: "conflict",
              currentRevisionId: revisions[index].id,
              currentDraftVersion: draftVersion,
            },
          };
        const bad = validate(body);
        if (bad) return bad;
        const next = structuredClone(revisions[index].manifest);
        Object.assign(next.sections.find((s) => s.id === body.sectionId).fields, body.changes);
        revisions.length = index + 1;
        revisions.push({ id: `rev-${++revSeq}`, manifest: next });
        index += 1;
        draftVersion += 1;
        const receipt = {
          operationId: body.operationId,
          revisionId: revisions[index].id,
          draftVersion,
        };
        receipts.set(body.operationId, receipt);
        return { status: 200, body: receipt };
      }
      if (method === "POST" && path === "draft/undo") {
        if (receipts.has(body.operationId))
          return { status: 200, body: receipts.get(body.operationId) };
        if (body.revisionId !== revisions[index].id || body.draftVersion !== draftVersion)
          return {
            status: 409,
            body: {
              error: "conflict",
              currentRevisionId: revisions[index].id,
              currentDraftVersion: draftVersion,
            },
          };
        if (index === 0) return { status: 409, body: { error: "nothing_to_undo" } };
        index -= 1;
        draftVersion += 1; // undo is a new draftVersion pointing at parent
        const receipt = {
          operationId: body.operationId,
          revisionId: revisions[index].id,
          draftVersion,
        };
        receipts.set(body.operationId, receipt);
        return { status: 200, body: receipt };
      }
      return { status: 404, body: { error: "unknown_route", path } };

      function validate({ sectionId, changes }) {
        const section = revisions[index].manifest.sections.find((s) => s.id === sectionId);
        if (!section)
          return {
            status: 400,
            body: { error: "invalid_edit", code: "unknown_section", field: sectionId },
          };
        for (const [field, value] of Object.entries(changes ?? {})) {
          if (section.kind === "hero" && field === "heading")
            return { status: 400, body: { error: "invalid_edit", code: "unknown_field", field } };
          if (typeof value !== "string" || !value.trim())
            return { status: 400, body: { error: "invalid_edit", code: "empty_field", field } };
          if (value.length > 500)
            return { status: 400, body: { error: "invalid_edit", code: "oversize_field", field } };
          if (/[<>]/.test(value))
            return { status: 400, body: { error: "invalid_edit", code: "markup_field", field } };
        }
        return null;
      }
    },
  };
  return server;
}

const setup = async (opts) => {
  const server = createSyntheticServer(opts);
  let seq = 0;
  const api = createSectionApiAdapter({
    transport: server.transport,
    idFactory: () => `123e4567-e89b-42d3-a456-${String(++seq).padStart(12, "0")}`,
  });
  await api.load("rev-1", { draftVersion: 1 });
  return { server, api };
};

test("ordinary workflow: preview is unsaved candidate, cancel makes no call", async () => {
  const { server, api } = await setup();
  const before = JSON.stringify(server.manifest);
  api.select("hero");
  assert.equal(await api.preview({ title: "New heading" }), "previewing");
  assert.match(api.candidate.html, /New heading/);
  assert.equal(api.base.revisionId, "rev-1");
  assert.equal(JSON.stringify(server.manifest), before);
  assert.deepEqual(server.posts("draft/section-preview")[0].body, {
    baseRevisionId: "rev-1",
    sectionId: "hero",
    changes: { title: "New heading" },
  });
  const callCount = server.calls.length;
  assert.equal(api.cancel(), "editing");
  assert.equal(server.calls.length, callCount); // cancel: zero transport calls
  assert.equal(JSON.stringify(server.manifest), before);
  assert.equal(server.draftVersion, 1);
});

test("apply: exact request shape, receipt v1->v2, exact reopen, contact identical", async () => {
  const { server, api } = await setup();
  const contactBefore = server.manifest.sections[1];
  api.select("hero");
  await api.preview({ title: "New heading" });
  assert.equal(await api.apply(), "applied");
  assert.deepEqual(server.posts("draft/section")[0].body, {
    operationId: "123e4567-e89b-42d3-a456-000000000001",
    baseRevisionId: "rev-1",
    draftVersion: 1,
    sectionId: "hero",
    changes: { title: "New heading" },
  });
  assert.equal(api.receipt.draftVersion, 2);
  assert.equal(api.receipt.revisionId, "rev-2");
  assert.equal(api.reopenVerified, true);
  assert.ok(server.calls.some((c) => c.method === "GET" && c.path === "revisions/rev-2"));
  assert.equal(api.base.manifest.sections[0].fields.title, "New heading");
  assert.deepEqual(api.base.manifest.sections[1], contactBefore);
  assert.equal(api.draftChanges, null);
});

test("400 invalid_edit codes map to invalid, typed edit preserved, no mutation", async () => {
  const { server, api } = await setup();
  api.select("hero");
  assert.equal(await api.preview({ heading: "New heading" }), "invalid");
  assert.equal(api.errorCode, "unknown_field"); // #244 specific code, not the invalid_edit family
  assert.equal(api.errorField, "heading");
  assert.deepEqual(api.draftChanges, { heading: "New heading" });
  assert.equal(await api.preview({ title: "<script>x</script>" }), "invalid");
  assert.deepEqual(api.draftChanges, { title: "<script>x</script>" });
  assert.equal(server.draftVersion, 1);
  assert.equal(server.posts("draft/section").length, 0);
});

test("legacy html-only revision loads as unsupported, manual path intact", async () => {
  const { api } = await setup({ structured: false });
  assert.equal(api.state, "unsupported");
  assert.match(api.message, /existing edit and save/i);
});

test("preview against a not_structured site (409) keeps the typed edit", async () => {
  const server = createSyntheticServer();
  const api = createSectionApiAdapter({ transport: server.transport });
  await api.load("rev-1", { draftVersion: 1 });
  api.select("hero");
  server.hooks.onCall = (call) =>
    call.path === "draft/section-preview"
      ? { status: 409, body: { error: "not_structured" } }
      : undefined;
  assert.equal(await api.preview({ title: "Mine" }), "unsupported");
  assert.deepEqual(api.draftChanges, { title: "Mine" });
  assert.equal(server.draftVersion, 1);
});

test("stale apply conflicts, edit preserved, reload/review then reapply succeeds", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "Mine" });
  // Someone else applies first (contact), moving the draft to v2.
  await server.transport({
    method: "POST",
    path: "draft/section",
    body: {
      operationId: "other",
      baseRevisionId: "rev-1",
      draftVersion: 1,
      sectionId: "contact",
      changes: { title: "Changed elsewhere" },
    },
  });
  assert.equal(await api.apply(), "conflict");
  assert.deepEqual(api.draftChanges, { title: "Mine" });
  assert.equal(api.conflictInfo.currentRevisionId, "rev-2");
  assert.equal(server.manifest.sections[0].fields.title, "Old heading"); // no overwrite

  assert.equal(await api.reloadAndReview(), "reviewing");
  assert.deepEqual(api.draftChanges, { title: "Mine" }); // preserved through reload
  assert.equal(api.base.revisionId, "rev-2");
  assert.equal(api.base.manifest.sections[1].fields.title, "Changed elsewhere");

  assert.equal(await api.preview(api.draftChanges), "previewing");
  assert.equal(await api.apply(), "applied");
  assert.equal(api.receipt.draftVersion, 3);
  assert.equal(api.base.manifest.sections[0].fields.title, "Mine");
  assert.equal(api.base.manifest.sections[1].fields.title, "Changed elsewhere");
  const applyOps = server.posts("draft/section").map((c) => c.body.operationId);
  assert.notEqual(applyOps.at(-1), applyOps[0]); // fresh id against the new base
});

test("undo returns parent at v3 with exact reopen; then nothing-to-undo is distinct", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "New heading" });
  await api.apply();
  assert.equal(await api.undo(), "undone");
  assert.deepEqual(server.posts("draft/undo")[0].body, {
    operationId: "123e4567-e89b-42d3-a456-000000000002",
    revisionId: "rev-2",
    draftVersion: 2,
  });
  assert.equal(api.receipt.parentRevisionId, "rev-1");
  assert.equal(api.receipt.draftVersion, 3);
  assert.equal(api.reopenVerified, true);
  assert.equal(api.base.manifest.sections[0].fields.title, "Old heading");
  assert.equal(server.draftVersion, 3);

  assert.equal(await api.undo(), "nothing-to-undo"); // NOT conflict
  assert.equal(api.errorCode, "nothing_to_undo");
  assert.match(api.message, /nothing to undo/i);
  assert.equal(server.draftVersion, 3); // no mutation
});

test("stale undo is conflict, visibly distinct from nothing-to-undo", async () => {
  const { server, api } = await setup();
  await server.transport({
    method: "POST",
    path: "draft/section",
    body: {
      operationId: "other",
      baseRevisionId: "rev-1",
      draftVersion: 1,
      sectionId: "contact",
      changes: { title: "Elsewhere" },
    },
  });
  assert.equal(await api.undo(), "conflict");
  assert.equal(api.errorCode, "conflict");
  assert.match(api.message, /changed since you started/i);
});

test("code-less 409 on undo is ambiguous, never mislabelled", async () => {
  const { server, api } = await setup();
  server.hooks.onCall = (call) =>
    call.path === "draft/undo" ? { status: 409, body: {} } : undefined;
  assert.equal(await api.undo(), "undo-refused");
  assert.equal(api.errorCode, "undo_conflict_ambiguous");
  assert.match(api.message, /didn't say whether/i);
});

test("lost ack that landed: operations lookup settles, no second apply POST", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "New heading" });
  server.hooks.onCall = async (call, proceed) => {
    if (call.path === "draft/section") {
      await proceed();
      throw new Error("network");
    }
    return undefined;
  };
  assert.equal(await api.apply(), "outcome-unknown");
  assert.deepEqual(api.draftChanges, { title: "New heading" });
  server.hooks.onCall = null;
  assert.equal(await api.resolveUnknown(), "applied");
  assert.equal(server.posts("draft/section").length, 1);
  assert.ok(
    server.calls.some(
      (c) =>
        c.method === "GET" && c.path === "draft/operations/123e4567-e89b-42d3-a456-000000000001",
    ),
  );
  assert.equal(api.receipt.draftVersion, 2);
  assert.equal(server.draftVersion, 2);
});

test("lost ack that never landed: retry reuses same operationId", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "New heading" });
  let fail = true;
  server.hooks.onCall = (call) => {
    if (call.path === "draft/section" && fail) throw new Error("network");
    return undefined;
  };
  assert.equal(await api.apply(), "outcome-unknown");
  assert.equal(await api.resolveUnknown(), "previewing");
  fail = false;
  assert.equal(await api.apply(), "applied");
  const ids = server.posts("draft/section").map((c) => c.body.operationId);
  assert.deepEqual(ids, [
    "123e4567-e89b-42d3-a456-000000000001",
    "123e4567-e89b-42d3-a456-000000000001",
  ]);
  assert.equal(server.draftVersion, 2);
});

test("replay: retry with same operationId returns same receipt, no second revision", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "New heading" });
  server.hooks.onCall = async (call, proceed) => {
    if (
      call.path === "draft/section" &&
      call.body.operationId === "123e4567-e89b-42d3-a456-000000000001" &&
      server.draftVersion === 1
    ) {
      await proceed(); // lands
      throw new Error("network");
    }
    if (call.path.startsWith("draft/operations/"))
      return { status: 404, body: { error: "operation_not_found" } }; // lookup raced/missed
    return undefined;
  };
  assert.equal(await api.apply(), "outcome-unknown");
  assert.equal(await api.resolveUnknown(), "previewing");
  server.hooks.onCall = null;
  assert.equal(await api.apply(), "applied"); // server replays op-1 receipt
  assert.equal(api.receipt.revisionId, "rev-2");
  assert.equal(api.receipt.draftVersion, 2);
  assert.equal(server.draftVersion, 2); // still one revision
});

test("undo lost ack replays same body/operationId to undone at v3 (operations is apply-only)", async () => {
  const { server, api } = await setup();
  api.select("hero");
  await api.preview({ title: "New heading" });
  await api.apply();
  server.hooks.onCall = async (call, proceed) => {
    if (call.path === "draft/undo") {
      await proceed();
      throw new Error("network");
    }
    return undefined;
  };
  assert.equal(await api.undo(), "outcome-unknown");
  server.hooks.onCall = null;
  assert.equal(await api.resolveUnknown(), "undone");
  assert.equal(api.receipt.draftVersion, 3);
  assert.equal(api.base.manifest.sections[0].fields.title, "Old heading");
  assert.equal(server.posts("draft/undo").length, 2); // original + identical replay
  assert.equal(
    server.posts("draft/undo")[0].body.operationId,
    server.posts("draft/undo")[1].body.operationId,
  );
  assert.equal(server.draftVersion, 3); // replay did not undo twice
});

test("bad receipts (draftVersion skip, missing revisionId) never show Applied", async () => {
  for (const badBody of [
    { operationId: "op-1", revisionId: "rev-9", draftVersion: 3 }, // base+2
    { operationId: "op-1", draftVersion: 2 }, // no revisionId
    { operationId: "someone-else", revisionId: "rev-2", draftVersion: 2 },
  ]) {
    const { server, api } = await setup();
    api.select("hero");
    await api.preview({ title: "New heading" });
    server.hooks.onCall = (call) =>
      call.path === "draft/section" || call.path.startsWith("draft/operations/")
        ? { status: 200, body: badBody }
        : undefined;
    assert.equal(await api.apply(), "outcome-unknown");
    assert.equal(api.receipt, null);
    assert.deepEqual(api.draftChanges, { title: "New heading" });
    assert.equal(await api.resolveUnknown(), "outcome-unknown"); // same bad receipt
  }
});

test("preview transport failure keeps edit in editing; retry previews", async () => {
  const { server, api } = await setup();
  api.select("hero");
  let fail = true;
  server.hooks.onCall = (call) => {
    if (call.path === "draft/section-preview" && fail) throw new Error("network");
    return undefined;
  };
  assert.equal(await api.preview({ title: "Mine" }), "editing");
  assert.deepEqual(api.draftChanges, { title: "Mine" });
  fail = false;
  assert.equal(await api.preview({ title: "Mine" }), "previewing");
});

test("exact reopen mismatch is refused and base is untouched", async () => {
  const { server, api } = await setup();
  server.hooks.onCall = (call) =>
    call.path === "revisions/rev-99"
      ? { status: 200, body: { revisionId: "rev-1", draftVersion: 1, manifest: manifest() } }
      : undefined;
  assert.equal(await api.reopen("rev-99"), "failed");
  assert.equal(api.errorCode, "revision_mismatch");
  assert.equal(api.base.revisionId, "rev-1");
  assert.equal(api.base.draftVersion, 1);
});

test("#244 revision read carries no draftVersion: preview works, apply/undo pause until caller supplies it", async () => {
  const server = createSyntheticServer();
  const api = createSectionApiAdapter({ transport: server.transport });
  assert.equal(await api.load("rev-1"), "browsing");
  assert.equal(api.base.draftVersion, null);
  api.select("hero");
  assert.equal(await api.preview({ title: "Mine" }), "previewing");
  assert.equal(await api.apply(), "previewing"); // paused, no write sent
  assert.equal(server.posts("draft/section").length, 0);
  assert.match(api.message, /draft version/i);
  await api.load("rev-1", { draftVersion: 1 });
  api.select("hero");
  await api.preview({ title: "Mine" });
  assert.equal(await api.apply(), "applied");
});

// Claude #69 8108288728 + #244 8108363165 contract additions.
const generatedBody = () => ({
  status: "completed",
  html: '<section id="hero"><h2>Corner Cafe</h2></section>',
  revision: {
    id: "draft",
    sectionContractVersion: 1,
    sections: [
      {
        id: "hero",
        kind: "hero",
        fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
      },
      { id: "contact", kind: "contact", fields: { title: "Contact", body: "Call us" } },
    ],
  },
});

test("structured Create is unsaved until first Save receipts draftVersion 1", async () => {
  const calls = [];
  const api = createSectionApiAdapter({
    transport: async (call) => {
      calls.push(structuredClone(call));
      return {
        status: 200,
        body: { operationId: call.body.operationId, revisionId: "rev-1", draftVersion: 1 },
      };
    },
  });
  assert.equal(api.acceptGenerated(generatedBody()), "browsing");
  assert.equal(api.base.revisionId, "draft");
  assert.equal(api.receipt, null);
  assert.equal(await api.firstSave(), "browsing");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "draft");
  assert.equal(calls[0].body.baseRevisionId, null);
  assert.equal(calls[0].body.draftVersion, 0);
  assert.equal(calls[0].body.revision.sectionContractVersion, 1);
  assert.equal(calls[0].body.revision.sections[0].fields.title, "Corner Cafe");
  assert.equal("html" in calls[0].body, false); // save revision, not HTML
  assert.equal(api.base.revisionId, "rev-1");
  assert.equal(api.base.draftVersion, 1);
});

test("structured Create with switch off (invalid_input) is unsupported, no base adopted", () => {
  const api = createSectionApiAdapter({ transport: async () => ({ status: 200, body: {} }) });
  assert.equal(api.acceptGenerated({ error: "invalid_input" }), "unsupported");
  assert.equal(api.base, null);
});

test("first Save rejection preserves the generated site for retry", async () => {
  const api = createSectionApiAdapter({
    transport: async () => ({ status: 400, body: { error: "invalid_request" } }),
  });
  api.acceptGenerated(generatedBody());
  assert.equal(await api.firstSave(), "failed");
  assert.equal(api.base.revisionId, "draft");
  assert.equal(api.base.manifest.sections.length, 2);
});

test("reopen: project read without html fetches exact revision html (Job/Dot first check)", async () => {
  const calls = [];
  const api = createSectionApiAdapter({
    transport: async (call) => {
      calls.push(call.path);
      return {
        status: 200,
        body: {
          projectId: "p1",
          revisionId: "123e4567-e89b-42d3-a456-426614174007",
          revision: {
            id: "rev-123e4567-e89b-42d3-a456-426614174007",
            sectionContractVersion: 1,
            sections: generatedBody().revision.sections,
          },
          html: '<section id="hero"><h2>Corner Cafe</h2></section>',
        },
      };
    },
  });
  const projectRead = {
    revisionId: "123e4567-e89b-42d3-a456-426614174007",
    draftVersion: 3,
    revision: {
      id: "rev-123e4567-e89b-42d3-a456-426614174007",
      sectionContractVersion: 1,
      sections: generatedBody().revision.sections,
    },
  };
  assert.equal(await api.openProjectRevision(projectRead), "browsing");
  assert.deepEqual(calls, ["revisions/123e4567-e89b-42d3-a456-426614174007"]);
  assert.match(api.base.html, /Corner Cafe/);
  assert.equal(api.base.draftVersion, 3);
  assert.equal(api.reopenVerified, true);
});

test("reopen: html fetch returning a different revision is refused, base untouched", async () => {
  const api = createSectionApiAdapter({
    transport: async () => ({
      status: 200,
      body: {
        revisionId: "rev-9",
        revision: {
          id: "rev-9",
          sectionContractVersion: 1,
          sections: generatedBody().revision.sections,
        },
        html: "<p>x</p>",
      },
    }),
  });
  assert.equal(
    await api.openProjectRevision({
      revision: { id: "rev-7", sectionContractVersion: 1, sections: [] },
    }),
    "failed",
  );
  assert.equal(api.errorCode, "revision_mismatch");
  assert.equal(api.base, null);
});
