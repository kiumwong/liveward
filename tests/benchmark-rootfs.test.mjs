// Tests for the minimal allowlisted filesystem, the scrubbed child
// environment and the sentinel check (finding 3 of ChatGPT's PR #34
// review). The plan and the environment scrub are pure and fully tested
// here; the chroot application is tested with stubbed host commands (the
// real namespace path is proven by CI, not in this sandbox).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyMinimalRootfs,
  checkSentinel,
  planMinimalRootfs,
  scrubEnvironment,
} from "../scripts/benchmark/rootfs.mjs";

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

test("applyMinimalRootfs mounts before chroot and fails closed on a mount failure", async (t) => {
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
  const chroot = () => calls.push("chroot(.)");
  const chdir = (target) => calls.push(`chdir(${target})`);
  const applied = await applyMinimalRootfs(plan, { run, chroot, chdir });
  assert.equal(applied.mode, "chroot");
  const chrootIndex = calls.indexOf("chroot(.)");
  assert.ok(chrootIndex > 0);
  // Every mount happens before the chroot; nothing is mounted afterwards.
  assert.ok(
    calls.slice(0, chrootIndex).some((call) => call.includes("--bind") && call.includes(chromeDir)),
  );
  assert.ok(calls.slice(0, chrootIndex).some((call) => call.includes("-t tmpfs tmpfs")));
  assert.ok(calls.slice(0, chrootIndex).some((call) => call.includes("-o remount,ro,bind")));
  assert.equal(
    calls.slice(chrootIndex + 1).some((call) => call.startsWith("mount ")),
    false,
  );
  assert.equal(calls[chrootIndex - 1].startsWith("chdir("), true);
  // A failing mount aborts before the chroot.
  const failingRun = async (command, args) => {
    calls.push(`FAIL ${command} ${args.join(" ")}`);
    throw new Error("mount: permission denied");
  };
  const callsBefore = calls.length;
  await assert.rejects(
    () => applyMinimalRootfs(plan, { run: failingRun, chroot, chdir }),
    /permission denied/,
  );
  assert.equal(
    calls.slice(callsBefore).some((call) => call === "chroot(.)"),
    false,
  );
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
