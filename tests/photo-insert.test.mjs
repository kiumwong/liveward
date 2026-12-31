// Add-a-photo placement (Job #165 V8 UX): explicit, named placement;
// canonical slot from birth; truthful refusals. Plus credits truthfulness:
// an own-photo replace strips the replaced curated photo's identity
// markers, Add never disturbs the credits footer, and Remove composed
// with the editor's credit drop leaves only the remaining photos'
// credits. Pure, no DOM.
import test from "node:test";
import assert from "node:assert/strict";
import {
  applySlotEdit,
  insertPhotoSlot,
  listPhotoSlots,
  removePhotoSlot,
} from "../public/lw-photo-slots.mjs";
import {
  curatedCreditsFooter,
  extractCreditsFooter,
  removePhotoCredit,
} from "../public/curated-credits.js";

const DOC =
  "<!doctype html><html><head><title>T</title></head><body><h1>T</h1>" +
  '<figure><img data-slot="hero" src="data:image/webp;base64,AAAA" alt="Hero"></figure>' +
  "<p>Body</p><footer>END</footer></body></html>";
const SRC = "data:image/webp;base64,BBBB";

test("after-selected lands after the anchor figure, before body copy", () => {
  const out = insertPhotoSlot(DOC, {
    src: SRC,
    alt: "Counter",
    placement: "after-selected",
    anchorId: "hero",
  });
  assert.equal(out.ok, true);
  assert.ok(out.html.indexOf("Counter") > out.html.indexOf("Hero"));
  assert.ok(out.html.indexOf("Counter") < out.html.indexOf("Body"));
  const slot = listPhotoSlots(out.html).find((s) => s.id === out.id);
  assert.equal(slot.alt, "Counter");
  assert.equal(slot.source, "upload:local");
});

test("top and end placements are exact", () => {
  const top = insertPhotoSlot(DOC, { src: SRC, alt: "Top", placement: "top" });
  assert.ok(top.html.indexOf("Top") < top.html.indexOf("<h1>"));
  const end = insertPhotoSlot(DOC, { src: SRC, alt: "End", placement: "end" });
  assert.ok(end.html.indexOf("End") > end.html.indexOf("END"));
});

test("ids never collide with existing slots", () => {
  const a = insertPhotoSlot(DOC, { src: SRC, alt: "A", placement: "end" });
  const b = insertPhotoSlot(a.html, { src: SRC, alt: "B", placement: "end" });
  assert.notEqual(a.id, b.id);
  assert.equal(listPhotoSlots(b.html).length, 3);
});

test("decorative insert carries marker and empty alt; alt text is escaped", () => {
  const d = insertPhotoSlot(DOC, { src: SRC, alt: "ignored", decorative: true, placement: "end" });
  const slot = listPhotoSlots(d.html).find((s) => s.id === d.id);
  assert.equal(slot.altState, "decorative");
  const e = insertPhotoSlot(DOC, { src: SRC, alt: 'a "quoted" <tag>', placement: "end" });
  assert.ok(e.html.includes("&quot;quoted&quot;"));
  assert.ok(!e.html.includes('alt="a "quoted"'));
});

test("truthful refusals: missing anchor, no body, does not fit", () => {
  assert.equal(
    insertPhotoSlot(DOC, { src: SRC, placement: "after-selected", anchorId: "nope" }).reason,
    "no_anchor",
  );
  assert.equal(insertPhotoSlot("<html></html>", { src: SRC, placement: "end" }).reason, "no_body");
  const big = "data:image/webp;base64," + "A".repeat(160500);
  assert.equal(insertPhotoSlot(DOC, { src: big, placement: "end" }).reason, "does_not_fit");
});

// Two curated photos with a credits footer naming both, as generation /
// the resolver leave them. The editor drops a departing photo's credit
// line via removePhotoCredit (title from the host catalog list, matched
// by exact src); these tests pin the slot-layer half of that contract.
const CREDITED =
  "<!doctype html><html><head><title>T</title></head><body><h1>T</h1>" +
  '<figure><img data-slot="hero" data-subject="coffee" src="data:image/webp;base64,AAAA" ' +
  'alt="Illustrative stock photo: Croissant Coffee"></figure>' +
  '<figure><img data-slot="product-1" data-liveward-asset="dessert-cafe.product-1" ' +
  'src="data:image/webp;base64,CCCC" alt="Illustrative stock photo: Homemade cookies"></figure>' +
  curatedCreditsFooter([
    { title: "Croissant Coffee", creator: "Ann", license: "CC BY", licenseVersion: "4.0" },
    { title: "Homemade cookies", creator: "Bob", license: "CC BY", licenseVersion: "4.0" },
  ]) +
  "</body></html>";

test("own-photo replace strips curated identity markers, keeps the slot", () => {
  const out = applySlotEdit(CREDITED, "product-1", {
    src: SRC,
    alt: "Our cookies",
    source: "upload:local",
  });
  assert.equal(out.ok, true);
  assert.ok(!out.html.includes("data-liveward-asset"), "catalog identity gone");
  assert.ok(!out.html.includes('data-slot="product-1"'), "stock slot marker gone");
  const slot = listPhotoSlots(out.html).find((s) => s.id === "product-1");
  assert.equal(slot.source, "upload:local");
  assert.equal(slot.alt, "Our cookies");
  // The other curated photo keeps its markers and its credit; the editor
  // drops the replaced photo's credit line on top of this edit.
  assert.ok(out.html.includes('data-slot="hero"'));
  const settled = removePhotoCredit(out.html, "Homemade cookies");
  assert.ok(!settled.includes("Homemade cookies"), "replaced credit dropped");
  assert.ok(settled.includes("Croissant Coffee"), "remaining credit kept");
  assert.ok(extractCreditsFooter(settled), "footer stays while a credit remains");
});

test("framing/alt edit on a curated photo keeps its markers and credit", () => {
  const out = applySlotEdit(CREDITED, "hero", { alt: "Coffee and a croissant" });
  assert.equal(out.ok, true);
  assert.ok(out.html.includes('data-slot="hero"'));
  assert.ok(out.html.includes('data-subject="coffee"'));
  assert.equal(extractCreditsFooter(out.html), extractCreditsFooter(CREDITED));
});

test("remove plus credit drop leaves only the remaining photo's credit", () => {
  const removed = removePhotoSlot(CREDITED, "product-1");
  assert.equal(removed.ok, true);
  const settled = removePhotoCredit(removed.html, "Homemade cookies");
  assert.ok(!settled.includes("Homemade cookies"), "removed photo and credit both gone");
  assert.ok(settled.includes("Croissant Coffee"), "remaining credit kept");
  // Removing the last curated photo removes the footer entirely.
  const last = removePhotoCredit(removePhotoSlot(settled, "hero").html, "Croissant Coffee");
  assert.equal(extractCreditsFooter(last), "");
  assert.ok(!last.includes("Illustrative stock photos"));
});

test("add-a-photo never disturbs the credits footer, at any placement", () => {
  const footer = extractCreditsFooter(CREDITED);
  assert.ok(footer);
  for (const placement of ["after-selected", "top", "end"]) {
    const out = insertPhotoSlot(CREDITED, {
      src: SRC,
      alt: "Ours",
      placement,
      anchorId: "hero",
    });
    assert.equal(out.ok, true, placement);
    assert.equal(extractCreditsFooter(out.html), footer, placement);
  }
});
