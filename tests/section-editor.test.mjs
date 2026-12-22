import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.mjs";
import { previewSectionEdit } from "../src/section-editor.mjs";
import { renderRevision } from "../src/section-render.mjs";
import {
  SECTION_FIELDS,
  editState,
  blankMessage,
  countLabel,
  highlightSection,
  sectionById,
  validSectionId,
} from "../public/section-editor.js";

const secret = "a".repeat(40);
const revision = () => ({
  sectionContractVersion: 1,
  id: "rev-1",
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Corner Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
});
const preview = (body, env = { SECTION_GENERATION: "on" }, token = secret) =>
  worker.fetch(
    new Request("https://liveward.example/api/sections/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );
const health = (env) =>
  worker
    .fetch(new Request("https://liveward.example/api/health"), { PILOT_TOKEN: secret, ...env })
    .then((r) => r.json());

test("client field list mirrors the server contract", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/section.mjs", import.meta.url), "utf8"),
  );
  for (const [kind, fields] of Object.entries(SECTION_FIELDS))
    assert.match(
      source,
      new RegExp(kind + ": \\[" + fields.map((f) => '"' + f + '"').join(", ") + "\\]"),
      kind,
    );
});

test("preview edits one section under a new revision id; the rest is unchanged", () => {
  const before = revision();
  const out = previewSectionEdit(
    { revision: before, sectionId: "menu", changes: { title: "Our menu" } },
    "rev-2",
  );
  assert.equal(out.ok, true);
  assert.equal(out.revision.id, "rev-2");
  assert.equal(out.revision.sections[1].fields.title, "Our menu");
  assert.deepEqual(out.revision.sections[0], before.sections[0]);
  assert.equal(before.sections[1].fields.title, "Menu", "input not mutated");
  assert.match(out.html, /Our menu/);
  assert.doesNotMatch(out.html, /Content-Security-Policy/, "renderer CSP meta removed by repair");
  assert.equal(out.quality.total, 0);
  assert.deepEqual(
    out.sections.map((s) => s.id),
    ["hero", "menu", "contact"],
  );
  // The unchanged sections render byte-identically.
  const plain = renderRevision(before).html;
  const hero = /<section[^>]*data-section-id="hero"[\s\S]*?<\/section>/;
  assert.equal(out.html.match(hero)[0], plain.match(hero)[0]);
});

test("text is escaped, never treated as markup", () => {
  const out = previewSectionEdit(
    { revision: revision(), sectionId: "menu", changes: { body: 'Tea & "cake"' } },
    "rev-2",
  );
  assert.equal(out.ok, true);
  assert.match(out.html, /Tea &amp; &quot;cake&quot;/);
});

test("invalid edits fail with fixed codes and never echo field values", () => {
  const cases = [
    [{ revision: revision(), sectionId: "menu", changes: { title: "<b>x</b>" } }, "invalid_text"],
    [{ revision: revision(), sectionId: "menu", changes: { title: "   " } }, "invalid_text"],
    [
      { revision: revision(), sectionId: "menu", changes: { title: "x".repeat(161) } },
      "invalid_text",
    ],
    [{ revision: revision(), sectionId: "menu", changes: { ctaLabel: "Go" } }, "invalid_field"],
    [
      { revision: revision(), sectionId: "hero", changes: { ctaTarget: "nowhere" } },
      "invalid_cta_target",
    ],
    [{ revision: revision(), sectionId: "missing", changes: { title: "x" } }, "stale_revision"],
    [{ revision: revision(), sectionId: "menu", changes: {} }, "empty_edit"],
    [{ revision: revision(), sectionId: "Menu!", changes: { title: "x" } }, "invalid_request"],
    [{ revision: [], sectionId: "menu", changes: { title: "x" } }, "invalid_request"],
    [
      {
        revision: { ...revision(), sectionContractVersion: 2 },
        sectionId: "menu",
        changes: { title: "x" },
      },
      "invalid_request",
    ],
    [null, "invalid_request"],
  ];
  for (const [body, code] of cases) {
    const out = previewSectionEdit(body, "rev-2");
    assert.equal(out.ok, false, code);
    assert.equal(out.code, code, JSON.stringify(body)?.slice(0, 80));
    assert.doesNotMatch(out.message, /<b>|nowhere|xxxx/);
  }
});

test("the route is off without the switch and needs pilot authorization", async () => {
  const body = { revision: revision(), sectionId: "menu", changes: { title: "Our menu" } };
  let r = await preview(body, {});
  assert.equal(r.status, 404);
  assert.equal((await r.json()).code, "sections_off");
  r = await preview(body, { SECTION_GENERATION: "on" }, "b".repeat(40));
  assert.equal(r.status, 401);
  r = await preview(body);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.match(data.revision.id, /^rev-[0-9a-f-]{36}$/);
  assert.match(data.html, /Our menu/);
  r = await preview({ ...body, changes: { title: "<i>" } });
  assert.equal(r.status, 422);
  assert.equal((await r.json()).code, "invalid_text");
});

test("the route uses no inference, database or quota", async () => {
  const trap = new Proxy(
    {},
    {
      get() {
        throw Error("binding touched");
      },
    },
  );
  const r = await preview(
    { revision: revision(), sectionId: "menu", changes: { title: "Our menu" } },
    { SECTION_GENERATION: "on", AI: trap, DB: trap },
  );
  assert.equal(r.status, 200);
});

test("health reports section editing as a boolean only", async () => {
  assert.equal((await health({})).sectionEditing, false);
  assert.equal((await health({ SECTION_GENERATION: "on" })).sectionEditing, true);
  assert.equal((await health({ SECTION_GENERATION: "yes" })).sectionEditing, false);
});

test("client helpers: changed fields, ids and highlight", () => {
  const r = revision();
  const hero = sectionById(r, "hero");
  assert.deepEqual(editState(hero, { title: "Corner Cafe", body: "Coffee & cake" }), {
    changes: { body: "Coffee & cake" },
    blanks: [],
    tooLong: [],
    dirty: true,
  });
  // Clearing a field is dirty (Cancel stays available) but never sent.
  assert.deepEqual(editState(hero, { title: "  " }), {
    changes: {},
    blanks: ["title"],
    tooLong: [],
    dirty: true,
  });
  assert.deepEqual(editState(hero, { title: "", body: "New" }), {
    changes: { body: "New" },
    blanks: ["title"],
    tooLong: [],
    dirty: true,
  });
  assert.deepEqual(editState(hero, { ctaTarget: "" }).blanks, ["ctaTarget"]);
  assert.deepEqual(editState(hero, { ctaTarget: "menu" }).changes, { ctaTarget: "menu" });
  assert.equal(editState(hero, { title: "Corner Cafe" }).dirty, false);
  assert.equal(
    editState(sectionById(r, "menu"), { ctaLabel: "x" }).dirty,
    false,
    "not a menu field",
  );
  assert.match(blankMessage(["title", "body"]), /^Heading and Text can't be empty\. .*Cancel/);
  assert.equal(blankMessage([]), "");
  // A cleared dropdown asks for a choice; over-long text names the limit.
  assert.match(blankMessage(["ctaTarget"]), /^Choose a section for the button/);
  assert.doesNotMatch(blankMessage(["ctaTarget"]), /Type new text/);
  const long = editState(hero, { title: "x".repeat(161) });
  assert.deepEqual([long.tooLong, long.changes, long.dirty], [["title"], {}, true]);
  assert.match(blankMessage([], ["title"]), /Heading is too long: keep it to 160 characters/);
  assert.equal(editState(hero, { title: "x".repeat(160) }).changes.title.length, 160);
  assert.equal(countLabel("title", "abc"), "3 / 160");
  assert.equal(countLabel("ctaTarget", "menu"), "");
  assert.equal(sectionById(r, "nope"), null);
  assert.equal(validSectionId("menu-2"), true);
  for (const bad of ['a"]', "A", "1a", "", null, "a".repeat(65)])
    assert.equal(validSectionId(bad), false, String(bad));
  const doc = "<html><head><title>x</title></head><body></body></html>";
  const lit = highlightSection(doc, "menu");
  assert.match(lit, /<style data-liveward-highlight>\[data-section-id="menu"\]\{outline/);
  assert.ok(lit.indexOf("data-liveward-highlight") < lit.indexOf("</head>"));
  assert.equal(highlightSection(doc, 'x"]{}*{display:none'), doc, "unsafe id ignored");
});

test("edits can't leave a half button or a self-targeting one (LW110 P1-3)", () => {
  const noCta = revision();
  noCta.sections[0].fields = { title: "Corner Cafe", body: "Coffee" };
  let out = previewSectionEdit(
    { revision: noCta, sectionId: "hero", changes: { ctaLabel: "Visit" } },
    "rev-2",
  );
  assert.equal(out.code, "partial_cta");
  out = previewSectionEdit(
    { revision: noCta, sectionId: "hero", changes: { ctaLabel: "Visit", ctaTarget: "menu" } },
    "rev-2",
  );
  assert.equal(out.ok, true);
  out = previewSectionEdit(
    { revision: revision(), sectionId: "hero", changes: { ctaTarget: "hero" } },
    "rev-2",
  );
  assert.equal(out.code, "self_cta");
  // Artwork-marker text is refused by the exact repair gate, not spliced.
  out = previewSectionEdit(
    { revision: revision(), sectionId: "menu", changes: { body: "liveward-asset:landscape" } },
    "rev-2",
  );
  assert.equal(out.code, "render_failed");
});
