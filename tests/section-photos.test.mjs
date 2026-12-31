// #69 photos in section layouts (founder decision, Dec 31): a section carries
// one embedded catalog photo; alt text and credits come from the catalog; the
// Create path picks photos the way HTML pages do and embeds them from the
// photo files. Local files only: no network, no inference.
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
import { photoName } from "../src/curated-preresolve.mjs";

const src = "data:image/webp;base64," + "QUJD".repeat(500);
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
      photo: { asset: coffee[0].id, src },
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

test("contract: one embedded catalog photo on photo kinds only, within budget", () => {
  validateManifest(base());
  const bad = (mutate) => {
    const r = base();
    mutate(r);
    assert.throws(() => validateManifest(r), /Invalid photo/);
  };
  bad((r) => (r.sections[2].photo = { asset: coffee[1].id, src }));
  bad((r) => (r.sections[0].photo.src = "https://example.com/a.webp"));
  bad((r) => (r.sections[0].photo.src = "data:image/svg+xml;base64,QUJD"));
  bad((r) => (r.sections[0].photo.asset = "Not An Id"));
  bad((r) => (r.sections[0].photo.alt = "model-written"));
  bad((r) => (r.sections[0].photo.src = "data:image/webp;base64," + "A".repeat(46000)));
  bad((r) => (r.sections[1].photo = { asset: coffee[0].id, src }));
  assert.ok(MAX_MANIFEST_BYTES > 65536 + 110000);
});

test("render: catalog alt text, page credits, CONTENT_CSP-safe, exact repair holds", () => {
  const { html } = renderRevision(base());
  assert.match(
    html,
    new RegExp(
      `<img class="lw-photo" src="data:image/webp;base64,[^"]+" alt="${coffee[0].title}" data-liveward-asset="${coffee[0].id}" data-slot="hero">`,
    ),
  );
  assert.match(html, /Illustrative stock photos: “[^”]+” by /);
  assert.doesNotMatch(html, /https?:\/\/[^"]*\.webp/);
  assert.ok(exactRepair(html));
  // An id the catalog doesn't know never renders.
  const r = base();
  r.sections[0].photo.asset = "nowhere.hero";
  assert.throws(() => renderRevision(r), /Invalid photo/);
});

test("a text edit keeps the section's photo; the stored shape stays exact", () => {
  const stored = { ...base(), id: "rev-0" };
  const edited = editSection(stored, "hero", { title: "Evening Cafe" });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.revision.sections[0].photo, base().sections[0].photo);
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
        { ...base().sections[0], photo: "Three-Lattes" },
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
    result.revision.sections.filter((s) => s.photo).map((s) => [s.id, s.photo.asset]),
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
  assert.ok(failed.sections.every((s) => !s.photo));
});
