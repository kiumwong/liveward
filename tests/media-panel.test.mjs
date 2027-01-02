// Complete V8 Media editor (#165): Direct tabs, captions, reordering.
// Pure slot-layer behaviour plus source-level panel contract; the mounted
// journey is covered by scripts/browser-photo-swap.mjs at 1440/390.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applySlotEdit,
  insertPhotoSlot,
  listPhotoSlots,
  movePhotoSlot,
} from "../public/lw-photo-slots.mjs";

const page = (inner) => `<!doctype html><html><head></head><body>${inner}</body></html>`;
const img = (id, alt) =>
  `<img data-lw-photo-id="${id}" data-lw-photo-source="upload:local" alt="${alt}" src="data:image/webp;base64,AAAA">`;

test("caption is read from figcaption and written back exactly", () => {
  const html = page(
    `<figure>${img("hero", "Cafe")}<figcaption>Fresh &amp; warm</figcaption></figure>`,
  );
  assert.equal(listPhotoSlots(html)[0].caption, "Fresh & warm");
  const out = applySlotEdit(html, "hero", { caption: "New <caption>" });
  assert.equal(out.ok, true);
  assert.equal(listPhotoSlots(out.html)[0].caption, "New <caption>");
  assert.match(out.html, /<figcaption>New &lt;caption&gt;<\/figcaption>/);
  const cleared = applySlotEdit(out.html, "hero", { caption: "" });
  assert.equal(listPhotoSlots(cleared.html)[0].caption, "");
  assert.doesNotMatch(cleared.html, /figcaption/);
});

test("caption on a bare img wraps it in a marginless figure", () => {
  const out = applySlotEdit(page(img("hero", "Cafe")), "hero", { caption: "Hello" });
  assert.equal(out.ok, true);
  assert.match(out.html, /<figure style="margin:0">/);
  assert.equal(listPhotoSlots(out.html)[0].caption, "Hello");
});

test("inserted photo carries its caption", () => {
  const out = insertPhotoSlot(page("<p>x</p>"), {
    src: "data:image/webp;base64,AAAA",
    alt: "Mine",
    caption: "Mine, captioned",
    placement: "end",
  });
  assert.equal(out.ok, true);
  assert.equal(listPhotoSlots(out.html)[0].caption, "Mine, captioned");
});

test("reordering swaps photos with their captions and refuses the edge", () => {
  const html = page(
    `<figure>${img("a", "A")}<figcaption>Cap A</figcaption></figure>` +
      `<figure>${img("b", "B")}<figcaption>Cap B</figcaption></figure>`,
  );
  const out = movePhotoSlot(html, "b", -1);
  assert.equal(out.ok, true);
  assert.deepEqual(
    listPhotoSlots(out.html).map((s) => [s.id, s.caption]),
    [
      ["b", "Cap B"],
      ["a", "Cap A"],
    ],
  );
  assert.deepEqual(movePhotoSlot(html, "a", -1), { ok: false, reason: "at_edge" });
  assert.deepEqual(movePhotoSlot(html, "nope", 1), { ok: false, reason: "no_photo" });
});

test("media panel exposes the six Direct categories and truthful planned states", () => {
  const src = readFileSync(new URL("../public/lw-photo-editor.mjs", import.meta.url), "utf8");
  for (const name of ["Website", "Uploads", "Library", "AI images", "Brand", "Unused"])
    assert.ok(src.includes(`"${name}"`), name);
  assert.match(src, /image placement/);
  assert.match(src, /Preview placement/);
  assert.match(src, /Restore hidden uploads/);
  assert.match(src, /AI images are planned, not available yet/);
  assert.match(src, /Logo and favicon editing is planned, not available yet/);
  assert.match(src, /Apply to draft/);
  // No shared editor files are needed for the panel: it mounts in the
  // existing Photos/Media host Kevin's shell preserves.
  assert.doesNotMatch(src, /tabSections.*Media|mediaTab.*tabPhotos/);
});

test("shared multi-image figure caption is never attributed or rewritten", () => {
  const html = page(
    `<figure>${img("a", "A")}${img("b", "B")}<figcaption>Shared</figcaption></figure>` +
      img("c", "C"),
  );
  assert.deepEqual(
    listPhotoSlots(html).map((s) => [s.id, s.caption, s.sharedFigure]),
    [
      ["a", "", true],
      ["b", "", true],
      ["c", "", false],
    ],
  );
  for (const edit of [{ caption: "Mine" }, { caption: "" }, { alt: "A2", caption: "" }]) {
    const out = applySlotEdit(html, "a", edit);
    assert.equal(out.ok, true);
    assert.match(out.html, /<figcaption>Shared<\/figcaption>/);
    assert.doesNotMatch(out.html, /Mine/);
  }
  assert.deepEqual(movePhotoSlot(html, "b", 1), { ok: false, reason: "shared_figure" });
  assert.deepEqual(movePhotoSlot(html, "c", -1), { ok: false, reason: "shared_figure" });
});

test("uppercase and mixed-case figures get the same caption protection", () => {
  // Dot's exact reproduction on #334: uppercase tags yielded
  // sharedFigure=false, so a caption edit nested a new figure inside the
  // shared one and moving b later pulled c into it.
  const html = page(
    `<FIGURE>${img("a", "A")}${img("b", "B")}<FIGCAPTION>Shared</FIGCAPTION></FIGURE>` +
      img("c", "C"),
  );
  assert.deepEqual(
    listPhotoSlots(html).map((s) => [s.id, s.caption, s.sharedFigure]),
    [
      ["a", "", true],
      ["b", "", true],
      ["c", "", false],
    ],
  );
  const edited = applySlotEdit(html, "a", { caption: "Mine" });
  assert.equal(edited.ok, true);
  assert.match(edited.html, /<FIGCAPTION>Shared<\/FIGCAPTION>/);
  assert.doesNotMatch(edited.html, /Mine/);
  assert.deepEqual(movePhotoSlot(html, "b", 1), { ok: false, reason: "shared_figure" });
  assert.deepEqual(movePhotoSlot(html, "c", -1), { ok: false, reason: "shared_figure" });
  // A single-photo mixed-case figure still reads, writes, and moves as one
  // unit, preserving the authored closing tag bytes.
  const single = page(img("a", "A") + `<FiGuRe>${img("b", "B")}</FIGURE >`);
  const captioned = applySlotEdit(single, "b", { caption: "Cap B" });
  assert.equal(captioned.ok, true);
  assert.match(captioned.html, /<figcaption>Cap B<\/figcaption><\/FIGURE >/);
  assert.equal(listPhotoSlots(captioned.html)[1].caption, "Cap B");
  const moved = movePhotoSlot(captioned.html, "b", -1);
  assert.equal(moved.ok, true);
  assert.deepEqual(
    listPhotoSlots(moved.html).map((s) => [s.id, s.caption]),
    [
      ["b", "Cap B"],
      ["a", ""],
    ],
  );
});

test("mixed bare and single-image figure reorder keeps caption with its photo", () => {
  const html = page(
    img("a", "A") + `<figure>${img("b", "B")}<figcaption>Cap B</figcaption></figure>`,
  );
  const out = movePhotoSlot(html, "b", -1);
  assert.equal(out.ok, true);
  assert.deepEqual(
    listPhotoSlots(out.html).map((s) => [s.id, s.caption]),
    [
      ["b", "Cap B"],
      ["a", ""],
    ],
  );
  // Exact undo is the editor restoring prior HTML; the move is one unit.
  assert.equal(movePhotoSlot(out.html, "b", 1).html, html);
});

test("unchanged caption preserves authored figcaption bytes exactly", () => {
  const rich =
    `<figure><img data-lw-photo-id="a" alt="Old" src="data:image/webp;base64,AAAA">` +
    `<figcaption class="caption"><strong>Keep</strong> this</figcaption></figure>`;
  const slot = listPhotoSlots(rich)[0];
  assert.equal(slot.caption, "Keep this");
  const out = applySlotEdit(rich, "a", { alt: "New", caption: slot.caption });
  assert.equal(out.ok, true);
  assert.match(out.html, /<figcaption class="caption"><strong>Keep<\/strong> this<\/figcaption>/);
  // A caption longer than the editor input is not truncated when unchanged.
  const long = "x".repeat(200);
  const longHtml = page(`<figure>${img("a", "A")}<figcaption>${long}</figcaption></figure>`);
  const kept = applySlotEdit(longHtml, "a", {
    alt: "A2",
    caption: listPhotoSlots(longHtml)[0].caption,
  });
  assert.match(kept.html, new RegExp(`<figcaption>${long}</figcaption>`));
  // An explicitly changed caption keeps the authored figcaption attributes.
  const changed = applySlotEdit(rich, "a", { caption: "Changed" });
  assert.match(changed.html, /<figcaption class="caption">Changed<\/figcaption>/);
  // Replacement clearing the caption still removes it.
  const cleared = applySlotEdit(rich, "a", { caption: "" });
  assert.doesNotMatch(cleared.html, /figcaption/);
});

test("reorder fails closed inside picture or link parents", () => {
  const html =
    `<picture><source srcset="a.webp">${img("a", "A")}</picture>` +
    `<figure>${img("b", "B")}<figcaption>B</figcaption></figure>`;
  assert.equal(listPhotoSlots(html)[0].unsupportedParent, true);
  assert.deepEqual(movePhotoSlot(html, "b", -1), {
    ok: false,
    reason: "unsupported_parent",
  });
  assert.deepEqual(movePhotoSlot(html, "a", 1), {
    ok: false,
    reason: "unsupported_parent",
  });
  const linked = page(`<a href="/x">${img("a", "A")}</a>` + img("b", "B"));
  assert.deepEqual(movePhotoSlot(linked, "b", -1), {
    ok: false,
    reason: "unsupported_parent",
  });
  // Ordinary siblings still move.
  assert.equal(movePhotoSlot(page(img("a", "A") + img("b", "B")), "b", -1).ok, true);
});

test("new caption never wraps a figure inside picture or link", () => {
  const pic = page(`<picture><source srcset="a.webp">${img("a", "A")}</picture>`);
  assert.equal(listPhotoSlots(pic)[0].captionBlocked, true);
  const out = applySlotEdit(pic, "a", { alt: "A2", caption: "Nope" });
  assert.equal(out.ok, true);
  assert.doesNotMatch(out.html, /<figure/);
  assert.doesNotMatch(out.html, /figcaption/);
  assert.match(out.html, /<picture><source srcset="a\.webp"><img[^>]*alt="A2"/);
  assert.equal(listPhotoSlots(out.html)[0].caption, "");
  const linked = page(`<a href="/x">${img("a", "A")}</a>`);
  const linkedOut = applySlotEdit(linked, "a", { caption: "Nope" });
  assert.doesNotMatch(linkedOut.html, /<figure/);
  // A figure that contains a picture keeps its editable caption, and the
  // responsive source bytes are preserved exactly.
  const figPic = page(
    `<figure><picture><source srcset="a.webp">${img("a", "A")}</picture>` +
      `<figcaption>Old</figcaption></figure>`,
  );
  assert.equal(listPhotoSlots(figPic)[0].captionBlocked, false);
  const edited = applySlotEdit(figPic, "a", { caption: "New" });
  assert.match(edited.html, /<source srcset="a\.webp">/);
  assert.equal(listPhotoSlots(edited.html)[0].caption, "New");
  const altOnly = applySlotEdit(figPic, "a", { alt: "A2", caption: "Old" });
  assert.match(altOnly.html, /<figcaption>Old<\/figcaption>/);
  assert.match(altOnly.html, /<source srcset="a\.webp">/);
  // Inserting after a picture- or link-wrapped photo fails closed: the
  // first closing tag is not the outer boundary, so a linked picture
  // would otherwise put the new photo inside the old link.
  for (const anchorHtml of [
    pic,
    page(`<a href="/x"><picture><source srcset="a.webp">${img("a", "A")}</picture></a>`),
  ])
    assert.deepEqual(
      insertPhotoSlot(anchorHtml, {
        src: "data:image/webp;base64,BBBB",
        alt: "Mine",
        placement: "after-selected",
        anchorId: "a",
      }),
      { ok: false, reason: "unsupported_parent" },
    );
  // Inserting after a captioned figure lands after the whole figure.
  const captioned = page(`<figure>${img("a", "A")}<figcaption>Cap</figcaption></figure>`);
  const inserted = insertPhotoSlot(captioned, {
    src: "data:image/webp;base64,BBBB",
    alt: "Mine",
    placement: "after-selected",
    anchorId: "a",
  });
  assert.equal(inserted.ok, true);
  assert.ok(inserted.html.indexOf("</figure>") < inserted.html.lastIndexOf("<figure"));
});
