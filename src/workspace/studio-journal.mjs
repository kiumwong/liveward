import { studioModeAllowed, studioJournalPrefix } from "./studio-client-mode.mjs";
// Local-only IndexedDB journal for pending save identity. No HTML, brief,
// email, account profile, cookie, or credential is stored. Transactions
// provide cross-tab reservation and compare-and-clear semantics.
export function createWorkspaceJournal({
  indexedDB,
  name,
  mode,
  rollingAutosave = false,
  recordKind = "save",
} = {}) {
  if (
    !studioModeAllowed(mode) ||
    !["save", "metadata"].includes(recordKind) ||
    !indexedDB ||
    typeof name !== "string" ||
    !name.startsWith(studioJournalPrefix(mode))
  )
    throw Error("Local workspace journal requires explicit test configuration");
  const rollingEnabled = mode === "test" || rollingAutosave === true;
  let opening;
  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("pending", { keyPath: "projectId" });
      };
      let blocked = false;
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(Error("Journal blocked"));
      };
      request.onsuccess = () => {
        // An open request cannot be canceled. A late success following a
        // blocked open must close its otherwise orphaned connection.
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    }));
  async function transact(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pending", mode);
      const store = tx.objectStore("pending");
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? Error("Journal aborted"));
      tx.onerror = () => reject(tx.error ?? Error("Journal error"));
      action(store, (value) => {
        result = value;
      });
    });
  }
  return Object.freeze({
    read(projectId) {
      return transact("readonly", (store, done) => {
        const get = store.get(projectId);
        get.onsuccess = () => done(get.result ?? null);
      });
    },
    reserve(record) {
      // Separate database namespace and record shape. No private name is
      // stored, only a hash of the exact intent and its CAS version.
      if (recordKind === "metadata") {
        const { projectId, operationId, expectedMetadataVersion, contentHash } = record;
        return transact("readwrite", (store, done) => {
          const get = store.get(projectId);
          get.onsuccess = () => {
            if (get.result) return done(false);
            store.add({ projectId, operationId, expectedMetadataVersion, contentHash });
            done(true);
          };
        });
      }
      // Only the approved metadata keys can ever reach the database.
      const { projectId, operationId, baseRevisionId, draftVersion, contentHash, rollingToken } =
        record;
      const rolling =
        rollingEnabled &&
        typeof rollingToken === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rollingToken)
          ? { rollingToken }
          : {};
      // Never downgrade a pending rolling promotion into ordinary Save.
      if (rollingToken !== undefined && !rolling.rollingToken)
        throw Error("Invalid rolling receipt token");
      return transact("readwrite", (store, done) => {
        const get = store.get(projectId);
        get.onsuccess = () => {
          if (get.result) return done(false);
          store.add({
            projectId,
            operationId,
            baseRevisionId,
            draftVersion,
            contentHash,
            ...rolling,
          });
          done(true);
        };
      });
    },
    clear(projectId, operationId) {
      return transact("readwrite", (store, done) => {
        const get = store.get(projectId);
        get.onsuccess = () => {
          if (get.result?.operationId !== operationId) return done(false);
          store.delete(projectId);
          done(true);
        };
      });
    },
    async close() {
      if (opening) (await opening).close();
      opening = undefined;
    },
  });
}
