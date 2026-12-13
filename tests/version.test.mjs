import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker from "../src/worker.mjs";

const read = (p) => JSON.parse(readFileSync(new URL("../" + p, import.meta.url), "utf8"));

test("/api/health reports the package version, and the lockfile agrees", async () => {
  const pkg = read("package.json");
  const lock = read("package-lock.json");
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  const res = await worker.fetch(new Request("https://studio.example/api/health"), {});
  assert.equal((await res.json()).version, pkg.version);
});
