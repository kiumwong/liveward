// The deployed schedule and the scheduled handler, run together against the
// exact pinned v0.5.9 production schema. Synthetic rows only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import { PUBLISHING_CRON } from "../src/publication-release.mjs";
import { closureSchedules } from "../src/auth/closure-schedule.mjs";
import { productionSchemaDigest } from "../src/workspace/schema-attestation.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const config = JSON.parse(
  read("wrangler.jsonc")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
);
const crons = config.triggers?.crons ?? [];
const production = JSON.parse(read("tests/fixtures/workspace-production-schema.json"));
const hour = 3600000;
const day = 24 * hour;

function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  for (const type of ["table", "index", "trigger"])
    for (const row of production.rows) if (row.type === type) sql.exec(row.sql);
  const db = {
    prepare: (query) => ({
      bind: (...args) => ({
        run: () =>
          sql.prepare(query).run(Object.fromEntries(args.map((v, i) => [String(i + 1), v]))),
      }),
    }),
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        for (const statement of statements) statement.run();
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
      return statements.map(() => ({ success: true }));
    },
  };
  return { sql, db };
}

const environment = (db) => ({
  DB: db,
  PUBLIC_AUTH_CLEANUP_ENABLED: "true",
  PUBLIC_AUTH_ATTEMPT_RETENTION_HOURS: "24",
  PUBLIC_AUTH_SESSION_RETENTION_HOURS: "168",
});

test("only the approved sign-in cleanup and publishing schedules run", () => {
  assert.deepEqual(crons, ["17 * * * *", PUBLISHING_CRON]);
  for (const cron of Object.values(closureSchedules)) assert.ok(!crons.includes(cron));
});

test("the configured schedule enforces retention on the production schema", async () => {
  assert.equal(await productionSchemaDigest(production.rows), production.schemaSha256);
  const { sql, db } = database();
  try {
    const now = Date.now();
    const account = "00000000-0000-4000-8000-000000000001";
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com','synthetic',1)")
      .run(account);
    sql
      .prepare(
        "INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at) VALUES ('p1',?,'Synthetic','{}',1,?)",
      )
      .run(account, now);
    const challenge = (id, age) =>
      sql
        .prepare(
          "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES (?,'b',?,?)",
        )
        .run(id, now - age, now - age + 300000);
    const flow = (id, age, sessionExpiry = null) => {
      challenge(id, age);
      sql
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,'b','','',?,?,?)")
        .run(id, id, id, now - age, now - age + 600000, sessionExpiry === null ? 3 : 2);
      if (sessionExpiry === null) return;
      sql
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
        .run(id, account, sessionExpiry);
      sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(id, id);
    };
    challenge("abandoned-old", day + hour);
    challenge("abandoned-recent", day - hour);
    flow("attempt-old", day + hour);
    flow("attempt-recent", day - hour);
    flow("session-old", 9 * day, now - 7 * day - hour);
    flow("session-retained", 8 * day, now - 6 * day);
    flow("session-live", 2 * day, now + day);

    for (const cron of crons) await worker.scheduled({ cron }, environment(db));

    const ids = (table, column) =>
      sql
        .prepare(`SELECT ${column} id FROM ${table} ORDER BY id`)
        .all()
        .map((row) => row.id);
    assert.deepEqual(ids("auth_account_sessions", "digest"), ["session-live", "session-retained"]);
    assert.deepEqual(ids("public_oauth_flows", "state_digest"), [
      "attempt-recent",
      "session-live",
      "session-retained",
    ]);
    assert.deepEqual(ids("public_oauth_challenges", "intent"), [
      "abandoned-recent",
      "attempt-recent",
      "session-live",
      "session-retained",
    ]);
    assert.deepEqual(ids("public_oauth_cleanup_sessions", "digest"), []);
    assert.deepEqual(ids("auth_accounts", "id"), [account]);
    assert.deepEqual(ids("workspace_projects", "id"), ["p1"]);
  } finally {
    sql.close();
  }
});

test("a failed cleanup is reported as a failed scheduled run", async () => {
  const db = { prepare: () => ({ bind: () => ({}) }), batch: async () => Promise.reject(Error()) };
  await assert.rejects(worker.scheduled({ cron: crons[0] }, environment(db)), /unavailable/);
});
