// Kevin (Muse) #69 section editor — HTTP-contract client adapter,
// 2026-12-26. Synthetic transport only: no real HTTP, Studio wiring,
// push, CI, inference, or activation.
//
// Aligned 2026-12-26 (20:03 ET hook) to Claude's actual draft PR
// #244 head 3957fb36 (base main c3d907b0, default-off), superseding
// the proposal shapes (8096519010) where they differ. Paths are
// relative to /api/projects/{projectId}/:
//   GET  revisions/{r}       -> {projectId, revisionId, revision,
//                            html}; NO draftVersion — the caller
//                            supplies it from the project draft
//                            pointer via load(id, {draftVersion})
//   POST draft/section-preview {baseRevisionId, sectionId, changes}
//                            -> {revision, html} candidate (unsaved);
//                            400 invalid_edit (with codes),
//                            409 not_structured
//   POST draft/section       {operationId, baseRevisionId,
//                            draftVersion, sectionId, changes}
//                            -> {revisionId, draftVersion: base+1};
//                            replay of operationId returns the same
//                            receipt; stale -> 409 conflict;
//                            lost ack resolved via operations endpoint
//   POST draft/undo          {operationId, revisionId, draftVersion}
//                            -> {revisionId: parent,
//                            draftVersion: base+1}; #244 does NOT yet
//                            emit nothing_to_undo (Dot 8108104127 asked
//                            Claude to confirm vs #69 8102759500), but
//                            Dot requires stale vs nothing-to-undo to
//                            stay
//                            DISTINCT visible outcomes, so this adapter
//                            keys off a machine-readable code
//                            (nothing_to_undo vs conflict). A bare 409
//                            with no code on undo is surfaced as
//                            ambiguous, never mislabelled as either.
//   GET  draft/operations/:id lost-ack lookup, APPLY only (#244 doc):
//                            200 {status:"recorded",revisionId,
//                            draftVersion} or 200
//                            {status:"not_recorded"} (verified in
//                            src/workspace/http.mjs on #244 head
//                            79d4ebb). Undo/first-Save lost ack
//                            replays the SAME write body/operationId
//                            for its stored receipt — the operations
//                            lookup never proves those did not land.
//   POST draft/redo          {operationId, revisionId, draftVersion,
//                            targetRevisionId} -> {revisionId: NEW
//                            head copying the undone revision,
//                            draftVersion: base+1}; 409
//                            nothing_to_redo vs 409 conflict are
//                            distinct. Stored server-side as an
//                            apply, so a lost ack is resolved via
//                            the operations Check, never blind replay.
//   GET  history             -> {projectId, revisionId,
//                            draftVersion, revisions:[...]} current
//                            draft pointer. Conflict bodies are bare
//                            {error:"conflict"} on #244/successor
//                            ee8ba5b (no current-state fields), so
//                            reload/review reads the pointer here
//                            instead of waiting on Claude to add
//                            fields to the 409 body.
//   Undo nothing_to_undo: successor ee8ba5b (unpushed, ChatGPT
//   8110034479 accepted for local integration) emits distinct
//   409 {error:"nothing_to_undo"} vs stale {error:"conflict"}.
//
// The transport
// is injected: async ({method, path, body}) -> {status, body};
// throwing means the outcome is unknown (network), which for writes
// is never treated as failure or success without an operations check.
//
// Rules carried from the fixture editor (section-editor.mjs):
// Applied/Undone are shown only from a validated receipt
// (draftVersion exactly base+1); typed edits survive invalid,
// conflict, not_structured, and reload/review; cancel makes no call;
// retry after a lost ack reuses the same operationId.

export const DEFAULT_PATHS = {
  revision: (revisionId) => `revisions/${encodeURIComponent(revisionId)}`,
  sectionPreview: "draft/section-preview",
  draftSection: "draft/section",
  sectionAddPreview: "draft/section-add-preview",
  draftSectionAdd: "draft/section-add",
  draftUndo: "draft/undo",
  draftRedo: "draft/redo",
  draft: "draft", // first Save of a section revision (Claude #69 8108288728)
  operation: (operationId) => `draft/operations/${encodeURIComponent(operationId)}`,
  history: "history", // current draft pointer for bare-conflict reload
};

const codeOf = (body) => {
  if (!body || typeof body !== "object") return null;
  // #244 invalid edits: {error:"invalid_edit", code:<specific>} — the
  // specific code is the useful one; never collapse it to the family.
  if (body.error === "invalid_edit" && typeof body.code === "string") return body.code;
  const raw = body.error ?? body.code ?? body.reason ?? null;
  if (raw && typeof raw === "object") return raw.code ?? null;
  return raw;
};
const fieldOf = (body) =>
  body?.field ?? (body?.error && typeof body.error === "object" ? body.error.field : null) ?? null;

// Normalise a GET-revision body. The proposal does not pin the shape,
// so accept {revisionId, draftVersion, manifest|revision|sections,
// html} and report what was actually present; never fabricate ids.
function normalizeRevision(body) {
  if (!body || typeof body !== "object") return null;
  const rev = body.revision && typeof body.revision === "object" ? body.revision : null;
  const manifest =
    body.manifest ??
    (rev && Array.isArray(rev.sections) ? rev : null) ??
    (Array.isArray(body.sections) ? { sections: body.sections } : null);
  return {
    // Bare pointer only: a manifest id "rev-<uuid>" is never adopted
    // as the revisionId (Dot 8123472822/8125084474).
    revisionId:
      (typeof body.revisionId === "string" && body.revisionId ? body.revisionId : null) ??
      (typeof rev?.revisionId === "string" && rev.revisionId ? rev.revisionId : null) ??
      (typeof rev?.id === "string" && /^rev-[0-9a-f-]{36}$/i.test(rev.id)
        ? rev.id.slice(4)
        : rev?.id) ??
      (typeof body.revision === "string" ? body.revision : null),
    draftVersion:
      Number.isInteger(body.draftVersion) && body.draftVersion >= 0
        ? body.draftVersion
        : Number.isInteger(rev?.draftVersion) && rev.draftVersion >= 0
          ? rev.draftVersion
          : null,
    manifest,
    html:
      typeof body.html === "string" ? body.html : typeof rev?.html === "string" ? rev.html : null,
    structured: body.structured ?? rev?.structured ?? (manifest ? true : null),
  };
}

// #244 http.mjs: 503 capacity_unavailable is a definitive refusal
// (nothing recorded), unlike 503 outcome_unconfirmed. 401
// session_ended / 409 session_changed / 403 forbidden are sign-in
// state, never a content conflict offering reload-and-reapply.
const isDefinitiveRefusal = (res) =>
  (res.status === 503 && codeOf(res.body) === "capacity_unavailable") ||
  res.status === 401 ||
  res.status === 403 ||
  (res.status === 409 && codeOf(res.body) === "session_changed");

// A manifest the client cannot address unambiguously (duplicate,
// missing or non-string section ids, non-object sections/fields)
// must fail closed as unsupported with the page kept visible —
// never render duplicate controls or preview against the wrong
// section. Server remains validation authority; this is addressing.
export const validSections = (sections) =>
  Array.isArray(sections) &&
  sections.length > 0 &&
  sections.every(
    (s) =>
      s &&
      typeof s === "object" &&
      !Array.isArray(s) &&
      typeof s.id === "string" &&
      s.id &&
      (s.fields == null || (typeof s.fields === "object" && !Array.isArray(s.fields))),
  ) &&
  new Set(sections.map((s) => s.id)).size === sections.length;

export const isDefinitiveTransportRefusal = (err) =>
  err?.code === "section_transport_refused" || err?.definitive === true;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unwrapReceipt = (body) =>
  body?.receipt ?? body?.operation?.receipt ?? body?.operation ?? body ?? null;

// A receipt is trusted only if it names a revision and advances the
// draft by exactly one version from the base the write was sent
// against. Anything else is outcome-unknown, not Applied.
function validateReceipt(body, pending) {
  const r = unwrapReceipt(body);
  if (!r || typeof r !== "object") return { ok: false, reason: "empty-receipt" };
  const revisionId =
    r.revisionId ??
    (typeof r.parent === "string" ? r.parent : (r.parent?.revisionId ?? r.parent?.id)) ??
    null;
  if (!revisionId || typeof revisionId !== "string")
    return { ok: false, reason: "receipt-missing-revisionId" };
  if (r.draftVersion !== pending.baseDraftVersion + 1)
    return { ok: false, reason: "receipt-draftVersion-not-base-plus-1" };
  if (r.operationId != null && r.operationId !== pending.operationId)
    return { ok: false, reason: "receipt-operationId-mismatch" };
  return {
    ok: true,
    receipt: {
      operationId: pending.operationId,
      revisionId,
      // #244 undo receipt is {revisionId: parent, draftVersion} with
      // no separate parent field.
      parentRevisionId:
        pending.kind === "undo"
          ? revisionId
          : pending.kind === "redo"
            ? pending.baseRevisionId
            : typeof r.parent === "string"
              ? r.parent
              : (r.parent?.revisionId ?? r.parent?.id ?? null),
      draftVersion: r.draftVersion,
    },
  };
}

export function createSectionApiAdapter({ transport, idFactory, paths = DEFAULT_PATHS } = {}) {
  if (typeof transport !== "function") throw new TypeError("transport function required");
  // #244 requires operationId to be a revision UUID; the fixture
  // op-N counter would be invalid_request on the real routes.
  const nextId = idFactory ?? (() => globalThis.crypto.randomUUID());

  const session = {
    // browsing | editing | previewing | applying | applied | conflict |
    // reviewing | invalid | unsupported | outcome-unknown | undone |
    // nothing-to-undo | undo-refused | redone | nothing-to-redo |
    // redo-refused | failed
    state: "browsing",
    base: null, // {revisionId, draftVersion, manifest, html, structured}
    selectedId: null,
    draftChanges: null, // typed edit; preserved across every failure
    candidate: null, // {revision, html} preview only, labelled unsaved
    receipt: null,
    appliedChanges: null,
    message: null,
    errorCode: null,
    errorField: null,
    conflictInfo: null, // {currentRevisionId, currentDraftVersion}
    pending: null, // {kind, operationId, baseRevisionId, baseDraftVersion, returnState}
    pendingAdd: null, // {kind, sectionId} previewed Components add (#281)
    reopenVerified: false,
    // Session-only redo stack (undone revision ids, top last). The
    // server fold is authoritative; this only names the target.
    // Cleared by any ordinary write, load/open, sign-out/teardown.
    redoStack: [],
    historyEntries: null, // [{revisionId, createdAt, isCurrent}] generic
    _historyBusy: false,
    _epoch: 0, // bumped on base/selection change; stale previews die
    _writeBusy: false, // single-flight for preview/undo/first-save
    _previewInFlight: false,

    async _call(method, path, body) {
      const res = await transport(body === undefined ? { method, path } : { method, path, body });
      // Malformed transport result is not a definitive answer: writes
      // must stay outcome-unknown, never fall through to "failed".
      if (!res || typeof res !== "object" || !Number.isInteger(res.status))
        throw new Error("section transport: malformed result");
      return res;
    },
    // Operation IDs must be canonical UUIDs (#244); a broken/throwing
    // factory fails closed BEFORE dispatch, never as a server refusal.
    _mintOperationId() {
      try {
        const id = nextId();
        return typeof id === "string" && UUID_RE.test(id) ? id : null;
      } catch {
        return null;
      }
    },

    // GET revision (read-only). With an id this is the exact reopen;
    // a returned id that differs is a failure, never silently adopted.
    async load(revisionId, { draftVersion } = {}) {
      if (this._writeBusy) return this.state;
      const epoch = ++this._epoch;
      let res;
      try {
        res = await this._call("GET", paths.revision(revisionId));
      } catch {
        if (epoch !== this._epoch) return this.state;
        this.state = "failed";
        this.message = "We couldn't load this site. Nothing was changed — try again.";
        return this.state;
      }
      if (epoch !== this._epoch) return this.state; // superseded: touch nothing
      if (res.status === 409 && codeOf(res.body) === "not_structured")
        return this._unsupported(false, true); // never keep a prior site's base
      if (res.status !== 200) {
        this.state = "failed";
        this.errorCode = codeOf(res.body);
        this.message = "We couldn't load this site. Nothing was changed — try again.";
        return this.state;
      }
      const rev = normalizeRevision(res.body);
      if (rev && !Number.isInteger(rev.draftVersion) && Number.isInteger(draftVersion))
        rev.draftVersion = draftVersion;
      if (!rev?.revisionId) {
        this.state = "failed";
        this.errorCode = "bad_revision_response";
        this.message = "The site data we received was incomplete, so editing is paused.";
        return this.state;
      }
      if (revisionId && rev.revisionId !== revisionId) {
        this.state = "failed";
        this.errorCode = "revision_mismatch";
        this.message =
          "The version that came back isn't the one we asked for, so we didn't open it.";
        return this.state; // base untouched
      }
      this.base = rev;
      this.redoStack = []; // session-only: reload has no redo target
      this.historyEntries = null;
      // A fresh base invalidates any prior write intent: a stale
      // pending operationId must never be reused against a new
      // base/section, and a stale candidate is not this site's preview.
      this.pending = null;
      this.pendingAdd = null;
      this.candidate = null;
      this.draftChanges = null;
      if (this.receipt?.revisionId !== rev.revisionId) this.receipt = null;
      this.conflictInfo = null;
      this.reopenVerified = Boolean(revisionId);
      if (!rev.manifest || rev.structured === false || !validSections(rev.manifest.sections))
        return this._unsupported(true);
      this._ensureSelection();
      this.state = "browsing";
      this.message = null;
      this.errorCode = null;
      return this.state;
    },

    // Exact reopen of a named revision (e.g. the receipt's).
    async reopen(revisionId) {
      const kept = this.draftChanges;
      const state = await this.load(revisionId);
      this.draftChanges = kept;
      return state;
    },

    // Structured Create result (Claude #69 8108288728): caller POSTs
    // /api/generate {prompt, structured:true} (outside the project
    // base path); a completed body is {status:"completed", html,
    // revision:{id:"draft", sectionContractVersion:1, sections}}.
    // This is UNSAVED until firstSave() receipts it — never Saved here.
    // Switch off returns invalid_input before any charge: surface as
    // unsupported, not as a generated site.
    acceptGenerated(body) {
      if (this._writeBusy) return this.state;
      this._epoch++;
      const rev = body?.revision;
      // Plain-HTML Create (switch off / legacy): keep the generated
      // page visible and editable by the whole-page path; section
      // controls stay honestly unsupported, nothing is discarded.
      if (
        body?.status === "completed" &&
        typeof body?.html === "string" &&
        body.html &&
        (!rev ||
          !validSections(rev.sections) ||
          (rev.sectionContractVersion != null && rev.sectionContractVersion !== 1))
      ) {
        this.base = {
          revisionId: null,
          draftVersion: null,
          html: body.html,
          structured: false,
          manifest: null,
        };
        this.selectedId = null;
        this.draftChanges = null;
        this.candidate = null;
        this.receipt = null;
        this.pending = null;
        this.redoStack = [];
        this.historyEntries = null;
        this.reopenVerified = false;
        return this._unsupported(true);
      }
      if (
        body?.status !== "completed" ||
        typeof body?.html !== "string" ||
        !body.html ||
        !rev ||
        !Array.isArray(rev.sections) ||
        !rev.sections.length
      ) {
        const code = codeOf(body);
        this.state = code === "invalid_input" ? "unsupported" : "failed";
        this.errorCode = code ?? "bad_generate_response";
        this.message =
          code === "invalid_input"
            ? "Section editing isn't available for this site yet. Nothing was created or charged for section editing."
            : "Generation didn't return a usable website. Nothing was saved.";
        return this.state;
      }
      this.base = {
        revisionId: "draft",
        draftVersion: 0,
        html: body.html,
        structured: true,
        manifest: {
          sectionContractVersion: rev.sectionContractVersion ?? 1,
          sections: rev.sections,
        },
      };
      this.selectedId = null;
      this.draftChanges = null;
      this.pendingAdd = null;
      this.candidate = null;
      this.redoStack = [];
      this.historyEntries = null;
      this._ensureSelection(); // hidden behind the unsaved gate until firstSave
      this.receipt = null;
      this.pending = null;
      this.reopenVerified = false;
      this.state = "browsing";
      this.message = null;
      this.errorCode = null;
      return this.state;
    },

    // First Save (Claude #244 8108363165 table): POST draft
    // {operationId, baseRevisionId:null, draftVersion:0,
    //  revision:{sectionContractVersion, sections}} -> {revisionId,
    // draftVersion:1}. Save the revision, not rendered HTML. A lost
    // ack keeps the same operationId for the retry; a definitive
    // rejection preserves the generated base for correction.
    async firstSave() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._firstSaveInner();
      } finally {
        this._writeBusy = false;
      }
    },
    async _firstSaveInner() {
      if (this.base?.revisionId !== "draft" || !this.base.manifest) return this.state;
      if (!this.pending || this.pending.kind !== "first-save") {
        const operationId = this._mintOperationId();
        if (!operationId) {
          this.message =
            "Saving couldn't start on this device. Your website is still here — try Save again.";
          return this.state;
        }
        this.pending = {
          kind: "first-save",
          operationId,
          baseRevisionId: null,
          baseDraftVersion: 0,
          returnState: "browsing",
        };
      }
      const pending = this.pending;
      pending.replay = {
        path: paths.draft,
        body: {
          operationId: pending.operationId,
          baseRevisionId: null,
          draftVersion: 0,
          revision: {
            sectionContractVersion: this.base.manifest.sectionContractVersion ?? 1,
            sections: this.base.manifest.sections,
          },
        },
      };
      let res;
      try {
        res = await this._call("POST", pending.replay.path, pending.replay.body);
      } catch (err) {
        if (isDefinitiveTransportRefusal(err)) {
          this.message =
            "Your sign-in needs checking before saving. Nothing was sent — sign in again, then Save.";
          return this.state; // zero dispatch proven; same operationId retry is safe
        }
        return this._outcomeUnknown();
      }
      if (res.status >= 500 && !isDefinitiveRefusal(res)) return this._outcomeUnknown();
      if (res.status === 200 || res.status === 201) {
        const v = validateReceipt(res.body, pending);
        if (!v.ok) return this._outcomeUnknown(v.reason);
        this.receipt = v.receipt;
        this.pending = null;
        this.redoStack = [];
        this.base = { ...this.base, revisionId: v.receipt.revisionId, draftVersion: 1 };
        this._ensureSelection();
        this.state = "browsing";
        this.message = null;
        this.errorCode = null;
        return this.state;
      }
      this.pending = null;
      if (isDefinitiveRefusal(res)) return this._writeFailure(res, "first-save");
      this.state = "failed";
      this.errorCode = codeOf(res.body);
      this.message = "Your website couldn't be saved yet. It's still here — try Save again.";
      return this.state;
    },

    // Reopen from the project read (Claude #69 8108288728 point 3):
    // a section revision arrives as {id:"rev-…", sectionContractVersion,
    // sections} with NO html. Never open it html-less and never reject
    // it as lost work: fetch GET revisions/{r} for the exact html and
    // verify the id matches before adopting it as the base.
    async openProjectRevision(projectRead, { draftVersion, revisionId } = {}) {
      if (this._writeBusy) return this.state;
      this._epoch++;
      const rev =
        projectRead?.revision && typeof projectRead.revision === "object"
          ? projectRead.revision
          : projectRead;
      // Actual project revision pointer, never the manifest id:
      // explicit pointer, else projectRead.revisionId, else strip
      // the "rev-" manifest prefix. Mismatch fails closed, no call.
      const pointer =
        revisionId ??
        projectRead?.revisionId ??
        (typeof rev?.id === "string" && /^rev-[0-9a-f-]{36}$/i.test(rev.id)
          ? rev.id.slice(4)
          : (rev?.id ?? null));
      // Plain-HTML project read: exact html, no sections -> fallback.
      if (
        !Array.isArray(rev?.sections) &&
        typeof projectRead?.html === "string" &&
        projectRead.html
      ) {
        const dv0 = Number.isInteger(draftVersion)
          ? draftVersion
          : Number.isInteger(projectRead?.draftVersion)
            ? projectRead.draftVersion
            : null;
        this.base = {
          revisionId: projectRead?.revisionId ?? rev?.id ?? null,
          draftVersion: dv0,
          html: projectRead.html,
          structured: false,
          manifest: null,
        };
        this.selectedId = null;
        this.candidate = null;
        this.pending = null;
        this.draftChanges = null;
        this.receipt = null;
        this.redoStack = [];
        this.historyEntries = null;
        this.reopenVerified = true;
        return this._unsupported(true);
      }
      if (
        !pointer ||
        (rev?.id && rev.id !== pointer && rev.id !== `rev-${pointer}`) ||
        !Array.isArray(rev?.sections)
      ) {
        this.state = "failed";
        this.errorCode = "bad_revision_response";
        this.message = "The site data we received was incomplete, so editing is paused.";
        return this.state;
      }
      const dv = Number.isInteger(draftVersion)
        ? draftVersion
        : Number.isInteger(projectRead?.draftVersion)
          ? projectRead.draftVersion
          : null;
      if (typeof projectRead?.html === "string" && projectRead.html) {
        if (
          !validSections(rev.sections) ||
          (rev.sectionContractVersion != null && rev.sectionContractVersion !== 1)
        ) {
          this.base = {
            revisionId: pointer,
            draftVersion: dv,
            html: projectRead.html,
            structured: false,
            manifest: null,
          };
          this.selectedId = null;
          this.candidate = null;
          this.pending = null;
          this.draftChanges = null;
          this.receipt = null;
          this.reopenVerified = true;
          return this._unsupported(true);
        }
        this.base = {
          revisionId: pointer,
          draftVersion: dv,
          html: projectRead.html,
          structured: true,
          manifest: {
            sectionContractVersion: rev.sectionContractVersion ?? 1,
            sections: rev.sections,
          },
        };
        this.pending = null;
        this.candidate = null;
        this.draftChanges = null;
        if (this.receipt?.revisionId !== pointer) this.receipt = null;
        this.reopenVerified = true;
        this._ensureSelection();
        this.state = "browsing";
        this.message = null;
        this.errorCode = null;
        return this.state;
      }
      return this.load(pointer, { draftVersion: dv ?? undefined });
    },

    select(sectionId) {
      if (this._writeBusy) return this.state;
      if (this.state === "unsupported" || !this.base?.manifest) return this.state;
      // Switching mid-preview/unknown/conflict would silently drop
      // the candidate or typed edit (#180 guard, all entry points).
      if (
        [
          "previewing",
          "applying",
          "outcome-unknown",
          "conflict",
          "undo-refused",
          "redo-refused",
        ].includes(this.state)
      )
        return this.state;
      // Typed-but-unapplied work is never silently cleared by a switch
      // at ANY entry point (dropdown, list, tap, direct call); the
      // shell offers explicit discard (cancel) first.
      if (
        sectionId !== this.selectedId &&
        this.draftChanges &&
        ["editing", "invalid", "reviewing", "failed"].includes(this.state)
      )
        return this.state;
      if (!this.base.manifest.sections.some((s) => s.id === sectionId)) {
        this.state = "invalid";
        this.errorCode = "unknown_section";
        this.message = "That section no longer exists. Pick a section from the list.";
        return this.state;
      }
      this._epoch++;
      this.selectedId = sectionId;
      this.pending = null; // intent was for the previous section/base
      this.draftChanges = null;
      this.candidate = null;
      this.state = "editing";
      this.message = null;
      return this.state;
    },

    // POST section-preview. Server is the validation authority
    // (400 invalid_edit codes); the candidate is unsaved and the
    // base revision is never mutated by a preview.
    async preview(changes) {
      if (!this.base || !this.selectedId) return this.state;
      // No preview against an unsaved draft, during a write/unknown/
      // conflict, or concurrently: a late candidate must never be
      // labelled as the preview of different text/base/section.
      if (
        this._writeBusy ||
        this.base.revisionId === "draft" ||
        ![
          "browsing",
          "editing",
          "invalid",
          "applied",
          "undone",
          "redone",
          "nothing-to-undo",
          "nothing-to-redo",
          "reviewing",
          "failed",
        ].includes(this.state)
      )
        return this.state;
      if (
        !changes ||
        typeof changes !== "object" ||
        Array.isArray(changes) ||
        !Object.keys(changes).length ||
        Object.values(changes).some((v) => typeof v !== "string")
      ) {
        this.state = "invalid";
        this.errorCode = "invalid_edit";
        this.message = "That change can't be applied. Your text is still here to fix.";
        return this.state; // zero dispatch
      }
      if (Object.values(changes).some((v) => !v.trim())) {
        this.draftChanges = { ...changes };
        this.state = "invalid";
        this.errorCode = "empty_field";
        this.message = "That text can't be empty. Your text is still here to fix.";
        return this.state; // zero dispatch; server stays authority for the rest
      }
      // A new preview is a new intent: a retained apply operationId
      // (zero-dispatch refusal) must never be replayed with new text.
      if (this.pending?.kind === "apply") this.pending = null;
      this.pendingAdd = null; // an edit preview supersedes any add intent
      this.draftChanges = { ...changes }; // kept visible on every outcome
      const epoch = ++this._epoch;
      const baseRevisionId = this.base.revisionId,
        sectionId = this.selectedId;
      this._writeBusy = true;
      this._previewInFlight = true;
      let res;
      try {
        res = await this._call("POST", paths.sectionPreview, {
          baseRevisionId,
          sectionId,
          changes: this.draftChanges,
        });
      } catch {
        this._writeBusy = false;
        this._previewInFlight = false;
        if (epoch !== this._epoch) return this.state;
        this.candidate = null;
        this.state = "editing";
        this.message = "Preview couldn't load. Your text is still here — try again.";
        return this.state;
      }
      this._writeBusy = false;
      this._previewInFlight = false;
      if (epoch !== this._epoch) return this.state; // stale preview dropped
      if (res.status === 200) {
        const { revision, html } = res.body ?? {};
        const candSections = revision?.sections;
        const candidateMismatch =
          !Array.isArray(candSections) ||
          !validSections(candSections) ||
          !candSections.some(
            (s) =>
              s.id === sectionId &&
              Object.entries(this.draftChanges).every(([k, v]) => s.fields?.[k] === v),
          );
        if (revision == null || typeof html !== "string" || !html || candidateMismatch) {
          this.candidate = null;
          this.state = "editing";
          this.errorCode = "bad_preview_response";
          this.message = "Preview came back incomplete. Your text is still here — try again.";
          return this.state;
        }
        this.candidate = { revision, html };
        this.state = "previewing"; // labelled unsaved; nothing written
        this.message = null;
        this.errorCode = null;
        return this.state;
      }
      return this._writeFailure(res, "preview");
    },

    // #281 Components: preview adding a section of `kind`. Same
    // honesty rules as edit preview: nothing is written, typed work
    // blocks the switch, and the candidate must contain exactly one
    // new section of the requested kind.
    async previewAdd(kind) {
      if (!this.base || this._writeBusy || this.base.revisionId === "draft") return this.state;
      if (this.draftChanges || this.state === "previewing") {
        this.message = "Finish or cancel your current change before adding a section.";
        return this.state;
      }
      if (!["services", "menu", "about", "gallery", "contact"].includes(kind)) {
        this.state = "invalid";
        this.errorCode = "invalid_kind";
        this.message = "That section type can't be added.";
        return this.state;
      }
      const epoch = ++this._epoch;
      const baseRevisionId = this.base.revisionId;
      const before = new Set((this.base.manifest?.sections ?? []).map((s) => s.id));
      this._writeBusy = true;
      this._previewInFlight = true;
      let res;
      try {
        res = await this._call("POST", paths.sectionAddPreview, { baseRevisionId, kind });
      } catch {
        this._writeBusy = false;
        this._previewInFlight = false;
        if (epoch !== this._epoch) return this.state;
        this.candidate = null;
        this.state = "browsing";
        this.message = "Preview couldn't load. Nothing was added — try again.";
        return this.state;
      }
      this._writeBusy = false;
      this._previewInFlight = false;
      if (epoch !== this._epoch) return this.state;
      if (res.status === 200) {
        const { revision, html, sectionId } = res.body ?? {};
        const sections = revision?.sections;
        const added = Array.isArray(sections) ? sections.filter((s) => !before.has(s.id)) : [];
        if (
          typeof html !== "string" ||
          !html ||
          !validSections(sections) ||
          added.length !== 1 ||
          added[0].id !== sectionId ||
          added[0].kind !== kind
        ) {
          this.candidate = null;
          this.state = "browsing";
          this.errorCode = "bad_preview_response";
          this.message = "Preview came back incomplete. Nothing was added — try again.";
          return this.state;
        }
        this.candidate = { revision, html };
        this.pendingAdd = { kind, sectionId };
        this.state = "previewing";
        this.message = null;
        this.errorCode = null;
        return this.state;
      }
      return this._writeFailure(res, "preview");
    },

    async applyAdd() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        if (this.state !== "previewing" || !this.candidate || !this.pendingAdd) return this.state;
        if (!Number.isInteger(this.base?.draftVersion)) {
          this.message =
            "We don't know the current draft version, so adding is paused. Reload the site first.";
          return this.state;
        }
        if (
          this.pending?.kind === "apply-add" &&
          (this.pending.baseRevisionId !== this.base.revisionId ||
            this.pending.addKind !== this.pendingAdd.kind)
        )
          this.pending = null;
        if (!this.pending || this.pending.kind !== "apply-add") {
          const operationId = this._mintOperationId();
          if (!operationId) {
            this.message = "Adding couldn't start on this device. Your preview is still here.";
            return this.state;
          }
          this.pending = {
            kind: "apply-add",
            operationId,
            baseRevisionId: this.base.revisionId,
            baseDraftVersion: this.base.draftVersion,
            returnState: "previewing",
            addKind: this.pendingAdd.kind,
            sectionId: this.pendingAdd.sectionId,
          };
        }
        const pending = this.pending;
        this.state = "applying";
        let res;
        try {
          res = await this._call("POST", paths.draftSectionAdd, {
            operationId: pending.operationId,
            baseRevisionId: pending.baseRevisionId,
            draftVersion: pending.baseDraftVersion,
            kind: pending.addKind,
          });
        } catch (err) {
          if (isDefinitiveTransportRefusal(err)) {
            this.state = "previewing";
            this.message =
              "Your sign-in needs checking before adding. Nothing was sent — sign in again, then Apply.";
            return this.state;
          }
          return this._outcomeUnknown();
        }
        if (res.status >= 500 && !isDefinitiveRefusal(res)) return this._outcomeUnknown();
        if (res.status === 200 || res.status === 201) {
          const v = validateReceipt(res.body, pending);
          if (!v.ok || res.body.sectionId !== pending.sectionId)
            return this._outcomeUnknown(v.reason);
          const settled = await this._settleReceipt(v.receipt, "applied");
          this.selectedId = pending.sectionId;
          this.pendingAdd = null;
          return settled;
        }
        this.pending = null;
        return this._writeFailure(res, "apply");
      } finally {
        this._writeBusy = false;
      }
    },

    // Cancel makes NO transport call and drops only the candidate;
    // the saved draft is byte-identical because nothing was written.
    cancel() {
      if (
        !this._previewInFlight &&
        !["previewing", "editing", "invalid", "reviewing", "failed"].includes(this.state)
      )
        return this.state; // never disturb an in-flight write's epoch
      this._epoch++; // in-flight preview must not resurrect candidate
      this.pending = null; // cancelled intent never replays its operationId
      this.pendingAdd = null; // a cancelled add must not route a later Apply
      this.draftChanges = null;
      this.candidate = null;
      this.errorCode = null;
      this.message = null;
      this.state = this.selectedId ? "editing" : "browsing";
      return this.state;
    },

    // POST draft/section. Only from a preview; a retry after a
    // confirmed-not-landed lost ack reuses the same operationId, so
    // a write that did land replays its receipt instead of duplicating.
    async apply() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._applyInner();
      } finally {
        this._writeBusy = false;
      }
    },
    async _applyInner() {
      if (this.state !== "previewing" || !this.candidate) return this.state;
      if (!Number.isInteger(this.base?.draftVersion)) {
        this.message =
          "We don't know the current draft version, so applying is paused. Reload the site first — your text is still here.";
        return this.state;
      }
      if (
        this.pending?.kind === "apply" &&
        (this.pending.baseRevisionId !== this.base.revisionId ||
          this.pending.sectionId !== this.selectedId ||
          JSON.stringify(this.pending.changes) !== JSON.stringify(this.draftChanges))
      )
        this.pending = null; // stale intent: fresh id for this exact edit
      if (!this.pending || this.pending.kind !== "apply") {
        const operationId = this._mintOperationId();
        if (!operationId) {
          this.message =
            "Applying couldn't start on this device. Your preview is still here — try again.";
          return this.state;
        }
        this.pending = {
          kind: "apply",
          operationId,
          baseRevisionId: this.base.revisionId,
          baseDraftVersion: this.base.draftVersion,
          returnState: "previewing",
          sectionId: this.selectedId,
          changes: { ...this.draftChanges },
        };
      }
      const pending = this.pending;
      this.state = "applying";
      let res;
      try {
        res = await this._call("POST", paths.draftSection, {
          operationId: pending.operationId,
          baseRevisionId: pending.baseRevisionId,
          draftVersion: pending.baseDraftVersion,
          sectionId: this.selectedId,
          changes: this.draftChanges,
        });
      } catch (err) {
        if (isDefinitiveTransportRefusal(err)) {
          this.state = "previewing";
          this.message =
            "Your sign-in needs checking before applying. Nothing was sent — sign in again, then Apply.";
          return this.state;
        }
        return this._outcomeUnknown();
      }
      if (res.status >= 500 && !isDefinitiveRefusal(res)) return this._outcomeUnknown();
      if (res.status === 200 || res.status === 201) {
        const v = validateReceipt(res.body, pending);
        if (!v.ok) return this._outcomeUnknown(v.reason);
        return this._settleReceipt(v.receipt, "applied");
      }
      this.pending = null; // definitively rejected; reapply gets a fresh id
      return this._writeFailure(res, "apply");
    },

    // POST draft/undo. nothing_to_undo and stale conflict are
    // distinct visible outcomes (Dot); a code-less 409 is ambiguous.
    async undo() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._undoInner();
      } finally {
        this._writeBusy = false;
      }
    },
    async _undoInner() {
      if (
        !this.base?.revisionId ||
        this.base.revisionId === "draft" ||
        !["browsing", "applied", "undone", "redone", "nothing-to-redo"].includes(this.state) ||
        this.draftChanges
      )
        return this.state; // no undo against unsaved/failed/typed state
      if (!Number.isInteger(this.base.draftVersion)) {
        this.message =
          "We don't know the current draft version, so undo is paused. Reload the site first.";
        return this.state;
      }
      if (
        this.pending?.kind === "undo" &&
        (this.pending.baseRevisionId !== this.base.revisionId ||
          this.pending.baseDraftVersion !== this.base.draftVersion)
      )
        this.pending = null;
      if (!this.pending || this.pending.kind !== "undo") {
        const operationId = this._mintOperationId();
        if (!operationId) {
          this.message = "Undo couldn't start on this device. Nothing was changed — try again.";
          return this.state;
        }
        this.pending = {
          kind: "undo",
          operationId,
          baseRevisionId: this.base.revisionId,
          baseDraftVersion: this.base.draftVersion,
          returnState: this.state,
        };
      }
      const pending = this.pending;
      pending.replay = {
        path: paths.draftUndo,
        body: {
          operationId: pending.operationId,
          revisionId: pending.baseRevisionId,
          draftVersion: pending.baseDraftVersion,
        },
      };
      let res;
      try {
        res = await this._call("POST", pending.replay.path, pending.replay.body);
      } catch (err) {
        if (isDefinitiveTransportRefusal(err)) {
          this.message =
            "Your sign-in needs checking before undo. Nothing was sent — sign in again, then Undo.";
          return this.state;
        }
        return this._outcomeUnknown();
      }
      if (res.status >= 500 && !isDefinitiveRefusal(res)) return this._outcomeUnknown();
      if (res.status === 200 || res.status === 201) {
        const v = validateReceipt(res.body, pending);
        if (!v.ok) return this._outcomeUnknown(v.reason);
        return this._settleReceipt(v.receipt, "undone");
      }
      const code = codeOf(res.body);
      this.pending = null;
      if (res.status === 409 && code === "nothing_to_undo") {
        this.state = "nothing-to-undo";
        this.errorCode = code;
        this._ensureSelection();
        this.message = "There's nothing to undo yet.";
        return this.state;
      }
      if (res.status === 409 && !code) {
        // Claude's shape as relayed cannot distinguish stale from
        // nothing-to-undo; do not guess which one the user hit.
        this.state = "undo-refused";
        this.errorCode = "undo_conflict_ambiguous";
        this.message =
          "Undo was refused, but the server didn't say whether the site changed or there's nothing to undo. Reload the latest version to check.";
        return this.state;
      }
      return this._writeFailure(res, "undo");
    },

    // Redo availability: session stack top + clean, settled state.
    // Dirty typed work blocks Redo (never silently dropped); the
    // server fold remains authoritative and can still refuse.
    get redoTargetRevisionId() {
      return this.redoStack.length ? this.redoStack[this.redoStack.length - 1] : null;
    },
    canRedo() {
      return Boolean(
        this.redoTargetRevisionId &&
          this.base?.revisionId &&
          this.base.revisionId !== "draft" &&
          Number.isInteger(this.base.draftVersion) &&
          !this.draftChanges &&
          !this._writeBusy &&
          ["browsing", "applied", "undone", "redone"].includes(this.state),
      );
    },
    // Sign-out / teardown / project switch: destroy redo + history.
    dispose() {
      this.redoStack = [];
      this.historyEntries = null;
      this.pending = null;
      this.candidate = null;
    },

    // POST draft/redo. nothing_to_redo and stale conflict are
    // distinct visible outcomes; a code-less 409 is ambiguous.
    // Redone shows only from a validated receipt naming a NEW head.
    async redo() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._redoInner();
      } finally {
        this._writeBusy = false;
      }
    },
    async _redoInner() {
      if (
        !this.base?.revisionId ||
        this.base.revisionId === "draft" ||
        !["browsing", "applied", "undone", "redone", "nothing-to-redo"].includes(this.state)
      )
        return this.state;
      if (this.draftChanges) {
        this.message = "You have unsaved changes. Save or discard them before redoing.";
        return this.state; // dirty blocks; zero dispatch, stack kept
      }
      if (!Number.isInteger(this.base.draftVersion)) {
        this.message =
          "We don't know the current draft version, so redo is paused. Reload the site first.";
        return this.state;
      }
      const targetRevisionId = this.redoTargetRevisionId;
      if (!targetRevisionId) {
        this.state = "nothing-to-redo";
        this.errorCode = "nothing_to_redo";
        this.message = "Nothing to redo.";
        return this.state; // zero dispatch
      }
      if (
        this.pending?.kind === "redo" &&
        (this.pending.baseRevisionId !== this.base.revisionId ||
          this.pending.baseDraftVersion !== this.base.draftVersion ||
          this.pending.targetRevisionId !== targetRevisionId)
      )
        this.pending = null;
      if (!this.pending || this.pending.kind !== "redo") {
        const operationId = this._mintOperationId();
        if (!operationId) {
          this.message = "Redo couldn't start on this device. Nothing was changed — try again.";
          return this.state;
        }
        this.pending = {
          kind: "redo",
          operationId,
          baseRevisionId: this.base.revisionId,
          baseDraftVersion: this.base.draftVersion,
          targetRevisionId,
          returnState: this.state === "nothing-to-redo" ? "undone" : this.state,
        };
      }
      const pending = this.pending;
      pending.replay = {
        path: paths.draftRedo,
        body: {
          operationId: pending.operationId,
          revisionId: pending.baseRevisionId,
          draftVersion: pending.baseDraftVersion,
          targetRevisionId: pending.targetRevisionId,
        },
      };
      let res;
      try {
        res = await this._call("POST", pending.replay.path, pending.replay.body);
      } catch (err) {
        if (isDefinitiveTransportRefusal(err)) {
          this.message =
            "Your sign-in needs checking before redo. Nothing was sent — sign in again, then Redo.";
          return this.state;
        }
        return this._outcomeUnknown();
      }
      if (res.status >= 500 && !isDefinitiveRefusal(res)) return this._outcomeUnknown();
      if (res.status === 200 || res.status === 201) {
        const v = validateReceipt(res.body, pending);
        if (
          !v.ok ||
          v.receipt.revisionId === pending.baseRevisionId ||
          v.receipt.revisionId === pending.targetRevisionId
        )
          return this._outcomeUnknown(v.ok ? "receipt-not-new-head" : v.reason);
        return this._settleReceipt(v.receipt, "redone");
      }
      const code = codeOf(res.body);
      this.pending = null;
      if (res.status === 409 && code === "nothing_to_redo") {
        this.redoStack = []; // server lineage moved on; target is gone
        this.state = "nothing-to-redo";
        this.errorCode = code;
        this._ensureSelection();
        this.message = "That change can't be redone from the current version. Nothing was changed.";
        return this.state;
      }
      if (res.status === 409 && !code) {
        this.state = "redo-refused";
        this.errorCode = "redo_conflict_ambiguous";
        this.message =
          "Redo was refused, but the server didn't say whether the site changed or there's nothing to redo. Reload the latest version to check.";
        return this.state;
      }
      if (res.status === 409 && code === "conflict") {
        this.state = "redo-refused"; // target retained until reload/Check
        this.errorCode = code;
        this.conflictInfo = {
          currentRevisionId: res.body?.currentRevisionId ?? null,
          currentDraftVersion: res.body?.currentDraftVersion ?? null,
        };
        this.message =
          "Your site changed since you undid this, so Redo didn't run. Reload the latest version, then try again.";
        return this.state;
      }
      if (isDefinitiveRefusal(res) && code === "capacity_unavailable") {
        this.state = pending.returnState; // lineage unchanged; retry later
        this.errorCode = code;
        this.message =
          "Redo is temporarily unavailable because this site is at its storage limit. Nothing was changed or deleted to make room.";
        return this.state;
      }
      return this._writeFailure(res, "redo");
    },

    // Chronological history (read-only): generic saved-version
    // entries with a current marker. No provenance label is claimed:
    // the stored operation kind does not distinguish Redo.
    async loadHistory() {
      if (this._writeBusy || this._historyBusy || !this.base?.revisionId) return this.state;
      this._historyBusy = true;
      try {
        const res = await this._call("GET", paths.history);
        const entries = res.body?.revisions;
        if (
          res.status !== 200 ||
          !Array.isArray(entries) ||
          entries.some(
            (e) =>
              !e ||
              typeof e.revisionId !== "string" ||
              !e.revisionId ||
              !Number.isSafeInteger(e.createdAt) ||
              e.createdAt < 0,
          )
        ) {
          this.message = "We couldn't load History. Nothing was changed — try again.";
          return this.state;
        }
        const current = res.body.revisionId ?? this.base.revisionId;
        this.historyEntries = entries.map((e) => ({
          revisionId: e.revisionId,
          createdAt: e.createdAt,
          isCurrent: e.revisionId === current,
        }));
        return this.state;
      } catch (err) {
        this.message = isDefinitiveTransportRefusal(err)
          ? "Your sign-in needs checking before loading History. Nothing was sent."
          : "We couldn't load History. Nothing was changed — try again.";
        return this.state;
      } finally {
        this._historyBusy = false;
      }
    },

    // Lost ack. Apply/Redo: operations lookup first (recorded /
    // not_recorded; Redo rows are stored as apply). Undo/first-Save:
    // the lookup does not cover them, so replay the identical body with
    // the same operationId — a landed write returns its stored
    // receipt, never a second revision/undo/save.
    async resolveUnknown() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._resolveUnknownInner();
      } finally {
        this._writeBusy = false;
      }
    },
    async _resolveUnknownInner() {
      if (this.state !== "outcome-unknown" || !this.pending) return this.state;
      const pending = this.pending;
      if ((pending.kind === "undo" || pending.kind === "first-save") && pending.replay) {
        let res;
        try {
          res = await this._call("POST", pending.replay.path, pending.replay.body);
        } catch (err) {
          if (isDefinitiveTransportRefusal(err))
            this.message =
              "Your sign-in needs checking before we can confirm that change. Nothing new was sent.";
          return this.state;
        } // still unknown; no blind new id
        if (res.status >= 500 && !isDefinitiveRefusal(res)) return this.state;
        if (res.status === 200 || res.status === 201) {
          const v = validateReceipt(res.body, pending);
          if (!v.ok) return this._outcomeUnknown(v.reason);
          if (pending.kind === "first-save") {
            this.receipt = v.receipt;
            this.pending = null;
            this.redoStack = [];
            this.base = { ...this.base, revisionId: v.receipt.revisionId, draftVersion: 1 };
            this._ensureSelection();
            this.state = "browsing";
            this.message = null;
            this.errorCode = null;
            return this.state;
          }
          return this._settleReceipt(v.receipt, "undone");
        }
        const code = codeOf(res.body);
        this.pending = null; // definitive answer; not landed as sent
        if (pending.kind === "undo" && res.status === 409 && code === "nothing_to_undo") {
          this.state = "nothing-to-undo";
          this.errorCode = code;
          this._ensureSelection();
          this.message = "There's nothing to undo yet.";
          return this.state;
        }
        if (res.status === 409) return this._conflict(res.body);
        this.state = "failed";
        this.errorCode = code;
        this.message =
          pending.kind === "first-save"
            ? "Your website couldn't be saved yet. It's still here — try Save again."
            : "That didn't go through. Your text is still here — try again.";
        return this.state;
      }
      let res;
      try {
        res = await this._call("GET", paths.operation(pending.operationId));
      } catch (err) {
        this.message = isDefinitiveTransportRefusal(err)
          ? "Your sign-in needs checking before we can confirm that change. Nothing new was sent."
          : "We still couldn't confirm that change. Check again before retrying.";
        return this.state; // still unknown; do not retry blindly
      }
      const code = codeOf(res.body);
      if (
        res.body?.status === "not_recorded" ||
        res.status === 404 ||
        ["operation_not_found", "not_found", "unknown_operation"].includes(code)
      ) {
        // Confirmed not landed: same operationId is reused on retry.
        this.state =
          pending.returnState === "previewing" && !this.candidate ? "editing" : pending.returnState;
        this.message =
          pending.kind === "redo"
            ? "Redo didn't go through. You can redo again — nothing will be duplicated."
            : "That change didn't go through. You can apply it again.";
        return this.state;
      }
      if (res.status !== 200) {
        this.errorCode = code ?? "outcome_unknown";
        this.message =
          res.status === 401 || res.status === 403 || code === "session_changed"
            ? "Your sign-in changed, so we can't confirm that change yet. Sign in again, then check."
            : "We still couldn't confirm that change. Check again before retrying.";
        return this.state;
      }
      const body = unwrapReceipt(res.body);
      if (["pending", "processing", "in_progress"].includes(body?.status)) return this.state;
      const v = validateReceipt(res.body, pending);
      if (
        !v.ok ||
        (pending.kind === "redo" &&
          (v.receipt.revisionId === pending.baseRevisionId ||
            v.receipt.revisionId === pending.targetRevisionId))
      )
        return this._outcomeUnknown(v.ok ? "receipt-not-new-head" : v.reason);
      const settled = await this._settleReceipt(
        v.receipt,
        pending.kind === "redo" ? "redone" : "applied",
      );
      // A confirmed add (#281) ends like a direct one: the add intent is
      // cleared and the new section is selected when the page has it.
      if (pending.kind === "apply-add") {
        this.pendingAdd = null;
        if ((this.base?.manifest?.sections ?? []).some((x) => x.id === pending.sectionId))
          this.selectedId = pending.sectionId;
      }
      return settled;
    },

    // Conflict recovery (Dot): reload the latest revision for review
    // while keeping the typed edit visible; re-previewing against the
    // new base is required before Apply is offered again. #244 /
    // successor conflict bodies are bare {error:"conflict"}, so when
    // they carry no current-state fields the current pointer comes
    // from GET history {revisionId, draftVersion}; if that read
    // fails we stay in conflict honestly rather than guessing a
    // revision (the old load(undefined) path could never succeed).
    async reloadAndReview() {
      if (this._writeBusy) return this.state;
      this._writeBusy = true;
      try {
        return await this._reloadAndReviewInner();
      } finally {
        this._writeBusy = false;
      }
    },
    // Recovery reload for failed/unsupported-with-receipt shells:
    // exact-reopen the current base, preserving typed work for review.
    async reloadLatest() {
      if (this._writeBusy || !this.base?.revisionId || this.base.revisionId === "draft")
        return this.state;
      if (
        ![
          "failed",
          "unsupported",
          "applied",
          "undone",
          "redone",
          "nothing-to-redo",
          "browsing",
          "editing",
        ].includes(this.state)
      )
        return this.state;
      const keptChanges = this.draftChanges,
        keptSection = this.selectedId;
      const state = await this.load(this.base.revisionId, {
        draftVersion: this.base.draftVersion ?? undefined,
      });
      if (state === "browsing" && keptChanges) {
        this.draftChanges = keptChanges;
        if (this.base.manifest.sections.some((s) => s.id === keptSection))
          this.selectedId = keptSection;
        this.state = "reviewing";
        this.message =
          "Latest version loaded. Your text is still here — preview it before applying.";
      }
      return this.state;
    },
    async _reloadAndReviewInner() {
      if (!["conflict", "undo-refused", "redo-refused", "reviewing"].includes(this.state))
        return this.state;
      const keptChanges = this.draftChanges;
      const keptSection = this.selectedId;
      let target = this.conflictInfo?.currentRevisionId ?? null;
      let targetVersion = this.conflictInfo?.currentDraftVersion ?? null;
      const priorState = this.state;
      if (!target || !Number.isInteger(targetVersion)) {
        let res;
        try {
          res = await this._call("GET", paths.history);
        } catch {
          res = null;
        }
        if (
          res?.status === 200 &&
          typeof res.body?.revisionId === "string" &&
          Number.isInteger(res.body?.draftVersion)
        ) {
          target = res.body.revisionId;
          targetVersion = res.body.draftVersion;
        } else {
          this.state = priorState;
          this.message =
            "We couldn't reload the latest version. Your text is still here — try again.";
          return this.state;
        }
      }
      if (target === this.base?.revisionId && targetVersion === this.base?.draftVersion) {
        this.state = priorState;
        this.message =
          "The latest version is the one you already have, so reloading won't change anything. Your text is still here.";
        return this.state; // no conflict/reload loop
      }
      this._writeBusy = false; // load() has its own epoch guard
      let state;
      try {
        state = await this.load(target, { draftVersion: targetVersion });
      } finally {
        this._writeBusy = true;
      }
      this.draftChanges = keptChanges;
      this.selectedId = keptSection;
      if (
        state === "browsing" &&
        keptSection &&
        !this.base?.manifest?.sections?.some((s) => s.id === keptSection)
      ) {
        this.candidate = null;
        this.pending = null;
        this.conflictInfo = null;
        this.state = "reviewing";
        this.message =
          "That section isn't in the latest version. Your text is still shown — Cancel to discard it, then pick a section.";
        return this.state;
      }
      if (state === "failed") {
        this.state = priorState;
        this.message = "We couldn't reload the latest version. Your text is still here.";
        return this.state;
      }
      if (state === "unsupported") {
        this.message =
          "The latest version doesn't support section editing yet. Your text wasn't applied — keep editing the whole page as before.";
        return this.state;
      }
      this.candidate = null;
      this.pending = null; // new base => new operationId on reapply
      this.conflictInfo = null;
      this.state = "reviewing";
      this.message =
        "Latest version loaded. Your text is still here — preview it against the latest version before applying.";
      return this.state;
    },

    // Receipt accepted: reopen that exact revision to prove it.
    // The receipt alone earns Applied/Undone; reopenVerified says
    // whether the exact-reopen proof also succeeded.
    async _settleReceipt(receipt, settledState) {
      const appliedChanges = this.draftChanges;
      const preHeadRevisionId = this.base?.revisionId ?? null;
      this._settleCandidate = this.candidate;
      this.receipt = receipt;
      this.pending = null;
      this.candidate = null;
      this.errorCode = null;
      this.conflictInfo = null;
      let verified = false;
      for (let attempt = 0; attempt < 2 && !verified; attempt++) {
        try {
          const res = await this._call("GET", paths.revision(receipt.revisionId));
          if (res.status === 200) {
            const rev = normalizeRevision(res.body);
            if (rev?.revisionId === receipt.revisionId) {
              verified = true;
              if (!rev.manifest || !validSections(rev.manifest.sections)) {
                verified = false;
                this._settleIssue = "unsupported-reopen";
                rev.manifest = null;
                rev.structured = false; // page kept, controls honest
              } else if (settledState === "applied" && appliedChanges) {
                const section = rev.manifest.sections.find((s) => s.id === this.selectedId);
                if (
                  !section ||
                  Object.entries(appliedChanges).some(([k, v]) => section.fields?.[k] !== v)
                ) {
                  verified = false;
                  this._settleIssue = "content-mismatch";
                }
              }
              // Undo reopens the parent's content under a new
              // draftVersion; the receipt's version is authoritative.
              this.base = { ...rev, draftVersion: receipt.draftVersion };
            }
          }
        } catch {
          /* receipt stands; one retry, then reopen() */
        }
      }
      if (!this.base || this.base.revisionId !== receipt.revisionId) {
        // Receipt stands but reopen proof failed: keep the page the
        // user is looking at (candidate for apply, prior base for
        // undo) as provisional, reopenVerified=false — never blank
        // the preview or claim the exact version was reopened.
        const provisional =
          settledState === "applied" && this._settleCandidate
            ? {
                html: this._settleCandidate.html,
                manifest: this._settleCandidate.revision?.sections
                  ? { sectionContractVersion: 1, sections: this._settleCandidate.revision.sections }
                  : (this.base?.manifest ?? null),
                structured: true,
              }
            : {
                html: this.base?.html ?? null,
                manifest: this.base?.manifest ?? null,
                structured: this.base?.structured ?? null,
              };
        this.base = {
          revisionId: receipt.revisionId,
          draftVersion: receipt.draftVersion,
          ...provisional,
        };
      }
      this._settleCandidate = null;
      this._ensureSelection();
      // Redo stack bookkeeping only from a validated receipt: Undo
      // pushes the undone head, Redo pops, ordinary Apply clears.
      if (settledState === "applied") this.redoStack = [];
      else if (settledState === "undone" && preHeadRevisionId)
        this.redoStack = [...this.redoStack, preHeadRevisionId];
      else if (settledState === "redone") this.redoStack = this.redoStack.slice(0, -1);
      if (this.historyEntries)
        this.historyEntries = this.historyEntries.map((e) => ({
          ...e,
          isCurrent: e.revisionId === receipt.revisionId,
        }));
      this.reopenVerified = verified;
      this.appliedChanges = settledState === "applied" ? appliedChanges : null;
      this.draftChanges = null;
      this.state = settledState;
      this.message = verified
        ? null
        : this._settleIssue === "content-mismatch"
          ? "Saved, but the reopened version doesn't show that change yet. Reload to check before editing again."
          : this._settleIssue === "unsupported-reopen"
            ? "Saved. Section editing isn't available for the reopened version yet — reload to check."
            : "Saved, but we couldn't reopen that exact version to double-check it yet.";
      this._settleIssue = null;
      return this.state;
    },

    // Entry/terminal selection (Job #69 8122590522): a loaded site
    // always has a section selected (first, unless a valid selection
    // is retained), so the heading box is never empty+disabled while
    // the dropdown shows a section. Never re-point a typed edit at a
    // different section: an invalid selection with draftChanges is
    // left visible for the user to re-pick.
    _ensureSelection() {
      const sections = this.base?.manifest?.sections;
      if (!sections?.length) return;
      if (sections.some((s) => s.id === this.selectedId)) return;
      if (this.selectedId && this.draftChanges) return;
      this.selectedId = sections[0].id;
    },

    _outcomeUnknown(reason) {
      this.state = "outcome-unknown";
      this.errorCode = reason ?? "outcome_unknown";
      this.message = "We couldn't confirm that change. Checking before you retry.";
      return this.state; // pending + draftChanges retained
    },

    _unsupported(keepBase = false, clearBase = false) {
      if (clearBase) {
        this.base = null;
        this.selectedId = null;
        this.receipt = null;
      } else if (!keepBase) this.base = this.base ?? null;
      this.state = "unsupported";
      this.errorCode = "not_structured";
      this.candidate = null;
      this.message =
        "Section editing isn't available for this site yet. Your existing edit and save options still work.";
      return this.state; // draftChanges retained
    },

    _conflict(body) {
      this.state = "conflict";
      this.candidate = null;
      this.errorCode = codeOf(body) ?? "conflict";
      this.conflictInfo = {
        currentRevisionId: body?.currentRevisionId ?? body?.revisionId ?? null,
        currentDraftVersion: body?.currentDraftVersion ?? body?.draftVersion ?? null,
      };
      this.message =
        "This site changed since you started editing. Your text is still here — reload the latest version, review it, then reapply. Nothing was overwritten.";
      return this.state; // draftChanges intentionally kept visible
    },

    _writeFailure(res) {
      const code = codeOf(res.body);
      if (code === "capacity_unavailable") {
        this.candidate = null;
        this.state = "failed";
        this.errorCode = code;
        this.message =
          "Saving is temporarily unavailable because this site is at its storage limit. Your text is still here — export or remove an older version, then try again.";
        return this.state;
      }
      if (
        res.status === 401 ||
        code === "session_ended" ||
        code === "session_changed" ||
        res.status === 403
      ) {
        this.candidate = null;
        this.redoStack = []; // sign-out destroys redo state
        this.historyEntries = null;
        this.state = "failed";
        this.errorCode = code ?? "session_ended";
        this.message =
          "Your sign-in changed, so that change wasn't saved. Sign in again, reopen this site, and reapply your text — it's still shown here.";
        return this.state;
      }
      if (res.status === 400) {
        this.candidate = null;
        this.state = "invalid";
        this.errorCode = code ?? "invalid_edit";
        this.errorField = fieldOf(res.body);
        this.message = `That change can't be applied${this.errorField ? ` (${this.errorField})` : ""}. Your text is still here to fix.`;
        return this.state;
      }
      if (res.status === 409 && code === "not_structured") return this._unsupported(true);
      if (res.status === 409) return this._conflict(res.body);
      this.candidate = null;
      this.state = "failed";
      this.errorCode = code;
      this.message = "That didn't go through. Your text is still here — try again.";
      return this.state;
    },
  };
  return session;
}
