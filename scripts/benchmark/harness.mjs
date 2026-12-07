// Offline audit harness for the V0.5.1 benchmark (docs/V0.5.1-benchmark.md).
// Audits repaired HTML (and the preview representation) in a sandboxed
// Chromium process inside an OS network namespace. Any failed isolation
// prerequisite aborts BEFORE the document is served or rendered; there is
// no --no-sandbox fallback for captured documents. The report carries
// bounded numeric findings and typed statuses only — no HTML, DOM text,
// prompts, reference URLs or secrets.
import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { chmod, mkdir, readFile, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { previewDocument } from "../../public/design.js";
import { MAX_DOCUMENT_BYTES, VIEWPORTS } from "./manifest.mjs";
import { launchNamespaceAgent, killNamespaceTree, NamespaceError } from "./namespace.mjs";
import { recordEnvironment } from "./environment.mjs";
import { chromeInstallDir, resolveChromeBinary } from "./cdp.mjs";
import { SENTINEL_PREFIX } from "./rootfs.mjs";
import {
  assertPathWithinWorkspace,
  assertWorkspaceOutsideRepo,
  ensurePrivateDir,
  tightenArtifacts,
  writePrivateFile,
} from "./workspace.mjs";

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
  if (rendered.sentinelFetch && rendered.sentinelFetch !== "rejected")
    checks.requests.status = "fail";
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
//
// Isolation is proven before any document is rendered: the harness creates
// a host-only sentinel (verified to exist before the agent starts), resolves
// the real Chrome binary, and the agent chroots into a minimal allowlisted
// filesystem and verifies the sentinel is absent inside it. Artifact paths
// are validated to stay inside the workspace before writing, and finished
// artifacts are tightened to private permissions (0o600 files, 0o700
// directories) once the agent has exited.
export async function auditDocument({
  html,
  stage,
  repairCounts = null,
  chromeBin,
  chromeSearchOptions,
  workspaceDir,
  viewports = VIEWPORTS,
  timeoutMsPerViewport = 30000,
  chromeLaunchTimeoutMs = 30000,
  // Test-only seam (mirrors chromeSearchOptions): override the namespace
  // launcher so tests can prove the auditDocument error boundary without a
  // real namespace. Production always uses launchNamespaceAgent.
  launchAgent = launchNamespaceAgent,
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
  const workspace = assertWorkspaceOutsideRepo(workspaceDir);
  // Resolve the real Chrome binary before anything is rendered: a launcher
  // script or a missing binary fails closed here, deterministically.
  // chromeSearchOptions (e.g. { allowFallbacks: false }) is for tests that
  // must prove the missing-binary path without a host Chrome satisfying it;
  // production keeps the defaults (host fallbacks on).
  let resolvedChromeBin;
  try {
    resolvedChromeBin = await resolveChromeBinary(
      chromeBin ?? process.env.CHROME_BIN ?? "google-chrome",
      chromeSearchOptions,
    );
  } catch (error) {
    throw new HarnessError("chrome_not_found", error.message);
  }
  const runId = randomUUID();
  const runDir = join(workspace, runId);
  const outputDir = join(runDir, "screenshots");
  const workDir = join(runDir, "work");
  for (const path of [runDir, outputDir, workDir]) await assertPathWithinWorkspace(workspace, path);
  await ensurePrivateDir(runDir, 0o700);
  // The namespace agent runs under a mapped uid that may not own the
  // workspace, so the directories it writes to (screenshots, work) are
  // world-writable — but only under the 0o700 run directory, so they are
  // reachable only through the private parent. Finished artifacts are
  // tightened to 0o600 / 0o700 once the agent has exited (see below).
  await mkdir(outputDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  await Promise.all([chmod(outputDir, 0o777), chmod(workDir, 0o777)]);
  const htmlPath = join(runDir, "document.html");
  await assertPathWithinWorkspace(workspace, htmlPath);
  await writePrivateFile(htmlPath, html);
  const jobFile = join(runDir, "job.json");
  const resultFile = join(workDir, "agent-result.json");
  await assertPathWithinWorkspace(workspace, jobFile);
  await assertPathWithinWorkspace(workspace, resultFile);
  // Host-only sentinel: created on the host (outside the workspace and
  // outside every allowlisted path) and verified to exist before the agent
  // starts, so the agent's absence check cannot pass vacuously. The
  // sentinel content is a random token that never enters any report.
  const sentinelPath = join(tmpdir(), `${SENTINEL_PREFIX}${randomUUID()}.txt`);
  await writePrivateFile(sentinelPath, `liveward-bench-sentinel:${randomUUID()}`);
  await stat(sentinelPath);
  const environment = await recordEnvironment({ chromeBin: resolvedChromeBin });
  const sink = createSink();
  const sinkUrl = await sink.start();
  const job = {
    htmlPath,
    stage,
    viewports,
    chromeBin: resolvedChromeBin,
    chromeInstallDir: chromeInstallDir(resolvedChromeBin),
    workspaceDir: workspace,
    sentinelPath,
    outputDir,
    workDir,
    fixtureDir: join(workDir, "fixtures"),
    sinkUrl,
    timeoutMsPerViewport,
    chromeLaunchTimeoutMs,
  };
  await mkdir(job.fixtureDir, { recursive: true });
  await writePrivateFile(jobFile, JSON.stringify(job));
  const startedAt = Date.now();
  let child = null;
  const artifactPaths = [
    { path: htmlPath, isDirectory: false },
    { path: jobFile, isDirectory: false },
    { path: resultFile, isDirectory: false },
    { path: outputDir, isDirectory: true },
    { path: workDir, isDirectory: true },
  ];
  try {
    const launched = await launchAgent({
      agentPath: AGENT_PATH,
      jobFile,
      resultFile,
      home: workDir,
    });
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
    // Tighten finished artifacts now that the agent has exited: the
    // screenshots and the agent result become operator-private.
    for (const rendered of agentResult.viewports ?? []) {
      if (rendered.screenshotPath)
        artifactPaths.push({ path: rendered.screenshotPath, isDirectory: false });
    }
    report.permissions = await tightenArtifacts(artifactPaths);
    return report;
  } catch (error) {
    // The harness error contract promises callers only ever see HarnessError
    // from the audit path. A namespace launch failure (no usable sandbox)
    // surfaces as NamespaceError from launchNamespaceAgent, so normalize it
    // here instead of letting it leak out of auditDocument. The code is
    // preserved so the failure stays diagnosable.
    if (error instanceof NamespaceError) {
      throw new HarnessError(error.code ?? "namespace_unavailable", error.message);
    }
    throw error;
  } finally {
    sink.close();
    if (child) killNamespaceTree(child);
    // Best-effort tightening on the failure path too; the sentinel is
    // removed so it cannot leak into a later run.
    await tightenArtifacts(artifactPaths).catch(() => {});
    await rm(sentinelPath, { force: true });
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
