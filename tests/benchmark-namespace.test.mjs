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
import { AGENT_UID, CHROME_UID, uidMapArgs } from "../scripts/benchmark/namespace.mjs";
import { evaluateProbeResult } from "../scripts/benchmark/probe-namespace.mjs";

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
