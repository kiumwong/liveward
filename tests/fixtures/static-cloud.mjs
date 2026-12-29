// Fake D1, Cloudflare API and public origin for the static-sites tests.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_STATIC, SITES_SCRIPT } from "../../src/static-sites.mjs";
import { SCHEMA_PROJECTION } from "../../src/publication.mjs";
import { SITE_CSP } from "../../src/site-csp.mjs";

export const ACCOUNT = "0123456789abcdef0123456789abcdef";
export const TOKEN = "t".repeat(40);
export const ORIGIN = "https://liveward-sites.example.workers.dev";
export const doc = (n) => "<!doctype html><html><body><h1>Site " + n + "</h1></body></html>";
export const id = (n) => ("site" + n).padEnd(20, "x");

// D1-shaped wrapper over node:sqlite.
export function d1(sqlite, { failReads = false } = {}) {
  return {
    prepare(sql) {
      const bind = (...params) => ({
        async all() {
          if (failReads) return { success: false };
          return { success: true, results: sqlite.prepare(sql).all(...params) };
        },
        async first() {
          if (failReads) throw Error("read failed");
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async run() {
          const r = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      });
      return { bind };
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const out = [];
        for (const s of statements) out.push(await s.all());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export function world() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA_PROJECTION);
  sqlite.exec(SCHEMA_STATIC);
  const put = (n, state = "live", epoch = 1) =>
    sqlite
      .prepare(
        "INSERT INTO public_sites (site_id, epoch, state, html) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(site_id) DO UPDATE SET epoch = ?2, state = ?3, html = ?4",
      )
      .run(id(n), epoch, state, state === "live" ? doc(n) : null);
  const deploy = () => sqlite.prepare("SELECT * FROM static_deploy").get();
  const removal = (n) =>
    sqlite.prepare("SELECT state FROM static_removals WHERE site_id = ?").get(id(n))?.state;
  return { sqlite, db: d1(sqlite), put, deploy, removal };
}

// Fake Cloudflare: content store by hash; the origin serves the last PUT.
export function cloud({ hooks = {}, blobs = new Map() } = {}) {
  const sessions = [];
  const calls = [];
  const state = { served: new Map() };
  const api = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, redirect: init.redirect });
    if (init.redirect !== "error") throw Error("redirects must be refused");
    if (!u.pathname.includes("/accounts/" + ACCOUNT + "/")) throw Error("wrong account");
    if (u.pathname.endsWith("/assets-upload-session")) {
      assert.ok(u.pathname.endsWith("/scripts/" + SITES_SCRIPT + "/assets-upload-session"));
      assert.equal(init.headers.Authorization, "Bearer " + TOKEN);
      const { manifest } = JSON.parse(init.body);
      const missing = [...new Set(Object.values(manifest).map((m) => m.hash))].filter(
        (h) => !blobs.has(h),
      );
      sessions.push(manifest);
      if (hooks.session) return hooks.session(missing);
      const buckets = [];
      for (let i = 0; i < missing.length; i += 2) buckets.push(missing.slice(i, i + 2));
      return Response.json({ success: true, result: { jwt: "session-jwt", buckets } });
    }
    if (u.pathname.endsWith("/workers/assets/upload")) {
      assert.equal(init.headers.Authorization, "Bearer session-jwt");
      for (const [hash, blob] of init.body)
        blobs.set(hash, Buffer.from(await blob.text(), "base64").toString());
      return Response.json({ success: true, result: { jwt: "completion-jwt" } }, { status: 201 });
    }
    if (u.pathname.endsWith("/scripts/" + SITES_SCRIPT) && init.method === "PUT") {
      assert.equal(init.headers.Authorization, "Bearer " + TOKEN);
      const meta = JSON.parse(await init.body.get("metadata").text());
      assert.equal(meta.main_module, undefined, "assets only, no script");
      assert.deepEqual([...init.body.keys()], ["metadata"]);
      const manifest = sessions.at(-1);
      const apply = () => {
        state.served = new Map(Object.entries(manifest).map(([p, m]) => [p, blobs.get(m.hash)]));
        // As on Cloudflare, header rules count only in the configuration.
        state.rules = meta.assets.config._headers;
      };
      if (hooks.put) return hooks.put(apply);
      apply();
      return Response.json({ success: true, result: { id: "v-" + sessions.length } });
    }
    return Response.json({ success: false }, { status: 404 });
  };
  const serve = (files) => async (url) => {
    const u = new URL(url);
    const path = u.pathname.endsWith("/") ? u.pathname + "index.html" : u.pathname;
    const text = files().get(path);
    const headers = state.rules?.includes("  Content-Security-Policy: " + SITE_CSP + "\n")
      ? { "content-security-policy": SITE_CSP }
      : {};
    return text !== undefined
      ? new Response(text, { status: 200, headers })
      : new Response("not found", { status: 404, headers });
  };
  const origin = serve(() => state.served);
  const fetch = (url, init) => (String(url).startsWith(ORIGIN) ? origin(url) : api(url, init));
  return { fetch, blobs, calls, state, serve };
}

export const args = (w, c, extra = {}) => ({
  store: w.db,
  projection: w.db,
  accountId: ACCOUNT,
  token: TOKEN,
  origin: ORIGIN,
  fetch: c.fetch,
  sleep: async () => {},
  ...extra,
});
