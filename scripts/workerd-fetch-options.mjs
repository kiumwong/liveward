// The exact fetch() options our outbound calls use, replayed inside workerd
// (Miniflare) against a local server (LW61-ACCEPTANCE-31). Node's fetch
// accepts options the Workers runtime rejects: redirect: "error" throws
// before any request in workerd, which made every production Google
// callback fail after the intent was consumed. This captures the options
// from the real code paths (Google token exchange, Google keys, fallback
// provider) with a recording fetch, then runs each in workerd. Offline: no
// credentials, network or inference.
import assert from "node:assert/strict";
import http from "node:http";
import { Miniflare } from "miniflare";
import { createGoogleCallback, createGoogleKeyCache } from "../src/auth/google-callback.mjs";
import { FALLBACK_PROVIDERS, fallbackRunner } from "../src/providers.mjs";

const captured = {};
const stop = Error("captured");
const recorder = (name) => async (url, init) => {
  const { signal, body, ...rest } = init;
  captured[name] = { ...rest, hasSignal: !!signal, body: body === undefined ? null : String(body) };
  throw stop;
};
// Google keys.
await createGoogleKeyCache({ fetchImpl: recorder("googleKeys"), clock: () => 1800000000 })().catch(
  () => {},
);
// Google token exchange, after a valid intent.
const secret = "A".repeat(42) + "A";
await createGoogleCallback({
  clientId: "client",
  clientSecret: "secret",
  studioOrigin: "https://studio.example",
  fetchImpl: recorder("googleToken"),
  clock: () => 1800000000,
  consumeIntent: async () => ({ verifier: secret, nonce: secret, expiresAt: 1800000300 }),
})({
  state: secret,
  code: "code",
  sessionDigest: "B".repeat(43),
  handoffId: "handoff-000000000001",
});
// Fallback provider call.
await fallbackRunner(
  FALLBACK_PROVIDERS.cerebras,
  { CEREBRAS_API_KEY: "k".repeat(32) },
  { input: 2000, total: 10192 },
  recorder("fallbackProvider"),
)
  .run("gpt-oss-120b", { messages: [{ role: "user", content: "hi" }] })
  .catch(() => {});
assert.deepEqual(Object.keys(captured).sort(), ["fallbackProvider", "googleKeys", "googleToken"]);

// A local endpoint: 200 JSON on /ok, a redirect on /moved.
const server = http.createServer((req, res) => {
  if (req.url === "/moved") {
    res.writeHead(302, { Location: "http://127.0.0.1:1/elsewhere" });
    return res.end();
  }
  res.setHeader("content-type", "application/json");
  res.end("{}");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
const worker = `export default { async fetch(request) {
  const { cases, base } = await request.json();
  const out = {};
  for (const [name, c] of Object.entries(cases)) {
    for (const path of ["/ok", "/moved"]) {
      const { hasSignal, body, ...init } = c;
      try {
        const r = await fetch(base + path, {
          ...init,
          ...(body === null ? {} : { body }),
          ...(hasSignal ? { signal: AbortSignal.timeout(10000) } : {}),
        });
        out[name + path] = { status: r.status, redirected: r.redirected };
      } catch (e) {
        out[name + path] = { error: String(e && e.message).slice(0, 120) };
      }
    }
  }
  return Response.json(out);
} }`;
const mf = new Miniflare({
  workers: [
    {
      config: {
        name: "fetch-options",
        compatibilityDate: "2026-03-24",
        manifest: {
          mainModule: "m.mjs",
          modules: { "m.mjs": { type: "esm", contents: worker } },
        },
      },
    },
  ],
  cf: false,
});
try {
  const res = await mf.dispatchFetch("http://local/", {
    method: "POST",
    body: JSON.stringify({ cases: captured, base }),
  });
  const out = await res.json();
  for (const name of Object.keys(captured)) {
    assert.deepEqual(out[name + "/ok"], { status: 200, redirected: false }, name + " in workerd");
    // A redirect comes back unfollowed, so the caller's !res.ok check refuses it.
    assert.deepEqual(out[name + "/moved"], { status: 302, redirected: false }, name + " redirect");
  }
  // Negative control: the old option still throws in workerd.
  const control = await mf.dispatchFetch("http://local/", {
    method: "POST",
    body: JSON.stringify({
      cases: { old: { method: "GET", redirect: "error", body: null } },
      base,
    }),
  });
  assert.match((await control.json())["old/ok"].error ?? "", /Invalid redirect value/);
  console.log(
    "PASS: workerd accepts the fetch options of the Google token exchange, Google keys and fallback provider; redirects are returned unfollowed; negative control (redirect: error) throws",
  );
} finally {
  await mf.dispose();
  server.close();
}
