// Local operator verification only. The caller already pins all reviewed
// source DDL byte-for-byte; this selects the correct proof shape.
export function reviewedMetadataSchema(manifest) {
  const required = new Set([
    "table:workspace_metadata_operations",
    "trigger:workspace_metadata_operation_commit",
    "trigger:workspace_metadata_operation_immutable",
    "trigger:workspace_metadata_operation_no_retire",
    "trigger:workspace_metadata_erasure_guard",
  ]);
  if (!Array.isArray(manifest)) return null;
  const present = manifest.filter((row) => required.has(row.type + ":" + row.name));
  const projects = manifest.find(
    (row) => row.type === "table" && row.name === "workspace_projects",
  );
  const hasVersion = /\bmetadata_version\b/.test(projects?.sql ?? "");
  if (present.length === 0) return hasVersion ? null : false;
  if (
    present.length !== required.size ||
    new Set(present.map((row) => row.type + ":" + row.name)).size !== required.size
  )
    return null;
  return hasVersion ? true : null;
}
