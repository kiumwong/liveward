import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Split proposed local-only migration without splitting trigger bodies.
export async function projectMetadataSchema() {
  const raw = await readFile(
    new URL(
      "../../local-production-review/migration-draft/workspace-project-metadata.proposed.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const out = [];
  let statement = "",
    trigger = false;
  for (const line of raw.split("\n")) {
    if (!line.trim() || line.trim().startsWith("--")) continue;
    if (/^CREATE TRIGGER/i.test(line.trim())) trigger = true;
    statement += line + "\n";
    if (trigger ? line.trim() === "END;" : line.trim().endsWith(";")) {
      out.push(statement);
      statement = "";
      trigger = false;
    }
  }
  assert.equal(statement, "");
  return out;
}
