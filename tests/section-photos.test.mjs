// #69 photos in section layouts (founder decision, Dec 31): a section carries
// its photos as the exact tags Studio's photo editor reads and writes; credits
// come from catalog ids; Create picks photos the way HTML pages do and embeds
// them from the photo files; a photo-only change saved over a section
// revision keeps the sections. Local files only: no network, no inference.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { MAX_MANIFEST_BYTES, validateManifest } from "../src/section.mjs";
import { renderRevision, PHOTO_ASSETS } from "../src/section-render.mjs";
import {
  attachSectionPhotos,
  chooseSectionPhotos,
  exactRepair,
  generateSections,
  revisionAndPhotosFromReply,
  sectionMessages,
} from "../src/section-generation.mjs";
import { editSection } from "../src/workspace/section-edit.mjs";
import { liftSectionPhotos } from "../src/section-photo-lift.mjs";
import {
  applySlotEdit,
  insertPhotoSlot,
  listPhotoSlots,
  removePhotoSlot,
} from "../public/lw-photo-slots.mjs";
import { CONTENT_CSP } from "../public/content-csp.js";
import { photoName } from "../src/curated-preresolve.mjs";

const src = "data:image/webp;base64," + "QUJD".repeat(500);
const catalogPhoto = (asset) => ({
  attrs: [
    ["class", "lw-photo"],
    ["src", src],
    ["alt", asset.title],
    ["data-liveward-asset", asset.id],
    ["data-slot", asset.slot],
  ],
});
const coffee = PHOTO_ASSETS.filter((a) => a.industry === "coffee");
const base = () => ({
  id: "draft",
  sectionContractVersion: 1,
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: {
        title: "Corner Cafe",
        body: "Fresh coffee",
        ctaLabel: "Visit",
        ctaTarget: "contact",
      },
      photos: [catalogPhoto(coffee[0])],
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    { id: "contact", kind: "contact", fields: { title: "Contact", body: "Say hi" } },
  ],
});
const assets = {
  fetch: async (request) => {
    const path = new URL(typeof request === "string" ? request : request.url).pathname;
    try {
      return new Response(await readFile(new URL("../public" + path, import.meta.url)));
    } catch {
      return new Response(null, { status: 404 });
    }
  },
};

test("contract: photo tags from a fixed attribute list, on photo kinds only, within budget", () => {
  validateManifest(base());
  const bad = (mutate) => {
    const r = base();
    mutate(r);
    assert.throws(() => validateManifest(r), /Invalid photo/);
  };
  const attr = (r, name, value) => {
    r.sections[0].photos[0].attrs.find((a) => a[0] === name)[1] = value;
  };
  bad((r) => (r.sections[2].photos = [catalogPhoto(coffee[1])]));
  bad((r) => attr(r, "src", "https://example.com/a.webp"));
  bad((r) => attr(r, "src", "data:image/svg+xml;base64,QUJD"));
  bad((r) => attr(r, "data-liveward-asset", "Not An Id"));
  bad((r) => attr(r, "class", "x onload"));
  bad((r) => r.sections[0].photos[0].attrs.push(["onerror", "x"]));
  bad((r) => r.sections[0].photos[0].attrs.push(["style", "background:url(x)"]));
  bad((r) => r.sections[0].photos[0].attrs.push(["alt", "twice"]));
  bad((r) => (r.sections[0].photos[0].attrs = [["alt", "no src"]]));
  bad((r) => (r.sections[1].photosBefore = [catalogPhoto(coffee[1])]));
  bad((r) => (r.sections[0].photosAfter = [catalogPhoto(coffee[1])]));
  bad((r) => (r.sections[0].credits = [coffee[0].id]));
  bad((r) => (r.sections[2].credits = ["Not An Id"]));
  assert.ok(MAX_MANIFEST_BYTES > 65536 + 160000);
});

test("render: the stored tag as is, catalog credits, exact repair holds", () => {
  const { html } = renderRevision(base());
  assert.match(
    html,
    new RegExp(
      `<img class="lw-photo" src="data:image/webp;base64,[^"]+" alt="${coffee[0].title}" data-liveward-asset="${coffee[0].id}" data-slot="hero">`,
    ),
  );
  assert.match(html, /Illustrative stock photos: “[^”]+” by /);
  assert.ok(exactRepair(html));
  // An id the catalog doesn't know never renders or credits.
  const r = base();
  r.sections[0].photos[0].attrs[3][1] = "nowhere.hero";
  assert.throws(() => renderRevision(r), /Invalid photo/);
  const c = base();
  c.sections[2].credits = ["nowhere.hero"];
  assert.throws(() => renderRevision(c), /Invalid photo/);
});

test("a text edit keeps the section's photo; the stored shape stays exact", () => {
  const stored = { ...base(), id: "rev-0" };
  const edited = editSection(stored, "hero", { title: "Evening Cafe" });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.revision.sections[0].photos, base().sections[0].photos);
  assert.deepEqual(Object.keys(edited.revision.sections[1]).sort(), ["fields", "id", "kind"]);
});

test("choice: named photo first, unknown name takes the page's group, no repeats, hero default", () => {
  const r = base();
  delete r.sections[0].photo;
  const chosen = chooseSectionPhotos(r, [
    { sectionId: "hero", name: photoName(coffee[1]) },
    { sectionId: "menu", name: "made-up" },
    { sectionId: "contact", name: photoName(coffee[2]) },
  ]);
  assert.deepEqual(
    chosen.map((c) => [c.sectionId, c.asset.id]),
    [
      ["hero", coffee[1].id],
      ["menu", coffee[0].id],
    ],
  );
  const fallback = chooseSectionPhotos(r, []);
  assert.deepEqual(
    fallback.map((c) => c.sectionId),
    ["hero"],
  );
});

test("reply parsing keeps photo wishes out of the revision and drops ones the contract can't hold", () => {
  const parsed = revisionAndPhotosFromReply(
    JSON.stringify({
      sections: [
        { id: "hero", kind: "hero", fields: base().sections[0].fields, photo: "Three-Lattes" },
        { ...base().sections[1], photo: 7 },
        { ...base().sections[2], photo: "x" },
      ],
    }),
    "draft",
  );
  assert.ok(parsed);
  assert.deepEqual(parsed.photos, [{ sectionId: "hero", name: "three-lattes" }]);
  assert.ok(parsed.revision.sections.every((s) => !("photo" in s)));
});

test("Create: photos embedded from the photo files, page renders and repairs exactly", async () => {
  const reply = {
    sections: [
      { id: "hero", kind: "hero", fields: base().sections[0].fields, photo: photoName(coffee[0]) },
      { ...base().sections[1], photo: "made-up" },
      base().sections[2],
    ],
  };
  const provider = {
    run: async () => ({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  };
  const messages = sectionMessages("A corner cafe", [], { assets });
  assert.match(messages[0].content, /PHOTOS:\n/);
  assert.doesNotMatch(sectionMessages("A corner cafe", [])[0].content, /PHOTOS:/);
  const result = await generateSections(provider, { id: "m", max: 1 }, messages, "draft", {
    assets,
    baseUrl: "https://studio.test/",
  });
  assert.deepEqual(
    result.revision.sections
      .filter((s) => s.photos)
      .map((s) => [s.id, s.photos[0].attrs.find((a) => a[0] === "data-liveward-asset")[1]]),
    [
      ["hero", coffee[0].id],
      ["menu", coffee[1].id],
    ],
  );
  validateManifest(result.revision);
  assert.ok(exactRepair(result.html));
  // Unreadable photo files: the page is made without photos, never broken.
  const bare = {
    ...result.revision,
    sections: result.revision.sections.map((s) => ({ id: s.id, kind: s.kind, fields: s.fields })),
  };
  const failed = await attachSectionPhotos(bare, [{ sectionId: "hero", name: "x" }], {
    assets: { fetch: async () => new Response(null, { status: 404 }) },
  });
  assert.ok(failed.sections.every((s) => !s.photos));
});

const META = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">`;
const page = (r) => renderRevision(r).html.replace(META, "");
const upload = "data:image/jpeg;base64," + "/9j/".repeat(300);

test("photo editor changes saved over sections keep the sections, byte for byte", () => {
  let rev = { ...base(), id: "rev-0" };
  rev.sections[1].photos = [catalogPhoto(coffee[1])];
  const steps = [
    ["alt", (h) => applySlotEdit(h, listPhotoSlots(h)[0].id, { alt: "Lattes" }).html],
    [
      "framing",
      (h) =>
        applySlotEdit(h, listPhotoSlots(h)[0].id, {
          frameDesktop: { x: 30, y: 40, zoom: 1.5 },
          framePhone: { x: 60, y: 50, zoom: 1 },
        }).html,
    ],
    [
      "replace with own photo",
      (h) =>
        applySlotEdit(h, listPhotoSlots(h)[1].id, {
          src: upload,
          source: "upload:local",
          alt: "Our counter",
        }).html,
    ],
    ["decorative", (h) => applySlotEdit(h, listPhotoSlots(h)[0].id, { decorative: true }).html],
    [
      "add after the selected photo",
      (h) =>
        insertPhotoSlot(h, {
          src: upload,
          alt: "Added",
          placement: "after-selected",
          anchorId: listPhotoSlots(h)[0].id,
        }).html,
    ],
    [
      "add at the top",
      (h) => insertPhotoSlot(h, { src: upload, alt: "Top", placement: "top" }).html,
    ],
    [
      "add at the end",
      (h) => insertPhotoSlot(h, { src: upload, alt: "End", placement: "end" }).html,
    ],
    ["remove an added photo", (h) => removePhotoSlot(h, listPhotoSlots(h)[2].id).html],
    ["remove the hero photo", (h) => removePhotoSlot(h, listPhotoSlots(h)[1].id).html],
  ];
  for (const [name, change] of steps) {
    const html = change(page(rev));
    const lifted = liftSectionPhotos(rev, html);
    assert.ok(lifted, name + ": kept as sections");
    assert.equal(page(lifted), html, name + ": renders back exactly");
    validateManifest(lifted);
    rev = lifted;
  }
  // The replaced stock photo keeps its credit line, as Studio left it.
  assert.deepEqual(rev.sections[2].credits, [coffee[0].id, coffee[1].id]);
  // Text edits through the section panel keep every photo.
  const edited = editSection(rev, "hero", { title: "Evening Cafe" });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.revision.sections[0].photosBefore, rev.sections[0].photosBefore);
  assert.deepEqual(edited.revision.sections[2].photosAfter, rev.sections[2].photosAfter);
});

test("anything but a photo change is not lifted: the page is saved whole, as before", () => {
  const rev = { ...base(), id: "rev-0" };
  const html = page(rev);
  for (const changed of [
    html.replace("Fresh coffee", "Fresh tea"),
    html.replace("</style>", "body{color:red}</style>"),
    html.replace("<h1>", '<h1 class="x">'),
    html.replace('<img class="lw-photo"', '<img onerror="x" class="lw-photo"'),
    html.replace('class="lw-photo"', 'class="lw-photo" style="background:url(x)"'),
    html.replace("</body>", "<script>x</script></body>"),
    html.replace("</body>", '<img src="https://example.com/x.png" alt=""></body>'),
    html.replace(/Illustrative stock photos: [^<]*/, "Photos by me."),
    html.replace("</head>", META + "</head>"),
  ])
    assert.equal(liftSectionPhotos(rev, changed), null);
});

test("publish: a saved section revision with photos and credits builds as a public page", async () => {
  // The same builder the publishing release uses, on what the workspace
  // publisher reads for a manifest (revisionHtml of the stored sections).
  const { createPageBuilder } = await import("../src/public-page.mjs");
  const { publishable } = await import("../src/badge.mjs");
  const { revisionHtml } = await import("../src/workspace/section-edit.mjs");
  const saved = base();
  saved.sections[1].photos = [catalogPhoto(coffee[1])];
  saved.sections[2].credits = [coffee[0].id, coffee[1].id];
  validateManifest(saved);
  const html = revisionHtml({ ...saved, id: "rev-1" });
  const build = createPageBuilder({
    planOf: async () => "free",
    badge: publishable,
    savedFavicon: true,
  });
  const page = await build(html, { owner: "a", projectId: "p", revisionId: "r1" });
  assert.match(page, /^<!doctype html>/i);
  assert.equal(
    (page.match(/<img class="lw-photo" src="data:image\/webp;base64,/g) ?? []).length,
    2,
  );
  assert.match(page, /Illustrative stock photos:/);
  assert.match(page, /Made with Liveward/i);
  assert.match(CONTENT_CSP, /img-src data:/, "embedded photos are allowed on served sites");
});
