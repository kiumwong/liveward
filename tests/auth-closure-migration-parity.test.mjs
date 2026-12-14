import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closureLedgerSchema } from "../src/auth/closure-restore-ledger.mjs";
import { closureSourceSchema } from "../src/auth/closure-source-identity.mjs";
import { publicClosureSchema } from "../src/auth/public-account-closure.mjs";

const normalize = (sql) => sql.replace(/\s+/g, " ").trim().replace(/;$/, "");
const statements = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/^--.*$/gm, "")
    .trim()
    .split(/;\s*(?=CREATE (?:TABLE|INDEX|TRIGGER)\b)/i)
    .map(normalize);

test("closure and source control DDL matches actual source migration", () => {
  const source = statements("../migrations/0012_public_google_oauth.sql");
  const expected = [...publicClosureSchema, ...closureSourceSchema].map(normalize);
  const actual = source.filter((sql) =>
    /^CREATE (?:TABLE|INDEX|TRIGGER) (?:public_account_(?:closure|erasure)|deployment_identity)/.test(
      sql,
    ),
  );
  assert.deepEqual(actual.sort(), expected.sort());
  assert.equal(
    source.some((sql) => /CREATE TABLE closure_(?:lifecycle|restore)/.test(sql)),
    false,
  );
});

test("independent ledger migration matches runtime schema exactly", () => {
  assert.deepEqual(
    statements("../ledger-migrations/0001_closure_ledger.sql"),
    closureLedgerSchema.map(normalize),
  );
});
