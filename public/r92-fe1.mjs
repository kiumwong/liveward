// R9.2 FE-1 new-user flow (flag-off). Mounts only when
// R92_FE1_ENABLED==="true"; default/unknown off = legacy Studio
// untouched. Never claims saved/published without server confirmation.
export const FE1_STEPS = ["landing", "brief", "generating", "preview", "signin_save", "workspace"];
export function fe1Enabled(env = {}) {
  return env?.R92_FE1_ENABLED === "true";
}
// One shared publish predicate for copy AND action (Dot #207 review):
// explicitly publish-capable release, verified eligibility, exact
// currently-saved revision, explicitly clean. v0.5.9 always denied.
export function fe1PublishGate(state = {}) {
  if (state.release !== "v0.6.0" || state.publishCapable !== true)
    return {
      allowed: false,
      reason: "publish_not_in_release",
      copy: "Publishing isn't available yet — your saved site stays private.",
    };
  if (state.publishEligible !== true)
    return {
      allowed: false,
      reason: "eligibility_unverified",
      copy: "We couldn't confirm this site can publish yet.",
    };
  if (
    state.saved !== true ||
    typeof state.savedRevision !== "string" ||
    !state.savedRevision ||
    state.currentRevision !== state.savedRevision
  )
    return { allowed: false, reason: "no_exact_saved_revision", copy: "Save your changes first" };
  if (state.dirty !== false)
    return { allowed: false, reason: "dirty_or_unknown", copy: "Save your changes first" };
  return { allowed: true, reason: null, copy: null };
}
export function fe1Surface(env = {}, state = {}) {
  if (!fe1Enabled(env))
    return { surface: "legacy_studio", mounted: false, banner: null, publishAllowed: false };
  const step = FE1_STEPS.includes(state.step) ? state.step : "landing";
  const gate =
    step === "workspace"
      ? fe1PublishGate(state)
      : { allowed: false, copy: "Save your changes first" };
  return {
    surface: "r92_fe1",
    mounted: true,
    step,
    banner:
      step === "preview"
        ? "Preview — not saved yet"
        : step === "signin_save"
          ? "Sign in to save — your draft comes with you"
          : step === "workspace" && state.saved !== true
            ? "Not saved yet"
            : null,
    publishAllowed: gate.allowed,
    publishCopy: gate.copy,
  };
}
// One verified guest-eligibility predicate for landing copy AND
// Confirm brief (Dot #207 follow-up): confirmed admission plus a
// valid positive integer count; "3"/1.5/null never qualify.
export const fe1GuestEligible = (adm, rem) =>
  adm === "confirmed" && Number.isSafeInteger(rem) && rem > 0;
// A single guest classification drives both displayed status and actions.
// This is a presentation contract, not a server quota reservation. The
// mounted caller must update verified state before dispatching a click.
function guestStatus(adm, rem) {
  if (fe1GuestEligible(adm, rem))
    return { allowed: true, reason: null, copy: "Guest preview available today" };
  if (adm === "unavailable")
    return {
      allowed: false,
      reason: "guest_unavailable",
      copy: "Guest previews aren't available right now — sign in to continue",
    };
  // An old zero count is not proof of exhaustion during an unverified read.
  if (adm === "exhausted" || (adm === "confirmed" && rem === 0))
    return {
      allowed: false,
      reason: "guest_exhausted",
      copy: "Guest previews are full today — sign in to continue",
    };
  return { allowed: false, reason: "guest_admission_unverified", copy: null };
}

const claimMatches = (s, e) =>
  typeof s.claimOperationId === "string" &&
  !!s.claimOperationId &&
  e.claimOperationId === s.claimOperationId &&
  typeof s.claimAccountRef === "string" &&
  !!s.claimAccountRef &&
  e.accountRef === s.claimAccountRef &&
  typeof s.claimPreviewId === "string" &&
  !!s.claimPreviewId &&
  e.previewId === s.claimPreviewId &&
  typeof s.claimRevision === "string" &&
  !!s.claimRevision &&
  e.revision === s.claimRevision;
export function fe1Next(state = {}, event = {}) {
  const step = FE1_STEPS.includes(state.step) ? state.step : "landing";
  const deny = (reason, copy) => ({ step, allowed: false, reason, copy: copy ?? null });
  switch (event.type) {
    case "submit_prompt":
      return step === "landing" &&
        typeof event.prompt === "string" &&
        event.prompt.trim().length >= 8
        ? { step: "brief", allowed: true }
        : deny("prompt_too_short", "Tell us what your business does, in a sentence or two.");
    case "confirm_brief": {
      if (step !== "brief") return deny("not_brief");
      // A click is intent, not proof of authentication or admission.
      // Ignore event fields, even when they are newer-looking or non-null.
      if (state.signedIn === true) return { step: "generating", allowed: true };
      const gate = guestStatus(state.guestAdmission, state.guestRemaining);
      if (gate.allowed) return { step: "generating", allowed: true, guestAdmission: "confirmed" };
      return deny(
        gate.reason,
        gate.copy ?? "We couldn't confirm a guest preview — sign in to continue",
      );
    }
    case "generation_done":
      return step === "generating"
        ? { step: "preview", allowed: true, copy: "Preview — not saved yet" }
        : deny("not_generating");
    case "generation_failed":
      return step === "generating"
        ? { step: "brief", allowed: true, copy: "That didn't generate. Your description is kept." }
        : deny("not_generating");
    case "request_save":
      return step === "preview"
        ? state.signedIn === true
          ? { step: "workspace", allowed: true }
          : {
              step: "signin_save",
              allowed: true,
              copy: "Sign in to save — your draft comes with you",
            }
        : deny("nothing_to_save");
    // Sign-in alone is NOT a claim receipt (Dot #207): keep the exact
    // preview, claim pending until the server confirms draft+account.
    case "signed_in":
      return step === "signin_save"
        ? {
            step: "workspace",
            allowed: true,
            claimed: false,
            claimState: "pending",
            preservePreview: true,
            claimOperationId: event.claimOperationId ?? state.claimOperationId ?? null,
            claimAccountRef: event.accountRef ?? state.accountRef ?? null,
            claimPreviewId: event.previewId ?? state.previewId ?? null,
            claimRevision:
              event.expectedRevision ?? state.expectedRevision ?? state.currentRevision ?? null,
            copy: "Signed in — confirming your draft…",
          }
        : deny("not_signin");
    case "claim_check":
      return step === "workspace" &&
        (state.claimState === "pending" || state.claimState === "unknown") &&
        claimMatches(state, event)
        ? {
            step,
            allowed: true,
            claimed: false,
            claimState: state.claimState,
            preservePreview: true,
            readOnly: true,
            newAttempt: false,
            copy: "Checking your draft…",
          }
        : deny(
            "claim_check_mismatch",
            "We couldn't confirm your draft yet — it's kept here, not lost.",
          );
    case "claim_confirmed":
      return step === "workspace" &&
        (state.claimState === "pending" ||
          (state.claimState === "unknown" && event.readOnly === true)) &&
        event.accountBound === true &&
        claimMatches(state, event)
        ? {
            step,
            allowed: true,
            claimed: true,
            claimState: "confirmed",
            revision: event.revision,
            readOnly: event.readOnly === true,
            newAttempt: false,
            copy: "Draft claimed to your account",
          }
        : deny(
            "claim_unconfirmed",
            "We couldn't confirm your draft yet — it's kept here, not lost.",
          );
    case "claim_unknown":
      // Every outcome must name the exact active claim; a stale
      // outcome for an older operation leaves the newer claim intact.
      return step === "workspace" && state.claimState === "pending" && claimMatches(state, event)
        ? {
            step,
            allowed: true,
            claimed: false,
            claimState: "unknown",
            preservePreview: true,
            copy: "We couldn't confirm your draft yet — it's kept here, not lost.",
          }
        : deny("stale_claim_outcome");
    case "claim_failed":
      return step === "workspace" &&
        (state.claimState === "pending" || state.claimState === "unknown") &&
        claimMatches(state, event)
        ? {
            step: "preview",
            allowed: true,
            claimed: false,
            claimState: "failed",
            preservePreview: true,
            copy: "Preview — not saved yet",
          }
        : deny("stale_claim_outcome");
    case "signin_cancelled":
      return step === "signin_save"
        ? { step: "preview", allowed: true, copy: "Preview — not saved yet" }
        : deny("not_signin");
    case "request_publish": {
      if (step !== "workspace") return deny("save_first", "Save your changes first");
      const g = fe1PublishGate(state);
      return g.allowed ? { step, allowed: true } : deny(g.reason, g.copy);
    }
    default:
      return deny("unknown_event");
  }
}
// Folds #164 (Dismiss keeps typed goal, discards staged type only;
// Add to brief applies type+goal) and #171 (Sunday Studio is
// placeholder only, field starts empty).
export function fe1BriefModal(state = {}) {
  const goalText = typeof state.goalText === "string" ? state.goalText : "";
  const stagedType =
    typeof state.stagedType === "string" && state.stagedType ? state.stagedType : null;
  return {
    businessNameValue: "",
    businessNamePlaceholder: "Sunday Studio",
    stagedType,
    goalText,
    onDismiss: { stagedType: null, goalText },
    onAddToBrief: { type: stagedType, goalText },
  };
}
export function fe1LandingCopy({ guestRemaining = null, guestAdmission = null } = {}) {
  // Promise no-account preview only after admission is confirmed;
  // unavailable != exhausted != unknown (Dot #207).
  const gate = guestStatus(guestAdmission, guestRemaining);
  return {
    headline: "Describe your business. See your website.",
    cta: "Create my site",
    sub: gate.allowed
      ? "No account needed to preview. Sign in only when you want to save."
      : "Describe your business to get started. Sign in when you want to save.",
    guestNote: gate.copy,
  };
}
// Single live-region announcement (#206 semantics): one message,
// safe focus target for compact dialog.
export function fe1Announce(step, previousStep = null) {
  // Transition-only: repeats are silent. Mounted dedupe (actual spoken
  // once) remains an AT acceptance case, not certified by this helper.
  const messages = {
    preview: "Preview ready. Not saved yet.",
    signin_save: "Sign in to save your draft.",
    workspace: "Workspace. Not saved yet until confirmed.",
  };
  const fresh = step !== previousStep && messages[step];
  return {
    messages: fresh ? [messages[step]] : [],
    liveRegions: 1,
    dialogInitialFocus: "keep_working",
    dedupe: "transition_only_mounted_at_owed",
  };
}
