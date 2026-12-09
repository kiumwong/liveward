// Shared helpers for benchmark tests. All fixtures are synthetic; no
// credentials, prompts, reference URLs or production data.
import { canonicalJson } from "../scripts/benchmark/manifest.mjs";
import { sha256Hex } from "../scripts/benchmark/environment.mjs";
import { costBound } from "../scripts/benchmark/guards.mjs";

// The test registry mirrors the shipped MODELS registry's shape, including
// the contextWindow / reasoning / maxReasoningTokens metadata the manifest
// validation matches against (real values, synthetic test ids). The qwen38
// test id is NOT the deferred production id (@cf/qwen/qwen3.8-27b), so the
// test qwen38 is "supported" here; the deferred-status rule is tested
// separately with the real id.
export const TEST_REGISTRY = Object.freeze({
  qwen: {
    id: "@cf/qwen/qwen2.5-coder-32b-instruct",
    label: "Qwen 2.5 Coder 32B",
    max: 6144,
    style: "code",
    contextWindow: 32768,
    reasoning: false,
    maxReasoningTokens: 0,
  },
  gemma: {
    id: "@cf/test/gemma-4-26b",
    label: "Gemma 4 26B",
    max: 8192,
    style: "concise",
    contextWindow: 256000,
    reasoning: true,
    maxReasoningTokens: 8192,
  },
  qwen38: {
    id: "@cf/test/qwen-3-8b",
    label: "Qwen 3.8 27B",
    max: 8192,
    style: "concise",
    contextWindow: 262144,
    reasoning: true,
    maxReasoningTokens: 8192,
  },
  gptoss: {
    id: "@cf/openai/gpt-oss-120b",
    label: "GPT-OSS 120B",
    max: 8192,
    style: "concise",
    contextWindow: 128000,
    reasoning: true,
    maxReasoningTokens: 8192,
  },
});

export function testEvidence() {
  return [
    {
      schemaVersion: 1,
      kind: "website",
      source: "https://example.com",
      digest: "a".repeat(64),
      observations: {
        visual: {
          desktop: {
            headingPx: 64,
            bodyPx: 16,
            headingWeight: 700,
            font: "serif",
            layout: "grid",
            alignment: "left",
            background: ["#ffffff"],
            foreground: ["#222222"],
            spacingPx: 32,
            heroWidthPct: 100,
            imageCoveragePct: 40,
            sections: ["header", "section"],
          },
          mobile: { headingPx: 36 },
        },
      },
    },
  ];
}

export function testEnvironment(overrides = {}) {
  return {
    node: process.version,
    commit: "abc123def456",
    lockfileSha256: "deadbeef",
    chrome: { binary: "google-chrome", version: "Google Chrome 140.0.0.0" },
    runnerImage: "local",
    platform: "linux-x64",
    fonts: { available: false, families: [] },
    ...overrides,
  };
}

export function testCostBounds() {
  // Fixture input bounds are byte budgets, not token counts: the byte-length
  // bound runs ~4x the old chars/3 fixture bound (16000 = 4x 4000). Real
  // manifest bounds must be set from measured byte sizes at freeze time.
  const bounds = {};
  for (const [key, model] of Object.entries(TEST_REGISTRY)) {
    const computed = costBound({
      modelKey: key,
      maxInputTokens: 16000,
      maxOutputTokens: model.max,
      maxReasoningTokens: model.maxReasoningTokens,
      rates: {
        inputNeuronsPerToken: 0.5,
        outputNeuronsPerToken: 1,
        source: "https://example.com/pricing",
        checkedAt: "2026-12-04T00:00:00.000Z",
      },
    });
    bounds[key] = {
      maxInputTokens: 16000,
      maxOutputTokens: model.max,
      maxReasoningTokens: model.maxReasoningTokens,
      inputNeuronsPerToken: 0.5,
      outputNeuronsPerToken: 1,
      rateSource: "https://example.com/pricing",
      rateCheckedAt: "2026-12-04T00:00:00.000Z",
      maxNeurons: computed.maxNeurons,
    };
  }
  return bounds;
}

export function makeManifest(overrides = {}) {
  const evidence = testEvidence();
  const manifest = {
    runId: "pilot-test-001",
    operator: "test-operator",
    retentionOwner: "test-owner",
    protocolCommit: "a5f82e9e3fc079885a605e1f7bc5981dc36a9b5f",
    candidateBuildSha: "candidate-sha-001",
    accountId: "3ebd6e1ef3ec9a510212708e40c49302",
    prompt:
      "Create a luxurious modern Japanese restaurant website for a fictional restaurant called Kinu.",
    environment: testEnvironment(),
    models: [
      {
        key: "qwen",
        id: TEST_REGISTRY.qwen.id,
        label: "Qwen",
        role: "control",
        status: "supported",
        contextWindow: TEST_REGISTRY.qwen.contextWindow,
        settings: { maxTokens: 6144, style: "code" },
      },
      {
        key: "gemma",
        id: TEST_REGISTRY.gemma.id,
        label: "Gemma",
        role: "challenger",
        status: "supported",
        contextWindow: TEST_REGISTRY.gemma.contextWindow,
        settings: { maxTokens: 8192, style: "concise" },
      },
      {
        key: "qwen38",
        id: TEST_REGISTRY.qwen38.id,
        label: "Qwen38",
        role: "challenger",
        status: "supported",
        contextWindow: TEST_REGISTRY.qwen38.contextWindow,
        settings: { maxTokens: 8192, style: "concise" },
      },
      {
        key: "gptoss",
        id: TEST_REGISTRY.gptoss.id,
        label: "GPT-OSS",
        role: "challenger",
        status: "supported",
        contextWindow: TEST_REGISTRY.gptoss.contextWindow,
        settings: { maxTokens: 8192, style: "concise" },
      },
    ],
    attempts: [
      { id: "B01", modelKey: "qwen", condition: "unguided" },
      { id: "B02", modelKey: "qwen", condition: "guided" },
      { id: "B03", modelKey: "gemma", condition: "unguided" },
      { id: "B04", modelKey: "gemma", condition: "guided" },
      { id: "B05", modelKey: "qwen38", condition: "unguided" },
      { id: "B06", modelKey: "qwen38", condition: "guided" },
      { id: "B07", modelKey: "gptoss", condition: "unguided" },
      { id: "B08", modelKey: "gptoss", condition: "guided" },
    ],
    referenceFixture: {
      identity: "synthetic-test-fixture",
      permission: "owner-controlled synthetic fixture",
      evidenceHash: sha256Hex(canonicalJson(evidence)),
      evidence,
    },
    costBounds: testCostBounds(),
    dailyAttemptCeiling: 8,
    orderSeed: "fixed-order-v1",
    ...overrides,
  };
  return manifest;
}

// Mock fetch for Cloudflare API calls. `routes` maps a path substring to a
// {status, body} response; unmatched paths return 404.
export function mockCloudflareFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? "GET", body: options.body });
    // Most specific route wins: the key occurring latest in the URL is
    // deepest in the path, so a D1 query URL matches the D1 route rather
    // than the account route it also contains.
    const match = Object.entries(routes)
      .filter(([path]) => url.includes(path))
      .sort(
        (a, b) => url.lastIndexOf(b[0]) - url.lastIndexOf(a[0]) || b[0].length - a[0].length,
      )[0];
    if (!match) {
      return {
        ok: false,
        status: 404,
        json: async () => ({ success: false, errors: [{ message: "not found" }] }),
      };
    }
    const [, response] = match;
    const body = typeof response.body === "function" ? response.body(options) : response.body;
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => body,
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export const TOKEN = "test-cloudflare-token-0123456789";
export const TEST_ACCOUNT_ID = "3ebd6e1ef3ec9a510212708e40c49302";

// Mock Cloudflare API routes for identity verification: token verify,
// account read, and a read-only D1 generation_quota SELECT.
export function cloudflareIdentityRoutes({ quotaToday = 3 } = {}) {
  return {
    "/user/tokens/verify": {
      status: 200,
      body: { success: true, result: { id: "token-id-1", status: "active" } },
    },
    [`/accounts/${TEST_ACCOUNT_ID}`]: {
      status: 200,
      body: {
        success: true,
        result: { id: TEST_ACCOUNT_ID, name: "Kiumwong@gmail.com's Account" },
      },
    },
    "/d1/database/": {
      status: 200,
      body: {
        success: true,
        result: [{ results: [{ day: "2026-12-04", count: quotaToday }], success: true }],
      },
    },
  };
}
