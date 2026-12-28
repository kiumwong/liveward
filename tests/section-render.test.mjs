import assert from "node:assert/strict";
import test from "node:test";
import { CONTENT_CSP } from "../public/content-csp.js";
import {
  escapeHtml,
  renderRevision,
  sectionManifest,
  themeContrast,
  tryRenderRevision,
} from "../src/section-render.mjs";
import { previewEdit } from "../src/section.mjs";

const revision = () => ({
  id: "rev-a",
  sectionContractVersion: 1,
  sections: [
    {
      id: "top",
      kind: "header",
      fields: { title: "Bibble & Sip", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Tea 'n' cake", body: "Fresh daily\nSince 2020" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Scones & jam" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
    { id: "foot", kind: "footer", fields: { title: "Bibble & Sip", body: "Open 8 to 4" } },
  ],
});
const theme = `[data-liveward-theme="1"] {
  --lw-primary: #224466;
  --lw-background: #fffaf0;
  --lw-text: #222222;
  --lw-accent: #aa3311;
  --lw-on-primary: #ffffff;
  --lw-on-accent: #ffffff;
}
`;

test("renders every section once, in order, with stable ids and the content CSP", () => {
  const { html, sections } = renderRevision(revision());
  assert.deepEqual(sections, ["top", "hero", "menu", "contact", "foot"]);
  assert.match(html, /^<!doctype html><html lang="en">/);
  assert.ok(html.includes(`content="${CONTENT_CSP}"`));
  const order = [...html.matchAll(/data-section-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, sections);
  assert.equal((html.match(/<h1>/g) ?? []).length, 1);
  assert.match(html, /<a class="lw-cta" href="#contact">Visit<\/a>/);
});

test("escapes every text field and the page title", () => {
  const { html } = renderRevision(revision());
  assert.ok(html.includes("<title>Bibble &amp; Sip</title>"));
  assert.ok(html.includes("Tea &#39;n&#39; cake"));
  assert.ok(html.includes("Scones &amp; jam"));
  assert.equal(escapeHtml(`<x a="1">&'`), "&lt;x a=&quot;1&quot;&gt;&amp;&#39;");
});

test("output has no scripts, event handlers, external URLs or forms", () => {
  const { html } = renderRevision(revision(), { themeCss: theme });
  assert.doesNotMatch(html, /<script|<iframe|<form|<object|<embed|<link\b|<img\b/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /(?:https?:)?\/\/[a-z0-9]/i);
  assert.doesNotMatch(html, /url\(|@import/i);
});

test("theme CSS must match compileTheme's fixed format exactly", () => {
  assert.ok(renderRevision(revision(), { themeCss: theme }).html.includes("--lw-primary: #224466"));
  for (const bad of [
    theme.replace("#224466", "red"),
    theme.replace("#224466", "#224466;} body{background:url(x)"),
    theme + "body{}",
    theme.replace('[data-liveward-theme="1"]', "*"),
    "",
    42,
  ])
    assert.throws(() => renderRevision(revision(), { themeCss: bad }), /theme/);
});

test("rejects revisions the section contract rejects, and bad options", () => {
  const r = revision();
  r.sections[1].fields.title = "<script>";
  assert.throws(() => renderRevision(r));
  const dup = revision();
  dup.sections.push(dup.sections[0]);
  assert.throws(() => renderRevision(dup));
  assert.throws(() => renderRevision(revision(), { lang: 'en" onload="x' }), /language/);
});

test("a section edit changes only that section's rendered markup", () => {
  const base = revision();
  const before = renderRevision(base).html;
  const edited = previewEdit(
    base,
    { revisionId: "rev-a", sectionId: "menu" },
    { revisionId: "rev-a", sectionId: "menu", changes: { body: "Scones, jam & cream" } },
  );
  const after = renderRevision(edited).html;
  const split = (html) =>
    Object.fromEntries(
      [...html.matchAll(/<(header|section|footer) id="([^"]+)"[\s\S]*?<\/\1>/g)].map((m) => [
        m[2],
        m[0],
      ]),
    );
  const a = split(before);
  const b = split(after);
  for (const id of ["top", "hero", "contact", "foot"]) assert.equal(b[id], a[id]);
  assert.notEqual(b.menu, a.menu);
  assert.ok(b.menu.includes("Scones, jam &amp; cream"));
  assert.equal(after.slice(0, after.indexOf("<body")), before.slice(0, before.indexOf("<body")));
});

test("page title falls back sensibly and is bounded", () => {
  assert.ok(
    renderRevision(revision(), { title: "  My cafe " }).html.includes("<title>My cafe</title>"),
  );
  const long = renderRevision(revision(), { title: "x".repeat(300) }).html;
  assert.ok(long.includes("<title>" + "x".repeat(120) + "</title>"));
});

test("theme contrast is enforced by the renderer, and the default theme passes", () => {
  assert.ok(renderRevision(revision()).html);
  const low = theme.replace("--lw-accent: #aa3311", "--lw-accent: #ff8866");
  assert.ok(themeContrast(low).some((c) => !c.passes));
  assert.throws(() => renderRevision(revision(), { themeCss: low }), /contrast/);
  const grey = theme.replace("--lw-text: #222222", "--lw-text: #bbbbbb");
  assert.throws(() => renderRevision(revision(), { themeCss: grey }), /contrast/);
});

test("only the first hero is the page h1; BCP 47 tags with regions are accepted", () => {
  const r = revision();
  r.sections.splice(2, 0, { id: "hero-two", kind: "hero", fields: { title: "Second" } });
  const { html } = renderRevision(r, { lang: "es-419" });
  assert.equal((html.match(/<h1>/g) ?? []).length, 1);
  assert.match(html, /<h2>Second<\/h2>/);
  assert.ok(renderRevision(revision(), { lang: "zh-Hans" }).html.includes('lang="zh-Hans"'));
});

test("title truncation never splits a surrogate pair", () => {
  const html = renderRevision(revision(), { title: "a".repeat(119) + "😀😀" }).html;
  assert.ok(html.includes("<title>" + "a".repeat(119) + "😀</title>"));
});

test("the alternating section tint is contrast-checked as rendered", () => {
  const boundary = theme
    .replace("--lw-primary: #224466", "--lw-primary: #767676")
    .replace("--lw-background: #fffaf0", "--lw-background: #ffffff");
  const checks = themeContrast(boundary);
  assert.ok(checks.find((c) => c.pair === "primary/background").passes);
  assert.equal(checks.find((c) => c.pair === "primary/alt").passes, false);
  assert.throws(() => renderRevision(revision(), { themeCss: boundary }), /contrast/);
  const { html } = renderRevision(revision(), { themeCss: theme });
  assert.match(html, /--lw-alt: #[0-9a-f]{6};/);
  assert.match(html, /\.lw-alt\{background:var\(--lw-alt\)\}/);
  assert.doesNotMatch(html, /color-mix\(in srgb,var\(--lw-primary\) 6%/);
  assert.throws(() => themeContrast("not css"), /Invalid theme CSS/);
});

test("exactly one h1 when any content section has a title", () => {
  const noHero = revision();
  noHero.sections.splice(1, 1);
  const a = renderRevision(noHero).html;
  assert.equal((a.match(/<h1>/g) ?? []).length, 1);
  assert.match(a, /<h1>Menu<\/h1>/);
  const untitled = revision();
  untitled.sections[1] = { id: "hero", kind: "hero", fields: { body: "No title" } };
  untitled.sections.splice(2, 0, { id: "hero-b", kind: "hero", fields: { title: "Later" } });
  const b = renderRevision(untitled).html;
  assert.equal((b.match(/<h1>/g) ?? []).length, 1);
  assert.match(b, /<h1>Later<\/h1>/);
});

test("manifest lists id, kind, label and editability without field values", () => {
  const { manifest } = renderRevision(revision());
  assert.deepEqual(manifest[1], {
    id: "hero",
    kind: "hero",
    label: "Hero",
    editable: true,
    empty: false,
  });
  assert.equal(JSON.stringify(manifest).includes("Fresh daily"), false);
  assert.deepEqual(
    sectionManifest(revision()).map((m) => m.id),
    ["top", "hero", "menu", "contact", "foot"],
  );
});

test("tryRenderRevision returns typed diagnostics instead of throwing", () => {
  assert.equal(tryRenderRevision(revision()).ok, true);
  const unknown = revision();
  unknown.sections.splice(2, 0, { id: "pricing", kind: "pricing", fields: { title: "Plans" } });
  assert.deepEqual(tryRenderRevision(unknown), {
    ok: false,
    code: "unknown_kind",
    unknownSections: ["pricing"],
  });
  const bad = revision();
  bad.sections[1].fields.title = "<b>";
  assert.deepEqual(tryRenderRevision(bad), {
    ok: false,
    code: "invalid_text",
    unknownSections: [],
  });
  assert.equal(tryRenderRevision(revision(), { lang: "??" }).code, "invalid_language");
  assert.equal(tryRenderRevision(null).ok, false);
  assert.equal(JSON.stringify(tryRenderRevision(bad)).includes("<b>"), false);
});
