import { DatabaseSync } from "node:sqlite";
import { createGoogleIntent } from "../../src/auth/google-identity.mjs";
import { digestToken } from "../../src/auth/session.mjs";

// Local-only SQLite fixture. This is not a D1 adapter or OAuth callback.
// Bind intent to the initiating authenticated guest session's digest and
// frozen handoff identity. Caller must revalidate session and project state
// at claim/rotation; consuming an intent does not authorize either write.
export function createIntentFixture(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_intents (
    state_digest TEXT PRIMARY KEY, session_digest TEXT NOT NULL,
    handoff_id TEXT NOT NULL, nonce TEXT NOT NULL, verifier TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  const validBinding = (sessionDigest, handoffId, now) =>
    typeof sessionDigest === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(sessionDigest) &&
    typeof handoffId === "string" &&
    /^[A-Za-z0-9_-]{16,128}$/.test(handoffId) &&
    Number.isSafeInteger(now) &&
    now >= 0;
  return {
    async create({ sessionDigest, handoffId, now }) {
      if (!validBinding(sessionDigest, handoffId, now)) throw Error("Invalid intent binding");
      const intent = await createGoogleIntent(now);
      const stateDigest = await digestToken(intent.state);
      db.prepare("INSERT INTO oauth_intents VALUES (?, ?, ?, ?, ?, ?)").run(
        stateDigest,
        sessionDigest,
        handoffId,
        intent.nonce,
        intent.verifier,
        intent.expiresAt,
      );
      // Never return the verifier to the browser.
      // eslint-disable-next-line no-unused-vars -- omits the verifier by design
      const { verifier: _verifier, ...publicIntent } = intent;
      return publicIntent;
    },
    async consume({ state, sessionDigest, handoffId, now }) {
      if (!validBinding(sessionDigest, handoffId, now)) return null;
      const digest = await digestToken(state);
      if (!digest) return null;
      // Single conditional delete with RETURNING, one winner. A lost result
      // does not permit re-exchange; restart authorization instead.
      const result = db
        .prepare(
          "DELETE FROM oauth_intents WHERE state_digest=? AND session_digest=? AND handoff_id=? AND expires_at>? RETURNING nonce, verifier, expires_at AS expiresAt",
        )
        .get(digest, sessionDigest, handoffId, now);
      return result ? { ...result } : null;
    },
    prune(now) {
      if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid time");
      return db.prepare("DELETE FROM oauth_intents WHERE expires_at<=?").run(now).changes;
    },
    close() {
      db.close();
    },
  };
}
