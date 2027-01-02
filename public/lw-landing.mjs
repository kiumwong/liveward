// Slice A — R9.2 landing/creation port (Job lane, flag-off).
// Default-off: mounts only when R92_FE1_ENABLED === "true" is supplied
// by the server-owned flag boundary (future wiring) or injected by a
// local synthetic test. Absent/unknown = legacy Studio untouched.
// Reuses existing modules: starter-previews.js (exact previews),
// sign-in.html entry, account-generation-client boundary via injected
// generation client. No live inference from this module itself.
import { asksForForm } from "./form-request.mjs";
import {
  inspirationFailureCopy,
  inspirationReadyCopy,
  photoFailureCopy,
  photoFileCopy,
} from "./lw-landing-inspiration.mjs";
import { downscaleUpload, MAX_UPLOAD_URI_CHARS } from "./lw-photo-upload.mjs";
import {
  selectedNotes,
  instructions,
  mountLibrary,
  normalizePicks,
  normalizePicksForSource,
} from "./lw-library.mjs";
import { STARTER_PREVIEWS } from "/starter-previews.js";
import { LW_STARTERS, starterMatchesSearch } from "/lw-landing-data.mjs";
import { fe1Enabled } from "/r92-fe1.mjs";
import { settledAttemptReason, unconfirmedAttempt } from "/create-attempt-recovery.mjs";
import {
  createProgress,
  deriveView,
  dispatch as dispatchProgress,
  mapCreateOutcome,
  renderCreateProgress,
} from "/lw-create-progress.mjs";

import {
  CONTINUATION_CONSUMED_KEY,
  CONTINUATION_KEY,
  CONTINUATION_PROOF_KEY,
  GUEST_OWNER,
  LANDING_STATE_KEY as LEGACY_STATE_KEY,
  SESSION_DRAFT_CONSUMED_KEY,
  SESSION_DRAFT_KEY,
  addConsumedContinuation,
  addConsumedSessionDraft,
  continuationNonce,
  decideAssociationConsumption,
  decideSessionDraft,
  makeContinuation,
  makeSessionDraft,
  parseConsumedContinuations,
  parseConsumedSessionDrafts,
  parseContinuation,
  parseReturnProof,
  parseSessionDraft,
  sessionDraftOwner,
} from "/lw-landing-state.mjs";

// An unresolved attempt is checked at 2 s, then less and less often, up to
// every 30 s. The server calls an overdue one unconfirmed after 15 minutes, so
// this many checks always outlast it.
const CHECK_FIRST_MS = 2_000;
const CHECK_MAX_MS = 30_000;
const CHECK_LIMIT = 40;

export function mountLanding({
  env = {},
  document: doc = globalThis.document,
  storage = null,
  auth: authIn = null,
  generation = null,
  createController: controllerIn = null,
  navigate = null,
  onMyWebsites: dashIn = null,
  onProfile: profIn = null,
  onEditorFocus: editorIn = null,
} = {}) {
  let auth = authIn,
    createController = controllerIn;
  let onMyWebsites = dashIn,
    onProfile = profIn,
    onEditorFocus = editorIn;
  if (!fe1Enabled(env)) return Object.freeze({ mounted: false, reason: "flag_off" });
  const $ = (id) => doc.getElementById(id);
  const root = $("lw-landing-root");
  if (!root) return Object.freeze({ mounted: false, reason: "no_root" });
  // Idempotent composition: auto-mount + explicit mount (or a second
  // bootstrap) must never duplicate listeners, gallery, or dialogs.
  if (root.dataset.lwLandingMounted === "true" && root.__lwLandingHandle) {
    // Late composition wiring updates callbacks on the one mount.
    root.__lwLandingHandle.setComposition?.({
      auth: authIn,
      createController: controllerIn,
      onMyWebsites: dashIn,
      onProfile: profIn,
      onEditorFocus: editorIn,
    });
    return root.__lwLandingHandle;
  }
  root.dataset.lwLandingMounted = "true";

  // Flag on: show landing, hide legacy landing only (Kevin workspace
  // regions untouched).
  root.hidden = false;
  const legacy = $("landing");
  if (legacy) legacy.hidden = true;
  // Flag-on header parity: hide legacy chrome (flag-off untouched).
  for (const id of ["health", "projectsButton", "profileButton", "workspaceAvailability"]) {
    const el = $(id);
    if (el) el.hidden = true;
  }
  doc.querySelector("header .muted")?.setAttribute("hidden", "");
  for (const id of ["lw-landing-login", "lw-landing-get-started"]) {
    const el = $(id);
    if (el) el.hidden = false;
  }

  const brief = $("lw-landing-brief");
  const start = $("lw-landing-create");
  const status = $("lw-landing-status");
  const createStatus = $("lw-landing-create-status");
  // One live region only: visible create status announces; the sr-only
  // status node is not live, so screen readers hear each message once.
  const announce = (msg, state = "") => {
    // The Create card is hidden while Inspiration is open.
    const pageStatus = beforeInspiration && $("lw-inspiration-status");
    if (pageStatus) pageStatus.textContent = msg;
    else if (createStatus) {
      createStatus.textContent = msg;
      createStatus.dataset.state = state;
    } else if (status) status.textContent = msg;
  };
  let selectedTemplate = -1;
  let pendingTemplate = -1;
  let autoName = false;
  let signedIn = false;
  let consentQuotaState = "checking";
  let consentQuotaRequest = 0;
  let consentIdentityKey = null;
  let creating = false;
  let checkingAccount = false;
  // Once a Create attempt starts, the signed-in note ("Nothing is
  // created until you choose Create website.") contradicts the
  // prominent pending/error status, so it stays hidden during the
  // wait and after a counted failure until the brief is edited.
  let createAttempted = false;
  const syncMinorNote = () => {
    const note = $("lw-landing-minor-note");
    if (note) note.hidden = createAttempted;
  };
  // Fresh vs existing draft (#228): fingerprint of the brief that
  // already produced a draft, so the fresh composer cannot silently
  // re-dispatch the same brief as a second generation.
  let createdFingerprint = null;
  // The AI model for the first draft; "auto" is the server's default, and "best"
  // is the best Google model with requests left, where Google's models are offered.
  // A saved choice this page does not offer (yet) is shown as unavailable.
  const modelSelect = $("lw-landing-model");
  const modelHint = $("lw-landing-model-hint");
  // Agreement to send this one idea to Google, asked only for a Google model.
  const googleBox = $("lw-landing-google");
  const googleCheck = $("lw-landing-google-check");
  const usualModelHint = modelHint?.textContent ?? "";
  let wantedModel = "auto";
  const modelChoice = () =>
    modelSelect?.selectedOptions?.[0]?.dataset?.model || modelSelect?.value || "auto";
  const setModelChoice = (value) => {
    wantedModel = typeof value === "string" ? value : "auto";
    if (!modelSelect) return;
    modelSelect.querySelector("[data-missing]")?.remove();
    const option = [...modelSelect.options].find((o) => o.value === wantedModel);
    if (!option) {
      // Never swap in another model silently: the person picks again.
      const missing = doc.createElement("option");
      missing.value = wantedModel;
      missing.textContent = "Your chosen model isn’t available right now";
      missing.dataset.missing = "true";
      missing.disabled = true;
      modelSelect.append(missing);
    }
    modelSelect.value = wantedModel;
    modelHint.textContent = option?.dataset.testing
      ? "Free from Google. Google gets your idea, feature notes and inspiration details. It may use them to improve its products, and people may read them, so we’ll ask you first each time." +
        (option.dataset.counted
          ? " Counts are requests Liveward recorded today against Google’s published free limit; Google may count differently. They restart at midnight Pacific time."
          : "") +
        (wantedModel.startsWith("antigravity-")
          ? " Antigravity can take up to five minutes. Google stores the request and a temporary workspace with no internet access. Liveward asks Google to delete both afterwards, but Google may keep a copy for a while."
          : "")
      : usualModelHint;
  };
  const usesGoogle = () => !!modelSelect?.selectedOptions?.[0]?.dataset.testing;
  // Google's free models, where this account may use them. Asked again at every account check; the same
  // person keeps the current list, and their choice, until the answer arrives.
  let modelRequest = 0;
  async function refreshTestingModels(samePerson) {
    if (!modelSelect) return;
    const request = ++modelRequest;
    const show = (models) => {
      for (const o of [...modelSelect.options]) {
        if (o.dataset.testing) o.remove();
        else if (o.dataset.label) o.textContent = o.dataset.label;
      }
      const best = models.find((m) => m.best);
      if (best) {
        const o = doc.createElement("option");
        o.value = "best";
        o.textContent = "Best available from Google · " + best.label;
        o.dataset.testing = "true";
        o.dataset.model = best.id;
        o.dataset.name = best.label;
        if (best.left !== undefined) o.dataset.left = best.left ?? "";
        modelSelect.append(o);
      }
      for (const { id, label, recommended, builtIn, used, perDay, left } of models) {
        const number = (n) => n.toLocaleString("en-US");
        const count =
          used === undefined
            ? ""
            : !Number.isInteger(used)
              ? " · count unavailable"
              : Number.isInteger(perDay)
                ? ` · ${number(used)} of ${number(perDay)} used`
                : ` · ${number(used)} used today`;
        if (builtIn) {
          const own = [...modelSelect.options].find(
            (o) => o.value === id || (o.dataset.label ?? o.textContent) === "Default · " + label,
          );
          if (own) {
            own.dataset.label ??= own.textContent;
            own.textContent = own.dataset.label + count;
          }
          continue;
        }
        const o = doc.createElement("option");
        o.value = id;
        o.dataset.name = label;
        o.textContent = label + (recommended ? " · Recommended" : "") + count;
        o.dataset.testing = "true";
        if (used !== undefined) o.dataset.counted = "true";
        // Only the founder has a testing cap of their own; "" means it is unknown.
        if (left !== undefined) o.dataset.left = left ?? "";
        modelSelect.append(o);
      }
      setModelChoice(wantedModel);
    };
    if (!samePerson) show([]);
    const models = signedIn ? ((await createController?.testingModels?.()) ?? []) : [];
    if (request !== modelRequest) return;
    show(models);
  }
  // After a Create, show the request it used.
  const recountModels = () => {
    if ([...(modelSelect?.options ?? [])].some((o) => o.dataset?.testing))
      void refreshTestingModels(true);
  };
  const briefFingerprint = () =>
    JSON.stringify({
      brief: brief.value,
      siteName: $("lw-landing-site-name").value.trim(),
      selectedTemplate,
      libraryFeatures,
      featureInstructions: featureText(),
      model: wantedModel, // the choice itself: "best" may come to mean another model
      refs: committedRefs().map((r) => [r.url, r.trait ?? "", r.borrow ?? []]),
    });
  // The idea as it was when consent was asked for.
  let consentFingerprint = null;
  let consentModel = null;
  // Who will write it, and a fresh answer to Google's box whenever that changes.
  const showGoogleConsent = () => {
    consentFingerprint = briefFingerprint();
    if (!googleBox) return;
    if (consentModel !== modelChoice()) googleCheck.checked = false;
    consentModel = modelChoice();
    googleBox.hidden = !usesGoogle();
    $("lw-landing-google-name").textContent =
      modelSelect?.selectedOptions?.[0]?.dataset?.name ?? "";
  };
  let checkingInspiration = false;
  let lastFocus = null;
  const inspireRefs = [];
  // While the Inspiration page is open, inspireRefs holds the staged websites and
  // beforeInspiration the ones in the idea. Leaving without Use inspiration parks
  // the staged ones in stagedInspiration. Nothing staged is saved or sent to Create.
  let beforeInspiration = null;
  let stagedInspiration = null;
  const copyPicks = (ref) => ({
    ref,
    borrow: ref.borrow && [...ref.borrow],
    notes: ref.notes && { ...ref.notes },
  });
  const showRefs = (list) =>
    inspireRefs.splice(
      0,
      inspireRefs.length,
      ...list.map(({ ref, borrow, notes }) => Object.assign(ref, { borrow, notes })),
    );
  const committedRefs = () =>
    beforeInspiration
      ? beforeInspiration.map(({ ref, borrow, notes }) => ({
          ...ref,
          borrow,
          notes,
        }))
      : [...inspireRefs];
  const heldPicks = () => [...(beforeInspiration ?? []), ...(stagedInspiration ?? [])];
  const everyRef = () => [...new Set([...inspireRefs, ...heldPicks().map((held) => held.ref)])];
  let enterPage, leavePage;
  const detections = new WeakMap();
  // Photos (#176). Images stay in this map only: never in a ref, the saved idea
  // or getState(). A photo's url is a key made up here, not an address.
  const isPhoto = (r) => r.kind === "photo";
  const noun = (r) => (isPhoto(r) ? "photo" : "website");
  const photoImages = new Map();
  const photoLooks = new WeakMap();
  let photoCount = 0;
  let photoDraft = null;
  let photoChoice = 0;
  function clearPhotoDraft() {
    photoChoice++;
    photoDraft = null;
    for (const id of ["lw-photo-file", "lw-photo-trait"]) if ($(id)) $(id).value = "";
    if ($("lw-photo-rights")) $("lw-photo-rights").checked = false;
    if ($("lw-photo-error")) $("lw-photo-error").textContent = "";
    showPhotoDraft();
  }
  function showPhotoDraft() {
    const preview = $("lw-photo-preview");
    if (!preview?.querySelector) return;
    preview.hidden = !photoDraft;
    const img = preview.querySelector("img");
    if (photoDraft) img.src = photoDraft;
    else img.removeAttribute("src");
  }
  // A photo belongs to the person who chose it, so it never outlives their sign-in.
  function dropPhotos() {
    clearPhotoDraft();
    const had = everyRef().some(isPhoto);
    showRefs(inspireRefs.filter((r) => !isPhoto(r)).map(copyPicks));
    beforeInspiration = beforeInspiration?.filter((held) => !isPhoto(held.ref)) ?? null;
    stagedInspiration = stagedInspiration?.filter((held) => !isPhoto(held.ref)) ?? null;
    photoImages.clear();
    return had;
  }
  let libraryFeatures = [];
  let libraryNotes = {};
  const featureText = () => instructions(libraryFeatures, libraryNotes, committedRefs());
  const library = mountLibrary(
    doc,
    () => libraryFeatures,
    (next, notes) => {
      libraryFeatures = next;
      libraryNotes = selectedNotes(next, notes);
      sync();
      library.refresh();
    },
    () => libraryNotes,
    {
      list: () => inspireRefs,
      unpick: (r, id) => {
        r.borrow = r.borrow.filter((v) => v !== id);
        delete r.notes?.[id];
        renderInspire();
      },
      checking: () => checkingInspiration,
      committed: () => (beforeInspiration ?? inspireRefs).length > 0,
    },
  );

  const durableStore = storage ?? safeStorage("localStorage");
  const sessionStore = storage ?? safeStorage("sessionStorage");
  function safeStorage(name) {
    try {
      return globalThis[name] ?? null;
    } catch {
      return null;
    }
  }
  function retentionCopy() {
    return "your unfinished idea stays in this browser session until you create it";
  }
  function refreshRetentionNote() {
    const note = $("lw-landing-minor-note");
    if (!note) return;
    note.textContent = signedIn
      ? "Signed in — " + retentionCopy() + ". Nothing is created until you choose Create website."
      : "Sign in to create — " + retentionCopy() + ".";
    syncMinorNote();
  }
  // #228: the former global 7-day draft is retired. Remove it from
  // both stores whenever seen; never restore or adopt it, including
  // writes from an older tab still running the previous build.
  function retireLegacyDraft() {
    for (const store of [durableStore, sessionStore]) {
      try {
        if (store?.getItem(LEGACY_STATE_KEY) != null) store.removeItem(LEGACY_STATE_KEY);
      } catch {
        void 0;
      }
    }
  }
  // Another account or another tab's idea never inherits these staged choices.
  function discardStagedChoices() {
    for (const id of ["lw-note", "lw-sample"]) {
      const panel = $(id);
      if (panel?.open) panel.close();
    }
    leavePage?.("discard");
    stagedInspiration = null;
  }
  function applyStoredState(state) {
    discardStagedChoices();
    brief.value = typeof state.brief === "string" ? state.brief.slice(0, 4000) : "";
    $("lw-landing-site-name").value =
      typeof state.siteName === "string" ? state.siteName.slice(0, 120) : "";
    // Restored manual name stays visible in the collapsed summary,
    // not hidden behind "Optional" after sign-in return (#228).
    $("lw-landing-project-hint").textContent = $("lw-landing-site-name").value || "Optional";
    selectedTemplate =
      Number.isInteger(state.selectedTemplate) &&
      state.selectedTemplate >= 0 &&
      state.selectedTemplate < LW_STARTERS.length
        ? state.selectedTemplate
        : -1;
    // pageshow/popstate re-restore must be idempotent: replace,
    // never append duplicates; cap and dedupe stored references.
    libraryFeatures = normalizePicks(state.libraryFeatures);
    libraryNotes = selectedNotes(libraryFeatures, state.libraryNotes);
    setModelChoice(state.model);
    inspireRefs.length = 0;
    if (Array.isArray(state.inspireRefs))
      for (const r of state.inspireRefs)
        if (
          r &&
          typeof r.url === "string" &&
          !r.url.startsWith("photo:") &&
          inspireRefs.length < 3 &&
          !inspireRefs.some((x) => x.url === r.url)
        )
          inspireRefs.push({
            url: r.url,
            trait: typeof r.trait === "string" ? r.trait.slice(0, 200) : "",
            ...(Array.isArray(r.borrow)
              ? {
                  borrow: normalizePicksForSource(r.borrow),
                  notes: selectedNotes(r.borrow, r.notes),
                }
              : {}),
            authorized: r.authorized === true,
            // Evidence is never persisted; a restored reference is
            // pending again until checked before Create (#229).
            state: "pending",
          });
    // Staged (not yet applied) inspiration choices are part of the
    // unfinished idea and survive the session too; they stay
    // staged, never silently committed by a restore.
    if (Array.isArray(state.stagedRefs) && state.stagedRefs.length) {
      const staged = [];
      for (const r of state.stagedRefs)
        if (
          r &&
          typeof r.url === "string" &&
          !r.url.startsWith("photo:") &&
          staged.length < 3 &&
          !staged.some((x) => x.ref.url === r.url)
        )
          staged.push({
            ref: {
              url: r.url,
              trait: typeof r.trait === "string" ? r.trait.slice(0, 200) : "",
              ...(Array.isArray(r.borrow)
                ? {
                    borrow: normalizePicksForSource(r.borrow),
                    notes: selectedNotes(r.borrow, r.notes),
                  }
                : {}),
              authorized: r.authorized === true,
              state: "pending",
            },
            borrow: Array.isArray(r.borrow) ? normalizePicksForSource(r.borrow) : undefined,
            notes: selectedNotes(r.borrow, r.notes),
          });
      if (staged.length) stagedInspiration = staged;
    }
  }
  function clearComposer() {
    discardStagedChoices();
    brief.value = "";
    $("lw-landing-site-name").value = "";
    $("lw-landing-project-hint").textContent = "Optional";
    selectedTemplate = -1;
    libraryFeatures = [];
    libraryNotes = {};
    inspireRefs.length = 0;
    setModelChoice("auto");
    clearPhotoDraft();
    photoImages.clear();
    autoName = false;
  }
  function stagedRefs() {
    const staged = beforeInspiration ? inspireRefs.map(copyPicks) : (stagedInspiration ?? []);
    return staged.map(({ ref, borrow, notes }) => ({ ...ref, borrow, notes, state: undefined }));
  }
  function composerState() {
    // A photo inspiration is never saved: no image, ref or label
    // in the session draft or sign-in continuation (#176 + #228).
    const staged = stagedRefs().filter((r) => !isPhoto(r));
    return {
      brief: brief.value,
      siteName: $("lw-landing-site-name").value.trim(),
      selectedTemplate,
      inspireRefs: committedRefs().filter((r) => !isPhoto(r)),
      ...(staged.length ? { stagedRefs: staged } : {}),
      ...(libraryFeatures.length ? { libraryFeatures, libraryNotes } : {}),
      ...(wantedModel === "auto" ? {} : { model: wantedModel }),
    };
  }
  const composerEmpty = () => {
    const c = composerState();
    return (
      !c.brief &&
      !c.siteName &&
      c.selectedTemplate < 0 &&
      !c.inspireRefs.length &&
      !c.stagedRefs?.length &&
      !libraryFeatures.length
    );
  };
  // Session home draft (founder correction 2026-12-31): a genuine
  // NEW unassociated unfinished idea persists in sessionStorage
  // for this browser session (refresh / navigation / sign-in
  // continuation in this tab), identity-fenced guest-or-one-
  // account. Never localStorage: a fresh browser session and the
  // retired 7-day draft both start empty. Consumed (deleted +
  // tombstoned + broadcast) once a project is created/associated,
  // on explicit New website, and on sign-out/account switch.
  let sessionDraftId = null;
  let heldSessionDraft = null; // parsed draft awaiting identity answer
  // Last verified identity key shown in this tab. The workspace
  // lifecycle fences identity synchronously on pagehide (pause
  // invalidates it) before this piece's pagehide persist runs, so
  // at reload the live key is already gone; the last verified key
  // is what binds the dispatched/unassociated brief to its owner.
  let displayedKey = null;
  function identityKeyNow() {
    try {
      return createController?.identityKey?.() ?? null;
    } catch {
      return null;
    }
  }
  // Identity keys carry an epoch that increments on every
  // pageshow/focus recheck of the SAME account. Account-change
  // fences must compare the account ref (via its owner hash),
  // never the epoch: an epoch bump is not a sign-out or switch
  // and must not clear the retained new brief (Dot 8261012201,
  // consent retry after a recoverable account-check failure).
  function sameIdentity(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    const owner = sessionDraftOwner(a);
    return owner !== null && owner === sessionDraftOwner(b);
  }
  function ownerForWrite() {
    if (!signedIn) return GUEST_OWNER;
    // A temporarily fenced identity (pagehide pause, account
    // recheck) is not a sign-out or switch: bind to the last
    // verified owner shown here. The draft stays owner-fenced,
    // so a different account's answer discards it unshown and
    // only the same owner restores it; a confirmed sign-out or
    // switch still consumes it in setSignedIn. With no verified
    // owner ever shown, fail closed and write nothing new.
    return sessionDraftOwner(identityKeyNow() ?? displayedKey);
  }
  function sessionDraftConsumed(draftId) {
    try {
      return Boolean(
        parseConsumedSessionDrafts(durableStore?.getItem(SESSION_DRAFT_CONSUMED_KEY), Date.now())[
          draftId
        ],
      );
    } catch {
      return false;
    }
  }
  function tombstoneSessionDraft(draftId) {
    if (!draftId) return;

    try {
      durableStore?.setItem(
        SESSION_DRAFT_CONSUMED_KEY,
        addConsumedSessionDraft(
          durableStore?.getItem(SESSION_DRAFT_CONSUMED_KEY),
          draftId,
          Date.now(),
        ),
      );
    } catch {
      void 0;
    }
    try {
      continuationChannel?.postMessage({ type: "discard-session-draft", draftId });
    } catch {
      void 0;
    }
  }
  function deleteSessionDraft() {
    try {
      sessionStore?.removeItem(SESSION_DRAFT_KEY);
    } catch {
      void 0;
    }
  }
  // End the home draft lineage everywhere it was copied: project
  // association, explicit fresh start, sign-out/switch.
  function consumeSessionDraft() {
    const ids = new Set([sessionDraftId, heldSessionDraft?.draftId].filter(Boolean));
    try {
      const stored = parseSessionDraft(sessionStore?.getItem(SESSION_DRAFT_KEY), Date.now());
      if (stored.kind === "state") ids.add(stored.draftId);
    } catch {
      void 0;
    }
    sessionDraftId = null;
    heldSessionDraft = null;
    deleteSessionDraft();
    for (const id of ids) tombstoneSessionDraft(id);
  }
  function persist() {
    retireLegacyDraft();
    if (composerEmpty()) {
      // An empty composer while a draft is held for the identity
      // answer is the hold state, not the customer clearing it.
      if (!heldSessionDraft) {
        deleteSessionDraft();
        sessionDraftId = null;
      }
      return;
    }
    if (heldSessionDraft) {
      // Typing a new idea before the identity answer supersedes
      // the held draft; tombstone it so a copied tab cannot
      // revive the previous lineage.
      tombstoneSessionDraft(heldSessionDraft.draftId);
      heldSessionDraft = null;
      sessionDraftId = null;
    }
    const owner = ownerForWrite();
    if (!owner) {
      // Signed in but no verified owner ever shown in this tab:
      // write nothing new, and never delete an existing draft on
      // an unverifiable identity — reload during a dispatched
      // Create must keep the same owner's unassociated brief
      // while recovery is unresolved. The stored copy stays
      // owner-fenced and resolves only on a verified answer.
      return;
    }
    if (!sessionDraftId) sessionDraftId = newContinuationNonce();
    if (!sessionDraftId) return; // no strong randomness: keep tab-only
    try {
      sessionStore?.setItem(
        SESSION_DRAFT_KEY,
        makeSessionDraft(composerState(), owner, sessionDraftId, Date.now()),
      );
    } catch {
      void 0;
    }
  }
  // Explicit Create -> sign-in return transaction only (Dot
  // 8238778815): session-scoped record + random single-use nonce.
  // The record alone never revives a brief: sign-in.html must
  // adopt the transaction in this tab and mint a short-lived
  // return proof on its authenticated Continue CTA. A plain
  // homepage visit discards the record; consumed/discarded nonces
  // are tombstoned in local storage (nonce only) and broadcast so
  // a duplicated tab's copied session storage cannot consume the
  // same transaction afterwards.
  let pendingContinuation = null;
  let pendingContinuationNonce = null;
  const continuationChannel =
    typeof globalThis.BroadcastChannel === "function"
      ? new globalThis.BroadcastChannel("lw-landing-continuation-v1")
      : null;
  function tombstoneContinuation(nonce) {
    if (!nonce) return;
    try {
      durableStore?.setItem(
        CONTINUATION_CONSUMED_KEY,
        addConsumedContinuation(
          durableStore?.getItem(CONTINUATION_CONSUMED_KEY),
          nonce,
          Date.now(),
        ),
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
  function continuationConsumed(nonce) {
    try {
      return Boolean(
        parseConsumedContinuations(durableStore?.getItem(CONTINUATION_CONSUMED_KEY), Date.now())[
          nonce
        ],
      );
    } catch {
      return false;
    }
  }
  // Another tab ended this transaction (consume/cancel/plain
  // discard): drop any held-but-unapplied copy here too. An idea
  // already applied and visible in this live tab is untouched.
  continuationChannel?.addEventListener?.("message", (e) => {
    // A copied tab's draft lineage was consumed elsewhere
    // (project created, fresh start, sign-out): drop it here too
    // so prior private content is not left on screen.
    if (e?.data?.type === "discard-session-draft") {
      const { draftId, owner } = e.data;
      const mine =
        (draftId && (draftId === sessionDraftId || draftId === heldSessionDraft?.draftId)) ||
        (owner && owner !== GUEST_OWNER && owner === sessionDraftOwner(identityKeyNow())) ||
        (owner && owner !== GUEST_OWNER && heldSessionDraft?.owner === owner);
      if (mine) {
        sessionDraftId = null;
        heldSessionDraft = null;
        deleteSessionDraft();
        clearComposer();
        createdFingerprint = null;
        renderGallery($("lw-landing-search").value);
        renderInspire();
        sync(false);
      }
      return;
    }
    const nonce = e?.data?.nonce;
    if (!nonce || e.data.type !== "discard") return;
    if (pendingContinuationNonce === nonce) {
      pendingContinuation = null;
      pendingContinuationNonce = null;
    }
    try {
      if (continuationNonce(sessionStore?.getItem(CONTINUATION_KEY)) === nonce) {
        sessionStore?.removeItem(CONTINUATION_KEY);
        sessionStore?.removeItem(CONTINUATION_PROOF_KEY);
      }
    } catch {
      void 0;
    }
  });
  function newContinuationNonce() {
    try {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      return null; // No strong randomness: fail fresh, save nothing.
    }
  }
  function saveContinuation() {
    persist();
    retireLegacyDraft();
    let previousNonce = null;
    try {
      previousNonce = continuationNonce(sessionStore?.getItem(CONTINUATION_KEY));
      sessionStore?.removeItem(CONTINUATION_PROOF_KEY);
      if (composerEmpty()) {
        sessionStore?.removeItem(CONTINUATION_KEY);
        tombstoneContinuation(previousNonce);
        return null;
      }
      // No Web Locks: sign-in.html cannot prove transaction
      // ownership against a copied tab and fails closed, so do
      // not save a continuation it could never honour. The
      // customer still signs in and returns to a fresh homepage.
      const nonce =
        typeof globalThis.navigator?.locks?.request === "function" ? newContinuationNonce() : null;
      if (!nonce) {
        sessionStore?.removeItem(CONTINUATION_KEY);
        tombstoneContinuation(previousNonce);
        return null;
      }
      sessionStore?.setItem(CONTINUATION_KEY, makeContinuation(composerState(), Date.now(), nonce));
      // A superseded transaction can never be consumed by a copy.
      if (previousNonce && previousNonce !== nonce) tombstoneContinuation(previousNonce);
      return nonce;
    } catch {
      return null;
    }
  }
  function clearContinuation() {
    pendingContinuation = null;
    const heldNonce = pendingContinuationNonce;
    pendingContinuationNonce = null;
    let storedNonce = null;
    try {
      storedNonce = continuationNonce(sessionStore?.getItem(CONTINUATION_KEY));
      sessionStore?.removeItem(CONTINUATION_KEY);
      sessionStore?.removeItem(CONTINUATION_PROOF_KEY);
    } catch {
      void 0;
    }
    tombstoneContinuation(heldNonce ?? storedNonce);
  }
  function restoreContinuation() {
    retireLegacyDraft();
    let raw = null;
    let proofRaw = null;
    try {
      raw = sessionStore?.getItem(CONTINUATION_KEY);
      proofRaw = sessionStore?.getItem(CONTINUATION_PROOF_KEY);
      // Consume/discard once on this mount whatever the outcome:
      // a later direct homepage visit must never resurrect it.
      if (raw != null) sessionStore?.removeItem(CONTINUATION_KEY);
      if (proofRaw != null) sessionStore?.removeItem(CONTINUATION_PROOF_KEY);
    } catch {
      void 0;
    }
    const now = Date.now();
    const parsed = parseContinuation(raw, now);
    const proof = parseReturnProof(proofRaw, now);
    const recordNonce = continuationNonce(raw);
    pendingContinuation = null;
    pendingContinuationNonce = null;
    if (
      parsed.kind === "state" &&
      proof.kind === "state" &&
      proof.nonce === parsed.nonce &&
      !continuationConsumed(parsed.nonce)
    ) {
      // Genuine sign-in return in the owning tab. Spend the
      // transaction immediately (tombstone + broadcast) and hold
      // the idea in memory only, applied on the first confirmed
      // signed-in answer; a signed-out/account-changed answer
      // discards it (see setSignedIn).
      pendingContinuation = parsed.state;
      pendingContinuationNonce = parsed.nonce;
      tombstoneContinuation(parsed.nonce);
    } else if (recordNonce && !continuationConsumed(recordNonce)) {
      if (proofRaw != null || parsed.kind !== "state") {
        // A proof was presented but is invalid/expired/mismatched,
        // or the record itself is expired/invalid: end the
        // transaction everywhere, including copied tabs.
        tombstoneContinuation(recordNonce);
        if (proof.kind === "state" && proof.nonce !== recordNonce)
          tombstoneContinuation(proof.nonce);
      } else {
        // Plain homepage visit with a still-valid record and no
        // return proof: discard this tab's copy. If the owning
        // tab is currently on sign-in.html it holds the transaction
        // lock, and this mount is a duplicated/other tab, so do
        // not kill the owner's in-flight return; otherwise the
        // transaction was abandoned and is ended everywhere.
        const locks = globalThis.navigator?.locks;
        if (locks?.request) {
          locks
            .request("lw-landing-continuation-" + recordNonce, { ifAvailable: true }, (lock) => {
              if (lock) tombstoneContinuation(recordNonce);
            })
            .catch(() => tombstoneContinuation(recordNonce));
        } else tombstoneContinuation(recordNonce);
      }
    }
    clearComposer();
    restoreSessionDraft();
  }
  // Session draft restore: guest drafts restore at once (or hold
  // behind a pending sign-in continuation, which is fresher);
  // account-owned drafts hold unapplied until the identity answer
  // proves the same account, so a refresh after sign-out/switch
  // in another tab never flashes the prior account's idea.
  function restoreSessionDraft() {
    let raw = null;
    try {
      raw = sessionStore?.getItem(SESSION_DRAFT_KEY);
    } catch {
      void 0;
    }
    if (raw == null) return;
    const parsed = parseSessionDraft(raw, Date.now());
    if (parsed.kind !== "state" || sessionDraftConsumed(parsed.draftId)) {
      deleteSessionDraft();
      return;
    }
    if (parsed.owner === GUEST_OWNER && !pendingContinuation) {
      sessionDraftId = parsed.draftId;
      applyStoredState(parsed.state);
      return;
    }
    heldSessionDraft = parsed;
  }
  // Resolve a held session draft on the identity answer.
  // identity: {kind:"signed-out"} | {kind:"account", owner}.
  function resolveSessionDraft(identity) {
    if (!heldSessionDraft) return;
    const held = heldSessionDraft;
    heldSessionDraft = null;
    const decision = decideSessionDraft(held.owner, identity);
    if (decision === "discard" || sessionDraftConsumed(held.draftId)) {
      deleteSessionDraft();
      tombstoneSessionDraft(held.draftId);
      createdFingerprint = null;
      return;
    }
    if (!composerEmpty()) {
      // A live idea already on screen wins; the held copy ends.
      deleteSessionDraft();
      tombstoneSessionDraft(held.draftId);
      return;
    }
    sessionDraftId = held.draftId;
    applyStoredState(held.state);
    renderGallery($("lw-landing-search").value);
    renderInspire();
    // Rebind a guest draft to the account that just signed in
    // (adopt-rebind); a same-account restore rewrites as itself.
    persist();
    sync(false);
  }
  // Explicit New website: a genuinely fresh composer; the
  // unfinished session draft is discarded. Ordinary Home /
  // navigation is NOT fresh: the unassociated idea persists for
  // the session. Saved websites (editor/dashboard) untouched.
  function freshStart(announceIt = true) {
    clearComposer();
    createdFingerprint = null;
    clearContinuation();
    consumeSessionDraft();
    retireLegacyDraft();
    renderGallery($("lw-landing-search").value);
    renderInspire();
    sync(false);
    if (announceIt) announce("New website. Start with a fresh idea.");
  }

  function sync(persistState = true) {
    const unchangedCreated =
      createdFingerprint !== null && briefFingerprint() === createdFingerprint;
    const n = brief.value.length + featureText().length;
    // Reload during a dispatched Create, again: the brief is held
    // unshown until the account answer, which would disable the
    // only press that can ask for that answer. When the held
    // draft's owner is the unresolved attempt's sender, Create
    // stays pressable; the press settles the check and ends on
    // the recovery screen, never consent or a resend (#245).
    const heldAttemptPress =
      !brief.value.trim() &&
      heldSessionDraft &&
      sessionDraftOwner(JSON.stringify({ ref: attemptRecovery()?.unresolvedRef?.() ?? "" })) ===
        heldSessionDraft.owner;
    start.disabled =
      creating ||
      checkingInspiration ||
      (!brief.value.trim() && !heldAttemptPress) ||
      unchangedCreated ||
      n > 4000;
    start.textContent = creating
      ? "Creating your website…"
      : unchangedCreated
        ? "Draft created"
        : "Create website ↑";
    const count = $("lw-landing-brief-count");
    count.classList.toggle("lw-over-limit", n > 4000);
    $("lw-landing-brief-count").textContent =
      n +
      " / 4000 characters" +
      (n !== brief.value.length ? " including feature notes" : "") +
      (n > 4000
        ? " — shorten your idea or notes by " + (n - 4000) + " characters"
        : n >= 3900
          ? " — nearly at the limit"
          : "");
    if (persistState) persist();
  }
  function openDlg(d) {
    // Double-click / reopen while open: showModal() throws
    // InvalidStateError on an already-open dialog.
    if (d.open) return;
    lastFocus = doc.activeElement;
    d.showModal();
    // While the consent dialog is open, an ordinary focus re-checks the session without the
    // full refresh, so it cannot fence Continue as "account changed". Released on any close.
    if (d.id === "lw-landing-consent-dialog" && typeof createController?.hold === "function") {
      let release = null;
      try {
        release = createController.hold();
      } catch {
        release = null;
      }
      if (typeof release === "function") d.addEventListener("close", release, { once: true });
    }
    const f = d.querySelector("[data-safe-focus]") || d.querySelector("input,button");
    if (f) f.focus();
  }
  function closeDlg(d) {
    d.close();
    // Gallery re-render can detach the opener; focusing a detached
    // node silently drops focus to <body> for keyboard/SR users.
    if (lastFocus?.isConnected) lastFocus.focus();
    else brief.focus();
  }

  function renderGallery(q = "") {
    const items = LW_STARTERS.map((t, i) => ({ t, i })).filter(({ t }) =>
      starterMatchesSearch(t, q),
    );
    const gallery = $("lw-landing-gallery");
    gallery.innerHTML = "";
    for (const { t, i } of items) {
      const li = doc.createElement("li");
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "lw-landing-template";
      b.dataset.templateIndex = String(i);
      b.setAttribute("aria-label", "Use " + t.type + " template");
      b.setAttribute("aria-pressed", String(selectedTemplate === i));
      b.innerHTML =
        '<span class="lw-landing-preview" aria-hidden="true"><img alt=""></span>' +
        '<span class="lw-landing-tname"></span><span class="lw-landing-tdesc"></span>' +
        '<span class="lw-landing-tuse">' +
        (selectedTemplate === i
          ? createController?.templateSupported === false
            ? "Selected prompt · template not applied yet — tap to clear"
            : "Selected · edit prompt"
          : "Use template") +
        "</span>";
      b.querySelector("img").src = STARTER_PREVIEWS[i];
      b.querySelector(".lw-landing-tname").textContent = t.type;
      b.querySelector(".lw-landing-tdesc").textContent = t.note;
      b.onclick = () => {
        if (selectedTemplate === i) {
          // Explicit clear path: keep the edited prompt, drop only
          // the template selection Create cannot apply yet.
          selectedTemplate = -1;
          sync();
          renderGallery($("lw-landing-search").value);
          announce(
            "Template selection cleared. Your edited prompt is kept and will be used as written.",
          );
          doc.querySelector(`[data-template-index="${i}"]`)?.focus();
          return;
        }
        if (brief.value.trim()) {
          pendingTemplate = i;
          openDlg($("lw-landing-replace-dialog"));
          return;
        }
        applyTemplate(i);
      };
      li.appendChild(b);
      gallery.appendChild(li);
    }
    if (!items.length) {
      const li = doc.createElement("li");
      li.innerHTML =
        'No matching templates. <button type="button" id="lw-landing-clear-search">Clear search</button>';
      li.querySelector("button").onclick = () => {
        $("lw-landing-search").value = "";
        renderGallery();
        $("lw-landing-search").focus();
      };
      gallery.appendChild(li);
    }
    $("lw-landing-gallery-count").textContent =
      items.length + (items.length === 1 ? " template" : " templates");
  }

  function applyTemplate(i) {
    selectedTemplate = i;
    const t = LW_STARTERS[i];
    const sn = $("lw-landing-site-name");
    // Dot P1 (#58 8037442749): never auto-fill a fictional example
    // name. A manually entered name is preserved; blank stays blank
    // (placeholder only) and the prompt uses a neutral phrase.
    if (autoName) {
      sn.value = "";
      autoName = false;
    }
    $("lw-landing-project-details").open = true;
    $("lw-landing-project-hint").textContent = sn.value || "Optional";
    brief.value = t.prompt.replace("{name}", sn.value.trim() || "my business");
    sync();
    renderGallery($("lw-landing-search").value);
    announce(
      createController?.templateSupported === false
        ? t.type +
            " starter prompt added. The template selection itself isn't applied by Create yet — clear it before creating, or keep editing the prompt."
        : t.type + " template selected. Edit the ready-to-edit prompt.",
    );
    brief.focus();
    brief.setSelectionRange(0, 0);
  }

  let clarifyType = -1;
  function renderClarifyChips() {
    const c = $("lw-landing-clarify-chips");
    c.innerHTML = "";
    LW_STARTERS.forEach((t, i) => {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = t.type;
      b.setAttribute("aria-pressed", String(clarifyType === i));
      b.onclick = () => {
        clarifyType = clarifyType === i ? -1 : i;
        renderClarifyChips();
        const nb = c.children[i];
        if (nb) nb.focus();
      };
      c.appendChild(b);
    });
  }

  // A resolver that names no failed link leaves every link unconfirmed.
  function markFailedInspiration(result, among = [...inspireRefs]) {
    if (result?.status === "resolved") return;
    const reported = new Set(result?.failedUrls ?? []);
    const failed = among.some((r) => reported.has(r.url))
      ? reported
      : new Set(among.map((r) => r.url));
    for (const r of among)
      if (failed.has(r.url)) {
        r.state = "failed";
        r.code = result?.failures?.find((f) => f.url === r.url)?.code;
      }
  }
  // Land on the link that needs attention, not on one that is ready.
  function focusInspiration() {
    (
      doc.querySelector('.lw-landing-inspire-chip[data-state="failed"] button') ??
      doc.querySelector(".lw-landing-inspire-chip button")
    )?.focus();
  }

  function removeReference(r) {
    const i = inspireRefs.indexOf(r);
    if (i !== -1) inspireRefs.splice(i, 1);
    if (!beforeInspiration)
      stagedInspiration = stagedInspiration?.filter((held) => held.ref !== r) ?? null;
    renderInspire();
    sync();
    announce("Inspiration removed.");
  }
  // A change made to the idea itself also applies to what is staged on top of it.
  function carryToStaged(r, id) {
    const held = beforeInspiration ? null : stagedInspiration?.find((h) => h.ref === r);
    if (!held) return;
    held.borrow = (held.borrow ?? []).filter((v) => v !== id);
    held.notes = { ...held.notes };
    delete held.notes[id];
    if (!r.borrow?.includes(id)) return;
    held.borrow.push(id);
    if (r.notes?.[id]) held.notes[id] = r.notes[id];
  }

  const canAnalyze = () =>
    signedIn && !!createController?.resolveInspiration && !checkingInspiration;
  function renderInspire() {
    library.refresh();
    // The one website action says what it will do: nothing is read unless it says Analyze.
    $("lw-landing-analyze").textContent = canAnalyze() ? "Analyze website" : "Add website";
    $("lw-landing-analyze-hint").hidden = signedIn;
    for (const url of photoImages.keys())
      if (!everyRef().some((r) => r.url === url)) photoImages.delete(url);
    if ($("lw-photo")) {
      const photos = createController?.photoInspirationSupported === true;
      $("lw-photo").hidden = !photos;
      // The photo choice sits below the website form, so the top of the page names it too.
      if (photos) {
        $("lw-route-analyze").textContent = "Website or photo";
        $("lw-inspiration-intro").textContent =
          "Analyze a website or a photo, or pick layouts from the feature library.";
      }
      $("lw-photo-sign-in").hidden = signedIn;
      $("lw-photo-form").hidden = !signedIn;
      $("lw-photo-analyze").disabled = !canAnalyze();
    }
    const t = $("lw-landing-inspiration-toggle");
    // v0.5.9 canonical contract: inspiration is off (#229/#233).
    // Say so up front; restored refs stay removable, never usable.
    const unsupported = createController?.inspirationSupported === false;
    t.disabled = unsupported && inspireRefs.length === 0;
    t.textContent = unsupported
      ? "Inspiration isn't available yet" +
        (inspireRefs.length ? " · remove " + inspireRefs.length + " saved" : "")
      : "＋ Add inspiration · " + inspireRefs.length;
    const box = $("lw-landing-inspire-summary");
    box.innerHTML = "";
    inspireRefs.forEach((r) => {
      const chip = doc.createElement("div");
      chip.className = "lw-landing-inspire-chip";
      const sp = doc.createElement("span");
      const stateCopy =
        r.state === "ready"
          ? inspirationReadyCopy(r.limit)
          : r.state === "failed"
            ? (isPhoto(r) ? photoFailureCopy : inspirationFailureCopy)(r.code)
            : r.state === "checking"
              ? "Checking…"
              : "Will be checked before Create";
      sp.textContent = (r.label ?? r.url) + (r.trait ? " — " + r.trait : "");
      chip.appendChild(sp);
      // Its own line, so a long address never hides what happened.
      const note = doc.createElement("small");
      note.textContent = stateCopy;
      chip.dataset.state = r.state;
      chip.appendChild(note);
      if (isPhoto(r)) chip.appendChild(photoDetails(r));
      if (
        r.state === "pending" &&
        signedIn &&
        !unsupported &&
        createController?.resolveInspiration
      ) {
        const analyze = doc.createElement("button");
        analyze.type = "button";
        analyze.textContent = "Analyze " + noun(r);
        analyze.disabled = checkingInspiration;
        analyze.onclick = () => checkInspiration(r);
        chip.appendChild(analyze);
      }
      if (r.state === "ready" && detections.has(r) && signedIn) {
        const selected = (r.borrow ??= []);
        const notes = (r.notes ??= {});
        library.showDetected(
          chip,
          detections.get(r),
          selected,
          (id) => {
            if (!inspireRefs.includes(r) || !detections.get(r)?.includes(id)) return;
            const idx = selected.indexOf(id);
            if (idx === -1) selected.push(id);
            else {
              selected.splice(idx, 1);
              delete notes[id];
            }
            carryToStaged(r, id);
            sync();
            if (!chip.isConnected) renderInspire();
          },
          notes,
          (id) => {
            carryToStaged(r, id);
            sync();
            if (!chip.isConnected) renderInspire();
          },
          noun(r),
        );
      }
      if (r.state === "failed") {
        const retry = doc.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry";
        retry.setAttribute(
          "aria-label",
          "Retry checking inspiration " + noun(r) + " " + (r.label ?? r.url),
        );
        retry.onclick = () => checkInspiration(r);
        chip.appendChild(retry);
      }
      const x = doc.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.setAttribute("aria-label", "Remove inspiration " + noun(r) + " " + (r.label ?? r.url));
      x.onclick = () => {
        removeReference(r);
        (beforeInspiration ? $("lw-landing-ref") : t).focus();
      };
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }

  // The photo and what was found in it, so the person sees what will be borrowed.
  function photoDetails(r) {
    const box = doc.createElement("div");
    box.className = "lw-photo-found";
    const img = doc.createElement("img");
    img.src = photoImages.get(r.url) ?? "";
    img.alt = "";
    box.appendChild(img);
    const look = r.state === "ready" && photoLooks.get(r);
    if (!look) return box;
    const colors = doc.createElement("div");
    colors.className = "lw-photo-colors";
    colors.setAttribute("role", "img");
    colors.setAttribute("aria-label", "Main colors: " + look.colors.join(", "));
    for (const color of look.colors) {
      const swatch = doc.createElement("i");
      swatch.style.backgroundColor = color;
      colors.appendChild(swatch);
    }
    box.appendChild(colors);
    if (look.mood.length) {
      const mood = doc.createElement("p");
      mood.textContent = "Mood: " + look.mood.join(", ");
      box.appendChild(mood);
    }
    return box;
  }

  let sessionChange = 0;
  // The same account checked again keeps its photos; any other account does not.
  const accountOf = (key) => {
    try {
      return JSON.parse(key)?.ref ?? key;
    } catch {
      return key;
    }
  };
  // Account-changed recheck (Dot 8262324810): the answer may be a
  // transient other-account cookie; the original account can
  // return. Hold its unassociated draft owner-fenced and unshown
  // instead of tombstoning it: same account restores it, a
  // confirmed other account / sign-out discards it via
  // resolveSessionDraft. No discard broadcast on hold.
  function holdSessionDraft(priorOwner) {
    if (heldSessionDraft || composerEmpty() || !priorOwner) return false;
    const draftId = sessionDraftId || newContinuationNonce();
    if (!draftId) return false;
    const state = composerState();
    heldSessionDraft = {
      kind: "state",
      state: { ...state, intent: "home-session-draft", owner: priorOwner, draftId },
      owner: priorOwner,
      draftId,
    };
    sessionDraftId = draftId;
    try {
      sessionStore?.setItem(
        SESSION_DRAFT_KEY,
        makeSessionDraft(state, priorOwner, draftId, Date.now()),
      );
    } catch {
      void 0;
    }
    return true;
  }
  function setSignedIn(v, reason = null) {
    // A confirmed signed-out / account-changed answer ends an
    // explicit sign-in continuation (Google cancel return): the
    // held idea is discarded, never applied on a later sign-in.
    if (!v && pendingContinuation) {
      // Signed-out / account-changed answer ends the transaction.
      tombstoneContinuation(pendingContinuationNonce);
      pendingContinuation = null;
      pendingContinuationNonce = null;
    }

    const nextKey = v ? (createController?.identityKey?.() ?? null) : null;
    const switched = v !== signedIn || displayedKey !== nextKey;
    const firstVerified = v && nextKey !== null && displayedKey === null && !signedIn;
    // The first account answer is about the same visitor, so it replaces nobody.
    const replaced =
      switched &&
      signedIn &&
      // Signed in with no key yet is identity-unknown (fenced or
      // still checking), never a replacement: the brief and its
      // owner-bound draft stay until a verified answer resolves.
      !(v && !nextKey) &&
      !(v && displayedKey === null) &&
      (!v || !sameIdentity(displayedKey, nextKey));
    const displayedKeyBefore = displayedKey;
    const signedInBefore = signedIn;
    // A signed-in answer without a key yet is identity-unknown,
    // not a new owner: keep the last verified key so a fenced
    // persist still binds to that owner (see ownerForWrite).
    displayedKey = nextKey ?? (v ? displayedKey : null);

    const newPerson =
      signedIn && (!v || (nextKey !== null && !sameIdentity(displayedKeyBefore, nextKey)));
    const hadPhoto = everyRef().some(isPhoto);
    // Changed account (#230): never keep the previous account's
    // quota copy/state on screen; consent re-checks from scratch.
    if (switched) {
      sessionChange++;
      consentQuotaRequest++;
      consentQuotaState = "checking";
      consentIdentityKey = null;
      // Joined bootstrap already fetched a fresh account-bound allowance before
      // this first verified UI projection. Do not erase it just for mounting
      // the signed-in Create view. Real loss/change still clears it.
      if (!firstVerified) createController?.clearQuota?.();
      const dlg = $("lw-landing-consent-dialog");
      if (dlg?.open) dlg.close();
      $("lw-landing-consent-quota").textContent = "Checking your remaining allowance…";
      $("lw-landing-quota-announcement").textContent = "";
    }
    if (replaced) {
      discardStagedChoices();
      // The old account's pending confirmation/menu must not survive an
      // identity change or an actual signed-out transition.
      const accountDialog = $("accountSignOutDialog");
      if (accountDialog?.open) accountDialog.close();
      if ($("profilePanel") && !$("profilePanel").hidden) $("profileClose")?.click?.();
      // Logout / account switch: the previous account's idea must
      // not stay visible or be inherited by the next account, in
      // this tab or a copied one (owner broadcast + tombstone).
      // An account-changed recheck instead holds it unshown for
      // its owner (see holdSessionDraft); createdFingerprint is
      // held with it so a restored already-created brief cannot
      // duplicate the generation.
      const priorOwner = sessionDraftOwner(displayedKeyBefore);
      const held = reason === "account_changed" && holdSessionDraft(priorOwner);
      clearComposer();
      if (!held) createdFingerprint = null;
      clearContinuation();
      if (!held) {
        consumeSessionDraft();
        if (priorOwner) {
          try {
            continuationChannel?.postMessage({
              type: "discard-session-draft",
              owner: priorOwner,
            });
          } catch {
            void 0;
          }
        }
      }
      retireLegacyDraft();
    }
    if (switched && $("lw-account-menu")) {
      $("lw-account-menu").hidden = true;
      $("lw-landing-profile").setAttribute("aria-expanded", "false");
    }
    if (switched && signedIn) {
      for (const id of ["lw-sample", "lw-note"]) {
        const dialog = $(id);
        if (dialog?.open) dialog.close();
      }
      for (const ref of everyRef()) {
        detections.delete(ref);
        ref.state = "pending";
      }
    }
    const photosDropped = newPerson && (hadPhoto || dropPhotos());
    signedIn = v;
    if (v && pendingContinuation && composerEmpty()) {
      applyStoredState(pendingContinuation);
      pendingContinuation = null;
      pendingContinuationNonce = null;
      // The continuation is the fresher copy; any held session
      // draft of the same lineage is superseded, then the idea
      // persists rebound to this account for the session.
      if (heldSessionDraft) {
        sessionDraftId = heldSessionDraft.draftId;
        heldSessionDraft = null;
      }
      renderGallery($("lw-landing-search").value);
      persist();
      sync(false);
    } else if (v) {
      pendingContinuation = null;
      pendingContinuationNonce = null;
      // No identity key yet: identity is still unknown, so an
      // account-owned draft stays held rather than discarded.
      if (nextKey) resolveSessionDraft({ kind: "account", owner: sessionDraftOwner(nextKey) });
      // Guest draft already on screen: rebind it to this account
      // so a later sign-out/switch fences it.
      if (!heldSessionDraft && !composerEmpty()) persist();
    } else if (!replaced && reason !== "account_changed") {
      // Confirmed signed-out (incl. Google cancel return): a
      // guest unfinished idea persists for the session; an
      // account-owned held draft is discarded, never shown. A
      // repeat account-changed answer while already signed out
      // is not a sign-out: the held draft stays held for its
      // owner until a ready/signed-out answer resolves it.
      resolveSessionDraft({ kind: "signed-out" });
    }
    if (replaced) {
      renderGallery($("lw-landing-search").value);
      sync(false);
    }
    renderInspire();
    if (photosDropped) announce("Your sign-in changed, so your photo was removed.");
    if (v) resumeInterruptedCreate();
    if (switched) void refreshTestingModels(v && signedInBefore && !newPerson);
    $("lw-landing-login").hidden = v;
    $("lw-landing-get-started").hidden = v;
    $("lw-landing-my-websites").hidden = !v;
    $("lw-landing-profile").hidden = !v;
    refreshRetentionNote();
  }

  // A held draft (account-changed recheck, or an account-owned
  // session draft awaiting its identity answer) clears the
  // composer, which disables Create — so nothing the customer
  // can press would ever ask for the answer that restores it
  // (Dot 8263566300, joined actual entry). Returning to the
  // page must ask: settle the running account check and apply
  // its answer. Only the draft owner's return restores it (a
  // guest draft is adopted by the first signed-in account);
  // signed-out discards it. A recheck that settles under the
  // other account — an ordinary focus/pageshow while that
  // account's cookie is still current — is NOT a confirmed
  // switch: the hold exists precisely because that answer may
  // be transient, so it keeps the draft held unshown for its
  // owner instead of discarding it (Dot 8264178717: the joined
  // bridge's focus recheck under the other account discarded
  // the held idea, leaving Create disabled with no way back).
  // A confirmed switch still discards through the explicit
  // signed-in answer (entry/Create) or a new idea superseding
  // the hold. A still-pending answer retries a bounded number
  // of times so one slow check cannot strand the composer.
  // One recheck at a time, and a draft that was
  // superseded/discarded while waiting is never revived.
  let heldRecheckInFlight = false;
  let heldRecheckTimer = null;
  async function recheckHeldSessionDraft(attempt = 0) {
    if (!heldSessionDraft || heldRecheckInFlight || !createController?.settleAccount) return;
    if (heldRecheckTimer !== null && attempt === 0) return;
    heldRecheckInFlight = true;
    const heldId = heldSessionDraft.draftId;
    const heldOwner = heldSessionDraft.owner;
    let retry = false;
    try {
      // Let the workspace's own page-return recheck start first,
      // so settle waits for that answer instead of reading the
      // previous check's signed-out/changed state as current.
      await new Promise((resolve) => {
        if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, 0);
        else resolve();
      });
      const r = await createController.settleAccount({});
      if (!heldSessionDraft || heldSessionDraft.draftId !== heldId) return;
      // The settle label is relative to the account last
      // displayed, which the account-changed check itself moved
      // to the other account: the owner's return can still read
      // "account_changed", and the other account can read
      // "ready". Resolve by the actual verified identity
      // against the held draft's owner instead of the label.
      const key = identityKeyNow();
      const owner = key ? sessionDraftOwner(key) : null;
      if (owner && (owner === heldOwner || heldOwner === GUEST_OWNER)) setSignedIn(true);
      else if (r?.status === "signed_out" && !key) setSignedIn(false);
      else if (!key && attempt < 3) retry = true;
      // Other account / account-changed with an identity: keep
      // held unshown; the owner's return (or sign-out, or a new
      // idea) resolves it. Never discard on this answer.
    } catch {
      // Unanswered check: keep the draft held, never discard on
      // a failure; retry bounded, then the next return asks.
      retry = attempt < 3;
    } finally {
      heldRecheckInFlight = false;
      if (
        retry &&
        heldSessionDraft?.draftId === heldId &&
        typeof globalThis.setTimeout === "function"
      ) {
        heldRecheckTimer = globalThis.setTimeout(
          () => {
            heldRecheckTimer = null;
            void recheckHeldSessionDraft(attempt + 1);
          },
          1000 * (attempt + 1),
        );
      }
    }
  }

  // #245 dedicated progress screen (joined flow): consent Continue
  // swaps the composer for the progress screen; the real controller
  // result is mapped by mapCreateOutcome so the actual failure reason
  // (limit/sign-in/busy/charged-unsaved/counted/not-counted/unknown)
  // reaches the screen. Unknown stays retry-blocked until reconciled.
  let progress = createProgress();
  let attemptSeq = 0;
  let progressTimers = [];
  let pendingRetry = false;
  // Dot QA 8120379339: the completed result is kept so "Open the
  // editor" can retry focus/handoff without another generation, and
  // the dispatched brief fingerprint is captured at submit, never
  // recomputed after completion (the brief may have changed since).
  let lastCompletedResult = null;
  let checkingUsage = false;
  const progressView = () =>
    deriveView(progress, {
      width: doc.defaultView?.innerWidth ?? 1440,
      reducedMotion:
        doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false,
    });
  const applyProgress = (event) => {
    const r = dispatchProgress(progress, event);
    if (r.accepted) progress = r.state;
    return r;
  };
  function showProgress(focusHeading = true) {
    for (const sel of [".lw-landing-hero", ".lw-landing-card", ".lw-landing-templates"]) {
      const el = doc.querySelector(sel);
      if (el) el.hidden = true;
    }
    renderCreateProgress(doc, progressView(), onProgressAction);
    if (focusHeading) $("lw-landing-progress-heading")?.focus();
  }
  function hideProgress() {
    const section = $("lw-landing-progress");
    if (section) section.hidden = true;
    for (const sel of [".lw-landing-hero", ".lw-landing-card", ".lw-landing-templates"]) {
      const el = doc.querySelector(sel);
      if (el) el.hidden = false;
    }
  }
  async function openEditorFromProgress() {
    try {
      await onEditorFocus?.(lastCompletedResult);
      hideProgress();
    } catch {
      // Truthful reachable recovery (Dot #2), not indefinite Opening.
      applyProgress({ type: "HANDOFF_FAILED" });
      showProgress();
    }
  }
  // Reload recovery (#245): the page lost the response of a generation it
  // already sent. Ask the server what happened to that exact operation; never
  // send it again.
  // Function declaration: sync() consults it for the held-attempt
  // press before this point in the mount body executes.
  function attemptRecovery() {
    return createController?.attemptRecovery ?? null;
  }
  const awaitingAttempt = () =>
    !creating &&
    (progress.unreconciled ||
      (progress.status === "pending" && progress.resumed) ||
      (progress.status === "failed" && progress.counted === null));
  let watchingAttempt = false;
  /** @returns {Promise<"settled" | "unconfirmed" | "waiting">} */
  async function settleAttempt() {
    const recovery = attemptRecovery();
    if (!recovery) return "waiting";
    const check = await recovery.check();
    if (!awaitingAttempt()) return "settled";
    const reason = settledAttemptReason(check);
    if (reason) {
      const settled = applyProgress({ type: "ATTEMPT_SETTLED", reason });
      if (!settled.accepted) return "waiting";
      recovery.clear(check.operationId);
      if (progress.status === "failed") showProgress();
      else for (const e of settled.effects) if (e.type === "announce") announce(e.message);
      return "settled";
    }
    if (unconfirmedAttempt(check)) return "unconfirmed";
    return "waiting";
  }
  async function watchAttempt() {
    if (watchingAttempt || !attemptRecovery()?.pending()) return;
    watchingAttempt = true;
    try {
      let delay = CHECK_FIRST_MS;
      for (let i = 0; i < CHECK_LIMIT; i++) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, delay));
        if (!awaitingAttempt()) return;
        const outcome = await settleAttempt();
        if (outcome === "settled") return;
        if (outcome === "unconfirmed") break;
        delay = Math.min(delay * 1.5, CHECK_MAX_MS);
      }
      // Still no answer: stop asking and offer the manual checks.
      if (progress.status === "pending" && progress.resumed) {
        applyProgress({ type: "REJECT_UNCONFIRMED" });
        showProgress();
      }
    } finally {
      watchingAttempt = false;
    }
  }
  function resumeInterruptedCreate() {
    if (creating || progress.status !== "idle") return;
    const attempt = attemptRecovery()?.pending();
    if (!attempt) return;
    const resumed = applyProgress({
      type: "RESUME",
      attemptId: "resumed-" + attempt.operationId,
      at: attempt.sentAt,
      briefFingerprint: briefFingerprint(),
      briefRecap: brief.value.trim(),
      starterName: selectedTemplate >= 0 ? LW_STARTERS[selectedTemplate].type : null,
    });
    if (!resumed.accepted) return;
    createAttempted = true;
    syncMinorNote();
    leavePage?.();
    showProgress();
    void watchAttempt();
  }
  async function checkUsageFromProgress() {
    if (checkingUsage) return;
    checkingUsage = true;
    try {
      // The exact operation first; usage only when that has no answer yet.
      if ((await settleAttempt()) === "settled") return;
      // Existing quota refresh only; it cannot authoritatively
      // reconcile this attempt, so retry stays blocked (Dot #3).
      const { view } = (await createController?.quota?.()) ?? {};
      const note = view?.known
        ? `Checked just now: ${view.copy} That still can't confirm this attempt — check My websites for a new draft before creating again.`
        : "We couldn't check your usage just now, so that generation is still unconfirmed. Check My websites for a new draft before creating again.";
      applyProgress({ type: "USAGE_CHECKED", note });
    } catch {
      applyProgress({
        type: "USAGE_CHECKED",
        note: "We couldn't check your usage just now, so that generation is still unconfirmed. Check My websites for a new draft before creating again.",
      });
    } finally {
      checkingUsage = false;
      // The person may have gone back to their idea while this was checking.
      if (progress.status !== "idle") showProgress();
    }
  }
  function onProgressAction(id) {
    if (id === "open-editor") {
      void openEditorFromProgress();
      return;
    }
    if (id === "check-usage") {
      void checkUsageFromProgress();
      return;
    }
    if (id === "my-websites") {
      // Header navigation receiver; progress state (and the retry
      // block) is preserved for return.
      if (onMyWebsites) {
        leavePage?.();
        persist();
        Promise.resolve()
          .then(() => onMyWebsites({ brief: brief.value, selectedTemplate }))
          .then(() => announce("Your websites. Your idea is kept here."))
          .catch(() => announce("Your websites couldn't open. Your idea is kept here."));
      } else {
        applyProgress({
          type: "USAGE_CHECKED",
          note: "My websites isn't available here yet, so that generation is still unconfirmed. Please don't create again yet.",
        });
        showProgress();
      }
      return;
    }
    if (id === "retry") {
      // Explicit retry re-runs consent/quota first; Continue then
      // dispatches RETRY (fresh attempt), never a silent resubmit.
      pendingRetry = true;
      // Keep failed state: Continue dispatches RETRY from it. If
      // consent is cancelled, the progress screen is restored.
      hideProgress();
      sync();
      start.onclick();
      return;
    }
    if (id === "back" || id === "sign-in") {
      const reason = progress.failureReason;
      applyProgress({ type: "BACK" });
      hideProgress();
      sync();
      if (id === "sign-in" || reason === "sign-in") {
        setSignedIn(false);
        openDlg($("lw-landing-auth-dialog"));
      } else if (
        doc.querySelector(".lw-landing-inspire-chip button") &&
        inspireRefs.some((x) => x.state === "failed")
      ) {
        focusInspiration();
      } else brief.focus();
    }
    // "wait" is disabled by design (limit/busy): no action to take.
  }

  // Wiring
  brief.addEventListener("input", () => {
    if (!creating) {
      createAttempted = false;
      syncMinorNote();
      if (progress.status === "failed" || progress.status === "cancelled")
        applyProgress({ type: "EDIT_BRIEF" });
    }
    sync();
  });
  let galleryAnnounceTimer = null;
  $("lw-landing-search").addEventListener("input", (e) => {
    renderGallery(e.target.value);
    // Single debounced announcement: the count node is not a live
    // region, so typing does not double-announce.
    globalThis.clearTimeout(galleryAnnounceTimer);
    galleryAnnounceTimer = globalThis.setTimeout(
      () => announce($("lw-landing-gallery-count").textContent + " shown."),
      300,
    );
  });
  $("lw-landing-replace-cancel").onclick = () => {
    pendingTemplate = -1;
    closeDlg($("lw-landing-replace-dialog"));
    announce("Your idea is kept.");
  };
  $("lw-landing-replace-confirm").onclick = () => {
    const i = pendingTemplate;
    pendingTemplate = -1;
    $("lw-landing-replace-dialog").close();
    if (i >= 0) applyTemplate(i);
  };
  $("lw-landing-clarify-open").onclick = () => {
    // Reopening after Dismiss/Escape keeps the typed goal (and its
    // business-type choice); only a fresh clarify starts from the
    // currently selected template.
    if (!$("lw-landing-clarify-goal").value) clarifyType = selectedTemplate;
    $("lw-landing-clarify-error").textContent = "";
    renderClarifyChips();
    openDlg($("lw-landing-clarify-dialog"));
  };
  $("lw-landing-clarify-dismiss").onclick = () => {
    // Keep the typed goal so reopening resumes where they left off.
    closeDlg($("lw-landing-clarify-dialog"));
  };
  $("lw-landing-clarify-apply").onclick = () => {
    const g = $("lw-landing-clarify-goal").value.trim();
    const addition = [
      clarifyType >= 0 ? "Business type: " + LW_STARTERS[clarifyType].type : "",
      g ? "Website goal: " + g : "",
    ]
      .filter(Boolean)
      .join("\n");
    if (addition) {
      const next = (brief.value.trim() + "\n\n" + addition).trim();
      if (next.length > 4000) {
        $("lw-landing-clarify-error").textContent = "Your brief is too long. Shorten it first.";
        return;
      }
      brief.value = next;
      if (clarifyType >= 0) selectedTemplate = clarifyType;
      renderGallery($("lw-landing-search").value);
    }
    $("lw-landing-clarify-goal").value = "";
    clarifyType = -1;
    sync();
    closeDlg($("lw-landing-clarify-dialog"));
    announce("Clarification added to your editable brief.");
  };

  $("lw-landing-inspiration-toggle").onclick = () => {
    if (createController?.inspirationSupported === false) {
      announce(
        "Inspiration websites aren't available yet. Remove any saved ones below, then create. Your idea is kept.",
      );
      return;
    }
    $("lw-landing-inspiration-toggle").setAttribute("aria-expanded", "true");
    $("lw-landing-inspire-error").textContent = "";
    if (enterPage) enterPage(false);
    else openDlg($("lw-landing-inspire-dialog"));
  };
  // Saving a link does not contact a website. Only explicit analysis or
  // the existing pre-Create check resolves permitted sources.
  $("lw-landing-analyze").onclick = () => {
    const err = $("lw-landing-inspire-error");
    if (inspireRefs.length >= 3) {
      err.textContent = "You can add up to three inspiration websites.";
      return;
    }
    if (!$("lw-landing-rights").checked) {
      err.textContent = "Confirm permission to use the reference as inspiration.";
      return;
    }
    let u;
    try {
      u = new globalThis.URL($("lw-landing-ref").value.trim());
      if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes("."))
        throw Error();
    } catch {
      err.textContent = "Enter a public HTTPS URL.";
      return;
    }
    if (inspireRefs.some((r) => r.url === u.href)) {
      err.textContent = "This website is already added.";
      return;
    }
    if (u.href.length > 2048) {
      err.textContent = "That URL is too long.";
      return;
    }
    // Same caps restore() applies, so add/restore cannot disagree.
    inspireRefs.push({
      url: u.href,
      trait: $("lw-landing-trait").value.trim().slice(0, 200),
      // The permission box above was ticked for this exact link.
      authorized: true,
      state: "pending",
    });
    $("lw-landing-ref").value = "";
    $("lw-landing-trait").value = "";
    $("lw-landing-rights").checked = false;
    err.textContent = "";
    renderInspire();
    sync();
    $("lw-landing-inspiration-toggle").setAttribute("aria-expanded", "false");
    if (!enterPage) closeDlg($("lw-landing-inspire-dialog"));
    if (canAnalyze()) void checkInspiration(inspireRefs.at(-1));
    else
      announce(
        !beforeInspiration
          ? "Inspiration added to your brief."
          : signedIn
            ? "Website added to Your inspiration. It hasn't been analyzed yet."
            : "Website added to Your inspiration, not analyzed yet. Choose Use inspiration to keep it when you sign in.",
      );
  };
  if ($("lw-photo")) {
    $("lw-photo-sign-in").onclick = () => {
      announce("Sign in to add a photo. Your idea is kept.");
      openDlg($("lw-landing-auth-dialog"));
    };
    $("lw-photo-file").onchange = async () => {
      const file = $("lw-photo-file").files?.[0];
      if (!file) return;
      const choice = ++photoChoice;
      photoDraft = null;
      showPhotoDraft();
      $("lw-photo-error").textContent = "";
      const copy = await downscaleUpload(file, { budgetChars: MAX_UPLOAD_URI_CHARS });
      // Removed, replaced or signed out while the browser was opening it.
      if (choice !== photoChoice) return;
      if (copy.ok) photoDraft = copy.src;
      else {
        $("lw-photo-file").value = "";
        $("lw-photo-error").textContent = photoFileCopy(copy.reason);
      }
      showPhotoDraft();
    };
    $("lw-photo-preview").querySelector("button").onclick = () => {
      clearPhotoDraft();
      $("lw-photo-file").focus();
    };
    $("lw-photo-analyze").onclick = () => {
      const err = $("lw-photo-error");
      if (!canAnalyze()) return;
      if (inspireRefs.length >= 3) {
        err.textContent = "You can use up to three websites and photos. Remove one first.";
        return;
      }
      if (!photoDraft) {
        err.textContent = "Choose a photo or screenshot first.";
        return;
      }
      if (!$("lw-photo-rights").checked) {
        err.textContent = "Confirm you have permission to use this image.";
        return;
      }
      const ref = {
        kind: "photo",
        url: "photo:" + globalThis.crypto.randomUUID(),
        label: "Photo " + ++photoCount,
        trait: $("lw-photo-trait").value.trim().slice(0, 200),
        authorized: true,
        state: "pending",
      };
      photoImages.set(ref.url, photoDraft);
      inspireRefs.push(ref);
      clearPhotoDraft();
      renderInspire();
      sync();
      void checkInspiration(ref);
    };
  }
  $("lw-landing-site-name").addEventListener("input", (e) => {
    autoName = false;
    $("lw-landing-project-hint").textContent = e.target.value || "Optional";
    persist();
  });

  modelSelect?.addEventListener("change", () => {
    setModelChoice(modelSelect.value);
    sync();
  });

  for (const id of ["lw-landing-login", "lw-landing-get-started"])
    $(id).onclick = () => openDlg($("lw-landing-auth-dialog"));
  $("lw-landing-auth-dismiss").onclick = () => closeDlg($("lw-landing-auth-dialog"));
  $("lw-landing-google-continue").onclick = async () => {
    const continuationNonceValue = saveContinuation();
    $("lw-landing-auth-dialog").close();
    if (auth?.signIn) {
      let r = null;
      try {
        r = await auth.signIn();
      } catch {
        r = null; // fall through to the real sign-in page
      }
      if (r?.signedIn) {
        clearContinuation();
        setSignedIn(true);
        announce("Signed in. Your idea is kept — nothing was created.");
        (brief.value.trim() ? start : brief).focus();
        return;
      }
    }
    // Real entry: existing sign-in page, carrying the bounded
    // return-transaction nonce in the hash (never sent to a
    // server; sign-in.html strips it on adoption). Without a
    // nonce there is no continuation to return to.
    const signInUrl = continuationNonceValue
      ? "/sign-in.html#lw-return=" + continuationNonceValue
      : "/sign-in.html";
    if (navigate) navigate(signInUrl);
    else globalThis.location?.assign(signInUrl);
  };
  $("lw-landing-profile").onclick = async () => {
    // The profile entry opens account actions; sign-out always requires
    // explicit confirmation and never happens from opening the menu.
    if (onProfile || auth?.openProfile) {
      try {
        await (onProfile ?? auth.openProfile)();
        announce("Account actions. Your idea is kept.");
      } catch {
        announce("Account settings couldn't open. Your idea is kept.");
      }
      return;
    }
    // No receiver wired: say so honestly instead of clicking a hidden
    // legacy button (composition gap, Kevin dashboard/profile lane).
    announce("Account settings aren't available here yet. Your idea is kept.");
  };
  $("lw-landing-my-websites").onclick = async () => {
    if (onMyWebsites) {
      leavePage?.();
      persist();
      try {
        await onMyWebsites({ brief: brief.value, selectedTemplate });
        announce("Your websites. Your idea is kept here.");
      } catch {
        announce("Your websites couldn't open. Your idea is kept here.");
      }
      return;
    }
    announce("Your websites aren't available here yet. Your idea is kept.");
  };

  // Inspiration states before consent (#229): when the controller
  // exposes the resolver port, check now so pending/ready/failed is
  // known before generation consent; failure focuses retry/remove
  // and dispatches nothing. Without the port, create() still fails
  // closed and the result handler marks the failed references.
  async function checkInspiration(target = null) {
    if (!inspireRefs.length || !createController?.resolveInspiration) return true;
    if (checkingInspiration) return false;
    checkingInspiration = true;
    // An ordinary tab switch must not refresh the workspace under the check.
    const release = createController.hold?.();
    // The links themselves, not their addresses: one removed and added again is a new link.
    const startedIn = sessionChange;
    const startedKey = createController.identityKey?.() ?? null;
    const checked = target ? [target] : [...inspireRefs];
    const startedOnPage = !!beforeInspiration;
    for (const r of checked) if (r.state !== "ready") r.state = "checking";
    renderInspire();
    start.disabled = true;
    start.setAttribute("aria-busy", "true");
    announce("Checking your inspiration websites\u2026", "pending");
    let result;
    try {
      result = await createController.resolveInspiration(
        checked.map((r) => ({
          url: r.url,
          trait: r.trait,
          authorized: r.authorized,
          ...(isPhoto(r) ? { image: photoImages.get(r.url) } : {}),
        })),
        everyRef().map((r) => ({ url: r.url })),
      );
    } catch {
      result = {
        status: "references_unresolved",
        failedUrls: checked.map((r) => r.url),
      };
    } finally {
      checkingInspiration = false;
      release?.();
    }
    if (startedIn !== sessionChange || startedKey !== (createController?.identityKey?.() ?? null)) {
      for (const ref of checked) {
        detections.delete(ref);
        ref.state = "pending";
      }
      // A different person is signed in now, whether or not the page says so yet.
      if (accountOf(startedKey) !== accountOf(createController?.identityKey?.() ?? null))
        dropPhotos();
      start.removeAttribute("aria-busy");
      renderInspire();
      sync();
      announce("Your session changed. Check your websites again before creating.", "error");
      return false;
    }
    // A link added while the check ran was not part of it and stays pending.
    markFailedInspiration(result, checked);
    for (const r of checked)
      if (r.state !== "failed") {
        const detected = result?.detected?.[checked.indexOf(r)];
        const look = result?.looks?.[checked.indexOf(r)];
        if (look) photoLooks.set(r, look);
        if (Array.isArray(detected)) {
          const allowed = normalizePicksForSource(detected);
          detections.set(r, allowed);
          for (const { borrow, notes } of [r, ...heldPicks().filter((held) => held.ref === r)]) {
            if (!borrow) continue;
            // A preview or note editor may still reference these containers.
            borrow.splice(0, borrow.length, ...borrow.filter((id) => allowed.includes(id)));
            for (const id of Object.keys(notes ?? {})) if (!borrow.includes(id)) delete notes[id];
          }
        }
        r.state = "ready";
        r.limit = result?.limits?.find((l) => l.url === r.url)?.limit;
      }
    renderInspire();
    start.removeAttribute("aria-busy");
    sync();
    // The person moved between Create and Inspiration meanwhile: report, never take focus.
    const moved = startedOnPage !== !!beforeInspiration;
    if (target) {
      if (!inspireRefs.includes(target)) {
        const held = stagedInspiration?.some((h) => h.ref === target);
        if (held)
          announce(
            target.state === "ready"
              ? (isPhoto(target) ? "Photo" : "Website") +
                  " checked. Open Inspiration to choose what to use."
              : "We couldn't check a " +
                  noun(target) +
                  " in Inspiration. Open Inspiration to retry or remove it.",
          );
        else if (createStatus?.dataset.state === "pending") announce("");
        return false;
      }
      if (target.state === "ready") {
        announce("Inspiration checked and ready.");
        return true;
      }
      announce("We couldn't check this " + noun(target) + ". Retry or remove it.", "error");
      if (!moved) focusInspiration();
      return false;
    }
    // Create was pressed, then Inspiration opened: that press ends here.
    if (moved) {
      announce("");
      return false;
    }
    const unchanged =
      inspireRefs.length === checked.length && inspireRefs.every((r, i) => r === checked[i]);
    if (unchanged && inspireRefs.every((r) => r.state === "ready")) {
      announce("Inspiration checked and ready.");
      return true;
    }
    announce(
      inspireRefs.some((r) => r.state === "failed")
        ? "We couldn't check an inspiration " +
            noun(inspireRefs.find((r) => r.state === "failed")) +
            ". Nothing was generated and no allowance was used. Retry it or remove it, then create. Your idea is kept."
        : "Your inspiration changed while it was being checked. Choose Create website again when it looks right. Your idea is kept.",
      "error",
    );
    focusInspiration();
    return false;
  }

  // An unfinished account check is neither signed out nor changed: wait for its answer first.
  // True means the answer is in, and signedIn says which. False means a reason is on screen.
  async function accountReady(consentKey = null) {
    const attemptBefore = progress.attemptId;
    checkingAccount = true;
    start.setAttribute("aria-busy", "true");
    announce(""); // a new press never leaves the previous attempt's reason on screen
    let account;
    try {
      account = await createController.settleAccount({
        consentKey,
        onWaiting: () => announce("Checking your account…", "pending"),
      });
    } catch {
      account = { status: "account_check_pending", key: null };
    } finally {
      checkingAccount = false;
      start.removeAttribute("aria-busy");
    }
    if (account.status === "account_changed") {
      setSignedIn(false, "account_changed");
      consentIdentityKey = null;
      consentQuotaState = "checking";
      createController.clearQuota?.();
      announce(
        "Your account changed, so nothing was created. Your idea is kept for your account and is not shown.",
      );
      return false;
    }
    if (account.status === "account_check_pending") {
      announce(
        "We couldn't check your account yet, so nothing was sent. Your idea is kept. Create again in a moment.",
        "error",
      );
      return false;
    }
    announce("");
    const active = account.status === "ready";
    if (
      signedIn !== active ||
      (active && displayedKey !== createController.identityKey?.()) ||
      (!active && heldSessionDraft)
    )
      setSignedIn(active);
    if (active) consentIdentityKey = account.key;
    // The answer can bring back an interrupted Create (#245). Its recovery
    // screen is now showing, so this press ends there.
    return progress.attemptId === attemptBefore;
  }
  function askToSignIn() {
    // Guest generation is off in v0.5.9; sign-in entry only.
    announce("Sign in to create — guest creation is off. Your idea is kept.");
    openDlg($("lw-landing-auth-dialog"));
  }

  start.onclick = async () => {
    if (creating || checkingAccount) return;
    if (progress.unreconciled && !pendingRetry) {
      announce(
        "We couldn't confirm whether that generated, and it may still complete. Please don't create again yet, so you don't use another generation.",
        "error",
      );
      return;
    }
    if (createController?.settleAccount && !(await accountReady())) return;
    if (beforeInspiration) return;
    if (!signedIn) return askToSignIn();
    if (!brief.value.trim()) return sync(); // cleared while the account was being checked
    if (selectedTemplate >= 0 && createController?.templateSupported === false) {
      announce(
        "That starter template isn't applied by Create yet, so nothing was sent. Tap the selected template to clear it and create from your edited prompt. Your idea is kept.",
      );
      doc.querySelector(`[data-template-index="${selectedTemplate}"]`)?.focus();
      return;
    }
    if (inspireRefs.length && createController?.resolveInspiration) {
      if (!(await checkInspiration())) return;
    }
    if (inspireRefs.length && !createController?.create) {
      // No creation controller wired: references cannot be resolved,
      // so stop before consent with a remove path (#229). With a
      // controller, resolution runs inside create() and fails closed
      // (references_unresolved, zero dispatch) instead of pre-blocking.
      announce(
        "Finish adding your inspiration websites first, or remove them below, then create. Your idea is kept.",
      );
      focusInspiration();
      return;
    }
    const text = featureText();
    if (brief.value.length + text.length > 4000) {
      announce("Shorten your idea or feature notes before creating.", "error");
      return;
    }
    if (modelSelect?.selectedOptions?.[0]?.dataset.missing) {
      announce("The model you chose isn’t available right now. Choose another model.", "error");
      modelSelect.focus();
      return;
    }
    const review = $("lw-note-review");
    review.hidden = !text;
    review.querySelector("p").textContent = text.trim();
    const formNote = $("lw-landing-form-note");
    if (formNote) formNote.hidden = !asksForForm(brief.value + text);
    $("lw-landing-consent-check").checked = false;
    $("lw-landing-consent-continue").disabled = true;
    consentQuotaState = "checking";
    consentModel = null;
    showGoogleConsent();
    consentIdentityKey = createController?.identityKey?.() ?? null;
    // #230: checking shows no counts/reset claim; visible text only,
    // announcement set once when the known view arrives (no duplicate).
    $("lw-landing-consent-quota").textContent = "Checking your remaining allowance…";
    $("lw-landing-quota-announcement").textContent = "";
    openDlg($("lw-landing-consent-dialog"));
    if (!createController?.quota) {
      // No quota checker wired (generation-only composition): never
      // leave consent stuck on "checking" with Continue dead.
      // Unavailable copy, no counts/reset claim; server admission
      // stays authoritative at Create.
      consentQuotaState = "unavailable";
      $("lw-landing-consent-quota").textContent =
        "We couldn't check your remaining allowance. Creating will confirm it first.";
      $("lw-landing-quota-announcement").textContent = $("lw-landing-consent-quota").textContent;
    }
    if (createController?.quota) {
      // A close/reopen starts a newer request; a stale quota reply
      // must never overwrite the reopened dialog's checking state.
      const request = ++consentQuotaRequest;
      let view;
      const external = usesGoogle();
      if (external) {
        // Requests are shared by everyone, so ask again what is left.
        await refreshTestingModels(true);
        if (request !== consentQuotaRequest || !$("lw-landing-consent-dialog").open) return;
        showGoogleConsent();
      }
      try {
        ({ view } = await createController.quota());
      } catch {
        view = {
          known: false,
          state: "unavailable",
          copy: "We couldn't check your remaining allowance. Creating will confirm it first.",
        };
      }
      // The founder's testing has its own attempt cap. The shared compute limit still
      // holds, and an unknown answer stays unknown.
      const option = modelSelect?.selectedOptions?.[0];
      if (view?.known && external && !usesGoogle()) view = null;
      if (view?.known && external && option.dataset.left !== undefined) {
        const left = option.dataset.left === "" ? NaN : Number(option.dataset.left);
        view = !Number.isInteger(left)
          ? { known: false, state: "unavailable" }
          : {
              ...view,
              canGenerate: left > 0 && !view.computeExhausted,
              copy: view.computeExhausted
                ? `Creating is unavailable — today's shared allowance is used up. ${view.resetCopy}`
                : left === 0
                  ? `No AI Studio testing attempts left today. ${view.resetCopy}`
                  : `${left} AI Studio testing attempts left today`,
            };
      }
      // The built-in models can go on and let the server confirm; Google's can't.
      if (external && !view?.known)
        view = {
          known: false,
          state: "blocked",
          copy: "We couldn't check this model's allowance. Cancel and try again, or choose another model.",
        };
      if (!view || typeof view.copy !== "string" || !view.copy)
        view = {
          known: false,
          state: "unavailable",
          copy: "We couldn't check your remaining allowance. Creating will confirm it first.",
        };
      if (
        request === consentQuotaRequest &&
        $("lw-landing-consent-dialog").open &&
        (consentIdentityKey === null ||
          sameIdentity(createController?.identityKey?.() ?? null, consentIdentityKey))
      ) {
        // #230 (Dot 8192370228): view.copy is the compact bucket line;
        // the exact local reset (founder ruling) is secondary text
        // that must actually render/announce while generations
        // remain (incl. refine=0). Exhausted copy already carries
        // the reset and canGenerate is false, so no duplicate.
        // Unknown/checking/sign-out/switch paths overwrite this
        // element with no counts/reset claim.
        const consentQuotaCopy =
          view.known && view.canGenerate && view.resetCopy && !view.copy.includes(view.resetCopy)
            ? `${view.copy}. ${view.resetCopy}`
            : view.copy;
        $("lw-landing-consent-quota").textContent = consentQuotaCopy;
        $("lw-landing-quota-announcement").textContent = consentQuotaCopy;
        consentQuotaState = view.known
          ? view.canGenerate === false
            ? "exhausted"
            : "known"
          : (view.state ?? "unavailable");
        syncConsentContinue();
        if (consentQuotaState === "exhausted") announce(view.copy + " Your idea is kept.");
      } else if (
        request === consentQuotaRequest &&
        $("lw-landing-consent-dialog").open &&
        consentIdentityKey !== null &&
        !sameIdentity(createController?.identityKey?.() ?? null, consentIdentityKey)
      ) {
        // Account changed during quota check: discard counts, show
        // unavailable (never stale known), Continue stays fenced by
        // the identity guard until consent is reopened.
        consentQuotaState = "unavailable";
        createController?.clearQuota?.();
        $("lw-landing-consent-quota").textContent =
          "We couldn't check your remaining allowance. Creating will confirm it first.";
        $("lw-landing-quota-announcement").textContent = $("lw-landing-consent-quota").textContent;
        syncConsentContinue();
      }
    }
  };
  // Continue holds while quota is checking or known-exhausted;
  // unavailable is differentiated and server admission stays
  // authoritative, so consent alone can proceed then.
  const quotaStops = () => ["checking", "exhausted", "blocked"].includes(consentQuotaState);
  function syncConsentContinue() {
    const checked =
      $("lw-landing-consent-check").checked && (!usesGoogle() || googleCheck?.checked === true);
    $("lw-landing-consent-continue").disabled = !checked || quotaStops();
  }
  $("lw-landing-consent-check").addEventListener("change", syncConsentContinue);
  googleCheck?.addEventListener("change", syncConsentContinue);
  // Not with Google: the same idea goes to Liveward's usual model instead.
  $("lw-landing-google-decline")?.addEventListener("click", () => {
    setModelChoice("auto");
    persist();
    closeDlg($("lw-landing-consent-dialog"));
    void start.onclick();
  });
  $("lw-landing-consent-cancel").onclick = () => {
    closeDlg($("lw-landing-consent-dialog"));
    if (pendingRetry) {
      pendingRetry = false;
      showProgress();
    }
  };
  $("lw-landing-consent-continue").onclick = async () => {
    if (creating || checkingAccount) return;
    // Defense in depth: disabled state is not the only gate.
    if (quotaStops()) return;
    if (!$("lw-landing-consent-check").checked) return;
    const consent = $("lw-landing-consent-check").checked;
    const googleConsent = usesGoogle() && googleCheck?.checked === true;
    if (usesGoogle() && !googleConsent) return;
    if (createController?.settleAccount) {
      closeDlg($("lw-landing-consent-dialog"));
      if (!(await accountReady(consentIdentityKey))) return;
      if (!signedIn) return askToSignIn();
    }
    const unchecked =
      !!createController?.resolveInspiration && inspireRefs.some((r) => r.state !== "ready");
    if (
      briefFingerprint() !== consentFingerprint ||
      (consentModel !== null && modelChoice() !== consentModel) ||
      unchecked
    ) {
      if ($("lw-landing-consent-dialog").open) closeDlg($("lw-landing-consent-dialog"));
      announce("Your idea changed before it was sent, so nothing was created. Create again.");
      if (unchecked) focusInspiration();
      return;
    }
    if (
      consentIdentityKey !== null &&
      !sameIdentity(createController?.identityKey?.() ?? null, consentIdentityKey)
    ) {
      consentIdentityKey = null;
      consentQuotaState = "checking";
      createController?.clearQuota?.();
      closeDlg($("lw-landing-consent-dialog"));
      setSignedIn(false, "account_changed");
      announce(
        "Your account changed, so nothing was created. Your idea is kept for your account and is not shown.",
      );
      return;
    }
    if ($("lw-landing-consent-dialog").open) closeDlg($("lw-landing-consent-dialog"));
    if (createController?.create) {
      const attemptId = "attempt-" + ++attemptSeq + "-" + Date.now();
      const dispatchedFingerprint = briefFingerprint();
      const submitted = applyProgress({
        type: pendingRetry ? "RETRY" : "SUBMIT",
        attemptId,
        at: Date.now(),
        briefFingerprint: dispatchedFingerprint,
        briefRecap: brief.value.trim(),
        starterName: selectedTemplate >= 0 ? LW_STARTERS[selectedTemplate].type : null,
      });
      pendingRetry = false;
      if (!submitted.accepted) {
        announce(
          submitted.reason === "unconfirmed-do-not-retry"
            ? "We couldn't confirm whether that generated, and it may still complete. Please don't create again yet, so you don't use another generation."
            : "That creation can't start yet. Your idea is kept.",
          "error",
        );
        return;
      }
      creating = true;
      createAttempted = true;
      syncMinorNote();
      start.disabled = true;
      start.setAttribute("aria-busy", "true");
      start.textContent = "Creating your website…";
      // Dedicated screen replaces the composer; its status node is
      // the single live region for this attempt (no duplicate
      // announcement from the in-place #226 status).
      if (createStatus) createStatus.textContent = "";
      showProgress();
      progressTimers = [20_000, 90_000].map((ms) =>
        globalThis.setTimeout?.(() => {
          if (applyProgress({ type: "TICK", at: Date.now() }).accepted) showProgress(false);
        }, ms),
      );
      const dispatchedIdentityKey = identityKeyNow();
      try {
        const r = await createController.create(
          googleConsent ? { consent, googleConsent } : { consent },
        );
        const mapped = mapCreateOutcome(r, { attemptId });
        const progressResult = applyProgress(mapped.event);
        // Dot 8260472171: a rejected (late/duplicate/stale) result,
        // or one landing after sign-out/account switch, must not
        // drive association side effects — no progress screen, no
        // lastCompletedResult, no continuation clear, no editor
        // handoff. A newer pending continuation/editor state wins.
        if (!progressResult.accepted || !sameIdentity(identityKeyNow(), dispatchedIdentityKey)) {
          // Never leave "Creating your website" up after the attempt ended: a failure replaces
          // the waiting screen that is still showing, and nothing else runs.
          if (
            progressResult.accepted &&
            progress.status === "failed" &&
            $("lw-landing-progress")?.hidden === false
          )
            showProgress();
          return;
        }
        showProgress();
        if (mapped.classification === "completed" || r?.handoff?.projectId || r?.projectId) {
          // Project created/associated: consume the home draft only
          // if this accepted outcome belongs to the exact dispatched
          // brief and the composer still holds it (Dot 8258959681).
          // Content then lives only in the project; home is empty
          // and reopening restores project state. A brief changed or
          // newly typed in flight is a separate unassociated idea:
          // keep it (and its session draft) untouched. A late or
          // duplicate response consumes nothing.
          lastCompletedResult = r;
          const consumption = decideAssociationConsumption({
            dispatchedFingerprint,
            currentFingerprint: briefFingerprint(),
            accepted: progressResult.accepted,
          });
          if (consumption === "consume") {
            clearComposer();
            createdFingerprint = null;
            consumeSessionDraft();
          } else if (consumption === "keep-new-draft") {
            // Record what was created so reverting to the exact
            // dispatched brief cannot duplicate the generation,
            // while the changed/new idea stays creatable.
            createdFingerprint = dispatchedFingerprint;
            persist();
          }
          clearContinuation();
          renderGallery($("lw-landing-search").value);
          renderInspire();
          if (mapped.classification === "completed") {
            // Create success lands/focuses the editor (ChatGPT
            // gate); finally must not steal focus back to Create.
            // A failed editor open shows the truthful recovery
            // screen (Dot #2). Handoff-declined keeps its recovery
            // screen; the project is reachable via My websites.
            await openEditorFromProgress();
          }
        }
        if (mapped.counted === null) void watchAttempt();
        if (r?.status === "references_unresolved") {
          markFailedInspiration(r);
          renderInspire();
        }
        if (r?.status === "sign_in_required") setSignedIn(false);
        if (r?.status?.startsWith("account_changed")) {
          consentIdentityKey = null;
          consentQuotaState = "checking";
          createController?.clearQuota?.();
        }
      } catch {
        const rejected = applyProgress({ type: "REJECT_UNCONFIRMED", attemptId });
        if (rejected.accepted && sameIdentity(identityKeyNow(), dispatchedIdentityKey))
          showProgress();
      } finally {
        // A stale attempt must not clear a newer attempt's timers
        // or creating flag (Dot 8260472171 fence completion).
        if (progress.attemptId === attemptId) {
          for (const t of progressTimers) globalThis.clearTimeout?.(t);
          progressTimers = [];
          creating = false;
          recountModels();
          start.removeAttribute("aria-busy");
          sync();
        }
        // Focus stays on the progress heading (or editor); never
        // steal it back to the hidden composer.
      }
      return;
    }
    if (!generation?.create) {
      announce("Generation is not wired in this local slice. Your idea is kept.");
      return;
    }
    creating = true;
    createAttempted = true;
    syncMinorNote();
    start.disabled = true;
    start.setAttribute("aria-busy", "true");
    start.textContent = "Creating your website…";
    announce(
      "Creating your website… this can take a little while. Please keep this page open.",
      "pending",
    );
    createStatus?.scrollIntoView?.({ block: "nearest" });
    const dispatchedFingerprint = briefFingerprint();
    const dispatchedIdentityKey = identityKeyNow();
    try {
      const r = await generation.create({
        brief: brief.value,
        siteName: $("lw-landing-site-name").value.trim(),
        ...(libraryFeatures.length ? { libraryFeatures: [...libraryFeatures] } : {}),
        references: [...inspireRefs],
        selectedTemplate,
      });
      // Legacy path fence (Dot 8260472171): a result landing after
      // sign-out/account switch belongs to the previous identity;
      // it must not consume the draft, clear a newer continuation,
      // or announce readiness to the current account.
      if (!sameIdentity(identityKeyNow(), dispatchedIdentityKey)) return;
      if (r?.ok && (r.projectId || r.handedOff)) {
        const consumption = decideAssociationConsumption({
          dispatchedFingerprint,
          currentFingerprint: briefFingerprint(),
          accepted: true,
        });
        if (consumption === "consume") {
          clearComposer();
          createdFingerprint = null;
          consumeSessionDraft();
        } else if (consumption === "keep-new-draft") {
          createdFingerprint = dispatchedFingerprint;
          persist();
        }
        clearContinuation();
        renderGallery($("lw-landing-search").value);
        renderInspire();
      }
      announce(
        r?.ok
          ? "Your website draft is ready in the editor."
          : "That didn't generate. Your idea is kept.",
        r?.ok ? "" : "error",
      );
    } catch {
      if (sameIdentity(identityKeyNow(), dispatchedIdentityKey))
        announce("That didn't generate. Your idea is kept.", "error");
    } finally {
      creating = false;
      recountModels();
      start.removeAttribute("aria-busy");
      sync();
      if (sameIdentity(identityKeyNow(), dispatchedIdentityKey)) start.focus();
    }
  };

  for (const id of [
    "lw-landing-clarify-dialog",
    "lw-landing-inspire-dialog",
    "lw-landing-auth-dialog",
    "lw-landing-consent-dialog",
    "lw-landing-replace-dialog",
  ]) {
    $(id).addEventListener("close", () => {
      if (id === "lw-landing-inspire-dialog")
        $("lw-landing-inspiration-toggle").setAttribute("aria-expanded", "false");
      if (lastFocus?.isConnected) lastFocus.focus();
    });
  }
  // Escape (cancel) likewise keeps the typed goal for reopening.

  // Back/Forward + BFCache: never rehydrate from storage. What is
  // in this live tab stays (explicit sign-in return, interrupted
  // Create recovery); a stored stale draft cannot reappear.
  const onPageShow = () => {
    retireLegacyDraft();
    // BFCache/copied tab that missed the consumption broadcast:
    // a tombstoned lineage must not stay on screen.
    if (sessionDraftId && sessionDraftConsumed(sessionDraftId)) {
      sessionDraftId = null;
      heldSessionDraft = null;
      deleteSessionDraft();
      clearComposer();
      createdFingerprint = null;
    }
    renderGallery($("lw-landing-search").value);
    renderInspire();
    sync(false);
    refreshRetentionNote();
    // Returning to the page is the moment the account is
    // rechecked; a held draft resolves on that answer instead
    // of leaving Create disabled with no way to ask.
    void recheckHeldSessionDraft();
  };
  globalThis.addEventListener?.("pageshow", onPageShow);
  globalThis.addEventListener?.("pagehide", () => persist());
  globalThis.addEventListener?.("popstate", onPageShow);
  globalThis.addEventListener?.("focus", () => void recheckHeldSessionDraft());
  // Another tab must not populate this composer. The only shared
  // key an older build may still write is the retired legacy
  // draft: remove it, adopt nothing.
  if (!storage && durableStore)
    globalThis.addEventListener?.("storage", (e) => {
      if (e.key === LEGACY_STATE_KEY && e.newValue != null) retireLegacyDraft();
    });
  // Ordinary Home / navigation keeps the unassociated unfinished
  // idea for the browser session (founder 2026-12-31). Only an
  // explicit New website starts fresh, unless a Create
  // attempt/recovery is in flight (that flow owns the screen).
  let internalRouteHome = false;
  const freshUnlessCreating = () => {
    if (
      !internalRouteHome &&
      !creating &&
      progress.status === "idle" &&
      !attemptRecovery()?.pending()
    )
      freshStart();
  };
  $("newProjectButton")?.addEventListener?.("click", freshUnlessCreating);

  restoreContinuation();
  $("lw-landing-project-hint").textContent = $("lw-landing-site-name").value || "Optional";
  renderGallery();
  renderInspire();
  sync(false);
  refreshRetentionNote();
  if (auth?.signedIn) setSignedIn(true);
  const handle = Object.freeze({
    mounted: true,
    getState: () => ({
      brief: brief.value,
      ...(featureText() ? { featureInstructions: featureText() } : {}),
      siteName: $("lw-landing-site-name").value.trim(),
      selectedTemplate,
      ...(libraryFeatures.length ? { libraryFeatures: [...libraryFeatures] } : {}),
      model: modelChoice(),
      references: committedRefs(),
      inspireRefs: committedRefs(),
      signedIn,
      progress: progressView(),
    }),
    setSignedIn,
    setComposition(next = {}) {
      if (next.auth) auth = next.auth;
      if (next.createController) {
        createController = next.createController;
        renderInspire();
        renderGallery($("lw-landing-search").value);
      }
      if (next.onMyWebsites) onMyWebsites = next.onMyWebsites;
      if (next.onProfile) onProfile = next.onProfile;
      if (next.onEditorFocus) onEditorFocus = next.onEditorFocus;
      if (auth?.signedIn) setSignedIn(true);
      else void recheckHeldSessionDraft();
    },
  });
  // Use existing Studio controls so Home, draft access and publishing keep their guards.
  const nav = $("lw-studio-nav");
  if (nav?.querySelector) {
    const inspiration = $("lw-inspiration");
    const create = $("lw-route-create"),
      explore = $("lw-route-inspiration"),
      editor = $("lw-route-editor"),
      publish = $("lw-route-publish");
    const legacyEditor = $("flowCustomize"),
      legacyReview = $("flowReview");
    const progressPanel = $("lw-landing-progress");
    const footerRoutes = {
      "lw-foot-create": create,
      "lw-foot-editor": editor,
      "lw-foot-publish": publish,
      "lw-foot-templates": create,
      "lw-foot-inspiration": explore,
      "lw-foot-library": explore,
      "lw-foot-websites": $("lw-landing-my-websites"),
    };
    const updateRoutes = () => {
      const inProgress = !root.hidden && !progressPanel.hidden;
      const visiting = !root.hidden && !inspiration.hidden;
      const stage = !root.hidden
        ? visiting
          ? explore
          : create
        : !$("editor").hidden
          ? editor
          : !$("reviewStage").hidden
            ? publish
            : null;
      for (const b of [create, explore, editor, publish]) {
        if (b === stage) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
      }
      create.disabled = explore.disabled = inProgress || $("homeButton").disabled;
      editor.disabled =
        inProgress ||
        legacyEditor.disabled ||
        legacyEditor.hidden ||
        (!legacyEditor.classList.contains("current") && stage !== publish && $("flow").hidden);
      // Studio enables this only with a verified saved website open (#62).
      publish.disabled = inProgress || legacyReview.disabled;
      // Footer mirrors the actual guarded routes, not a separate navigation state.
      for (const [id, route] of Object.entries(footerRoutes)) {
        const button = $(id);
        if (button) button.disabled = route.disabled || route.hidden;
      }
    };
    function home() {
      // Route navigation reuses the Home control's stage guard (and
      // cancels a pending dashboard return) without fresh-starting:
      // only an explicit Home / New website choice clears the idea.
      internalRouteHome = true;
      try {
        $("homeButton").click();
      } finally {
        internalRouteHome = false;
      }
      return !root.hidden && progressPanel.hidden;
    }
    const site = $("lw-landing-inspire-dialog"),
      catalog = $("lw-library"),
      bar = $("lw-inspiration-bar"),
      tabs = [$("lw-route-analyze"), $("lw-route-library")];
    const results = $("lw-landing-inspire-summary"),
      homeParent = results.parentNode,
      anchor = results.nextSibling;
    enterPage = (showLibrary) => {
      if (!beforeInspiration) {
        $("lw-landing-inspiration-toggle").setAttribute("aria-expanded", "true");
        announce("");
        beforeInspiration = inspireRefs.map(copyPicks);
        if (stagedInspiration) showRefs(stagedInspiration);
        library.begin(!!stagedInspiration);
        stagedInspiration = null;
        $("lw-site-results").append(results);
        inspiration.hidden = bar.hidden = false;
        root.classList.add("lw-exploring");
        announce("");
        renderInspire();
        doc.defaultView.scrollTo(0, 0);
      }
      tabs[0].disabled = $("lw-landing-inspiration-toggle").disabled;
      const useLibrary = showLibrary || tabs[0].disabled;
      site.hidden = useLibrary;
      catalog.hidden = !useLibrary;
      tabs.forEach((tab, i) => {
        const active = i === Number(useLibrary);
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active) tab.focus();
      });
    };
    // "commit" adds the staged choices to the idea and "discard" drops them. Any
    // other way out keeps them here for the next visit, without touching the idea.
    leavePage = (outcome = "keep") => {
      if (!beforeInspiration) return;
      const initial = beforeInspiration;
      const picks = (list) =>
        JSON.stringify(list.map(({ ref, borrow, notes }) => [ref.url, borrow ?? [], notes ?? {}]));
      const staged = inspireRefs.map(copyPicks);
      const changed =
        library.changed() ||
        staged.some(({ ref }, i) => ref !== initial[i]?.ref) ||
        picks(staged) !== picks(initial);
      beforeInspiration = null;
      stagedInspiration = outcome === "keep" && changed ? staged : null;
      inspiration.hidden = bar.hidden = true;
      root.classList.remove("lw-exploring");
      homeParent.insertBefore(results, anchor);
      if (outcome === "commit") library.commit();
      else showRefs(initial);
      $("lw-landing-inspiration-toggle").setAttribute("aria-expanded", "false");
      $("lw-landing-rights").checked = false;
      if (outcome === "discard") clearPhotoDraft();
      else if ($("lw-photo-rights")) $("lw-photo-rights").checked = false;
      $("lw-landing-inspire-error").textContent = "";
      renderInspire();
      sync();
      if (checkingInspiration) announce("Checking your inspiration websites\u2026", "pending");
      else if (stagedInspiration)
        announce("Staged choices kept in Inspiration. Use inspiration to add them to your idea.");
      else if (outcome === "commit") announce("Inspiration added to your idea.");
      brief.focus();
    };
    create.onclick = () => {
      if (home()) {
        leavePage();
        brief.focus();
      }
    };
    explore.onclick = () => {
      if (home()) enterPage(false);
    };
    tabs.forEach((tab, i) => {
      tab.onclick = () => enterPage(i === 1);
      tab.onkeydown = (e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        enterPage(e.key === "End" || (e.key !== "Home" && i === 0));
      };
    });
    $("lw-library-open").onclick = () => enterPage(true);
    for (const apply of doc.querySelectorAll("[data-apply]"))
      apply.onclick = () => leavePage("commit");
    inspiration.onkeydown = (e) => {
      if (e.key === "Escape") leavePage();
    };
    editor.onclick = () => {
      leavePage();
      legacyEditor.click();
      if (!$("editor").hidden) $("editorHeading").focus();
    };
    publish.onclick = () => {
      leavePage();
      legacyReview.click();
    };
    for (const [id, route] of Object.entries(footerRoutes)) {
      const button = $(id);
      if (!button) continue;
      button.onclick = () => {
        if (button.disabled || route.disabled || route.hidden) return;
        if (id === "lw-foot-templates") {
          if (home()) {
            leavePage();
            $("lw-landing-search").focus();
          }
        } else if (id === "lw-foot-library") {
          if (home()) enterPage(true);
        } else {
          route.click();
        }
      };
    }
    const Observer = doc.defaultView?.MutationObserver;
    if (Observer) {
      const observer = new Observer(updateRoutes);
      for (const el of [
        root,
        $("homeButton"),
        $("lw-landing-my-websites"),
        $("flow"),
        legacyEditor,
        legacyReview,
        $("editor"),
        $("reviewStage"),
        progressPanel,
        inspiration,
        $("lw-library"),
        $("lw-landing-inspire-dialog"),
      ]) {
        observer.observe(el, {
          attributes: true,
          attributeFilter: ["hidden", "disabled", "open", "class"],
        });
      }
    }
    updateRoutes();
  }
  root.__lwLandingHandle = handle;
  return handle;
}

// No auto-mount and no global/query/storage override: composition only
// through lw-landing-entry after the server landing-config gate says
// true (Slice R prototype; Claude owns the gate decision).
