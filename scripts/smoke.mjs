import assert from "node:assert/strict";
const base = new URL(process.argv[2] || "https://liveward.liveward-studio.workers.dev/");
assert.equal(base.protocol, "https:");
async function request(path, options = {}) {
  return fetch(new URL(path, base), {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
}
for (const [path, needle] of [
  ["/", "liveward"],
  ["/style.css", "--accent"],
  ["/app.js", "Pilot"],
]) {
  const res = await request(path);
  assert.equal(res.status, 200, path);
  assert.ok((await res.text()).toLowerCase().includes(needle.toLowerCase()), path);
}
const health = await request("/api/health");
assert.equal(health.status, 200);
assert.equal((await health.json()).configured, true, "runtime bindings/secret");
const blocked = await request("/api/publish", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}",
});
assert.equal(blocked.status, 401);
console.log("PASS: assets, health and unauthorized mutation");
