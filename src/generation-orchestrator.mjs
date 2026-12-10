import { nextGenerationStep } from "./resumable-generation.mjs";

// The storage adapter owns authorization and atomicity. claim must compare the
// job revision, verify fresh account-wide allowance, reserve the full bound,
// and persist the running state in one transaction before returning a ticket.
// complete must atomically persist the artifact and fence stale tickets.
// An ambiguous result stays reserved and requires reconciliation.
export async function advanceGeneration(jobId, ports) {
  const job = await ports.load(jobId);
  if (!job || !Number.isSafeInteger(job.revision) || job.revision < 0) {
    return { status: "invalid_checkpoint" };
  }
  let decision = nextGenerationStep(job, null, ports.now());
  if (decision.status === "ready_for_validation") {
    if (job.finalArtifactId) return { status: "ready" };
    // Assembly and validation are local, deterministic, and consume no AI.
    const output = await ports.assemble(job);
    if (!(await ports.validateWebsite(output))) return { status: "validation_failed" };
    const saved = await ports.saveFinal(jobId, job.revision, output);
    return { status: saved ? "ready" : "checkpoint_changed" };
  }
  if (decision.status !== "quota_unverified") return decision;
  const quota = await ports.quota();
  decision = nextGenerationStep(job, quota, ports.now());
  if (decision.status !== "reservation_required") return decision;

  const ticket = await ports.claim(jobId, job.revision, decision, quota);
  if (!ticket) return { status: "checkpoint_changed" };
  try {
    const artifact = await ports.generate(ticket);
    if (!(await ports.validateArtifact(ticket, artifact))) {
      await ports.markUncertain(ticket);
      return { status: "reconciliation_required", stepId: decision.stepId };
    }
    const saved = await ports.complete(ticket, artifact);
    if (saved) return { status: "step_complete", stepId: decision.stepId };
  } catch {
    // The provider may have accepted the request. Never release the quota
    // or dispatch again on the basis of a transport or persistence error.
  }
  await ports.markUncertain(ticket);
  return { status: "reconciliation_required", stepId: decision.stepId };
}

// A bounded invocation can finish, pause, or stop for reconciliation.
// A scheduler may call it again only through an authorized durable adapter.
export async function runUntilPause(jobId, ports) {
  for (let i = 0; i <= 100; i++) {
    const result = await advanceGeneration(jobId, ports);
    if (result.status !== "step_complete") return result;
  }
  return { status: "checkpoint_changed" };
}
