// Prompt-match gate (#58): the 12 landing starters must stay byte-identical to the
// reviewed starter prompts in public/app.js (generation-quality work, commit d7204fd,
// docs/generation-quality.md). A change to either side must be deliberate and update both.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LW_STARTERS } from "../public/lw-landing-data.mjs";

const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const block = appSource.match(/const STARTERS = (\[[\s\S]*?\n\]);/);
const APP_STARTERS = block ? new Function(`return ${block[1]}`)() : [];

test("the app and the landing carry the same 12 starters", () => {
  assert.equal(APP_STARTERS.length, 12);
  assert.equal(LW_STARTERS.length, APP_STARTERS.length);
});

test("every landing starter prompt and type is byte-identical to the reviewed app prompt", () => {
  for (const [i, s] of APP_STARTERS.entries()) {
    assert.equal(LW_STARTERS[i].type, s.type, `starter ${i} type`);
    assert.equal(LW_STARTERS[i].prompt, s.prompt, `starter ${i} prompt`);
  }
});

test("each reviewed prompt keeps the quality shape: name, palette, font, hero button, sections, no-invent rule, placeholder rule", () => {
  for (const [i, s] of APP_STARTERS.entries()) {
    const p = s.prompt;
    assert.match(p, /\{name\}/, `starter ${i} name`);
    assert.match(p, /Palette:/, `starter ${i} palette`);
    assert.match(p, /Headings in /, `starter ${i} font`);
    assert.match(p, /[Hh]ero/, `starter ${i} hero`);
    assert.match(p, /[Ss]ections?:/, `starter ${i} sections`);
    assert.match(p, /(Never|Do not|Avoid)[^.]*(invent|claims)/, `starter ${i} no-invent guard`);
    assert.match(p, /clearly marked placeholders/, `starter ${i} placeholder rule`);
  }
});
