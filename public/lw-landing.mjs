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
  LANDING_STATE_KEY as STATE_KEY,
  clearedTombstone,
  decidePersist,
  decideRestore,
  decideStorageEvent,
  nextSavedAt,
  parseStoredLandingState,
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
  // The AI model for the first draft; "auto" is the server's default. A saved
  // choice this page does not offer (yet) is remembered but not used.
  const modelSelect = $("lw-landing-model");
  const modelHint = $("lw-landing-model-hint");
  const usualModelHint = modelHint?.textContent ?? "";
  let wantedModel = "auto";
  const modelChoice = () => modelSelect?.value || "auto";
  const setModelChoice = (value) => {
    wantedModel = typeof value === "string" ? value : "auto";
    if (!modelSelect) return;
    const option = [...modelSelect.options].find((o) => o.value === wantedModel);
    modelSelect.value = option ? wantedModel : "auto";
    modelHint.textContent = option?.dataset.testing
      ? "For your testing only, on Google’s free tier. Google may use what you send to improve its products, and people may read it, so leave out personal or confidential details."
      : usualModelHint;
  };
  // Models only this account may use. Asked again whenever the account changes.
  let modelRequest = 0;
  async function refreshTestingModels() {
    if (!modelSelect) return;
    const request = ++modelRequest;
    const show = (models) => {
      for (const o of [...modelSelect.options]) if (o.dataset.testing) o.remove();
      for (const { id, label, recommended } of models) {
        const o = doc.createElement("option");
        o.value = id;
        o.textContent = label + (recommended ? " · Recommended" : "");
        o.dataset.testing = "true";
        modelSelect.append(o);
      }
      setModelChoice(wantedModel);
    };
    show([]);
    const models = signedIn ? ((await createController?.testingModels?.()) ?? []) : [];
    if (request !== modelRequest || !models.length) return;
    show(models);
  }
  const briefFingerprint = () =>
    JSON.stringify({
      brief: brief.value,
      siteName: $("lw-landing-site-name").value.trim(),
      selectedTemplate,
      libraryFeatures,
      featureInstructions: featureText(),
      model: modelChoice(),
      refs: committedRefs().map((r) => [r.url, r.trait ?? "", r.borrow ?? []]),
    });
  // The idea as it was when consent was asked for.
  let consentFingerprint = null;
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
      ? beforeInspiration.map(({ ref, borrow, notes }) => ({ ...ref, borrow, notes }))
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
  const sessionStore = storage ? null : safeStorage("sessionStorage");
  // "durable" = restorable for up to 7 days; "session" = durable
  // storage failed/unavailable, kept only for this browser session;
  // "none" = nothing could be saved. Copy must match the mode.
  let persistenceMode = durableStore ? "durable" : sessionStore ? "session" : "none";
  // Two-tab guard: savedAt + exact bytes this tab last wrote,
  // restored, or adopted. A newer (or same-millisecond different)
  // stored value is another tab's latest intent and wins.
  let lastKnownSavedAt = null;
  let lastKnownRaw = null;
  function safeStorage(name) {
    try {
      return globalThis[name] ?? null;
    } catch {
      return null;
    }
  }
  function retentionCopy() {
    if (persistenceMode === "durable")
      return "your idea can be restored in this browser for up to 7 days";
    if (persistenceMode === "session") return "your idea is kept only for this browser session";
    return "your idea can't be saved in this browser, so keep this tab open";
  }
  function refreshRetentionNote() {
    const note = $("lw-landing-minor-note");
    if (!note) return;
    note.textContent = signedIn
      ? "Signed in — " + retentionCopy() + ". Nothing is created until you choose Create website."
      : "Sign in to create — " + retentionCopy() + ".";
    syncMinorNote();
  }
  function setPersistenceMode(mode) {
    if (mode === persistenceMode) return;
    persistenceMode = mode;
    refreshRetentionNote();
  }
  function readStored(store) {
    try {
      return parseStoredLandingState(store?.getItem(STATE_KEY), Date.now());
    } catch {
      return { kind: "invalid", savedAt: null };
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
    autoName = false;
  }
  function adoptStored(decision) {
    const stored = decision.stored;
    lastKnownSavedAt = stored.savedAt;
    lastKnownRaw = stored.raw;
    if (decision.action === "adopt-clear") clearComposer();
    else applyStoredState(stored.state);
    renderGallery($("lw-landing-search").value);
    renderInspire();
    sync(false);
    announce(
      decision.action === "adopt-clear"
        ? "Updated in another tab. The saved idea was cleared there, so this tab is cleared too."
        : "Updated in another tab. Your latest saved idea is shown here.",
    );
  }
  function persist() {
    if (beforeInspiration) return;
    // Re-read durable storage first: if another tab wrote newer
    // work or cleared the brief since this tab last knew, adopt
    // that intent instead of overwriting/resurrecting it.
    if (durableStore) {
      const decision = decidePersist({
        lastKnownSavedAt,
        lastKnownRaw,
        stored: readStored(durableStore),
      });
      if (decision.action !== "write") {
        adoptStored(decision);
        return;
      }
    }
    const siteName = $("lw-landing-site-name").value.trim();
    // Clearing the composer writes a timestamped tombstone (no
    // brief content) so an older tab cannot resurrect the brief;
    // an empty brief itself is never kept in the browser.
    const empty =
      !brief.value &&
      !siteName &&
      selectedTemplate < 0 &&
      inspireRefs.every(isPhoto) &&
      !libraryFeatures.length;
    const savedAt = nextSavedAt(Date.now(), lastKnownSavedAt);
    const raw = empty
      ? clearedTombstone(Date.now(), lastKnownSavedAt)
      : JSON.stringify({
          brief: brief.value,
          siteName,
          selectedTemplate,
          inspireRefs: inspireRefs.filter((r) => !isPhoto(r)),
          ...(libraryFeatures.length ? { libraryFeatures, libraryNotes } : {}),
          ...(wantedModel === "auto" ? {} : { model: wantedModel }),
          savedAt,
        });
    const writtenSavedAt = empty ? JSON.parse(raw).savedAt : savedAt;
    try {
      if (!durableStore) throw new Error("durable storage unavailable");
      durableStore.setItem(STATE_KEY, raw);
      lastKnownSavedAt = writtenSavedAt;
      lastKnownRaw = raw;
      setPersistenceMode("durable");
      // Only drop the session copy once the durable write
      // succeeded, so a failed migration never loses the brief.
      try {
        sessionStore?.removeItem(STATE_KEY);
      } catch {
        void 0;
      }
      return;
    } catch {
      void 0;
    }
    try {
      if (!sessionStore) throw new Error("session storage unavailable");
      sessionStore.setItem(STATE_KEY, raw);
      lastKnownSavedAt = writtenSavedAt;
      lastKnownRaw = raw;
      setPersistenceMode("session");
    } catch {
      setPersistenceMode("none");
    }
  }
  function restore() {
    try {
      const durable = durableStore ? readStored(durableStore) : { kind: "empty" };
      const session = sessionStore ? readStored(sessionStore) : { kind: "empty" };
      // The saved idea is still the one shown here, so keep what is staged on top of it,
      // and any photo in it, which is never saved.
      const live = [durable, session].find((copy) => copy.kind !== "empty");
      if (
        (beforeInspiration || stagedInspiration || inspireRefs.some(isPhoto)) &&
        !["expired", "legacy"].includes(live?.kind) &&
        (live?.raw ?? null) === lastKnownRaw
      )
        return;
      // Past the restore window (or pre-decision durable value with
      // no savedAt): remove on this visit (not a guaranteed timed
      // deletion). An expired copy never wins over a live one.
      if (durable.kind === "expired" || durable.kind === "legacy") {
        try {
          durableStore?.removeItem(STATE_KEY);
        } catch {
          void 0;
        }
      }
      if (session.kind === "expired") {
        try {
          sessionStore?.removeItem(STATE_KEY);
        } catch {
          void 0;
        }
      }
      // The session copy is the durable-failure fallback (or legacy
      // state), so it can be newer than the durable copy; whichever
      // copy is latest wins, including clear tombstones.
      const decision = decideRestore({ durable, session });
      if (decision.source === "durable") {
        lastKnownSavedAt = durable.savedAt;
        lastKnownRaw = durable.raw;
        if (durable.kind === "cleared") clearComposer();
        else applyStoredState(durable.state);
        setPersistenceMode("durable");
        // The durable copy (or its clear tombstone) won, so any
        // session copy is stale: discard it now, or an
        // un-timestamped legacy copy could be restored again once
        // the durable window expires (Dot #58 QA, 8140970374).
        if (session.kind !== "empty") {
          try {
            sessionStore?.removeItem(STATE_KEY);
          } catch {
            void 0;
          }
        }
        return;
      }
      if (decision.source === "session") {
        const stored = decision.stored;
        lastKnownSavedAt = stored.savedAt;
        lastKnownRaw = stored.raw;
        if (stored.kind === "cleared") clearComposer();
        else applyStoredState(stored.state);
        // Truthful copy first: until a durable write actually
        // succeeds this brief is only kept for the session, even
        // when a localStorage object exists but throws on writes.
        setPersistenceMode("session");
        // Attempt migration now (mount included, not only on the
        // next edit), preserving the original savedAt so the
        // 7-day window does not slide; legacy state starts its
        // window at migration. Keep the session copy until the
        // durable write succeeds, so failure never loses it.
        if (durableStore) {
          const fresh = readStored(durableStore);
          const freshDecision = decideRestore({ durable: fresh, session: stored });
          if (freshDecision.source === "durable") {
            lastKnownSavedAt = fresh.savedAt;
            lastKnownRaw = fresh.raw;
            if (fresh.kind === "cleared") clearComposer();
            else applyStoredState(fresh.state);
            setPersistenceMode("durable");
            // Same stale-session discard as the durable-winner
            // branch above: the session copy lost, so it must not
            // outlive the durable window and restore later.
            try {
              sessionStore?.removeItem(STATE_KEY);
            } catch {
              void 0;
            }
            return;
          }
          const migratedSavedAt = stored.kind === "legacy" ? Date.now() : stored.savedAt;
          const migratedRaw =
            stored.kind === "legacy"
              ? JSON.stringify({ ...stored.state, savedAt: migratedSavedAt })
              : stored.raw;
          try {
            durableStore.setItem(STATE_KEY, migratedRaw);
            lastKnownSavedAt = migratedSavedAt;
            lastKnownRaw = migratedRaw;
            setPersistenceMode("durable");
            try {
              sessionStore?.removeItem(STATE_KEY);
            } catch {
              void 0;
            }
          } catch {
            void 0; // stays session-only; copy already says so
          }
        }
        return;
      }
      // No live copy anywhere: absent/expired state is the latest
      // intent (cleared or expiry-removed elsewhere), so clear
      // stale fields unless nothing could be saved in this tab.
      const settled = (k) => k === "empty" || k === "expired" || k === "legacy";
      if (persistenceMode !== "none" && settled(durable.kind) && settled(session.kind)) {
        clearComposer();
        if (durable.kind === "empty" && session.kind === "empty") {
          lastKnownSavedAt = null;
          lastKnownRaw = null;
        }
      }
    } catch {
      void 0;
    }
  }

  function sync(persistState = true) {
    const unchangedCreated =
      createdFingerprint !== null && briefFingerprint() === createdFingerprint;
    const n = brief.value.length + featureText().length;
    start.disabled =
      creating || checkingInspiration || !brief.value.trim() || unchangedCreated || n > 4000;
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
  let displayedKey = null;
  // The same account checked again keeps its photos; any other account does not.
  const accountOf = (key) => {
    try {
      return JSON.parse(key)?.ref ?? key;
    } catch {
      return key;
    }
  };
  function setSignedIn(v) {
    const nextKey = v ? (createController?.identityKey?.() ?? null) : null;
    const switched = v !== signedIn || displayedKey !== nextKey;
    const firstVerified = v && nextKey !== null && displayedKey === null && !signedIn;
    // The first account answer is about the same visitor, so it replaces nobody.
    const replaced = switched && signedIn && !(v && displayedKey === null);
    const newPerson = signedIn && (!v || accountOf(displayedKey) !== accountOf(nextKey));
    displayedKey = nextKey;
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
    const photosDropped = newPerson && dropPhotos();
    signedIn = v;
    renderInspire();
    if (photosDropped) announce("Your sign-in changed, so your photo was removed.");
    if (v) resumeInterruptedCreate();
    if (switched) void refreshTestingModels();
    $("lw-landing-login").hidden = v;
    $("lw-landing-get-started").hidden = v;
    $("lw-landing-my-websites").hidden = !v;
    $("lw-landing-profile").hidden = !v;
    refreshRetentionNote();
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
  const attemptRecovery = () => createController?.attemptRecovery ?? null;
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
    persist();
    $("lw-landing-auth-dialog").close();
    if (auth?.signIn) {
      let r = null;
      try {
        r = await auth.signIn();
      } catch {
        r = null; // fall through to the real sign-in page
      }
      if (r?.signedIn) {
        setSignedIn(true);
        announce("Signed in. Your idea is kept — nothing was created.");
        (brief.value.trim() ? start : brief).focus();
        return;
      }
    }
    // Real entry: existing sign-in page; state persisted for return.
    if (navigate) navigate("/sign-in.html");
    else globalThis.location?.assign("/sign-in.html");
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
      result = { status: "references_unresolved", failedUrls: checked.map((r) => r.url) };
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
      setSignedIn(false);
      consentIdentityKey = null;
      consentQuotaState = "checking";
      createController.clearQuota?.();
      announce("Your account changed, so nothing was created. Your idea is kept.");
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
    if (signedIn !== active || (active && displayedKey !== createController.identityKey?.()))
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
    const review = $("lw-note-review");
    review.hidden = !text;
    review.querySelector("p").textContent = text.trim();
    const formNote = $("lw-landing-form-note");
    if (formNote) formNote.hidden = !asksForForm(brief.value + text);
    $("lw-landing-consent-check").checked = false;
    $("lw-landing-consent-continue").disabled = true;
    consentQuotaState = "checking";
    consentFingerprint = briefFingerprint();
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
      try {
        ({ view } = await createController.quota());
      } catch {
        view = {
          known: false,
          state: "unavailable",
          copy: "We couldn't check your remaining allowance. Creating will confirm it first.",
        };
      }
      if (!view || typeof view.copy !== "string" || !view.copy)
        view = {
          known: false,
          state: "unavailable",
          copy: "We couldn't check your remaining allowance. Creating will confirm it first.",
        };
      if (
        request === consentQuotaRequest &&
        $("lw-landing-consent-dialog").open &&
        (consentIdentityKey === null || createController?.identityKey?.() === consentIdentityKey)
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
        createController?.identityKey?.() !== consentIdentityKey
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
  function syncConsentContinue() {
    const checked = $("lw-landing-consent-check").checked;
    $("lw-landing-consent-continue").disabled =
      !checked || consentQuotaState === "checking" || consentQuotaState === "exhausted";
  }
  $("lw-landing-consent-check").addEventListener("change", syncConsentContinue);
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
    if (consentQuotaState === "checking" || consentQuotaState === "exhausted") return;
    if (!$("lw-landing-consent-check").checked) return;
    const consent = $("lw-landing-consent-check").checked;
    if (createController?.settleAccount) {
      closeDlg($("lw-landing-consent-dialog"));
      if (!(await accountReady(consentIdentityKey))) return;
      if (!signedIn) return askToSignIn();
    }
    const unchecked =
      !!createController?.resolveInspiration && inspireRefs.some((r) => r.state !== "ready");
    if (briefFingerprint() !== consentFingerprint || unchecked) {
      if ($("lw-landing-consent-dialog").open) closeDlg($("lw-landing-consent-dialog"));
      announce("Your idea changed before it was sent, so nothing was created. Create again.");
      if (unchecked) focusInspiration();
      return;
    }
    if (consentIdentityKey !== null && createController?.identityKey?.() !== consentIdentityKey) {
      consentIdentityKey = null;
      consentQuotaState = "checking";
      createController?.clearQuota?.();
      closeDlg($("lw-landing-consent-dialog"));
      announce("Your account changed, so nothing was created. Your idea is kept.");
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
      try {
        const r = await createController.create({ consent });
        const mapped = mapCreateOutcome(r, { attemptId });
        applyProgress(mapped.event);
        showProgress();
        if (mapped.classification === "completed") {
          // Dispatched fingerprint, not recomputed (Dot #3).
          createdFingerprint = dispatchedFingerprint;
          lastCompletedResult = r;
          // Create success lands/focuses the editor (ChatGPT gate);
          // finally must not steal focus back to Create. A failed
          // editor open shows the truthful recovery screen (Dot #2).
          await openEditorFromProgress();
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
        applyProgress({ type: "REJECT_UNCONFIRMED", attemptId });
        showProgress();
      } finally {
        for (const t of progressTimers) globalThis.clearTimeout?.(t);
        progressTimers = [];
        creating = false;
        start.removeAttribute("aria-busy");
        sync();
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
    try {
      const r = await generation.create({
        brief: brief.value,
        siteName: $("lw-landing-site-name").value.trim(),
        ...(libraryFeatures.length ? { libraryFeatures: [...libraryFeatures] } : {}),
        references: [...inspireRefs],
        selectedTemplate,
      });
      announce(
        r?.ok
          ? "Your website draft is ready in the editor."
          : "That didn't generate. Your idea is kept.",
        r?.ok ? "" : "error",
      );
    } catch {
      announce("That didn't generate. Your idea is kept.", "error");
    } finally {
      creating = false;
      start.removeAttribute("aria-busy");
      sync();
      start.focus();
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

  // Back/Forward + BFCache/reload: re-read persisted landing state,
  // never re-mount or duplicate listeners.
  const onPageShow = () => {
    // Re-read only: a bare pageshow/popstate must never re-save,
    // or a stale tab would resurrect a cleared/expired brief and
    // every visit would slide the 7-day window forward.
    restore();
    renderGallery($("lw-landing-search").value);
    renderInspire();
    sync(false);
    refreshRetentionNote();
  };
  globalThis.addEventListener?.("pageshow", onPageShow);
  globalThis.addEventListener?.("popstate", onPageShow);
  // Another tab wrote/cleared the saved brief: adopt at once.
  // Injected storage (tests) has no cross-tab events to follow.
  if (!storage && durableStore)
    globalThis.addEventListener?.("storage", (e) => {
      if (e.key !== STATE_KEY) return;
      if (e.storageArea && e.storageArea !== durableStore) return;
      if (e.newValue == null) {
        // Key removed elsewhere (clear/expiry cleanup in an older
        // tab): adopt the empty intent if this tab had known
        // stored state; never wipe a never-saved local brief.
        if (!Number.isFinite(lastKnownSavedAt)) return;
        clearComposer();
        lastKnownSavedAt = null;
        lastKnownRaw = null;
        renderGallery($("lw-landing-search").value);
        renderInspire();
        sync(false);
        announce(
          "Updated in another tab. The saved idea was cleared there, so this tab is cleared too.",
        );
        return;
      }
      const decision = decideStorageEvent({
        lastKnownSavedAt,
        lastKnownRaw,
        stored: parseStoredLandingState(e.newValue, Date.now()),
      });
      if (decision.action !== "ignore") adoptStored(decision);
    });

  restore();
  // Restored manual name must be visible in the collapsed summary,
  // not hidden behind "Optional" after sign-in return (#228).
  $("lw-landing-project-hint").textContent = $("lw-landing-site-name").value || "Optional";
  renderGallery();
  renderInspire();
  sync(false);
  // Derive retention copy from the detected durable/session/none
  // mode even when signed out at mount; setSignedIn only runs for
  // a signed-in mount, so without this the static note can claim
  // 7-day restore in a session-only/blocked-storage browser.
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
      // Explicit Home cancels a pending dashboard return even on the landing page.
      $("homeButton").click();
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
      sync(outcome === "commit");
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
