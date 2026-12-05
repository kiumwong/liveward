// Minimal Chrome DevTools Protocol client over Node's built-in WebSocket.
// No new dependencies. Used ONLY by the offline audit harness to render
// repaired HTML inside the isolated namespace.
//
// The harness NEVER launches Chrome with --no-sandbox (or any
// sandbox-disabling flag) for captured documents. assertSandboxedArgs()
// enforces that; a violation is a hard error, not a fallback.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const FORBIDDEN_CHROME_FLAGS = Object.freeze([
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-namespace-sandbox",
  "--disable-gpu-sandbox",
  "--allow-no-sandbox-job",
  "--no-zygote",
  "--single-process",
]);

export function assertSandboxedArgs(args) {
  for (const arg of args) {
    const flag = arg.split("=")[0];
    if (FORBIDDEN_CHROME_FLAGS.includes(flag))
      throw new Error(`refusing to launch Chrome with sandbox-disabling flag ${flag}`);
  }
}

async function isElfBinary(path) {
  try {
    const file = await readFile(path);
    return (
      file.length >= 4 &&
      file[0] === 0x7f &&
      file[1] === 0x45 &&
      file[2] === 0x4c &&
      file[3] === 0x46
    );
  } catch {
    return false;
  }
}

async function findElf(candidates) {
  for (const candidate of candidates) {
    if (candidate && (await isElfBinary(candidate))) return candidate;
  }
  return null;
}

// Resolve the configured Chrome path to the real browser binary. The
// system `google-chrome` is a launcher script; the harness must run the
// actual binary (so the rootfs allowlist can bind-mount its install
// directory) and must fail closed with a deterministic error when no real
// binary exists, instead of timing out on a spawn that can never succeed.
//
// `options.allowFallbacks` (default true) controls the host fallbacks: the
// hardcoded install paths (/opt/google/chrome, /usr/lib/chromium*) and the
// PATH search. Production keeps the fallbacks (CI runners preinstall
// google-chrome). Tests that assert "missing binary" MUST pass
// `{ allowFallbacks: false, searchPath: <controlled dir> }`, so a host
// Chrome can never satisfy the negative case — the old default made the
// negative tests resolve to the CI runner's Chrome and fail. `searchPath`
// overrides process.env.PATH for the PATH search (default: the real PATH).
export async function resolveChromeBinary(
  chromeBin,
  { allowFallbacks = true, searchPath = process.env.PATH } = {},
) {
  const given = typeof chromeBin === "string" && chromeBin ? chromeBin : "google-chrome";
  const candidates = [];
  if (given.includes("/")) {
    candidates.push(resolve(given));
    const dir = dirname(resolve(given));
    candidates.push(join(dir, "chrome"));
    candidates.push(join(dir, "chrome-headless-shell"));
  } else if (allowFallbacks) {
    const pathDirs = (searchPath ?? "/usr/bin:/bin").split(":");
    for (const dir of pathDirs) {
      candidates.push(join(dir, given));
      candidates.push(join(dir, "chrome"));
      candidates.push(join(dir, "chrome-headless-shell"));
    }
  }
  if (allowFallbacks) {
    candidates.push("/opt/google/chrome/chrome");
    candidates.push("/usr/lib/chromium/chrome");
    candidates.push("/usr/lib/chromium-browser/chrome");
  }
  const resolved = await findElf(candidates);
  if (resolved) return resolved;
  throw new Error(
    `Chrome binary not found for ${given}; set CHROME_BIN to the real browser binary`,
  );
}

export function chromeInstallDir(chromeBin) {
  return dirname(chromeBin);
}

export const BASE_CHROME_ARGS = Object.freeze([
  "--headless=new",
  "--no-first-run",
  "--disable-gpu",
  "--disable-background-networking",
  "--disable-extensions",
  "--disable-sync",
  "--disable-translate",
  "--mute-audio",
  "--disable-dev-shm-usage",
  "--no-default-browser-check",
  "--hide-scrollbars",
  "--force-device-scale-factor=1",
  "--force-prefers-reduced-motion",
  "--disable-features=Translate,AutofillServerCommunication",
]);

async function waitForFile(path, timeoutMs, isCancelled = () => false) {
  const start = Date.now();
  for (;;) {
    try {
      return await readFile(path, "utf8");
    } catch {
      if (isCancelled()) throw new Error(`cancelled waiting for ${path}`);
      if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${path}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// Launch sandboxed Chrome and wait for its DevTools port. `uid`/`gid` let
// the namespace agent drop privileges for the browser process (the agent
// itself runs as inner-root so it can bring loopback up). `env` is the
// child environment (the namespace agent passes a scrubbed one). A spawn
// failure (missing binary, bad uid) or a fast exit rejects immediately with
// a deterministic error instead of waiting out the port timeout, so the
// unavailable-Chromium path is fast and deterministic in every environment.
// Returns the child process and the DevTools HTTP port.
export async function launchChrome({
  chromeBin,
  userDataDir,
  uid,
  gid,
  extraArgs = [],
  env,
  timeoutMs = 30000,
} = {}) {
  const args = [
    ...BASE_CHROME_ARGS,
    `--user-data-dir=${userDataDir}`,
    "--remote-debugging-port=0",
    ...extraArgs,
  ];
  assertSandboxedArgs(args);
  const proc = spawn(chromeBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    uid,
    gid,
    detached: true,
    ...(env ? { env } : {}),
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  let cancelled = false;
  let onError;
  let onExit;
  const spawnFailure = new Promise((_, reject) => {
    onError = (error) => {
      cancelled = true;
      reject(new Error(`Chrome failed to start: ${error.message}`));
    };
    onExit = (code) => {
      cancelled = true;
      reject(
        new Error(`Chrome exited ${code} before starting a DevTools port: ${stderr.slice(-500)}`),
      );
    };
    proc.on("error", onError);
    proc.on("exit", onExit);
  });
  let portText;
  try {
    portText = await Promise.race([
      waitForFile(`${userDataDir}/DevToolsActivePort`, timeoutMs, () => cancelled),
      spawnFailure,
    ]);
  } catch (error) {
    cancelled = true;
    killProcessTree(proc);
    throw new Error(`Chrome did not start a DevTools port: ${error.message} ${stderr.slice(-500)}`);
  } finally {
    proc.off("error", onError);
    proc.off("exit", onExit);
  }
  const port = Number(portText.split("\n")[0]);
  if (!Number.isInteger(port) || port <= 0) {
    killProcessTree(proc);
    throw new Error(`Chrome reported an invalid DevTools port: ${portText}`);
  }
  return { proc, port, stderr: () => stderr };
}

export function killProcessTree(proc) {
  if (!proc || proc.killed) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }, 2000).unref();
}

export class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener("message", (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data.id !== undefined && this.pending.has(data.id)) {
        const { resolve, reject } = this.pending.get(data.id);
        this.pending.delete(data.id);
        if (data.error) reject(new Error(`CDP ${data.error.message} (${data.error.code})`));
        else resolve(data.result);
      } else if (data.method) {
        for (const fn of this.listeners.get(data.method) ?? []) fn(data.params ?? {});
        for (const fn of this.listeners.get("*") ?? []) fn(data.method, data.params ?? {});
      }
    });
  }

  static async connect(wsUrl, timeoutMs = 15000) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket timed out")), timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", (event) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${event.message ?? "unknown"}`));
      });
    });
    return new CdpClient(socket);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  off(method, fn) {
    const list = this.listeners.get(method);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index !== -1) list.splice(index, 1);
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      /* already closed */
    }
    for (const { reject } of this.pending.values()) reject(new Error("CDP client closed"));
    this.pending.clear();
  }
}

// Connect to the first page target exposed by a DevTools HTTP endpoint.
export async function connectToPage(port, timeoutMs = 15000) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`DevTools target list failed: HTTP ${res.status}`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === "page");
  if (!page?.webSocketDebuggerUrl) throw new Error("no page target exposed by DevTools");
  return CdpClient.connect(page.webSocketDebuggerUrl, timeoutMs);
}
