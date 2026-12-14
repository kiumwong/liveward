import test from "node:test";
import assert from "node:assert/strict";
import { inspectAuthLaunch } from "../src/auth/auth-launch-preflight.mjs";

const id = "92345678-1234-4234-8234-123456789abc";
const binding = (row) => ({
  prepare() {
    return {
      bind(value) {
        assert.equal(value, id);
        return { first: async () => row };
      },
    };
  },
});
const env = {
  STUDIO_ORIGIN: "https://studio.example.invalid",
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
