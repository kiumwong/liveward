export function fakeCreationIndexedDB() {
  const dbs = new Map();
  return {
    open(name) {
      const req = {};
      queueMicrotask(() => {
        let rows = dbs.get(name);
        const fresh = !rows;
        if (fresh) {
          rows = new Map();
          dbs.set(name, rows);
        }
        req.result = {
          createObjectStore() {},
          close() {},
          transaction() {
            const tx = {};
            let pending = 0;
            const finish = () => {
              if (!pending)
                queueMicrotask(() => {
                  if (!pending) tx.oncomplete?.();
                });
            };
            const request = (fn) => {
              const result = {};
              pending++;
              queueMicrotask(() => {
                try {
                  result.result = fn();
                  result.onsuccess?.();
                } catch (e) {
                  tx.error = e;
                  tx.onerror?.();
                } finally {
                  pending--;
                  finish();
                }
              });
              return result;
            };
            return Object.assign(tx, {
              objectStore() {
                return {
                  get: (id) => request(() => structuredClone(rows.get(id))),
                  add: (value) =>
                    request(() => {
                      if (rows.has(value.projectId)) throw Error("duplicate");
                      rows.set(value.projectId, structuredClone(value));
                    }),
                  delete: (id) => request(() => rows.delete(id)),
                };
              },
            });
          },
        };
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
    records: () => [...dbs.values()].flatMap((rows) => [...rows.values()]),
  };
}
