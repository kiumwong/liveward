// Local SQLite contract only; inputs come from verified server context.
// Time for this storage boundary is milliseconds, not OAuth seconds.
export function initClaim(db) {
  db.exec(`
    CREATE TABLE identities (issuer TEXT NOT NULL, subject TEXT NOT NULL,
      account_id TEXT UNIQUE NOT NULL, active INTEGER NOT NULL,
      PRIMARY KEY(issuer,subject)) STRICT;
    CREATE TABLE admissions (guest TEXT PRIMARY KEY, active INTEGER NOT NULL,
      expires INTEGER NOT NULL) STRICT;
    CREATE TABLE sessions (digest TEXT PRIMARY KEY, kind TEXT NOT NULL,
      owner TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL) STRICT;
    CREATE TABLE projects (id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL,
      draft TEXT NOT NULL, version INTEGER NOT NULL, live TEXT) STRICT;
    CREATE TABLE handoffs (id TEXT PRIMARY KEY, session TEXT NOT NULL,
      project TEXT NOT NULL, draft TEXT NOT NULL, version INTEGER NOT NULL,
      expires INTEGER NOT NULL, state TEXT NOT NULL) STRICT;
    CREATE TABLE outcomes (id TEXT PRIMARY KEY, account TEXT NOT NULL,
      project TEXT NOT NULL, draft TEXT NOT NULL, version INTEGER NOT NULL) STRICT;
  `);
}

// One transaction: revalidate the consumed callback's bound context,
// current admission, exact frozen project version and verified identity.
// An ordinary session rotation must never change principal kind.
export function claim(db, input) {
  const { verified, previousDigest, newDigest, accountId, now, expiresAt } = input;
  if (
    verified?.status !== "identity_verified" ||
    verified.sessionDigest !== previousDigest ||
    verified.identity?.issuer !== "https://accounts.google.com" ||
    typeof verified.identity.subject !== "string" ||
    !verified.identity.subject ||
    typeof accountId !== "string" ||
    !accountId ||
    typeof newDigest !== "string" ||
    !newDigest ||
    newDigest === previousDigest ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt - now > 86400000
  ) {
    return false;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        `SELECT h.id, h.project, h.draft, h.version, s.owner AS guest
      FROM handoffs h JOIN sessions s ON s.digest=h.session
      JOIN admissions a ON a.guest=s.owner JOIN projects p ON p.id=h.project
      WHERE h.id=? AND h.session=? AND h.state='pending' AND h.expires>?
      AND s.kind='guest' AND s.revoked=0 AND s.expires>? AND a.active=1 AND a.expires>?
      AND p.kind='guest' AND p.owner=s.owner AND p.draft=h.draft AND p.version=h.version
      AND p.live IS NULL`,
      )
      .get(verified.handoffId, previousDigest, now, now, now);
    if (!row) {
      db.exec("ROLLBACK");
      return false;
    }
    const { issuer, subject } = verified.identity;
    let identity = db
      .prepare("SELECT account_id,active FROM identities WHERE issuer=? AND subject=?")
      .get(issuer, subject);
    if (!identity) {
      // accountId is a fresh server-generated ID, never a request field.
      db.prepare("INSERT INTO identities VALUES(?,?,?,1)").run(issuer, subject, accountId);
      identity = { account_id: accountId, active: 1 };
    }
    if (identity.active !== 1) {
      db.exec("ROLLBACK");
      return false;
    }
    const account = identity.account_id;
    const requireOne = (result) => {
      if (result.changes !== 1) throw Error("Claim invariant");
    };
    requireOne(
      db
        .prepare(
          "UPDATE projects SET kind='account',owner=? WHERE id=? AND kind='guest' AND owner=? AND draft=? AND version=? AND live IS NULL",
        )
        .run(account, row.project, row.guest, row.draft, row.version),
    );
    requireOne(
      db.prepare("UPDATE handoffs SET state='claimed' WHERE id=? AND state='pending'").run(row.id),
    );
    requireOne(
      db.prepare("UPDATE sessions SET revoked=1 WHERE digest=? AND revoked=0").run(previousDigest),
    );
    db.prepare("INSERT INTO sessions VALUES(?, 'account', ?, ?, 0)").run(
      newDigest,
      account,
      expiresAt,
    );
    db.prepare("INSERT INTO outcomes VALUES(?,?,?,?,?)").run(
      row.id,
      account,
      row.project,
      row.draft,
      row.version,
    );
    db.exec("COMMIT");
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
