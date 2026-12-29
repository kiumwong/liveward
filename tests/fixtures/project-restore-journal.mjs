// Shared synthetic pending-save port, matching the existing five-field journal API.
export function fixtureRestoreJournal() {
  const records = new Map();
  return {
    async read(projectId) {
      return records.get(projectId) ?? null;
    },
    async reserve(record) {
      if (records.has(record.projectId)) return false;
      records.set(record.projectId, structuredClone(record));
      return true;
    },
    async clear(projectId, operationId) {
      if (records.get(projectId)?.operationId !== operationId) return false;
      records.delete(projectId);
      return true;
    },
  };
}
