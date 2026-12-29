import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sectionControlsView,
  renderSectionPanel,
  mountSectionPanel,
} from "../public/section-view.mjs";

const base = (over = {}) => ({
  state: "editing",
  selectedId: "hero",
  draftChanges: null,
  message: null,
  base: {
    revisionId: "rev-1",
    draftVersion: 1,
    manifest: {
      sections: [
        { id: "hero", kind: "hero", fields: { title: "Old <heading>" } },
        { id: "contact", kind: "contact", fields: { title: "Contact" } },
      ],
    },
  },
  ...over,
});

test("editing: preview enabled, apply gated until preview, title escaped", () => {
  const v = sectionControlsView(base());
  assert.equal(v.title, "Old <heading>");
  assert.equal(v.controls.preview.disabled, false);
  assert.equal(v.controls.apply.disabled, true);
  const html = renderSectionPanel(v);
  assert.match(html, /Old &lt;heading&gt;/);
  assert.equal((html.match(/aria-live/g) ?? []).length, 1);
  assert.doesNotMatch(html, /not saved yet/);
});

test("previewing: labelled unsaved, apply enabled, no Saved claim", () => {
  const v = sectionControlsView(base({ state: "previewing", draftChanges: { title: "New" } }));
  assert.equal(v.controls.apply.disabled, false);
  assert.equal(v.controls.undo.disabled, true);
  const html = renderSectionPanel(v);
  assert.match(html, /Preview — not saved yet/);
  assert.doesNotMatch(html, /applied and saved/);
});

test("applied/undone announcements only from receipt states", () => {
  assert.match(sectionControlsView(base({ state: "applied" })).announcement, /applied and saved/);
  assert.match(sectionControlsView(base({ state: "undone" })).announcement, /undone/);
  assert.equal(
    sectionControlsView(base({ state: "nothing-to-undo", message: "There's nothing to undo yet." }))
      .announcement,
    "There's nothing to undo yet.",
  );
});

test("unsupported: honest copy, no dead controls", () => {
  const html = renderSectionPanel(
    sectionControlsView(base({ state: "unsupported", base: null, selectedId: null })),
  );
  assert.match(html, /isn't available for this site yet/);
  assert.doesNotMatch(html, /<button|<input|<select/);
});

test("conflict/outcome-unknown expose only their recovery action", () => {
  assert.match(
    renderSectionPanel(sectionControlsView(base({ state: "conflict" }))),
    /Reload latest and review/,
  );
  assert.match(
    renderSectionPanel(sectionControlsView(base({ state: "outcome-unknown" }))),
    /Check whether it saved/,
  );
  assert.equal(
    sectionControlsView(base({ state: "outcome-unknown" })).controls.apply.disabled,
    true,
  );
});

test("mount: typing stays local, Preview sends typed title, re-renders", async () => {
  const listeners = {};
  const root = {
    innerHTML: "",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: () => {},
  };
  const calls = [];
  const session = base({
    preview: async (c) => {
      calls.push(c);
      session.state = "previewing";
      session.draftChanges = c;
    },
  });
  mountSectionPanel({ root, session });
  listeners.input({ target: { dataset: { sectionTitle: "" }, value: "Typed" } });
  assert.deepEqual(calls, []);
  listeners.click({ target: { closest: () => ({ dataset: { sectionAction: "preview" } }) } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [{ title: "Typed" }]);
  assert.match(root.innerHTML, /not saved yet/);
});
