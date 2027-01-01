import { studioModeAllowed, studioJournalPrefix } from "./studio-client-mode.mjs";
// Test-only account-scoped pending-save journal. The local namespace is
// derived from an already verified display lease, never a user-supplied ID.
// It is not authentication or authority to transfer a private document.
import { createWorkspaceJournal } from "./studio-journal.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId = (value) => typeof value === "string" && uuid.test(value);
const changed = () => Error("Workspace journal lease changed");
const keys = ["projectId", "operationId", "baseRevisionId", "draftVersion", "contentHash"];
function metadata(input, rollingEnabled) {
  if (!input || typeof input !== "object") throw Error("Invalid pending save metadata");
  const value = Object.fromEntries(keys.map((key) => [key, input[key]]));
  if (
    !isId(value.projectId) ||
    !isId(value.operationId) ||
    !Number.isSafeInteger(value.draftVersion) ||
    value.draftVersion < 0 ||
    value.draftVersion >= Number.MAX_SAFE_INTEGER ||
    !(value.draftVersion === 0 ? value.baseRevisionId === null : isId(value.baseRevisionId)) ||
    typeof value.contentHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.contentHash)
  )
    throw Error("Invalid pending save metadata");
  if (input.rollingToken !== undefined) {
    if (!rollingEnabled || !isId(input.rollingToken) || value.draftVersion < 1)
      throw Error("Invalid rolling receipt token");
    value.rollingToken = input.rollingToken;
  }
  // Construct strictly bounded data. Never persist extra properties/HTML.
  return value;
}

const metaKeys = ["projectId", "operationId", "expectedMetadataVersion", "contentHash"];
function renameMetadata(input) {
  if (!input || typeof input !== "object") throw Error("Invalid pending rename metadata");
  const value = Object.fromEntries(metaKeys.map((k) => [k, input[k]]));
  if (
    !isId(value.projectId) ||
    !isId(value.operationId) ||
    !Number.isSafeInteger(value.expectedMetadataVersion) ||
    value.expectedMetadataVersion < 1 ||
    value.expectedMetadataVersion >= Number.MAX_SAFE_INTEGER ||
    typeof value.contentHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.contentHash)
  )
    throw Error("Invalid pending rename metadata");
  return value;
}
export async function captureBoundWorkspaceJournal({
  mode,
  controller,
  indexedDB,
  name,
  journalFactory = createWorkspaceJournal,
  storageDeadlineMs = 5000,
  rollingAutosave = false,
  recordKind = "save",
} = {}) {
  if (
    !studioModeAllowed(mode) ||
    !["save", "metadata"].includes(recordKind) ||
    typeof name !== "string" ||
    !name.startsWith(studioJournalPrefix(mode)) ||
    !/^[a-z0-9-]{1,48}$/.test(name.slice(studioJournalPrefix(mode).length)) ||
    typeof journalFactory !== "function" ||
    !Number.isSafeInteger(storageDeadlineMs) ||
    storageDeadlineMs < 1 ||
    storageDeadlineMs > 60000
  )
    throw Error("Local bound journal requires explicit test configuration");
  const rollingEnabled = mode === "test" || rollingAutosave === true;
  const captured = controller?.capture();
  if (!captured?.signal || !/^w1_[A-Za-z0-9_-]{43}$/.test(captured.accountRef)) return null;
  const currentLease = () => {
    try {
      return !captured.signal.aborted && controller.current() === captured.handle;
    } catch {
      return false;
    }
  };
  // A stable same-owner namespace survives session rotation/reload, without
  // storing the raw binding header or any account/profile data in records.
  const encoded = new TextEncoder().encode("liveward:workspace-journal:v1:" + captured.accountRef);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  if (!currentLease()) return null;
  const namespace = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  let journal;
  try {
    journal = journalFactory({
      mode,
      indexedDB,
      name: name + "-owner-" + namespace,
      rollingAutosave,
      ...(recordKind === "metadata" ? { recordKind } : {}),
    });
  } catch {
    // No memory fallback: saves require a durable receipt. A verified user
    // may still reopen a remote project without accessing local storage.
    const unavailable = async () => {
      throw Error("Workspace receipt storage unavailable");
    };
    journal = {
      read: unavailable,
      reserve: unavailable,
      clear: unavailable,
      close: async () => {},
    };
  }
  const stop = new AbortController();
  const current = () => !stop.signal.aborted && currentLease();
  let closing;
  function close() {
    if (!closing) {
      stop.abort();
      captured.signal.removeEventListener("abort", onLeaseLoss);
      const cleanup = Promise.resolve()
        .then(() => journal.close())
        .catch(() => {});
      closing = new Promise((resolve) => {
        const timer = setTimeout(resolve, storageDeadlineMs);
        void cleanup.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return closing;
  }
  function onLeaseLoss() {
    void close().catch(() => {});
  }
  captured.signal.addEventListener("abort", onLeaseLoss, { once: true });
  if (!current()) {
    await close();
    return null;
  }
  async function run(action) {
    if (!current()) throw changed();
    let rejectStop;
    const stopped = new Promise((_, reject) => {
      rejectStop = reject;
    });
    const abort = () => rejectStop(changed());
    stop.signal.addEventListener("abort", abort, { once: true });
    try {
      // No await between the final lease check and journal operation.
      const work = async () => {
        if (!current()) throw changed();
        return action();
      };
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(Error("Workspace receipt storage unavailable"));
          void close();
        }, storageDeadlineMs);
      });
      let value;
      try {
        value = await Promise.race([work(), stopped, deadline]);
      } finally {
        clearTimeout(timer);
      }
      if (!current()) throw changed();
      return value;
    } finally {
      stop.signal.removeEventListener("abort", abort);
    }
  }
  return Object.freeze({
    async read(projectId) {
      if (!isId(projectId)) throw Error("Invalid project ID");
      const value = await run(() => journal.read(projectId));
      if (!current()) throw changed();
      if (value === null) return null;
      const expectedKeys =
        recordKind === "metadata"
          ? metaKeys
          : rollingEnabled && Object.hasOwn(value, "rollingToken")
            ? [...keys, "rollingToken"]
            : keys;
      if (
        value.projectId !== projectId ||
        Object.keys(value).length !== expectedKeys.length ||
        !expectedKeys.every((key) => Object.hasOwn(value, key))
      )
        throw Error("Invalid stored metadata");
      return recordKind === "metadata" ? renameMetadata(value) : metadata(value, rollingEnabled);
    },
    async reserve(value) {
      const record =
        recordKind === "metadata" ? renameMetadata(value) : metadata(value, rollingEnabled);
      return run(() => journal.reserve(record));
    },
    async clear(projectId, operationId) {
      if (!isId(projectId) || !isId(operationId)) throw Error("Invalid save identity");
      return run(() => journal.clear(projectId, operationId));
    },
    close,
  });
}
