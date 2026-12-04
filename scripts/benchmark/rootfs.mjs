// Minimal allowlisted filesystem + credential-free child environment for
// the offline audit harness (finding 3 of ChatGPT's PR #34 review).
//
// The first draft only bind-masked selected host paths, leaving the rest of
// the host filesystem mounted inside the namespace. This revision replaces
// masking with a chroot into a root filesystem built from an explicit
// allowlist: the Chrome install directory, the system library directories,
// the font directories, fresh /dev /proc /sys /tmp, the restricted
// benchmark workspace (read-write), and synthetic /etc/passwd, /etc/group
// and empty /etc/shadow, /etc/gshadow. No home directory, no credential
// path and no other host directory exists inside the new root. The agent
// chroots itself (process.chroot, inner-root) after the loopback, route and
// canary checks and before Chrome is launched or any document rendered, so
// isolation is proven on synthetic inputs before captured content is
// rendered. The old root stays mounted but is unreachable after the chroot
// (pivot_root is a possible future hardening; the process cannot traverse
// outside its new root).
//
// The file-access probe is a dedicated benign host-only sentinel, not the
// passwd file: the harness creates a sentinel file on the host (outside the
// workspace and outside every allowlisted path) and verifies it exists
// before launching the agent; the agent then requires it to be absent
// (ENOENT) after the chroot, and requires a fetch() of it from the audited
// document to reject. Both checks are deterministic — no timed navigation,
// no body-text comparison.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

export class RootfsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RootfsError";
    this.code = code;
  }
}

export const SENTINEL_PREFIX = "liveward-bench-sentinel-";

// Synthetic identity files inside the new root: root + the browser uid
// only, so name resolution works while no host user or credential data is
// visible. Shadow files are empty (they do not exist on the host side of
// the allowlist at all).
export const MASK_PASSWD =
  "root:x:0:0:root:/root:/bin/sh\nbenchmark:x:1000:1000:benchmark:/tmp:/usr/sbin/nologin\n";
export const MASK_GROUP = "root:x:0:\nbenchmark:x:1000:\n";

// Paths that must never appear in the allowlist, even indirectly.
const CREDENTIAL_PATHS = Object.freeze(["/etc/shadow", "/etc/gshadow", "/root", "/home"]);

function isUnder(path, parent) {
  return path === parent || path.startsWith(parent + sep);
}

// Child environment: only the allowlisted names survive, with fixed safe
// values. The host PATH is replaced (a hostile PATH could redirect the
// `mount`/`ip` lookups the agent makes before the chroot), HOME points at
// a scratch directory inside the workspace, and no credential or CI variable
// is inherited.
export function scrubEnvironment(env, { home }) {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: env.LANG ?? "C.UTF-8",
    LC_ALL: env.LC_ALL ?? "C.UTF-8",
    LANGUAGE: env.LANGUAGE ?? "en",
    TZ: env.TZ ?? "UTC",
    TMPDIR: home,
    HOME: home,
    USER: "benchmark",
    LOGNAME: "benchmark",
  };
}

// Build the mount plan for the minimal root. Pure (no filesystem writes
// except resolving the Chrome install directory): the plan is unit-testable
// and the agent refuses to chroot a plan that fails validation.
export function planMinimalRootfs({ chromeBin, chromeInstallDir, workspaceDir, workDir }) {
  if (typeof chromeBin !== "string" || !chromeBin)
    throw new RootfsError("rootfs_invalid", "a resolved Chrome binary path is required");
  if (typeof chromeInstallDir !== "string" || !chromeInstallDir)
    throw new RootfsError("rootfs_invalid", "a Chrome install directory is required");
  if (typeof workspaceDir !== "string" || !workspaceDir)
    throw new RootfsError("rootfs_invalid", "a benchmark workspace directory is required");
  if (typeof workDir !== "string" || !workDir)
    throw new RootfsError("rootfs_invalid", "a run work directory is required");
  const workspace = resolve(workspaceDir);
  const work = resolve(workDir);
  const chromeDir = resolve(chromeInstallDir);
  const chrome = resolve(chromeBin);
  if (!isUnder(chrome, chromeDir))
    throw new RootfsError(
      "rootfs_invalid",
      `Chrome binary ${chrome} is outside its install directory ${chromeDir}`,
    );
  if (!isUnder(work, workspace))
    throw new RootfsError(
      "rootfs_invalid",
      `work directory ${work} is outside the benchmark workspace ${workspace}`,
    );
  const rootfsDir = join(work, "rootfs");
  // Read-only system mounts + the read-write workspace. Every source is
  // checked against the credential deny-list below.
  const mounts = [
    { source: chromeDir, target: chromeDir, readOnly: true, kind: "bind" },
    { source: "/lib", target: "/lib", readOnly: true, kind: "bind" },
    { source: "/lib64", target: "/lib64", readOnly: true, kind: "bind" },
    { source: "/usr/lib", target: "/usr/lib", readOnly: true, kind: "bind" },
    { source: "/usr/share/fonts", target: "/usr/share/fonts", readOnly: true, kind: "bind" },
    { source: "/etc/fonts", target: "/etc/fonts", readOnly: true, kind: "bind" },
    { source: workspace, target: workspace, readOnly: false, kind: "bind" },
  ];
  const specialMounts = [
    { kind: "tmpfs", target: "/dev" },
    { kind: "tmpfs", target: "/tmp" },
    { kind: "proc", target: "/proc" },
    { kind: "sysfs", target: "/sys" },
  ];
  // Safe device nodes bind-mounted individually (mknod is not available
  // inside a user namespace); the workspace tmpfs gives Chrome its /tmp.
  const devices = [
    "/dev/null",
    "/dev/zero",
    "/dev/full",
    "/dev/random",
    "/dev/urandom",
    "/dev/tty",
  ];
  const syntheticFiles = [
    { path: "/etc/passwd", content: MASK_PASSWD },
    { path: "/etc/group", content: MASK_GROUP },
    { path: "/etc/shadow", content: "" },
    { path: "/etc/gshadow", content: "" },
  ];
  for (const mount of mounts) {
    for (const denied of CREDENTIAL_PATHS) {
      if (isUnder(resolve(mount.source), denied) || isUnder(denied, resolve(mount.source)))
        throw new RootfsError(
          "rootfs_invalid",
          `allowlisted mount ${mount.source} overlaps credential path ${denied}`,
        );
    }
  }
  const home = process.env.HOME;
  if (home) {
    for (const mount of mounts) {
      if (isUnder(resolve(mount.source), resolve(home)) && resolve(mount.source) !== workspace)
        throw new RootfsError(
          "rootfs_invalid",
          `allowlisted mount ${mount.source} overlaps the operator home directory`,
        );
    }
  }
  return {
    rootfsDir,
    workspace,
    workDir: work,
    chromeBin: chrome,
    chromeInstallDir: chromeDir,
    mounts,
    specialMounts,
    devices,
    syntheticFiles,
  };
}

async function bindMount(run, source, target, readOnly) {
  await mkdir(dirname(target), { recursive: true });
  await run("mount", ["--bind", source, target]);
  if (readOnly) await run("mount", ["-o", "remount,ro,bind", target]);
}

// Apply a plan: build the rootfs, then chroot into it. `run` executes host
// commands (injectable for tests); `chroot`/`chdir` default to the process
// builtins. Any failure before the chroot throws and the agent aborts
// before Chrome is launched or any document rendered.
export async function applyMinimalRootfs(
  plan,
  { run, chroot = process.chroot?.bind(process), chdir = process.chdir.bind(process) } = {},
) {
  if (typeof chroot !== "function")
    throw new RootfsError("rootfs_unavailable", "process.chroot is unavailable on this platform");
  const { rootfsDir } = plan;
  await mkdir(rootfsDir, { recursive: true });
  const target = (path) => join(rootfsDir, path);
  for (const mount of plan.mounts) {
    await mkdir(target(mount.target), { recursive: true });
    await bindMount(run, mount.source, target(mount.target), mount.readOnly);
  }
  for (const special of plan.specialMounts) {
    await mkdir(target(special.target), { recursive: true });
    await run("mount", ["-t", special.kind, special.kind, target(special.target)]);
  }
  for (const device of plan.devices) {
    await writeFile(target(device), "");
    await run("mount", ["--bind", device, target(device)]);
  }
  for (const file of plan.syntheticFiles) {
    await mkdir(dirname(target(file.path)), { recursive: true });
    await writeFile(target(file.path), file.content, { mode: 0o644 });
  }
  chdir(rootfsDir);
  chroot(".");
  chdir("/");
  return { rootfsDir, mode: "chroot" };
}

// Deterministic sentinel check, run after the chroot: the sentinel must not
// exist inside the new root (ENOENT). A sentinel inside the workspace would
// be visible by design, so that is a configuration error, not a pass.
export async function checkSentinel(sentinelPath, workspaceDir) {
  if (typeof sentinelPath !== "string" || !sentinelPath)
    throw new RootfsError("sentinel_missing", "no sentinel path was supplied");
  const workspace = resolve(workspaceDir);
  const sentinel = resolve(sentinelPath);
  if (isUnder(sentinel, workspace))
    throw new RootfsError(
      "sentinel_invalid",
      "the sentinel must live outside the benchmark workspace",
    );
  const info = await stat(sentinel).catch((error) =>
    error?.code === "ENOENT" ? null : Promise.reject(error),
  );
  if (info !== null)
    throw new RootfsError(
      "sentinel_visible",
      "the host-only sentinel is visible inside the namespace; isolation failed",
    );
  return { check: "sentinel", status: "pass" };
}

export async function readSentinelHostSide(sentinelPath) {
  return readFile(sentinelPath, "utf8");
}
