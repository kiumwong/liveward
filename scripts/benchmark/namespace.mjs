// Namespace launcher for the offline audit harness.
//
// The harness renders untrusted documents in a sandboxed Chromium process
// inside an OS user + network + mount namespace. The browser itself must run
// as a NON-root uid (Chrome refuses to run sandboxed as root), so the
// namespace needs TWO mapped uids: inner 0 (the agent, which brings loopback
// up and masks sensitive paths) and inner 1000 (the browser). Three
// strategies provide that mapping, tried in order; the first that works is
// recorded, and if none works the launcher reports the prerequisite failure
// so the harness blocks instead of weakening the isolation:
//
//   A. Direct map (real root): unshare --map-users=0:0:1001
//      --map-groups=0:0:1001 — one contiguous range mapping inner 0..1000
//      to outer 0..1000; root writes uid_map directly.
//   B. Parent-written map (root inside a user namespace, e.g. a rootless
//      container): spawn `unshare --user --net --mount` unmapped, the parent
//      writes uid_map/gid_map for the child, then sends the go-signal.
//   C. Subuid map (unprivileged user with /etc/subuid entries, e.g. GitHub
//      Actions): unshare --map-users with outer uids taken from the user's
//      subuid range.
//
// The agent (namespace-agent.mjs) waits on stdin for the go-signal before
// doing anything, so strategy B has no race.
import { spawn } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { scrubEnvironment } from "./rootfs.mjs";

// The kernel rejects multi-extent uid/gid maps (multiple lines) from a
// writer that is not privileged in the initial user namespace; a single
// contiguous range is accepted. So every strategy maps inner 0..1000 to one
// contiguous outer range, giving the agent inner-root and the browser inner
// uid 1000 from a single extent.
export const AGENT_UID = 0;
export const CHROME_UID = 1000;
const UID_RANGE = CHROME_UID + 1;

// Environment findings (verified 2026-12-04 in a nested-userns dev sandbox;
// see docs/V0.5.1-harness.md): a uid/gid map written by the PARENT process
// changes the child's uid to 0 but does NOT grant it any capabilities
// (capsh shows "Current: =", bounding set full) — not even after a re-exec —
// so `ip link set lo up` and bind-mounts fail with EPERM and the agent fails
// closed at the loopback check, by design. Capabilities are only granted
// when the map is written by the process itself (unshare --map-root-user,
// single uid only) or via newuidmap (strategy A), which needs /etc/subuid
// entries. Strategy A is therefore the primary path and the full isolated
// run is proven by CI (GitHub Actions, subuid configured), not in a sandbox
// that lacks subuid entries.

export class NamespaceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "NamespaceError";
    this.code = code;
  }
}

// Map arguments for one contiguous inner range 0..1000 onto the given
// outer start. util-linux >= 2.39 uses the colon form inner:outer:count;
// the legacy comma form is parsed as outer,inner,count, so strategy C
// used to ask newuidmap to map inner 165536.. onto outer 0.. — which it
// correctly refused (LW70-CI-03, exact-head CI run 47811287532).
export function uidMapArgs(outerStart) {
  return [`--map-users=0:${outerStart}:${UID_RANGE}`, `--map-groups=0:${outerStart}:${UID_RANGE}`];
}

function subuidRange() {
  return readFile("/etc/subuid", "utf8")
    .then((text) => {
      const user = process.env.USER || process.env.LOGNAME || "";
      for (const line of text.split("\n")) {
        const [name, start, count] = line.split(":");
        if (name === user || name === String(process.getuid())) {
          return { start: Number(start), count: Number(count) };
        }
      }
      return null;
    })
    .catch(() => null);
}

async function writeProcFile(pid, name, content) {
  await writeFile(`/proc/${pid}/${name}`, content, "utf8");
}

// Strategy B: write the child's uid/gid maps from the parent. The parent
// must hold CAP_SETUID in its own user namespace (true for root, including
// root inside a container user namespace).
async function parentWriteMaps(pid) {
  await writeProcFile(pid, "setgroups", "deny");
  await writeProcFile(pid, "uid_map", `0 0 ${UID_RANGE}\n`);
  await writeProcFile(pid, "gid_map", `0 0 ${UID_RANGE}\n`);
}

// Launcher selection (LW70-CI-06/08/09). The benchmark-isolation CI job
// grants AppArmor `userns` to one root-owned copy of unshare at a
// dedicated path and names it via LIVEWARD_UNSHARE; spawning "unshare"
// via PATH would run the unprofiled stock binary (the child's scrubbed
// PATH pins /usr/bin first), so an env-supplied path is spawned
// directly — but only after strict validation, because an env-controlled
// binary path is new attack surface. Unset means stock PATH discovery
// (local runs). Set-but-invalid is capability_unavailable, never a
// silent fallback to PATH: falling back would run unprofiled and report
// a misleading capability result. Read once per process.
export async function resolveUnshareLauncher(env = process.env, statFn = lstat) {
  const configured = env.LIVEWARD_UNSHARE;
  if (configured === undefined) return "unshare";
  const reject = (detail) => {
    throw new NamespaceError(
      "capability_unavailable",
      `LIVEWARD_UNSHARE rejected (${detail}): ${JSON.stringify(configured)}`,
    );
  };
  if (typeof configured !== "string" || !isAbsolute(configured)) {
    reject("not an absolute path");
  }
  let stats;
  try {
    stats = await statFn(configured);
  } catch {
    reject("cannot stat");
  }
  if (stats.isSymbolicLink()) reject("symlink");
  if (!stats.isFile()) reject("not a regular file");
  if (stats.uid !== 0) reject("not root-owned");
  if (stats.mode & 0o022) reject("group/other-writable");
  if (!(stats.mode & 0o100)) reject("not owner-executable");
  return configured;
}

let launcherPromise = null;
function unshareLauncher() {
  launcherPromise ??= resolveUnshareLauncher();
  return launcherPromise;
}

function spawnAgent(launcher, agentPath, jobFile, resultFile, unshareArgs, home) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      launcher,
      [...unshareArgs, process.execPath, agentPath, jobFile, resultFile],
      {
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        // Credential-free child environment: the agent inherits only the
        // allowlisted names, so no host credential can leak into the
        // namespace (finding 3).
        env: scrubEnvironment(process.env, { home }),
      },
    );
    let stderr = "";
    let settled = false;
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(new NamespaceError("spawn_failed", error.message));
      }
    });
    child.on("exit", (code) => {
      if (!settled && code !== 0 && code !== null) {
        settled = true;
        reject(
          new NamespaceError("agent_exit", `namespace agent exited ${code}: ${stderr.slice(-500)}`),
        );
      }
    });
    // Give unshare a short window to fail fast (bad map, missing binary).
    // If the child is still alive after the window, the namespace is up.
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ child, stderr: () => stderr });
      }
    }, 500).unref();
  });
}

function sendGo(child) {
  return new Promise((resolve, reject) => {
    child.stdin.write("go\n", (error) => {
      if (error) reject(new NamespaceError("spawn_failed", `go-signal failed: ${error.message}`));
      else resolve();
    });
  });
}

// Launch the namespace agent for a job. Returns { child, mode } where mode
// is the strategy that succeeded ("direct-map", "parent-map" or "subuid").
// The caller owns the child process (wait for the result file, enforce the
// timeout, kill the tree on failure). `home` is the scratch HOME for the
// agent's scrubbed environment (a directory inside the run work directory).
// --pid --fork gives the agent its own pid namespace, which the user
// namespace owns: mounting a fresh /proc inside the rootfs requires a pid
// namespace owned by the mounting user namespace (without it the proc
// mount fails EPERM on any kernel). The agent becomes PID 1 in its pid
// namespace; it is still in the launcher's process group, so
// killNamespaceTree reaches it.
export async function launchNamespaceAgent({ agentPath, jobFile, resultFile, home }) {
  const launcher = await unshareLauncher();
  const baseArgs = ["--user", "--net", "--mount", "--pid", "--fork"];
  const errors = [];

  // One strategy attempt. Any failure after a successful spawn (map
  // write, go-signal) terminates and reaps the child tree before the
  // error propagates, so no live agent survives into a fallback
  // (LW70-SEC-06).
  async function attempt(mode, unshareArgs, prepare) {
    let child = null;
    try {
      ({ child } = await spawnAgent(launcher, agentPath, jobFile, resultFile, unshareArgs, home));
      if (prepare) await prepare(child);
      await sendGo(child);
      return { child, mode };
    } catch (error) {
      if (child) {
        try {
          await terminateAndReap(child);
        } catch (cleanupError) {
          // LW70-CI-07: unconfirmed cleanup stops the run. Trying
          // another strategy beside a possibly-live agent would break
          // the stop-before-fallback boundary.
          throw new NamespaceError(
            "cleanup_unconfirmed",
            `${mode} failed (${error.message}) and cleanup could not confirm child exit: ${cleanupError.message}`,
          );
        }
      }
      errors.push(`${mode}: ${error.message}`);
      return null;
    }
  }

  // Strategy A: direct multi-uid map (real root).
  const direct = await attempt("direct-map", [...baseArgs, ...uidMapArgs(0)]);
  if (direct) return direct;

  // Strategy B: parent-written map (root inside a user namespace).
  const parent = await attempt("parent-map", baseArgs, (child) => parentWriteMaps(child.pid));
  if (parent) return parent;

  // Strategy C: subuid map (unprivileged user with /etc/subuid entries).
  // The whole inner range maps to one contiguous outer range starting at
  // the user's subuid allocation.
  try {
    const range = await subuidRange();
    if (!range) throw new Error("no subuid range for the current user");
    if (range.count < UID_RANGE) throw new Error("subuid range too small");
    const subuid = await attempt("subuid", [...baseArgs, ...uidMapArgs(range.start)]);
    if (subuid) return subuid;
  } catch (error) {
    if (error instanceof NamespaceError && error.code === "cleanup_unconfirmed") throw error;
    errors.push(`subuid: ${error.message}`);
  }

  throw new NamespaceError(
    "namespace_unavailable",
    `could not create a user+network+mount namespace with a mapped browser uid. ${errors.join("; ")}`,
  );
}

export function killNamespaceTree(child) {
  if (!child || child.killed) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }, 2000).unref();
}

// Terminate a failed strategy's child tree and wait until the child is
// reaped (exit observed) before any fallback strategy runs (LW70-SEC-06).
// SIGTERM to the process group first, SIGKILL after a grace period;
// resolves only on observed exit (or an already-exited child). If exit
// is still unobserved after SIGKILL, REJECTS with cleanup_unconfirmed
// (LW70-CI-07): resolving on a timer would permit another strategy
// beside a possibly-live agent, which is exactly the fail-open shape
// Dot flagged. The caller stops the run on that rejection.
export function terminateAndReap(child, graceMs = 2000, killWaitMs = 1000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    child.once("exit", finish);
    killNamespaceTree(child);
    setTimeout(() => {
      if (done) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
      setTimeout(() => {
        if (!done) {
          done = true;
          reject(
            new NamespaceError(
              "cleanup_unconfirmed",
              `child pid ${child.pid} exit not observed after SIGTERM+SIGKILL; refusing fallback`,
            ),
          );
        }
      }, killWaitMs);
      // Neither timer is unref'd: cleanup confirmation must keep the
      // process alive until exit is observed or rejection fires.
    }, graceMs);
  });
}
