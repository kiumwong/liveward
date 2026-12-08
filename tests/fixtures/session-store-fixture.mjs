// Local SQLite adapter experiment only. Not a D1 adapter, migration, or route.
// Identity creation/guest admission/verified OAuth handoff are external to
// this fixture. Ordinary rotation cannot transfer a session between principals.
export function initializeSessionFixture(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE principals (
      kind TEXT NOT NULL CHECK(kind IN ('guest','account')),
      id TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
      role TEXT CHECK(role IN ('member','founder')), expires_at INTEGER,
      PRIMARY KEY(kind,id),
      CHECK((kind='guest' AND role IS NULL AND expires_at IS NOT NULL)
         OR (kind='account' AND role IS NOT NULL AND expires_at IS NULL))
    ) STRICT;
    CREATE TABLE sessions (
      digest TEXT PRIMARY KEY, kind TEXT NOT NULL, principal_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
      FOREIGN KEY(kind,principal_id) REFERENCES principals(kind,id)
    ) STRICT;
  `);
}

export function sessionStoreFixture(db) {
  return {
    async lookupActive(digest) {
      const row = db
        .prepare(
          `
        SELECT s.kind, s.principal_id, s.expires_at, s.revoked,
               p.active, p.role, p.expires_at AS principal_expiry
        FROM sessions s JOIN principals p ON p.kind=s.kind AND p.id=s.principal_id
        WHERE s.digest=?
      `,
        )
        .get(digest);
      if (!row) return null;
      return {
        principalId: row.principal_id,
        principalKind: row.kind,
        expiresAt: row.expires_at,
        revoked: row.revoked === 1,
        principal: {
          kind: row.kind,
          id: row.principal_id,
          active: row.active === 1,
          role: row.role,
          expiresAt: row.principal_expiry,
        },
      };
    },
    async rotate({ digest, previousDigest, principal, now, expiresAt }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = db
          .prepare(
            `SELECT * FROM principals WHERE kind=? AND id=? AND active=1
          AND (kind='account' OR expires_at>?)`,
          )
          .get(principal.kind, principal.id, now);
        if (!current || (current.kind === "guest" && expiresAt > current.expires_at)) {
          db.exec("ROLLBACK");
          return false;
        }
        if (previousDigest !== null) {
          const retired = db
            .prepare(
              `UPDATE sessions SET revoked=1 WHERE digest=? AND kind=?
            AND principal_id=? AND revoked=0 AND expires_at>?`,
            )
            .run(previousDigest, principal.kind, principal.id, now);
          if (retired.changes !== 1) {
            db.exec("ROLLBACK");
            return false;
          }
        }
        db.prepare("INSERT INTO sessions(digest,kind,principal_id,expires_at) VALUES(?,?,?,?)").run(
          digest,
          principal.kind,
          principal.id,
          expiresAt,
        );
        db.exec("COMMIT");
        return true;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async revoke(digest, principal) {
      return (
        db
          .prepare(
            `UPDATE sessions SET revoked=1 WHERE digest=? AND kind=?
        AND principal_id=? AND revoked=0`,
          )
          .run(digest, principal.kind, principal.id).changes === 1
      );
    },
  };
}
