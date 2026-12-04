// Minimal Chrome DevTools Protocol client over Node's built-in WebSocket.
// No new dependencies. Used ONLY by the offline audit harness to render
// repaired HTML inside the isolated namespace.
//
// The harness NEVER launches Chrome with --no-sandbox (or any
// sandbox-disabling flag) for captured documents. assertSandboxedArgs()
// enforces that; a violation is a hard error, not a fallback.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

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

async function waitForFile(path, timeoutMs) {
  const start = Date.now();
  for (;;) {
    try {
      return await readFile(path, "utf8");
    } catch {
      if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${path}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// Launch sandboxed Chrome and wait for its DevTools port. `uid`/`gid` let
// the namespace agent drop privileges for the browser process (the agent
// itself runs as inner-root so it can bring loopback up). Returns the child
// process and the DevTools HTTP port.
export async function launchChrome({
  chromeBin,
  userDataDir,
  uid,
  gid,
  extraArgs = [],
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
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const portText = await waitForFile(`${userDataDir}/DevToolsActivePort`, timeoutMs).catch(
    (error) => {
      killProcessTree(proc);
      throw new Error(
        `Chrome did not start a DevTools port: ${error.message} ${stderr.slice(-500)}`,
      );
    },
  );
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
