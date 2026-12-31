import { createPublicAuthClient } from "/studio-public-auth.js";
import {
  CONTINUATION_CONSUMED_KEY,
  CONTINUATION_KEY,
  CONTINUATION_PROOF_KEY,
  addConsumedContinuation,
  continuationNonce,
  makeReturnProof,
  parseConsumedContinuations,
  parseContinuation,
} from "/lw-landing-state.mjs";
const client = createPublicAuthClient({ origin: location.origin });
const $ = (id) => document.getElementById(id);
const status = (text) => {
  $("accountStatus").textContent = text;
};
let widget = null,
  busy = false,
  challenge = null,
  provider = null;
// Bounded sign-in return transaction (#228, Dot 8238778815 and
// 8239904302). This page adopts a landing continuation only in
// the tab that arrives with its nonce in the hash, reloads at
// sign-in while holding the tab lock, or returns from Google in
// that tab. Stored phase "google" alone is never proof of a
// successful return: the owner releases its Web Lock on pagehide
// leaving for Google, so a plain revisit or copied tab while the
// owner is away could otherwise inherit phase "google", take the
// lock, and use a session authenticated elsewhere to mint the
// return proof. The proof is therefore minted only when this
// page load arrived on the server's real Google success redirect
// (/sign-in.html#complete; failure is #signin-failed), the
// resulting session check verifies an authenticated account with
// a verified email, and this tab holds the transaction lock.
// Plain phase-"google" arrivals discard only their copy (the
// owner may still be away at Google; a copy must not kill its
// return), #signin-failed and cancel end the transaction, and
// without Web Locks adoption fails closed entirely. My websites
// itself stays independent (#60).
const arrivalHash = location.hash;
let adoptedNonce = null;
let adoptedPhase = null;
let authenticatedHere = false;
let googleReturnPending = false;
let googleReturnVerified = false;
const continuationChannel =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("lw-landing-continuation-v1")
    : null;
function sessionGet(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function sessionRemove(key) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    void 0;
  }
}
function continuationConsumed(nonce) {
  try {
    return Boolean(
      parseConsumedContinuations(localStorage.getItem(CONTINUATION_CONSUMED_KEY), Date.now())[
        nonce
      ],
    );
  } catch {
    return false;
  }
}
function endContinuation() {
  const nonce = adoptedNonce ?? continuationNonce(sessionGet(CONTINUATION_KEY));
  adoptedNonce = null;
  adoptedPhase = null;
  googleReturnPending = false;
  googleReturnVerified = false;
  sessionRemove(CONTINUATION_KEY);
  sessionRemove(CONTINUATION_PROOF_KEY);
  if (!nonce) return;
  try {
    localStorage.setItem(
      CONTINUATION_CONSUMED_KEY,
      addConsumedContinuation(localStorage.getItem(CONTINUATION_CONSUMED_KEY), nonce, Date.now()),
    );
  } catch {
    void 0;
  }
  try {
    continuationChannel?.postMessage({ type: "discard", nonce });
  } catch {
    void 0;
  }
}
function setContinuationPhase(phase) {
  if (!adoptedNonce) return;
  adoptedPhase = phase;
  try {
    const parsed = parseContinuation(sessionGet(CONTINUATION_KEY), Date.now());
    if (parsed.kind === "state" && parsed.nonce === adoptedNonce)
      sessionStorage.setItem(CONTINUATION_KEY, JSON.stringify({ ...parsed.state, phase }));
  } catch {
    void 0;
  }
}
async function adoptContinuation() {
  const raw = sessionGet(CONTINUATION_KEY);
  const parsed = parseContinuation(raw, Date.now());
  const hashNonce = location.hash.match(/^#lw-return=([0-9a-f]{32})$/)?.[1] ?? null;
  if (hashNonce) {
    // Strip the nonce from the visible URL/history entry at once.
    try {
      history.replaceState(history.state, "", location.pathname + location.search);
    } catch {
      void 0;
    }
  }
  if (parsed.kind !== "state") {
    if (raw != null) {
      // Expired/invalid (including pre-fix records): discard and
      // tombstone so copied tabs cannot use it either.
      adoptedNonce = continuationNonce(raw);
      endContinuation();
    }
    return;
  }
  const { nonce, phase } = parsed.state;
  if (continuationConsumed(nonce)) {
    sessionRemove(CONTINUATION_KEY);
    sessionRemove(CONTINUATION_PROOF_KEY);
    return;
  }
  if (typeof navigator.locks?.request !== "function") {
    // Fail closed without Web Locks: ownership of a copied
    // session record cannot be distinguished, so no tab may
    // adopt or mint. The transaction can never complete in this
    // browser; end it everywhere and return fresh.
    adoptedNonce = nonce;
    endContinuation();
    return;
  }
  const arrivedWithNonce = hashNonce === nonce && phase === "to-signin";
  // Only the server's real Google success redirect counts as a
  // return. A plain sign-in arrival carrying phase "google" is a
  // revisit or a copied tab while the owner is away (its lock
  // was released on pagehide): discard this copy only, never
  // mint, and do not tombstone the owner's in-flight return.
  const returningFromGoogle = phase === "google" && arrivalHash === "#complete";
  const failedFromGoogle = phase === "google" && arrivalHash === "#signin-failed";
  const reloadingAdopted =
    phase === "at-signin" && arrivalHash !== "#complete" && arrivalHash !== "#signin-failed";
  if (!arrivedWithNonce && !returningFromGoogle && !failedFromGoogle && !reloadingAdopted) {
    // Manual/plain sign-in visit or duplicated tab carrying a
    // copied record without this tab's transaction arrival or
    // Google success redirect: discard this copy, never mint a
    // proof. Tombstone only if no owner tab holds the lock and
    // this is not a phase-"google" copy whose owner may still
    // be away at Google.
    sessionRemove(CONTINUATION_KEY);
    sessionRemove(CONTINUATION_PROOF_KEY);
    if (phase !== "google") {
      await navigator.locks
        .request("lw-landing-continuation-" + nonce, { ifAvailable: true }, (lock) => {
          if (lock) {
            adoptedNonce = nonce;
            endContinuation();
          }
        })
        .catch(() => {});
    }
    return;
  }
  // One owning tab: a duplicated sign-in tab copies session
  // storage but cannot take the lock the owner holds, so it
  // discards its copy and its Continue CTA stays plain.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const acquired = await new Promise((resolve) => {
    navigator.locks
      .request("lw-landing-continuation-" + nonce, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        return lock ? held : undefined;
      })
      .catch(() => resolve(false));
  });
  if (!acquired) {
    sessionRemove(CONTINUATION_KEY);
    sessionRemove(CONTINUATION_PROOF_KEY);
    return;
  }
  addEventListener("pagehide", () => release(), { once: true });
  adoptedNonce = nonce;
  adoptedPhase = phase;
  if (failedFromGoogle) {
    // The server's failure redirect ends the transaction in the
    // owning tab (cancel/retry afterwards starts fresh), so a
    // later sign-in here or elsewhere cannot revive the brief.
    endContinuation();
    return;
  }
  googleReturnPending = returningFromGoogle;
  if (phase === "to-signin") setContinuationPhase("at-signin");
}
const adoption = adoptContinuation();
function loadProvider() {
  if (provider) return provider;
  provider = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(Error("Unavailable"));
    };
    const timeout = setTimeout(fail, 10000);
    script.onload = () => {
      clearTimeout(timeout);
      if (typeof window.turnstile?.render === "function") resolve(window.turnstile);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    // Do not cache a failed load forever; explicit cancellation can permit a new attempt.
    provider = null;
    throw error;
  });
  return provider;
}
function clearWidget() {
  if (widget !== null) {
    window.turnstile?.remove(widget);
    widget = null;
  }
  challenge = null;
  $("googleContinue").hidden = true;
  $("googleContinue").removeAttribute("href");
}
async function cancel() {
  if (busy) return;
  // Explicit cancel ends the return transaction (#228). The
  // unfinished guest idea itself persists in this browser
  // session (#293, 2026-12-31) and is back on the homepage.
  endContinuation();
  busy = true;
  $("cancelSignIn").disabled = true;
  clearWidget();
  const result = await client.cancel();
  status(
    result.status === "cancelled"
      ? "Sign-in cancelled. Return to Studio or try again."
      : "Cancellation could not be confirmed. Return to Studio and check your account status.",
  );
  $("beginSignIn").hidden = result.status !== "cancelled";
  $("cancelSignIn").hidden = result.status === "cancelled";
  $("cancelSignIn").disabled = false;
  busy = false;
}
$("cancelSignIn").onclick = cancel;
$("googleContinue").addEventListener("click", () => setContinuationPhase("google"));
$("returnStudio").addEventListener("click", () => {
  if (googleReturnVerified && adoptedNonce && adoptedPhase === "google") {
    // Genuine return (#complete arrival + verified session +
    // this tab's lock): mint the short-lived proof the homepage
    // requires, in this tab only. The href stays plain "/".
    const parsed = parseContinuation(sessionGet(CONTINUATION_KEY), Date.now());
    if (
      parsed.kind === "state" &&
      parsed.nonce === adoptedNonce &&
      parsed.state.phase === "google" &&
      !continuationConsumed(adoptedNonce)
    ) {
      try {
        sessionStorage.setItem(CONTINUATION_PROOF_KEY, makeReturnProof(adoptedNonce, Date.now()));
      } catch {
        void 0;
      }
      setContinuationPhase("returning");
      return;
    }
    endContinuation();
    return;
  }
  // Back to Studio, or Continue after signing in elsewhere /
  // without this tab's Google round trip: plain homepage. The
  // continuation proof ends; the session draft's identity fence
  // decides what the homepage may show.
  endContinuation();
});
// Opening saved websites is independent of the brief (#60): the
// destination is unchanged; choosing it ends the continuation.
$("returnProjects").addEventListener("click", () => endContinuation());
$("beginSignIn").onclick = async () => {
  if (busy) return;
  busy = true;
  $("beginSignIn").hidden = true;
  $("cancelSignIn").hidden = false;
  let stage = "challenge";
  try {
    challenge = await client.challenge();
    if (challenge.status !== "challenge") throw Error("Unavailable");
    const issued = challenge;
    stage = "provider";
    const api = await loadProvider();
    stage = "render";
    widget = api.render($("botChallenge"), {
      sitekey: challenge.siteKey,
      action: challenge.action,
      cData: challenge.intent,
      callback: (token) => queueMicrotask(() => void complete(token)),
      "error-callback": () => {
        if (challenge === issued) {
          challenge = null;
          status("Security check unavailable. Cancel before trying again.");
        }
      },
      "expired-callback": () => {
        if (challenge === issued) {
          challenge = null;
          status("Security check expired. Cancel before trying again.");
        }
      },
    });
    if (challenge === issued) status("Complete the security check to continue.");
    async function complete(token) {
      if (busy || challenge !== issued) return;
      busy = true;
      const current = challenge;
      challenge = null;
      $("cancelSignIn").disabled = true;
      try {
        const result = await client.start(current, token);
        if (result.status !== "allocated") throw Error("Unavailable");
        $("googleContinue").href = result.authorizationUrl;
        $("googleContinue").hidden = false;
        status("Security check complete. Continue with Google.");
      } catch {
        status("Sign-in could not be started. Cancel before trying again.");
      } finally {
        busy = false;
        $("cancelSignIn").disabled = false;
      }
    }
  } catch {
    const message =
      stage === "challenge"
        ? "Sign-in challenge unavailable."
        : stage === "provider"
          ? "Security check service could not load."
          : "Security check could not be displayed.";
    status(message + " Cancel before trying again.");
  } finally {
    busy = false;
  }
};
await adoption;
const current = await client.session();
authenticatedHere = current.status === "authenticated";
// The #complete marker alone is not enough: the resulting
// session must verify as an authenticated account with a
// verified email before this tab may mint the return proof.
// Anything else (anonymous, unavailable, unverified email)
// leaves the Continue CTA plain and discarding.
googleReturnVerified =
  googleReturnPending &&
  authenticatedHere &&
  current.profile?.email_verified === true &&
  adoptedNonce !== null &&
  adoptedPhase === "google";
if (current.status === "authenticated") {
  $("accountHeading").textContent = "Welcome back";
  $("signInIntro").hidden = true;
  $("returnStudio").textContent = "Continue in Studio";
  $("returnStudio").classList.add("primary");
  $("returnProjects").hidden = false;
}
status(
  current.status === "anonymous"
    ? "Ready to sign in."
    : current.status === "authenticated"
      ? googleReturnVerified
        ? "You are signed in. Continue your idea or open a saved website."
        : "You are signed in. Continue in Studio or open a saved website."
      : "Public sign-in is not available right now.",
);
$("beginSignIn").hidden = current.status !== "anonymous";
if (location.hash === "#signin-failed" && current.status === "anonymous") {
  status("Google sign-in could not be completed. Cancel the previous attempt before trying again.");
  $("beginSignIn").hidden = true;
  $("cancelSignIn").hidden = false;
}
