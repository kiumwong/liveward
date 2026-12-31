import { test } from "node:test";
import assert from "node:assert/strict";
import { createJoinedSectionMount } from "../public/joined-mount.mjs";
import { createFixtureBackend, renderSections } from "./section-editor-fixture.mjs";

// Fake DOM root: captures listeners, tests drive real joined events.
function setup(backendOpts) {
  const backend = createFixtureBackend(backendOpts);
  const listeners = {};
  const root = {
    innerHTML: "",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: (t) => {
      delete listeners[t];
    },
  };
  const frames = [];
  const mount = createJoinedSectionMount({
    root,
    transport: backend.transport,
    onPreviewHtml: (html, meta) => frames.push({ html, ...meta }),
  });
  const tick = () => new Promise((r) => setImmediate(r));
  const click = async (action, joined = false) => {
    listeners.click({
      target: {
        closest: (sel) =>
          sel.includes("joined") === joined
            ? { dataset: joined ? { joinedAction: action } : { sectionAction: action } }
            : null,
      },
    });
    await tick();
    await tick();
  };
  const select = async (value) => {
    listeners.change({ target: { dataset: { sectionSelect: "" }, value } });
    await tick();
  };
  const type = (value) => listeners.input({ target: { dataset: { sectionTitle: "" }, value } });
  return { backend, root, mount, frames, click, select, type, listeners };
}
const contact = { id: "contact", kind: "contact", fields: { title: "Contact", body: "Call us" } };

test("journey: Create structured -> first Save -> preview -> apply -> undo -> reopen exact", async () => {
  const { backend, root, mount, click, select, type } = setup();
  await mount.acceptGenerated(backend.generateBody());
  // Unsaved gate: no section controls, no Saved claim, generated html in frame.
  assert.match(root.innerHTML, /isn't saved yet/);
  assert.doesNotMatch(root.innerHTML, /data-section-action|Saved ·/);
  assert.equal(mount.savedLabel, null);
  assert.match(mount.previewHtml, /Old heading/);

  await click("first-save", true);
  assert.deepEqual(backend.posts("draft")[0].body.baseRevisionId, null);
  assert.equal(backend.posts("draft")[0].body.draftVersion, 0);
  assert.ok(backend.posts("draft")[0].body.revision.sections); // revision, not HTML
  assert.equal(mount.session.base.revisionId, "rev-1");
  assert.equal(mount.savedLabel, "Saved · version 1"); // receipt-only
  assert.match(root.innerHTML, /Edit a section/);

  await select("hero");
  type("New heading");
  assert.equal(backend.posts("draft/section-preview").length, 0); // typing local
  await click("preview");
  assert.equal(mount.session.state, "previewing");
  assert.match(root.innerHTML, /Preview — not saved yet/);
  assert.equal(mount.savedLabel, null); // withdrawn during preview
  assert.match(mount.previewHtml, /New heading/); // candidate in frame only
  assert.equal(backend.sections[0].fields.title, "Old heading"); // base unmutated

  await click("apply");
  assert.equal(mount.session.state, "applied");
  assert.equal(mount.session.reopenVerified, true);
  assert.equal(mount.savedLabel, "Saved · version 2");
  assert.match(mount.previewHtml, /New heading/); // exact reopen html
  assert.deepEqual(backend.sections[1], contact);

  await click("undo");
  assert.equal(mount.session.state, "undone");
  assert.equal(mount.session.base.revisionId, "rev-1"); // parent content
  assert.equal(mount.savedLabel, "Saved · version 3");
  assert.match(mount.previewHtml, /Old heading/);
  assert.deepEqual(backend.sections[1], contact);

  // Save/reopen exact: project read has no html -> GET revisions/rev-1.
  const callsBefore = backend.calls.length;
  assert.equal(await mount.openProjectRevision(backend.projectRead()), "browsing");
  assert.ok(
    backend.calls
      .slice(callsBefore)
      .some((c) => c.method === "GET" && c.path === "revisions/rev-1"),
  );
  assert.equal(mount.previewHtml, renderSections(backend.sections));
  assert.equal(mount.session.base.draftVersion, 3);
  assert.deepEqual(mount.session.base.manifest.sections[1], contact);
});

test("no fake Saved: cancel is zero-call and restores base frame", async () => {
  const { backend, root, mount, click, select, type } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  await select("hero");
  type("Draft heading");
  await click("preview");
  const calls = backend.calls.length;
  await click("cancel");
  assert.equal(backend.calls.length, calls);
  assert.match(mount.previewHtml, /Old heading/);
  assert.doesNotMatch(root.innerHTML, /Saved ·|applied and saved/);
  assert.equal(backend.draftVersion, 1);
});

test("legacy plain-HTML: honest unsupported, no dead controls, page intact", async () => {
  const { root, mount } = setup({ structured: false });
  assert.equal(await mount.load("rev-legacy", { draftVersion: 1 }), "unsupported");
  assert.match(root.innerHTML, /isn't available for this site yet/);
  assert.match(root.innerHTML, /keep editing the whole page/);
  assert.doesNotMatch(root.innerHTML, /<button|<input|<select/);
  assert.equal(mount.previewHtml, "<p>legacy page</p>");
  assert.equal(mount.savedLabel, null);
});

test("conflict: typed edit kept, reload/review, re-preview required, then apply", async () => {
  const { backend, root, mount, click, select, type } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  await select("hero");
  type("My heading");
  await click("preview");
  backend.externalAdvance(); // another tab: rev-2 / v2
  await click("apply");
  assert.equal(mount.session.state, "conflict");
  assert.match(root.innerHTML, /value="My heading"/); // typed edit visible
  assert.match(root.innerHTML, /Reload latest and review/);
  assert.equal(mount.savedLabel, null);
  const failedOp = backend.posts("draft/section")[0].body.operationId;
  await click("reload");
  assert.equal(mount.session.state, "reviewing");
  assert.match(mount.previewHtml, /Changed elsewhere/);
  assert.match(root.innerHTML, /data-section-action="apply" disabled/);
  await click("preview");
  await click("apply");
  assert.equal(mount.session.state, "applied");
  assert.notEqual(backend.posts("draft/section").at(-1).body.operationId, failedOp);
  assert.equal(backend.sections[0].fields.title, "My heading");
  assert.deepEqual(backend.sections[1], contact);
});

test("nothing_to_undo is distinct; code-less 409 stays ambiguous (Claude gap)", async () => {
  const a = setup();
  await a.mount.acceptGenerated(a.backend.generateBody());
  await a.mount.firstSave();
  await a.click("undo");
  assert.equal(a.mount.session.state, "nothing-to-undo");
  assert.match(a.root.innerHTML, /nothing to undo/i);
  assert.doesNotMatch(a.root.innerHTML, /change undone/);

  const b = setup({ emitNothingToUndoCode: false }); // #244 as relayed today
  await b.mount.acceptGenerated(b.backend.generateBody());
  await b.mount.firstSave();
  await b.click("undo");
  assert.equal(b.mount.session.state, "undo-refused"); // never mislabelled
  assert.match(b.root.innerHTML, /didn't say whether/);
});

test("first-save lost ack: gate offers check, same operation, no double save", async () => {
  const { backend, root, mount, click } = setup();
  await mount.acceptGenerated(backend.generateBody());
  backend.hooks.onCall = (call, handle) => {
    if (call.path === "draft") {
      handle();
      throw new Error("lost ack");
    }
  };
  await click("first-save", true);
  assert.equal(mount.session.state, "outcome-unknown");
  assert.match(root.innerHTML, /Check whether it saved/);
  assert.equal(mount.savedLabel, null);
  backend.hooks.onCall = null;
  await click("resolve", true);
  assert.equal(mount.session.state, "browsing");
  // Operations lookup is apply-only on #244, so resolution replays the
  // identical first-Save body/operationId: 2 posts, still one save.
  assert.equal(backend.posts("draft").length, 2);
  assert.equal(
    backend.posts("draft")[0].body.operationId,
    backend.posts("draft")[1].body.operationId,
  );
  assert.equal(backend.draftVersion, 1);
  assert.equal(mount.savedLabel, "Saved · version 1");
});

test("invalid edit through joined controls: server code, typed kept, nothing saved", async () => {
  const { backend, root, mount, click, select, type } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  await select("hero");
  type("<b>bad</b>");
  await click("preview");
  assert.equal(mount.session.state, "invalid");
  assert.equal(mount.session.errorCode, "markup_field");
  assert.match(root.innerHTML, /&lt;b&gt;bad&lt;\/b&gt;/);
  assert.equal(backend.draftVersion, 1);
  assert.equal(backend.posts("draft/section").length, 0);
});

test("reopen of missing revision refused, current base untouched", async () => {
  const { backend, mount } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  const before = mount.session.base;
  const read = backend.projectRead();
  read.revision.id = "rev-999";
  assert.equal(await mount.openProjectRevision(read), "failed");
  assert.equal(mount.session.base, before);
  assert.match(mount.previewHtml, /Old heading/);
});

test("Description + button journey: diff preview, apply saves pair, contact untouched", async () => {
  const { backend, root, mount, click, select, listeners } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  await select("hero");
  assert.match(root.innerHTML, /data-section-body/);
  assert.match(root.innerHTML, /Fill in both to add a button/);
  listeners.input({ target: { dataset: { sectionBody: "" }, value: "Fresh tea daily" } });
  listeners.input({ target: { dataset: { sectionCtaLabel: "" }, value: "Visit us" } });
  listeners.change({ target: { dataset: { sectionCtaTarget: "" }, value: "contact" } });
  assert.equal(mount.dirty, true);
  assert.equal(mount.savedLabel, null); // typing withdraws Saved
  assert.equal(mount.leaveGuard().blocked, true);
  assert.equal(backend.posts("draft/section-preview").length, 0); // typing local
  await click("preview");
  assert.equal(mount.session.state, "previewing");
  assert.deepEqual(backend.posts("draft/section-preview")[0].body.changes, {
    body: "Fresh tea daily",
    ctaLabel: "Visit us",
    ctaTarget: "contact",
  });
  await click("apply");
  assert.equal(mount.session.state, "applied");
  assert.equal(mount.session.reopenVerified, true);
  assert.equal(backend.sections[0].fields.body, "Fresh tea daily");
  assert.equal(backend.sections[0].fields.ctaLabel, "Visit us");
  assert.equal(backend.sections[0].fields.ctaTarget, "contact");
  assert.deepEqual(backend.sections[1], contact);
  assert.match(root.innerHTML, /data-section-body[^>]*>Fresh tea daily<\/textarea>/);
  assert.match(root.innerHTML, /can't be removed here yet/);
});

test("half a button: preview blocked before dispatch, typed text kept", async () => {
  const { backend, root, mount, click, select, listeners } = setup();
  await mount.acceptGenerated(backend.generateBody());
  await mount.firstSave();
  await select("hero");
  listeners.input({ target: { dataset: { sectionCtaLabel: "" }, value: "Visit us" } });
  await click("preview");
  assert.equal(mount.session.state, "invalid");
  assert.equal(mount.session.errorCode, "empty_field");
  assert.equal(backend.posts("draft/section-preview").length, 0); // zero dispatch
  assert.match(root.innerHTML, /data-section-cta-label value="Visit us"/);
  assert.equal(backend.draftVersion, 1);
  assert.equal(backend.sections[0].fields.ctaLabel, undefined);
});
