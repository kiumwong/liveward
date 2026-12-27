import { DatabaseSync } from "node:sqlite";

// Minimal D1-shaped shim over node:sqlite for local tests only. It is not
// evidence of D1 behaviour under real concurrency.
export function sqliteD1(schema, path = ":memory:") {
  const db = new DatabaseSync(path);
  for (const sql of schema) db.exec(sql);
  return {
    raw: db,
    // D1 runs a batch as one transaction: all statements or none.
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      const bound = {
        bind(...values) {
          args = values;
          return bound;
        },
        async first() {
          const row = stmt.get(...args);
          return row ? { ...row } : null;
        },
        async all() {
          return { results: stmt.all(...args).map((r) => ({ ...r })) };
        },
        async run() {
          const r = stmt.run(...args);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
      return bound;
    },
  };
}
