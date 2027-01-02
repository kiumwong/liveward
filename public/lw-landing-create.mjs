// Slice C — landing Create/consent/quota wiring (Job lane, flag-off).
// Wires the Slice A landing to the EXISTING canonical clients:
// account-generation-client.mjs (POST /api/generate) and
// account-quota-client.mjs (GET /api/workspace/quota). No hand-rolled
// dispatch, no guest path, no bearer token, no retry. Transport is
// injected (fetchFn) so local tests use mocked/synthetic responses
// only; production composition supplies the bound transport + live
// identity getter at switch-on time (separate founder GO).
//
// Editor lease: the landing state fingerprint captured at dispatch.
// If the user edits the brief/template/references mid-flight, the
// completed HTML is NOT handed to the editor (stale), matching the
// canonical client's canApply contract.
//
// Inspiration references: generation accepts resolved reference
// evidence objects (existing app.js references flow), not raw URLs.
// Unresolved {url,trait} entries block dispatch honestly instead of
// guessing a server shape; reference resolution wiring stays with
// the existing references handler (Claude/Dot fetch safety).
import { createAccountGenerationClient } from "./account-generation-client.mjs";
import { sharedOnlyAllowance, createAccountQuotaClient } from "./account-quota-client.mjs";
import { resolveInspiration } from "./lw-landing-inspiration.mjs";

// Template prompt boundary: prompts come from lw-landing-data.mjs
// (frozen starter set). Claude prompt-match gate (#58 8036980645)
// is still pending; swapping wording is a data-only change there.
export const LW_PROMPT_SOURCE = Object.freeze({
  source: "frozen-starter-set",
  claudeMatch: "pending",
});

const DAY_MS = 86_400_000;

// Founder decision Dec 24 10:25 ET: show the exact reset time.
// Verified boundary: account-quota-client.mjs + src/free-quota-
// projection.mjs + src/account-quota-http.mjs all require
// resetAtUtc to be the exact next UTC midnight. Render that instant
// in the user's local timezone (Intl handles DST), always with the
// local date and "(midnight UTC)" so visible and screen-reader copy
// are identical and unambiguous across date rollover.
export function nextQuotaResetAt(now = Date.now()) {
  const ms = Number.isFinite(now) ? now : Date.now();
  return new Date((Math.floor(ms / DAY_MS) + 1) * DAY_MS);
}

export function formatQuotaReset(
  resetAtUtc,
  { now = Date.now(), timeZone, locale = "en-US" } = {},
) {
  const parsed = resetAtUtc ? Date.parse(resetAtUtc) : NaN;
  const reset =
    Number.isFinite(parsed) && parsed % DAY_MS === 0 ? new Date(parsed) : nextQuotaResetAt(now);
  try {
    const when = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      ...(timeZone ? { timeZone } : {}),
    }).format(reset);
    return `Resets ${when} (midnight UTC).`;
  } catch {
    // Founder rule: never render the raw resetAtUtc timestamp.
    return "Resets at midnight UTC.";
  }
}

const MESSAGES = Object.freeze({
  completed: "Your website draft is ready in the editor.",
  limit_personal: "You've used today's free generations. Your idea is kept.",
  limit_shared: "Today's shared free allowance is used up. Your idea is kept.",
  model_used_up:
    "That Google model has no free requests left today, so nothing was sent or counted. Your idea is kept. Choose another AI model.",
  limit_model:
    "There isn't enough of today's shared free allowance left for this AI model. Your idea is kept. The default model needs less, so it may still work.",
  sign_in_required: "Sign in to create. Your idea is kept right here.",
  session_changed:
    "Your sign-in changed. We couldn't confirm whether generation finished or used your allowance. Your idea is kept. Check your usage before creating again.",
  editor_changed: "Your idea changed while creating, so the result wasn't applied.",
  local_busy: "Already creating — one moment.",
  invalid_input: "That idea couldn't be sent. Shorten it and try again.",
  disabled: "Creating isn't available yet. Your idea is kept.",
  forbidden: "Creating isn't available for this account yet. Your idea is kept.",
  active: "A creation is already in progress for this account.",
  conflict: "That creation conflicted with another change. Your idea is kept.",
  replay: "That creation was already submitted. Your idea is kept.",
  failed_counted:
    "Generation failed and counted toward today's allowance. Your idea is kept. Trying again will use another generation.",
  unknown:
    "We couldn't confirm whether that generated, and it may still complete. Your idea is kept — please don't create again yet, so you don't use another generation.",
  references_unresolved:
    "Finish adding your inspiration websites first, or remove them, then create. Your idea is kept.",
  consent_required: "Confirm you understand your idea will be sent, then continue.",
  // Charged-but-unsaved refusals (Job/Dot #235): disclose the counted
  // allowance, keep the idea, and never point to My websites — there
  // is no saved revision there without a save receipt. Retry is an
  // explicit choice to use another generation, never implied free.
  handoff_declined:
    "Your draft generated and counted toward today's allowance, but the editor didn't accept it, so it isn't saved. Your idea is kept — create again only if you choose to use another generation.",
  editor_changed_after_generation:
    "That generation counted toward today's allowance, but the result wasn't applied or saved. Your idea is kept — create again only if you choose to use another generation.",
  guest_off: "Sign in to create — guest creation is off. Your idea is kept.",
  template_unsupported:
    "That starter template isn't applied by Create yet, so nothing was sent. Clear the template selection to create from your edited prompt, or keep editing. Your idea is kept.",
  account_changed:
    "Your account changed while creating, so the result wasn't applied or saved. Your idea is kept.",
  account_changed_before_send:
    "Your account changed before anything was sent, so nothing was created or counted. Your idea is kept — check you're signed in as the right account, then create when ready.",
  account_changed_after_generation:
    "Your account changed while creating. That generation counted toward today's allowance, but the result wasn't applied or saved. Your idea is kept — create again only if you choose to use another generation.",
});

export function landingCreateMessage(result, options = {}) {
  if (!result) return MESSAGES.unknown;
  if (
    result.status === "stale" &&
    ["session_not_confirmed", "editor_changed"].includes(result.reason)
  )
    return MESSAGES.editor_changed_after_generation;
  if (result.status === "limit") {
    // Only this model is out, and on Google's day, so no reset time is given.
    if (result.reason === "model_used_up") return MESSAGES.model_used_up;
    const base =
      result.reason === "personal_generate" || result.reason === "personal_refine"
        ? MESSAGES.limit_personal
        : result.modelLimited === true
          ? MESSAGES.limit_model
          : MESSAGES.limit_shared;
    return `${base} ${formatQuotaReset(result.resetAtUtc, options)}`;
  }
  return MESSAGES[result.status] ?? MESSAGES.unknown;
}

// Quota view model for the consent modal (#230). Checking/unavailable
// never shows counts or a reset claim — only a known server view may
// state allowance/reset. Known-state reset wording: exact local
// time, founder ruling final Dec 24 14:35 ET (supersedes the
// daily-reset record); no-stale-claim applies while checking.
// One customer-facing allowance line shared by the Create consent and
// the signed-in Studio usage presenter. Call only with verified counts;
// the shared-only entitlement is never inferred from email or client UI.
export function formatRemainingAllowance(view) {
  const bucket = (n, noun) =>
    n === 0 ? `No ${noun}s left` : `${n} ${noun}${n === 1 ? "" : "s"} left`;
  return sharedOnlyAllowance(view)
    ? `Founder access: No personal generation or refinement limits. ${view.sharedAttemptsRemaining} shared attempts left today`
    : `${bucket(view.generateRemaining, "generation")} · ${bucket(view.refineRemaining, "refinement")}`;
}

export function quotaViewModel(view, options = {}) {
  const resetCopy = formatQuotaReset(view?.resetAtUtc, options);
  if (!view || view.known !== true) {
    const unavailable = options.state === "unavailable";
    return Object.freeze({
      known: false,
      state: unavailable ? "unavailable" : "checking",
      resetAtUtc: null,
      resetCopy: "",
      copy: unavailable
        ? "We couldn't check your remaining allowance. Creating will confirm it first."
        : "Checking your remaining allowance…",
      canGenerate: null,
      guestGenerationEnabled: false,
    });
  }
  const g = view.generateRemaining;
  const r = view.refineRemaining;
  // Truthful quota (#230): a malformed known view (non-integer or
  // out-of-range counts) is unavailable, never rendered as counts.
  const validCount = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
  const unlimited = sharedOnlyAllowance(view);
  if (!unlimited && (!validCount(g, 2) || !validCount(r, 3)))
    return quotaViewModel(null, { ...options, state: "unavailable" });
  const sharedOut = view.sharedAttemptsRemaining === 0 || view.sharedComputeExhausted;
  // Compact shared line (#230, founder UX feedback 2026-12-29): the
  // two distinct server-confirmed buckets side by side, never summed
  // into "credits" and never shown as "x of y". Reset detail stays
  // secondary (resetCopy) while generations remain, and moves into
  // the line only when generation is exhausted, naming the blocked
  // operation and when it resets.
  const line = formatRemainingAllowance(view);
  return Object.freeze({
    known: true,
    generateRemaining: g,
    refineRemaining: r,
    resetAtUtc: view.resetAtUtc,
    resetCopy,
    copy: sharedOut
      ? `${line}. Creating is unavailable — today's shared allowance is used up. ${resetCopy} Your idea is kept.`
      : g === 0
        ? `${line}. Creating is unavailable until the reset. ${resetCopy} Your idea is kept.`
        : line,
    canGenerate: g > 0 && !sharedOut,
    computeExhausted: view.sharedComputeExhausted === true,
    guestGenerationEnabled: view.guestGenerationEnabled === true,
  });
}

// Identity fence (Kevin #226): capture the displayed account before
// any await; a switch/sign-out during quota or Create must never let
// the new account inherit the old account's counts or result.
export function landingIdentityKey(identity) {
  if (!identity || typeof identity !== "object") return null;
  const ref = identity.accountRef ?? identity.accountId ?? identity.id;
  if (typeof ref !== "string" || !ref) return null;
  // Narrow to accountRef+epoch (Kevin #234): a same-account token
  // refresh changing expiresAt/status must not false-fence Create.
  return JSON.stringify({
    ref,
    epoch: Number.isInteger(identity.epoch) ? identity.epoch : null,
  });
}

const fingerprint = (s) =>
  JSON.stringify({
    brief: s.brief,
    featureInstructions: s.featureInstructions ?? "",
    siteName: s.siteName ?? "",
    selectedTemplate: s.selectedTemplate ?? -1,
    libraryFeatures: s.libraryFeatures ?? [],
    model: s.model ?? "auto",
    references: (s.references ?? []).map((r) => [
      r.url ?? r.source ?? "",
      r.trait ?? "",
      r.borrow ?? [],
    ]),
  });

export function createLandingCreateController({
  fetchFn,
  getIdentity,
  getLandingState,
  onHandoff = null,
  inspirationAdapter = null,
  creationContract = null,
  clock = Date.now,
} = {}) {
  // Slice K: when Claude's canonical creation contract is supplied it
  // is the ONLY dispatch — no own generation/quota client is created.
  const contract =
    creationContract && typeof creationContract.submit === "function" ? creationContract : null;
  if (
    typeof getLandingState !== "function" ||
    (!contract && ![fetchFn, getIdentity].every((fn) => typeof fn === "function"))
  )
    throw Error("Explicit transport, identity and landing-state ports required");
  let lease = null;
  const generation = contract
    ? null
    : createAccountGenerationClient({
        fetchFn,
        getIdentity,
        captureEditor: () => lease,
        isEditorCurrent: (capture) => {
          try {
            return !!capture && capture.fingerprint === fingerprint(getLandingState());
          } catch {
            return false;
          }
        },
        clock,
      });
  const quota = contract ? null : createAccountQuotaClient({ fetchFn, getIdentity, clock });
  let busy = false;
  const identityKey = () => {
    try {
      return typeof getIdentity === "function" ? landingIdentityKey(getIdentity()) : null;
    } catch {
      return null;
    }
  };
  const templateSupported =
    !contract || contract.supportsSelectedTemplate === true || contract.templateSupported === true;
  return Object.freeze({
    templateSupported,
    identityKey,
    attemptRecovery: contract?.attemptRecovery ?? null,
    // Held while the consent dialog is open (see createCreationContract.hold).
    hold: () => (contract?.hold ? contract.hold() : () => {}),
    // Finish a running account check before consent or dispatch (see settleAccountCheck).
    // consentKey is the identity key the person consented under: the same account checked
    // again keeps that consent, any other account ends it.
    async settleAccount({ consentKey = null, onWaiting } = {}) {
      if (typeof contract?.settleAccount === "function") {
        const r = await contract.settleAccount({ onWaiting });
        if (r?.ok !== true)
          return Object.freeze({ status: r?.reason ?? "account_check_pending", key: null });
      }
      const key = identityKey();
      if (key === null) return Object.freeze({ status: "signed_out", key });
      const changed = consentKey !== null && JSON.parse(consentKey).ref !== JSON.parse(key).ref;
      return Object.freeze({ status: changed ? "account_changed" : "ready", key });
    },
    // Refresh + read the canonical quota view (never grants permission;
    // server admission at dispatch remains authoritative).
    async quota() {
      if (contract) {
        if (typeof contract.quota !== "function")
          return Object.freeze({
            outcome: "unavailable",
            view: quotaViewModel(null, { now: clock(), state: "unavailable" }),
          });
        const identityBefore = identityKey();
        const raw = await contract.quota();
        const view = raw?.view ?? raw;
        // Stale/unknown quota (Kevin #226/#230): never trust supplied
        // copy or counts when the refresh is stale, known is not
        // explicitly true, or the account changed during the check.
        const stale = raw?.stale === true || view?.stale === true || raw?.known === false;
        const identityChanged = identityBefore !== null && identityKey() !== identityBefore;
        const known = !stale && !identityChanged && view?.known === true;
        return Object.freeze({
          outcome: known ? "updated" : "unavailable",
          view: quotaViewModel(known ? view : null, {
            now: clock(),
            state: known ? "known" : "unavailable",
          }),
        });
      }
      const outcome = await quota.refresh();
      return Object.freeze({
        outcome: outcome.status,
        view: quotaViewModel(quota.readView(), {
          now: clock(),
          state: outcome.status === "updated" ? "known" : "unavailable",
        }),
      });
    },
    clearQuota: () => (contract ? contract.clearQuota?.() : quota.clear()),
    // Composer pre-consent inspiration check (#229): resolve through
    // the same fail-closed adapter create() uses, so pending/ready/
    // failed states are known before generation consent. Zero
    // generation dispatch; with a contract, create() then uses only what was checked here.
    async resolveInspiration(refs, retained) {
      if (contract?.resolveInspiration) {
        const r = await contract.resolveInspiration(refs ?? [], retained);
        return Object.freeze({
          status: r?.status ?? "unresolved",
          failedUrls: r?.failedUrls ?? [],
          failures: r?.failures ?? [],
          limits: r?.limits ?? [],
          looks: r?.looks ?? [],
          // Only catalog IDs leave the account-bound cache. Never persist evidence.
          detected:
            r?.detected ??
            r?.references?.map((ref) => ref.observations?.features?.map((f) => f.id) ?? []) ??
            [],
        });
      }
      const resolution = await resolveInspiration(refs ?? [], inspirationAdapter);
      return Object.freeze({
        status: resolution.status,
        failedUrls: resolution.failedUrls ?? [],
      });
    },
    // Claude contract #233 has no stopWaiting: never show/claim a stop
    // control on that path. Legacy own-client path keeps its real one.
    // Extra models for the signed-in account; almost always none.
    testingModels: async () => (await contract?.testingModels?.()) ?? [],
    stopWaiting: () => (contract ? false : generation.stopWaiting()),
    // Read live: the contract turns it on only after the server says so.
    get inspirationSupported() {
      return !contract || contract.inspirationSupported === true;
    },
    get photoInspirationSupported() {
      return contract?.photoInspirationSupported === true;
    },
    async create({ consent = false, googleConsent = false } = {}) {
      const state = getLandingState();
      if (!consent) return Object.freeze({ status: "consent_required" });
      if (!state?.brief?.trim()) return Object.freeze({ status: "invalid_input" });
      const prompt = state.brief + (state.featureInstructions ?? "");
      if (prompt.length > 4000) return Object.freeze({ status: "invalid_input" });
      // Template honesty (Kevin #226): until Claude's contract
      // declares it applies selectedTemplate, refuse before consent
      // dispatch rather than silently dropping the choice. The
      // edited starter prompt stays in the brief; clearing the
      // selection is the explicit path to create from that prompt.
      if (contract && (state.selectedTemplate ?? -1) >= 0 && !templateSupported)
        return Object.freeze({ status: "template_unsupported" });
      // The server's default model is asked for by leaving the model out.
      const model = {
        ...(state.model && state.model !== "auto" ? { model: state.model } : {}),
        ...(googleConsent === true ? { googleConsent: true } : {}),
      };
      const identityBefore = identityKey();
      if (contract && typeof getIdentity === "function" && identityBefore === null)
        return Object.freeze({ status: "sign_in_required" });
      const refs = state.references ?? [];
      // After consent nothing is read: a link that is not already checked as it stands now
      // goes back to the composer.
      const resolution = contract?.checkedInspiration
        ? await contract.checkedInspiration(refs)
        : await resolveInspiration(refs, inspirationAdapter);
      if (resolution.status !== "resolved")
        return Object.freeze({
          status: "references_unresolved",
          failedUrls: resolution.failedUrls ?? refs.map((r) => r.url),
          failures: resolution.failures ?? [],
        });
      const resolved = resolution.references ?? [];
      if (identityBefore !== null && identityKey() !== identityBefore)
        return Object.freeze({ status: "account_changed_before_send" });
      if (busy) return Object.freeze({ status: "local_busy" });
      busy = true;
      lease = Object.freeze({ fingerprint: fingerprint(state) });
      try {
        if (contract) contract.clearQuota?.();
        else quota.clear();
        const result = contract
          ? await contract.submit({
              kind: "generate",
              prompt,
              siteName: state.siteName ?? "",
              selectedTemplate: state.selectedTemplate ?? -1,
              ...model,
              ...(state.libraryFeatures?.length
                ? { libraryFeatures: [...state.libraryFeatures] }
                : {}),
              ...(resolved.length ? { references: resolved } : {}),
              ...(refs.some((ref) => ref.borrow?.length)
                ? { borrowBySource: refs.map((ref) => ref.borrow ?? []) }
                : {}),
            })
          : await generation.submit({
              kind: "generate",
              prompt,
              ...model,
              ...(state.libraryFeatures?.length
                ? { libraryFeatures: [...state.libraryFeatures] }
                : {}),
              ...(resolved.length ? { references: resolved } : {}),
            });
        if (result.status !== "completed")
          return result.status === "limit"
            ? Object.freeze({
                ...result,
                // Too little shared compute for this model; the default needs less.
                ...(model.model && ["shared_compute", "testing_attempts"].includes(result.reason)
                  ? { modelLimited: true }
                  : {}),
                resetAtUtc: nextQuotaResetAt(clock()).toISOString(),
              })
            : result;
        // Identity fence before handoff, independent of canApply:
        // Claude's fence may capture late (Kevin #226), so Job's
        // pre-submit capture governs whether this account may
        // receive the result.
        if (identityBefore !== null && identityKey() !== identityBefore)
          return Object.freeze({ status: "account_changed_after_generation" });
        // canApply must be checked synchronously before handoff.
        if (result.canApply?.() !== true)
          return Object.freeze({ status: "editor_changed_after_generation" });
        const handoff = Object.freeze({
          html: result.html,
          projectId: result.projectId ?? null,
          alreadyApplied: !!contract,
          brief: state.brief,
          siteName: state.siteName ?? "",
          selectedTemplate: state.selectedTemplate ?? -1,
          promptSource: LW_PROMPT_SOURCE,
        });
        // Editor/workspace boundary: Kevin's shell receives the draft;
        // landing never writes workspace ids or claims Saved.
        let accepted = false;
        try {
          accepted = onHandoff ? onHandoff(handoff) === true : false;
        } catch {
          accepted = false;
        }
        // False-success guard (Kevin review 8038065708): only announce
        // ready after the receiver accepts; declined preserves the
        // generated result for recovery, never resubmits.
        if (!accepted)
          return Object.freeze({ status: "handoff_declined", handedOff: false, handoff });
        return Object.freeze({ status: "completed", handedOff: true, handoff });
      } finally {
        busy = false;
        lease = null;
      }
    },
  });
}
