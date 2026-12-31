import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { finishStudioFirstPaint } from "../public/join/studio-entry.mjs";
import { loadLandingFlagStatus } from "../public/studio-landing-config-client.mjs";
import { historicalStudioMarkup } from "./fixtures/historical-studio-source.mjs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const fixture = () => {
  const reload = {},
    status = { textContent: "Loading Studio…" };
  let focused = false;
  return {
    documentElement: { dataset: { studioFirstPaint: "pending", workspaceMount: "on" } },
    activeElement: reload,
    getElementById: (id) =>
      ({
        studioStartup: { contains: (el) => el === reload },
        studioStartupStatus: status,
        studioMain: { focus: () => (focused = true) },
      })[id],
    focused: () => focused,
  };
};
const response = (value, opts = {}) =>
  new Response(value, {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    ...opts,
  });

test("first paint CSS is inline before any app module, hides every competing surface", () => {
  assert.match(html, /<html lang="en" data-studio-first-paint="pending">/);
  const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  for (const state of ["pending", "unavailable"]) {
    assert.ok(css.includes(`html[data-studio-first-paint="${state}"] body > :not(#studioStartup)`));
  }
  assert.match(css, /display: none !important/);
  assert.ok(html.indexOf("</style>") < html.indexOf('src="/app.js"'));
  assert.match(html, /id="studioStartupStatus" role="status">Loading Studio…/);
  assert.match(html, /id="studioStartupReload" href="">Reload Studio/);
  assert.match(css, /html:not\(\[data-studio-first-paint\]\) #studioStartup/);
});

test("pending server gate cannot reveal the legacy presentation; exact response reveals only once", async () => {
  const doc = fixture();
  let unblock,
    reads = 0;
  const gate = loadLandingFlagStatus({
    fetchFn: (path, opts) => {
      reads++;
      assert.equal(path, "/api/studio/landing-config");
      assert.equal(opts.cache, "no-store");
      return new Promise((resolve) => (unblock = resolve));
    },
  });
  assert.equal(doc.documentElement.dataset.studioFirstPaint, "pending");
  assert.equal(reads, 1);
  unblock(response('{"r92LandingEnabled":true}'));
  finishStudioFirstPaint(doc, await gate);
  assert.equal(doc.documentElement.dataset.studioFirstPaint, undefined);
  assert.equal(doc.documentElement.dataset.workspaceMount, "on");
  assert.equal(doc.focused(), true);
  finishStudioFirstPaint(doc, "unavailable");
  assert.equal(doc.documentElement.dataset.studioFirstPaint, undefined);
  assert.equal(reads, 1);
});

test("only canonical server false permits intentional legacy; bad/missing/mixed responses retain recovery", async () => {
  const disabled = await loadLandingFlagStatus({
    fetchFn: () => response('{"r92LandingEnabled":false}'),
  });
  assert.equal(disabled, "disabled");
  const doc = fixture();
  finishStudioFirstPaint(doc, disabled);
  assert.equal(doc.documentElement.dataset.studioFirstPaint, undefined);
  for (const fetchFn of [
    () => response('{"r92LandingEnabled":"false"}'),
    () => response('{"r92LandingEnabled":false,"extra":1}'),
    () => response('{"r92LandingEnabled":true}', { status: 503 }),
    () =>
      response('{"r92LandingEnabled":true}', { headers: { "Content-Type": "application/json" } }),
    () => {
      throw Error("network");
    },
    undefined,
  ]) {
    const current = fixture();
    const outcome = await loadLandingFlagStatus({ fetchFn });
    assert.equal(outcome, "unavailable");
    finishStudioFirstPaint(current, outcome);
    assert.equal(current.documentElement.dataset.studioFirstPaint, "unavailable");
    assert.match(current.getElementById("studioStartupStatus").textContent, /Reload to try again/);
    assert.equal(current.focused(), false);
    assert.equal(current.documentElement.dataset.workspaceMount, "on");
  }
});

test("old index with newer module does not invent a startup surface or modify stage flags", () => {
  const doc = fixture();
  delete doc.documentElement.dataset.studioFirstPaint;
  finishStudioFirstPaint(doc, "enabled");
  assert.equal(doc.focused(), false);
  assert.deepEqual(doc.documentElement.dataset, { workspaceMount: "on" });
});

test("timeout reports unavailable, not intentionally disabled", async () => {
  assert.equal(
    await loadLandingFlagStatus({
      timeoutMs: 5,
      fetchFn: (_path, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(Error("timeout"))),
        ),
    }),
    "unavailable",
  );
});

// The local manual-mount harness strips the production entry scripts, so its
// fixture must not retain a startup gate that no entry script can settle.
test("manual and historical markup fixtures remove only the startup gate and absent entry modules", () => {
  const markup = historicalStudioMarkup(html);
  assert.doesNotMatch(markup, /<html[^>]*data-studio-first-paint/);
  assert.doesNotMatch(markup, /src="\/join\/studio-entry.mjs"/);
  assert.doesNotMatch(markup, /src="\/workspace-mount.mjs"/);
  assert.match(markup, /id="studioStartup"/);
  assert.match(markup, /id="lw-landing-root"/);
  assert.match(html, /<html[^>]*data-studio-first-paint="pending"/);
});
