import { test } from "node:test";
import assert from "node:assert/strict";
import { captureReturnFocus, restoreReturnFocus } from "../public/workspace-mount.mjs";

function fixture() {
  const doc = { elements: new Map(), calls: [] };
  doc.body = { id: "body", isConnected: true };
  doc.documentElement = { id: "html", isConnected: true };
  doc.activeElement = doc.body;
  doc.getElementById = (id) => doc.elements.get(id);
  doc.defaultView = { getComputedStyle: (el) => ({ visibility: el.visibility }) };
  function el(id, tagName = "BUTTON") {
    const element = {
      id,
      tagName,
      hidden: false,
      disabled: false,
      isConnected: true,
      ancestorHidden: false,
      cssDisabled: false,
      ariaDisabled: false,
      rects: 1,
      visibility: "visible",
      getClientRects() {
        return { length: this.rects };
      },
      closest() {
        return this.ancestorHidden ? {} : null;
      },
      matches() {
        return this.cssDisabled;
      },
      getAttribute() {
        return this.ariaDisabled ? "true" : null;
      },
      focus(options) {
        if (this.rejectFocus) return;
        doc.activeElement = this;
        doc.calls.push({ id, options });
      },
    };
    doc.elements.set(id, element);
    return element;
  }
  return { doc, el, button: el("showPreview"), heading: el("editorHeading", "H2") };
}

test("return focus captures and restores a stable visible control without scrolling", () => {
  const { doc, button } = fixture();
  doc.activeElement = button;
  const focusId = captureReturnFocus(doc);
  assert.equal(focusId, "showPreview");
  doc.activeElement = doc.body;
  assert.equal(restoreReturnFocus(doc, focusId), true);
  assert.equal(doc.activeElement, button);
  assert.deepEqual(doc.calls, [{ id: "showPreview", options: { preventScroll: true } }]);
});

test("return focus does not override a connected user focus target", () => {
  const { doc, el } = fixture();
  const newTarget = el("otherControl");
  doc.activeElement = newTarget;
  assert.equal(restoreReturnFocus(doc, "showPreview"), false);
  assert.equal(doc.activeElement, newTarget);
  assert.deepEqual(doc.calls, []);
});

test("return focus never remembers arbitrary or dynamic targets", () => {
  const { doc, el } = fixture();
  for (const [id, tag] of [
    ["private-draft-text", "TEXTAREA"],
    ["project-private-id", "BUTTON"],
    ["workspaceCreate", "BUTTON"],
    ["showCode", "TEXTAREA"],
  ]) {
    doc.activeElement = el(id, tag);
    assert.equal(captureReturnFocus(doc), null);
  }
});

const unusable = [
  ["hidden", true],
  ["disabled", true],
  ["isConnected", false],
  ["ancestorHidden", true],
  ["cssDisabled", true],
  ["ariaDisabled", true],
  ["rects", 0],
  ["visibility", "hidden"],
];
for (const [key, value] of unusable) {
  test(`return focus rejects ${key}=${value} at capture and restore`, () => {
    const { doc, button, heading } = fixture();
    doc.activeElement = button;
    button[key] = value;
    assert.equal(captureReturnFocus(doc), null);
    doc.activeElement = doc.body;
    assert.equal(restoreReturnFocus(doc, "showPreview"), true);
    assert.equal(doc.activeElement, heading);
  });
}

test("return focus falls back to heading when target is absent, disallowed or refuses focus", () => {
  for (const id of ["tabSections", "arbitrary-private-id", "showPreview"]) {
    const { doc, button, heading, el } = fixture();
    if (id === "showPreview") button.rejectFocus = true;
    if (id === "arbitrary-private-id") el(id);
    assert.equal(restoreReturnFocus(doc, id), true);
    assert.equal(doc.activeElement, heading);
  }
});

test("return focus does not focus a hidden fallback", () => {
  const { doc, heading } = fixture();
  heading.ancestorHidden = true;
  assert.equal(restoreReturnFocus(doc, null), false);
  assert.deepEqual(doc.calls, []);
});
