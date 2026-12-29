import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { createJoinedSelection } from "../public/joined-selection.mjs";
import { sectionControlsView, renderSectionPanel } from "../public/section-view.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";

const saved = async (transport) => {
  const backend = createFixtureBackend();
  const api = createSectionApiAdapter({ transport: transport ?? backend.transport });
  api.acceptGenerated(backend.generateBody());
  await api.firstSave();
  return { api, backend };
};

test("duplicate/invalid section ids fail closed, page kept, no controls", async () => {
  const api = createSectionApiAdapter({
    transport: async () => {
      throw new Error("no call");
    },
  });
  const body = {
    status: "completed",
    html: "<p>page</p>",
    revision: {
      id: "draft",
      sections: [
        { id: "hero", fields: { title: "A" } },
        { id: "hero", fields: { title: "B" } },
      ],
    },
  };
  assert.equal(api.acceptGenerated(body), "unsupported");
  assert.equal(api.base.html, "<p>page</p>");
  assert.doesNotMatch(renderSectionPanel(sectionControlsView(api)), /data-section-action/);
  const sel = createJoinedSelection({
    session: {
      state: "browsing",
      selectedId: "hero",
      base: { manifest: { sections: body.revision.sections } },
      select() {},
      cancel() {},
    },
  });
  assert.equal(sel.selectFromList("hero").reason, "unsupported");
});

test("preview refused zero-dispatch: unsaved draft, bad changes, busy states", async () => {
  let calls = 0;
  const backend = createFixtureBackend();
  const api = createSectionApiAdapter({
    transport: async (r) => {
      calls++;
      return backend.transport(r);
    },
  });
  api.acceptGenerated(backend.generateBody()); // unsaved draft
  assert.equal(await api.preview({ title: "X" }), "browsing");
  assert.equal(calls, 0);
  await api.firstSave();
  calls = 0;
  assert.equal(await api.preview(null), "invalid");
  assert.equal(await api.preview({ title: 7 }), "invalid");
  assert.equal(calls, 0);
  api.state = "outcome-unknown";
  assert.equal(await api.preview({ title: "X" }), "outcome-unknown");
  assert.equal(calls, 0);
});

test("stale preview after cancel never resurrects candidate", async () => {
  const backend = createFixtureBackend();
  let release;
  const transport = (r) =>
    r.path === "draft/section-preview"
      ? new Promise((res) => {
          release = () => res(backend.transport(r));
        })
      : backend.transport(r);
  const { api } = await saved(transport);
  const pending = api.preview({ title: "New" });
  api.cancel();
  release();
  assert.notEqual(await pending, "previewing");
  assert.equal(api.candidate, null);
});

test("concurrent preview/undo single-flight: one dispatch", async () => {
  const backend = createFixtureBackend();
  let previews = 0,
    release;
  const transport = (r) => {
    if (r.path === "draft/section-preview") {
      previews++;
      return new Promise((res) => {
        release = () => res(backend.transport(r));
      });
    }
    return backend.transport(r);
  };
  const { api } = await saved(transport);
  const p1 = api.preview({ title: "One" });
  assert.equal(await api.preview({ title: "Two" }), api.state);
  assert.equal(await api.undo(), api.state); // blocked while preview in flight
  release();
  assert.equal(await p1, "previewing");
  assert.equal(previews, 1);
  assert.equal(api.draftChanges.title, "One"); // candidate matches applied text
});

test("superseded load touches nothing (stale not_structured cannot clear base)", async () => {
  const backend = createFixtureBackend();
  let releaseStale;
  const transport = (r) => {
    if (r.path === "revisions/stale")
      return new Promise((res) => {
        releaseStale = () => res({ status: 409, body: { error: "not_structured" } });
      });
    return backend.transport(r);
  };
  const { api } = await saved(transport);
  const rev = api.base.revisionId;
  const stale = api.load("stale");
  assert.equal(await api.load(rev, { draftVersion: 1 }), "browsing");
  releaseStale();
  await stale;
  assert.equal(api.base.revisionId, rev);
  assert.equal(api.state, "browsing");
});
