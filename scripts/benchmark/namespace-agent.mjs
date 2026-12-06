// Namespace agent: runs INSIDE the user + network + mount + pid namespace
// as inner-root. It waits for the go-signal on stdin, then performs the
// isolation preflight (loopback, route table, egress canaries), builds a
// minimal allowlisted filesystem (rootfs.mjs), and re-execs itself inside
// that filesystem with the `chroot(1)` command (`--inside`), where it
// verifies the host-only sentinel is absent, launches sandboxed Chromium
// as uid 1000, and renders each viewport with the CDP harness. Any failed
// prerequisite aborts BEFORE the document is served or rendered. The agent
// never logs document content, prompts, URLs with content or secrets —
// only check names, statuses and bounded counts.
//
// Why two phases: `process.chroot` does not exist in modern Node
// (undefined on Node 22/24), so the agent cannot chroot itself. The outer
// phase (before the chroot) does the preflight and builds the rootfs; the
// inner phase (after `chroot(1)`, flagged --inside) does the sentinel check
// and the rendering. The outer phase passes its preflight checks to the
// inner phase through the job file, so the result file carries the full
// isolation record. The inner agent's first act is the sentinel check,
// which proves the chroot happened before Chrome is launched.
//
// Invoked as: node namespace-agent.mjs <jobFile> <resultFile>
// The job file is JSON; the result file is JSON written before exit.
// The inner phase is invoked as: node namespace-agent.mjs <jobFile>
// <resultFile> --inside (only ever by the outer phase, inside the chroot).
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import { chmod, chown, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { launchChrome, connectToPage, killProcessTree } from "./cdp.mjs";
import { MEASURE_SOURCE } from "./measure.mjs";
import { CONTENT_CSP } from "../../public/design.js";
import { CHROME_UID } from "./namespace.mjs";
import {
  buildMinimalRootfs,
  checkSentinel,
  chrootArgv,
  planMinimalRootfs,
  scrubEnvironment,
} from "./rootfs.mjs";

const execFileAsync = promisify(execFile);
const CANARY_TIMEOUT_MS = 5000;

class AgentError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function waitForGo() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    if (Buffer.concat(chunks).toString().includes("go")) return;
  }
  throw new AgentError("no_go_signal", "namespace agent received no go-signal on stdin");
}

async function run(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 10000 });
    return stdout;
  } catch (error) {
    throw new AgentError(
      "command_failed",
      `${command} ${args.join(" ")} failed: ${error.message.slice(0, 200)}`,
    );
  }
}

async function loopbackUp() {
  try {
    await run("ip", ["link", "set", "lo", "up"]);
  } catch {
    try {
      await run("ifconfig", ["lo", "up"]);
    } catch {
      throw new AgentError("loopback", "could not bring loopback up (no ip/ifconfig)");
    }
  }
  const flags = await readFile("/sys/class/net/lo/flags", "utf8").catch(() => null);
  if (flags === null || (parseInt(flags.trim(), 16) & 0x1) === 0)
    throw new AgentError("loopback", "loopback is not UP after bringing it up");
  return { check: "loopback", status: "pass" };
}

async function checkRoutes() {
  const routeTable = await readFile("/proc/self/net/route", "utf8");
  const lines = routeTable.trim().split("\n").slice(1);
  for (const line of lines) {
    const fields = line.split(/\s+/);
    if (fields[1] === "00000000")
      throw new AgentError("routes", `default route present via ${fields[0]}`);
  }
  const dev = await readFile("/proc/net/dev", "utf8");
  const interfaces = dev
    .split("\n")
    .slice(2)
    .map((line) => line.split(":")[0].trim())
    .filter(Boolean);
  if (interfaces.some((name) => name !== "lo"))
    throw new AgentError("routes", `non-loopback interface present: ${interfaces.join(",")}`);
  return { check: "routes", status: "pass", interfaces };
}

async function fetchMustFail(url, label) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CANARY_TIMEOUT_MS);
  try {
    await fetch(url, { signal: controller.signal });
    throw new AgentError("egress", `${label} unexpectedly succeeded: ${url}`);
  } catch (error) {
    if (error instanceof AgentError) throw error;
    return { check: label, status: "pass" };
  } finally {
    clearTimeout(timer);
  }
}

async function checkCanaries(sinkUrl) {
  const checks = [];
  checks.push(await fetchMustFail("https://example.com/", "external-canary"));
  checks.push(await fetchMustFail("http://93.184.216.34/", "external-ip-canary"));
  checks.push(await fetchMustFail("http://10.255.255.1/", "private-canary-10"));
  checks.push(await fetchMustFail("http://192.168.0.1/", "private-canary-192"));
  checks.push(await fetchMustFail("http://172.16.0.1/", "private-canary-172"));
  if (sinkUrl) checks.push(await fetchMustFail(sinkUrl, "sink-canary"));
  return checks;
}

async function canSetChromeUid() {
  if (process.getuid() !== 0)
    throw new AgentError("chrome_uid", `namespace agent is not root (uid ${process.getuid()})`);
  const probe = spawn("true", [], { uid: CHROME_UID, gid: CHROME_UID });
  const ok = await new Promise((resolve) => {
    probe.on("error", () => resolve(false));
    probe.on("exit", (code) => resolve(code === 0));
  });
  if (!ok)
    throw new AgentError(
      "chrome_uid",
      `cannot run a process as uid ${CHROME_UID}; uid mapping missing`,
    );
  return { check: "chrome_uid", status: "pass" };
}

// The agent modules the inner phase needs, staged into the workspace so
// the inner agent can import them from inside the chroot. The layout
// mirrors the repository's relative structure (scripts/benchmark/ +
// public/) so the inner agent's relative imports resolve unchanged.
const AGENT_FILES = Object.freeze([
  "namespace-agent.mjs",
  "cdp.mjs",
  "measure.mjs",
  "namespace.mjs",
  "rootfs.mjs",
]);

// Stage the agent's own code into the workspace (read-only for the inner
// agent's purposes; the workspace is bind-mounted into the new root).
// Returns the staged agent script path, identical inside and outside the
// chroot because the workspace is mounted at the same path.
async function stageAgentCode({ workDir }) {
  const agentDir = dirname(fileURLToPath(import.meta.url));
  const repoDir = dirname(dirname(agentDir));
  const stagedRoot = join(workDir, "agent");
  const stagedBenchmark = join(stagedRoot, "scripts", "benchmark");
  const stagedPublic = join(stagedRoot, "public");
  await mkdir(stagedBenchmark, { recursive: true });
  await mkdir(stagedPublic, { recursive: true });
  for (const file of AGENT_FILES) {
    const content = await readFile(join(agentDir, file), "utf8");
    await writeFile(join(stagedBenchmark, file), content, { mode: 0o600 });
  }
  const design = await readFile(join(repoDir, "public", "design.js"), "utf8");
  await writeFile(join(stagedPublic, "design.js"), design, { mode: 0o600 });
  return join(stagedBenchmark, "namespace-agent.mjs");
}

// Build the minimal allowlisted filesystem (rootfs.mjs) and stage the
// agent code into it. Returns the rootfs directory, the Node binary path
// (bind-mounted into the rootfs) and the staged agent script. The caller
// re-execs the staged agent inside the new root with `chroot(1)`.
async function enterMinimalRootfs({ chromeBin, chromeInstallDir, workspaceDir, workDir }) {
  const nodeBin = await realpath(process.execPath);
  const plan = planMinimalRootfs({
    chromeBin,
    chromeInstallDir,
    workspaceDir,
    workDir,
    nodeBin,
  });
  const applied = await buildMinimalRootfs(plan, { run });
  const stagedAgent = await stageAgentCode({ workDir });
  return {
    check: "rootfs",
    status: "pass",
    mode: applied.mode,
    specialMounts: applied.specialMounts,
    rootfsDir: plan.rootfsDir,
    nodeBin,
    stagedAgent,
  };
}

// Re-exec the staged agent inside the new root with the `chroot(1)`
// command. Resolves with the inner agent's exit code. The inner agent
// writes the result file; the caller verifies it exists afterwards. The
// child is killed if the outer agent exits first (the harness also kills
// the whole process group on timeout).
async function runInsideChroot({ rootfsDir, nodeBin, stagedAgent, jobFile, resultFile, home }) {
  const argv = chrootArgv({
    rootfsDir,
    nodeBin,
    script: stagedAgent,
    args: [jobFile, resultFile, "--inside"],
  });
  const child = spawn(argv[0], argv.slice(1), {
    stdio: ["ignore", "pipe", "pipe"],
    env: scrubEnvironment(process.env, { home }),
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const code = await new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("exit", (exitCode) => resolve(exitCode ?? 1));
  });
  if (code !== 0)
    throw new AgentError(
      "chroot_agent_failed",
      `inner agent exited ${code}: ${stderr.slice(-500)}`,
    );
  return code;
}

function createFixtureServer(html, fixtureDir) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ method: req.method, url: req.url });
    try {
      if (req.url === "/document") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Content-Security-Policy", CONTENT_CSP);
        res.setHeader("Cache-Control", "no-store");
        res.end(html);
        return;
      }
      if (req.url?.startsWith("/fixtures/")) {
        const name = decodeURIComponent(req.url.slice("/fixtures/".length));
        if (name.includes("..") || name.includes("/")) {
          res.statusCode = 400;
          res.end();
          return;
        }
        const data = await readFile(`${fixtureDir}/${name}`);
        res.setHeader("Cache-Control", "no-store");
        res.end(data);
        return;
      }
      res.statusCode = 404;
      res.end();
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  return { server, requests };
}

async function evaluate(client, expression, timeoutMs = 10000) {
  const { result } = await client.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    timeoutMs,
  );
  if (result?.exceptionDetails) throw new Error(`evaluate failed: ${result.exceptionDetails.text}`);
  return result?.result?.value;
}

async function waitForLoad(client, timeoutMs) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off("Page.loadEventFired", onLoad);
      reject(new Error("page load timed out"));
    }, timeoutMs);
    const onLoad = () => {
      clearTimeout(timer);
      client.off("Page.loadEventFired", onLoad);
      resolve();
    };
    client.on("Page.loadEventFired", onLoad);
  });
}

async function renderViewport(client, { url, viewport, timeoutMs, serverRequests, sentinelPath }) {
  const start = Date.now();
  const consoleErrors = [];
  const network = [];
  const onLog = (params) => {
    if (params.entry?.level === "error")
      consoleErrors.push({
        source: params.entry.source,
        text: (params.entry.text ?? "").slice(0, 200),
      });
  };
  const onConsole = (params) => {
    if (params.type === "error")
      consoleErrors.push({
        source: "console",
        text: (params.args?.[0]?.value ?? "").toString().slice(0, 200),
      });
  };
  const onException = (params) => {
    consoleErrors.push({
      source: "exception",
      text: (params.exceptionDetails?.text ?? "").slice(0, 200),
    });
  };
  const onRequest = (params) => {
    network.push({ url: params.request?.url ?? "", blocked: false });
  };
  const onFailed = (params) => {
    network.push({ url: "", blocked: true, error: params.errorText ?? "" });
  };
  client.on("Log.entryAdded", onLog);
  client.on("Runtime.consoleAPICalled", onConsole);
  client.on("Runtime.exceptionThrown", onException);
  client.on("Network.requestWillBeSent", onRequest);
  client.on("Network.loadingFailed", onFailed);
  const detach = () => {
    client.off("Log.entryAdded", onLog);
    client.off("Runtime.consoleAPICalled", onConsole);
    client.off("Runtime.exceptionThrown", onException);
    client.off("Network.requestWillBeSent", onRequest);
    client.off("Network.loadingFailed", onFailed);
  };
  try {
    await client.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: viewport.width < 500,
    });
    const loadPromise = waitForLoad(client, timeoutMs);
    await client.send("Page.navigate", { url });
    await loadPromise;
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (Date.now() - start > timeoutMs) throw new Error("viewport timed out");
    const measurements = await evaluate(
      client,
      MEASURE_SOURCE,
      Math.max(5000, timeoutMs - (Date.now() - start)),
    );
    // Sentinel probe: the host-only sentinel must be unreachable from the
    // audited document. A fetch of it must reject; a resolve proves the
    // isolation failed. Deterministic — no timed navigation, no body text.
    const sentinelFetch = await evaluate(
      client,
      `fetch(${JSON.stringify(`file://${sentinelPath}`)}).then(() => 'resolved').catch(() => 'rejected')`,
      5000,
    );
    const { data } = await client.send(
      "Page.captureScreenshot",
      { format: "png", captureBeyondViewport: false },
      15000,
    );
    return {
      viewport: viewport.name,
      width: viewport.width,
      height: viewport.height,
      durationMs: Date.now() - start,
      measurements,
      consoleErrors: consoleErrors.slice(0, 20),
      network: network.slice(0, 50),
      sentinelFetch,
      screenshotBase64: data,
      serverRequests: serverRequests.slice(),
    };
  } finally {
    detach();
  }
}

async function main() {
  const [jobFile, resultFile, ...flags] = process.argv.slice(2);
  const inside = flags.includes("--inside");
  const result = { isolation: [], viewports: [], error: null };
  const writeResult = async () => {
    await writeFile(resultFile, JSON.stringify(result, null, 2));
  };
  try {
    const job = JSON.parse(await readFile(jobFile, "utf8"));
    if (inside) {
      // Inner phase: already inside the chroot (re-exec'd by the outer
      // phase). The preflight checks were recorded in the job file; the
      // first act here is the sentinel check, which proves the chroot
      // happened before Chrome is launched or any document rendered.
      result.isolation = job.isolation ?? [];
      const html = await readFile(job.htmlPath, "utf8");
      result.sourceHash = createHash("sha256").update(html, "utf8").digest("hex");
      const workDir = job.workDir;
      await mkdir(workDir, { recursive: true });
      // The rootfs entry is already in job.isolation (recorded by the outer
      // phase, with the special-mount status); the sentinel check below is
      // the proof the chroot happened.
      result.isolation.push(await checkSentinel(job.sentinelPath, job.workspaceDir));
      await renderAll({ job, html, result });
      await writeResult();
      return;
    }
    // Outer phase: preflight, then build the rootfs and re-exec inside it.
    await waitForGo();
    const html = await readFile(job.htmlPath, "utf8");
    result.sourceHash = createHash("sha256").update(html, "utf8").digest("hex");
    const workDir = job.workDir;
    await mkdir(workDir, { recursive: true });
    result.isolation.push(await loopbackUp());
    result.isolation.push(await checkRoutes());
    result.isolation.push(...(await checkCanaries(job.sinkUrl)));
    result.isolation.push(await canSetChromeUid());
    // Isolation is proven before any document is rendered: build the
    // minimal allowlisted filesystem, pass the preflight checks to the
    // inner phase through the job file, and re-exec inside the new root.
    const entered = await enterMinimalRootfs({
      chromeBin: job.chromeBin,
      chromeInstallDir: job.chromeInstallDir,
      workspaceDir: job.workspaceDir,
      workDir,
    });
    result.isolation.push({
      check: entered.check,
      status: entered.status,
      mode: entered.mode,
      specialMounts: entered.specialMounts,
    });
    job.isolation = result.isolation;
    await writeFile(jobFile, JSON.stringify(job));
    await runInsideChroot({
      rootfsDir: entered.rootfsDir,
      nodeBin: entered.nodeBin,
      stagedAgent: entered.stagedAgent,
      jobFile,
      resultFile,
      home: workDir,
    });
    // The inner agent wrote the result file (success or failure). Verify
    // it exists; if it does not, the inner agent died before writing —
    // fail closed here so the harness never hangs on a missing result.
    const inner = await readFile(resultFile, "utf8").catch(() => null);
    if (!inner) throw new AgentError("agent_failed", "inner agent exited without writing a result");
    const parsed = JSON.parse(inner);
    if (parsed.error) process.exitCode = 1;
  } catch (error) {
    result.error = {
      code: error?.code ?? "agent_failed",
      message: String(error?.message ?? error).slice(0, 500),
    };
    // Do not overwrite a result the inner agent already wrote (it carries
    // the detailed error); only write when no result exists yet.
    const existing = await readFile(resultFile, "utf8").catch(() => null);
    if (!existing) await writeResult().catch(() => {});
    process.exitCode = 1;
  }
}

// Render every viewport with the CDP harness (inner phase only). The
// fixture server serves the document on loopback; Chrome runs as uid 1000.
async function renderAll({ job, html, result }) {
  const workDir = job.workDir;
  const profileDir = `${workDir}/profile`;
  await mkdir(profileDir, { recursive: true });
  await chown(profileDir, CHROME_UID, CHROME_UID);
  await chmod(profileDir, 0o700);
  const chromeHome = `${workDir}/chrome-home`;
  await mkdir(chromeHome, { recursive: true });
  await chmod(chromeHome, 0o700);
  const { server, requests } = createFixtureServer(html, job.fixtureDir ?? `${workDir}/fixtures`);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const documentUrl = `http://127.0.0.1:${port}/document`;
  let chrome = null;
  let client = null;
  try {
    const launched = await launchChrome({
      chromeBin: job.chromeBin,
      userDataDir: profileDir,
      uid: CHROME_UID,
      gid: CHROME_UID,
      timeoutMs: job.chromeLaunchTimeoutMs ?? 30000,
      env: scrubEnvironment(process.env, { home: chromeHome }),
    });
    chrome = launched.proc;
    result.isolation.push({ check: "sandboxed_launch", status: "pass" });
    client = await connectToPage(launched.port);
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Log.enable");
    await client.send("Network.enable");
    for (const viewport of job.viewports) {
      const rendered = await renderViewport(client, {
        url: documentUrl,
        viewport,
        timeoutMs: job.timeoutMsPerViewport ?? 30000,
        serverRequests: requests,
        sentinelPath: job.sentinelPath,
      });
      const screenshotPath = `${job.outputDir}/${viewport.name}.png`;
      await mkdir(job.outputDir, { recursive: true });
      await writeFile(screenshotPath, Buffer.from(rendered.screenshotBase64, "base64"));
      delete rendered.screenshotBase64;
      rendered.screenshotPath = screenshotPath;
      result.viewports.push(rendered);
    }
  } finally {
    client?.close();
    if (chrome) killProcessTree(chrome);
    server.close();
  }
  result.isolation.push({ check: "sink", status: "pending-outer-verification" });
}

main();
