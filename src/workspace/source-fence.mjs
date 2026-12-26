// Internal, server-derived source and incarnation fence. Place inside
// the SQL statement, not solely in its preceding HTTP readiness check.
import { sourceIdValid } from "../auth/closure-source-identity.mjs";
export function sourceFenceSql(fence, start) {
  if (fence === undefined) return "";
  if (
    !sourceIdValid(fence?.sourceId) ||
    !sourceIdValid(fence?.incarnation) ||
    !Number.isSafeInteger(start) ||
    start < 1
  )
    throw Error("Invalid internal source fence");
  return `AND EXISTS (
    SELECT 1 FROM deployment_identity d JOIN workspace_erasure_authority h
       ON h.singleton=1 AND h.source_id=d.id
    WHERE d.singleton=1 AND d.restore_ready=1 AND d.id=?${start} AND h.incarnation=?${start + 1}
  )`;
}
export const sourceFenceArgs = (fence) =>
  fence === undefined ? [] : [fence.sourceId, fence.incarnation];
