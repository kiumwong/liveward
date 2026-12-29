import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");

// Lane 1 next-100 (2026-12-27): brief successor fd87fb47 rebased on
// main a722ce2a (#253) + ChatGPT mobile polish 6e57c7be (#58
// 8138673943) + signed-out mount retention-copy correction
// (ChatGPT 8139042808). Source assertions only; mounted 320/390/
// 768/1440 proof remains Job's.

test("mount derives retention copy before any signed-in branch", async () => {
  const landing = await read("public/lw-landing.mjs");
  const mount = landing.slice(landing.lastIndexOf("\n  restore();"));
  const syncAt = mount.indexOf("sync(false);");
  const refreshAt = mount.indexOf("refreshRetentionNote();");
  const signedInAt = mount.indexOf("if (auth?.signedIn) setSignedIn(true);");
  assert.ok(syncAt >= 0 && refreshAt > syncAt && signedInAt > refreshAt);
});

test("pageshow re-restore refreshes retention copy without persisting", async () => {
  const landing = await read("public/lw-landing.mjs");
  const show = landing.slice(
    landing.indexOf("const onPageShow"),
    landing.indexOf('addEventListener?.("pageshow"'),
  );
  assert.match(show, /restore\(\);[\s\S]*sync\(false\);\s+refreshRetentionNote\(\);/);
  assert.doesNotMatch(show, /persist\(\)/);
});

test("retention copy stays truthful per persistence mode", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /restored in this browser for up to 7 days/);
  assert.match(landing, /kept only for this browser session/);
  assert.match(landing, /can't be saved in this browser, so keep this tab open/);
  // Signed-out copy never implies creation happened.
  assert.match(landing, /"Sign in to create — " \+ retentionCopy\(\)/);
});

test("#253 account-wait survives the brief+mobile candidate", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /async function accountReady\(consentKey = null\)/);
  assert.match(landing, /createController\.settleAccount\(\{/);
  assert.ok((landing.match(/await accountReady\(/g) || []).length >= 2);
});

test("mobile actions: secondary tools grouped before primary Create", async () => {
  const html = await read("public/index.html");
  const actions = html.slice(html.indexOf('class="lw-landing-actions"'));
  const inspire = actions.indexOf("lw-landing-inspiration-toggle");
  const clarify = actions.indexOf("lw-landing-clarify-open");
  const create = actions.indexOf("lw-landing-create");
  assert.ok(inspire >= 0 && clarify > inspire && create > clarify);
  // One actions group only; no leftover staggered second row.
  assert.equal(html.match(/lw-landing-actions/g).length, 1);
  assert.doesNotMatch(html, /lw-landing-row">\s*<button id="lw-landing-clarify-open"/);
});

test("mobile actions: 44px targets, balanced pair, full-width primary", async () => {
  const css = await read("public/style.css");
  assert.match(css, /\.lw-landing-actions \{[^}]*gap: 8px;/);
  assert.match(css, /\.lw-landing-actions button \{[^}]*min-height: 44px;/);
  assert.match(
    css,
    /@media \(max-width: 700px\) \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
  );
  assert.match(css, /#lw-landing-create \{\s+grid-column: 1 \/ -1;/);
  assert.match(
    css,
    /@media \(max-width: 360px\) \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/,
  );
});

test("usage panel: one host, before landing root, outside hideable stages", async () => {
  const join = await read("public/join/studio-join.mjs");
  assert.equal(join.match(/quotaRoot\.id = "joinQuota"/g).length, 1);
  assert.match(join, /landingRoot\.parentNode\.insertBefore\(quotaRoot, landingRoot\)/);
  const css = await read("public/style.css");
  assert.match(css, /#joinQuota > \.lw-quota:not\(\[hidden\]\) \{/);
  // Signed-out empty panel takes no space: hidden quota stays hidden.
  assert.doesNotMatch(css, /#joinQuota > \.lw-quota\[hidden\][^}]*display:\s*(block|flex)/);
});

test("privacy link stays last on the landing", async () => {
  const html = await read("public/index.html");
  const footer = html.indexOf('class="lw-studio-footer"');
  assert.ok(footer > html.indexOf('class="lw-landing-actions"'));
  assert.ok(footer > html.indexOf("</main>"));
  assert.match(html.slice(footer), /href="\/privacy\.html">Privacy<\/a>/);
});
