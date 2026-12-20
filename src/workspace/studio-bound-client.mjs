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
  name,
  allowTransfer,
  deadlineMs,
  storageDeadlineMs,
  newId,
} = {}) {
  if (mode !== "test") return null;
  const captured = captureBoundStudioTransport({ mode, controller, transport, deadlineMs });
  if (!captured) return null;
  const journal = await captureBoundWorkspaceJournal({
    mode,
    controller,
    indexedDB,
    name,
    storageDeadlineMs,
  });
  if (!journal) return null;
  // Hashing/open setup can yield to an identity transition; never return a
  // client that mixes an earlier transport and a later journal capture.
  if (!captured.contextIsCurrent()) {
    await journal.close();
    return null;
  }
  let closed = false;
  const contextIsCurrent = () => !closed && captured.contextIsCurrent();
  const client = createStudioSaveClient({
    mode,
    ...captured,
    contextIsCurrent,
    journal,
    allowTransfer,
    newId,
  });
  return Object.freeze({
    client,
    journal,
    contextIsCurrent,
    close() {
      closed = true;
      return journal.close();
    },
  });
}
