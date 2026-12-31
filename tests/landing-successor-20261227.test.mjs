import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  LANDING_FLAG_TIMEOUT_MS,
  loadLandingFlag,
} from "../public/studio-landing-config-client.mjs";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");

test("landing-config gate is bounded fail-closed at ~3s", async () => {
  assert.equal(LANDING_FLAG_TIMEOUT_MS, 3000);
  // Hung fetch: never resolves until aborted by the bound.
  const hung = (_path, init) =>
    new Promise((_resolve, reject) =>
      init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  assert.equal(await loadLandingFlag({ fetchFn: hung, timeoutMs: 20 }), false);
  // Late canonical true after the bound is not honoured.
  const late = () =>
    new Promise((resolve) =>
      setTimeout(
        () =>
          resolve(
            new Response('{"r92LandingEnabled":true}', {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            }),
          ),
        60,
      ),
    );
  assert.equal(await loadLandingFlag({ fetchFn: late, timeoutMs: 10 }), false);
  // Fast canonical true still enables; outer abort still wins.
  const fast = async () =>
    new Response('{"r92LandingEnabled":true}', {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  assert.equal(await loadLandingFlag({ fetchFn: fast, timeoutMs: 1000 }), true);
  const ctl = new AbortController();
  ctl.abort();
  assert.equal(await loadLandingFlag({ fetchFn: fast, signal: ctl.signal }), false);
});

test("template count announces once, debounced; count node is not live", async () => {
  const [html, landing] = await Promise.all([
    read("public/index.html"),
    read("public/lw-landing.mjs"),
  ]);
  assert.match(html, /id="lw-landing-gallery-count">12 templates</);
  assert.doesNotMatch(html, /id="lw-landing-gallery-count" aria-live/);
  assert.match(landing, /galleryAnnounceTimer = globalThis\.setTimeout\(/);
  assert.equal(landing.match(/" shown\."/g).length, 1);
});

test("V8 landing copy retains the disabled publishing boundary", async () => {
  const html = await read("public/index.html");
  assert.match(html, /name="description"/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /rel="icon"[\s\S]*?href="data:image\/svg\+xml/);
  assert.match(html, /class="lw-landing-eyebrow">FROM IDEA TO LIVE<\/div>/);
  assert.match(html, /Describe your idea\. We will help you turn it into an application\./);
  for (const id of ["lw-route-publish", "flowReview", "publish", "publishConfirm"]) {
    assert.match(html, new RegExp('<button[^>]*id="' + id + '"[^>]*\\bdisabled\\b'));
  }
});

test("site name is trimmed at fingerprint/continuation/dispatch/state boundaries", async () => {
  const landing = await read("public/lw-landing.mjs");
  // #228: composerState() (explicit sign-in continuation snapshot)
  // is the fourth trimmed boundary; global persist() is retired.
  assert.equal(landing.match(/siteName: \$\("lw-landing-site-name"\)\.value\.trim\(\)/g).length, 4);
  assert.match(landing, /function composerState\(\)/);
});

test("template search is accent-insensitive both ways", async () => {
  const { LW_STARTERS, foldSearchText, starterMatchesSearch } = await import(
    "../public/lw-landing-data.mjs"
  );
  const cafes = LW_STARTERS.find((t) => t.type.includes("cafés"));
  assert.ok(cafes);
  assert.equal(foldSearchText("Cafés"), "cafes");
  assert.equal(starterMatchesSearch(cafes, "cafe"), true);
  assert.equal(starterMatchesSearch(cafes, "CAFÉ"), true);
  assert.equal(starterMatchesSearch(cafes, "  cafe  "), true);
  assert.equal(starterMatchesSearch(cafes, ""), true);
  assert.equal(starterMatchesSearch(cafes, "plumber"), false);
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /starterMatchesSearch\(t, q\)/);
});
