// Synthetic local restore evidence only. The caller must keep the source
// and restored target isolated/frozen and retain the pre-backup digest
// outside the backup. Never log owner identifiers, HTML or digests.
// No database mutation, hosting access or automatic unfreeze.
const hex = /^[0-9a-f]{64}$/;
const PAGE = 8;
const LIMIT = 200;
const MAX_RECORD_BYTES = 960128;
const METADATA_RECEIPT_LIMIT = 5000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const metadataTitle = (v) =>
  typeof v === "string" &&
  v === v.trim() &&
  v.length > 0 &&
  v.length <= 65 &&
  v.isWellFormed() &&
  !Array.from(v).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const evidenceVersion = (rolling, metadata) =>
  metadata === true ? (rolling === true ? 6 : 5) : rolling === true ? 4 : 2;
const encoder = new TextEncoder();

async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Independent aggregate proof is required even if a restored source has no
// surviving projects. No owner IDs or document content are included.
export async function captureRollingBudgetEvidence(db, { mode } = {}) {
  if (mode !== "test") return { status: "disabled" };
  try {
    const b = await db
      .prepare(
        "SELECT singleton,utc_day,accepted_writes FROM workspace_rolling_daily_budget LIMIT 2",
      )
      .all();
    if (b?.success !== true || !Array.isArray(b.results) || b.results.length > 1)
      return { status: "unavailable" };
    const row = b.results[0] ?? null;
    if (
      row &&
      (row.singleton !== 1 ||
        !Number.isSafeInteger(row.utc_day) ||
        row.utc_day < 0 ||
        !Number.isSafeInteger(row.accepted_writes) ||
        row.accepted_writes < 1 ||
        row.accepted_writes > 500)
    )
      return { status: "unavailable" };
    return { status: "captured", utcDay: row?.utc_day ?? null, writes: row?.accepted_writes ?? 0 };
  } catch {
    return { status: "unavailable" };
  }
}
export async function verifyRollingBudgetEvidence(db, { mode, expected } = {}) {
  if (mode !== "test") return { status: "disabled" };
  if (
    expected?.status !== "captured" ||
    !(expected.utcDay === null
      ? expected.writes === 0
      : Number.isSafeInteger(expected.utcDay) &&
        expected.utcDay >= 0 &&
        Number.isSafeInteger(expected.writes) &&
        expected.writes >= 1 &&
        expected.writes <= 500)
  )
    return { status: "unavailable" };
  const actual = await captureRollingBudgetEvidence(db, { mode });
  return actual.status === "captured" &&
    actual.utcDay === expected.utcDay &&
    actual.writes === expected.writes
    ? { status: "consistent" }
    : { status: "frozen" };
}

// Metadata shape is checked even for legacy evidence: a caller cannot
// silently use the v2/v4 digest to certify an upgraded database.
async function metadataShape(db, includeMetadata) {
  const shape = await db
    .prepare(
      "SELECT type,name FROM sqlite_schema WHERE name IN ('workspace_metadata_operations','workspace_metadata_operation_commit') ORDER BY type,name",
    )
    .all();
  const cols = await db.prepare("PRAGMA table_info(workspace_projects)").all();
  if (
    shape?.success !== true ||
    !Array.isArray(shape.results) ||
    cols?.success !== true ||
    !Array.isArray(cols.results)
  )
    return false;
  const version = cols.results.filter((c) => c.name === "metadata_version");
  if (includeMetadata !== true) return !shape.results.length && !version.length;
  return (
    shape.results.length === 2 &&
    shape.results[0].type === "table" &&
    shape.results[0].name === "workspace_metadata_operations" &&
    shape.results[1].type === "trigger" &&
    shape.results[1].name === "workspace_metadata_operation_commit" &&
    version.length === 1 &&
    version[0].type === "INTEGER" &&
    version[0].notnull === 1
  );
}

// Per-owner proof of the complete retained receipt journal, not just
// the latest title. Hash every exact intent, verify one contiguous chain
// per project, and bind the final receipt to the current metadata version.
async function metadataReceipts(db, owner, projects, digest) {
  let cursor = "",
    metadataCount = 0;
  for (;;) {
    const page = await db
      .prepare(
        "SELECT owner,operation_id,fingerprint,project_id,kind,title,base_version,committed_version,written_at FROM workspace_metadata_operations WHERE owner=? AND operation_id>? ORDER BY operation_id LIMIT ?",
      )
      .bind(owner, cursor, PAGE)
      .all();
    if (page?.success !== true || !Array.isArray(page.results) || page.results.length > PAGE)
      return { status: "unavailable" };
    if (!page.results.length) break;
    for (const row of page.results) {
      const project = projects.get(row.project_id);
      if (++metadataCount > METADATA_RECEIPT_LIMIT) return { status: "unavailable" };
      if (
        row.owner !== owner ||
        !uuid.test(row.operation_id) ||
        row.operation_id <= cursor ||
        !project ||
        !hex.test(row.fingerprint) ||
        !["rename", "cancel"].includes(row.kind) ||
        !Number.isSafeInteger(row.base_version) ||
        row.base_version < 1 ||
        row.base_version > project.version ||
        (row.kind === "rename" &&
          (!metadataTitle(row.title) ||
            row.base_version >= project.version ||
            row.committed_version !== row.base_version + 1 ||
            project.seen.has(row.base_version))) ||
        (row.kind === "cancel" &&
          (row.title !== null || row.committed_version !== row.base_version)) ||
        !Number.isSafeInteger(row.written_at) ||
        row.written_at < 0
      )
        return { status: "frozen" };
      if (row.kind === "rename") {
        if (
          row.fingerprint !==
          (await sha256(JSON.stringify(["rename", row.project_id, row.title, row.base_version])))
        )
          return { status: "frozen" };
        if (row.committed_version === project.version && row.title !== project.title)
          return { status: "frozen" };
        project.seen.add(row.base_version);
      }
      digest = await sha256(
        JSON.stringify([
          digest,
          "metadata-receipt",
          row.operation_id,
          row.project_id,
          row.fingerprint,
          row.kind,
          row.title,
          row.base_version,
          row.committed_version,
          row.written_at,
        ]),
      );
      cursor = row.operation_id;
    }
  }
  for (const p of projects.values()) {
    if (p.seen.size !== p.version - 1) return { status: "frozen" };
  }
  return { status: "captured", metadataCount, digest };
}

// Bounded to the synthetic rehearsal. A larger scope is unavailable rather
// than silently truncated. Keyset reads require a genuinely frozen source.
export async function captureRevisionEvidence(
  db,
  { mode, owner, includeRolling = false, includeMetadata = false } = {},
) {
  if (mode !== "test") return { status: "disabled" };
  if (typeof owner !== "string" || !owner || owner.length > 128) return { status: "unavailable" };
  try {
    if (!(await metadataShape(db, includeMetadata))) return { status: "unavailable" };
    // A v2 packet must not silently certify a restored database containing
    // additional working copies. Explicit rolling mode requires all three tables.
    const shape = await db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('workspace_rolling_drafts','workspace_rolling_promote_commands','workspace_rolling_daily_budget') ORDER BY name",
      )
      .all();
    if (
      shape?.success !== true ||
      !Array.isArray(shape.results) ||
      shape.results.length !== (includeRolling === true ? 3 : 0)
    )
      return { status: "unavailable" };
    if (includeRolling === true) {
      const pending = await db
        .prepare("SELECT 1 AS pending FROM workspace_rolling_promote_commands LIMIT 1")
        .first();
      if (pending) return { status: "frozen" };
    }
    let cursor = "";
    let count = 0;
    const version = evidenceVersion(includeRolling, includeMetadata);
    let digest = await sha256(JSON.stringify(["workspace-revision-evidence-v" + version, owner]));
    if (includeRolling === true) {
      // Source is frozen for the entire evidence capture. Include the
      // identity-free daily admission row so restoring older budget evidence
      // cannot silently reset the automatic-write allowance.
      const budget = await captureRollingBudgetEvidence(db, { mode });
      if (budget.status !== "captured") return { status: "unavailable" };
      digest = await sha256(
        JSON.stringify([digest, "rolling-budget", budget.utcDay, budget.writes]),
      );
    }
    let projectCount = 0;
    const metadataProjects = new Map();
    // A consistent older pointer (for example, before a committed Undo)
    // can reference all the same immutable revisions. Bind the independently
    // observed project state first, including projects with no saved website.
    for (;;) {
      const page = await db
        .prepare(
          "SELECT id,owner,title,brief,input_version,updated_at,revision_id,draft_version" +
            (includeMetadata === true ? ",metadata_version" : "") +
            " FROM workspace_projects WHERE owner=? AND id>? ORDER BY id LIMIT ?",
        )
        .bind(owner, cursor, PAGE)
        .all();
      if (page?.success !== true || !Array.isArray(page.results) || page.results.length > PAGE)
        return { status: "unavailable" };
      if (!page.results.length) break;
      for (const row of page.results) {
        if (
          ++projectCount > LIMIT ||
          typeof row.id !== "string" ||
          row.id <= cursor ||
          row.owner !== owner ||
          typeof row.title !== "string" ||
          !row.title.isWellFormed() ||
          encoder.encode(row.title).length > 480 ||
          typeof row.brief !== "string" ||
          !row.brief.isWellFormed() ||
          encoder.encode(row.brief).length > 12000 ||
          !Number.isSafeInteger(row.input_version) ||
          row.input_version < 1 ||
          !Number.isSafeInteger(row.updated_at) ||
          !Number.isSafeInteger(row.draft_version) ||
          row.draft_version < 0 ||
          (row.draft_version === 0 ? row.revision_id !== null : typeof row.revision_id !== "string")
        )
          return { status: "unavailable" };
        if (includeMetadata === true) {
          if (
            !uuid.test(row.id) ||
            !Number.isSafeInteger(row.metadata_version) ||
            row.metadata_version < 1 ||
            row.metadata_version > METADATA_RECEIPT_LIMIT + 1 ||
            (row.metadata_version > 1 && !metadataTitle(row.title))
          )
            return { status: "frozen" };
          metadataProjects.set(row.id, {
            version: row.metadata_version,
            title: row.title,
            seen: new Set(),
          });
        }
        digest = await sha256(
          JSON.stringify([
            digest,
            "project",
            row.id,
            row.title,
            row.brief,
            row.input_version,
            row.updated_at,
            row.revision_id,
            row.draft_version,
            ...(includeMetadata === true ? [row.metadata_version] : []),
          ]),
        );
        cursor = row.id;
      }
    }
    cursor = "";
    for (;;) {
      const page = await db
        .prepare(
          "SELECT id,project_id,owner,parent_id,content_hash,content,created_at FROM workspace_revisions WHERE owner=? AND id>? ORDER BY id LIMIT ?",
        )
        .bind(owner, cursor, PAGE)
        .all();
      if (page?.success !== true || !Array.isArray(page.results) || page.results.length > PAGE)
        return { status: "unavailable" };
      if (!page.results.length) break;
      for (const row of page.results) {
        if (++count > LIMIT) return { status: "unavailable" };
        if (
          typeof row.id !== "string" ||
          row.id <= cursor ||
          row.owner !== owner ||
          typeof row.project_id !== "string" ||
          (row.parent_id !== null && typeof row.parent_id !== "string") ||
          !Number.isSafeInteger(row.created_at) ||
          typeof row.content !== "string" ||
          !row.content.isWellFormed() ||
          encoder.encode(row.content).length > MAX_RECORD_BYTES ||
          !hex.test(row.content_hash)
        )
          return { status: "unavailable" };
        const actual = await sha256(row.content);
        if (actual !== row.content_hash) return { status: "frozen" };
        digest = await sha256(
          JSON.stringify([digest, row.id, row.project_id, row.parent_id, row.created_at, actual]),
        );
        cursor = row.id;
      }
    }
    let metadataCount;
    if (includeMetadata === true) {
      const metadata = await metadataReceipts(db, owner, metadataProjects, digest);
      if (metadata.status !== "captured") return metadata;
      digest = metadata.digest;
      metadataCount = metadata.metadataCount;
    }
    const metadataResult = includeMetadata === true ? { metadataCount } : {};
    if (includeRolling !== true)
      return { status: "captured", version, projectCount, count, ...metadataResult, digest };
    cursor = "";
    let rollingCount = 0;
    for (;;) {
      const page = await db
        .prepare(
          "SELECT d.project_id,d.owner,d.base_revision_id,d.base_draft_version,d.operation_id,d.fingerprint,d.content_hash,d.content,d.written_at,p.id AS live_project,r.id AS base_id FROM workspace_rolling_drafts d LEFT JOIN workspace_projects p ON p.id=d.project_id AND p.owner=d.owner LEFT JOIN workspace_revisions r ON r.id=d.base_revision_id AND r.project_id=d.project_id AND r.owner=d.owner AND json_extract(r.content,'$.documentContractVersion')=1 WHERE d.owner=? AND d.project_id>? ORDER BY d.project_id LIMIT ?",
        )
        .bind(owner, cursor, PAGE)
        .all();
      if (page?.success !== true || !Array.isArray(page.results) || page.results.length > PAGE)
        return { status: "unavailable" };
      if (!page.results.length) break;
      for (const row of page.results) {
        if (
          ++rollingCount > LIMIT ||
          rollingCount > projectCount ||
          typeof row.project_id !== "string" ||
          row.project_id <= cursor ||
          row.owner !== owner ||
          row.live_project !== row.project_id ||
          typeof row.base_revision_id !== "string" ||
          row.base_id !== row.base_revision_id ||
          !Number.isSafeInteger(row.base_draft_version) ||
          row.base_draft_version < 1 ||
          typeof row.operation_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            row.operation_id,
          ) ||
          !hex.test(row.fingerprint) ||
          !hex.test(row.content_hash) ||
          !Number.isSafeInteger(row.written_at) ||
          row.written_at < 0 ||
          typeof row.content !== "string" ||
          !row.content.isWellFormed() ||
          encoder.encode(row.content).length > MAX_RECORD_BYTES
        )
          return { status: "frozen" };
        const actual = await sha256(row.content);
        if (actual !== row.content_hash) return { status: "frozen" };
        digest = await sha256(
          JSON.stringify([
            digest,
            "rolling",
            row.project_id,
            row.base_revision_id,
            row.base_draft_version,
            row.operation_id,
            row.fingerprint,
            row.written_at,
            actual,
          ]),
        );
        cursor = row.project_id;
      }
    }
    return {
      status: "captured",
      version,
      projectCount,
      count,
      rollingCount,
      ...metadataResult,
      digest,
    };
  } catch {
    return { status: "unavailable" };
  }
}

export async function verifyRevisionEvidence(
  db,
  { mode, owner, expected, includeRolling = false, includeMetadata = false } = {},
) {
  if (mode !== "test") return { status: "disabled" };
  if (
    expected?.status !== "captured" ||
    expected.version !== evidenceVersion(includeRolling, includeMetadata) ||
    (includeMetadata === true &&
      (!Number.isSafeInteger(expected.metadataCount) ||
        expected.metadataCount < 0 ||
        expected.metadataCount > METADATA_RECEIPT_LIMIT)) ||
    (includeRolling === true &&
      (!Number.isSafeInteger(expected.rollingCount) ||
        expected.rollingCount < 0 ||
        expected.rollingCount > expected.projectCount)) ||
    !Number.isSafeInteger(expected.projectCount) ||
    expected.projectCount < 0 ||
    expected.projectCount > LIMIT ||
    !Number.isSafeInteger(expected.count) ||
    expected.count < 0 ||
    expected.count > LIMIT ||
    typeof expected.digest !== "string" ||
    !hex.test(expected.digest)
  )
    return { status: "unavailable" };
  const actual = await captureRevisionEvidence(db, {
    mode,
    owner,
    includeRolling,
    includeMetadata,
  });
  if (actual.status !== "captured") return actual;
  if (
    actual.projectCount !== expected.projectCount ||
    actual.count !== expected.count ||
    (includeRolling === true && actual.rollingCount !== expected.rollingCount) ||
    (includeMetadata === true && actual.metadataCount !== expected.metadataCount) ||
    actual.digest !== expected.digest
  ) {
    return { status: "frozen" };
  }
  return { status: "consistent" };
}
