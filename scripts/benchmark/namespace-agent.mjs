// Namespace agent: runs INSIDE the user + network + mount namespace as
// inner-root. It waits for the go-signal on stdin, then performs the
// isolation preflight (loopback, sensitive-path masking, route table,
// egress canaries, sink), launches sandboxed Chromium as uid 1000, runs the
// file-access probe, serves the audited document from a local fixture
// server, and renders each viewport with the CDP harness. Any failed
// prerequisite aborts BEFORE the document is served or rendered. The agent
// never logs document content, prompts, URLs with content or secrets —
// only check names, statuses and bounded counts.
//
// Invoked as: node namespace-agent.mjs <jobFile> <resultFile>
// The job file is JSON; the result file is JSON written before exit.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import { chmod, chown, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { launchChrome, connectToPage, killProcessTree } from "./cdp.mjs";
import { MEASURE_SOURCE } from "./measure.mjs";
import { CONTENT_CSP } from "../../public/design.js";
import { CHROME_UID } from "./namespace.mjs";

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

const MASK_PASSWD =
  "root:x:0:0:root:/root:/bin/sh\nbenchmark:x:1000:1000:benchmark:/tmp:/usr/sbin/nologin\n";
const MASK_GROUP = "root:x:0:\nbenchmark:x:1000:\n";

async function maskSensitivePaths(homeDir, workDir) {
  const maskDir = `${workDir}/mask`;
  await mkdir(maskDir, { recursive: true });
  const emptyFile = `${maskDir}/empty-file`;
  const emptyDir = `${maskDir}/empty-dir`;
  await writeFile(emptyFile, "");
  await mkdir(emptyDir, { recursive: true });
  const passwdFile = `${maskDir}/passwd`;
  const groupFile = `${maskDir}/group`;
  await writeFile(passwdFile, MASK_PASSWD);
  await writeFile(groupFile, MASK_GROUP);
  // Masked with minimal name entries (root + the browser uid only) so name
  // resolution still works while no host user or credential data is visible.
  const targets = [
    { path: "/etc/passwd", source: passwdFile },
    { path: "/etc/group", source: groupFile },
    { path: "/etc/shadow", source: emptyFile },
    { path: "/etc/gshadow", source: emptyFile },
  ];
  for (const home of [homeDir, "/root"]) {
    if (!home) continue;
    for (const rel of [".ssh", ".config", ".aws", ".gnupg", ".netrc"]) {
      targets.push({ path: `${home}/${rel}`, source: rel === ".netrc" ? emptyFile : emptyDir });
    }
  }
  const masked = [];
  for (const { path, source } of targets) {
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    try {
      await run("mount", ["--bind", source, path]);
      masked.push(path);
    } catch (error) {
      throw new AgentError("file_mask", `could not mask ${path}: ${error.message}`);
    }
  }
  return { check: "file_mask", status: "pass", masked };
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

async function renderViewport(client, { url, viewport, timeoutMs, serverRequests }) {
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
    const fileFetch = await evaluate(
      client,
      "fetch('file:///etc/passwd').then(() => 'resolved').catch(() => 'rejected')",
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
      fileFetch,
      screenshotBase64: data,
      serverRequests: serverRequests.slice(),
    };
  } finally {
    detach();
  }
}

async function main() {
  const [jobFile, resultFile] = process.argv.slice(2);
  const result = { isolation: [], viewports: [], error: null };
  const writeResult = async () => {
    await writeFile(resultFile, JSON.stringify(result, null, 2));
  };
  try {
    await waitForGo();
    const job = JSON.parse(await readFile(jobFile, "utf8"));
    const html = await readFile(job.htmlPath, "utf8");
    result.sourceHash = createHash("sha256").update(html, "utf8").digest("hex");
    const workDir = job.workDir;
    await mkdir(workDir, { recursive: true });
    result.isolation.push(await loopbackUp());
    result.isolation.push(await maskSensitivePaths(job.homeDir, workDir));
    result.isolation.push(await checkRoutes());
    result.isolation.push(...(await checkCanaries(job.sinkUrl)));
    result.isolation.push(await canSetChromeUid());

    const profileDir = `${workDir}/profile`;
    await mkdir(profileDir, { recursive: true });
    await chown(profileDir, CHROME_UID, CHROME_UID);
    await chmod(profileDir, 0o700);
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
      });
      chrome = launched.proc;
      result.isolation.push({ check: "sandboxed_launch", status: "pass" });
      client = await connectToPage(launched.port);
      await client.send("Page.enable");
      await client.send("Runtime.enable");
      await client.send("Log.enable");
      await client.send("Network.enable");
      // File-access probe: the masked /etc/passwd must read empty.
      await client.send("Page.navigate", { url: "file:///etc/passwd" });
      await new Promise((resolve) => setTimeout(resolve, 800));
      const passwdText = await evaluate(
        client,
        "document.body ? document.body.innerText : ''",
        5000,
      );
      if (passwdText !== "")
        throw new AgentError("file_access", "masked file unexpectedly readable");
      result.isolation.push({ check: "file_access", status: "pass" });
      for (const viewport of job.viewports) {
        const rendered = await renderViewport(client, {
          url: documentUrl,
          viewport,
          timeoutMs: job.timeoutMsPerViewport ?? 30000,
          serverRequests: requests,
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
    await writeResult();
  } catch (error) {
    result.error = {
      code: error?.code ?? "agent_failed",
      message: String(error?.message ?? error).slice(0, 500),
    };
    await writeResult().catch(() => {});
    process.exitCode = 1;
  }
}

main();
