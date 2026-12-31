// #69 release review: section-based Create is an explicit, unchecked choice,
// shown only while section editing is on, cleared after every Create.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mountSectionCreateChoice,
  takeSectionCreateChoice,
} from "../public/section-create-choice.mjs";

function fakeDoc() {
  const make = (id) => {
    const wrap = { hidden: true };
    const box = { id, type: "checkbox", checked: true, closest: () => wrap };
    return { box, wrap };
  };
  const els = {
    "lw-sections-choice": make("lw-sections-choice"),
    sectionsChoice: make("sectionsChoice"),
  };
  return { els, getElementById: (id) => els[id]?.box ?? null };
}

test("shown unchecked only while section editing is on", async () => {
  const on = fakeDoc();
  assert.equal(await mountSectionCreateChoice({ doc: on, loadFlag: async () => true }), true);
  for (const { box, wrap } of Object.values(on.els)) {
    assert.equal(box.checked, false);
    assert.equal(wrap.hidden, false);
  }
  const off = fakeDoc();
  assert.equal(await mountSectionCreateChoice({ doc: off, loadFlag: async () => false }), false);
  for (const { box, wrap } of Object.values(off.els)) {
    assert.equal(box.checked, false);
    assert.equal(wrap.hidden, true);
  }
  const failing = fakeDoc();
  await mountSectionCreateChoice({
    doc: failing,
    loadFlag: async () => Promise.reject(Error("x")),
  });
  assert.equal(failing.els.sectionsChoice.wrap.hidden, true);
});

test("each Create takes the choice once; a hidden box never counts", async () => {
  const doc = fakeDoc();
  await mountSectionCreateChoice({ doc, loadFlag: async () => true });
  assert.equal(takeSectionCreateChoice(doc), false, "unchecked by default: free-form Create");
  doc.els.sectionsChoice.box.checked = true;
  assert.equal(takeSectionCreateChoice(doc), true);
  assert.equal(doc.els.sectionsChoice.box.checked, false, "cleared after the Create");
  assert.equal(takeSectionCreateChoice(doc), false);
  doc.els["lw-sections-choice"].box.checked = true;
  doc.els["lw-sections-choice"].wrap.hidden = true;
  assert.equal(takeSectionCreateChoice(doc), false);
});
