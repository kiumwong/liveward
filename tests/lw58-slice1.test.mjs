// LW58 slice 1 (Kevin) static acceptance: integrated workspace placement,
// dashboard cards + client-side search, Photos tab hosting photo controls.
// Presentation only; no auth/quota/server contract change.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const index = read("public/index.html");
const app = read("public/app.js");
const mount = read("public/workspace-mount.mjs");
const css = read("public/style.css");

test("Photos tab exists with paired panel hosting photo controls", () => {
  assert.match(index, /id="tabPhotos"[^>]*aria-controls="photosPanel"/s);
  const panel = index.slice(index.indexOf('id="photosPanel"'));
  const panelEnd = panel.indexOf('id="sample"');
  const inside = panel.slice(0, panelEnd);
  for (const id of ["imageUpload", "artwork", "insertArtwork", "photoSwap"])
    assert.ok(inside.includes(`id="${id}"`), `${id} inside photosPanel`);
  assert.match(app, /\["Design", "Sections", "Refine", "Photos"\]/);
  assert.match(app, /\$\("tabPhotos"\)\.onclick = \(\) => selectTab\("Photos"\)/);
});

test("workspace mounts before editor, not appended after it", () => {
  assert.match(mount, /insertBefore\(section, editorEl\)/);
  assert.ok(
    mount.indexOf("insertBefore(section, editorEl)") < mount.indexOf("appendChild(section)"),
    "integrated placement is tried before append fallback",
  );
});

test("dashboard cards with client-side search, no refetch in filter", () => {
  assert.match(mount, /lw-workspace-project-search/);
  assert.match(mount, /li\.className = "lw-workspace-card"/);
  const filter = mount.slice(
    mount.indexOf("const applyProjectFilter"),
    mount.indexOf("projectSearchEl?.addEventListener"),
  );
  assert.doesNotMatch(filter, /fetch|await/);
  assert.match(filter, /No websites match your search/);
  assert.match(css, /\.lw-workspace-card\[hidden\]/);
});
