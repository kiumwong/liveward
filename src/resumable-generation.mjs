// Offline decision only. A dispatch decision is not a quota reservation.
// The caller must authenticate the job, verify provider allowance, and atomically
// claim the step and reserve its cost before making any provider call.
const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
const validId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);

export function nextGenerationStep(job, quota, now) {
  if (!job || !Array.isArray(job.steps) || job.steps.length === 0 || job.steps.length > 100) {
    return { status: "invalid_checkpoint" };
  }
  if (!["active", "cancelled", "expired"].includes(job.state)) {
    return { status: "invalid_checkpoint" };
  }
  if (job.state !== "active") return { status: job.state };

  const seen = new Set();
  let next = null;
  for (const step of job.steps) {
    if (
      !step ||
      !validId(step.id) ||
      seen.has(step.id) ||
      !validCount(step.maxNeurons) ||
      step.maxNeurons === 0 ||
      !["complete", "pending", "uncertain", "running"].includes(step.state)
    )
      return { status: "invalid_checkpoint" };
    seen.add(step.id);
    if (step.state === "complete") {
      if (next || !validId(step.artifactId)) return { status: "invalid_checkpoint" };
    } else {
      if (!next) next = step;
      else if (step.state !== "pending") return { status: "invalid_checkpoint" };
    }
  }
  if (!next) return { status: "ready_for_validation" };
  if (next.state === "uncertain" || next.state === "running") {
    return { status: "reconciliation_required", stepId: next.id };
  }

  // Values come from a trusted quota adapter, never the browser or model.
  // availableNeurons must already exclude outstanding reservations and headroom.
  if (
    quota?.verified !== true ||
    !validCount(now) ||
    !validCount(quota.validUntil) ||
    quota.validUntil <= now ||
    !validCount(quota.dailyCeiling) ||
    !validCount(quota.availableNeurons) ||
    quota.availableNeurons > quota.dailyCeiling ||
    !validCount(quota.availableAttempts)
  )
    return { status: "quota_unverified" };
  if (next.maxNeurons > quota.dailyCeiling) {
    return { status: "split_required", stepId: next.id };
  }
  if (quota.availableAttempts === 0 || next.maxNeurons > quota.availableNeurons) {
    return { status: "paused_quota", stepId: next.id };
  }
  return { status: "reservation_required", stepId: next.id, maxNeurons: next.maxNeurons };
}
