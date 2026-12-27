// Read-only local DDL evidence. A pinned fixture DDL digest is not proof of
// deployed migration history or approval to apply DDL.
import { createHash } from "node:crypto";
import { encodeWorkspaceLifecycleSchema } from "../../src/auth/workspace-lifecycle-schema.mjs";

const digestOk = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const order = (a, b) =>
  a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
export function workspaceFixtureSchemaDigest(rows) {
  const encoded = encodeWorkspaceLifecycleSchema(rows);
  if (encoded === null) return null;
  const canonical = JSON.parse(encoded).sort(order);
  return createHash("sha256")
    .update("liveward-workspace-fixture-ddl-v1\n" + JSON.stringify(canonical))
    .digest("hex");
}

export async function checkPinnedWorkspaceSchema(db, independentPin, { mode } = {}) {
  if (mode !== "test" || !db || !digestOk(independentPin)) return { status: "unavailable" };
  try {
    const r = await db
      .prepare(
        `SELECT type,name,tbl_name,sql FROM sqlite_schema
      WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL
      AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_'
      ORDER BY type,name LIMIT 129`,
      )
      .all();
    if (r?.success !== true || !Array.isArray(r.results) || r.results.length > 128)
      return { status: "unavailable" };
    if (workspaceFixtureSchemaDigest(r.results) !== independentPin)
      return { status: "schema_mismatch" };
    return { status: "fixture_schema_matches", manifest: r.results };
  } catch {
    return { status: "unavailable" };
  }
}
