// #245 dedicated Create progress screen, joined Studio integration (Kevin, 2026-12-27).
// State machine + outcome adapter + DOM renderer. Failure reason is carried
// from the real create-controller result taxonomy; counted is never guessed.
// #245 dedicated R9.2 generation progress screen — framework-free state
// machine (Kevin, local only, 2026-12-26). No DOM, no timers, no network:
// the host injects timestamps and renders deriveView(). Truthfulness rules:
// no percentage, no ETA, and a step moves only when the server reports it; counted / not-counted /
// unconfirmed failures are distinct; cancel/back are offered only when the
// backend capability makes them true. See SPEC.md.

export const SLOW_AFTER_MS = 20_000;
export const VERY_SLOW_AFTER_MS = 90_000;

const PENDING_COPY =
  "Creating your website… this can take a little while. Please keep this page open.";
// ChatGPT design decision 8111040066: exact slow copy; elapsed time
// cannot establish "it hasn't failed", so that claim is removed.
const SLOW_COPY = "This is taking a little longer. Please keep this page open.";
const VERY_SLOW_COPY = "We’re still waiting for a result. Please keep this page open.";
// With live steps on screen (src/live-progress.mjs).
const STEPS_COPY = "This can take a minute or two. Please keep this page open.";
// A stage that changes after the slow words is told by these words alone; before
// that the words stay the same and the hidden stage line is the one that speaks.
const SLOW_WRITING_COPY =
  "Your page is still being written. This can take a minute or two. Please keep this page open.";
const SLOW_CHECKING_COPY = "Your page is written and is being checked. Please keep this page open.";
const STILL_WRITING_COPY =
  "This is taking longer than usual. It’s still writing, so please keep this page open.";
// The server repeats itself every 10 seconds while text arrives.
const QUIET_AFTER_MS = 25_000;
const STAGES = ["sent", "writing", "checking"];
const SECTION_NAMES = Object.freeze({
  header: ["Header", "Writing your header"],
  hero: ["Opening banner", "Writing your opening banner"],
  services: ["Services", "Writing your services"],
  menu: ["Menu", "Writing your menu"],
  about: ["About", "Writing your about section"],
  gallery: ["Gallery", "Writing your gallery"],
  contact: ["Contact", "Writing your contact section"],
  footer: ["Footer", "Writing your footer"],
});
const NO_PROGRESS = Object.freeze({
  stage: null,
  live: false,
  sections: Object.freeze([]),
  at: null,
  quiet: false,
});

const UNCONFIRMED_COPY =
  "We couldn't confirm whether that generated, and it may still complete. Your idea is kept — please don't create again yet, so you don't use another generation. Check your usage or My websites below: a new draft there means it generated.";

const RESUMED_COPY =
  "This page reloaded while your website was being created. We're checking what happened. Your idea is kept — please don't create again yet.";

export function createProgress() {
  return Object.freeze({
    status: "idle", // idle|pending|completed|failed|cancelled
    slow: false,
    verySlow: false,
    cancelling: false,
    backgrounded: false,
    attemptId: null,
    attemptCount: 0,
    briefFingerprint: null,
    createdFingerprint: null,
    draftId: null,
    counted: null, // true|false|null(unknown) — server-reported only
    failureMessage: null,
    failureReason: null, // limit|sign-in|busy|charged-unsaved|counted|not-counted|unconfirmed|…
    resetAtUtc: null, // validated upstream; rendered local, never raw
    limitScope: null, // personal|shared|null(unknown — never claim personal)
    handoffFailed: false, // completed, but editor focus/handoff failed
    checkNote: null, // last usage-check result; never clears unreconciled
    briefRecap: null,
    starterName: null,
    unreconciled: false, // unknown outcome blocks submit until RECONCILED
    resumed: false, // the page reloaded while this attempt was unresolved
    startedAt: null,
    capabilities: Object.freeze({ cancelSupported: false, resumeSupported: false }),
    handoffEmitted: false,
    progress: NO_PROGRESS, // only what the server reported for this attempt
  });
}

const reject = (state, reason) => ({ state, effects: [], accepted: false, reason });
const accept = (state, effects = []) => ({
  state: Object.freeze(state),
  effects: Object.freeze(effects),
  accepted: true,
});
const announce = (message) => ({ type: "announce", message, politeness: "polite" });
const focus = (target) => ({ type: "focus", target });

function startAttempt(
  state,
  { attemptId, briefFingerprint, at, capabilities, briefRecap, starterName },
) {
  if (!attemptId || typeof attemptId !== "string") return reject(state, "missing-attempt-id");
  if (attemptId === state.attemptId) return reject(state, "duplicate-attempt-id");
  return accept(
    {
      ...state,
      status: "pending",
      slow: false,
      verySlow: false,
      cancelling: false,
      backgrounded: false,
      attemptId,
      attemptCount: state.attemptCount + 1,
      briefFingerprint: briefFingerprint ?? state.briefFingerprint,
      draftId: null,
      counted: null,
      failureMessage: null,
      failureReason: null,
      resetAtUtc: null,
      limitScope: null,
      handoffFailed: false,
      checkNote: null,
      briefRecap:
        typeof briefRecap === "string" && briefRecap.trim()
          ? briefRecap.trim().slice(0, 280)
          : state.briefRecap,
      starterName:
        typeof starterName === "string" && starterName.trim()
          ? starterName.trim().slice(0, 80)
          : state.starterName,
      resumed: false,
      startedAt: at ?? 0,
      capabilities: Object.freeze({
        cancelSupported: capabilities?.cancelSupported === true,
        resumeSupported: capabilities?.resumeSupported === true,
      }),
      handoffEmitted: false,
      progress: NO_PROGRESS,
    },
    [{ type: "submit-generation", attemptId }, announce(PENDING_COPY), focus("progress-heading")],
  );
}

export function dispatch(state, event) {
  if (!event || typeof event.type !== "string") return reject(state, "bad-event");
  switch (event.type) {
    case "SUBMIT": {
      if (state.status === "pending") return reject(state, "already-pending");
      if (state.unreconciled) return reject(state, "unconfirmed-do-not-retry");
      if (
        state.status === "completed" &&
        event.briefFingerprint &&
        event.briefFingerprint === state.createdFingerprint
      )
        return reject(state, "already-created-unchanged-brief");
      // After a failure the user must choose RETRY explicitly, so the
      // counted-generation warning is acknowledged, not bypassed.
      if (state.status === "failed" || state.status === "cancelled")
        return reject(state, "use-retry-or-edit");
      return startAttempt(state, event);
    }
    case "RETRY": {
      if (state.status === "pending") return reject(state, "already-pending");
      if (state.status === "failed" && state.counted === null)
        return reject(state, "unconfirmed-do-not-retry");
      if (state.status !== "failed" && state.status !== "cancelled")
        return reject(state, "nothing-to-retry");
      return startAttempt(state, { ...event, briefFingerprint: state.briefFingerprint });
    }
    case "RESUME": {
      // The page came back to an attempt it sent earlier. Nothing is
      // submitted: the host only asks the server what happened to it.
      if (state.status !== "idle" || state.unreconciled) return reject(state, "not-idle");
      const resumed = startAttempt(state, event);
      if (!resumed.accepted) return resumed;
      return accept({ ...resumed.state, resumed: true }, [
        announce(RESUMED_COPY),
        focus("progress-heading"),
      ]);
    }
    case "PROGRESS": {
      // One report from the server about this attempt. Stages only move forward.
      if (state.status !== "pending" || state.resumed) return reject(state, "not-pending");
      if (event.attemptId !== state.attemptId) return reject(state, "stale-attempt");
      const before = state.progress;
      const next = STAGES.indexOf(event.stage);
      if (next < 0 || next < STAGES.indexOf(before.stage)) return reject(state, "bad-stage");
      if (event.section !== undefined && !Object.hasOwn(SECTION_NAMES, event.section))
        return reject(state, "bad-section");
      return accept({
        ...state,
        progress: Object.freeze({
          stage: event.stage,
          live: event.stage === "sent" ? event.live === true : before.live,
          sections: event.section
            ? Object.freeze([...before.sections, event.section])
            : before.sections,
          at: event.at ?? 0,
          quiet: false,
        }),
      });
    }
    case "TICK": {
      if (state.resumed) return reject(state, "resumed-attempt");
      if (state.status !== "pending" || state.startedAt === null)
        return reject(state, "not-pending");
      const elapsed = (event.at ?? 0) - state.startedAt;
      const quiet =
        state.progress.at !== null && (event.at ?? 0) - state.progress.at >= QUIET_AFTER_MS;
      if (quiet !== state.progress.quiet)
        state = Object.freeze({
          ...state,
          progress: Object.freeze({ ...state.progress, quiet }),
        });
      if (elapsed >= VERY_SLOW_AFTER_MS && !state.verySlow)
        return accept({ ...state, slow: true, verySlow: true }, [announce(VERY_SLOW_COPY)]);
      if (elapsed >= SLOW_AFTER_MS && !state.slow)
        return accept({ ...state, slow: true }, [announce(SLOW_COPY)]);
      // Ordinary ticks change nothing and announce nothing (no SR spam,
      // no fake progress creep).
      return { state, effects: [], accepted: true };
    }
    case "RESOLVE_COMPLETED": {
      if (state.status !== "pending") return reject(state, "not-pending");
      if (event.attemptId && event.attemptId !== state.attemptId)
        return reject(state, "stale-attempt");
      // A "success" with no draft to open is not a success we can show.
      if (!event.draftId) return fail(state, { counted: null });
      return accept(
        {
          ...state,
          status: "completed",
          cancelling: false,
          draftId: event.draftId,
          createdFingerprint: state.briefFingerprint,
          handoffEmitted: true,
          handoffFailed: false,
        },
        [
          announce("Your website draft is ready in the editor."),
          { type: "open-editor", draftId: event.draftId, focus: "editor-heading" },
        ],
      );
    }
    case "HANDOFF_FAILED": {
      // Generation completed and counted, but opening/focusing the
      // editor failed (Dot QA 8120379339 #2). Stay completed — never
      // invite another generation — with a reachable open-editor
      // recovery instead of an indefinite "Opening…" screen.
      if (state.status !== "completed") return reject(state, "not-completed");
      return accept({ ...state, handoffFailed: true }, [
        announce(
          "Your draft is ready, but the editor didn't open. Opening the editor won't use another generation.",
        ),
        focus("progress-heading"),
      ]);
    }
    case "USAGE_CHECKED": {
      // A usage/My-websites check is information, not authoritative
      // reconciliation: record what it showed, keep retry blocked.
      if (
        !state.unreconciled &&
        !(state.status === "failed" && state.counted === null) &&
        !(state.status === "pending" && state.resumed)
      )
        return reject(state, "nothing-to-check");
      const note =
        typeof event.note === "string" && event.note.trim()
          ? event.note.trim().slice(0, 400)
          : "We still couldn't confirm that generation.";
      return accept({ ...state, checkNote: note }, [announce(note)]);
    }
    case "RESOLVE_FAILED": {
      if (state.status !== "pending") return reject(state, "not-pending");
      if (event.attemptId && event.attemptId !== state.attemptId)
        return reject(state, "stale-attempt");
      return fail(state, event);
    }
    case "REJECT_UNCONFIRMED": {
      // Network drop / timeout / unparseable response: outcome unknown.
      if (state.status !== "pending") return reject(state, "not-pending");
      return fail(state, { counted: null });
    }
    case "CANCEL_REQUEST": {
      if (state.status !== "pending") return reject(state, "not-pending");
      if (!state.capabilities.cancelSupported) return reject(state, "cancel-not-supported");
      if (state.cancelling) return reject(state, "cancel-already-requested");
      return accept({ ...state, cancelling: true }, [
        { type: "cancel-generation", attemptId: state.attemptId },
        announce("Cancelling… waiting for confirmation."),
      ]);
    }
    case "CANCEL_CONFIRMED": {
      if (state.status !== "pending" || !state.cancelling)
        return reject(state, "no-cancel-in-flight");
      const counted = event.counted === true ? true : event.counted === false ? false : null;
      const msg =
        counted === false
          ? "Generation cancelled. It didn't count against your allowance. Your idea is kept."
          : counted === true
            ? "Generation cancelled. That generation counted against your allowance. Your idea is kept."
            : "Generation cancelled. We can't confirm whether it counted against your allowance. Your idea is kept.";
      return accept({ ...state, status: "cancelled", cancelling: false, counted }, [
        announce(msg),
        focus("progress-heading"),
      ]);
    }
    case "CANCEL_REFUSED": {
      if (state.status !== "pending" || !state.cancelling)
        return reject(state, "no-cancel-in-flight");
      // Generation continues; say so, stay pending, allow its result.
      return accept({ ...state, cancelling: false }, [
        announce("That generation couldn't be cancelled, so it's still creating your website."),
      ]);
    }
    case "BACK": {
      if (state.status === "pending" && !state.resumed) {
        // Back must not imply cancellation. Without server-side resume,
        // leaving can lose the result, so it is not offered at all.
        if (!state.capabilities.resumeSupported) return reject(state, "back-would-lose-result");
        return accept({ ...state, backgrounded: true }, [
          { type: "navigate-back", generationContinues: true },
        ]);
      }
      // Returning to the brief does NOT clear an unknown outcome:
      // submit stays blocked until RECONCILED (ChatGPT 8111040066).
      return accept(
        {
          ...state,
          status: "idle",
          backgrounded: false,
          unreconciled:
            state.unreconciled ||
            state.status === "pending" ||
            (state.status === "failed" && state.counted === null),
        },
        [{ type: "navigate-back", generationContinues: false }],
      );
    }
    case "EDIT_BRIEF": {
      if (state.status === "pending") return reject(state, "brief-locked-while-pending");
      return accept(
        {
          ...createProgress(),
          createdFingerprint: state.createdFingerprint,
          unreconciled: state.unreconciled || (state.status === "failed" && state.counted === null),
          briefRecap: state.briefRecap,
          starterName: state.starterName,
          attemptCount: state.attemptCount,
          attemptId: state.attemptId, // keep id guard against reuse
        },
        [focus("brief-input")],
      );
    }
    case "ATTEMPT_SETTLED": {
      // The server reported what happened to this exact operation. Unlike a
      // usage or My websites check, that is authoritative, so it ends the
      // retry block. Away from the progress screen it only lifts the block.
      const counted = ATTEMPT_SETTLED_COUNTED[event.reason];
      if (counted === undefined) return reject(state, "unknown-reason");
      const waiting =
        (state.status === "pending" && state.resumed) ||
        (state.status === "failed" && state.counted === null);
      if (waiting) return fail({ ...state, checkNote: null }, { counted, reason: event.reason });
      if (state.status !== "idle" || !state.unreconciled)
        return reject(state, "nothing-to-reconcile");
      return accept({ ...state, unreconciled: false }, [announce(reasonCopy(event.reason))]);
    }
    case "RECONCILED": {
      // Host confirmed the unknown attempt's outcome (usage/draft
      // check); only then may a new generation be submitted.
      if (!state.unreconciled && !(state.status === "failed" && state.counted === null))
        return reject(state, "nothing-to-reconcile");
      return accept(
        {
          ...state,
          unreconciled: false,
          status: state.status === "failed" ? "idle" : state.status,
        },
        [announce("That generation has been checked. You can create again.")],
      );
    }
    default:
      return reject(state, "unknown-event");
  }
}

const REASON_COPY = {
  // Mirrors lw-landing-create.mjs MESSAGES limit_personal/limit_shared.
  // Unknown scope must not tell the user they personally used today's
  // allowance when shared capacity may be what ran out (Dot #1).
  "limit-personal": "You've used today's free generations. Your idea is kept.",
  "limit-shared": "Today's shared free allowance is used up. Your idea is kept.",
  "limit-model":
    "There isn't enough of today's shared free allowance left for this AI model. Your idea is kept. The default model needs less, so it may still work.",
  "limit-unknown": "Today's free generations are used up. Your idea is kept.",
  "sign-in":
    "Sign in to create your website. Your idea is kept — it didn’t count against your allowance.",
  busy: "Another creation is already in progress. Please wait for it to finish. Your idea is kept.",
  "charged-unsaved":
    "Your website generated, but it couldn’t be saved to the editor, and that generation counted against your allowance. Your idea is kept. Trying again uses another generation.",
  "reload-generated":
    "This page lost its connection before the result arrived, so we can’t tell from here whether your website was saved. Check My websites before trying again. That generation counted against your allowance. Your idea is kept. Trying again uses another generation.",
  "not-sent":
    "Creating your website was interrupted before it started. It didn’t count against your allowance. Your idea is kept.",
  consent:
    "Please confirm before creating. Your idea is kept — it didn’t count against your allowance.",
  "edit-brief": "Check your idea and try again. It didn’t count against your allowance.",
};
// Why a Google model failed (src/gemini-testing.mjs).
const counted = (why) =>
  why +
  " That generation counted against your allowance. Your idea is kept. Trying again uses another generation.";
Object.assign(REASON_COPY, {
  ai_busy: counted(
    "Google’s free model is too busy right now. Try again later or choose another model.",
  ),
  ai_quota: counted("Google’s free limit for this model is used up for now. Choose another model."),
  ai_timeout: counted(
    "Google’s model took too long to answer. Try a shorter idea or another model.",
  ),
  ai_model: counted("Google didn’t accept this request for this model. Choose another model."),
  ai_length: counted("Google’s model ran out of room. Try a shorter idea or another model."),
  ai_declined: counted("Google’s model declined this idea. Change it or choose another model."),
  ai_format: counted(
    "Google’s model answered, but not in a form we can turn into a website. Try again or choose another model.",
  ),
  ai_error: counted("Google’s model couldn’t finish. Choose another model."),
});
const COUNTED_COPY =
  "That didn’t generate, and that generation counted against your allowance. Your idea is kept. Trying again uses another generation.";
export const reasonCopy = (reason) => REASON_COPY[reason] ?? COUNTED_COPY;
// Reasons the server can report for one exact operation, and whether it counted.
const ATTEMPT_SETTLED_COUNTED = Object.freeze({
  "reload-generated": true,
  counted: true,
  "not-sent": false,
});
// Exact local date/time reset, mirroring formatQuotaReset in
// lw-landing-create.mjs (founder ruling: exact local reset, raw
// resetAtUtc never rendered). Only a validated UTC-midnight boundary
// is rendered; anything else claims no reset time.
function formatResetLocal(resetAtUtc) {
  const t = typeof resetAtUtc === "string" ? Date.parse(resetAtUtc) : NaN;
  if (!Number.isFinite(t) || t % 86_400_000 !== 0) return "";
  try {
    const when = new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(t));
    return ` Resets ${when} (midnight UTC).`;
  } catch {
    return "";
  }
}
function fail(state, { counted, safeMessage, reason, resetAtUtc, limitScope } = {}) {
  const c = counted === true ? true : counted === false ? false : null;
  const message = typeof safeMessage === "string" && safeMessage.trim() ? safeMessage.trim() : null;
  const r =
    typeof reason === "string" && reason
      ? reason
      : c === null
        ? "unconfirmed"
        : c
          ? "counted"
          : "not-counted";
  const scope = ["personal", "shared", "model"].includes(limitScope) ? limitScope : null;
  const copy =
    r === "limit"
      ? REASON_COPY[`limit-${scope ?? "unknown"}`] + formatResetLocal(resetAtUtc)
      : (REASON_COPY[r] ??
        (c === null
          ? UNCONFIRMED_COPY
          : c === true
            ? COUNTED_COPY
            : "That didn’t generate. It didn’t count against your allowance. Your idea is kept."));
  return accept(
    {
      ...state,
      status: "failed",
      cancelling: false,
      counted: c,
      failureMessage: message ?? copy,
      failureReason: r,
      resetAtUtc: resetAtUtc ?? null,
      limitScope: r === "limit" ? scope : null,
      unreconciled: c === null,
    },
    [announce(message ?? copy), focus("progress-heading")],
  );
}

export function failureCopy(state) {
  if (state.status !== "failed") return null;
  return state.failureMessage ?? UNCONFIRMED_COPY;
}

// Layout contract tokens (host CSS implements these; tested here so the
// 390px and 1440px behaviours cannot silently drift apart).
export function layoutContract(width) {
  const mobile = typeof width === "number" && width < 720;
  return Object.freeze({
    breakpoint: mobile ? "mobile" : "desktop",
    columns: 1,
    contentMaxWidthPx: mobile ? null : 640,
    contentPaddingPx: mobile ? 16 : 32,
    actionLayout: mobile ? "full-width-stacked" : "inline",
    minTouchTargetPx: 44,
    statusAboveFold: true,
    horizontalScroll: false,
    headingWrap: true,
  });
}

// The steps on screen: done, current, waiting or failed. Empty when nothing was
// reported, or when the outcome is better told by the words alone.
function progressSteps(state) {
  const { stage, live, sections, quiet } = state.progress;
  const at = STAGES.indexOf(stage);
  const pending = state.status === "pending" && !state.resumed;
  const opening = state.status === "completed" && !state.handoffFailed && stage !== null;
  const failed =
    state.status === "failed" &&
    state.counted === true &&
    stage !== null &&
    !["charged-unsaved", "reload-generated"].includes(state.failureReason);
  if (!pending && !opening && !failed) return [];
  const written = opening || at >= 2;
  const step = (status, label, items = []) => ({ status, label, items });
  const steps = [stage === null ? step("current", "Sending your idea") : step("done", "Idea sent")];
  const items = sections.map((kind, i) => {
    const writing = !written && !failed && i === sections.length - 1;
    const cut = failed && !written && i === sections.length - 1;
    return {
      label: SECTION_NAMES[kind][0],
      note: writing ? (quiet ? "Started" : "Writing now") : cut ? "Not finished" : "Written",
      current: writing,
    };
  });
  if (written) steps.push(step("done", "Page written", items));
  else if (failed)
    // Say only what was reached: writing is claimed only once text arrived.
    return [
      ...steps,
      step(
        "failed",
        stage === "writing"
          ? "The AI stopped before finishing"
          : live
            ? "The AI didn’t start writing"
            : "The AI didn’t return a page",
        items,
      ),
    ];
  else if (stage === null) steps.push(step("waiting", "Write your page"));
  else if (stage === "sent")
    steps.push(
      step(
        "current",
        live ? "Waiting for the AI to start writing" : "Waiting for the AI to finish your page",
      ),
    );
  else
    steps.push(
      step(
        "current",
        quiet
          ? "Waiting for the AI to continue"
          : sections.length
            ? SECTION_NAMES[sections.at(-1)][1]
            : "Writing your page",
        items,
      ),
    );
  if (failed) return [...steps, step("failed", "The page couldn’t be used")];
  steps.push(
    opening
      ? step("done", "Page checked")
      : written
        ? step("current", "Checking the page")
        : step("waiting", "Check the page"),
  );
  steps.push(
    opening ? step("current", "Opening your editor") : step("waiting", "Open your editor"),
  );
  return steps;
}
// Spoken once per stage, not once per section.
const STAGE_ANNOUNCEMENTS = { writing: "Writing your page.", checking: "Checking the page." };

export function deriveView(state, { width = 1440, reducedMotion = false } = {}) {
  const pending = state.status === "pending";
  const actions = [];
  if (pending && state.capabilities.cancelSupported)
    actions.push({
      id: "cancel",
      label: state.cancelling ? "Cancelling…" : "Cancel generation",
      enabled: !state.cancelling,
    });
  if (pending && state.capabilities.resumeSupported)
    actions.push({ id: "back", label: "Back — generation keeps going", enabled: true });
  if (pending && state.resumed)
    actions.push({ id: "back", label: "Back to your idea", enabled: true });
  if (state.status === "failed") {
    // Reason decides the next action — never a blanket Try again.
    if (state.failureReason === "sign-in")
      actions.push({ id: "sign-in", label: "Sign in", enabled: true });
    else if (
      state.failureReason === "limit" ||
      (state.failureReason === "busy" && state.counted !== null)
    )
      actions.push({
        id: "wait",
        label: state.failureReason === "limit" ? "Wait for reset" : "Wait",
        enabled: false,
      });
    else if (state.counted === null) {
      // Unknown outcome (Dot #3): retry stays blocked, but the user
      // gets a reachable check path instead of a dead end.
      actions.push({ id: "check-usage", label: "Check my usage", enabled: true });
      actions.push({ id: "my-websites", label: "Check My websites", enabled: true });
    } else {
      // Generated is not the same as saved: let the person look first.
      if (state.failureReason === "reload-generated")
        actions.push({ id: "my-websites", label: "Check My websites", enabled: true });
      actions.push({
        id: "retry",
        label: "Try again — uses another generation",
        enabled: true,
      });
    }
    // Exactly one return action in every failure state.
    actions.push({ id: "back", label: "Back to your idea", enabled: true });
  }
  if (state.status === "completed") {
    // Reachable even while "Opening…" hangs or the editor refused
    // focus (Dot #2); opening the editor never generates again.
    actions.push({ id: "open-editor", label: "Open the editor", enabled: true });
    actions.push({ id: "back", label: "Back to your idea", enabled: true });
  }
  if (state.status === "cancelled") {
    actions.push({ id: "retry", label: "Create again — uses another generation", enabled: true });
    actions.push({ id: "back", label: "Back to your idea", enabled: true });
  }

  const heading =
    state.status === "completed"
      ? state.handoffFailed
        ? "Your draft is ready, but the editor didn't open"
        : "Your website draft is ready"
      : state.status === "failed"
        ? state.counted === null
          ? "We couldn't confirm that generation"
          : state.failureReason === "charged-unsaved"
            ? "Your draft generated but wasn't saved"
            : state.failureReason === "reload-generated"
              ? "Your website generated, but this page didn't receive it"
              : "That didn't generate"
        : state.status === "cancelled"
          ? "Generation cancelled"
          : state.resumed && pending
            ? "Checking on your website"
            : "Creating your website";
  const body = pending
    ? state.resumed
      ? RESUMED_COPY + (state.checkNote ? ` ${state.checkNote}` : "")
      : state.progress.live &&
          (!state.slow || (!state.progress.quiet && state.progress.stage !== "sent"))
        ? !state.slow
          ? STEPS_COPY
          : state.progress.stage === "checking"
            ? SLOW_CHECKING_COPY
            : state.verySlow
              ? STILL_WRITING_COPY
              : SLOW_WRITING_COPY
        : state.verySlow
          ? VERY_SLOW_COPY
          : state.slow
            ? SLOW_COPY
            : PENDING_COPY
    : state.status === "failed"
      ? failureCopy(state) + (state.checkNote ? ` ${state.checkNote}` : "")
      : state.status === "cancelled"
        ? "Your idea is kept — you can create again or edit it."
        : state.status === "completed"
          ? state.handoffFailed
            ? "Your website generated and counted toward today's allowance, but the editor didn't open. Opening the editor won't use another generation."
            : "Opening it in the editor…"
          : "";

  return Object.freeze({
    screen: state.status === "idle" ? "composer" : "progress",
    status: state.status,
    heading,
    body,
    // One polite live region; text changes only on real transitions.
    liveRegion: Object.freeze({ role: "status", ariaLive: "polite", message: body }),
    focusTarget:
      state.status === "completed" && !state.handoffFailed
        ? "editor-heading"
        : state.status === "idle"
          ? null
          : "progress-heading",
    headingTabIndex: -1,
    indicator: Object.freeze({
      kind: pending ? "indeterminate" : "none",
      percent: null, // never simulated
      steps: Object.freeze([]), // the bar has none; see view.steps
      ariaValueNow: null, // indeterminate progressbar omits valuenow
      animation: pending && !reducedMotion ? "indeterminate" : "none",
    }),
    steps: Object.freeze(progressSteps(state)),
    stageAnnouncement:
      (pending &&
        !(state.slow && state.progress.live) &&
        STAGE_ANNOUNCEMENTS[state.progress.stage]) ||
      "",
    actions: Object.freeze(actions.map((a) => Object.freeze(a))),
    submitEnabled: state.status === "idle" && !state.unreconciled,
    retryBlockedUnreconciled: state.unreconciled,
    failureReason: state.failureReason,
    recap: Object.freeze({ brief: state.briefRecap, starter: state.starterName, maxLines: 2 }),
    submitLabel: pending ? "Creating your website…" : "Create website ↑",
    briefPreserved: state.status !== "idle",
    briefEditable: !pending,
    // #226 v3 carry-over: the signed-in "nothing is created until…"
    // note contradicts pending/failure and stays hidden until edit.
    minorNoteHidden: state.status === "pending" || state.status === "failed",
    layout: layoutContract(width),
  });
}

// #245 counted-flag fallback adapter (Kevin, local only, 2026-12-26).
//
// Finding this closes: the real Create path has NO boolean `counted`
// field today. Counted-ness is encoded in the status taxonomy of
// public/account-generation-client.mjs + public/lw-landing-create.mjs
// (verified on the #226 v3 repo snapshot, main c3d907b0 lineage):
//   failed_counted / handoff_declined / *_after_generation -> counted
//   pre-dispatch refusals (nothing sent)                    -> not counted
//   unknown / session_changed / active / conflict / replay  -> unconfirmed
// So #245 must not wait for Claude to add a flag, and must never guess
// one. This adapter maps a landing/controller result to a
// progress-state.mjs event, fail-closed:
//   - unknown/missing/malformed status  -> counted:null, retry blocked
//   - a future explicit boolean `counted` is honoured only when it
//     does not contradict the status taxonomy; contradiction -> null
//   - counted is NEVER inferred from message/error text, HTTP codes,
//     or quota numbers (all attacker/server-drift shaped inputs)
//   - arbitrary server message text is never passed through as
//     safeMessage (it could claim counted/not-counted falsely or leak);
//     the state machine's own truthful copy governs, and `hostAction`
//     tells the host where to route the user instead.
// No DOM/network/timers. Local proposal only; not wired, not live.

const COUNTED_TRUE = new Set([
  "failed_counted",
  "handoff_declined",
  "editor_changed_after_generation",
  "account_changed_after_generation",
]);

// Refusals that happen before anything is dispatched, per the
// controller order in lw-landing-create.mjs create(): consent ->
// brief -> template -> sign-in -> references -> identity fence ->
// local busy -> dispatch. Limit/disabled/forbidden/guest_off are
// admission refusals from the generation client taxonomy.
const COUNTED_FALSE = new Map([
  ["consent_required", "confirm-consent"],
  ["invalid_input", "edit-brief"],
  ["invalid_operation", "edit-brief"],
  ["template_unsupported", "edit-brief"],
  ["references_unresolved", "fix-references"],
  ["sign_in_required", "sign-in"],
  ["guest_off", "sign-in"],
  ["account_changed_before_send", "sign-in"],
  ["local_busy", "wait"],
  ["limit", "wait-reset"],
  ["disabled", "back-to-idea"],
  ["forbidden", "back-to-idea"],
]);

// Ambiguous by construction: a previous/parallel attempt may have
// counted (active/conflict/replay), identity changed mid-flight
// (session_changed/account_changed), or the outcome is simply not
// confirmable (unknown/unavailable). Retry stays blocked until a
// human/usage check resolves it — never invite a second charge.
const UNCONFIRMED = new Set([
  "unknown",
  "unavailable",
  "session_changed",
  "account_changed",
  "active",
  "conflict",
  "replay",
]);

function taxonomyCounted(result) {
  const status = result?.status;
  if (typeof status !== "string") return undefined; // no taxonomy signal
  if (COUNTED_TRUE.has(status)) return true;
  if (COUNTED_FALSE.has(status)) return false;
  if (UNCONFIRMED.has(status)) return null;
  // landingCreateMessage(): stale + these reasons means generation
  // happened and counted, result just was not applied/saved.
  if (status === "stale" && ["session_not_confirmed", "editor_changed"].includes(result.reason))
    return true;
  return undefined; // unrecognised status: no signal, fail closed below
}

/**
 * Map a Create result to a progress-state event.
 * @returns frozen {event, counted, retryAllowed, classification,
 *   hostAction, sourceStatus} — event is ready for dispatch().
 */
export function mapCreateOutcome(result, { attemptId } = {}) {
  const sourceStatus = result && typeof result.status === "string" ? result.status : null;
  const base = { sourceStatus, hostAction: "back-to-idea" };

  if (sourceStatus === "completed") {
    const draftId = result.handoff?.projectId ?? result.projectId ?? result.draftId ?? null;
    if (result.handedOff === true && typeof draftId === "string" && draftId) {
      return Object.freeze({
        ...base,
        hostAction: "open-editor",
        counted: true, // a completed generation counted; not a failure
        retryAllowed: false,
        classification: "completed",
        event: Object.freeze({ type: "RESOLVE_COMPLETED", attemptId, draftId }),
      });
    }
    // Success we cannot point at (no draft id / handoff not accepted
    // as completed): unconfirmed per SPEC rule 2. Open question for
    // Claude/Job: structured Create may hand off an unsaved draft
    // with projectId null — that path needs an explicit
    // unsaved-handoff event, not a guessed success here.
    return Object.freeze({
      ...base,
      counted: null,
      retryAllowed: false,
      classification: "completed-without-draft",
      event: Object.freeze({ type: "REJECT_UNCONFIRMED", attemptId }),
    });
  }

  const fromTaxonomy = taxonomyCounted(result);
  const explicit = result?.counted === true ? true : result?.counted === false ? false : undefined;

  let counted;
  let classification;
  if (fromTaxonomy !== undefined && explicit !== undefined && fromTaxonomy !== explicit) {
    counted = null; // signals disagree: believe neither
    classification = "counted-signal-conflict";
  } else if (fromTaxonomy !== undefined) {
    counted = fromTaxonomy;
    classification =
      counted === true ? "counted" : counted === false ? "not-counted" : "unconfirmed";
  } else if (explicit !== undefined) {
    counted = explicit; // future server flag, no taxonomy to contradict
    classification = counted ? "counted" : "not-counted";
  } else {
    counted = null;
    classification = "unconfirmed";
  }

  // Carry the actual reason through (ChatGPT 8111040066): limit needs
  // its reset, sign-in needs sign-in, busy needs wait, and a charged
  // editor refusal generated-but-unsaved is not "didn't generate".
  // Dot QA 8120379339 #1: failed_counted did NOT generate (provider
  // failure, counted) — it is "counted", never "charged-unsaved".
  // Charged-unsaved is only an accepted generation whose editor
  // handoff was refused/lost. Limit scope comes from result.reason
  // (personal_generate/personal_refine vs shared_attempts/
  // shared_compute, account-generation-client.mjs); absent scope
  // stays null so copy never claims personal exhaustion.
  const reason =
    sourceStatus === "limit"
      ? "limit"
      : ["sign_in_required", "guest_off", "account_changed_before_send"].includes(sourceStatus)
        ? "sign-in"
        : ["local_busy", "active"].includes(sourceStatus)
          ? "busy"
          : [
                "handoff_declined",
                "editor_changed_after_generation",
                "account_changed_after_generation",
              ].includes(sourceStatus) ||
              (sourceStatus === "stale" && counted === true)
            ? "charged-unsaved"
            : sourceStatus === "consent_required"
              ? "consent"
              : [
                    "invalid_input",
                    "invalid_operation",
                    "template_unsupported",
                    "references_unresolved",
                  ].includes(sourceStatus)
                ? "edit-brief"
                : counted === null
                  ? "unconfirmed"
                  : counted
                    ? sourceStatus === "failed_counted" &&
                      Object.hasOwn(REASON_COPY, result?.reason)
                      ? result.reason
                      : "counted"
                    : "not-counted";
  const limitScope =
    reason === "limit"
      ? result?.reason === "personal_generate" || result?.reason === "personal_refine"
        ? "personal"
        : result?.modelLimited === true
          ? "model"
          : result?.reason === "shared_attempts" || result?.reason === "shared_compute"
            ? "shared"
            : null
      : null;
  const resetAtUtc =
    reason === "limit" &&
    typeof result?.resetAtUtc === "string" &&
    Number.isFinite(Date.parse(result.resetAtUtc))
      ? result.resetAtUtc
      : null;
  return Object.freeze({
    ...base,
    hostAction: COUNTED_FALSE.get(sourceStatus) ?? "back-to-idea",
    counted,
    reason,
    limitScope,
    resetAtUtc,
    retryAllowed: counted !== null && !["limit", "sign-in", "busy"].includes(reason),
    classification,
    event: Object.freeze({
      type: "RESOLVE_FAILED",
      attemptId,
      counted,
      reason,
      limitScope,
      resetAtUtc,
    }),
  });
}

// --- DOM renderer (joined Studio host) ---
const STEP_WORDS = { done: "Done: ", current: "Now: ", waiting: "Next: ", failed: "Stopped: " };
const STEP_ICONS = {
  done: ["M7.5 12.4l3 3 6-6.4"],
  current: [],
  waiting: [],
  failed: ["M12 6.5v7", "M12 17v.2"],
};
function stepIcon(doc, status) {
  const make = (name, attributes) => {
    const el = doc.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    return el;
  };
  const svg = make("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  svg.append(make("circle", { class: "ring", cx: 12, cy: 12, r: 10 }));
  if (status === "current") svg.append(make("circle", { class: "dot", cx: 12, cy: 12, r: 5 }));
  for (const d of STEP_ICONS[status]) svg.append(make("path", { d }));
  return svg;
}
function renderSteps(doc, view) {
  const stage = doc.getElementById("lw-landing-progress-stage");
  if (stage && stage.textContent !== view.stageAnnouncement)
    stage.textContent = view.stageAnnouncement;
  const list = doc.getElementById("lw-landing-progress-steps");
  if (!list) return;
  list.hidden = view.steps.length === 0;
  // Redraw only on a real change, so the moving dot does not restart.
  const key = JSON.stringify(view.steps);
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  list.replaceChildren(
    ...view.steps.map(({ status, label, items }) => {
      const row = el("li");
      row.dataset.status = status;
      if (status === "current") row.setAttribute("aria-current", "step");
      const words = el("div");
      const title = el("p", "lw-step-label");
      title.append(el("span", "lw-step-word", STEP_WORDS[status]), label);
      words.append(title);
      if (items.length) {
        const sections = el("ul");
        for (const item of items) {
          const line = el("li");
          if (item.current) line.dataset.current = "true";
          line.append(el("span", "", item.label), " ", el("span", "", item.note));
          sections.append(line);
        }
        words.append(sections);
      }
      row.append(stepIcon(doc, status), words);
      return row;
    }),
  );
}
export function renderCreateProgress(doc, view, onAction) {
  const section = doc.getElementById("lw-landing-progress");
  if (!section) return false;
  section.hidden = view.screen !== "progress";
  section.dataset.status = view.status;
  if (view.failureReason) section.dataset.failureReason = view.failureReason;
  else delete section.dataset.failureReason;
  const heading = doc.getElementById("lw-landing-progress-heading");
  heading.textContent = view.heading;
  const recap = doc.getElementById("lw-landing-progress-recap");
  const recapText = [view.recap.starter, view.recap.brief].filter(Boolean).join(" — ");
  recap.textContent = recapText;
  recap.hidden = !recapText;
  const body = doc.getElementById("lw-landing-progress-status");
  // Setting the same words again would make a screen reader repeat them.
  if (body.textContent !== view.liveRegion.message) body.textContent = view.liveRegion.message;
  body.dataset.state =
    view.status === "failed" ? "error" : view.status === "pending" ? "pending" : "";
  const indicator = doc.getElementById("lw-landing-progress-indicator");
  renderSteps(doc, view);
  indicator.hidden = view.indicator.kind === "none" || view.steps.length > 0;
  indicator.dataset.animation = view.indicator.animation;
  // Indeterminate: deliberately no aria-valuenow or percentage.
  indicator.removeAttribute?.("aria-valuenow");
  const actions = doc.getElementById("lw-landing-progress-actions");
  actions.innerHTML = "";
  for (const a of view.actions) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = a.label;
    b.disabled = !a.enabled;
    b.dataset.action = a.id;
    if (["retry", "sign-in", "open-editor", "check-usage"].includes(a.id)) b.className = "primary";
    b.onclick = () => onAction?.(a.id);
    actions.appendChild(b);
  }
  return true;
}
