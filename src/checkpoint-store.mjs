import { DAILY_ATTEMPT_LIMIT, DAILY_NEURON_LIMIT } from "./generation.mjs";

// Isolated D1-compatible statements. Not connected to live dispatch.
// Evidence must be independently verified by a trusted server-side adapter.
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const id = (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(s);

export const CLAIM_SQL = `UPDATE generation_steps SET state='running', claim_token=?1, quota_day=?2
WHERE job_id=?3 AND id=?4 AND state='pending' AND max_neurons=?5
AND EXISTS (SELECT 1 FROM generation_jobs WHERE id=?3 AND owner_id=?6
  AND state='active' AND revision=?7 AND expires_at>?8)
AND NOT EXISTS (SELECT 1 FROM generation_steps AS prior WHERE prior.job_id=?3
  AND prior.position<generation_steps.position AND prior.state<>'complete')
AND COALESCE((SELECT count FROM generation_quota WHERE day=?2),0)=?9
AND COALESCE((SELECT count FROM generation_quota WHERE day='!neurons:'||?2),0)=?10
AND (?9=0 OR EXISTS (SELECT 1 FROM generation_quota WHERE day='!neurons:'||?2))
RETURNING job_id,id,claim_token,max_neurons`;

export async function claimCheckpoint(db, request, quota, now) {
  if (
    !request ||
    !id(request.jobId) ||
    !id(request.ownerId) ||
    !id(request.stepId) ||
    !id(request.token) ||
    !count(request.revision) ||
    !count(request.maxNeurons) ||
    request.maxNeurons === 0 ||
    request.maxNeurons > DAILY_NEURON_LIMIT ||
    !count(now) ||
    now > 8640000000000000 ||
    quota?.verified !== true ||
    !count(quota.validUntil) ||
    quota.validUntil <= now ||
    !count(quota.availableNeurons) ||
    quota.availableNeurons < request.maxNeurons ||
    !count(quota.availableAttempts) ||
    quota.availableAttempts < 1 ||
    !count(quota.ledgerAttempts) ||
    quota.ledgerAttempts >= DAILY_ATTEMPT_LIMIT ||
    !count(quota.ledgerNeurons) ||
    quota.ledgerNeurons > DAILY_NEURON_LIMIT - request.maxNeurons
  ) {
    return null;
  }
  const day = new Date(now).toISOString().slice(0, 10);
  if (quota.day !== day) return null;
  const result = await db
    .prepare(CLAIM_SQL)
    .bind(
      request.token,
      day,
      request.jobId,
      request.stepId,
      request.maxNeurons,
      request.ownerId,
      request.revision,
      now,
      quota.ledgerAttempts,
      quota.ledgerNeurons,
    )
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Claim unavailable");
  if (result.results.length === 0) return null;
  if (result.results.length !== 1) throw Error("Invalid claim response");
  const row = result.results[0];
  if (
    row.job_id !== request.jobId ||
    row.id !== request.stepId ||
    row.claim_token !== request.token ||
    row.max_neurons !== request.maxNeurons
  ) {
    throw Error("Invalid claim response");
  }
  return { jobId: request.jobId, stepId: request.stepId, token: request.token };
}

export const FINISH_SQL = `UPDATE generation_steps SET state=?1, artifact=?2
WHERE job_id=?3 AND id=?4 AND state='running' AND claim_token=?5
AND EXISTS (SELECT 1 FROM generation_jobs WHERE id=?3 AND owner_id=?6
  AND state='active' AND expires_at>?7)
RETURNING id`;

// Call only after validating the artifact. A failed or ambiguous completion
// leaves the claim and its reservation intact; no automatic refund or retry.
export async function finishCheckpoint(db, ticket, ownerId, artifact, now) {
  if (
    !ticket ||
    !id(ticket.jobId) ||
    !id(ticket.stepId) ||
    !id(ticket.token) ||
    !id(ownerId) ||
    !count(now) ||
    (artifact !== null &&
      (typeof artifact !== "string" || artifact.length === 0 || artifact.length > 160000))
  ) {
    return false;
  }
  const result = await db
    .prepare(FINISH_SQL)
    .bind(
      artifact === null ? "uncertain" : "complete",
      artifact,
      ticket.jobId,
      ticket.stepId,
      ticket.token,
      ownerId,
      now,
    )
    .all();
  if (!result?.success || !Array.isArray(result.results)) throw Error("Checkpoint unavailable");
  if (result.results.length > 1) throw Error("Invalid checkpoint response");
  return result.results.length === 1 && result.results[0].id === ticket.stepId;
}
