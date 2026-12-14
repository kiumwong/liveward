// Operator-provisioned source identity; default frozen, no automatic activation.
export const closureSourceSchema = [
  `CREATE TABLE deployment_identity (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    id TEXT NOT NULL,
    restore_ready INTEGER NOT NULL DEFAULT 0 CHECK(restore_ready IN (0,1))
  ) STRICT`,
];

export const sourceIdValid = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
