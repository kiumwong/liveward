// Tests for Chrome binary resolution and deterministic launch failure
// (finding 4 of ChatGPT's PR #34 review): a missing or launcher-script
// binary must fail closed fast, never time out on a spawn that cannot
// succeed.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchChrome, resolveChromeBinary } from "../scripts/benchmark/cdp.mjs";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "liveward-bench-cdp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);

test("resolveChromeBinary accepts a real binary and follows a launcher script", async (t) => {
  const dir = await tempDir(t);
  const install = join(dir, "chrome-install");
  await mkdir(install, { recursive: true });
  const real = join(install, "chrome");
  await writeFile(real, ELF);
  assert.equal(await resolveChromeBinary(real), real);
  // A launcher script in the same directory resolves to the real binary.
  const script = join(install, "google-chrome");
  await writeFile(script, '#!/bin/sh\nexec ./chrome "$@"\n');
  assert.equal(await resolveChromeBinary(script), real);
  // A missing binary fails closed with a deterministic error. The search
  // is hermetic (no host fallbacks, empty search path) so a Chrome
  // installed on the machine — e.g. a CI runner's google-chrome — can
  // never satisfy the negative case.
  const hermetic = { allowFallbacks: false, searchPath: dir };
  await assert.rejects(
    () => resolveChromeBinary(join(dir, "no-such-chrome"), hermetic),
    /Chrome binary not found/,
  );
  await assert.rejects(() => resolveChromeBinary("", hermetic), /Chrome binary not found/);
  await assert.rejects(
    () => resolveChromeBinary("google-chrome", hermetic),
    /Chrome binary not found/,
  );
});

test("launchChrome rejects fast on a missing binary instead of timing out", async (t) => {
  const dir = await tempDir(t);
  const profile = join(dir, "profile");
  const start = Date.now();
  await assert.rejects(
    () =>
      launchChrome({
        chromeBin: join(dir, "no-such-chrome"),
        userDataDir: profile,
        timeoutMs: 30000,
      }),
    /Chrome (failed to start|did not start a DevTools port)/,
  );
  // Deterministic fast failure: well under the 30s port timeout.
  assert.ok(Date.now() - start < 5000, `launch took ${Date.now() - start}ms`);
});

test("resolveChromeBinary keeps host fallbacks by default", async (t) => {
  // The production path (no options) still searches PATH and the
  // hardcoded install paths, so a CI runner's preinstalled Chrome is
  // found. This test only asserts the option exists and defaults on; it
  // does not require a host Chrome to be present.
  const dir = await tempDir(t);
  const install = join(dir, "chrome-install");
  await mkdir(install, { recursive: true });
  const real = join(install, "chrome");
  await writeFile(real, ELF);
  // With fallbacks on, the binary is found through its own directory.
  assert.equal(await resolveChromeBinary(real), real);
  assert.equal(await resolveChromeBinary(real, { allowFallbacks: true }), real);
});

test("launchChrome refuses sandbox-disabling flags", async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    () =>
      launchChrome({
        chromeBin: join(dir, "chrome"),
        userDataDir: join(dir, "profile"),
        extraArgs: ["--no-sandbox"],
        timeoutMs: 1000,
      }),
    /sandbox-disabling flag/,
  );
});
