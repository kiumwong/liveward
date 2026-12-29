// Rehearses the hosted publishing test in local workerd with a fake
// Cloudflare API and public address. No account, token or network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { SCHEMA_PROJECTION } from "../../src/publication.mjs";
import { SCHEMA_STATIC } from "../../src/static-sites.mjs";
import { SITE_CSP } from "../../src/site-csp.mjs";
import { buildRunner, TEST_SITES_SCRIPT } from "./build.mjs";

export const SCHEMA_STEPS = `CREATE TABLE IF NOT EXISTS test_steps (
  seq INTEGER PRIMARY KEY, name TEXT NOT NULL, args TEXT, status TEXT NOT NULL DEFAULT 'queued',
  started INTEGER, finished INTEGER, result TEXT);`;

const wrangler = fileURLToPath(new URL("../../node_modules/.bin/wrangler", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "liveward-hosted-rehearsal-"));
const TOKEN = "t".repeat(40);

// Fake Cloudflare: blobs by hash, and each JWT names the manifest it completes.
const blobs = new Map();
const manifests = [];
let served = new Map();
let protectedBy = {};
const fake = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const path = req.url.replace(/^\/[^/]+/, "");
  const json = (value, status = 200) =>
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const form = () =>
    new Response(body, { headers: { "Content-Type": req.headers["content-type"] } }).formData();
  if (!req.url.startsWith("/api.cloudflare.com/")) {
    const file = served.get(path.endsWith("/") ? path + "index.html" : path);
    return res.writeHead(file === undefined ? 404 : 200, protectedBy).end(file ?? "not found");
  }
  const bearer = req.headers.authorization?.slice(7);
  if (path.endsWith("/assets/upload")) {
    for (const [hash, blob] of await form())
      blobs.set(hash, Buffer.from(await blob.text(), "base64"));
    return json({ success: true, result: { jwt: bearer.replace("open", "done") } }, 201);
  }
  if (bearer !== TOKEN || !path.includes("/scripts/" + TEST_SITES_SCRIPT))
    return json({ success: false }, 403);
  if (path.endsWith("/assets-upload-session")) {
    const { manifest } = JSON.parse(body);
    const n = manifests.push(manifest) - 1;
    const missing = [...new Set(Object.values(manifest).map((m) => m.hash))];
    return json({
      success: true,
      result: { jwt: "open-" + n, buckets: [missing.filter((h) => !blobs.has(h))] },
    });
  }
  const { assets } = JSON.parse(await (await form()).get("metadata").text());
  // Header rules count only in the configuration, as on Cloudflare.
  protectedBy = assets.config._headers?.includes(SITE_CSP)
    ? { "Content-Security-Policy": SITE_CSP }
    : {};
  served = new Map(
    Object.entries(manifests[Number(assets.jwt.split("-")[1])]).map(([p, m]) => [
      p,
      blobs.get(m.hash),
    ]),
  );
  return json({ success: true, result: { id: "v-" + assets.jwt } });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));

const port = 20000 + (process.pid % 20000);
writeFileSync(join(dir, "worker.js"), (await buildRunner()).code);
writeFileSync(
  join(dir, "wrangler.jsonc"),
  JSON.stringify({
    name: "rehearsal",
    main: "worker.js",
    compatibility_date: "2026-11-01",
    d1_databases: [{ binding: "DB", database_name: "rehearsal", database_id: "rehearsal" }],
    vars: {
      REHEARSE: "http://127.0.0.1:" + fake.address().port,
      ACCOUNT_ID: "0".repeat(32),
      ORIGIN: "https://" + TEST_SITES_SCRIPT + ".example.workers.dev",
      DEPLOY_TOKEN: TOKEN,
    },
  }),
);
// Local traffic only, so leave out any proxy settings.
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const k of Object.keys(env)) if (/^(https?|all|no)_proxy$/i.test(k)) delete env[k];
const d1 = (...args) =>
  new Promise((resolve, reject) => {
    const p = spawn(wrangler, ["d1", "execute", "rehearsal", "--local", "--json", ...args], {
      cwd: dir,
      env,
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("close", (code) => (code ? reject(Error(err + out)) : resolve(JSON.parse(out))));
  });
const page = (n) => `<!doctype html><html><body><h1>Site ${n}</h1></body></html>`;
const steps = [
  ["reconcile", { poll: { site: "made-up-one", status: 200, contains: "Site one" } }],
  ["audit", {}],
  ["reconcile", { poll: { site: "made-up-two", status: 404 } }],
  ["late", { site: "made-up-three" }],
  ["audit", {}],
  ["reconcile", { poll: { site: "made-up-three", status: 404 } }],
  ["audit", {}],
];
writeFileSync(
  join(dir, "setup.sql"),
  [
    SCHEMA_PROJECTION,
    SCHEMA_STATIC,
    SCHEMA_STEPS,
    ...["one", "two", "three"].map(
      (n) =>
        `INSERT INTO public_sites (site_id, epoch, state, html) VALUES ('made-up-${n}', 1, 'live', '${page(n)}');`,
    ),
    ...steps.map(
      ([name, args]) =>
        `INSERT INTO test_steps (name, args) VALUES ('${name}', '${JSON.stringify(args)}');`,
    ),
    // Unpublish the second site just before the third step.
    `CREATE TRIGGER unpublish AFTER UPDATE OF status ON test_steps WHEN NEW.seq = 2 AND NEW.status = 'done'
     BEGIN UPDATE public_sites SET state = 'revoked', html = NULL, epoch = 2 WHERE site_id = 'made-up-two'; END;`,
  ].join("\n"),
);
await d1("--file", "setup.sql");
const dev = spawn(
  wrangler,
  ["dev", "--port", String(port), "--ip", "127.0.0.1", "--test-scheduled", "--log-level", "warn"],
  { cwd: dir, env, detached: true },
);
let log = "";
dev.stdout.on("data", (c) => (log += c));
dev.stderr.on("data", (c) => (log += c));
try {
  for (let done = 0, tries = 0; done < steps.length; tries++) {
    assert.ok(
      tries < 60 && dev.exitCode === null,
      "the rehearsal did not start: " + log.slice(-1500),
    );
    const ok = await fetch(`http://127.0.0.1:${port}/__scheduled`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) done++;
    else await delay(500);
  }
  const [{ results }] = await d1("--command", "SELECT * FROM test_steps ORDER BY seq");
  const r = results.map((x) => ({ status: x.status, ...JSON.parse(x.result) }));
  if (process.argv.includes("--show")) console.log(JSON.stringify(r, null, 1));
  assert.ok(
    r.every((x) => x.status === "done"),
    JSON.stringify(r.map((x) => x.error)),
  );
  assert.equal(r[0].outcome.state, "deployed");
  assert.ok(r[0].after.settled, "the site's own text is served");
  assert.equal(r[1].release.released, true);
  assert.equal(r[2].outcome.state, "deployed");
  assert.ok(r[2].after.settled, "the unpublished site is gone");
  assert.equal(r[3].older.state, "unknown");
  assert.equal(r[3].newer.state, "deployed");
  assert.ok(r[3].before.settled && r[3].revived.settled, "the late upload brought the site back");
  assert.equal(r[4].outcome.state, "unknown", "the audit notices");
  assert.equal(r[5].outcome.state, "deployed");
  assert.ok(r[5].after.settled, "the next run removes it again");
  assert.equal(r[6].release.released, true);
  assert.ok(r.every((x) => x.queries <= 46));
  assert.ok(!JSON.stringify(results).includes(TOKEN));
  console.log("Hosted publishing test rehearsal passed.");
} finally {
  if (dev.exitCode === null) process.kill(-dev.pid);
  fake.close();
  rmSync(dir, { recursive: true, force: true });
}
