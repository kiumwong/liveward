// Regression tests for the namespace uid-mapping form (LW70-CI-03).
//
// Exact-head CI run 47811287532 (PR #70): every launcher strategy failed
// on ubuntu-latest. Strategy C (subuid) was broken by a harness bug — the
// launcher passed --map-users / --map-groups in the legacy comma form,
// which util-linux >= 2.39 reads as outer,inner,count, so it asked
// newuidmap to map inner 165536.. onto outer 0.., which it refused.
// The fix switches strategies A and C to the colon form inner:outer:count.
//
// These tests are deterministic and environment-independent: they assert
// the exact arguments the launcher builds, and the probe's pass/fail
// evaluation, without creating a namespace.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  AGENT_UID,
  CHROME_UID,
  resolveUnshareLauncher,
  terminateAndReap,
  uidMapArgs,
} from "../scripts/benchmark/namespace.mjs";
import { evaluateProbeResult, parseProbeArgs } from "../scripts/benchmark/probe-namespace.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("uidMapArgs uses the colon form inner:outer:count", () => {
  // Strategy C: inner 0..1000 maps onto the user's subuid range.
  assert.deepEqual(uidMapArgs(165536), ["--map-users=0:165536:1001", "--map-groups=0:165536:1001"]);
  // Strategy A (real root) is symmetric but uses the same form.
  assert.deepEqual(uidMapArgs(0), ["--map-users=0:0:1001", "--map-groups=0:0:1001"]);
  assert.equal(AGENT_UID, 0);
  assert.equal(CHROME_UID, 1000);
});

test("namespace.mjs contains no legacy comma-form map arguments", async () => {
  // Guards the refactor: the launcher must only build map arguments
  // through uidMapArgs, so no comma-form literal may remain anywhere.
  const source = await readFile(join(repoRoot, "scripts/benchmark/namespace.mjs"), "utf8");
  assert.equal(source.includes("--map-users=0,"), false);
  assert.equal(source.includes("--map-groups=0,"), false);
  assert.ok(source.includes("--map-users=0:"));
  assert.ok(source.includes("--map-groups=0:"));
});

test("evaluateProbeResult passes only when every probe check passes", () => {
  const passing = {
    mode: "subuid",
    checks: [
      { check: "uid", status: "pass", uid: 0 },
      { check: "caps", status: "pass", capEff: "00000000ffffffff" },
      { check: "chrome_uid", status: "pass" },
      { check: "loopback", status: "pass" },
    ],
  };
  const verdict = evaluateProbeResult({ mode: "subuid", agentResult: passing });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.mode, "subuid");
  assert.deepEqual(verdict.failed, []);

  // A namespace that grants no capabilities (strategy B in this sandbox,
  // and strategy B on Ubuntu 24.04 with AppArmor restriction) fails the
  // loopback and chrome-uid checks — the probe must not call that usable.
  const noCaps = {
    mode: "parent-map",
    checks: [
      { check: "uid", status: "pass", uid: 0 },
      { check: "caps", status: "fail", capEff: "0000000000000000" },
      { check: "chrome_uid", status: "fail" },
      { check: "loopback", status: "fail" },
    ],
  };
  const blocked = evaluateProbeResult({ mode: "parent-map", agentResult: noCaps });
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.failed, ["caps", "chrome_uid", "loopback"]);
  assert.match(blocked.reason, /capability_unavailable/);

  // An agent that died before writing a result is a capability failure,
  // not a pass.
  const noResult = evaluateProbeResult({ mode: "subuid", agentResult: null });
  assert.equal(noResult.ok, false);
  assert.deepEqual(noResult.failed, ["agent_result"]);
  assert.match(noResult.reason, /capability_unavailable/);
});

// LW70-SEC-06: the probe gate must require exactly one passing result
// for each required check. An empty, partial, duplicated, or malformed
// checks array is capability_unavailable, never a pass.
test("evaluateProbeResult rejects empty, missing, duplicate, and malformed checks", () => {
  const pass = (check) => ({ check, status: "pass" });
  const full = [pass("uid"), pass("caps"), pass("chrome_uid"), pass("loopback")];
  const cases = [
    ["empty checks", []],
    ["missing loopback", full.slice(0, 3)],
    ["missing uid", full.slice(1)],
    [
      "duplicate uid, missing caps",
      [pass("uid"), pass("uid"), pass("chrome_uid"), pass("loopback")],
    ],
    ["duplicate passing loopback", [...full, pass("loopback")]],
    ["unknown extra check", [...full, pass("agent")]],
    ["non-object entry", [...full.slice(0, 3), "loopback"]],
    ["null entry", [...full.slice(0, 3), null]],
    ["missing status", [...full.slice(0, 3), { check: "loopback" }]],
    ["non-string check name", [...full.slice(0, 3), { check: 4, status: "pass" }]],
    ["status not exactly pass", [...full.slice(0, 3), { check: "loopback", status: "PASS" }]],
  ];
  for (const [name, checks] of cases) {
    const verdict = evaluateProbeResult({ mode: "subuid", agentResult: { checks } });
    assert.equal(verdict.ok, false, name);
    assert.match(verdict.reason, /capability_unavailable/, name);
    assert.ok(verdict.failed.length > 0, name);
  }
  // Checks not an array at all.
  for (const agentResult of [{}, { checks: "pass" }, { checks: null }, []]) {
    const verdict = evaluateProbeResult({ mode: "subuid", agentResult });
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /capability_unavailable/);
  }
  // Exactly the four required passing checks, any order, still passes.
  const shuffled = [pass("loopback"), pass("uid"), pass("chrome_uid"), pass("caps")];
  assert.equal(evaluateProbeResult({ mode: "subuid", agentResult: { checks: shuffled } }).ok, true);
});

// LW70-SEC-06: a failed launcher strategy must terminate and reap its
// child (and process group) before the next strategy runs, so no live
// namespace agent survives into a fallback attempt.
test("terminateAndReap kills the process group and waits for exit", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    detached: true,
  });
  assert.equal(child.exitCode, null);
  await terminateAndReap(child);
  assert.notEqual(child.exitCode === null && child.signalCode === null, true);
  // Idempotent on an already-exited child.
  await terminateAndReap(child);
  await terminateAndReap(null);
});

// LW70-CI-08/09: the benchmark-isolation job grants AppArmor userns to a
// root-owned copy of unshare; the harness must spawn that exact validated
// path (PATH lookup runs the unprofiled stock binary), and must refuse
// any env-supplied launcher that is not root-owned and non-writable.
test("resolveUnshareLauncher defaults to PATH unshare when unset", async () => {
  assert.equal(await resolveUnshareLauncher({}), "unshare");
});

test("resolveUnshareLauncher accepts a root-owned non-writable regular file", async () => {
  const stat = async () => ({
    isFile: () => true,
    isSymbolicLink: () => false,
    uid: 0,
    mode: 0o100755,
  });
  assert.equal(
    await resolveUnshareLauncher({ LIVEWARD_UNSHARE: "/opt/liveward-bench/unshare" }, stat),
    "/opt/liveward-bench/unshare",
  );
});

test("resolveUnshareLauncher rejects unsafe env-supplied paths fail-closed", async () => {
  const good = { isFile: () => true, isSymbolicLink: () => false, uid: 0, mode: 0o100755 };
  const cases = [
    ["relative path", "opt/unshare", async () => good],
    ["empty path", "", async () => good],
    [
      "symlink",
      "/opt/unshare",
      async () => ({ ...good, isFile: () => false, isSymbolicLink: () => true }),
    ],
    ["not a regular file", "/opt/unshare", async () => ({ ...good, isFile: () => false })],
    ["not root-owned", "/opt/unshare", async () => ({ ...good, uid: 1001 })],
    ["group-writable", "/opt/unshare", async () => ({ ...good, mode: 0o100775 })],
    ["other-writable", "/opt/unshare", async () => ({ ...good, mode: 0o100757 })],
    ["not executable", "/opt/unshare", async () => ({ ...good, mode: 0o100644 })],
    [
      "missing file",
      "/opt/unshare",
      async () => {
        throw new Error("ENOENT");
      },
    ],
  ];
  for (const [name, path, stat] of cases) {
    await assert.rejects(
      resolveUnshareLauncher({ LIVEWARD_UNSHARE: path }, stat),
      (error) => error.code === "capability_unavailable",
      name,
    );
  }
});

// LW70-CI-07 (Dot): cleanup that cannot confirm child exit must stop the
// run, never resolve on a timer and permit another strategy.
test("terminateAndReap rejects when exit is never observed", async () => {
  const { EventEmitter } = await import("node:events");
  const child = new EventEmitter();
  child.pid = 999999;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.kill = () => true;
  await assert.rejects(
    terminateAndReap(child, 10, 10),
    (error) => error.code === "cleanup_unconfirmed",
  );
});

test("parseProbeArgs supports --require-capability and rejects unknown args", () => {
  assert.deepEqual(parseProbeArgs([]), { requireCapability: false });
  assert.deepEqual(parseProbeArgs(["--require-capability"]), { requireCapability: true });
  assert.deepEqual(parseProbeArgs(["--workspace", "/tmp/x", "--require-capability"]), {
    workspace: "/tmp/x",
    requireCapability: true,
  });
  assert.throws(() => parseProbeArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseProbeArgs(["--workspace"]), /--workspace requires a value/);
});

// SEC-06 script split: probe+fixtures have one fail-hard home
// (test:benchmark-isolation); validate's test:browser keeps only the
// quality/selector suites that can pass without the AppArmor grant.
test("package.json splits benchmark isolation out of test:browser", async () => {
  const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  // Other suites may join test:browser (main added the publication checks);
  // what matters is that no benchmark-isolation script runs there.
  const browser = pkg.scripts["test:browser"];
  assert.match(
    browser,
    /^node scripts\/browser-quality\.mjs && node scripts\/browser-model-selector\.mjs( && |$)/,
  );
  assert.doesNotMatch(browser, /scripts\/benchmark\//);
  assert.equal(
    pkg.scripts["test:benchmark-isolation"],
    "node scripts/benchmark/probe-namespace.mjs --require-capability && node scripts/benchmark/run-browser-fixtures.mjs",
  );
});
