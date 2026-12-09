// Namespace capability probe for the offline audit harness.
//
// First step before the browser fixtures: reports which uid-mapping
// strategy succeeds and the effective capabilities inside the namespace,
// and fails the job with `capability_unavailable` when none works — so a
// runner gap can never read as a fixture failure (LW70-CI-03).
//
// The probe launches the real launcher (launchNamespaceAgent) with a
// minimal agent that only checks what the audit needs: inner uid 0, the
// capabilities to bring loopback up and mount (NET_ADMIN / SYS_ADMIN),
// the ability to run a process as the browser uid, and loopback itself.
// It renders nothing and never touches the host outside its own
// namespace. Exit 0 when the capability is available, 1 with
// `capability_unavailable` when it is not.
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { killNamespaceTree, launchNamespaceAgent, NamespaceError } from "./namespace.mjs";

const PROBE_TIMEOUT_MS = 30000;

// Minimal agent: runs inside the namespace, waits for the go-signal, then
// records the capability checks and writes the result file. It imports
// only Node builtins, so it runs from any location. The verdict is the
// probe script's job, not the agent's exit code.
const PROBE_AGENT_SOURCE = `import { execFile, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
// Capability bits from /proc/self/status CapEff (linux/capability.h).
// The audit needs all of these: chown for the Chrome profile, setuid /
// setgid to run Chrome as the browser uid, NET_ADMIN for loopback,
// SYS_CHROOT for the chroot step, SYS_ADMIN for the bind mounts.
const CAPS = [
  ["chown", 0],
  ["setgid", 6],
  ["setuid", 7],
  ["net_admin", 12],
  ["sys_chroot", 18],
  ["sys_admin", 21],
];

async function waitForGo() {
  for await (const chunk of process.stdin) {
    if (chunk.toString().includes("go")) return;
  }
  throw new Error("no go-signal on stdin");
}

async function loopbackUp() {
  try {
    await execFileAsync("ip", ["link", "set", "lo", "up"], { timeout: 10000 });
  } catch {
    try {
      await execFileAsync("ifconfig", ["lo", "up"], { timeout: 10000 });
    } catch {
      return false;
    }
  }
  const flags = await readFile("/sys/class/net/lo/flags", "utf8").catch(() => null);
  return flags !== null && (parseInt(flags.trim(), 16) & 0x1) !== 0;
}

async function canSetChromeUid() {
  let probe;
  try {
    probe = spawn("true", [], { uid: 1000, gid: 1000 });
  } catch {
    // No CAP_SETUID in this namespace: spawn throws synchronously.
    return false;
  }
  return new Promise((resolve) => {
    probe.on("error", () => resolve(false));
    probe.on("exit", (code) => resolve(code === 0));
  });
}

async function main() {
  const resultFile = process.argv[3];
  const checks = [];
  try {
    await waitForGo();
    const uid = process.getuid();
    checks.push({ check: "uid", status: uid === 0 ? "pass" : "fail", uid });
    const status = await readFile("/proc/self/status", "utf8");
    const capEff = (status.match(/^CapEff:\\s*([0-9a-f]+)/m) || [])[1] || null;
    const bits = capEff === null ? 0n : BigInt("0x" + capEff);
    const caps = {};
    for (const [name, bit] of CAPS) caps[name] = (bits & (1n << BigInt(bit))) !== 0n;
    const capsOk = Object.values(caps).every(Boolean);
    checks.push({ check: "caps", status: capsOk ? "pass" : "fail", capEff, caps });
    checks.push({ check: "chrome_uid", status: (await canSetChromeUid()) ? "pass" : "fail" });
    checks.push({ check: "loopback", status: (await loopbackUp()) ? "pass" : "fail" });
  } catch (error) {
    checks.push({
      check: "agent",
      status: "fail",
      reason: String(error && error.message ? error.message : error).slice(0, 200),
    });
  }
  await writeFile(resultFile, JSON.stringify({ checks }, null, 2));
  process.exit(0);
}

main();
`;

// The exact checks a usable namespace must prove (LW70-SEC-06): inner
// uid 0, effective capabilities, spawn as the browser uid, loopback up.
export const REQUIRED_PROBE_CHECKS = ["uid", "caps", "chrome_uid", "loopback"];

// Pure evaluation of a probe outcome, unit-testable without a namespace.
// agentResult is the parsed JSON the probe agent wrote, or null when the
// agent died without writing one. The gate is exact: precisely one
// passing result per required check. Empty, partial, duplicated,
// unknown, or malformed entries are capability_unavailable, never a
// pass — a truncated or corrupted result file must not read as usable.
export function evaluateProbeResult({ mode, agentResult }) {
  const unavailable = (failed, detail) => ({
    ok: false,
    mode,
    failed,
    reason: `capability_unavailable: ${detail}`,
  });
  if (!agentResult || typeof agentResult !== "object" || !Array.isArray(agentResult.checks)) {
    return unavailable(["agent_result"], "namespace agent exited without writing a probe result");
  }
  const failed = [];
  const seen = new Map();
  for (const entry of agentResult.checks) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.check !== "string" ||
      !REQUIRED_PROBE_CHECKS.includes(entry.check) ||
      seen.has(entry.check)
    ) {
      failed.push(
        entry && typeof entry.check === "string" ? `malformed:${entry.check}` : "malformed_entry",
      );
      continue;
    }
    seen.set(entry.check, entry);
    if (entry.status !== "pass") failed.push(entry.check);
  }
  for (const required of REQUIRED_PROBE_CHECKS) {
    if (!seen.has(required)) failed.push(`missing:${required}`);
  }
  if (failed.length > 0) {
    return unavailable(failed, `probe checks failed inside the namespace: ${failed.join(", ")}`);
  }
  return { ok: true, mode, failed: [], reason: null };
}

async function waitForResult(resultFile, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await access(resultFile);
      return true;
    } catch {
      // Not written yet.
    }
    if (child.exitCode !== null && child.exitCode !== undefined) return false;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// --require-capability is the benchmark-isolation job's contract
// (SEC-06 no-skipped-benchmark): capability_unavailable is a hard
// failure there, never a skip. The probe already exits 1 on
// unavailable in every mode; the flag makes the job's intent explicit
// and is what test:benchmark-isolation passes. Unknown arguments are
// rejected so a mistyped flag cannot silently downgrade the gate.
export function parseProbeArgs(argv) {
  const args = { requireCapability: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--require-capability") args.requireCapability = true;
    else if (argv[i] === "--workspace") {
      if (i + 1 >= argv.length) throw new Error("--workspace requires a value");
      args.workspace = argv[++i];
    } else {
      throw new Error(`unknown argument: ${argv[i]}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseProbeArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`PROBE namespace: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  if (args.requireCapability) {
    console.log("PROBE namespace: capability required (fail-hard)");
  }
  const workdir = args.workspace ?? (await mkdtemp(join(tmpdir(), "liveward-bench-probe-")));
  const agentPath = join(workdir, "probe-agent.mjs");
  const jobFile = join(workdir, "job.json");
  const resultFile = join(workdir, "result.json");
  await writeFile(agentPath, PROBE_AGENT_SOURCE, { mode: 0o600 });
  await writeFile(jobFile, JSON.stringify({ probe: true }));

  let launched;
  try {
    launched = await launchNamespaceAgent({ agentPath, jobFile, resultFile, home: workdir });
  } catch (error) {
    const reason =
      error instanceof NamespaceError ? error.message : String(error?.message ?? error);
    console.log("PROBE namespace: mode=none");
    console.error(`PROBE namespace: capability_unavailable: ${reason}`);
    process.exitCode = 1;
    return;
  }
  const { child, mode } = launched;
  let agentResult = null;
  try {
    const wrote = await waitForResult(resultFile, child, PROBE_TIMEOUT_MS);
    if (wrote) agentResult = JSON.parse(await readFile(resultFile, "utf8"));
  } finally {
    killNamespaceTree(child);
  }
  const verdict = evaluateProbeResult({ mode, agentResult });
  console.log(`PROBE namespace: mode=${mode}`);
  if (agentResult) {
    for (const entry of agentResult.checks) {
      const extra = [
        entry.capEff ? `capEff=${entry.capEff}` : "",
        entry.uid !== undefined ? `uid=${entry.uid}` : "",
        entry.reason ? `reason=${entry.reason}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      console.log(`PROBE namespace: ${entry.check}=${entry.status}${extra ? ` ${extra}` : ""}`);
    }
  }
  if (verdict.ok) {
    console.log("PROBE namespace: capability available");
    return;
  }
  console.error(`PROBE namespace: ${verdict.reason}`);
  process.exitCode = 1;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) main();
