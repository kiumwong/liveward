// Real workerd check of static site hosting (docs/V0.6-static-hosting.md).
// Builds files with src/static-sites.mjs, serves them as an assets-only
// Worker through local `wrangler dev`, and checks headers and routing.
// Local only: no Cloudflare account, token or network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fixedFiles, headersFile } from "../src/static-sites.mjs";
import { PUBLIC_HEADERS } from "../src/sites-worker.mjs";
import { SITE_CSP } from "../src/site-csp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const LIVE = "liveSiteAAAAAAAAAAAA";
const GONE = "removedSiteBBBBBBBBB";
const html = "<!doctype html><html><body><h1>Live fixture</h1></body></html>";
const dir = mkdtempSync(join(tmpdir(), "liveward-static-"));
// GONE was unpublished: it is simply absent from the live projection.
const files = fixedFiles(7, "f".repeat(64));
files.set("/" + LIVE + "/index.html", { body: new TextEncoder().encode(html) });
for (const [path, file] of files) {
  const target = join(dir, "public", path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.body);
}
// Wrangler reads this file and sends it as configuration; the deployer sends
// the same rules in assets.config._headers.
writeFileSync(join(dir, "public", "_headers"), headersFile());
writeFileSync(
  join(dir, "wrangler.jsonc"),
  JSON.stringify({
    name: "liveward-sites-local",
    compatibility_date: "2026-11-01",
    assets: {
      directory: "./public",
      html_handling: "auto-trailing-slash",
      not_found_handling: "404-page",
    },
  }),
);
const port = await new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const dev = spawn(
  join(root, "node_modules/.bin/wrangler"),
  ["dev", "--port", String(port), "--ip", "127.0.0.1", "--log-level", "warn"],
  { cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } },
);
let log = "";
dev.stdout.on("data", (c) => (log += c));
dev.stderr.on("data", (c) => (log += c));
const closed = new Promise((resolve) => dev.once("close", resolve));
const origin = "http://127.0.0.1:" + port;
const get = (path) => fetch(origin + path, { redirect: "manual" });
const isolation = (res, label) => {
  assert.equal(res.headers.get("content-security-policy"), SITE_CSP, label + " CSP");
  for (const [name, value] of Object.entries(PUBLIC_HEADERS))
    assert.equal(res.headers.get(name), value, label + " " + name);
};
try {
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    ready = await get("/" + LIVE + "/").then(
      (r) => r.status === 200,
      () => false,
    );
    if (!ready) await delay(500);
  }
  assert.ok(ready, "wrangler dev did not serve the assets: " + log.slice(-2000));
  const live = await get("/" + LIVE + "/");
  assert.equal(live.status, 200);
  assert.equal(await live.text(), html);
  assert.match(live.headers.get("content-type"), /^text\/html/);
  isolation(live, "live site");
  const gen = await get("/_liveward/generation.json");
  assert.equal(gen.status, 200);
  assert.deepEqual(await gen.json(), { generation: 7, manifest: "f".repeat(64) });
  isolation(gen, "generation file");
  const bare = await get("/" + LIVE);
  assert.equal(bare.status, 307);
  assert.equal(bare.headers.get("location"), "/" + LIVE + "/");
  for (const path of ["/" + GONE + "/", "/", "/_headers", "/404.html/x"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(await res.text(), /Live fixture|Content-Security-Policy/, path);
    isolation(res, path);
  }
  console.log("PASS: static sites served as assets with isolation headers; removed sites 404");
} finally {
  dev.kill();
  await closed;
  rmSync(dir, { recursive: true, force: true });
}
