import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  FUTURE_TOLERANCE_MS,
  LANDING_STATE_KEY,
  LANDING_STATE_RETENTION_MS,
  clearedTombstone,
  decidePersist,
  decideRestore,
  decideStorageEvent,
  landingStateExpired,
  nextSavedAt,
  parseStoredLandingState,
} from "../public/lw-landing-state.mjs";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const state = (savedAt, brief = "bakery") => JSON.stringify({ brief, savedAt });

test("brief retention is exactly 7 days", () => {
  assert.equal(LANDING_STATE_RETENTION_MS, 7 * DAY);
  assert.equal(landingStateExpired(NOW, NOW), false);
  assert.equal(landingStateExpired(NOW - 7 * DAY, NOW), false);
  assert.equal(landingStateExpired(NOW - 7 * DAY - 1, NOW), true);
  assert.equal(landingStateExpired(NOW - 30 * DAY, NOW), true);
});

test("missing, invalid, or far-future savedAt never restores", () => {
  for (const bad of [undefined, null, "yesterday", NaN, Infinity, NOW + FUTURE_TOLERANCE_MS + 1])
    assert.equal(landingStateExpired(bad, NOW), true, String(bad));
  assert.equal(landingStateExpired(NOW, NaN), true);
  // Monotonic-bump values slightly ahead of the clock stay live.
  assert.equal(landingStateExpired(NOW + 1, NOW), false);
});

test("landing persists to localStorage with savedAt, migrates legacy session", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /const durableStore = storage \?\? safeStorage\("localStorage"\)/);
  assert.match(landing, /const sessionStore = storage \? null : safeStorage\("sessionStorage"\)/);
  assert.match(landing, /savedAt,/);
  assert.match(landing, /parseStoredLandingState\(store\?\.getItem\(STATE_KEY\), Date\.now\(\)\)/);
  // Session copy is dropped only after the durable write succeeds,
  // so a failed migration never loses the existing brief.
  const durableWrite = landing.indexOf("durableStore.setItem(STATE_KEY, raw)");
  const sessionDrop = landing.indexOf("sessionStore?.removeItem(STATE_KEY)", durableWrite);
  assert.ok(durableWrite >= 0 && sessionDrop > durableWrite);
  assert.equal(LANDING_STATE_KEY, "lw-landing-state-v1");
});

test("durable-storage failure falls back to session-only with truthful copy", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /sessionStore\.setItem\(STATE_KEY, raw\)/);
  assert.match(landing, /setPersistenceMode\("session"\)/);
  assert.match(landing, /setPersistenceMode\("none"\)/);
  assert.match(landing, /your idea is kept only for this browser session/);
  assert.match(landing, /your idea can't be saved in this browser, so keep this tab open/);
});

test("clarify Dismiss/Escape keeps the typed goal for reopening", async () => {
  const landing = await read("public/lw-landing.mjs");
  // Only a successful Apply clears the goal; open/dismiss/cancel do not.
  assert.equal(landing.match(/lw-landing-clarify-goal"\)\.value = ""/g).length, 1);
  assert.match(
    landing,
    /if \(!\$\("lw-landing-clarify-goal"\)\.value\) clarifyType = selectedTemplate;/,
  );
});

test("clearing the composer writes a tombstone, never keeps an empty brief", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(
    landing,
    /const empty =\s+!brief\.value &&\s+!siteName &&\s+selectedTemplate < 0 &&\s+inspireRefs\.every\(isPhoto\) &&\s+!libraryFeatures\.length;/,
  );
  assert.match(landing, /clearedTombstone\(Date\.now\(\), lastKnownSavedAt\)/);
  const tomb = JSON.parse(clearedTombstone(NOW, NOW - 1000));
  assert.equal(tomb.cleared, true);
  assert.equal("brief" in tomb, false);
});

test("copy states the 7-day restore window, not guaranteed deletion", async () => {
  const [html, landing] = await Promise.all([
    read("public/index.html"),
    read("public/lw-landing.mjs"),
  ]);
  assert.match(html, /your idea can be restored in this browser for up to 7 days/);
  assert.match(landing, /your idea can be restored in this browser for up to 7 days/);
  assert.doesNotMatch(html + landing, /kept in this browser for 7 days/);
  assert.doesNotMatch(html + landing, /your idea stays right here/);
});

test("mount/pageshow restore without re-saving; storage event adopts", async () => {
  const landing = await read("public/lw-landing.mjs");
  // Bare pageshow/popstate and initial mount sync without persist,
  // so a stale tab cannot resurrect a cleared/expired brief and
  // visits do not slide the 7-day window.
  assert.equal(landing.match(/sync\(false\)/g).length, 4);
  assert.match(landing, /addEventListener\?\.\("storage", \(e\) => \{/);
  assert.match(landing, /if \(e\.key !== STATE_KEY\) return;/);
  assert.match(landing, /decideStorageEvent\(\{/);
  assert.match(landing, /Updated in another tab\./);
  // Absent stored state clears stale fields (Job two-tab HOLD),
  // unless nothing could be saved in this tab.
  assert.match(
    landing,
    /persistenceMode !== "none" && settled\(durable\.kind\) && settled\(session\.kind\)/,
  );
  assert.match(landing, /if \(e\.newValue == null\) \{/);
});

// Two-tab guard cases (acceptance addition 8129616777), ported
// from the verified standalone model into the integrated module.

test("older tab cannot resurrect a brief cleared in another tab", () => {
  const stored = parseStoredLandingState(clearedTombstone(NOW, NOW - 1000), NOW);
  assert.equal(stored.kind, "cleared");
  const d = decidePersist({ lastKnownSavedAt: NOW - 5000, stored });
  assert.equal(d.action, "adopt-clear");
});

test("older tab cannot overwrite newer work from another tab", () => {
  const stored = parseStoredLandingState(state(NOW, "newer brief"), NOW);
  const d = decidePersist({ lastKnownSavedAt: NOW - 5000, stored });
  assert.equal(d.action, "adopt");
  assert.equal(d.stored.state.brief, "newer brief");
});

test("tab that wrote last may keep writing", () => {
  const stored = parseStoredLandingState(state(NOW - 1000), NOW);
  assert.equal(decidePersist({ lastKnownSavedAt: NOW - 1000, stored }).action, "write");
});

test("after adopting a clear, fresh typing writes normally", () => {
  const cleared = parseStoredLandingState(clearedTombstone(NOW, NOW - 1000), NOW);
  assert.equal(
    decidePersist({ lastKnownSavedAt: cleared.savedAt, lastKnownRaw: cleared.raw, stored: cleared })
      .action,
    "write",
  );
});

test("storage event: clear in another tab empties this tab", () => {
  const stored = parseStoredLandingState(clearedTombstone(NOW, NOW - 1000), NOW);
  assert.equal(decideStorageEvent({ lastKnownSavedAt: NOW - 5000, stored }).action, "adopt-clear");
});

test("storage event: own/older writes are ignored", () => {
  const stored = parseStoredLandingState(state(NOW - 1000), NOW);
  assert.equal(decideStorageEvent({ lastKnownSavedAt: NOW - 1000, stored }).action, "ignore");
  assert.equal(decideStorageEvent({ lastKnownSavedAt: NOW, stored }).action, "ignore");
});

test("empty storage never blocks a write (first visit / expiry cleanup)", () => {
  const stored = parseStoredLandingState(null, NOW);
  assert.equal(decidePersist({ lastKnownSavedAt: NOW - 5000, stored }).action, "write");
});

test("expired tombstone/state does not block or resurrect", () => {
  const old = NOW - 8 * DAY;
  assert.equal(parseStoredLandingState(clearedTombstone(old, old - 1), NOW).kind, "expired");
  assert.equal(parseStoredLandingState(state(old), NOW).kind, "expired");
});

test("legacy session state (no savedAt) is classified, not blocked", () => {
  const stored = parseStoredLandingState(JSON.stringify({ brief: "legacy" }), NOW);
  assert.equal(stored.kind, "legacy");
  assert.equal(decidePersist({ lastKnownSavedAt: null, stored }).action, "write");
});

test("savedAt is monotonic across same-millisecond writes", () => {
  assert.equal(nextSavedAt(NOW, NOW), NOW + 1);
  assert.equal(nextSavedAt(NOW, null), NOW);
  const t = JSON.parse(clearedTombstone(NOW, NOW));
  assert.equal(t.savedAt, NOW + 1);
  assert.equal("brief" in t, false);
});

test("invalid stored JSON is classified invalid, never adopted", () => {
  const stored = parseStoredLandingState("{nope", NOW);
  assert.equal(stored.kind, "invalid");
  assert.equal(decidePersist({ lastKnownSavedAt: NOW, stored }).action, "write");
});

test("expired stored state newer than last-known is never adopted", () => {
  const old = NOW - 8 * DAY;
  const stored = parseStoredLandingState(state(old, "stale brief"), NOW);
  assert.equal(stored.kind, "expired");
  assert.equal(decidePersist({ lastKnownSavedAt: old - 5000, stored }).action, "write");
  assert.equal(decideStorageEvent({ lastKnownSavedAt: old - 5000, stored }).action, "ignore");
});

test("future-dated stored state/clear is never adopted", () => {
  const future = NOW + 60 * 60 * 1000;
  const storedState = parseStoredLandingState(state(future, "from the future"), NOW);
  assert.equal(storedState.kind, "expired");
  assert.equal(
    decidePersist({ lastKnownSavedAt: NOW - 5000, stored: storedState }).action,
    "write",
  );
  const storedClear = parseStoredLandingState(
    JSON.stringify({ cleared: true, savedAt: future }),
    NOW,
  );
  assert.equal(
    decidePersist({ lastKnownSavedAt: NOW - 5000, stored: storedClear }).action,
    "write",
  );
});

test("array JSON is invalid, not legacy", () => {
  assert.equal(parseStoredLandingState("[]", NOW).kind, "invalid");
  assert.equal(parseStoredLandingState("[1,2]", NOW).kind, "invalid");
});

test("same-millisecond tie: other tab's bytes win, own bytes write", () => {
  const ownRaw = state(NOW, "mine");
  const otherRaw = state(NOW, "theirs");
  const storedOther = parseStoredLandingState(otherRaw, NOW);
  assert.equal(
    decidePersist({ lastKnownSavedAt: NOW, lastKnownRaw: ownRaw, stored: storedOther }).action,
    "adopt",
  );
  assert.equal(
    decideStorageEvent({ lastKnownSavedAt: NOW, lastKnownRaw: ownRaw, stored: storedOther }).action,
    "adopt",
  );
  const storedOwn = parseStoredLandingState(ownRaw, NOW);
  assert.equal(
    decidePersist({ lastKnownSavedAt: NOW, lastKnownRaw: ownRaw, stored: storedOwn }).action,
    "write",
  );
  assert.equal(
    decideStorageEvent({ lastKnownSavedAt: NOW, lastKnownRaw: ownRaw, stored: storedOwn }).action,
    "ignore",
  );
});

test("same-millisecond tie: clear tombstone from other tab wins", () => {
  const ownRaw = state(NOW, "mine");
  const stored = parseStoredLandingState(JSON.stringify({ cleared: true, savedAt: NOW }), NOW);
  assert.equal(
    decidePersist({ lastKnownSavedAt: NOW, lastKnownRaw: ownRaw, stored }).action,
    "adopt-clear",
  );
});

test("tie without lastKnownRaw keeps legacy write behaviour", () => {
  const stored = parseStoredLandingState(state(NOW, "theirs"), NOW);
  assert.equal(decidePersist({ lastKnownSavedAt: NOW, stored }).action, "write");
});

test("monotonic-bump tombstone is readable in the same millisecond", () => {
  const stored = parseStoredLandingState(clearedTombstone(NOW, NOW), NOW);
  assert.equal(stored.kind, "cleared");
  assert.equal(decidePersist({ lastKnownSavedAt: NOW - 5000, stored }).action, "adopt-clear");
  assert.equal(decideStorageEvent({ lastKnownSavedAt: NOW - 5000, stored }).action, "adopt-clear");
});

test("slightly future-dated state within tolerance is live, beyond is not", () => {
  const soon = parseStoredLandingState(state(NOW + 30 * 1000, "bumped"), NOW);
  assert.equal(soon.kind, "state");
  assert.equal(decidePersist({ lastKnownSavedAt: NOW - 5000, stored: soon }).action, "adopt");
  const far = parseStoredLandingState(state(NOW + 61 * 1000, "too far"), NOW);
  assert.equal(far.kind, "expired");
  assert.equal(decidePersist({ lastKnownSavedAt: NOW - 5000, stored: far }).action, "write");
});

test("non-finite clock never produces a NaN/null savedAt", () => {
  assert.equal(nextSavedAt(NaN, NOW), NOW + 1);
  assert.equal(nextSavedAt(Infinity, NOW), NOW + 1);
  const t = JSON.parse(clearedTombstone(NaN, NOW));
  assert.equal(t.savedAt, NOW + 1);
  assert.equal(parseStoredLandingState(clearedTombstone(NaN, NOW - 1000), NOW).kind, "cleared");
});

// Dot QA 8138583876: session-fallback restore must not lose to an
// older durable copy, must not claim durable retention before a
// durable write succeeds, and migration is attempted on mount.
test("newer session fallback wins over older durable copy on restore", () => {
  const durable = parseStoredLandingState(state(NOW - 5000, "old durable"), NOW);
  const session = parseStoredLandingState(state(NOW - 1000, "newer session"), NOW);
  const d = decideRestore({ durable, session });
  assert.equal(d.source, "session");
  assert.equal(d.stored.state.brief, "newer session");
  assert.equal(d.migrate, true);
  // And the reverse: newer durable beats an older session copy.
  assert.equal(decideRestore({ durable: session, session: durable }).source, "durable");
  // Same-millisecond differing bytes: session fallback is latest local intent.
  const tieD = parseStoredLandingState(state(NOW, "durable tie"), NOW);
  const tieS = parseStoredLandingState(state(NOW, "session tie"), NOW);
  assert.equal(decideRestore({ durable: tieD, session: tieS }).source, "session");
  assert.equal(decideRestore({ durable: tieD, session: tieD }).source, "durable");
});

test("newer clear tombstone in either store beats older state", () => {
  const old = parseStoredLandingState(state(NOW - 5000), NOW);
  const cleared = parseStoredLandingState(clearedTombstone(NOW - 1000, null), NOW);
  assert.equal(decideRestore({ durable: old, session: cleared }).source, "session");
  assert.equal(decideRestore({ durable: cleared, session: old }).source, "durable");
});

test("legacy session migrates only without a live durable copy", () => {
  const legacy = parseStoredLandingState(JSON.stringify({ brief: "legacy" }), NOW);
  const empty = parseStoredLandingState(null, NOW);
  const live = parseStoredLandingState(state(NOW - 1000), NOW);
  const expired = parseStoredLandingState(state(NOW - 8 * DAY), NOW);
  assert.deepEqual(
    (({ source, migrate }) => ({ source, migrate }))(
      decideRestore({ durable: empty, session: legacy }),
    ),
    { source: "session", migrate: true },
  );
  assert.equal(decideRestore({ durable: expired, session: legacy }).source, "session");
  assert.equal(decideRestore({ durable: live, session: legacy }).source, "durable");
  assert.equal(decideRestore({ durable: empty, session: empty }).source, "none");
  assert.equal(decideRestore({ durable: expired, session: expired }).source, "none");
});

test("restore sets session mode before migration and preserves savedAt", async () => {
  const landing = await read("public/lw-landing.mjs");
  const restore = landing.slice(landing.indexOf("function restore()"));
  const sessionMode = restore.indexOf('setPersistenceMode("session")');
  const migrateWrite = restore.indexOf("durableStore.setItem(STATE_KEY, migratedRaw)");
  assert.ok(sessionMode >= 0 && migrateWrite > sessionMode);
  // Migration copies the exact session bytes (original savedAt kept,
  // window does not slide); session copy dropped only after success.
  assert.match(restore, /stored\.kind === "legacy"[\s\S]*?: stored\.raw;/);
  const sessionDrop = restore.indexOf("sessionStore?.removeItem(STATE_KEY)", migrateWrite);
  assert.ok(sessionDrop > migrateWrite);
  // No durable-object-exists shortcut claiming durable retention.
  assert.doesNotMatch(landing, /if \(!durableStore\) persistenceMode = "session"/);
});

test("durable winner discards the losing stale session copy", async () => {
  // Dot #58 QA (8140970374): when a validated durable copy or clear
  // wins over a stale legacy session copy, restore must remove the
  // losing session copy, or the un-timestamped legacy brief could
  // restore again after the durable window expires. Both
  // durable-winner branches discard; a winning session copy is
  // still kept when migration fails (asserted above).
  const landing = await read("public/lw-landing.mjs");
  const restore = landing.slice(landing.indexOf("function restore()"));
  const durableBranch = restore.indexOf('if (decision.source === "durable")');
  const sessionBranch = restore.indexOf('if (decision.source === "session")');
  const firstDiscard = restore.indexOf("sessionStore?.removeItem(STATE_KEY)", durableBranch);
  assert.ok(durableBranch >= 0 && firstDiscard > durableBranch && firstDiscard < sessionBranch);
  assert.match(restore, /if \(session\.kind !== "empty"\) \{/);
  const freshBranch = restore.indexOf('if (freshDecision.source === "durable")');
  const migrateWrite = restore.indexOf("durableStore.setItem(STATE_KEY, migratedRaw)");
  const freshDiscard = restore.indexOf("sessionStore?.removeItem(STATE_KEY)", freshBranch);
  assert.ok(freshBranch >= 0 && freshDiscard > freshBranch && freshDiscard < migrateWrite);
  // Pure decision behind it: live durable beats legacy session, and
  // a durable clear tombstone beats a stale session state.
  const legacy = parseStoredLandingState(JSON.stringify({ brief: "legacy" }), NOW);
  const live = parseStoredLandingState(state(NOW - 1000), NOW);
  const cleared = parseStoredLandingState(clearedTombstone(NOW, NOW - 1000), NOW);
  const staleSession = parseStoredLandingState(state(NOW - 5000, "stale"), NOW);
  assert.equal(decideRestore({ durable: live, session: legacy }).source, "durable");
  assert.equal(decideRestore({ durable: cleared, session: staleSession }).source, "durable");
});
