import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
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
  // failure surfaces as a launch/isolation error and produces no audit
  // report — never a silent pass.
  const workspace = await mkdtemp(join(tmpdir(), "liveward-bench-block-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const start = Date.now();
  await assert.rejects(
    () =>
      auditDocument({
        html: fixtureById("clean").html,
        stage: "repaired",
        chromeBin: join(workspace, "no-such-chrome"),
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

test("auditDocument blocks when sandboxed Chrome is unavailable", async (t) => {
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
  // In this sandbox the namespace agent cannot gain the capabilities it
  // needs (a parent-written uid map changes the uid but grants no caps, and
  // no subuid entries exist for newuidmap), so the harness must fail closed
  // with a launch/isolation error and produce no audit report — never a
  // silent pass. The failure surfaces at the loopback prerequisite here; on
  // a machine where the namespace starts, it surfaces at the Chrome launch.
  await assert.rejects(
    () =>
      auditDocument({
        html: fixtureById("clean").html,
        stage: "repaired",
        chromeBin,
        workspaceDir: workspace,
        viewports: [{ name: "desktop", width: 1440, height: 900 }],
        chromeLaunchTimeoutMs: 8000,
      }),
    (error) => {
      assert.equal(error.name, "HarnessError");
      assert.match(
        error.message,
        /Chrome did not start|No usable sandbox|namespace|prerequisite|loopback/i,
      );
      return true;
    },
  );
});
