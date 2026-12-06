// Tests for the minimal allowlisted filesystem, the scrubbed child
// environment and the sentinel check (finding 3 of ChatGPT's PR #34
// review). The plan and the environment scrub are pure and fully tested
// here; the chroot is done by the `chroot(1)` command (process.chroot does
// not exist in modern Node) and is proven by the subprocess test below,
// which runs real Node inside a real chroot built by buildMinimalRootfs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMinimalRootfs,
  checkSentinel,
  chrootArgv,
  planMinimalRootfs,
  scrubEnvironment,
} from "../scripts/benchmark/rootfs.mjs";

const ROOTFS_PATH = fileURLToPath(new URL("../scripts/benchmark/rootfs.mjs", import.meta.url));

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "liveward-bench-rootfs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("scrubEnvironment keeps only the allowlist and drops credentials", () => {
  const scrubbed = scrubEnvironment(
    {
      PATH: "/evil/bin:/usr/bin",
      CLOUDFLARE_API_TOKEN: "secret-token",
      AWS_SECRET_ACCESS_KEY: "secret",
      GITHUB_TOKEN: "secret",
      HOME: "/home/operator",
      NODE_OPTIONS: "--inspect",
      CHROME_BIN: "/usr/bin/google-chrome",
      LANG: "en_US.UTF-8",
    },
    { home: "/workspace/run-1/work" },
  );
  assert.equal(scrubbed.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(scrubbed.HOME, "/workspace/run-1/work");
  assert.equal(scrubbed.TMPDIR, "/workspace/run-1/work");
  assert.equal(scrubbed.USER, "benchmark");
  assert.equal(scrubbed.LOGNAME, "benchmark");
  assert.equal(scrubbed.LANG, "en_US.UTF-8");
  assert.equal(JSON.stringify(scrubbed).includes("secret"), false);
  assert.equal("CLOUDFLARE_API_TOKEN" in scrubbed, false);
  assert.equal("AWS_SECRET_ACCESS_KEY" in scrubbed, false);
  assert.equal("NODE_OPTIONS" in scrubbed, false);
  assert.equal("CHROME_BIN" in scrubbed, false);
});

test("planMinimalRootfs allowlists only the Chrome install, libraries, fonts and workspace", async (t) => {
  const dir = await tempDir(t);
  const workspace = join(dir, "workspace");
  const work = join(workspace, "run-1", "work");
  await mkdir(work, { recursive: true });
  const chromeDir = join(dir, "chrome-install");
  await mkdir(chromeDir, { recursive: true });
  const chromeBin = join(chromeDir, "chrome");
  const plan = planMinimalRootfs({
    chromeBin,
    chromeInstallDir: chromeDir,
    workspaceDir: workspace,
    workDir: work,
  });
  assert.equal(plan.rootfsDir, join(work, "rootfs"));
  const byTarget = new Map(plan.mounts.map((m) => [m.target, m]));
  assert.equal(byTarget.get(chromeDir).readOnly, true);
  assert.equal(byTarget.get("/lib").readOnly, true);
  assert.equal(byTarget.get("/lib64").readOnly, true);
  assert.equal(byTarget.get("/usr/lib").readOnly, true);
  assert.equal(byTarget.get("/usr/share/fonts").readOnly, true);
  assert.equal(byTarget.get("/etc/fonts").readOnly, true);
  assert.equal(byTarget.get(workspace).readOnly, false);
  // No credential path is mounted, and no home directory is in the plan.
  const sources = plan.mounts.map((m) => m.source);
  assert.equal(
    sources.some((s) => s === "/etc/shadow" || s === "/root" || s === "/home"),
    false,
  );
  assert.equal(
    sources.some((s) => s.includes(".ssh") || s.includes(".aws")),
    false,
  );
  // Synthetic identity files only: root + the browser uid; shadow is empty.
  const passwd = plan.syntheticFiles.find((f) => f.path === "/etc/passwd");
  assert.match(passwd.content, /benchmark:x:1000:1000/);
  assert.equal(passwd.content.includes("operator"), false);
  assert.equal(plan.syntheticFiles.find((f) => f.path === "/etc/shadow").content, "");
  // Special mounts cover the virtual filesystems.
  assert.deepEqual(plan.specialMounts.map((m) => m.target).sort(), [
    "/dev",
    "/proc",
    "/sys",
    "/tmp",
  ]);
  assert.ok(plan.devices.includes("/dev/null"));
  assert.ok(plan.devices.includes("/dev/urandom"));
});

test("planMinimalRootfs refuses a Chrome binary outside its install directory", async (t) => {
  const dir = await tempDir(t);
  const workspace = join(dir, "workspace");
  const work = join(workspace, "run-1", "work");
  await mkdir(work, { recursive: true });
  assert.throws(
    () =>
      planMinimalRootfs({
        chromeBin: join(dir, "elsewhere", "chrome"),
        chromeInstallDir: join(dir, "chrome-install"),
        workspaceDir: workspace,
        workDir: work,
      }),
    /outside its install directory/,
  );
  assert.throws(
    () =>
      planMinimalRootfs({
        chromeBin: join(dir, "chrome-install", "chrome"),
        chromeInstallDir: join(dir, "chrome-install"),
        workspaceDir: workspace,
        workDir: join(dir, "other-workspace", "work"),
      }),
    /outside the benchmark workspace/,
  );
});

test("planMinimalRootfs allows a Node binary under $HOME but refuses a directory there", async (t) => {
  const dir = await tempDir(t);
  const workspace = join(dir, "workspace");
  const work = join(workspace, "run-1", "work");
  await mkdir(work, { recursive: true });
  const chromeDir = join(dir, "chrome-install");
  await mkdir(chromeDir, { recursive: true });
  // A single-file bind-mount exposes exactly that file, so an operator
  // Node installed under $HOME (nvm, a downloaded tarball) is allowed.
  // (The file need not exist: planMinimalRootfs only records the mount;
  // buildMinimalRootfs fails closed on a missing binary.)
  const home = process.env.HOME ?? "/home/operator";
  const nodeUnderHome = join(home, "bin", "node");
  const plan = planMinimalRootfs({
    chromeBin: join(chromeDir, "chrome"),
    chromeInstallDir: chromeDir,
    workspaceDir: workspace,
    workDir: work,
    nodeBin: nodeUnderHome,
  });
  assert.equal(
    plan.mounts.some((m) => m.kind === "file" && m.source === nodeUnderHome),
    true,
  );
  // A directory mount under $HOME is still refused (it could leak the
  // whole home directory, including credentials; /home is a credential
  // path, so the credential check fires first).
  assert.throws(
    () =>
      planMinimalRootfs({
        chromeBin: join(chromeDir, "chrome"),
        chromeInstallDir: chromeDir,
        workspaceDir: join(home, "benchmark-workspace"),
        workDir: join(home, "benchmark-workspace", "run-1", "work"),
      }),
    /overlaps credential path/,
  );
});

test("buildMinimalRootfs mounts the plan and fails closed on a mount failure", async (t) => {
  const dir = await tempDir(t);
  const workspace = join(dir, "workspace");
  const work = join(workspace, "run-1", "work");
  await mkdir(work, { recursive: true });
  const chromeDir = join(dir, "chrome-install");
  await mkdir(chromeDir, { recursive: true });
  const plan = planMinimalRootfs({
    chromeBin: join(chromeDir, "chrome"),
    chromeInstallDir: chromeDir,
    workspaceDir: workspace,
    workDir: work,
  });
  const calls = [];
  const run = async (command, args) => {
    calls.push(`${command} ${args.join(" ")}`);
  };
  const built = await buildMinimalRootfs(plan, { run });
  assert.equal(built.mode, "chroot");
  assert.equal(built.rootfsDir, join(work, "rootfs"));
  // Every bind mount happens, including the read-only remount; the
  // virtual filesystems and device nodes are mounted too.
  assert.ok(calls.some((call) => call.includes("--bind") && call.includes(chromeDir)));
  assert.ok(calls.some((call) => call.includes("-t tmpfs tmpfs")));
  assert.ok(calls.some((call) => call.includes("-o remount,ro,bind")));
  assert.ok(calls.some((call) => call.includes("--bind") && call.includes("/dev/null")));
  // A failing bind mount aborts the build (fail closed).
  const failingRun = async (command, args) => {
    calls.push(`FAIL ${command} ${args.join(" ")}`);
    throw new Error("mount: permission denied");
  };
  await assert.rejects(() => buildMinimalRootfs(plan, { run: failingRun }), /permission denied/);
  // A failing /proc or /sys mount is recorded as skipped, not fatal:
  // some restricted environments deny fresh proc/sysfs mounts, and the
  // chroot + sentinel proof does not depend on them. Chrome's launch is
  // the arbiter if it needs /proc.
  const procFailingRun = async (command, args) => {
    calls.push(`${command} ${args.join(" ")}`);
    if (args.includes("proc") || args.includes("sysfs"))
      throw new Error("mount: permission denied");
  };
  const builtSkipped = await buildMinimalRootfs(plan, { run: procFailingRun });
  const byKind = new Map(builtSkipped.specialMounts.map((m) => [m.kind, m.status]));
  assert.equal(byKind.get("proc"), "skipped");
  assert.equal(byKind.get("sysfs"), "skipped");
  assert.equal(byKind.get("tmpfs"), "mounted");
});

test("chrootArgv builds the re-exec command for the inner agent", () => {
  assert.deepEqual(
    chrootArgv({
      rootfsDir: "/work/rootfs",
      nodeBin: "/usr/bin/node",
      script: "/work/agent/scripts/benchmark/namespace-agent.mjs",
      args: ["/work/job.json", "/work/result.json", "--inside"],
    }),
    [
      "chroot",
      "/work/rootfs",
      "/usr/bin/node",
      "/work/agent/scripts/benchmark/namespace-agent.mjs",
      "/work/job.json",
      "/work/result.json",
      "--inside",
    ],
  );
  assert.throws(
    () => chrootArgv({ rootfsDir: "", nodeBin: "/usr/bin/node", script: "x" }),
    /rootfs/,
  );
  assert.throws(() => chrootArgv({ rootfsDir: "/r", nodeBin: "", script: "x" }), /Node binary/);
});

test("checkSentinel requires the sentinel to be absent and outside the workspace", async (t) => {
  const dir = await tempDir(t);
  const workspace = join(dir, "workspace");
  await mkdir(workspace, { recursive: true });
  const absent = join(dir, "liveward-bench-sentinel-absent.txt");
  assert.deepEqual(await checkSentinel(absent, workspace), { check: "sentinel", status: "pass" });
  const present = join(dir, "liveward-bench-sentinel-present.txt");
  await writeFile(present, "liveward-bench-sentinel:abc");
  await assert.rejects(
    () => checkSentinel(present, workspace),
    (error) => {
      assert.equal(error.code, "sentinel_visible");
      return true;
    },
  );
  const inside = join(workspace, "liveward-bench-sentinel-inside.txt");
  await writeFile(inside, "liveward-bench-sentinel:abc");
  await assert.rejects(() => checkSentinel(inside, workspace), /outside the benchmark workspace/);
  await assert.rejects(() => checkSentinel("", workspace), /no sentinel path/);
});

// The chroot mechanism, proven with the real `chroot(1)` command and real
// Node — no stub, no process.chroot (which does not exist in modern Node).
// The probe builds a rootfs with buildMinimalRootfs, bind-mounts the Node
// binary, re-execs a tiny inner script inside the new root, and the inner
// script proves the chroot by finding the host-only sentinel absent and
// the synthetic /etc/passwd present. The probe runs inside
// `unshare --user --mount --pid --fork --map-root-user` so its mounts are
// private to the probe's namespace and it has the capabilities to mount
// and chroot. If unshare itself is unavailable, the test skips (CI, with
// subuid configured, is the proving ground for the full E2E gate).
const CHROOT_PROBE_SOURCE = `
import { mkdtemp, mkdir, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { planMinimalRootfs, buildMinimalRootfs } from "__ROOTFS_PATH__";
const run = promisify(execFile);
console.log("PROBE_START");
const dir = await mkdtemp(join(tmpdir(), "liveward-bench-chroot-"));
const workspace = join(dir, "workspace");
const work = join(workspace, "run-1", "work");
await mkdir(work, { recursive: true });
const chromeDir = join(dir, "chrome-install");
await mkdir(chromeDir, { recursive: true });
const sentinel = join(dir, "liveward-bench-sentinel-probe.txt");
await writeFile(sentinel, "liveward-bench-sentinel:probe");
const nodeBin = await realpath(process.execPath);
const plan = planMinimalRootfs({
  chromeBin: join(chromeDir, "chrome"),
  chromeInstallDir: chromeDir,
  workspaceDir: workspace,
  workDir: work,
  nodeBin,
});
await buildMinimalRootfs(plan, { run });
const innerPath = join(work, "inner.mjs");
await writeFile(innerPath, [
  'import { stat, readFile, writeFile } from "node:fs/promises";',
  "const [sentinelPath, markerPath] = process.argv.slice(2);",
  "let sentinelVisible = true;",
  'try { await stat(sentinelPath); } catch (e) { if (e.code === "ENOENT") sentinelVisible = false; }',
  'const passwd = await readFile("/etc/passwd", "utf8").catch(() => "");',
  "await writeFile(markerPath, JSON.stringify({ sentinelVisible, passwdHasBenchmark: passwd.includes(\\"benchmark:x:1000\\") }));",
  'console.log("INNER", JSON.stringify({ sentinelVisible }));',
  "",
].join("\\n"));
const marker = join(work, "marker.json");
const child = spawn("chroot", [plan.rootfsDir, nodeBin, innerPath, sentinel, marker], {
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
child.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
});
const code = await new Promise((resolve) => {
  child.on("error", () => resolve(1));
  child.on("exit", (exitCode) => resolve(exitCode ?? 1));
});
if (code !== 0) {
  console.log("CHROOT_EXIT", code, stderr.slice(0, 300));
  process.exit(2);
}
const result = JSON.parse(await readFile(marker, "utf8"));
if (!result.sentinelVisible && result.passwdHasBenchmark) {
  console.log("CHROOT_PROVEN");
  process.exit(0);
}
console.log("CHROOT_NOT_PROVEN", JSON.stringify(result));
process.exit(3);
`;

test("the chroot(1) command re-execs Node inside the new root", async (t) => {
  const dir = await tempDir(t);
  const probePath = join(dir, "chroot-probe.mjs");
  await writeFile(probePath, CHROOT_PROBE_SOURCE.replaceAll("__ROOTFS_PATH__", ROOTFS_PATH));
  const child = spawn(
    "unshare",
    ["--user", "--mount", "--pid", "--fork", "--map-root-user", process.execPath, probePath],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const code = await new Promise((resolve) => {
    child.on("error", () => resolve(null));
    child.on("exit", (exitCode) => resolve(exitCode));
  });
  // If unshare itself could not run (or the probe never started), skip:
  // the mechanism is then unproven here, not disproven, and CI is the
  // proving ground.
  if (code === null || !stdout.includes("PROBE_START")) {
    t.skip(`unshare/probe unavailable (code ${code}): ${stderr.slice(0, 200)}`);
    return;
  }
  assert.equal(code, 0, `chroot probe failed: ${stdout} ${stderr}`);
  assert.match(stdout, /CHROOT_PROVEN/);
});
