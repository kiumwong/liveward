// Add-a-photo placement (Job #165 V8 UX): explicit, named placement;
// canonical slot from birth; truthful refusals. Pure, no DOM.
import test from "node:test";
import assert from "node:assert/strict";
import { insertPhotoSlot, listPhotoSlots } from "../public/lw-photo-slots.mjs";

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
