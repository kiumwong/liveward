// Frozen restore replay for a disposable local candidate only. This module
// never writes the independent ledger and never enables restored traffic.
import { reviewedMetadataSchema } from "./workspace-metadata-schema.mjs";
import { matchesVerifiedWorkspaceBackup } from "./workspace-backup-artifact.mjs";
import { sourceIdValid } from "../../src/auth/closure-source-identity.mjs";
import {
  encodeWorkspaceLifecycleSchema,
  workspaceLifecycleSchemaFence,
} from "../../src/auth/workspace-lifecycle-schema.mjs";
import { workspaceErasureCandidateSchema } from "./workspace-erasure-candidate.mjs";

// Only the separate, independently retained receipt DB may hold this pin.
export const workspaceRestoreLedgerCandidateSchema = [
  `CREATE TABLE workspace_restore_cut (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    artifact_digest TEXT NOT NULL,
    day TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    units INTEGER NOT NULL
  ) STRICT`,
];

export const workspaceRestoreCandidateSchema = [
  `CREATE TABLE workspace_restore_run (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    source_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    artifact_digest TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE workspace_restore_receipts (
    account_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL CHECK(closed_at>0),
    erased_at INTEGER CHECK(erased_at IS NULL OR erased_at>=closed_at)
  ) STRICT`,
  `CREATE TRIGGER workspace_restore_evidence_immutable BEFORE UPDATE ON workspace_restore_receipts
    BEGIN SELECT RAISE(ABORT,'workspace restore evidence is immutable'); END`,
  `CREATE TRIGGER workspace_restore_source_guard BEFORE INSERT ON workspace_restore_receipts BEGIN
    SELECT RAISE(ABORT,'workspace restore source prerequisites not met')
    WHERE NEW.closed_at>unixepoch() OR NEW.erased_at>unixepoch() OR NOT EXISTS (
      SELECT 1 FROM deployment_identity d
      JOIN workspace_restore_run r ON r.singleton=1 AND r.source_id=d.id
      JOIN workspace_erasure_authority h ON h.singleton=1 AND h.source_id=d.id
      WHERE d.singleton=1 AND d.restore_ready=0 AND r.run_id=NEW.run_id
        AND h.protected_account_id<>NEW.account_id
        AND (NEW.erased_at IS NOT NULL OR EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id))
        AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE id=NEW.account_id
          AND issuer<>'https://accounts.google.com')
        AND NOT EXISTS (SELECT 1 FROM public_account_erasure_queue
          WHERE account_id=NEW.account_id AND closed_at<NEW.closed_at)
        AND (NEW.erased_at IS NULL OR NOT EXISTS (
          SELECT 1 FROM account_operations WHERE account_id=NEW.account_id
            AND state IN ('reserved','dispatched','unknown')))
    );
  END`,
  `CREATE TRIGGER workspace_restore_apply AFTER INSERT ON workspace_restore_receipts BEGIN
    UPDATE auth_account_sessions SET revoked=1 WHERE account_id=NEW.account_id;
    DELETE FROM public_account_reconfirmation WHERE session_digest IN (
      SELECT digest FROM auth_account_sessions WHERE account_id=NEW.account_id);
    UPDATE public_oauth_flows SET phase=3,verifier='',nonce='' WHERE state_digest IN (
      SELECT l.state_digest FROM public_oauth_session_links l JOIN auth_account_sessions s
      ON s.digest=l.digest WHERE s.account_id=NEW.account_id);
    DELETE FROM auth_google_profiles WHERE account_id=NEW.account_id;
    UPDATE auth_accounts SET active=0 WHERE id=NEW.account_id;
    INSERT INTO public_account_erasure_queue(account_id,closed_at,eligible_at)
      SELECT NEW.account_id,NEW.closed_at,unixepoch()+660
      WHERE EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id)
      ON CONFLICT(account_id) DO UPDATE SET closed_at=excluded.closed_at,
        eligible_at=max(public_account_erasure_queue.eligible_at,excluded.eligible_at);
    INSERT INTO workspace_erasure_receipts(account_id,source_id,restore_run_id,closed_at,committed_at)
      SELECT NEW.account_id,source_id,run_id,NEW.closed_at,unixepoch()
      FROM workspace_restore_run
      WHERE singleton=1 AND run_id=NEW.run_id AND NEW.erased_at IS NOT NULL
        AND EXISTS(SELECT 1 FROM auth_accounts WHERE id=NEW.account_id);
  END`,
];
const frozen = `
 EXISTS(SELECT 1 FROM deployment_identity WHERE singleton=1 AND id=?2 AND restore_ready=0)
 AND EXISTS(SELECT 1 FROM workspace_erasure_authority
   WHERE singleton=1 AND source_id=?2 AND protected_account_id<>?1)
 AND EXISTS(SELECT 1 FROM workspace_restore_run WHERE singleton=1
   AND source_id=?2 AND run_id=?3 AND artifact_ref=?4 AND artifact_digest=?12)
 AND (SELECT count FROM generation_quota WHERE day=?8 AND typeof(count)='integer')=?9
 AND (SELECT count FROM generation_quota WHERE day='!neurons:'||?8 AND typeof(count)='integer')=?10
 ${workspaceLifecycleSchemaFence}`;
const replay = `
 INSERT INTO workspace_restore_receipts (account_id,run_id,closed_at,erased_at)
 SELECT ?1,?3,?6,?7
 WHERE ${frozen}
 AND ?6<=unixepoch() AND (?7 IS NULL OR ?7<=unixepoch())
 AND (?7 IS NOT NULL OR EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1))
 AND NOT EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1
   AND (issuer<>'https://accounts.google.com' OR subject=?11))
 AND NOT EXISTS(SELECT 1 FROM public_account_erasure_queue WHERE account_id=?1 AND closed_at<?6)
 AND (?7 IS NULL OR NOT EXISTS(SELECT 1 FROM account_operations WHERE account_id=?1
   AND state IN ('reserved','dispatched','unknown')))
 ON CONFLICT(account_id) DO NOTHING RETURNING account_id`;
const readReply = (metadata) => `
 SELECT CASE WHEN ?7 IS NULL THEN
   EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1 AND active=0
      AND issuer='https://accounts.google.com' AND subject<>?11)
   AND NOT EXISTS(SELECT 1 FROM auth_account_sessions WHERE account_id=?1 AND revoked<>1)
   AND NOT EXISTS(SELECT 1 FROM auth_google_profiles WHERE account_id=?1)
   AND NOT EXISTS(SELECT 1 FROM public_account_reconfirmation r JOIN auth_account_sessions s
     ON s.digest=r.session_digest WHERE s.account_id=?1)
   AND NOT EXISTS(SELECT 1 FROM public_oauth_flows f
     JOIN public_oauth_session_links l ON l.state_digest=f.state_digest
     JOIN auth_account_sessions s ON s.digest=l.digest
     WHERE s.account_id=?1 AND (f.phase<>3 OR f.verifier<>'' OR f.nonce<>''))
   AND EXISTS(SELECT 1 FROM public_account_erasure_queue
      WHERE account_id=?1 AND closed_at=?6
        AND eligible_at*1000>=60000+COALESCE((SELECT max(expires_at)
                FROM public_oauth_flows WHERE phase IN (0,1)),0))
 ELSE
   NOT EXISTS(SELECT 1 FROM auth_accounts WHERE id=?1)
   AND NOT EXISTS(SELECT 1 FROM auth_account_sessions WHERE account_id=?1)
   AND NOT EXISTS(SELECT 1 FROM workspace_projects WHERE owner=?1)
   AND NOT EXISTS(SELECT 1 FROM workspace_revisions WHERE owner=?1)
   AND NOT EXISTS(SELECT 1 FROM workspace_operations WHERE owner=?1)
   ${metadata ? "AND NOT EXISTS(SELECT 1 FROM workspace_metadata_operations WHERE owner=?1)" : ""}
   AND NOT EXISTS(SELECT 1 FROM workspace_draft_operations WHERE owner=?1)
   AND NOT EXISTS(SELECT 1 FROM workspace_revision_usage WHERE scope='account' AND scope_id=?1)
   AND NOT EXISTS(SELECT 1 FROM account_operations WHERE account_id=?1)
   AND NOT EXISTS(SELECT 1 FROM public_account_erasure_queue WHERE account_id=?1)
 END AS matched
 FROM workspace_restore_receipts WHERE account_id=?1 AND run_id=?3
   AND closed_at=?6 AND erased_at IS ?7 AND ${frozen}`;
const validTime = (n) => Number.isSafeInteger(n) && n > 0;
const counter = (n) => Number.isSafeInteger(n) && n >= 0;
const validDay = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
};
const refused = () => ({ status: "frozen", complete: false });

// Inputs are a trusted, independently retained and externally verified cut;
// never derive the approved artifact/run, page or meter from the target.
// Only one bounded page is processed. Successful replay still does not
// establish full coverage, original artifact custody or reopen readiness.
export async function replayFrozenWorkspacePage(source, ledger, plan) {
  try {
    const {
      mode,
      sourceId,
      runId,
      artifactRef,
      artifactDigest,
      protectedSubject,
      reviewedSchema,
      day,
      attempts,
      units,
      after,
      limit,
      receipts,
      next,
    } = plan ?? {};
    if (
      mode !== "test" ||
      !source ||
      !ledger ||
      source === ledger ||
      !sourceIdValid(sourceId) ||
      !sourceIdValid(runId) ||
      !sourceIdValid(artifactRef) ||
      !matchesVerifiedWorkspaceBackup(source, plan) ||
      typeof protectedSubject !== "string" ||
      !protectedSubject ||
      !validDay(day) ||
      !counter(attempts) ||
      !counter(units) ||
      !(after === "" || sourceIdValid(after)) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 5 ||
      !Array.isArray(receipts) ||
      receipts.length > limit
    )
      return refused();
    let prev = after;
    for (const row of receipts) {
      if (
        !sourceIdValid(row?.account_id) ||
        row.account_id <= prev ||
        !validTime(row.closed_at) ||
        !(row.erased_at === null || (validTime(row.erased_at) && row.erased_at >= row.closed_at))
      )
        return refused();
      prev = row.account_id;
    }
    if (next !== (receipts.length === limit ? prev : null)) return refused();
    const manifest = encodeWorkspaceLifecycleSchema(reviewedSchema);
    if (!manifest) return refused();
    const rows = JSON.parse(manifest);
    const metadata = reviewedMetadataSchema(rows);
    if (metadata === null) return refused();
    const definitions = new Set(rows.map((row) => row.sql));
    if (
      ![...workspaceErasureCandidateSchema, ...workspaceRestoreCandidateSchema].every((sql) =>
        definitions.has(sql),
      )
    )
      return refused();
    const argsFor = (row) => [
      row.account_id,
      sourceId,
      runId,
      artifactRef,
      manifest,
      row.closed_at,
      row.erased_at,
      day,
      attempts,
      units,
      protectedSubject,
      artifactDigest,
    ];
    const readPage = () =>
      ledger.batch([
        ledger
          .prepare(
            `SELECT 1 AS frozen FROM workspace_lifecycle_control c
            JOIN workspace_restore_cut p ON p.source_id=c.source_id AND p.singleton=1
            WHERE c.singleton=1 AND c.source_id=?1 AND c.frozen=1
               AND p.run_id=?2 AND p.artifact_ref=?3 AND p.day=?4 AND p.attempts=?5 AND p.units=?6 AND p.artifact_digest=?7`,
          )
          .bind(sourceId, runId, artifactRef, day, attempts, units, artifactDigest),
        ledger
          .prepare(
            "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts WHERE account_id>?1 ORDER BY account_id LIMIT ?2",
          )
          .bind(after, limit),
      ]);
    const checkPage = async () => {
      const [control, page] = await readPage();
      return (
        control?.success === true &&
        control.results?.[0]?.frozen === 1 &&
        page?.success === true &&
        page.results?.length === receipts.length &&
        receipts.every((r, i) => {
          const read = page.results[i];
          return (
            r.account_id === read.account_id &&
            r.closed_at === read.closed_at &&
            r.erased_at === read.erased_at
          );
        })
      );
    };
    if (!(await checkPage())) return refused();
    // Confirm run, source, schema and retained meter even on an empty page.
    const guard = await source
      .prepare(
        `SELECT 1 AS frozen WHERE ${frozen}
      AND ?1='' AND ?6=0 AND ?7 IS NULL AND length(?11)>0`,
      )
      .bind(...argsFor({ account_id: "", closed_at: 0, erased_at: null }))
      .first();
    if (guard?.frozen !== 1) return refused();
    let reclosed = 0,
      erased = 0,
      unresolved = 0;
    for (const receipt of receipts) {
      if (!(await checkPage())) return refused();
      const args = argsFor(receipt);
      try {
        await source
          .prepare(replay)
          .bind(...args)
          .all();
      } catch {
        // Ambiguous transaction is never retried blindly.
      }
      if (
        (
          await source
            .prepare(readReply(metadata))
            .bind(...args)
            .first()
        )?.matched !== 1
      )
        unresolved++;
      else if (receipt.erased_at === null) reclosed++;
      else erased++;
    }
    if (!(await checkPage())) return refused();
    return {
      status: "frozen",
      complete: next === null && unresolved === 0,
      next,
      reclosed,
      erased,
      unresolved,
    };
  } catch {
    return refused();
  }
}

// The complete cut is stored only in the separately retained ledger. These
// proposed fixture tables are never applied to hosted D1 or used by the Worker.
export const workspaceRestoreSweepLedgerSchema = [
  `CREATE TABLE workspace_restore_cut_receipts (
    run_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    erased_at INTEGER,
    PRIMARY KEY(run_id,account_id)
  ) STRICT`,
  `CREATE TABLE workspace_restore_cut_meters (
    run_id TEXT NOT NULL,
    day TEXT NOT NULL,
    attempts INTEGER NOT NULL,
    units INTEGER NOT NULL,
    PRIMARY KEY(run_id,day)
  ) STRICT`,
];

const noSweep = (reason) => ({ status: "frozen", covered: false, reason });
const sameReceipt = (a, b) =>
  a?.account_id === b?.account_id && a?.closed_at === b?.closed_at && a?.erased_at === b?.erased_at;
const maxMeters = 14;

// Read-only bounded verification, not a reopen decision. Both databases must
// remain externally isolated and no other operator may mutate this cut while
// the sweep runs. The artifact/run and expected totals come from prior
// independent approval, not inspection of the restored target.
export async function verifyFrozenWorkspaceSweep(source, ledger, plan) {
  const {
    mode,
    sourceId,
    runId,
    artifactRef,
    artifactDigest,
    protectedSubject,
    reviewedSchema,
    day,
    attempts,
    units,
    expectedReceipts,
    expectedMeters,
    pageSize = 5,
    maxPages = 5,
  } = plan ?? {};
  if (
    mode !== "test" ||
    !source ||
    !ledger ||
    source === ledger ||
    !sourceIdValid(sourceId) ||
    !sourceIdValid(runId) ||
    !sourceIdValid(artifactRef) ||
    !matchesVerifiedWorkspaceBackup(source, plan) ||
    typeof protectedSubject !== "string" ||
    !protectedSubject ||
    !validDay(day) ||
    !counter(attempts) ||
    !counter(units) ||
    !counter(expectedReceipts) ||
    !Array.isArray(expectedMeters) ||
    !expectedMeters.length ||
    expectedMeters.length > maxMeters ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 5 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 5
  )
    return noSweep("input");
  try {
    let meterPrev = "";
    for (const m of expectedMeters) {
      if (!validDay(m?.day) || m.day <= meterPrev || !counter(m.attempts) || !counter(m.units))
        return noSweep("input");
      meterPrev = m.day;
    }
    if (!expectedMeters.some((m) => m.day === day && m.attempts === attempts && m.units === units))
      return noSweep("input");
    const manifest = encodeWorkspaceLifecycleSchema(reviewedSchema);
    if (!manifest) return noSweep("schema");
    const rows = JSON.parse(manifest);
    const metadata = reviewedMetadataSchema(rows);
    if (metadata === null) return noSweep("schema");
    const definitions = new Set(rows.map((row) => row.sql));
    if (
      ![...workspaceErasureCandidateSchema, ...workspaceRestoreCandidateSchema].every((sql) =>
        definitions.has(sql),
      )
    )
      return noSweep("schema");
    const argsFor = (row) => [
      row.account_id,
      sourceId,
      runId,
      artifactRef,
      manifest,
      row.closed_at,
      row.erased_at,
      day,
      attempts,
      units,
      protectedSubject,
      artifactDigest,
    ];
    const meterJson = JSON.stringify(expectedMeters);
    async function checkSource() {
      const row = await source
        .prepare(
          `
        SELECT 1 AS matched WHERE ${frozen} AND ?1='' AND ?6=0 AND ?7 IS NULL AND length(?11)>0
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?13) AS m
          WHERE (SELECT count FROM generation_quota WHERE day=json_extract(m.value,'$.day')
            AND typeof(count)='integer') IS NOT json_extract(m.value,'$.attempts')
          OR (SELECT count FROM generation_quota WHERE day='!neurons:'||json_extract(m.value,'$.day')
            AND typeof(count)='integer') IS NOT json_extract(m.value,'$.units')
        )`,
        )
        .bind(...argsFor({ account_id: "", closed_at: 0, erased_at: null }), meterJson)
        .first();
      return row?.matched === 1;
    }
    const selectCut = `SELECT 1 AS matched,
      (SELECT count(*) FROM workspace_closure_receipts) AS live_count,
      (SELECT count(*) FROM workspace_restore_cut_receipts WHERE run_id=?2) AS cut_count
      FROM workspace_lifecycle_control c
      JOIN workspace_restore_cut p ON p.source_id=c.source_id AND p.singleton=1
      WHERE c.singleton=1 AND c.source_id=?1 AND c.frozen=1
      AND p.run_id=?2 AND p.artifact_ref=?3 AND p.day=?4 AND p.attempts=?5 AND p.units=?6 AND p.artifact_digest=?7`;
    const pin = () =>
      ledger
        .prepare(selectCut)
        .bind(sourceId, runId, artifactRef, day, attempts, units, artifactDigest);
    const meterStmt = () =>
      ledger
        .prepare(
          "SELECT day,attempts,units FROM workspace_restore_cut_meters WHERE run_id=?1 ORDER BY day LIMIT ?2",
        )
        .bind(runId, maxMeters + 1);
    const validPin = (v) =>
      v?.matched === 1 && v.live_count === expectedReceipts && v.cut_count === expectedReceipts;
    const validMeters = (rows) =>
      rows?.length === expectedMeters.length &&
      expectedMeters.every(
        (m, i) =>
          m.day === rows[i].day && m.attempts === rows[i].attempts && m.units === rows[i].units,
      );
    const validFence = async () => {
      const [control, meter] = await ledger.batch([pin(), meterStmt()]);
      return (
        control?.success === true &&
        meter?.success === true &&
        validPin(control.results?.[0]) &&
        validMeters(meter.results)
      );
    };
    if (!(await validFence())) return noSweep("independent_cut");
    if (!(await checkSource())) return noSweep("restored_meter");
    let after = "",
      pages = 0;
    const coveredRows = [];
    // Reverse coverage is distinct from replaying every independent receipt.
    // A closed owner with a lost ledger acknowledgement can otherwise remain
    // invisible (especially with zero projects). No target row supplies an
    // allowed identity: compare against the trusted, bounded covered cut.
    const verifySourceInventory = async (page) => {
      const proof = JSON.stringify(page);
      const result = await source
        .prepare(
          `
        WITH cut AS (
          SELECT json_extract(value,'$.account_id') AS account_id,
                 json_extract(value,'$.closed_at') AS closed_at,
                 json_extract(value,'$.erased_at') AS erased_at FROM json_each(?1)
        )
        SELECT 1 AS matched WHERE
          NOT EXISTS(SELECT 1 FROM auth_accounts a WHERE a.active=0 AND NOT EXISTS(
            SELECT 1 FROM cut c JOIN public_account_erasure_queue q ON q.account_id=c.account_id
            WHERE c.account_id=a.id AND c.erased_at IS NULL AND q.closed_at=c.closed_at))
          AND NOT EXISTS(SELECT 1 FROM public_account_erasure_queue q WHERE NOT EXISTS(
            SELECT 1 FROM cut c JOIN auth_accounts a ON a.id=c.account_id AND a.active=0
            WHERE c.account_id=q.account_id AND c.closed_at=q.closed_at AND c.erased_at IS NULL))
          AND NOT EXISTS(SELECT 1 FROM workspace_restore_receipts r WHERE r.run_id<>?2 OR NOT EXISTS(
            SELECT 1 FROM cut c WHERE c.account_id=r.account_id AND c.closed_at=r.closed_at AND c.erased_at IS r.erased_at))
          AND NOT EXISTS(SELECT 1 FROM workspace_erasure_receipts r WHERE r.source_id<>?3 OR NOT EXISTS(
            SELECT 1 FROM cut c WHERE c.account_id=r.account_id AND c.closed_at=r.closed_at AND c.erased_at IS NOT NULL))
      `,
        )
        .bind(proof, runId, sourceId)
        .first();
      return result?.matched === 1;
    };
    const verifyRows = async (page) => {
      if (!page.length) return true;
      const observed = await source.batch(
        page.map((row) => source.prepare(readReply(metadata)).bind(...argsFor(row))),
      );
      return (
        observed?.length === page.length &&
        observed.every((r) => r?.success === true && r.results?.[0]?.matched === 1)
      );
    };
    for (let i = 0; i < maxPages; i++) {
      const [control, live, pinned] = await ledger.batch([
        pin(),
        ledger
          .prepare(
            "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts WHERE account_id>?1 ORDER BY account_id LIMIT ?2",
          )
          .bind(after, pageSize),
        ledger
          .prepare(
            "SELECT account_id,closed_at,erased_at FROM workspace_restore_cut_receipts WHERE run_id=?1 AND account_id>?2 ORDER BY account_id LIMIT ?3",
          )
          .bind(runId, after, pageSize),
      ]);
      if (
        [control, live, pinned].some((r) => r?.success !== true) ||
        !validPin(control.results?.[0]) ||
        !Array.isArray(live.results) ||
        !Array.isArray(pinned.results) ||
        live.results.length > pageSize ||
        live.results.length !== pinned.results.length
      )
        return noSweep("receipt_page");
      for (let j = 0; j < live.results.length; j++) {
        const row = live.results[j];
        if (
          !sameReceipt(row, pinned.results[j]) ||
          !sourceIdValid(row.account_id) ||
          row.account_id <= after ||
          !validTime(row.closed_at) ||
          !(row.erased_at === null || (validTime(row.erased_at) && row.erased_at >= row.closed_at))
        )
          return noSweep("receipt_page");
        after = row.account_id;
      }
      if (!(await verifyRows(live.results))) return noSweep("source_coverage");
      pages++;
      coveredRows.push(...live.results);
      if (live.results.length < pageSize) {
        if (
          coveredRows.length !== expectedReceipts ||
          !(await validFence()) ||
          !(await checkSource())
        )
          return noSweep("final_fence");
        const [independent, current] = await ledger.batch([
          ledger
            .prepare(
              "SELECT account_id,closed_at,erased_at FROM workspace_restore_cut_receipts WHERE run_id=?1 ORDER BY account_id LIMIT ?2",
            )
            .bind(runId, expectedReceipts + 1),
          ledger
            .prepare(
              "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts ORDER BY account_id LIMIT ?1",
            )
            .bind(expectedReceipts + 1),
        ]);
        if (
          [independent, current].some(
            (r) => r?.success !== true || r.results?.length !== expectedReceipts,
          ) ||
          !coveredRows.every(
            (row, i) =>
              sameReceipt(row, independent.results[i]) && sameReceipt(row, current.results[i]),
          ) ||
          !(await verifyRows(coveredRows)) ||
          !(await checkSource()) ||
          !(await validFence())
        )
          return noSweep("final_fence");
        if (!(await verifySourceInventory(coveredRows))) return noSweep("source_inventory");
        // Recheck role/meter fence after the reverse scan. This is still
        // not atomic across stores; external exclusivity is mandatory.
        if (!(await checkSource()) || !(await validFence())) return noSweep("final_fence");
        return {
          status: "frozen",
          covered: true,
          receipts: coveredRows.length,
          pages,
          days: expectedMeters.length,
        };
      }
    }
    return noSweep("page_budget");
  } catch {
    return noSweep("unavailable");
  }
}
