import test from "node:test";
import assert from "node:assert/strict";
import { inspectAuthLaunch } from "../src/auth/auth-launch-preflight.mjs";

const id = "92345678-1234-4234-8234-123456789abc";
const binding = (row, dependenciesReady = true) => ({
  prepare(sql) {
    return {
      bind(value) {
        assert.equal(value, id);
        return {
          first: async () => {
            if (sql.includes("pragma_foreign_key_list")) {
              return dependenciesReady ? { ready: 1 } : null;
            }
            return row;
          },
        };
      },
    };
  },
});
const env = {
  STUDIO_ORIGIN: "https://studio.example.invalid",
  GOOGLE_AUTH_MODE: "public",
  PUBLIC_GOOGLE_AUTH_ENABLED: "true",
  PUBLIC_ACCOUNT_CLOSURE_ENABLED: "true",
  PUBLIC_AUTH_CLEANUP_ENABLED: "true",
  ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "true",
  GOOGLE_TEST_SUBJECT: "protected-fixture",
  GOOGLE_CLIENT_ID: "1234-fixture.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
  TURNSTILE_SECRET_KEY: "fixture-bot-secret",
  TURNSTILE_SITE_KEY: "fixture_key",
  PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "24",
  PUBLIC_AUTH_SESSION_RETENTION_HOURS: "168",
  PUBLIC_OAUTH_WINDOW_MS: "3600000",
  PUBLIC_OAUTH_PER_BROWSER: "4",
  PUBLIC_OAUTH_GLOBAL_STARTS: "20",
  PUBLIC_OAUTH_ACTIVE_GLOBAL: "10",
  PUBLIC_OAUTH_CHALLENGE_PER_BROWSER: "4",
  PUBLIC_OAUTH_CHALLENGE_GLOBAL: "30",
  CLOSURE_SOURCE_ID: id,
  DB: binding({ restore_ready: 1 }),
  CLOSURE_LEDGER: binding({ frozen: 0 }),
};
const evidence = {
  schedules: ["17 * * * *", "37 * * * *", "57 * * * *"],
  distinctDatabaseIdsVerified: true,
  hostedRestoreVerified: true,
  providerSmokeVerified: true,
  hostedClosureVerified: true,
  hostedMaintenanceVerified: true,
  freeCapacityVerified: true,
  admissionPolicyApproved: true,
  privacyNoticeVerified: true,
  independentAcceptanceVerified: true,
};

test("launch preflight reports ready only with configuration and external evidence", async () => {
  assert.deepEqual(await inspectAuthLaunch(env, evidence), { ready: true, blockers: [] });
  const missing = await inspectAuthLaunch(env);
  assert.equal(missing.ready, false);
  assert.ok(missing.blockers.includes("independent_acceptance_evidence"));
  assert.ok(missing.blockers.includes("hosted_restore_evidence"));
});

test("invalid policy and frozen controls block activation", async () => {
  const result = await inspectAuthLaunch(
    {
      ...env,
      PUBLIC_AUTH_SESSION_RETENTION_HOURS: "720",
      PUBLIC_OAUTH_GLOBAL_STARTS: "100",
      DB: binding({ restore_ready: 0 }),
      CLOSURE_LEDGER: binding({ frozen: 1 }),
    },
    evidence,
  );
  assert.deepEqual(result, {
    ready: false,
    blockers: [
      "approved_retention",
      "launch_admission_policy",
      "source_not_ready",
      "ledger_not_ready",
    ],
  });
  assert.equal(JSON.stringify(result).includes("fixture-secret"), false);
});

test("wrong or shared bindings and unavailable probes fail closed", async () => {
  const same = await inspectAuthLaunch({ ...env, CLOSURE_LEDGER: env.DB }, evidence);
  assert.deepEqual(same, { ready: false, blockers: ["database_bindings"] });
  const unavailable = await inspectAuthLaunch({ ...env, DB: {} }, evidence);
  assert.deepEqual(unavailable, { ready: false, blockers: ["database_probe_unavailable"] });
});

test("proposed activation must match runtime switches and protected subject", async () => {
  for (const key of [
    "GOOGLE_AUTH_MODE",
    "PUBLIC_GOOGLE_AUTH_ENABLED",
    "PUBLIC_ACCOUNT_CLOSURE_ENABLED",
    "PUBLIC_AUTH_CLEANUP_ENABLED",
    "ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED",
  ]) {
    const result = await inspectAuthLaunch({ ...env, [key]: undefined }, evidence);
    assert.deepEqual(result, { ready: false, blockers: ["activation_flags"] });
  }
  const result = await inspectAuthLaunch({ ...env, GOOGLE_TEST_SUBJECT: "" }, evidence);
  assert.deepEqual(result, { ready: false, blockers: ["protected_subject"] });
});

test("closure dependency fence and separate hosted evidence cannot be skipped", async () => {
  const result = await inspectAuthLaunch(
    { ...env, DB: binding({ restore_ready: 1 }, false) },
    {
      ...evidence,
      hostedClosureVerified: false,
      hostedMaintenanceVerified: false,
      freeCapacityVerified: false,
      admissionPolicyApproved: false,
    },
  );
  assert.deepEqual(result, {
    ready: false,
    blockers: [
      "hosted_closure_evidence",
      "hosted_maintenance_evidence",
      "free_capacity_evidence",
      "admission_policy_approval",
      "closure_dependency_fence",
    ],
  });
});

const signInEnv = {
  ...env,
  PUBLIC_ACCOUNT_CLOSURE_ENABLED: "false",
  ACCOUNT_LIFECYCLE_MAINTENANCE_ENABLED: "false",
  CLOSURE_SOURCE_ID: undefined,
  CLOSURE_LEDGER: undefined,
  DB: {
    prepare(sql) {
      assert.match(sql, /sqlite_schema/);
      return { first: async () => ({ ready: 10 }) };
    },
  },
};
const signInEvidence = {
  schedules: ["17 * * * *"],
  sourceSchemaVerified: true,
  manualPrivacyIntakeVerified: true,
  manualDeletionProcedureVerified: true,
  hostedRestoreVerified: true,
  independentDeletionRecordVerified: true,
  hostedAuthCleanupVerified: true,
  providerSmokeVerified: true,
  freeCapacityVerified: true,
  admissionPolicyApproved: true,
  privacyNoticeVerified: true,
  independentAcceptanceVerified: true,
};

test("sign-in-only preflight does not require closure ledger or erasure schedules", async () => {
  assert.deepEqual(await inspectAuthLaunch(signInEnv, signInEvidence, "signin-only"), {
    ready: true,
    blockers: [],
  });
});

test("sign-in-only preflight cannot waive privacy intake, schema, or disabled closure", async () => {
  const result = await inspectAuthLaunch(
    {
      ...signInEnv,
      PUBLIC_ACCOUNT_CLOSURE_ENABLED: "true",
      DB: { prepare: () => ({ first: async () => ({ ready: 9 }) }) },
    },
    {
      ...signInEvidence,
      manualPrivacyIntakeVerified: false,
      manualDeletionProcedureVerified: false,
    },
    "signin-only",
  );
  assert.deepEqual(result, {
    ready: false,
    blockers: [
      "activation_flags",
      "manual_privacy_intake_evidence",
      "manual_deletion_evidence",
      "auth_schema_objects",
    ],
  });
});

test("sign-in-only preflight requires retention and rejects unknown scopes", async () => {
  const result = await inspectAuthLaunch(
    { ...signInEnv, PUBLIC_AUTH_CLEANUP_ENABLED: "false" },
    { ...signInEvidence, schedules: [], hostedAuthCleanupVerified: false },
    "signin-only",
  );
  assert.deepEqual(result, {
    ready: false,
    blockers: ["activation_flags", "separate_schedules", "hosted_auth_cleanup_evidence"],
  });
  assert.deepEqual(await inspectAuthLaunch(signInEnv, signInEvidence, "other"), {
    ready: false,
    blockers: ["invalid_scope"],
  });
});

test("sign-in-only requires independent deletion records and a verified restore drill", async () => {
  const result = await inspectAuthLaunch(
    signInEnv,
    {
      ...signInEvidence,
      hostedRestoreVerified: false,
      independentDeletionRecordVerified: false,
    },
    "signin-only",
  );
  assert.deepEqual(result, {
    ready: false,
    blockers: ["hosted_restore_evidence", "independent_deletion_record"],
  });
});

test("V0.5.8 capacity waiver is scoped to sign-in and requires free/no-spend evidence", async () => {
  const waiver = {
    freeCapacityVerified: false,
    capacityMeasurementWaiver: "LW058-AUTH-084-2026-12-15",
    freePlanConfirmed: true,
    noAdditionalSpendConfirmed: true,
  };
  assert.deepEqual(
    await inspectAuthLaunch(signInEnv, { ...signInEvidence, ...waiver }, "signin-only"),
    { ready: true, blockers: [], waivers: ["capacity_measurement"] },
  );
  // Measured evidence is reported as measured, never as a waiver.
  assert.deepEqual(
    await inspectAuthLaunch(
      signInEnv,
      { ...signInEvidence, ...waiver, freeCapacityVerified: true },
      "signin-only",
    ),
    { ready: true, blockers: [] },
  );
  // A different waiver id does not count.
  assert.ok(
    (
      await inspectAuthLaunch(
        signInEnv,
        { ...signInEvidence, ...waiver, capacityMeasurementWaiver: "other" },
        "signin-only",
      )
    ).blockers.includes("free_capacity_evidence"),
  );
  for (const key of [
    "freePlanConfirmed",
    "noAdditionalSpendConfirmed",
    "capacityMeasurementWaiver",
  ]) {
    const result = await inspectAuthLaunch(
      signInEnv,
      { ...signInEvidence, ...waiver, [key]: undefined },
      "signin-only",
    );
    assert.ok(result.blockers.includes("free_capacity_evidence"));
  }
  const full = await inspectAuthLaunch(env, { ...evidence, ...waiver });
  assert.ok(full.blockers.includes("free_capacity_evidence"));
});
