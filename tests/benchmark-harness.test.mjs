import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeViewport,
  auditDocument,
  createSink,
  sourceHash,
} from "../scripts/benchmark/harness.mjs";
import { fixtureById } from "../scripts/benchmark/fixtures.mjs";

function rendered(overrides = {}) {
  return {
    measurements: {
      overflow: { status: "pass", documentWidth: 1440, viewportWidth: 1440, wideElements: 0 },
      images: { status: "pass", total: 1, broken: 0, missingAlt: 0 },
      names: { status: "pass", total: 2, unnamed: 0 },
      h1: { status: "pass", count: 1 },
      contrast: { status: "pass", checked: 5, pass: 5, fail: 0, unknown: 0, worstRatio: 12.5 },
      targets: { status: "pass", total: 2, tooSmall: 0, manual: 0 },
    },
    consoleErrors: [],
    network: [{ url: "http://127.0.0.1:9/document", blocked: false }],
    serverRequests: [{ method: "GET", url: "/document" }],
    sentinelFetch: "rejected",
    ...overrides,
  };
}

test("analyzeViewport maps measurements to bounded check results", () => {
  const checks = analyzeViewport(rendered());
  assert.equal(checks.overflow.status, "pass");
  assert.equal(checks.images.status, "pass");
  assert.equal(checks.contrast.worstRatio, 12.5);
  assert.equal(checks.console.status, "pass");
  assert.equal(checks.requests.status, "pass");
  assert.equal(checks.requests.attempted, 1);
  // No URLs, text or DOM content leaks into the report.
  assert.equal(JSON.stringify(checks).includes("127.0.0.1"), false);
});

test("analyzeViewport fails closed on defects and unexpected requests", () => {
  const checks = analyzeViewport(
    rendered({
      measurements: {
        overflow: { status: "fail", documentWidth: 2000, viewportWidth: 1440, wideElements: 1 },
        images: { status: "fail", total: 1, broken: 1, missingAlt: 0 },
        names: { status: "fail", total: 1, unnamed: 1 },
        h1: { status: "fail", count: 2 },
        contrast: { status: "fail", checked: 3, pass: 2, fail: 1, unknown: 0, worstRatio: 2.1 },
        targets: { status: "fail", total: 1, tooSmall: 1, manual: 0 },
      },
      consoleErrors: [{ source: "security", text: "CSP violation" }],
      network: [{ url: "https://example.com/evil.png", blocked: false }],
      serverRequests: [{ method: "GET", url: "/unexpected" }],
      sentinelFetch: "resolved",
    }),
  );
  assert.equal(checks.overflow.status, "fail");
  assert.equal(checks.images.broken, 1);
  assert.equal(checks.names.unnamed, 1);
  assert.equal(checks.h1.count, 2);
  assert.equal(checks.contrast.fail, 1);
  assert.equal(checks.targets.tooSmall, 1);
  assert.equal(checks.console.status, "fail");
  assert.equal(checks.console.errorCount, 1);
  assert.equal(checks.requests.status, "fail");
  assert.equal(checks.requests.unexpected, 2);
});

test("analyzeViewport marks unknown contrast as unknown, not pass", () => {
  const checks = analyzeViewport(
    rendered({
      measurements: {
        contrast: { status: "unknown", checked: 0, pass: 0, fail: 0, unknown: 4, worstRatio: null },
      },
    }),
  );
  assert.equal(checks.contrast.status, "unknown");
  assert.equal(checks.contrast.unknown, 4);
});

test("sourceHash is a stable SHA-256 of the document", () => {
  const html = "<html><body>hi</body></html>";
  assert.equal(sourceHash(html), sourceHash(html));
  assert.match(sourceHash(html), /^[0-9a-f]{64}$/);
  assert.notEqual(sourceHash(html), sourceHash(html + " "));
});

test("createSink starts with zero received requests", async () => {
  const sink = createSink();
  await sink.start();
  try {
    assert.equal(sink.received(), 0);
    assert.ok(sink.url === null || sink.url.startsWith("http://"));
  } finally {
    sink.close();
  }
});

test("auditDocument refuses oversize documents, bad stages and repo workspaces", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "liveward-bench-harness-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await assert.rejects(
    () => auditDocument({ html: "x".repeat(160001), stage: "repaired", workspaceDir: workspace }),
    /over the 160000 limit/,
  );
  await assert.rejects(
    () => auditDocument({ html: "<html></html>", stage: "raw", workspaceDir: workspace }),
    /unknown document stage/,
  );
  await assert.rejects(
    () => auditDocument({ html: "<html></html>", stage: "repaired" }),
    /workspace directory is required/,
  );
});

test("auditDocument blocks deterministically when Chrome is unavailable", async (t) => {
  // Deterministic in every environment: a Chrome binary that cannot exist
  // fails closed fast (no binary lookup, no skip, no port timeout). The
  // search is hermetic (no host fallbacks) so a CI runner's preinstalled
  // Chrome can never satisfy the negative case. The failure surfaces as a
  // launch/isolation error and produces no audit report — never a silent pass.
  const workspace = await mkdtemp(join(tmpdir(), "liveward-bench-block-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const start = Date.now();
  await assert.rejects(
    () =>
      auditDocument({
        html: fixtureById("clean").html,
        stage: "repaired",
        chromeBin: join(workspace, "no-such-chrome"),
        chromeSearchOptions: { allowFallbacks: false, searchPath: workspace },
        workspaceDir: workspace,
        viewports: [{ name: "desktop", width: 1440, height: 900 }],
        chromeLaunchTimeoutMs: 8000,
      }),
    (error) => {
      assert.equal(error.name, "HarnessError");
      assert.match(
        error.message,
        /Chrome (binary not found|did not start|failed to start)|namespace|prerequisite|loopback/i,
      );
      return true;
    },
  );
  // Fast failure: well under the 8s launch timeout.
  assert.ok(Date.now() - start < 5000, `block took ${Date.now() - start}ms`);
});

test("auditDocument surfaces namespace launch failure as HarnessError, not NamespaceError", async (t) => {
  // Regression for exact-head CI run 47690179213 (PR #70): when the
  // namespace agent cannot be launched at all, launchNamespaceAgent throws
  // NamespaceError — and auditDocument let it escape raw, so the caller saw
  // NamespaceError where the harness contract promises HarnessError.
  //
  // LW70-CI-02 (exact-head CI run 47780419099): the first version of this
  // test picked its Chrome binary with a bare access() check, which is not
  // the same as resolveChromeBinary (PATH lookup / launcher handling) — on
  // the CI runner CHROME_BIN points at the google-chrome launcher script,
  // so access() passed while the hermetic resolver (allowFallbacks: false,
  // searchPath: workspace) could not follow the launcher to the real
  // binary, and the test failed with chrome_not_found before the injected
  // launchAgent was ever reached. The test therefore uses a deterministic
  // valid executable fixture instead — the same minimal ELF header the
  // resolver tests use (tests/benchmark-cdp.test.mjs) — so resolution
  // succeeds through the exact code path production uses, the injected
  // launchAgent seam is reached deterministically on every machine, and
  // the test no longer depends on host Chrome at all (no skip). The
  // fixture is never rendered (the seam throws first) and never executed
  // as Chrome: recordEnvironment swallows the --version probe.
  const { NamespaceError } = await import("../scripts/benchmark/namespace.mjs");
  const workspace = await mkdtemp(join(tmpdir(), "liveward-bench-namespace-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const install = join(workspace, "chrome-install");
  await mkdir(install, { recursive: true });
  const chromeBin = join(install, "chrome");
  await writeFile(chromeBin, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]));
  let launchAgentReached = false;
  const launchAgent = async () => {
    launchAgentReached = true;
    throw new NamespaceError("namespace_unavailable", "simulated: no usable namespace sandbox");
  };
  await assert.rejects(
    () =>
      auditDocument({
        html: fixtureById("clean").html,
        stage: "repaired",
        chromeBin,
        chromeSearchOptions: { allowFallbacks: false, searchPath: workspace },
        workspaceDir: workspace,
        viewports: [{ name: "desktop", width: 1440, height: 900 }],
        chromeLaunchTimeoutMs: 8000,
        launchAgent,
      }),
    (error) => {
      assert.equal(error.name, "HarnessError");
      assert.equal(error.code, "namespace_unavailable");
      assert.match(error.message, /namespace/i);
      return true;
    },
  );
  // The launch seam — not Chrome resolution — produced the failure.
  assert.equal(launchAgentReached, true);
});

test("auditDocument with a real Chrome binary either audits or fails closed", async (t) => {
  const candidates = [
    process.env.CHROME_BIN,
    "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "google-chrome",
  ].filter(Boolean);
  let chromeBin = null;
  for (const candidate of candidates) {
    try {
      await access(candidate);
      chromeBin = candidate;
      break;
    } catch {
      continue;
    }
  }
  if (!chromeBin) {
    t.skip("no Chrome binary available");
    return;
  }
  const workspace = await mkdtemp(join(tmpdir(), "liveward-bench-block-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  // The outcome depends on the environment: where the namespace agent
  // cannot gain the capabilities it needs (this sandbox: a parent-written
  // uid map changes the uid but grants no caps, and no subuid entries exist
  // for newuidmap), the harness must fail closed with a launch/isolation
  // error and produce no audit report. Where the isolated path works (CI,
  // subuid configured), the audit succeeds and returns a real report. Both
  // outcomes are valid; a hang or a silent pass is not. This test asserts
  // exactly that — never a silent pass — and the E2E fixture gate is the
  // proof the success path works.
  const start = Date.now();
  let report = null;
  let failure = null;
  try {
    report = await auditDocument({
      html: fixtureById("clean").html,
      stage: "repaired",
      chromeBin,
      workspaceDir: workspace,
      viewports: [{ name: "desktop", width: 1440, height: 900 }],
      chromeLaunchTimeoutMs: 8000,
    });
  } catch (error) {
    failure = error;
  }
  assert.ok(Date.now() - start < 60000, "audit completed within the timeout");
  if (report) {
    assert.equal(report.stage, "repaired");
    assert.equal(report.viewports.length, 1);
    assert.equal(report.viewports[0].width, 1440);
    assert.equal(report.sourceHash, sourceHash(fixtureById("clean").html));
    assert.ok(["direct-map", "parent-map", "subuid"].includes(report.isolation.mode));
  } else {
    assert.equal(failure.name, "HarnessError");
    assert.match(
      failure.message,
      /Chrome did not start|No usable sandbox|namespace|prerequisite|loopback/i,
    );
  }
});
