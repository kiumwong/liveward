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
import { createAccountQuotaClient } from "./account-quota-client.mjs";

// Template prompt boundary: prompts come from lw-landing-data.mjs
// (frozen starter set). Claude prompt-match gate (#58 8036980645)
// is still pending; swapping wording is a data-only change there.
export const LW_PROMPT_SOURCE = Object.freeze({
  source: "frozen-starter-set",
  claudeMatch: "pending",
});

const MESSAGES = Object.freeze({
  completed: "Your website draft is ready in the editor.",
  limit_personal: "You've used today's free generations. Your idea is kept — Resets daily.",
  limit_shared: "Today's shared free allowance is used up. Your idea is kept — Resets daily.",
  sign_in_required: "Sign in to create. Your idea is kept right here.",
  session_changed: "Your sign-in changed, so nothing was created. Your idea is kept.",
  editor_changed: "Your idea changed while creating, so the result wasn't applied.",
  local_busy: "Already creating — one moment.",
  invalid_input: "That idea couldn't be sent. Shorten it and try again.",
  disabled: "Creating isn't available yet. Your idea is kept.",
  forbidden: "Creating isn't available for this account yet. Your idea is kept.",
  active: "A creation is already in progress for this account.",
  conflict: "That creation conflicted with another change. Your idea is kept.",
  replay: "That creation was already submitted. Your idea is kept.",
  failed_counted: "That didn't generate. Your idea is kept — you can try again.",
  unknown:
    "We couldn't confirm whether that generated. Your idea is kept; check My websites before trying again so you don't use another generation.",
  references_unresolved:
    "Finish adding your inspiration websites first, or remove them, then create. Your idea is kept.",
  consent_required: "Confirm you understand your idea will be sent, then continue.",
  guest_off: "Sign in to create — guest creation is off. Your idea is kept.",
});

export function landingCreateMessage(result) {
  if (!result) return MESSAGES.unknown;
  if (result.status === "limit")
    return result.reason === "personal_generate" || result.reason === "personal_refine"
      ? MESSAGES.limit_personal
      : MESSAGES.limit_shared;
  return MESSAGES[result.status] ?? MESSAGES.unknown;
}

// Quota view model for the consent modal. Reset copy is provisional:
// "Resets daily" is Job's recommendation, still Kiu's ruling; the
// server reset instant (UTC midnight) is never shown as local time.
export function quotaViewModel(view) {
  if (!view || view.known !== true)
    return Object.freeze({
      known: false,
      copy: "Free allowance: 2 generations and 3 refinements a day. Resets daily. (Checking your remaining allowance…)",
      canGenerate: null,
      guestGenerationEnabled: false,
    });
  const g = view.generateRemaining;
  const r = view.refineRemaining;
  const sharedOut = view.sharedAttemptsRemaining === 0 || view.sharedComputeExhausted;
  return Object.freeze({
    known: true,
    generateRemaining: g,
    refineRemaining: r,
    copy:
      `Free allowance: ${g} of 2 generations and ${r} of 3 refinements left today. Resets daily.` +
      (sharedOut ? " Today's shared allowance is used up." : ""),
    canGenerate: g > 0 && !sharedOut,
    guestGenerationEnabled: view.guestGenerationEnabled === true,
  });
}

const fingerprint = (s) =>
  JSON.stringify({
    brief: s.brief,
    siteName: s.siteName ?? "",
    selectedTemplate: s.selectedTemplate ?? -1,
    references: (s.references ?? []).map((r) => r.url ?? r.source ?? ""),
  });

export function createLandingCreateController({
  fetchFn,
  getIdentity,
  getLandingState,
  onHandoff = null,
  clock = Date.now,
} = {}) {
  if (![fetchFn, getIdentity, getLandingState].every((fn) => typeof fn === "function"))
    throw Error("Explicit transport, identity and landing-state ports required");
  let lease = null;
  const generation = createAccountGenerationClient({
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
  const quota = createAccountQuotaClient({ fetchFn, getIdentity, clock });
  let busy = false;
  return Object.freeze({
    // Refresh + read the canonical quota view (never grants permission;
    // server admission at dispatch remains authoritative).
    async quota() {
      const outcome = await quota.refresh();
      return Object.freeze({ outcome: outcome.status, view: quotaViewModel(quota.readView()) });
    },
    clearQuota: () => quota.clear(),
    stopWaiting: () => generation.stopWaiting(),
    async create({ consent = false } = {}) {
      const state = getLandingState();
      if (!consent) return Object.freeze({ status: "consent_required" });
      if (!state?.brief?.trim()) return Object.freeze({ status: "invalid_input" });
      const refs = state.references ?? [];
      const resolved = refs.filter((r) => r && typeof r === "object" && "evidence" in r);
      if (refs.length && resolved.length !== refs.length)
        return Object.freeze({ status: "references_unresolved" });
      if (busy) return Object.freeze({ status: "local_busy" });
      busy = true;
      lease = Object.freeze({ fingerprint: fingerprint(state) });
      try {
        quota.clear();
        const result = await generation.submit({
          kind: "generate",
          prompt: state.brief,
          ...(resolved.length ? { references: resolved.map((r) => r.evidence) } : {}),
        });
        if (result.status !== "completed") return result;
        // canApply must be checked synchronously before handoff.
        if (result.canApply?.() !== true) return Object.freeze({ status: "editor_changed" });
        const handoff = Object.freeze({
          html: result.html,
          brief: state.brief,
          siteName: state.siteName ?? "",
          selectedTemplate: state.selectedTemplate ?? -1,
          promptSource: LW_PROMPT_SOURCE,
        });
        // Editor/workspace boundary: Kevin's shell receives the draft;
        // landing never writes workspace ids or claims Saved.
        const accepted = onHandoff ? onHandoff(handoff) === true : false;
        return Object.freeze({ status: "completed", handedOff: accepted, handoff });
      } finally {
        busy = false;
        lease = null;
      }
    },
  });
}
