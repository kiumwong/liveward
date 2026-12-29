// Standalone: node --test inspector.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import {
  FIELD_CATALOG,
  SHEET_BREAKPOINT_PX,
  SUPPORTED_TYPES,
  createInspectorModel,
  validateHref,
} from "../public/section-inspector.mjs";

const NODES = [
  {
    id: "hero",
    type: "section",
    label: "Hero",
    editableFields: ["label", "background", "spacing"],
  },
  {
    id: "hero-title",
    type: "heading",
    label: "Welcome",
    parentId: "hero",
    editableFields: ["content", "level", "alignment"],
  },
  {
    id: "hero-body",
    type: "text",
    label: "Intro copy",
    parentId: "hero",
    editableFields: ["content"],
  },
  {
    id: "hero-cta",
    type: "button",
    label: "Book now",
    parentId: "hero",
    editableFields: ["label", "href"],
  },
  {
    id: "hero-link",
    type: "link",
    label: "See menu",
    parentId: "hero",
    editableFields: ["label", "href"],
  },
  {
    id: "hero-photo",
    type: "image",
    label: "Storefront",
    parentId: "hero",
    editableFields: ["photo", "alt", "caption"],
  },
  { id: "map-embed", type: "embed", label: "Map", editableFields: ["src"] },
  { id: "locked", type: "text", label: "Locked copy", disabled: true, editableFields: ["content"] },
  { id: "ghost", type: "text", label: "Hidden copy", hidden: true, editableFields: ["content"] },
];

const model = (opts = {}) => createInspectorModel({ nodes: NODES, ...opts });

test("catalog covers exactly the five selection kinds", () => {
  assert.deepEqual([...SUPPORTED_TYPES], ["section", "text", "button", "link", "photo"]);
  assert.deepEqual(Object.keys(FIELD_CATALOG).sort(), [...SUPPORTED_TYPES].sort());
});

test("each supported kind selects with its declared editable fields", () => {
  const m = model();
  const cases = [
    ["hero", "section", ["label", "background", "spacing"]],
    ["hero-title", "text", ["content", "level", "alignment"]], // heading -> text
    ["hero-body", "text", ["content"]],
    ["hero-cta", "button", ["label", "href"]],
    ["hero-link", "link", ["label", "href"]],
    ["hero-photo", "photo", ["photo", "alt", "caption"]], // image -> photo
  ];
  for (const [id, kind, fields] of cases) {
    const result = m.select(id, { origin: "pointer" });
    assert.equal(result.ok, true, id);
    assert.equal(result.inspector.kind, kind, id);
    assert.equal(result.inspector.status, "editable", id);
    assert.equal(result.inspector.canEdit, true, id);
    assert.deepEqual([...result.inspector.editableFields], fields, id);
  }
  // Original host vocabulary is preserved, not rewritten.
  assert.equal(m.select("hero-title").inspector.type, "heading");
  assert.equal(m.select("hero-photo").inspector.type, "image");
});

test("breadcrumb walks parents and selectParent climbs one level", () => {
  const m = model();
  const { inspector } = m.select("hero-cta");
  assert.deepEqual(
    inspector.breadcrumb.map((b) => b.id),
    ["hero"],
  );
  assert.equal(m.selectParent().selectedId, "hero");
  const noParent = m.selectParent();
  assert.equal(noParent.ok, false);
  assert.equal(noParent.reason, "no-parent");
  assert.equal(m.getState().selectedId, "hero"); // unchanged on refusal
});

test("unsupported type: selectable for explanation, zero controls, honest copy", () => {
  const m = model();
  const result = m.select("map-embed", { origin: "pointer" });
  assert.equal(result.ok, true);
  assert.equal(result.inspector.kind, null);
  assert.equal(result.inspector.status, "unsupported");
  assert.equal(result.inspector.canEdit, false);
  assert.deepEqual([...result.inspector.editableFields], []);
  assert.match(result.inspector.message, /can't be edited here yet/);
  assert.match(result.inspector.message, /Nothing was changed/);
  const edit = m.validateEdit("map-embed", "src", "https://example.com");
  assert.equal(edit.ok, false);
  assert.equal(edit.saved, false);
});

test("undeclared capability is not faked as editable; declared-none is read-only", () => {
  const m = createInspectorModel({
    nodes: [
      { id: "a", type: "text", label: "No declaration" },
      { id: "b", type: "text", label: "Declared none", editableFields: [] },
      { id: "c", type: "text", label: "Bogus field", editableFields: ["content", "teleport"] },
    ],
  });
  assert.equal(m.select("a").inspector.status, "no-controls-declared");
  assert.equal(m.select("a").inspector.canEdit, false);
  assert.equal(m.select("b").inspector.status, "read-only");
  const c = m.select("c").inspector;
  assert.deepEqual([...c.editableFields], ["content"]);
  assert.deepEqual([...c.unsupportedFields], ["teleport"]); // surfaced, not dropped silently
});

test("disabled, hidden, and missing nodes refuse selection without side effects", () => {
  const m = model();
  m.select("hero");
  for (const [id, reason] of [
    ["locked", "disabled"],
    ["ghost", "hidden"],
    ["nope", "not-found"],
  ]) {
    const result = m.select(id);
    assert.equal(result.ok, false, id);
    assert.equal(result.reason, reason, id);
    assert.equal(m.getState().selectedId, "hero", id);
  }
});

test("keyboard traversal: arrows wrap, Home/End, Page keys, disabled/hidden skipped", () => {
  const m = model();
  assert.equal(m.handleKey("ArrowDown").focusId, "hero"); // enters at first
  assert.equal(m.handleKey("ArrowDown").focusId, "hero-title");
  assert.equal(m.handleKey("ArrowUp").focusId, "hero");
  assert.equal(m.handleKey("ArrowUp").focusId, "map-embed"); // wraps; locked/ghost skipped
  assert.equal(m.handleKey("ArrowDown").focusId, "hero"); // wraps forward
  assert.equal(m.handleKey("End").focusId, "map-embed");
  assert.equal(m.handleKey("Home").focusId, "hero");
  assert.equal(m.handleKey("PageDown").focusId, "hero-photo"); // +5
  assert.equal(m.handleKey("PageUp").focusId, "hero");
  // Movement alone does not select.
  assert.equal(m.getState().selectedId, null);
});

test("keyboard: Enter/Space activate, activateOnMove selects, Tab is not trapped", () => {
  const m = model();
  m.handleKey("ArrowDown");
  m.handleKey("ArrowDown");
  const activated = m.handleKey("Enter");
  assert.equal(activated.handled, true);
  assert.equal(m.getState().selectedId, "hero-title");
  assert.equal(m.getState().origin, "keyboard");

  const moving = model();
  moving.handleKey("ArrowDown", { activateOnMove: true });
  moving.handleKey("ArrowDown", { activateOnMove: true });
  assert.equal(moving.getState().selectedId, "hero-title");

  assert.deepEqual({ ...m.handleKey("Tab") }, { handled: false, action: null });
  assert.equal(m.handleKey("x").handled, false);
});

test("no-wrap mode clamps at both ends; empty model handles keys honestly", () => {
  const m = model({ wrapTraversal: false });
  m.handleKey("End");
  assert.equal(m.handleKey("ArrowDown").focusId, "map-embed");
  m.handleKey("Home");
  assert.equal(m.handleKey("ArrowUp").focusId, "hero");

  const empty = createInspectorModel({ nodes: [] });
  assert.equal(empty.handleKey("ArrowDown").ok, false);
  assert.equal(empty.handleKey("Enter").handled, false);
  assert.equal(empty.handleKey("Escape").handled, false); // nothing open to close
  assert.deepEqual([...empty.listItems()], []);
});

test("focus return: close and Escape hand the host its original target", () => {
  const m = model();
  m.select("hero-cta", { origin: "pointer", returnFocusId: "preview-hero-cta" });
  // Re-selection keeps the original return target.
  m.select("hero-link", { origin: "list" });
  const closed = m.close();
  assert.equal(closed.closed, true);
  assert.equal(closed.focusReturn.targetId, "preview-hero-cta");
  assert.equal(closed.focusReturn.shouldRestore, true);
  assert.equal(m.getState().selectedId, null);
  assert.equal(m.close().closed, false); // idempotent, no invented focus move

  const m2 = model();
  m2.select("hero", { origin: "keyboard", returnFocusId: "section-list-hero" });
  const escaped = m2.handleKey("Escape");
  assert.equal(escaped.handled, true);
  assert.equal(escaped.focusReturn.targetId, "section-list-hero");
  assert.equal(escaped.focusReturn.reason, "escape");

  // No return target supplied -> null, never a guessed element.
  const m3 = model();
  m3.select("hero");
  assert.equal(m3.close().focusReturn, null);
});

test("roving tabindex and aria state follow focus/selection", () => {
  const m = model();
  let items = m.listItems();
  assert.equal(items.length, 7); // disabled + hidden excluded, unsupported included
  assert.equal(items.filter((i) => i.tabIndex === 0).length, 1);
  assert.equal(items[0].tabIndex, 0);
  const embed = items.find((i) => i.id === "map-embed");
  assert.equal(embed.supported, false);
  assert.match(embed.aria["aria-label"], /can't be edited here yet/);

  m.handleKey("ArrowDown");
  m.handleKey("ArrowDown");
  m.handleKey("Enter");
  items = m.listItems();
  const title = items.find((i) => i.id === "hero-title");
  assert.equal(title.tabIndex, 0);
  assert.equal(title.selected, true);
  assert.equal(title.aria["aria-selected"], true);
  assert.equal(items.filter((i) => i.selected).length, 1);
});

test("sheet (390) and inspector (1440) carry identical payloads", () => {
  const m = model();
  m.select("hero-photo");
  const sheet = m.presentation(390);
  const inspector = m.presentation(1440);
  assert.equal(sheet.surface, "sheet");
  assert.equal(inspector.surface, "inspector");
  assert.deepEqual(sheet.inspector, inspector.inspector);
  assert.equal(m.presentation(SHEET_BREAKPOINT_PX).surface, "sheet");
  assert.equal(m.presentation(SHEET_BREAKPOINT_PX + 1).surface, "inspector");
});

test("setNodes: surviving selection kept, removed selection cleared with focus return", () => {
  const m = model();
  m.select("hero-cta", { returnFocusId: "preview-hero-cta" });
  const kept = m.setNodes(NODES);
  assert.equal(kept.cleared, null);
  assert.equal(m.getState().selectedId, "hero-cta");

  const removed = m.setNodes(NODES.filter((n) => n.id !== "hero-cta"));
  assert.equal(removed.cleared.reason, "selection-removed");
  assert.equal(removed.cleared.previousSelectedId, "hero-cta");
  assert.equal(removed.cleared.focusReturn.targetId, "preview-hero-cta");
  assert.equal(m.getState().selectedId, null);
  assert.equal(m.getInspector(), null);

  // Becoming disabled under the selection is also an honest clear.
  const m2 = model();
  m2.select("hero");
  const unavailable = m2.setNodes(
    NODES.map((n) => (n.id === "hero" ? { ...n, disabled: true } : n)),
  );
  assert.equal(unavailable.cleared.reason, "selection-unavailable");
});

test("validateEdit: per-field rules, and it never claims to have saved", () => {
  const m = model();
  const ok = m.validateEdit("hero-cta", "label", "  Book  ");
  assert.equal(ok.ok, true);
  assert.equal(ok.value, "Book");
  assert.equal(ok.saved, false);
  assert.equal(ok.persistence, "none-local-model");

  assert.equal(m.validateEdit("hero-cta", "label", "   ").ok, false);
  assert.equal(m.validateEdit("hero-title", "level", 2).ok, true);
  assert.equal(m.validateEdit("hero-title", "level", 4).ok, false);
  assert.equal(m.validateEdit("hero-title", "alignment", "diagonal").ok, false);
  assert.equal(m.validateEdit("hero-body", "href", "https://example.com").ok, false); // undeclared field
  assert.equal(m.validateEdit("gone", "label", "x").ok, false);
});

test("photo alt: empty refused unless the host marked the photo decorative", () => {
  const m = model();
  assert.equal(m.validateEdit("hero-photo", "alt", "").ok, false);
  assert.equal(m.validateEdit("hero-photo", "alt", "Storefront at dusk").ok, true);
  const decorative = createInspectorModel({
    nodes: [{ id: "p", type: "photo", decorative: true, editableFields: ["alt"] }],
  });
  assert.equal(decorative.validateEdit("p", "alt", "").ok, true);
});

test("href safety: dangerous schemes refused, ordinary destinations allowed", () => {
  for (const bad of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,x",
    "vbscript:x",
    "java\tscript:x",
    "",
  ]) {
    assert.equal(validateHref(bad).ok, false, JSON.stringify(bad));
  }
  for (const good of [
    "https://example.com",
    "http://example.com",
    "mailto:a@b.c",
    "tel:+15551234567",
    "/menu",
    "#top",
    "menu.html",
  ]) {
    assert.equal(validateHref(good).ok, true, good);
  }
  const m = model();
  assert.equal(m.validateEdit("hero-link", "href", "javascript:alert(1)").ok, false);
});

test("malformed node sets throw instead of building a lying model", () => {
  assert.throws(() => createInspectorModel({ nodes: [{ type: "text" }] }), TypeError);
  assert.throws(() => createInspectorModel({ nodes: [{ id: "a" }] }), TypeError);
  assert.throws(
    () =>
      createInspectorModel({
        nodes: [
          { id: "a", type: "text" },
          { id: "a", type: "link" },
        ],
      }),
    /duplicate node id/,
  );
  assert.throws(() => createInspectorModel({ nodes: "nope" }), TypeError);
});

test("subscribers see selection and close; unsubscribe stops delivery", () => {
  const m = model();
  const events = [];
  const off = m.subscribe((e) => events.push(e.type));
  m.select("hero");
  m.select("hero"); // no change -> no duplicate event
  m.close();
  off();
  m.select("hero-body");
  assert.deepEqual(events, ["selection-changed", "closed"]);
});

test("parent cycles cannot hang breadcrumb construction", () => {
  const m = createInspectorModel({
    nodes: [
      { id: "a", type: "section", parentId: "b", editableFields: ["label"] },
      { id: "b", type: "section", parentId: "a", editableFields: ["label"] },
    ],
  });
  const { inspector } = m.select("a");
  assert.deepEqual(
    inspector.breadcrumb.map((b) => b.id),
    ["b"],
  );
});
