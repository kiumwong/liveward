// Private Website name: a captured workspace transport and distinct durable
// intent journal. Never store the actual name, retry with a new ID, or paint
// a historical receipt as the current title.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const version = (v) => Number.isSafeInteger(v) && v >= 1 && v < Number.MAX_SAFE_INTEGER;
const exact = (v, keys) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => Object.hasOwn(v, k));
const nameValid = (v, max = 65) =>
  typeof v === "string" &&
  v.trim() === v &&
  v.length > 0 &&
  v.length <= max &&
  v.isWellFormed() &&
  !Array.from(v).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
async function digest(projectId, title, base) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["rename", projectId, title, base])),
  );
  return [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
const state = (status) => ({ status });
export function createProjectMetadataClient({
  projectId,
  transport,
  captureJournal,
  contextIsCurrent,
  newId = () => crypto.randomUUID(),
} = {}) {
  if (
    !uuid.test(projectId) ||
    typeof transport !== "function" ||
    typeof captureJournal !== "function" ||
    typeof contextIsCurrent !== "function"
  )
    throw Error("Verified metadata lease required");
  const path = "/api/projects/" + projectId + "/metadata";
  let busy = false;
  const current = () => {
    try {
      return contextIsCurrent() === true;
    } catch {
      return false;
    }
  };
  const request = async (route, method = "GET", body) => {
    if (!current()) return { status: 409, value: { error: "session_changed" } };
    try {
      const res = await transport(route, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const value = await res.json();
      return current()
        ? { status: res.status, value }
        : { status: 409, value: { error: "session_changed" } };
    } catch {
      return { status: 503, value: null };
    }
  };
  const statusFor = ({ status, value }) => {
    if (!current() || value?.error === "session_changed" || value?.error === "session_ended")
      return "session_changed";
    if (status === 404 && exact(value, ["error"]) && value.error === "not_found")
      return "unavailable";
    if (status === 409 && value?.error === "conflict") return "conflict";
    if (status === 409 && value?.error === "metadata_paused") return "paused";
    if (status === 400 && value?.error === "invalid_request") return "invalid";
    return "unknown";
  };
  async function read() {
    const result = await request(path);
    if (result.status !== 200) return state(statusFor(result));
    const v = result.value;
    // Legacy project titles may contain ordinary surrounding spaces or
    // be up to 120 characters; newly submitted names use the 65 limit.
    if (
      !current() ||
      !exact(v, ["projectId", "title", "metadataVersion", "writeAllowed"]) ||
      v.projectId !== projectId ||
      typeof v.title !== "string" ||
      !v.title.trim() ||
      v.title.length > 120 ||
      !v.title.isWellFormed() ||
      v.title.includes("\0") ||
      !version(v.metadataVersion) ||
      typeof v.writeAllowed !== "boolean"
    )
      return state("unknown");
    return { status: "ok", ...v };
  }
  async function journal() {
    const j = await captureJournal();
    if (!j || !current()) throw Error("Metadata journal unavailable");
    return j;
  }
  async function pending() {
    try {
      const j = await journal();
      const record = await j.read(projectId);
      return current() ? { status: "ok", record } : state("session_changed");
    } catch {
      return state(current() ? "storage_unavailable" : "session_changed");
    }
  }
  async function settleReceipt(result, j, record) {
    if (result.status !== 200) return state(statusFor(result));
    const cancelled = result.value?.cancelled;
    if (exact(result.value, ["cancelled"])) {
      if (
        !exact(cancelled, ["projectId", "operationId", "expectedMetadataVersion", "contentHash"]) ||
        cancelled.projectId !== projectId ||
        cancelled.operationId !== record.operationId ||
        cancelled.expectedMetadataVersion !== record.expectedMetadataVersion ||
        cancelled.contentHash !== record.contentHash ||
        !current()
      )
        return state("unknown");
      try {
        if (!(await j.clear(projectId, record.operationId))) return state("unknown");
      } catch {
        return state("unknown");
      }
      if (!current()) return state("session_changed");
      const latest = await read();
      if (latest.status !== "ok") return state("cancelled_refresh_required");
      return { status: "cancelled", current: latest };
    }
    const r = result.value?.receipt;
    if (
      !exact(result.value, ["receipt"]) ||
      !exact(r, ["projectId", "operationId", "title", "metadataVersion"]) ||
      r.projectId !== projectId ||
      r.operationId !== record.operationId ||
      r.metadataVersion !== record.expectedMetadataVersion + 1 ||
      !nameValid(r.title)
    )
      return state("unknown");
    if (
      (await digest(projectId, r.title, record.expectedMetadataVersion)) !== record.contentHash ||
      !current()
    )
      return state("unknown");
    try {
      if (!(await j.clear(projectId, record.operationId))) return state("unknown");
    } catch {
      return state("unknown");
    }
    if (!current()) return state("session_changed");
    const latest = await read();
    if (
      latest.status !== "ok" ||
      latest.metadataVersion < r.metadataVersion ||
      (latest.metadataVersion === r.metadataVersion && latest.title !== r.title)
    )
      return state("confirmed_refresh_required");
    return { status: "saved", current: latest };
  }
  async function perform(title, base, { retry = false } = {}) {
    if (!current()) return state("session_changed");
    if (busy) return state("busy");
    const normalized = typeof title === "string" ? title.trim() : null;
    if (!nameValid(normalized) || !version(base)) return state("invalid");
    busy = true;
    try {
      const j = await journal();
      const prior = await j.read(projectId);
      if (!current()) return state("session_changed");
      const contentHash = await digest(projectId, normalized, base);
      if (!current()) return state("session_changed");
      let record;
      if (retry) {
        if (!prior || prior.expectedMetadataVersion !== base || prior.contentHash !== contentHash)
          return state("intent_mismatch");
        record = prior;
      } else {
        if (prior) return state("pending");
        record = { projectId, operationId: newId(), expectedMetadataVersion: base, contentHash };
        if (!uuid.test(record.operationId) || !(await j.reserve(record))) return state("pending");
      }
      if (!current()) return state("session_changed");
      const result = await request(path, "PATCH", {
        operationId: record.operationId,
        expectedMetadataVersion: base,
        title: normalized,
      });
      const outcome = await settleReceipt(result, j, record);
      // Definitive conflict/invalid is safe to clear for an exact matching
      // intent; a pause on a prior unclear attempt is not proof it never ran.
      if (
        current() &&
        (["conflict", "invalid"].includes(outcome.status) ||
          (!retry && outcome.status === "paused"))
      ) {
        try {
          if (!(await j.clear(projectId, record.operationId))) return state("unknown");
        } catch {
          return state("unknown");
        }
      }
      return outcome;
    } catch {
      return state(current() ? "storage_unavailable" : "session_changed");
    } finally {
      busy = false;
    }
  }
  async function check() {
    if (!current()) return state("session_changed");
    if (busy) return state("busy");
    busy = true;
    try {
      const j = await journal(),
        record = await j.read(projectId);
      if (!record) return state("no_pending");
      if (!current()) return state("session_changed");
      return await settleReceipt(
        await request(path + "/operations/" + record.operationId),
        j,
        record,
      );
    } catch {
      return state(current() ? "storage_unavailable" : "session_changed");
    } finally {
      busy = false;
    }
  }
  async function cancel() {
    if (!current()) return state("session_changed");
    if (busy) return state("busy");
    busy = true;
    try {
      const j = await journal(),
        record = await j.read(projectId);
      if (!record) return state("no_pending");
      if (!current()) return state("session_changed");
      return await settleReceipt(
        await request(path + "/cancel", "POST", {
          operationId: record.operationId,
          expectedMetadataVersion: record.expectedMetadataVersion,
          contentHash: record.contentHash,
        }),
        j,
        record,
      );
    } catch {
      return state(current() ? "storage_unavailable" : "session_changed");
    } finally {
      busy = false;
    }
  }
  return Object.freeze({
    read,
    pending,
    save: (title, base) => perform(title, base),
    retry: (title, base) => perform(title, base, { retry: true }),
    check,
    cancel,
  });
}
