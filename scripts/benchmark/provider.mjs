// Workers AI provider for the benchmark runner.
//
// The runner executes generations through the operator's existing authorized
// Cloudflare credential (see identity.mjs) against the Cloudflare REST API
// (POST /accounts/{id}/ai/run/{model}), running the SAME pinned generation
// modules as production: generationMessages(), inferenceOptions(),
// generateText(), extractDocument() and repairDocument() from
// src/generation.mjs and public/design.js. The only difference from the
// deployed Worker is the transport: the REST API instead of the Workers AI
// binding (env.AI). No founder/pilot token, no production route, no new
// credential, no production write. A single request per attempt; no retries.
import { CLOUDFLARE_API_BASE } from "./identity.mjs";

export class ProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

// Adapter with the same `run(modelId, options)` shape generateText() expects
// from the Workers AI binding, so the pinned generateText() can be reused
// unchanged. `fetchImpl` is injected for tests; production passes global fetch.
export function createWorkersAiProvider({ fetchImpl = fetch, token, accountId } = {}) {
  if (typeof token !== "string" || !token)
    throw new ProviderError("a Cloudflare credential is required (CLOUDFLARE_API_TOKEN)");
  if (typeof accountId !== "string" || !accountId)
    throw new ProviderError("a Cloudflare account id is required");
  return {
    async run(modelId, options) {
      const url = `${CLOUDFLARE_API_BASE}/accounts/${accountId}/ai/run/${encodeURIComponent(modelId)}`;
      let res;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(options),
        });
      } catch (error) {
        throw new ProviderError(`Workers AI request failed: ${error.message}`);
      }
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.success === false) {
        const message = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
        throw new ProviderError(message, res.status);
      }
      // Unwrap the API envelope so generateText() sees the same shape the
      // Workers AI binding returns: { response | choices, usage, ... }.
      return body?.result ?? body;
    },
  };
}
