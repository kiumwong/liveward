import { studioModeAllowed } from "./studio-client-mode.mjs";
// Explicit local composition seam. One verified lease must own both the
// network transport and its pending receipt journal; never mix accounts.
import { captureBoundStudioTransport } from "./studio-bound-transport.mjs";
import { captureBoundWorkspaceJournal } from "./studio-bound-journal.mjs";
import { createStudioSaveClient } from "./studio-save-client.mjs";

export async function captureBoundWorkspaceClient({
  mode,
  controller,
  transport,
  indexedDB,
  readIndexedDB,
  name,
  allowTransfer,
  allowRollingTransfer,
  allowBriefTransfer,
  deadlineMs,
  storageDeadlineMs,
  newId,
  sectionsFor,
  rollingAutosave = false,
} = {}) {
  if (!studioModeAllowed(mode)) return null;
  const captured = captureBoundStudioTransport({
    mode,
    controller,
    transport,
    deadlineMs,
    rollingAutosave,
  });
  if (!captured) return null;
  // Browser property getters may themselves throw SecurityError. Read the
  // capability only after the verified lease, inside this failure boundary.
  let storage = indexedDB;
  if (readIndexedDB !== undefined) {
    if (typeof readIndexedDB !== "function" || indexedDB !== undefined) {
      captured.close();
      throw Error("Use one explicit workspace storage source");
    }
    try {
      storage = readIndexedDB();
    } catch {
      storage = undefined;
    }
  }
  let journal;
  try {
    journal = await captureBoundWorkspaceJournal({
      mode,
      controller,
      indexedDB: storage,
      name,
      storageDeadlineMs,
      rollingAutosave,
    });
  } catch (error) {
    captured.close();
    throw error;
  }
  if (!journal) {
    captured.close();
    return null;
  }
  // Hashing/open setup can yield to an identity transition; never return a
  // client that mixes an earlier transport and a later journal capture.
  if (!captured.contextIsCurrent()) {
    captured.close();
    await journal.close();
    return null;
  }
  let closed = false;
  const contextIsCurrent = () => !closed && captured.contextIsCurrent();
  let metadataCapture;
  function captureMetadataJournal() {
    if (!contextIsCurrent()) return Promise.resolve(null);
    return (metadataCapture ??= captureBoundWorkspaceJournal({
      mode,
      controller,
      indexedDB: storage,
      name: name + "-meta",
      storageDeadlineMs,
      recordKind: "metadata",
    })
      .then(async (j) => {
        if (!contextIsCurrent()) {
          await j?.close();
          return null;
        }
        return j;
      })
      .catch(() => null));
  }
  const client = createStudioSaveClient({
    mode,
    ...captured,
    contextIsCurrent,
    journal,
    allowTransfer,
    allowRollingTransfer,
    allowBriefTransfer,
    newId,
    sectionsFor,
    rollingAutosave,
  });
  return Object.freeze({
    client,
    journal,
    // The verified runtime transport still restricts all paths/methods and
    // stamps the captured identity. The server reauthorizes every restore.
    restoreTransport: captured.transport,
    captureMetadataJournal,
    contextIsCurrent,
    close() {
      closed = true;
      captured.close();
      return Promise.all([journal.close(), metadataCapture?.then((j) => j?.close())]);
    },
  });
}
