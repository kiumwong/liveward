// Durable creation intent is metadata only. Isolated account-bound journal
// namespace, one slot per owner; never store title/brief/account/profile/HTML.
const SLOT = "00000000-0000-4000-8000-000000000001";
const validId = (id) =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const blocked = (reason) => ({ action: "blocked", reason });
async function digest(title, brief) {
  const hash = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new globalThis.TextEncoder().encode(JSON.stringify(["create-v1", title, brief])),
  );
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function createDurableCreationPort({ captureLease, allowBriefTransfer }) {
  async function readPending() {
    let lease;
    try {
      lease = await captureLease();
      if (!lease?.contextIsCurrent()) return { status: "session_changed" };
      const record = await lease.journal.read(SLOT);
      return lease.contextIsCurrent()
        ? { status: record ? "pending" : "empty" }
        : { status: "session_changed" };
    } catch {
      return { status: "storage_unavailable" };
    } finally {
      await lease?.close();
    }
  }
  async function create({ title, brief, operationId } = {}) {
    if (
      typeof title !== "string" ||
      !title.trim() ||
      title.trim().length > 120 ||
      !title.isWellFormed() ||
      title.includes("\0") ||
      typeof brief !== "string" ||
      !brief.isWellFormed() ||
      brief.length > 4000 ||
      !validId(operationId)
    )
      return blocked("invalid");
    title = title.trim();
    let lease,
      sent = false;
    try {
      lease = await captureLease();
      if (!lease?.contextIsCurrent()) return blocked("session_changed");
      const contentHash = await digest(title, brief);
      if (!lease.contextIsCurrent()) return blocked("session_changed");
      const prior = await lease.journal.read(SLOT);
      if (prior && prior.contentHash !== contentHash) return blocked("creation_unconfirmed");
      const originalId = prior?.operationId ?? operationId;
      if (
        (await allowBriefTransfer({ kind: "create", operationId: originalId, title, brief })) !==
        true
      )
        return blocked("local_only");
      if (!lease.contextIsCurrent()) return blocked("session_changed");
      if (
        !prior &&
        (await lease.journal.reserve({
          projectId: SLOT,
          operationId: originalId,
          baseRevisionId: null,
          draftVersion: 0,
          contentHash,
        })) !== true
      )
        return blocked("creation_unconfirmed");
      if (!lease.contextIsCurrent()) return blocked("session_changed");
      sent = true;
      const result = await lease.client.createProject({ operationId: originalId, title, brief });
      if (!lease.contextIsCurrent()) return { action: "discard", reason: "session_changed" };
      if (
        result?.status === "accepted" &&
        result.operationId === originalId &&
        validId(result.projectId) &&
        result.inputVersion === 1 &&
        result.title === title
      ) {
        if ((await lease.journal.clear(SLOT, originalId)) !== true)
          return { action: "unknown", reason: "creation_unconfirmed" };
        if (!lease.contextIsCurrent()) return { action: "discard", reason: "session_changed" };
        return {
          action: "accept",
          reason: "created",
          projectId: result.projectId,
          operationId: originalId,
        };
      }
      // A first definitive refusal can retire the new reservation only.
      if (!prior && ["invalid", "local_only", "capacity", "conflict"].includes(result?.status)) {
        if ((await lease.journal.clear(SLOT, originalId)) === true && lease.contextIsCurrent())
          return blocked(result.status);
      }
      return { action: "unknown", reason: "creation_unconfirmed" };
    } catch {
      return sent
        ? { action: "unknown", reason: "creation_unconfirmed" }
        : blocked("storage_unavailable");
    } finally {
      await lease?.close();
    }
  }
  return Object.freeze({ readPending, create });
}
