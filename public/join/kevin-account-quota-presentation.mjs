// Account quota and recovery presentation (LW-KEVIN-02, Kevin, Muse).
// JOINED COPY (Job, Dec 21 21:28 ET): consumed, not rebuilt. Two
// copy/a11y patches only, interface unchanged, for Kevin to adopt
// upstream: (1) visible reset copy is the exact local reset time
// (founder ruling 2026-12-24, superseding "Resets daily.") only
// for a known view;
// (2) message carries no role/aria-live — joined mode has a
// single live region (#joinLiveRegion) that announces instead.
// Renders canonical createAccountQuotaClient.readView() snapshots plus typed
// account-generation outcomes into accessible UI. Explicit root and callback
// ports only: no global bootstrap, account transport, or provider calls.
// Nothing here grants or infers permission to Generate or Refine.

import { sharedOnlyAllowance, validPersonalAllowance } from "../account-quota-client.mjs";

const COPY = Object.freeze({
  policy: "2 generations + 3 refinements per day.",
  generationExhausted: "You've used today's 2 generations.",
  refinementExhausted: "You've used today's 3 refinements.",
  sharedAttempts: "Liveward's shared daily capacity has been reached.",
  sharedCompute: "Liveward's shared daily capacity has been reached.",
  unknown: "We couldn't verify your remaining usage. Check again.",
  active: "A generation or refinement is already in progress.",
  stopWaiting:
    "We couldn't confirm the result. Your previous draft is unchanged. " +
    "The request may still count toward your limit.",
  signIn: "Sign in to see your remaining usage.",
  sessionChanged: "Your session changed. Check again to see your remaining usage.",
  checking: "Checking your remaining usage…",
});

const LIMIT_REASONS = new Set([
  "personal_generate",
  "personal_refine",
  "shared_attempts",
  "shared_compute",
]);

const within = (value, cap) => Number.isSafeInteger(value) && value >= 0 && value <= cap;

// A view is only trusted when it matches the canonical client contract
// exactly; anything else renders as unknown with no numbers or reset claim.
export function isCanonicalQuotaView(view) {
  return Boolean(
    view &&
      typeof view === "object" &&
      !Array.isArray(view) &&
      view.status === "known" &&
      view.known === true &&
      validPersonalAllowance(view) &&
      view.sharedAttemptCap === 25 &&
      within(view.sharedAttemptsRemaining, 25) &&
      typeof view.sharedComputeExhausted === "boolean" &&
      typeof view.inFlight === "boolean" &&
      view.guestGenerationEnabled === false &&
      typeof view.resetAtUtc === "string" &&
      // Only an exact UTC-midnight instant is canonical; any other
      // reset time renders as unknown rather than asserting a
      // false reset. The known instant is shown in local time.
      Number.isFinite(Date.parse(view.resetAtUtc)) &&
      Date.parse(view.resetAtUtc) % 86_400_000 === 0,
  );
}

function formatLocalReset(resetAtUtc) {
  const parsed = Date.parse(resetAtUtc);
  if (!Number.isFinite(parsed)) return "";
  try {
    const when = new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(parsed));
    return `Resets ${when} (midnight UTC).`;
  } catch {
    return "";
  }
}

function outcomeMessage(outcome, stoppedWaiting) {
  if (!outcome || typeof outcome !== "object") return null;
  if (outcome.status === "limit" && LIMIT_REASONS.has(outcome.reason)) {
    if (outcome.reason === "personal_generate") return COPY.generationExhausted;
    if (outcome.reason === "personal_refine") return COPY.refinementExhausted;
    if (outcome.reason === "shared_attempts") return COPY.sharedAttempts;
    return COPY.sharedCompute;
  }
  if (outcome.status === "active" || outcome.status === "local_busy") {
    return COPY.active;
  }
  if (outcome.status === "unknown") {
    return stoppedWaiting ? COPY.stopWaiting : COPY.unknown;
  }
  if (outcome.status === "sign_in_required") return COPY.signIn;
  if (outcome.status === "session_changed") return COPY.sessionChanged;
  return null;
}

const STYLE = [
  ".lw-quota{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;",
  "max-width:100%;box-sizing:border-box}",
  ".lw-quota p{margin:0;flex:1 1 16rem;min-width:0;overflow-wrap:anywhere}",
  ".lw-quota button{min-height:44px;padding:.5rem 1rem;cursor:pointer}",
  ".lw-quota button:focus-visible{outline:3px solid currentColor;",
  "outline-offset:2px}",
  ".lw-quota .lw-visually-hidden{position:absolute;width:1px;height:1px;",
  "overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}",
  "@media (max-width:480px){.lw-quota{flex-direction:column;",
  "align-items:stretch}.lw-quota button{width:100%}}",
].join("");

function dedupeSentences(text) {
  const seen = new Set();
  return text
    .split(/(?<=\.)\s+/)
    .filter((sentence) => {
      if (!sentence || seen.has(sentence)) return false;
      seen.add(sentence);
      return true;
    })
    .join(" ");
}

export function createAccountQuotaPresentation({ root, onCheckAgain, onStopWaiting } = {}) {
  const doc = root?.ownerDocument;
  if (
    !root ||
    typeof root.appendChild !== "function" ||
    !doc ||
    typeof doc.createElement !== "function" ||
    typeof onCheckAgain !== "function" ||
    typeof onStopWaiting !== "function"
  ) {
    throw Error("Explicit quota presentation root and callback ports required");
  }

  const section = doc.createElement("section");
  section.className = "lw-quota";
  section.setAttribute("aria-label", "Daily usage");
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const message = doc.createElement("p");
  message.setAttribute("tabindex", "-1");
  const resetDetail = doc.createElement("p");
  resetDetail.className = "lw-visually-hidden";
  resetDetail.hidden = true;
  const checkButton = doc.createElement("button");
  checkButton.type = "button";
  checkButton.textContent = "Check again";
  const stopButton = doc.createElement("button");
  stopButton.type = "button";
  stopButton.textContent = "Stop waiting";
  section.appendChild(style);
  section.appendChild(message);
  section.appendChild(resetDetail);
  section.appendChild(checkButton);
  section.appendChild(stopButton);
  // Dot 8122706818: start hidden. Before the first render there is
  // no verified identity or usage to show, and an empty notice with
  // Check again / Stop waiting buttons is misleading on first load.
  // The first non-sign-in render unhides it.
  section.hidden = true;
  root.appendChild(section);

  let checkPending = false;
  let hiddenForSignIn = true;
  let destroyed = false;
  let wasActive = false;
  let activeEpoch = 0;
  let stoppedEpoch = 0;
  let activeToken = null;
  let stopPending = false;

  function render(
    view,
    outcome = null,
    { stoppedWaiting = false, localActive = false, operationToken = null, checking = false } = {},
  ) {
    if (destroyed) return;
    const identityInvalid =
      outcome?.status === "session_changed" || outcome?.status === "sign_in_required";
    // Dot 8119826445: signed out, the quota notice hides entirely —
    // the landing already carries the sign-in prompt, and a usage
    // notice with a Check again button is noise before sign-in.
    // Dot 8148354933: signed out (never shown, or hidden for
    // sign-in), a session_changed outcome has no prior identity to
    // change from — stay hidden instead of stranding a "Your
    // session changed" usage notice over template selection/Create.
    // A genuine change after a shown known view still surfaces.
    if (
      outcome?.status === "sign_in_required" ||
      (outcome?.status === "session_changed" && hiddenForSignIn)
    ) {
      // A11y residual: hiding the section while focus is on one of
      // its controls strands focus on <body> (the status message is
      // inside the hidden section, so it cannot receive focus).
      // Rescue focus to the root container, which keeps the user's
      // place in the tab order where the notice was.
      const focused = doc.activeElement;
      if (focused === checkButton || focused === stopButton || focused === message) {
        if (typeof root.setAttribute === "function") root.setAttribute("tabindex", "-1");
        if (typeof root.focus === "function") root.focus();
        else if (typeof focused.blur === "function") focused.blur();
      }
      section.hidden = true;
      hiddenForSignIn = true;
    } else if (hiddenForSignIn) {
      section.hidden = false;
      hiddenForSignIn = false;
    }
    // Identity invalidation suppresses any previously known account numbers.
    const known = !checking && isCanonicalQuotaView(view) && !identityInvalid;
    // Known view shows the exact local reset time (founder ruling
    // 2026-12-24); raw server resetAtUtc is validated upstream/in
    // the canonical view, never rendered. Unknown/stale/identity-
    // invalid presents no reset claim.
    const resetCopy = known ? formatLocalReset(view.resetAtUtc) : "";
    resetDetail.hidden = !known;
    resetDetail.textContent = resetCopy;
    const parts = [];
    if (known) {
      // #230 (Dot 8192370228): same compact distinct buckets as
      // consent, never summed, no x-of-y; reset stays below.
      const bucket = (n, noun) =>
        n === 0 ? `No ${noun}s left` : `${n} ${noun}${n === 1 ? "" : "s"} left`;
      const unlimited = sharedOnlyAllowance(view);
      if (unlimited)
        parts.push(
          `No personal limit. ${view.sharedAttemptsRemaining} shared attempts left today.`,
        );
      else {
        parts.push(
          `${bucket(view.generateRemaining, "generation")} · ` +
            `${bucket(view.refineRemaining, "refinement")}.`,
        );
        parts.push(COPY.policy);
      }
      if (resetCopy) parts.push(resetCopy);
      if (!unlimited && view.generateRemaining === 0) parts.push(COPY.generationExhausted);
      if (!unlimited && view.refineRemaining === 0) parts.push(COPY.refinementExhausted);
      // sharedAttempts and sharedCompute are the same sentence;
      // announce it once when both shared limits are exhausted.
      if (view.sharedAttemptsRemaining === 0) parts.push(COPY.sharedAttempts);
      else if (view.sharedComputeExhausted) parts.push(COPY.sharedCompute);
      if (view.inFlight) parts.push(COPY.active);
    }
    const fromOutcome = checking ? null : outcomeMessage(outcome, stoppedWaiting);
    if (fromOutcome && !parts.includes(fromOutcome)) parts.push(fromOutcome);
    if (checking) parts.push(COPY.checking);
    else if (!known && !fromOutcome) parts.push(COPY.unknown);
    message.textContent = dedupeSentences(parts.join(" "));
    section.setAttribute("aria-busy", checking ? "true" : "false");

    const active = !identityInvalid && localActive === true && operationToken !== null;
    if (operationToken !== activeToken || active !== wasActive) {
      activeEpoch += 1;
      stopPending = false;
    }
    activeToken = operationToken;
    wasActive = active;
    const alreadyStopped = active && stoppedEpoch === activeEpoch;
    if (alreadyStopped && !parts.includes(COPY.stopWaiting)) {
      message.textContent = `${message.textContent} ${COPY.stopWaiting}`.trim();
    }
    stopButton.hidden = !active || alreadyStopped;
    stopButton.disabled = alreadyStopped || stopPending;
    checkButton.hidden = checking || (known && !fromOutcome && !active);
    checkButton.disabled = checkPending;
    // Never strand focus on a control that just hid; move it to the status.
    const focused = doc.activeElement;
    if (
      !section.hidden &&
      ((focused === checkButton && checkButton.hidden) ||
        (focused === stopButton && stopButton.hidden))
    ) {
      if (typeof message.focus === "function") message.focus();
    }
  }

  checkButton.addEventListener("click", () => {
    if (destroyed || checkPending) return;
    checkPending = true;
    checkButton.disabled = true;
    let result;
    try {
      result = onCheckAgain();
    } catch {
      result = null;
    }
    Promise.resolve(result)
      .catch(() => {
        // Caller owns recovery; a rejected check must not surface unhandled.
      })
      .finally(() => {
        checkPending = false;
        // Always reconcile the current control, even after a newer render;
        // completion itself never applies or announces stale data.
        if (!destroyed) checkButton.disabled = false;
      });
  });

  stopButton.addEventListener("click", () => {
    if (destroyed || !wasActive || stoppedEpoch === activeEpoch || stopPending) return;
    stopPending = true;
    const epochAtClick = activeEpoch;
    stopButton.disabled = true;
    // Only a confirmed canonical stopWaiting() === true may claim success,
    // hide Stop, or move focus. False/throw/reject keeps recovery visible.
    Promise.resolve()
      .then(() => onStopWaiting())
      .then((stopped) => {
        if (destroyed || epochAtClick !== activeEpoch) return;
        stopPending = false;
        if (stopped !== true || !wasActive) {
          if (!destroyed) stopButton.disabled = false;
          return;
        }
        stoppedEpoch = epochAtClick;
        stopButton.hidden = true;
        if (doc.activeElement === stopButton && typeof message.focus === "function") {
          message.focus();
        }
        message.textContent = COPY.stopWaiting;
      })
      .catch(() => {
        if (!destroyed && epochAtClick === activeEpoch) {
          stopPending = false;
          stopButton.disabled = false;
        }
      });
  });

  function destroy() {
    destroyed = true;
    if (typeof section.remove === "function") section.remove();
    else if (typeof root.removeChild === "function") root.removeChild(section);
  }

  return Object.freeze({ render, destroy, element: section });
}
