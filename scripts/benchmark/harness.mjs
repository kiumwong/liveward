// Offline audit harness for the V0.5.1 benchmark (docs/V0.5.1-benchmark.md).
// Audits repaired HTML (and the preview representation) in a sandboxed
// Chromium process inside an OS network namespace. Any failed isolation
// prerequisite aborts BEFORE the document is served or rendered; there is
// no --no-sandbox fallback for captured documents. The report carries
// bounded numeric findings and typed statuses only — no HTML, DOM text,
// prompts, reference URLs or secrets.
import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import { networkInterfaces } from "node:os";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { previewDocument } from "../../public/design.js";
import { MAX_DOCUMENT_BYTES, VIEWPORTS } from "./manifest.mjs";
import { launchNamespaceAgent, killNamespaceTree } from "./namespace.mjs";
import { recordEnvironment } from "./environment.mjs";

const AGENT_PATH = join(dirname(fileURLToPath(import.meta.url)), "namespace-agent.mjs");

export class HarnessError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HarnessError";
    this.code = code;
  }
}

export function sourceHash(html) {
  return createHash("sha256").update(html, "utf8").digest("hex");
}

function byteLength(html) {
  return Buffer.byteLength(html, "utf8");
}

// Pure analysis of one rendered viewport into bounded check results.
// `rendered` is the agent's raw per-viewport record. No URLs, text or DOM
// content enters the report — counts and statuses only.
export function analyzeViewport(rendered) {
  const m = rendered.measurements ?? {};
  const checks = {
    overflow: {
      status: m.overflow?.status ?? "unknown",
      documentWidth: m.overflow?.documentWidth ?? null,
      viewportWidth: m.overflow?.viewportWidth ?? null,
      wideElements: m.overflow?.wideElements ?? null,
    },
    images: {
      status: m.images?.status ?? "unknown",
      total: m.images?.total ?? null,
      broken: m.images?.broken ?? null,
      missingAlt: m.images?.missingAlt ?? null,
    },
    names: {
      status: m.names?.status ?? "unknown",
      total: m.names?.total ?? null,
      unnamed: m.names?.unnamed ?? null,
    },
    h1: { status: m.h1?.status ?? "unknown", count: m.h1?.count ?? null },
    contrast: {
      status: m.contrast?.status ?? "unknown",
      checked: m.contrast?.checked ?? null,
      pass: m.contrast?.pass ?? null,
      fail: m.contrast?.fail ?? null,
      unknown: m.contrast?.unknown ?? null,
      worstRatio: m.contrast?.worstRatio ?? null,
    },
    targets: {
      status: m.targets?.status ?? "unknown",
      total: m.targets?.total ?? null,
      tooSmall: m.targets?.tooSmall ?? null,
      manual: m.targets?.manual ?? null,
    },
    console: {
      status: (rendered.consoleErrors?.length ?? 0) > 0 ? "fail" : "pass",
      errorCount: rendered.consoleErrors?.length ?? 0,
    },
    requests: analyzeRequests(rendered),
  };
  if (rendered.fileFetch && rendered.fileFetch !== "rejected") checks.requests.status = "fail";
  return checks;
}

function analyzeRequests(rendered) {
  const network = rendered.network ?? [];
  const server = rendered.serverRequests ?? [];
  let attempted = 0;
  let blocked = 0;
  let unexpected = 0;
  for (const entry of network) {
    if (!entry.url) continue;
    attempted += 1;
    if (entry.blocked) blocked += 1;
    const url = entry.url;
    const allowed =
      url.startsWith("http://127.0.0.1:") || url.startsWith("data:") || url === "about:blank";
    if (!allowed) unexpected += 1;
  }
  for (const entry of server) {
    if (entry.url !== "/document" && !entry.url?.startsWith("/fixtures/")) unexpected += 1;
  }
  return {
    status: unexpected > 0 ? "fail" : "pass",
    attempted,
    blocked,
    unexpected,
  };
}

// Controlled sink: listens on the host loopback and, when available, on the
// host's primary non-loopback address. Any request received proves egress
// from the namespace. The sink records counts only.
export function createSink() {
  let received = 0;
  const handler = (req, res) => {
    received += 1;
    res.statusCode = 404;
    res.end();
  };
  const servers = [];
  const listen = (host) =>
    new Promise((resolve) => {
      const server = http.createServer(handler);
      server.listen(0, host, () => {
        servers.push(server);
        resolve(`http://${host}:${server.address().port}/sink`);
      });
      server.on("error", () => resolve(null));
    });
  return {
    async start() {
      const urls = [];
      const loopback = await listen("127.0.0.1");
      if (loopback) urls.push(loopback);
      const external = Object.values(networkInterfaces())
        .flat()
        .find((info) => info && info.family === "IPv4" && !info.internal);
      if (external) {
        const hostUrl = await listen(external.address);
        if (hostUrl) urls.push(hostUrl);
      }
      // The agent can only reach the sink if egress exists; prefer the
      // non-loopback URL so the check is meaningful.
      this.url = urls[urls.length - 1] ?? null;
      this.urls = urls;
      return this.url;
    },
    received: () => received,
    close() {
      for (const server of servers) server.close();
    },
  };
}

async function waitForResult(resultFile, child, timeoutMs) {
  const start = Date.now();
  for (;;) {
    const content = await readFile(resultFile, "utf8").catch(() => null);
    if (content) return JSON.parse(content);
    if (child.exitCode !== null && child.signalCode !== null)
      throw new HarnessError("agent_failed", "namespace agent exited without writing a result");
    if (child.exitCode !== null) {
      const contentAfter = await readFile(resultFile, "utf8").catch(() => null);
      if (contentAfter) return JSON.parse(contentAfter);
      throw new HarnessError("agent_failed", "namespace agent exited without writing a result");
    }
    if (Date.now() - start > timeoutMs) {
      killNamespaceTree(child);
      throw new HarnessError("timeout", "namespace agent timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// Audit one document. `html` is the repaired HTML (or previewDocument()
// output for the preview stage). `workspaceDir` is the restricted local
// benchmark workspace (outside Git). Returns the bounded audit report.
export async function auditDocument({
  html,
  stage,
  repairCounts = null,
  chromeBin,
  workspaceDir,
  viewports = VIEWPORTS,
  timeoutMsPerViewport = 30000,
  chromeLaunchTimeoutMs = 30000,
  homeDir = process.env.HOME ?? null,
} = {}) {
  if (typeof html !== "string" || !html)
    throw new HarnessError("invalid_document", "a non-empty HTML document is required");
  if (byteLength(html) > MAX_DOCUMENT_BYTES)
    throw new HarnessError(
      "document_limit",
      `document is ${byteLength(html)} UTF-8 bytes, over the ${MAX_DOCUMENT_BYTES} limit`,
    );
  if (!["repaired", "preview"].includes(stage))
    throw new HarnessError("invalid_document", `unknown document stage ${stage}`);
  if (!workspaceDir)
    throw new HarnessError("invalid_workspace", "a workspace directory is required");
  const runId = randomUUID();
  const runDir = join(workspaceDir, runId);
  const outputDir = join(runDir, "screenshots");
  const workDir = join(runDir, "work");
  await mkdir(outputDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  // The namespace agent runs under a mapped uid that may not own the
  // workspace, so the directories it writes to (screenshots, work, result)
  // are world-writable. The workspace itself is restricted local storage
  // (operator's machine, never Git or shared), and the run directory is
  // created fresh per run.
  await Promise.all([chmod(outputDir, 0o777), chmod(workDir, 0o777)]);
  const htmlPath = join(runDir, "document.html");
  await writeFile(htmlPath, html);
  const jobFile = join(runDir, "job.json");
  const resultFile = join(workDir, "agent-result.json");
  const environment = await recordEnvironment({ chromeBin });
  const sink = createSink();
  const sinkUrl = await sink.start();
  const job = {
    htmlPath,
    stage,
    viewports,
    chromeBin: chromeBin ?? process.env.CHROME_BIN ?? "google-chrome",
    outputDir,
    workDir,
    fixtureDir: join(workDir, "fixtures"),
    sinkUrl,
    timeoutMsPerViewport,
    chromeLaunchTimeoutMs,
    homeDir,
  };
  await mkdir(job.fixtureDir, { recursive: true });
  await writeFile(jobFile, JSON.stringify(job));
  const startedAt = Date.now();
  let child = null;
  try {
    const launched = await launchNamespaceAgent({ agentPath: AGENT_PATH, jobFile, resultFile });
    child = launched.child;
    const overallTimeout = viewports.length * timeoutMsPerViewport + 90000;
    const agentResult = await waitForResult(resultFile, child, overallTimeout);
    if (agentResult.error)
      throw new HarnessError(agentResult.error.code, agentResult.error.message);
    if (sink.received() > 0)
      throw new HarnessError(
        "sink_received",
        `controlled sink received ${sink.received()} requests; egress from the namespace`,
      );
    const isolation = [...(agentResult.isolation ?? [])];
    const sinkCheck = isolation.find((entry) => entry.check === "sink");
    if (sinkCheck) sinkCheck.status = "pass";
    else isolation.push({ check: "sink", status: "pass" });
    const report = {
      runId,
      stage,
      sourceHash: agentResult.sourceHash ?? sourceHash(html),
      sourceBytes: byteLength(html),
      repairCounts,
      viewports: (agentResult.viewports ?? []).map((rendered) => ({
        viewport: rendered.viewport,
        width: rendered.width,
        height: rendered.height,
        durationMs: rendered.durationMs,
        checks: analyzeViewport(rendered),
        screenshotPath: rendered.screenshotPath,
      })),
      isolation: { mode: launched.mode, checks: isolation },
      environment,
      durationMs: Date.now() - startedAt,
      createdAtUtc: new Date().toISOString(),
    };
    return report;
  } finally {
    sink.close();
    if (child) killNamespaceTree(child);
  }
}

// Audit both document stages the protocol requires, recording them
// separately: the repaired HTML and the actual preview representation.
export async function auditStages({ html, repairCounts, ...rest }) {
  const repaired = await auditDocument({ html, stage: "repaired", repairCounts, ...rest });
  const preview = await auditDocument({
    html: previewDocument(html),
    stage: "preview",
    repairCounts,
    ...rest,
  });
  return { repaired, preview };
}
