import assert from "node:assert/strict";
import test from "node:test";
import { founderAllowanceAccount } from "../src/founder-personal-allowance.mjs";
import { mapQuotaPayload, presenterInputFromView } from "../public/join/studio-join.mjs";
import { presentQuota } from "../public/join/quota-presenter.mjs";
import { quotaViewModel } from "../public/lw-landing-create.mjs";
const view = {
  status: "known",
  known: true,
  observedAtMs: Date.now(),
  resetAtUtc: new Date((Math.floor(Date.now() / 86400000) + 1) * 86400000).toISOString(),
  generateCap: null,
  refineCap: null,
  generateRemaining: 19,
  refineRemaining: 19,
  sharedAttemptCap: 25,
  sharedAttemptsRemaining: 19,
  sharedComputeExhausted: false,
  inFlight: false,
  guestGenerationEnabled: false,
};
test("shared-only account copy and gate retain shared exhaustion and manual work", () => {
  const mapped = mapQuotaPayload(view, { canonical: true });
  assert.deepEqual(mapped, view);
  const landing = quotaViewModel(mapped);
  assert.match(
    landing.copy,
    /Founder access: No personal generation or refinement limits. 19 shared attempts/,
  );
  assert.equal(landing.canGenerate, true);
  const joined = presentQuota(presenterInputFromView(mapped));
  assert.match(joined.announcement, /19 shared attempts/);
  assert.equal(joined.actions.refine.enabled, true);
  const exhausted = { ...view, sharedComputeExhausted: true };
  assert.equal(quotaViewModel(exhausted).canGenerate, false);
  const p = presentQuota(presenterInputFromView(exhausted));
  assert.equal(p.actions.refine.enabled, false);
  assert.equal(p.actions.save.enabled, true);
  assert.equal(mapQuotaPayload({ ...view, refineCap: 3 }, { canonical: true }), null);
  assert.equal(founderAllowanceAccount("someone@example.invalid"), null);
});
