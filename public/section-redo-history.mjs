// Liveward Editor #69 — Redo / chronological-history client state machine.
// Wired 2026-12-29 via section-api-adapter (POST draft/redo, stored
// server-side as kind='apply' copying the undone revision into a NEW
// head revision; no migration). Implements the client-side rules in
// ../kevin-69-redo-history-prep-20261228.md §§2-5:
//   - Redo = restore-the-undone-revision: appends a NEW head (draftVersion+1)
//     whose content revision is the undone revision; history never rewritten.
//   - Any non-Undo/Redo write clears the redo stack; Undo pushes; Redo pops.
//   - nothing_to_redo (target not redoable from this lineage) is distinct
//     from conflict (stale CAS base). Neither mutates head or stack.
//   - Replay of the same operationId + same body returns the stored receipt
//     with no second head / history entry.
//   - Dirty buffer blocks Redo; sign-out / project switch destroys all
//     redo state; unknown outcome blocks competing writes until Check.
//   - Published revision is never touched; history labels are generic
//     saved-version labels with no provenance claim (the stored kind
//     does not distinguish Redo).
// The server remains the authority for the lineage guard (prep §2.3); the
// exported validateRedoLineage() mirrors that guard for tests/fixtures only
// and is NOT a substitute for server-side enforcement.

export const REDO_COPY = Object.freeze({
  "redo-available": "Redo the change you undid",
  redoing: "Redoing…",
  redone: "Change redone. This is your saved draft — your published site is unchanged.",
  "nothing-to-redo": "Nothing to redo",
  "nothing-to-redo-after-new-change":
    "Redo is no longer available because you made a new change. Earlier versions are in History.",
  "redo-refused":
    "Your site changed since you undid this, so Redo didn't run. Check the latest version, then try again.",
  "nothing-to-redo-server":
    "That change can't be redone from the current version. Nothing was changed.",
  "dirty-blocked": "You have unsaved changes. Save or discard them before redoing.",
  "redo-unknown":
    "We don't know yet whether Redo finished. Check before making other changes — nothing will be duplicated.",
  "cap-refused":
    "Redo is temporarily unavailable because this site is at its storage limit. Nothing was changed or deleted to make room.",
});

const HISTORY_LABELS = Object.freeze({
  apply: "Saved version",
  save: "Saved version",
  "palette-apply": "Saved version",
  "photo-apply": "Saved version",
  undo: "Saved version",
  redo: "Saved version",
  restore: "Saved version",
});

const WRITE_KINDS = new Set(Object.keys(HISTORY_LABELS));

function fail(code, extra = {}) {
  return { ok: false, code, mutated: false, ...extra };
}

function fingerprint(body) {
  return JSON.stringify(body, Object.keys(body).sort());
}

/**
 * Mirror of the prep §2.3 lineage guard, for fixtures/tests.
 * Order matters: stale CAS base => conflict (even if target also wrong,
 * the client must Check/reopen first); only with a current base does a
 * non-stack-top / cross-project / invented target => nothing_to_redo.
 */
export function validateRedoLineage({
  projectId,
  targetProjectId,
  expectedRevisionId,
  expectedDraftVersion,
  actualRevisionId,
  actualDraftVersion,
  targetRevisionId,
  redoStack = [],
} = {}) {
  if (!targetRevisionId || typeof targetRevisionId !== "string") {
    return fail("invalid", { field: "targetRevisionId" });
  }
  if (expectedRevisionId !== actualRevisionId || expectedDraftVersion !== actualDraftVersion) {
    return fail("conflict");
  }
  const top = redoStack.length ? redoStack[redoStack.length - 1] : null;
  if (targetProjectId !== undefined && targetProjectId !== projectId) {
    return fail("nothing_to_redo");
  }
  if (top === null || targetRevisionId !== top) {
    return fail("nothing_to_redo");
  }
  return { ok: true, code: "redoable", targetRevisionId: top };
}

export function createRedoHistory({
  projectId,
  headRevisionId,
  draftVersion,
  publishedRevisionId = null,
  // Server-derived redo stack on (re)load, prep §2.5. Omit/null for the
  // session-only rule: after reload Redo is honestly unavailable until Undo.
  redoStack = null,
  undoStack = [],
  history = [],
} = {}) {
  if (!projectId || !headRevisionId || !Number.isInteger(draftVersion)) {
    throw new TypeError(
      "createRedoHistory requires projectId, headRevisionId, integer draftVersion",
    );
  }

  let state;
  function reset(next) {
    state = {
      signedIn: true,
      projectId: next.projectId,
      headRevisionId: next.headRevisionId,
      draftVersion: next.draftVersion,
      publishedRevisionId: next.publishedRevisionId ?? null,
      undoStack: [...(next.undoStack ?? [])],
      redoStack: next.redoStack ? [...next.redoStack] : [],
      dirty: false,
      editorState: next.redoStack?.length ? "redo-available" : "nothing-to-redo",
      lastOutcome: null, // 'undone' | 'redone' | null (announcement, §4.2)
      clearedByNewChange: false,
      pending: null, // {operationId, kind, targetRevisionId, baseRevisionId, baseDraftVersion, body}
      retryOperationId: null, // set after unknown+Check-not-found (§5.4)
      reopenRequired: false,
      receipts: new Map(), // operationId -> {fingerprint, receipt}
      history: (next.history ?? []).map((e) => ({ ...e })),
    };
  }
  reset({
    projectId,
    headRevisionId,
    draftVersion,
    publishedRevisionId,
    redoStack,
    undoStack,
    history,
  });

  const redoTarget = () =>
    state.redoStack.length ? state.redoStack[state.redoStack.length - 1] : null;

  function availability() {
    if (!state.signedIn) return { allowed: false, reason: "signed-out" };
    if (state.reopenRequired) return { allowed: false, reason: "reopen-required" };
    if (state.pending) {
      return {
        allowed: false,
        reason: state.editorState === "redo-unknown" ? "redo-unknown" : "in-flight",
      };
    }
    if (redoTarget() === null) return { allowed: false, reason: "nothing-to-redo" };
    if (state.dirty) return { allowed: false, reason: "dirty-blocked" };
    return { allowed: true, reason: "redo-available", targetRevisionId: redoTarget() };
  }

  function recordHistory(kind, revisionId, version) {
    state.history.push({
      kind,
      revisionId,
      draftVersion: version,
      // No provenance claim: stored kind does not distinguish Redo.
      sourceRevisionId: null,
    });
  }

  function replayIfSeen(operationId, body) {
    const seen = state.receipts.get(operationId);
    if (!seen) return null;
    if (seen.fingerprint !== fingerprint(body)) {
      return fail("invalid", {
        field: "operationId",
        detail: "operationId reused with a different body",
      });
    }
    return { ok: true, code: "replay", mutated: false, receipt: { ...seen.receipt } };
  }

  function storeReceipt(operationId, body, receipt) {
    state.receipts.set(operationId, { fingerprint: fingerprint(body), receipt: { ...receipt } });
  }

  // Shared receipt head-sync guard (prep §4.1): advance head+Save base
  // together, or advance nothing and require reopen.
  function checkReceipt(receipt, expectedRevisionId, baseDraftVersion) {
    if (
      !receipt ||
      receipt.projectId !== state.projectId ||
      receipt.revisionId !== expectedRevisionId ||
      receipt.draftVersion !== baseDraftVersion + 1
    ) {
      state.reopenRequired = true;
      state.editorState = "redo-refused";
      return fail("receipt-mismatch", { reopenRequired: true });
    }
    return null;
  }

  function guardWritable() {
    if (!state.signedIn) return fail("signed-out");
    if (state.reopenRequired) return fail("reopen-required");
    if (state.pending) {
      return fail(state.editorState === "redo-unknown" ? "redo-unknown" : "in-flight");
    }
    return null;
  }

  return {
    snapshot() {
      return {
        signedIn: state.signedIn,
        projectId: state.projectId,
        headRevisionId: state.headRevisionId,
        draftVersion: state.draftVersion,
        publishedRevisionId: state.publishedRevisionId,
        undoStack: [...state.undoStack],
        redoStack: [...state.redoStack],
        redoTargetRevisionId: redoTarget(),
        dirty: state.dirty,
        editorState: state.editorState,
        lastOutcome: state.lastOutcome,
        clearedByNewChange: state.clearedByNewChange,
        pendingOperationId: state.pending?.operationId ?? null,
        retryOperationId: state.retryOperationId,
        reopenRequired: state.reopenRequired,
        canRedo: availability(),
        copy: REDO_COPY[state.editorState] ?? null,
      };
    },

    canRedo: availability,

    setDirty(dirty) {
      state.dirty = Boolean(dirty);
      return { ok: true, dirty: state.dirty, canRedo: availability() };
    },

    /**
     * Any write that is not Undo/Redo (apply/save/palette/photo/restore).
     * Clears the redo stack (prep §3.1). Unchanged Apply writes nothing
     * and leaves the stack untouched (prep R22).
     */
    applyWrite({
      operationId,
      kind = "apply",
      revisionId,
      draftVersion: version,
      unchanged = false,
    } = {}) {
      if (!operationId || !WRITE_KINDS.has(kind) || kind === "undo" || kind === "redo") {
        return fail("invalid", { field: "kind" });
      }
      const body = { operationId, kind, revisionId, draftVersion: version, unchanged };
      const replay = replayIfSeen(operationId, body);
      if (replay) return replay;
      const blocked = guardWritable();
      if (blocked) return blocked;
      if (unchanged) {
        const receipt = {
          projectId: state.projectId,
          revisionId: state.headRevisionId,
          draftVersion: state.draftVersion,
        };
        storeReceipt(operationId, body, receipt);
        return { ok: true, code: "unchanged", mutated: false, receipt };
      }
      const mismatch = checkReceipt(
        { projectId: state.projectId, revisionId, draftVersion: version },
        revisionId,
        state.draftVersion,
      );
      if (mismatch) return mismatch;
      const previousHead = state.headRevisionId;
      state.undoStack.push(previousHead);
      state.redoStack = [];
      state.clearedByNewChange = true;
      state.retryOperationId = null;
      state.headRevisionId = revisionId;
      state.draftVersion = version;
      state.lastOutcome = null;
      state.editorState = "nothing-to-redo";
      recordHistory(kind, revisionId, version);
      const receipt = { projectId: state.projectId, revisionId, draftVersion: version };
      storeReceipt(operationId, body, receipt);
      return { ok: true, code: kind, mutated: true, receipt };
    },

    /**
     * Mirror of existing Undo: parent becomes head at base+1, pre-Undo head
     * is pushed onto the redo stack. nothing_to_undo != conflict.
     */
    undo({
      operationId,
      revisionId: baseRevisionId,
      draftVersion: baseVersion,
      parentRevisionId,
      receiptVersion,
    } = {}) {
      if (!operationId || !parentRevisionId) return fail("invalid");
      const body = {
        operationId,
        kind: "undo",
        revisionId: baseRevisionId,
        draftVersion: baseVersion,
        parentRevisionId,
      };
      const replay = replayIfSeen(operationId, body);
      if (replay) return replay;
      const blocked = guardWritable();
      if (blocked) return blocked;
      if (state.dirty) return fail("dirty-blocked");
      if (baseRevisionId !== state.headRevisionId || baseVersion !== state.draftVersion) {
        return fail("conflict");
      }
      const top = state.undoStack.length ? state.undoStack[state.undoStack.length - 1] : null;
      if (top === null) {
        state.editorState = "nothing-to-undo";
        return fail("nothing_to_undo");
      }
      if (parentRevisionId !== top) return fail("conflict");
      const version = receiptVersion ?? baseVersion + 1;
      const mismatch = checkReceipt(
        { projectId: state.projectId, revisionId: parentRevisionId, draftVersion: version },
        parentRevisionId,
        baseVersion,
      );
      if (mismatch) return mismatch;
      const undoneRevisionId = state.headRevisionId;
      state.undoStack.pop();
      state.redoStack.push(undoneRevisionId);
      state.clearedByNewChange = false;
      state.headRevisionId = parentRevisionId;
      state.draftVersion = version;
      state.lastOutcome = "undone";
      state.editorState = "redo-available";
      recordHistory("undo", parentRevisionId, version);
      const receipt = {
        projectId: state.projectId,
        revisionId: parentRevisionId,
        draftVersion: version,
      };
      storeReceipt(operationId, body, receipt);
      return {
        ok: true,
        code: "undone",
        mutated: true,
        receipt,
        redoTargetRevisionId: redoTarget(),
      };
    },

    /**
     * Begin Redo: validates locally and returns the request to send via
     * Dot's bound restore seam (prep §2.1) or fallback route (§2.2).
     * No head/stack mutation until a validated receipt resolves it.
     */
    beginRedo({ operationId } = {}) {
      if (!operationId) return fail("invalid", { field: "operationId" });
      // Rapid double-click / retry of the in-flight intent: same request.
      if (state.pending?.kind === "redo" && state.pending.operationId === operationId) {
        return { ok: true, code: "replay", mutated: false, request: { ...state.pending.body } };
      }
      const seen = state.receipts.get(operationId);
      if (seen) {
        return { ok: true, code: "replay", mutated: false, receipt: { ...seen.receipt } };
      }
      if (state.retryOperationId && operationId !== state.retryOperationId) {
        return fail("invalid", {
          field: "operationId",
          detail: "retry must reuse the original operationId",
        });
      }
      const avail = availability();
      if (!avail.allowed) {
        // Preserve the typed distinction callers/tests rely on.
        const code = avail.reason === "nothing-to-redo" ? "nothing_to_redo" : avail.reason;
        return fail(code, { canRedo: avail });
      }
      const body = {
        operationId,
        projectId: state.projectId,
        revisionId: state.headRevisionId,
        draftVersion: state.draftVersion,
        targetRevisionId: redoTarget(),
        kind: "redo",
      };
      state.pending = {
        operationId,
        kind: "redo",
        targetRevisionId: body.targetRevisionId,
        baseRevisionId: body.revisionId,
        baseDraftVersion: body.draftVersion,
        body,
      };
      state.editorState = "redoing";
      return { ok: true, code: "redoing", mutated: false, request: { ...body } };
    },

    /** Resolve an in-flight Redo with the server's confirmed-head receipt. */
    resolveRedoSuccess(receipt) {
      if (!state.pending || state.pending.kind !== "redo") return fail("no-pending-redo");
      const pending = state.pending;
      // Receipt names the NEW head copying the target, not the target
      // itself (legacy fixtures may name the target; adapter enforces
      // new-head on the wire).
      const mismatch =
        !receipt?.revisionId || receipt.revisionId === state.headRevisionId
          ? ((state.reopenRequired = true),
            (state.editorState = "redo-refused"),
            fail("receipt-mismatch", { reopenRequired: true }))
          : checkReceipt(receipt, receipt.revisionId, pending.baseDraftVersion);
      state.pending = null;
      if (mismatch) return mismatch; // no partial advance (§4.1 / R18)
      const previousHead = state.headRevisionId;
      state.redoStack.pop();
      state.undoStack.push(previousHead); // Redo is itself undoable (R10)
      state.headRevisionId = receipt.revisionId;
      state.draftVersion = receipt.draftVersion;
      state.retryOperationId = null;
      state.lastOutcome = "redone";
      recordHistory("redo", receipt.revisionId, receipt.draftVersion);
      storeReceipt(pending.operationId, pending.body, receipt);
      state.editorState = redoTarget() ? "redo-available" : "nothing-to-redo";
      return {
        ok: true,
        code: "redone",
        mutated: true,
        receipt: { ...receipt },
        redoTargetRevisionId: redoTarget(),
        copy: REDO_COPY.redone,
      };
    },

    /**
     * Resolve an in-flight Redo with a typed refusal (prep §2.4).
     * nothing_to_redo clears the local stack; conflict keeps the target
     * pending Check; cap keeps the target (lineage unchanged, §5.1);
     * auth tears everything down (§5.3). None of these mutate the head.
     */
    resolveRedoRefusal(code) {
      if (!state.pending || state.pending.kind !== "redo") return fail("no-pending-redo");
      state.pending = null;
      state.retryOperationId = null;
      if (code === "nothing_to_redo") {
        state.redoStack = [];
        state.editorState = "nothing-to-redo";
        return fail(code, { copy: REDO_COPY["nothing-to-redo-server"] });
      }
      if (code === "conflict") {
        state.editorState = "redo-refused"; // target retained until Check
        return fail(code, { copy: REDO_COPY["redo-refused"], redoTargetRevisionId: redoTarget() });
      }
      if (code === "cap") {
        state.editorState = redoTarget() ? "redo-available" : "nothing-to-redo";
        return fail(code, { copy: REDO_COPY["cap-refused"], redoTargetRevisionId: redoTarget() });
      }
      if (code === "auth" || code === "signed-out") {
        this.signOut();
        return fail("signed-out");
      }
      state.editorState = redoTarget() ? "redo-available" : "nothing-to-redo";
      return fail(code ?? "invalid");
    },

    /** Lost response: unknown outcome, competing writes blocked (§5.4). */
    markRedoUnknown() {
      if (!state.pending || state.pending.kind !== "redo") return fail("no-pending-redo");
      state.editorState = "redo-unknown";
      return {
        ok: true,
        code: "redo-unknown",
        mutated: false,
        copy: REDO_COPY["redo-unknown"],
        operationId: state.pending.operationId,
      };
    },

    /**
     * Check by operationId after unknown. Found => apply receipt once.
     * Not found => back to redo-available; retry must reuse operationId.
     */
    resolveRedoCheck({ found, receipt } = {}) {
      if (!state.pending || state.pending.kind !== "redo") return fail("no-pending-redo");
      if (found) return this.resolveRedoSuccess(receipt);
      state.retryOperationId = state.pending.operationId;
      state.pending = null;
      state.editorState = redoTarget() ? "redo-available" : "nothing-to-redo";
      return {
        ok: true,
        code: "not-found",
        mutated: false,
        retryOperationId: state.retryOperationId,
      };
    },

    /**
     * After a conflict, Check/reopen confirms current server truth.
     * Same head lineage => target retained; moved head => target cleared.
     */
    confirmHeadAfterCheck({ revisionId, draftVersion: version } = {}) {
      const sameLineage = revisionId === state.headRevisionId && version === state.draftVersion;
      if (!sameLineage) {
        state.redoStack = [];
        state.reopenRequired = true;
      }
      state.editorState = redoTarget() ? "redo-available" : "nothing-to-redo";
      return {
        ok: true,
        sameLineage,
        reopenRequired: state.reopenRequired,
        redoTargetRevisionId: redoTarget(),
      };
    },

    /** Sign-out / teardown: destroy target, stacks, history, receipts (§5.3). */
    signOut() {
      const projectIdWas = state.projectId;
      reset({
        projectId: projectIdWas,
        headRevisionId: state.headRevisionId,
        draftVersion: state.draftVersion,
      });
      state.signedIn = false;
      state.headRevisionId = null;
      state.draftVersion = null;
      state.editorState = "nothing-to-redo";
      return { ok: true, code: "signed-out" };
    },

    /** Project switch: fresh state for the new project, nothing carried over. */
    switchProject(next) {
      reset(next);
      return { ok: true, code: "switched", snapshot: this.snapshot() };
    },

    /**
     * Chronological history panel data (prep §2.6/§4.3): newest-first,
     * current head marked, labels generic unless source was persisted.
     */
    historyEntries() {
      return [...state.history].reverse().map((e) => ({
        kind: e.kind,
        label: HISTORY_LABELS[e.kind] ?? "Edited",
        revisionId: e.revisionId,
        draftVersion: e.draftVersion,
        isCurrentHead:
          e.revisionId === state.headRevisionId && e.draftVersion === state.draftVersion,
        sourceRevisionId: e.sourceRevisionId ?? null,
      }));
    },
  };
}
