// The scheduled server work for publishing (#62). Studio's cron calls
// the first (publication-release.mjs), the deployer's the second.
//
// D1 limits the queries one Worker invocation may make, and a deploy uses most
// of them, so each run does one step, chosen by the scheduled minute. The two
// Workers stay separate: only the deployer holds the hosting token, and only
// Studio reaches customer data.
import {
  closeAccountSites,
  confirmRecorded,
  finishRecorded,
  forgetAccount,
} from "./publication.mjs";
import { auditServing, needsReconcile, reconcile, reconcileLedger } from "./static-sites.mjs";

const pick = (steps, scheduledTime) => {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime < 0) throw Error("Invalid schedule");
  return steps[Math.floor(scheduledTime / 60000) % steps.length];
};

// Studio, every minute. `db` and `projection` are core stores. Returns counts
// and error codes only, never account, project or site names.
export async function runStudioPublicationStep(scheduledTime, { db, projection, check }) {
  const step = pick(["finish", "confirm", "closures"], scheduledTime);
  if (step === "finish") return { step, ...(await finishRecorded(db, projection)) };
  if (step === "confirm") return { step, ...(await confirmRecorded(db, check)) };
  return { step, ...(await runClosures(db, projection)) };
}

// Closing an account queues its erasure. This closes the account to publishing
// and records its removals; the finish and confirm steps then complete them.
// Once an account is erased, its ID is cleared from the publishing records.
async function runClosures(db, projection) {
  const [[closing], erased] = await db.batch([
    {
      sql: `SELECT q.account_id AS id FROM public_account_erasure_queue q
            WHERE NOT EXISTS (SELECT 1 FROM publication_closures c WHERE c.owner = q.account_id)
            ORDER BY q.closed_at, q.account_id LIMIT 1`,
      params: [],
    },
    {
      sql: `SELECT c.owner AS id FROM publication_closures c
            WHERE NOT EXISTS (SELECT 1 FROM auth_accounts a WHERE a.id = c.owner)
            ORDER BY c.closed_at, c.owner LIMIT 2`,
      params: [],
    },
  ]);
  const failed = closing
    ? (await closeAccountSites(db, projection, { role: "system" }, closing.id)).failed
    : [];
  let forgotten = 0;
  for (const { id } of erased) if (await forgetAccount(db, id)) forgotten++;
  return { closed: closing ? 1 : 0, forgotten, failed };
}

// The deployer Worker, every minute. Two of three runs deploy if anything
// changed; the third checks that the public address still serves exactly the
// last deploy, so a late or lost upload is noticed and redeployed.
export async function runDeployerStep(scheduledTime, deps) {
  const step = pick(["deploy", "deploy", "audit"], scheduledTime);
  if (step === "audit") {
    await reconcileLedger(deps.store);
    return { step, ...(await auditServing(deps)) };
  }
  if (!(await needsReconcile(deps.store, deps.projection))) return { step, state: "unchanged" };
  return { step, ...(await reconcile(deps)) };
}
