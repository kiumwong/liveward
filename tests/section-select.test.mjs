import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.mjs";
import { renderRevision } from "../src/section-render.mjs";
import { exactRepair } from "../src/section-generation.mjs";
import { repairDocument } from "../public/design.js";
import { CONTENT_CSP } from "../public/content-csp.js";
import {
  SELECT_SCRIPT,
  newSelectNonce,
  renderSelectPreview,
  selectCsp,
} from "../src/section-select.mjs";
import { SELECT_MESSAGE_TYPE, validSelectMessage } from "../public/section-select.js";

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
const nonce = "n".repeat(24);
const ON = { SECTION_GENERATION: "on", SECTION_SELECT: "on" };
const post = (body, env = ON) =>
  worker.fetch(
    new Request("https://liveward.example/api/sections/select-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify(body),
    }),
    { PILOT_TOKEN: secret, ...env },
  );

test("the select preview is the renderer output plus one nonce'd script and a nonce CSP", () => {
  const plain = renderRevision(revision()).html;
  const out = renderSelectPreview(revision(), nonce);
  assert.equal(out.nonce, nonce);
  assert.equal(out.revisionId, "rev-1");
  assert.deepEqual(out.sections, ["hero", "menu", "contact"]);
  assert.equal(out.html.match(/<script/g).length, 1);
  assert.match(
    out.html,
    new RegExp(`<script nonce="${nonce}" data-nonce="${nonce}" data-revision="rev-1">`),
  );
  assert.ok(out.html.includes(SELECT_SCRIPT));
  assert.ok(out.html.includes(selectCsp(nonce)));
  assert.ok(!out.html.includes(CONTENT_CSP), "the plain CSP is replaced, not duplicated");
  assert.match(selectCsp(nonce), /script-src 'nonce-n{24}'; .*connect-src 'none'/);
  assert.doesNotMatch(selectCsp(nonce), /unsafe-eval|unsafe-inline'; .*script|'self'/);
  // Removing exactly the two additions gives back the renderer's bytes.
  const back = out.html
    .replace(selectCsp(nonce), CONTENT_CSP)
    .replace(/<script[^>]*>[\s\S]*?<\/script>\n/, "");
  assert.equal(back, plain);
});

test("the draft, export and publish paths stay script-free", () => {
  const plain = renderRevision(revision()).html;
  assert.doesNotMatch(plain, /<script/);
  assert.ok(plain.includes(CONTENT_CSP));
  const out = renderSelectPreview(revision(), nonce);
  assert.equal(exactRepair(out.html), null, "a select preview can never become a draft");
  assert.doesNotMatch(repairDocument(out.html).html, /<script/, "publish repair strips it");
});

test("the script source is static: no revision value is interpolated", () => {
  const evil = revision();
  evil.sections[1].fields.body = "x'); alert(1); ('";
  const out = renderSelectPreview(evil, nonce);
  assert.ok(out.html.includes(SELECT_SCRIPT));
  assert.doesNotMatch(SELECT_SCRIPT, /alert|fetch|XMLHttpRequest|location|eval|Function\(/);
});

test("bad nonces and revisions are refused", () => {
  for (const bad of ["", "short", "a".repeat(65), 'n"onclick="x' + "a".repeat(20), null])
    assert.throws(() => renderSelectPreview(revision(), bad), /Invalid nonce/);
  assert.throws(() => renderSelectPreview({ ...revision(), id: "Bad id" }, nonce));
  assert.match(newSelectNonce(), /^[A-Za-z0-9_-]{24}$/);
  assert.notEqual(newSelectNonce(), newSelectNonce());
});

test("route: off by default, stateless when on, fresh nonce per call", async () => {
  const trap = new Proxy({}, { get: () => assert.fail("no binding may be touched") });
  for (const env of [
    {},
    { SECTION_GENERATION: "on" },
    { SECTION_SELECT: "on" },
    { ...ON, SECTION_SELECT: "true" },
  ]) {
    const off = await post({ revision: revision() }, env);
    assert.equal(off.status, 404, JSON.stringify(env));
    assert.equal((await off.json()).code, "select_off");
  }
  const a = await (await post({ revision: revision() }, { ...ON, AI: trap, DB: trap })).json();
  const b = await (await post({ revision: revision() })).json();
  assert.equal(a.revisionId, "rev-1");
  assert.deepEqual(a.sections, ["hero", "menu", "contact"]);
  assert.notEqual(a.nonce, b.nonce);
  assert.ok(a.html.includes(`nonce="${a.nonce}"`));
  const bad = await post({ revision: { ...revision(), sectionContractVersion: 9 } });
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).code, "invalid_request");
});

test("parent check accepts only the current frame, nonce, revision and a known section", () => {
  const frameWindow = {};
  const expected = {
    frameWindow,
    nonce,
    revisionId: "rev-1",
    sectionIds: new Set(["hero", "menu"]),
  };
  const ok = { type: SELECT_MESSAGE_TYPE, nonce, revisionId: "rev-1", sectionId: "menu" };
  const ev = (data, extra = {}) => ({ source: frameWindow, origin: "null", data, ...extra });
  assert.equal(validSelectMessage(ev(ok), expected), "menu");
  assert.equal(validSelectMessage(ev(ok, { source: {} }), expected), null, "other frame");
  assert.equal(validSelectMessage(ev(ok, { origin: "https://evil.example" }), expected), null);
  assert.equal(validSelectMessage(ev({ ...ok, nonce: "x".repeat(24) }), expected), null, "forged");
  assert.equal(validSelectMessage(ev({ ...ok, revisionId: "rev-0" }), expected), null, "stale");
  assert.equal(
    validSelectMessage(ev({ ...ok, sectionId: "contact" }), expected),
    null,
    "unknown id",
  );
  assert.equal(validSelectMessage(ev({ ...ok, extra: 1 }), expected), null, "extra key");
  assert.equal(validSelectMessage(ev({ ...ok, type: "other" }), expected), null);
  assert.equal(validSelectMessage(ev("menu"), expected), null);
  assert.equal(validSelectMessage(ev(ok), { ...expected, frameWindow: null }), null);
  // A parent bug can't widen acceptance (Muse P2).
  const empty = { type: SELECT_MESSAGE_TYPE, nonce: "", revisionId: "", sectionId: "menu" };
  assert.equal(validSelectMessage(ev(empty), { ...expected, nonce: "", revisionId: "" }), null);
  assert.equal(validSelectMessage(ev(ok), { ...expected, sectionIds: ["hero", "menu"] }), null);
});
