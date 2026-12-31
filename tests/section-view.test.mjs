import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sectionControlsView,
  renderSectionPanel,
  mountSectionPanel,
  buildSectionChanges,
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
  assert.match(html, /isn't available for this version of the site/);
  // Truthful scope (#69): photo changes keep sections; these don't.
  assert.match(html, /Photo changes keep it/);
  assert.match(html, /Refine, colours, HTML edits and Inspiration feature picks/);
  assert.match(html, /older websites aren't section-based/);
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

const withSections = (sections, selectedId = sections[0].id, over = {}) =>
  base({
    selectedId,
    base: { revisionId: "rev-1", draftVersion: 1, manifest: { sections } },
    ...over,
  });
const heroFull = {
  id: "hero",
  kind: "hero",
  fields: { title: "Cafe", body: "Coffee & cake", ctaLabel: "Visit", ctaTarget: "contact" },
};
const contactFull = { id: "contact", kind: "contact", fields: { title: "Contact", body: "Call" } };

test("hero: Description + button controls render saved values, target excludes self", () => {
  const v = sectionControlsView(withSections([heroFull, contactFull]));
  assert.equal(v.supportsBody, true);
  assert.equal(v.supportsCta, true);
  assert.equal(v.hasCta, true);
  assert.deepEqual(v.ctaTargets, [{ id: "contact", label: "Contact" }]);
  const html = renderSectionPanel(v);
  assert.match(html, /<label for="section-panel-body">Description<\/label>/);
  assert.match(html, /data-section-body[^>]*>Coffee &amp; cake<\/textarea>/);
  assert.match(html, /Button text/);
  assert.match(html, /data-section-cta-label value="Visit"/);
  assert.match(html, /<option value="contact" selected>Contact<\/option>/);
  const ctaSelect = html.slice(html.indexOf("data-section-cta-target"));
  assert.doesNotMatch(ctaSelect, /<option value="hero"/);
  assert.match(html, /can't be removed here yet/);
  assert.equal((html.match(/aria-live/g) ?? []).length, 1);
});

test("kind gating: header has button but no Description; contact the reverse", () => {
  const header = renderSectionPanel(
    sectionControlsView(
      withSections([{ id: "top", kind: "header", fields: { title: "Cafe" } }, contactFull]),
    ),
  );
  assert.doesNotMatch(header, /data-section-body/);
  assert.match(header, /data-section-cta-label value=""/);
  assert.match(header, /<option value="" selected>Choose a section<\/option>/);
  assert.match(header, /Fill in both to add a button/);
  const contact = renderSectionPanel(
    sectionControlsView(withSections([heroFull, contactFull], "contact")),
  );
  assert.match(contact, /data-section-body[^>]*>Call<\/textarea>/);
  assert.doesNotMatch(contact, /data-section-cta/);
});

test("single section: button controls honestly disabled, no fake destination", () => {
  const v = sectionControlsView(withSections([heroFull]));
  assert.deepEqual(v.ctaTargets, []);
  assert.equal(v.controls.ctaLabel.disabled, true);
  assert.equal(v.controls.ctaTarget.disabled, true);
  assert.match(renderSectionPanel(v), /needs another section to link to/);
});

test("buildSectionChanges: only changed supported fields, button travels as a pair", () => {
  const session = withSections([heroFull, contactFull]);
  assert.deepEqual(buildSectionChanges(session), { title: "Cafe" }); // no-op re-preview
  assert.deepEqual(buildSectionChanges(session, { body: "Tea" }), { body: "Tea" });
  assert.deepEqual(buildSectionChanges(session, { ctaLabel: "Book" }), {
    ctaLabel: "Book",
    ctaTarget: "contact",
  });
  // Clearing is sent, not silently dropped: the adapter's empty-field
  // guard blocks it with the typed state kept (no delete in contract).
  assert.deepEqual(buildSectionChanges(session, { body: "" }), { body: "" });
  const noCta = withSections([
    { id: "hero", kind: "hero", fields: { title: "Cafe" } },
    contactFull,
  ]);
  assert.deepEqual(buildSectionChanges(noCta, { ctaLabel: "Visit", ctaTarget: "contact" }), {
    ctaLabel: "Visit",
    ctaTarget: "contact",
  });
  assert.deepEqual(buildSectionChanges(noCta, { ctaLabel: "Visit" }), {
    ctaLabel: "Visit",
    ctaTarget: "",
  });
  const contact = withSections([heroFull, contactFull], "contact");
  assert.deepEqual(buildSectionChanges(contact, { ctaLabel: "Nope", body: "Email" }), {
    body: "Email",
  });
});

test("mount: Description + button typing previews as one diff payload", async () => {
  const listeners = {};
  const root = {
    innerHTML: "",
    addEventListener: (t, f) => {
      listeners[t] = f;
    },
    removeEventListener: () => {},
  };
  const calls = [];
  const session = withSections(
    [{ id: "hero", kind: "hero", fields: { title: "Cafe" } }, contactFull],
    "hero",
    {
      preview: async (c) => {
        calls.push(c);
        session.state = "previewing";
        session.draftChanges = c;
      },
    },
  );
  mountSectionPanel({ root, session });
  listeners.input({ target: { dataset: { sectionBody: "" }, value: "Fresh tea" } });
  listeners.input({ target: { dataset: { sectionCtaLabel: "" }, value: "Visit" } });
  listeners.change({ target: { dataset: { sectionCtaTarget: "" }, value: "contact" } });
  assert.deepEqual(calls, []); // typing stays local until Preview
  listeners.click({ target: { closest: () => ({ dataset: { sectionAction: "preview" } }) } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [{ body: "Fresh tea", ctaLabel: "Visit", ctaTarget: "contact" }]);
  assert.match(root.innerHTML, /not saved yet/);
  assert.match(root.innerHTML, /data-section-body[^>]*>Fresh tea<\/textarea>/);
});
