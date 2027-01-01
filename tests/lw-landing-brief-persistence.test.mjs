import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CONTINUATION_CONSUMED_KEY,
  CONTINUATION_KEY,
  CONTINUATION_PROOF_KEY,
  CONTINUATION_PROOF_TTL_MS,
  CONTINUATION_TTL_MS,
  FUTURE_TOLERANCE_MS,
  LANDING_STATE_KEY,
  clearedTombstone,
  decidePersist,
  decideRestore,
  decideStorageEvent,
  addConsumedContinuation,
  continuationNonce,
  landingStateExpired,
  makeContinuation,
  makeReturnProof,
  nextSavedAt,
  parseConsumedContinuations,
  parseContinuation,
  parseReturnProof,
  parseStoredLandingState,
  GUEST_OWNER,
  SESSION_DRAFT_CONSUMED_KEY,
  SESSION_DRAFT_KEY,
  addConsumedSessionDraft,
  decideAssociationConsumption,
  decideSessionDraft,
  makeSessionDraft,
  parseConsumedSessionDrafts,
  parseSessionDraft,
  sessionDraftOwner,
} from "../public/lw-landing-state.mjs";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const state = (savedAt, brief = "bakery") => JSON.stringify({ brief, savedAt });

// #228/#293 founder corrections (2026-12-29, 2026-12-31): a
// genuine NEW unassociated unfinished brief + inspiration
// persists within the current browser session only
// (sessionStorage, identity-fenced), across refresh/navigation/
// sign-in continuation; a fresh browser session starts empty and
// there is no 7-day generic draft (legacy key retired on sight).
// Project creation/association consumes the home draft; sign-out/
// switch never exposes a prior account's idea.

test("legacy 7-day draft key is retired, never restored or adopted", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.equal(LANDING_STATE_KEY, "lw-landing-state-v1");
  assert.match(landing, /LANDING_STATE_KEY as LEGACY_STATE_KEY/);
  assert.match(landing, /function retireLegacyDraft\(\)/);
  assert.match(landing, /store\.removeItem\(LEGACY_STATE_KEY\)/);
  // No code path writes or restores the legacy global draft.
  assert.doesNotMatch(landing, /setItem\(LEGACY_STATE_KEY/);
  assert.doesNotMatch(landing, /parseStoredLandingState/);
  assert.doesNotMatch(landing, /decideRestore|decidePersist|decideStorageEvent/);
  // Cross-tab legacy writes from an older build are removed, not adopted.
  assert.match(landing, /e\.key === LEGACY_STATE_KEY && e\.newValue != null/);
});

test("typing writes a session-only identity-fenced draft, never a global draft", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.equal(SESSION_DRAFT_KEY, "lw-home-session-draft-v1");
  assert.match(landing, /sessionStore\?\.setItem\(\s+SESSION_DRAFT_KEY,/);
  // Brief content never reaches durable storage; localStorage
  // holds nonce/id tombstones only.
  assert.doesNotMatch(landing, /durableStore\?\.setItem\(SESSION_DRAFT_KEY/);
  assert.doesNotMatch(landing, /localStorage.*setItem|setItem.*brief/);
  assert.match(landing, /function consumeSessionDraft\(\)/);
  assert.match(landing, /function restoreSessionDraft\(\)/);
  assert.match(landing, /function resolveSessionDraft\(identity\)/);
});

test("session draft: owner fencing, hold/discard, consumption tombstones", () => {
  const keyA = JSON.stringify({ ref: "acct-a", epoch: 1 });
  const keyA2 = JSON.stringify({ ref: "acct-a", epoch: 2 });
  const keyB = JSON.stringify({ ref: "acct-b", epoch: 1 });
  const ownerA = sessionDraftOwner(keyA);
  assert.equal(ownerA, sessionDraftOwner(keyA2)); // epoch refresh keeps own draft
  assert.notEqual(ownerA, sessionDraftOwner(keyB));
  assert.equal(sessionDraftOwner(null), null);
  assert.doesNotMatch(ownerA, /acct-a/); // raw ref never stored
  const raw = makeSessionDraft({ brief: "bakery" }, ownerA, NONCE, NOW);
  const parsed = parseSessionDraft(raw, NOW + 8 * DAY); // no 7-day expiry inside session
  assert.equal(parsed.kind, "state");
  assert.equal(parsed.owner, ownerA);
  assert.equal(
    parseSessionDraft(makeSessionDraft({}, "acct:xyz", NONCE, NOW), NOW).kind,
    "invalid",
  );
  assert.equal(parseSessionDraft(state(NOW), NOW).kind, "invalid"); // legacy shape
  assert.equal(parseSessionDraft(null, NOW).kind, "empty");
  // Identity decisions.
  assert.equal(decideSessionDraft(GUEST_OWNER, { kind: "unknown" }), "restore");
  assert.equal(decideSessionDraft(GUEST_OWNER, { kind: "signed-out" }), "restore");
  assert.equal(decideSessionDraft(GUEST_OWNER, { kind: "account", owner: ownerA }), "adopt-rebind");
  assert.equal(decideSessionDraft(ownerA, { kind: "unknown" }), "hold");
  assert.equal(decideSessionDraft(ownerA, { kind: "account", owner: ownerA }), "restore");
  assert.equal(
    decideSessionDraft(ownerA, { kind: "account", owner: sessionDraftOwner(keyB) }),
    "discard",
  );
  assert.equal(decideSessionDraft(ownerA, { kind: "signed-out" }), "discard");
  // Consumption tombstone: id only, no content.
  assert.equal(SESSION_DRAFT_CONSUMED_KEY, "lw-home-session-draft-consumed-v1");
  const consumed = addConsumedSessionDraft(null, NONCE, NOW);
  assert.ok(parseConsumedSessionDrafts(consumed, NOW + 1000)[NONCE]);
  assert.doesNotMatch(consumed, /bakery/);
});

// Dot 8258959681: association consumes only its own dispatched
// draft. A late/duplicate response consumes nothing, and a brief
// changed/newly typed in flight survives as a session draft.
test("association consumption is bound to the dispatched fingerprint", () => {
  const decide = (over) =>
    decideAssociationConsumption({
      dispatchedFingerprint: "fp-bakery",
      currentFingerprint: "fp-bakery",
      accepted: true,
      ...over,
    });
  assert.equal(decide({}), "consume");
  assert.equal(decide({ currentFingerprint: "fp-florist" }), "keep-new-draft");
  assert.equal(decide({ accepted: false }), "ignore-late");
  assert.equal(decide({ dispatchedFingerprint: null }), "ignore-late");
  assert.equal(decide({ dispatchedFingerprint: "" }), "ignore-late");
  // The kept new idea is a normal session draft: it survives a
  // same-session refresh (re-read) and sign-in adoption, while the
  // consumed dispatched lineage stays tombstoned.
  const raw = makeSessionDraft({ brief: "florist" }, GUEST_OWNER, NONCE, NOW);
  const afterRefresh = parseSessionDraft(raw, NOW + 60_000);
  assert.equal(afterRefresh.kind, "state");
  assert.equal(afterRefresh.state.brief, "florist");
  assert.equal(
    decideSessionDraft(GUEST_OWNER, { kind: "account", owner: "acct:x" }),
    "adopt-rebind",
  );
  const consumed = addConsumedSessionDraft(null, NONCE, NOW);
  assert.ok(parseConsumedSessionDrafts(consumed, NOW + 1000)[NONCE]);
  // Host wiring uses the decision in both create paths.
  return read("public/lw-landing.mjs").then((landing) => {
    assert.equal(landing.match(/decideAssociationConsumption\(\{/g).length, 2);
    assert.match(landing, /accepted: progressResult\.accepted/);
    assert.match(landing, /consumption === "keep-new-draft"/);
  });
});

const NONCE = "0123456789abcdef0123456789abcdef";

test("explicit sign-in continuation is a bounded return transaction", () => {
  assert.equal(CONTINUATION_KEY, "lw-landing-continuation-v1");
  assert.equal(CONTINUATION_TTL_MS, 30 * 60 * 1000);
  const raw = makeContinuation({ brief: "bakery", siteName: "Crumb" }, NOW, NONCE);
  const parsed = parseContinuation(raw, NOW + 1000);
  assert.equal(parsed.kind, "state");
  assert.equal(parsed.state.brief, "bakery");
  assert.equal(parsed.nonce, NONCE);
  assert.equal(parsed.state.phase, "to-signin");
  assert.equal(parseContinuation(raw, NOW + CONTINUATION_TTL_MS + 1).kind, "expired");
  assert.equal(parseContinuation(state(NOW), NOW).kind, "invalid"); // legacy, no intent
  assert.equal(
    parseContinuation(JSON.stringify({ brief: "x", intent: "other", savedAt: NOW }), NOW).kind,
    "invalid",
  );
  // Pre-fix records (intent only, no nonce/phase) can never revive.
  assert.equal(
    parseContinuation(JSON.stringify({ brief: "x", intent: "auth-return", savedAt: NOW }), NOW)
      .kind,
    "invalid",
  );
  assert.equal(
    parseContinuation(makeContinuation({ brief: "x" }, NOW + 3600_000, NONCE), NOW).kind,
    "expired",
  );
  assert.equal(parseContinuation("{nope", NOW).kind, "invalid");
  assert.equal(parseContinuation(null, NOW).kind, "empty");
  assert.equal(continuationNonce(raw), NONCE);
});

test("return proof is short-lived and nonce-bound; tombstones prune", () => {
  assert.equal(CONTINUATION_PROOF_KEY, "lw-landing-return-proof-v1");
  assert.equal(CONTINUATION_CONSUMED_KEY, "lw-landing-continuation-consumed-v1");
  assert.equal(CONTINUATION_PROOF_TTL_MS, 2 * 60 * 1000);
  const proof = makeReturnProof(NONCE, NOW);
  assert.deepEqual(parseReturnProof(proof, NOW + 1000), {
    kind: "state",
    nonce: NONCE,
    mintedAt: NOW,
  });
  assert.equal(parseReturnProof(proof, NOW + CONTINUATION_PROOF_TTL_MS + 1).kind, "expired");
  assert.equal(parseReturnProof(null, NOW).kind, "empty");
  assert.equal(parseReturnProof("{nope", NOW).kind, "invalid");
  const consumed = addConsumedContinuation(null, NONCE, NOW);
  assert.ok(parseConsumedContinuations(consumed, NOW + 1000)[NONCE]);
  // Tombstone carries the nonce only, never brief content, and
  // expires with the transaction window.
  assert.doesNotMatch(consumed, /bakery/);
  assert.deepEqual(
    parseConsumedContinuations(consumed, NOW + CONTINUATION_TTL_MS + CONTINUATION_PROOF_TTL_MS + 1),
    {},
  );
});

test("continuation is saved only on explicit sign-in and consumed once", async () => {
  const landing = await read("public/lw-landing.mjs");
  // Saved in the Google-continue handler, nowhere on typing/sync.
  assert.equal(landing.match(/saveContinuation\(\);/g).length, 1);
  assert.match(landing, /sessionStore\?\.setItem\(CONTINUATION_KEY, makeContinuation/);
  assert.doesNotMatch(landing, /durableStore\?\.setItem\(CONTINUATION_KEY/);
  // The nonce travels to sign-in.html in the hash only.
  assert.match(landing, /"\/sign-in\.html#lw-return=" \+ continuationNonceValue/);
  // Consumed (removed) before parse/apply at mount.
  const restore = landing.slice(landing.indexOf("function restoreContinuation()"));
  const removeAt = restore.indexOf("sessionStore?.removeItem(CONTINUATION_KEY)");
  const parseAt = restore.indexOf("parseContinuation(raw, now)");
  assert.ok(removeAt >= 0 && parseAt > removeAt);
  // A record alone never revives: a matching, unexpired return
  // proof for the same nonce, not tombstoned, is required. A
  // plain homepage visit discards the copy (lock probe decides
  // whether a copied tab may end the owner's transaction).
  assert.match(restore, /proof\.kind === "state" &&\s+proof\.nonce === parsed\.nonce/);
  assert.match(restore, /!continuationConsumed\(parsed\.nonce\)/);
  assert.match(restore, /"lw-landing-continuation-" \+ recordNonce/);
  assert.match(restore, /\{ ifAvailable: true \}/);
  // Applied only on the first confirmed signed-in answer; a
  // confirmed signed-out/account-changed answer discards it.
  assert.match(landing, /if \(!v && pendingContinuation\) \{/);
  assert.match(landing, /if \(v && pendingContinuation && composerEmpty\(\)\)/);
  // sign-in.html adopts only the owning tab's transaction and
  // mints the proof only on the server's Google success redirect
  // (#complete) with a verified authenticated session in the
  // lock-holding tab; stored phase "google" on a plain arrival
  // (copied tab while the owner is away at Google) discards only
  // that copy, #signin-failed/cancel end the transaction, and
  // missing Web Locks fails closed on both pages. Hrefs stay
  // plain/independent.
  const signIn = await read("public/sign-in.js");
  assert.match(signIn, /hashNonce === nonce && phase === "to-signin"/);
  assert.match(signIn, /phase === "google" && arrivalHash === "#complete"/);
  assert.match(signIn, /phase === "google" && arrivalHash === "#signin-failed"/);
  assert.match(signIn, /googleReturnVerified && adoptedNonce && adoptedPhase === "google"/);
  assert.match(signIn, /current\.profile\?\.email_verified === true/);
  assert.match(signIn, /makeReturnProof\(adoptedNonce, Date\.now\(\)\)/);
  assert.match(signIn, /typeof navigator\.locks\?\.request !== "function"/);
  assert.match(landing, /typeof globalThis\.navigator\?\.locks\?\.request === "function"/);
  assert.doesNotMatch(signIn, /returningFromGoogle = phase === "google";/);
  assert.match(signIn, /endContinuation\(\);\s+busy = true;/); // cancel
  assert.match(
    signIn,
    /\$\("returnProjects"\)\.addEventListener\("click", \(\) => endContinuation\(\)\)/,
  );
  assert.doesNotMatch(signIn, /returnStudio"\)\.href|returnProjects"\)\.href/);
  const entry = await read("public/lw-landing-entry.mjs");
  assert.match(entry, /r\.status === "signed_out"\) handle\.setSignedIn\(false\)/);
  assert.match(
    entry,
    /r\.status === "account_changed"\) handle\.setSignedIn\(false, "account_changed"\)/,
  );
  assert.match(entry, /handle\.setSignedIn\(false\)/);
});

test("account-changed recheck holds draft unshown; confirmed switch discards", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /function holdSessionDraft\(priorOwner\)/);
  assert.match(landing, /reason === "account_changed" && holdSessionDraft\(priorOwner\)/);
  assert.match(landing, /setSignedIn\(false, "account_changed"\)/);
  assert.doesNotMatch(landing, /previous idea was cleared/);
  assert.match(landing, /progress\.attemptId === attemptId/);
  // Joined actual entry (Dot 8263566300): the held draft clears
  // the composer and disables Create, so page return itself
  // settles the account check and resolves the hold; a repeat
  // account-changed answer never discards it as a sign-out.
  assert.match(landing, /async function recheckHeldSessionDraft\(attempt = 0\)/);
  assert.match(landing, /createController\.settleAccount\(\{\}\)/);
  // Dot 8264178717: a focus/pageshow recheck settling "ready"
  // under the other account must keep the draft held, never
  // discard it; only the owner's identity (or a guest draft's
  // first signed-in account) restores, signed-out discards.
  assert.match(landing, /owner === heldOwner \|\| heldOwner === GUEST_OWNER/);
  assert.doesNotMatch(landing, /else if \(r\?\.status === "ready"\) setSignedIn\(true\)/);
  assert.match(landing, /attempt < 3/);
  assert.match(landing, /void recheckHeldSessionDraft\(\);/);
  assert.match(
    landing,
    /addEventListener\?\.\("focus", \(\) => void recheckHeldSessionDraft\(\)\)/,
  );
  assert.match(landing, /!replaced && reason !== "account_changed"/);
  assert.match(landing, /heldSessionDraft\.draftId !== heldId/);
});

test("Home/navigation keeps session idea; only New website fresh", async () => {
  const landing = await read("public/lw-landing.mjs");
  // Ordinary Home is navigation, not a fresh start.
  assert.doesNotMatch(
    landing,
    /\$\("homeButton"\)\?\.addEventListener\?\.\("click", freshUnlessCreating\)/,
  );
  assert.match(
    landing,
    /\$\("newProjectButton"\)\?\.addEventListener\?\.\("click", freshUnlessCreating\)/,
  );
  // Internal route navigation reuses the Home stage guard without
  // fresh-starting, so Create<->Inspiration keeps brief/staged/notes.
  assert.match(landing, /let internalRouteHome = false;/);
  assert.match(landing, /!internalRouteHome &&/);
  const home = landing.slice(landing.indexOf("function home()"));
  assert.match(
    home,
    /internalRouteHome = true;[\s\S]*?\$\("homeButton"\)\.click\(\);[\s\S]*?internalRouteHome = false;/,
  );
  // Returning via Create from another stage keeps the idea.
  assert.doesNotMatch(landing, /if \(returning\) freshStart\(false\);/);
  // Logout/account switch clears idea, continuation, session draft.
  assert.match(
    landing,
    /if \(replaced\) \{[\s\S]*?clearComposer\(\);[\s\S]*?clearContinuation\(\);[\s\S]*?consumeSessionDraft\(\);/,
  );
  // Project association consumes the home draft.
  assert.match(landing, /r\?\.handoff\?\.projectId/);
  assert.match(landing, /Project created\/associated: consume the home draft/);
});

test("clarify Dismiss/Escape keeps the typed goal for reopening", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.equal(landing.match(/lw-landing-clarify-goal"\)\.value = ""/g).length, 1);
  assert.match(
    landing,
    /if \(!\$\("lw-landing-clarify-goal"\)\.value\) clarifyType = selectedTemplate;/,

  );
});

test("copy is truthful: session-only idea, no 7-day restore claim anywhere public", async () => {
  const [html, landing, privacy] = await Promise.all([
    read("public/index.html"),
    read("public/lw-landing.mjs"),
    read("public/privacy.html"),
  ]);
  assert.match(html, /your unfinished idea stays in this browser session until you create\s+it/);
  assert.match(landing, /your unfinished idea stays in this browser session until you create it/);
  assert.doesNotMatch(html + landing, /restored in this browser for up to 7 days/);
  assert.doesNotMatch(html + landing, /stays in this tab/);
  // #64 privacy copy reconciliation: the privacy page makes no
  // brief-restore claim; its seven-day line is expired sessions.
  assert.doesNotMatch(privacy, /brief|idea.*restored|draft.*browser/i);
  assert.match(privacy, /Expired public sessions are targeted for cleanup after seven days/);
});

test("missing, invalid, or far-future legacy savedAt is classified expired", () => {
  for (const bad of [undefined, null, "yesterday", NaN, Infinity, NOW + FUTURE_TOLERANCE_MS + 1])
    assert.equal(landingStateExpired(bad, NOW), true, String(bad));
  assert.equal(landingStateExpired(NOW, NaN), true);
  assert.equal(landingStateExpired(NOW + 1, NOW), false);
});

// Legacy classification helpers below are retained so an older
// tab's value is classified (and retired) exactly; landing no
// longer adopts any of these outcomes. Assertions retained from
// the former 7-day persistence suite, reframed for retirement.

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

test("mount/pageshow retire legacy without rehydrating storage", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /function restoreContinuation\(\) \{\s+retireLegacyDraft\(\);/);
  assert.doesNotMatch(landing, /function restore\(\)/);
  // No durable-object shortcut claiming retention.
  assert.doesNotMatch(landing, /persistenceMode/);
});

test("legacy copies in either store are discarded, never migrated", async () => {
  // Former durable/session winner + migration behaviour is gone:
  // both stores' legacy values are removed on sight, so a stale
  // session copy cannot restore after any window.
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /for \(const store of \[durableStore, sessionStore\]\)/);
  assert.doesNotMatch(landing, /migrat/);
  // Pure classification behind it is unchanged.
  const legacy = parseStoredLandingState(JSON.stringify({ brief: "legacy" }), NOW);
  const live = parseStoredLandingState(state(NOW - 1000), NOW);
  const cleared = parseStoredLandingState(clearedTombstone(NOW, NOW - 1000), NOW);
  const staleSession = parseStoredLandingState(state(NOW - 5000, "stale"), NOW);
  assert.equal(decideRestore({ durable: live, session: legacy }).source, "durable");
  assert.equal(decideRestore({ durable: cleared, session: staleSession }).source, "durable");
});

test("photo inspiration is never saved in the session draft (#176 + #228)", async () => {
  const landing = await read("public/lw-landing.mjs");
  assert.match(landing, /stagedRefs\(\)\.filter\(\(r\) => !isPhoto\(r\)\)/);
  assert.match(landing, /committedRefs\(\)\.filter\(\(r\) => !isPhoto\(r\)\)/);
  assert.match(landing, /!r\.url\.startsWith\("photo:"\)/);
});
