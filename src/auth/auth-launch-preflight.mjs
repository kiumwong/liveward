// Read-only operator preflight. Never expose this module as a public route.
// Reports only configuration categories; never return credentials or identities.
import { sourceIdValid } from "./closure-source-identity.mjs";
import { dependencyFence } from "./public-account-closure.mjs";

const cron = ["17 * * * *", "37 * * * *", "57 * * * *"];
const integer = (value, min, max) =>
  typeof value === "string" &&
  /^[1-9][0-9]*$/.test(value) &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) >= min &&
  Number(value) <= max;

export async function inspectAuthLaunch(env, evidence = {}, scope = "full") {
  const blockers = [];
  const check = (ok, code) => {
    if (!ok) blockers.push(code);
  };
  if (scope !== "full" && scope !== "signin-only") {
    return { ready: false, blockers: ["invalid_scope"] };
  }
  const signInOnly = scope === "signin-only";
  const origin = env.STUDIO_ORIGIN;
  let secureOrigin = false;
  try {
    secureOrigin = new URL(origin).protocol === "https:" && new URL(origin).origin === origin;
  } catch {
    // Invalid configuration.
  }
  check(secureOrigin, "studio_origin");
  // Inspect a proposed activation snapshot, never change live flags.
  check(
    env.GOOGLE_AUTH_MODE === "public" &&
      env.PUBLIC_GOOGLE_AUTH_ENABLED === "true" &&
      env.PUBLIC_AUTH_CLEANUP_ENABLED === "true" &&
      (signInOnly
        ? [undefined, "false"].includes(env.PUBLIC_ACCOUNT_CLOSURE_ENABLED) &&
          [undefined, "false"].includes(env.ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED)
        : env.PUBLIC_ACCOUNT_CLOSURE_ENABLED === "true" &&
          env.ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED === "true"),
    "activation_flags",
  );
  check(
    typeof env.GOOGLE_TEST_SUBJECT === "string" && env.GOOGLE_TEST_SUBJECT.length > 0,
    "protected_subject",
  );
  check(
    /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID ?? "") &&
      typeof env.GOOGLE_CLIENT_SECRET === "string" &&
      env.GOOGLE_CLIENT_SECRET.length > 0,
    "google_credentials",
  );
  check(
    typeof env.TURNSTILE_SECRET_KEY === "string" &&
      env.TURNSTILE_SECRET_KEY.length > 0 &&
      /^[A-Za-z0-9_-]{1,128}$/.test(env.TURNSTILE_SITE_KEY ?? ""),
    "turnstile_credentials",
  );
  check(
    env.PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS === "24" &&
      env.PUBLIC_AUTH_SESSION_RETENTION_HOURS === "168",
    "approved_retention",
  );
  // Hourly cleanup can process at most 50 attempts per category. The proposed
  // first-launch admission cap leaves headroom for delayed/failed ticks.
  check(
    env.PUBLIC_OAUTH_WINDOW_MS === "3600000" &&
      integer(env.PUBLIC_OAUTH_PER_BROWSER, 1, 4) &&
      integer(env.PUBLIC_OAUTH_GLOBAL_STARTS, 1, 20) &&
      integer(env.PUBLIC_OAUTH_ACTIVE_GLOBAL, 1, 20) &&
      integer(env.PUBLIC_OAUTH_CHALLENGE_PER_BROWSER, 1, 4) &&
      integer(env.PUBLIC_OAUTH_CHALLENGE_GLOBAL, 1, 30) &&
      Number(env.PUBLIC_OAUTH_PER_BROWSER) <= Number(env.PUBLIC_OAUTH_GLOBAL_STARTS) &&
      Number(env.PUBLIC_OAUTH_ACTIVE_GLOBAL) <= Number(env.PUBLIC_OAUTH_GLOBAL_STARTS) &&
      Number(env.PUBLIC_OAUTH_CHALLENGE_PER_BROWSER) <= Number(env.PUBLIC_OAUTH_CHALLENGE_GLOBAL),
    "launch_admission_policy",
  );
  const requiredSchedules = signInOnly ? [cron[0]] : cron;
  check(
    Array.isArray(evidence.schedules) &&
      evidence.schedules.length === requiredSchedules.length &&
      requiredSchedules.every((value) => evidence.schedules.includes(value)),
    "separate_schedules",
  );
  if (signInOnly) {
    check(evidence.sourceSchemaVerified === true, "source_schema_evidence");
    check(evidence.manualPrivacyIntakeVerified === true, "manual_privacy_intake_evidence");
    check(evidence.manualDeletionProcedureVerified === true, "manual_deletion_evidence");
    check(evidence.hostedRestoreVerified === true, "hosted_restore_evidence");
    check(evidence.independentDeletionRecordVerified === true, "independent_deletion_record");
    check(evidence.hostedAuthCleanupVerified === true, "hosted_auth_cleanup_evidence");
    check(evidence.providerSmokeVerified === true, "provider_smoke_evidence");
  } else {
    check(evidence.distinctDatabaseIdsVerified === true, "database_identity_evidence");
    check(evidence.hostedRestoreVerified === true, "hosted_restore_evidence");
    check(evidence.providerSmokeVerified === true, "provider_smoke_evidence");
    check(evidence.hostedClosureVerified === true, "hosted_closure_evidence");
  }
  if (!signInOnly)
    check(evidence.hostedMaintenanceVerified === true, "hosted_maintenance_evidence");
  // One-release founder waiver is distinct from measured capacity evidence.
  const capacityWaived =
    signInOnly &&
    evidence.capacityMeasurementWaiver === "LW058-AUTH-084-2026-12-15" &&
    evidence.freePlanConfirmed === true &&
    evidence.noAdditionalSpendConfirmed === true;
  check(evidence.freeCapacityVerified === true || capacityWaived, "free_capacity_evidence");
  // A waiver is reported as a waiver and never as measured capacity.
  const waivers =
    capacityWaived && evidence.freeCapacityVerified !== true ? ["capacity_measurement"] : [];
  check(evidence.admissionPolicyApproved === true, "admission_policy_approval");
  check(evidence.privacyNoticeVerified === true, "privacy_notice_evidence");
  check(evidence.independentAcceptanceVerified === true, "independent_acceptance_evidence");
  const { DB: source, CLOSURE_LEDGER: ledger, CLOSURE_SOURCE_ID: sourceId } = env;
  if (signInOnly) {
    if (!source) {
      blockers.push("database_bindings");
      return { ready: false, blockers };
    }
    try {
      // Cleanup still needs the reconfirmation table from the additive migration.
      const state = await source
        .prepare(
          `SELECT COUNT(*) AS ready FROM sqlite_schema WHERE name IN (
            'auth_accounts','auth_account_sessions','auth_google_profiles',
            'public_oauth_challenges','public_oauth_flows','public_oauth_session_links',
            'public_oauth_login_write','public_oauth_login_commit',
            'public_oauth_cleanup_sessions','public_account_reconfirmation')`,
        )
        .first();
      check(state?.ready === 10, "auth_schema_objects");
    } catch {
      blockers.push("database_probe_unavailable");
    }
    return { ready: blockers.length === 0, blockers, ...(waivers.length ? { waivers } : {}) };
  }
  if (!source || !ledger || source === ledger || !sourceIdValid(sourceId)) {
    blockers.push("database_bindings");
    return { ready: false, blockers };
  }
  try {
    const sourceState = await source
      .prepare(
        `SELECT restore_ready FROM deployment_identity WHERE singleton=1 AND id=?1
        AND EXISTS (SELECT 1 FROM sqlite_schema WHERE name='public_account_erasure_queue')
        AND EXISTS (SELECT 1 FROM sqlite_schema WHERE name='public_account_reconfirmation')`,
      )
      .bind(sourceId)
      .first();
    const ledgerState = await ledger
      .prepare(
        `SELECT frozen FROM closure_lifecycle_control WHERE singleton=1 AND source_id=?1
        AND EXISTS (SELECT 1 FROM closure_reconcile_cursor WHERE singleton=1)
        AND EXISTS (SELECT 1 FROM sqlite_schema WHERE name='closure_restore_ledger')`,
      )
      .bind(sourceId)
      .first();
    const dependencyState = await source
      .prepare(
        `SELECT 1 AS ready FROM deployment_identity WHERE singleton=1 AND id=?1 ${dependencyFence}`,
      )
      .bind(sourceId)
      .first();
    check(dependencyState?.ready === 1, "closure_dependency_fence");
    check(sourceState?.restore_ready === 1, "source_not_ready");
    check(ledgerState?.frozen === 0, "ledger_not_ready");
  } catch {
    blockers.push("database_probe_unavailable");
  }
  // No flags are enabled, no schemas are changed, and no evidence is inferred.
  return { ready: blockers.length === 0, blockers };
}
