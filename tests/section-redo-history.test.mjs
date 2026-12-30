// node:test, no deps. Run: node --test redo-history.test.mjs
// Case ids (R#) map to kevin-69-redo-history-prep-20261228.md §6.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createRedoHistory,
  validateRedoLineage,
  REDO_COPY,
} from "../public/section-redo-history.mjs";

// A(v1) -> apply B(v2) -> undo A(v3); redo should append B at v4.
function undoneOnce(opts = {}) {
  const h = createRedoHistory({
    projectId: "p1",
    headRevisionId: "revA",
    draftVersion: 1,
    publishedRevisionId: "revA",
    ...opts,
  });
  assert.equal(
    h.applyWrite({ operationId: "op-apply-b", revisionId: "revB", draftVersion: 2 }).ok,
    true,
  );
  const u = h.undo({
    operationId: "op-undo-1",
    revisionId: "revB",
    draftVersion: 2,
    parentRevisionId: "revA",
  });
  assert.equal(u.ok, true);
  return h;
}
function redoOnce(h, operationId = "op-redo-1") {
  const begin = h.beginRedo({ operationId });
  assert.equal(begin.ok, true, JSON.stringify(begin));
  return h.resolveRedoSuccess({
    projectId: "p1",
    revisionId: begin.request.targetRevisionId,
    draftVersion: begin.request.draftVersion + 1,
  });
}

test("R1 redo appends new head with undone content; published untouched", () => {
  const h = undoneOnce();
  assert.equal(h.snapshot().editorState, "redo-available");
  assert.equal(h.snapshot().redoTargetRevisionId, "revB");
  const r = redoOnce(h);
  assert.deepEqual(r.receipt, { projectId: "p1", revisionId: "revB", draftVersion: 4 });
  const s = h.snapshot();
  assert.equal(s.headRevisionId, "revB");
  assert.equal(s.draftVersion, 4);
  assert.equal(s.publishedRevisionId, "revA"); // R13
  assert.equal(s.lastOutcome, "redone");
  assert.equal(s.editorState, "nothing-to-redo");
  assert.match(r.copy, /published site is unchanged/);
});

test("R2 replay same operationId returns stored receipt, no second head/entry", () => {
  const h = undoneOnce();
  redoOnce(h);
  const before = h.historyEntries().length;
  const replay = h.beginRedo({ operationId: "op-redo-1" });
  assert.equal(replay.code, "replay");
  assert.deepEqual(replay.receipt, { projectId: "p1", revisionId: "revB", draftVersion: 4 });
  assert.equal(h.snapshot().draftVersion, 4);
  assert.equal(h.historyEntries().length, before);
  // Undo/write replay likewise; same id + different body is invalid.
  assert.equal(
    h.undo({
      operationId: "op-undo-1",
      revisionId: "revB",
      draftVersion: 2,
      parentRevisionId: "revA",
    }).code,
    "replay",
  );
  assert.equal(
    h.applyWrite({ operationId: "op-apply-b", revisionId: "revX", draftVersion: 9 }).code,
    "invalid",
  );
});

test("R3 redo with no prior undo is nothing_to_redo, not conflict, no mutation", () => {
  const h = createRedoHistory({ projectId: "p1", headRevisionId: "revA", draftVersion: 1 });
  const r = h.beginRedo({ operationId: "op-r" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "nothing_to_redo");
  assert.equal(h.snapshot().draftVersion, 1);
  assert.equal(h.snapshot().editorState, "nothing-to-redo");
});

test("R4/R5/R6 new write (apply/save/palette/photo/restore) clears redo", () => {
  for (const kind of ["apply", "save", "palette-apply", "photo-apply", "restore"]) {
    const h = undoneOnce();
    const w = h.applyWrite({
      operationId: `op-${kind}`,
      kind,
      revisionId: "revC",
      draftVersion: 4,
    });
    assert.equal(w.ok, true, kind);
    assert.equal(h.snapshot().redoTargetRevisionId, null, kind);
    assert.equal(h.snapshot().clearedByNewChange, true, kind);
    assert.equal(h.beginRedo({ operationId: "op-r" }).code, "nothing_to_redo", kind);
    // Undone revision remains in history (reachable only via #60 Restore).
    assert.ok(
      h.historyEntries().some((e) => e.revisionId === "revB"),
      kind,
    );
  }
});

test("R22 unchanged apply neither clears nor pushes; redo still succeeds", () => {
  const h = undoneOnce();
  const w = h.applyWrite({
    operationId: "op-noop",
    revisionId: "revA",
    draftVersion: 3,
    unchanged: true,
  });
  assert.equal(w.code, "unchanged");
  assert.equal(w.mutated, false);
  assert.equal(h.snapshot().redoTargetRevisionId, "revB");
  assert.equal(redoOnce(h).ok, true);
});

test("R9 multi-undo then multi-redo walks stack B then C, versions +1 each", () => {
  const h = createRedoHistory({ projectId: "p1", headRevisionId: "revA", draftVersion: 1 });
  h.applyWrite({ operationId: "a1", revisionId: "revB", draftVersion: 2 });
  h.applyWrite({ operationId: "a2", revisionId: "revC", draftVersion: 3 });
  h.undo({ operationId: "u1", revisionId: "revC", draftVersion: 3, parentRevisionId: "revB" }); // v4 B
  h.undo({ operationId: "u2", revisionId: "revB", draftVersion: 4, parentRevisionId: "revA" }); // v5 A
  assert.deepEqual(h.snapshot().redoStack, ["revC", "revB"]); // top = revB
  const r1 = redoOnce(h, "r1");
  assert.deepEqual(r1.receipt, { projectId: "p1", revisionId: "revB", draftVersion: 6 });
  assert.equal(h.snapshot().editorState, "redo-available"); // revC remains
  const r2 = redoOnce(h, "r2");
  assert.deepEqual(r2.receipt, { projectId: "p1", revisionId: "revC", draftVersion: 7 });
  assert.equal(h.snapshot().editorState, "nothing-to-redo");
  assert.equal(h.beginRedo({ operationId: "r3" }).code, "nothing_to_redo");
});

test("R10 undo after redo, then redo again", () => {
  const h = undoneOnce();
  redoOnce(h); // v4 revB
  const u = h.undo({
    operationId: "u2",
    revisionId: "revB",
    draftVersion: 4,
    parentRevisionId: "revA",
  });
  assert.equal(u.ok, true);
  assert.equal(h.snapshot().draftVersion, 5);
  assert.equal(h.snapshot().redoTargetRevisionId, "revB");
  assert.equal(redoOnce(h, "r2").receipt.draftVersion, 6);
});

test("nothing_to_undo distinct from conflict on stale undo base", () => {
  const h = createRedoHistory({ projectId: "p1", headRevisionId: "revA", draftVersion: 1 });
  assert.equal(
    h.undo({ operationId: "u", revisionId: "revA", draftVersion: 1, parentRevisionId: "revZ" })
      .code,
    "nothing_to_undo",
  );
  const h2 = undoneOnce();
  assert.equal(
    h2.undo({ operationId: "u9", revisionId: "revB", draftVersion: 2, parentRevisionId: "revA" })
      .code,
    "conflict", // stale base: head is revA v3
  );
});

test("R7/R8 lineage guard: conflict vs nothing_to_redo vs invalid", () => {
  const base = {
    projectId: "p1",
    expectedRevisionId: "revA",
    expectedDraftVersion: 3,
    actualRevisionId: "revA",
    actualDraftVersion: 3,
    redoStack: ["revB"],
  };
  assert.equal(validateRedoLineage({ ...base, targetRevisionId: "revB" }).ok, true);
  // Invented / merely-historical target with current base:
  assert.equal(
    validateRedoLineage({ ...base, targetRevisionId: "revOld" }).code,
    "nothing_to_redo",
  );
  // Cross-project target:
  assert.equal(
    validateRedoLineage({ ...base, targetRevisionId: "revB", targetProjectId: "p2" }).code,
    "nothing_to_redo",
  );
  // Empty stack:
  assert.equal(
    validateRedoLineage({ ...base, targetRevisionId: "revB", redoStack: [] }).code,
    "nothing_to_redo",
  );
  // Stale base wins over wrong target (client must Check first):
  assert.equal(
    validateRedoLineage({
      ...base,
      targetRevisionId: "revOld",
      actualRevisionId: "revC",
      actualDraftVersion: 4,
    }).code,
    "conflict",
  );
  assert.equal(validateRedoLineage({ ...base, targetRevisionId: "" }).code, "invalid");
});

test("server nothing_to_redo clears target; conflict retains until Check", () => {
  const h = undoneOnce();
  h.beginRedo({ operationId: "r1" });
  const refused = h.resolveRedoRefusal("nothing_to_redo");
  assert.equal(refused.code, "nothing_to_redo");
  assert.equal(h.snapshot().redoTargetRevisionId, null);
  assert.equal(h.snapshot().draftVersion, 3); // head untouched

  const h2 = undoneOnce();
  h2.beginRedo({ operationId: "r1" });
  assert.equal(h2.resolveRedoRefusal("conflict").code, "conflict");
  assert.equal(h2.snapshot().editorState, "redo-refused");
  assert.equal(h2.snapshot().redoTargetRevisionId, "revB"); // retained
  // Check confirms same lineage -> available again.
  assert.equal(h2.confirmHeadAfterCheck({ revisionId: "revA", draftVersion: 3 }).sameLineage, true);
  assert.equal(h2.snapshot().editorState, "redo-available");
  // Check finds moved head -> target cleared, reopen required.
  const h3 = undoneOnce();
  h3.beginRedo({ operationId: "r1" });
  h3.resolveRedoRefusal("conflict");
  const chk = h3.confirmHeadAfterCheck({ revisionId: "revC", draftVersion: 4 });
  assert.equal(chk.sameLineage, false);
  assert.equal(h3.snapshot().redoTargetRevisionId, null);
  assert.equal(h3.snapshot().reopenRequired, true);
});

test("R12 cap refusal retains target and head, honest copy", () => {
  const h = undoneOnce();
  h.beginRedo({ operationId: "r1" });
  const r = h.resolveRedoRefusal("cap");
  assert.equal(r.code, "cap");
  assert.match(r.copy, /Nothing was changed or deleted/);
  assert.equal(h.snapshot().redoTargetRevisionId, "revB");
  assert.equal(h.snapshot().draftVersion, 3);
  assert.equal(redoOnce(h, "r2").ok, true); // can succeed later
});

test("R11 dirty buffer blocks redo before any request; discard re-enables", () => {
  const h = undoneOnce();
  h.setDirty(true);
  assert.deepEqual(
    { allowed: h.canRedo().allowed, reason: h.canRedo().reason },
    { allowed: false, reason: "dirty-blocked" },
  );
  assert.equal(h.beginRedo({ operationId: "r1" }).code, "dirty-blocked");
  assert.equal(h.snapshot().pendingOperationId, null); // no request begun
  assert.equal(REDO_COPY["dirty-blocked"].includes("unsaved changes"), true);
  h.setDirty(false);
  assert.equal(h.canRedo().allowed, true);
  assert.equal(redoOnce(h).ok, true);
});

test("R14 unknown blocks competing writes; Check-found applies once", () => {
  const h = undoneOnce();
  h.beginRedo({ operationId: "r1" });
  assert.equal(h.markRedoUnknown().code, "redo-unknown");
  assert.equal(
    h.applyWrite({ operationId: "w", revisionId: "revC", draftVersion: 4 }).code,
    "redo-unknown",
  );
  assert.equal(h.beginRedo({ operationId: "r-other" }).ok, false);
  const chk = h.resolveRedoCheck({
    found: true,
    receipt: { projectId: "p1", revisionId: "revB", draftVersion: 4 },
  });
  assert.equal(chk.ok, true);
  assert.equal(h.snapshot().draftVersion, 4);
  assert.equal(h.historyEntries().filter((e) => e.kind === "redo").length, 1);
});

test("R14 unknown + Check-not-found: retry must reuse same operationId", () => {
  const h = undoneOnce();
  h.beginRedo({ operationId: "r1" });
  h.markRedoUnknown();
  assert.equal(h.resolveRedoCheck({ found: false }).retryOperationId, "r1");
  assert.equal(h.snapshot().editorState, "redo-available");
  assert.equal(h.beginRedo({ operationId: "r-different" }).code, "invalid");
  assert.equal(redoOnce(h, "r1").ok, true);
  assert.equal(h.snapshot().draftVersion, 4);
});

test("R17 rapid double beginRedo same id = one request; other id blocked in flight", () => {
  const h = undoneOnce();
  const a = h.beginRedo({ operationId: "r1" });
  const b = h.beginRedo({ operationId: "r1" });
  assert.equal(b.code, "replay");
  assert.deepEqual(b.request, a.request);
  assert.equal(h.beginRedo({ operationId: "r2" }).ok, false);
  h.resolveRedoSuccess({ projectId: "p1", revisionId: "revB", draftVersion: 4 });
  assert.equal(h.historyEntries().filter((e) => e.kind === "redo").length, 1);
});

test("R18 receipt mismatch: no partial advance, reopen required", () => {
  for (const receipt of [
    { projectId: "p2", revisionId: "revB", draftVersion: 4 }, // wrong project
    { projectId: "p1", revisionId: "revB", draftVersion: 6 }, // version jump
    { projectId: "p1", revisionId: "revA", draftVersion: 4 }, // receipt names current head, not a new head
  ]) {
    const h = undoneOnce();
    h.beginRedo({ operationId: "r1" });
    const r = h.resolveRedoSuccess(receipt);
    assert.equal(r.code, "receipt-mismatch");
    assert.equal(h.snapshot().headRevisionId, "revA");
    assert.equal(h.snapshot().draftVersion, 3);
    assert.equal(h.snapshot().reopenRequired, true);
  }
});

test("R16 sign-out destroys target/history; project switch carries nothing", () => {
  const h = undoneOnce();
  h.signOut();
  const s = h.snapshot();
  assert.equal(s.signedIn, false);
  assert.equal(s.redoTargetRevisionId, null);
  assert.deepEqual(s.redoStack, []);
  assert.deepEqual(h.historyEntries(), []);
  assert.equal(h.beginRedo({ operationId: "r1" }).code, "signed-out");

  const h2 = undoneOnce();
  h2.switchProject({ projectId: "p2", headRevisionId: "revQ", draftVersion: 1 });
  assert.equal(h2.snapshot().projectId, "p2");
  assert.equal(h2.snapshot().redoTargetRevisionId, null);
  assert.equal(h2.beginRedo({ operationId: "r1" }).code, "nothing_to_redo");
});

test("auth refusal during redo tears down (R25 client side)", () => {
  const h = undoneOnce();
  h.beginRedo({ operationId: "r1" });
  assert.equal(h.resolveRedoRefusal("auth").code, "signed-out");
  assert.equal(h.snapshot().signedIn, false);
  assert.equal(h.snapshot().redoTargetRevisionId, null);
});

test("R15 reload: session-only vs server-derived redo target (§2.5)", () => {
  // Session-only: no server-derived stack => honestly nothing to redo.
  const sessionOnly = createRedoHistory({
    projectId: "p1",
    headRevisionId: "revA",
    draftVersion: 3,
  });
  assert.equal(sessionOnly.snapshot().editorState, "nothing-to-redo");
  // Server-derived: stack supplied by head/history read => available.
  const derived = createRedoHistory({
    projectId: "p1",
    headRevisionId: "revA",
    draftVersion: 3,
    redoStack: ["revB"],
  });
  assert.equal(derived.snapshot().editorState, "redo-available");
  assert.equal(redoOnce(derived).receipt.draftVersion, 4);
});

test("R20 history newest-first, generic labels, current marker, no provenance", () => {
  const h = undoneOnce();
  redoOnce(h);
  const entries = h.historyEntries();
  assert.deepEqual(
    entries.map((e) => e.kind),
    ["redo", "undo", "apply"],
  );
  assert.deepEqual(
    entries.map((e) => e.label),
    ["Saved version", "Saved version", "Saved version"],
  );
  assert.equal(entries[0].isCurrentHead, true);
  assert.equal(entries.filter((e) => e.isCurrentHead).length, 1);
  // No source claim unless persisted:
  assert.ok(entries.every((e) => e.sourceRevisionId === null));

  const h2 = createRedoHistory({ projectId: "p1", headRevisionId: "revA", draftVersion: 1 });
  h2.applyWrite({
    operationId: "a",
    kind: "restore",
    revisionId: "revB",
    draftVersion: 2,
    sourceRevisionId: "revOld",
    sourcePersisted: true,
  });
  assert.equal(h2.historyEntries()[0].sourceRevisionId, null);
  assert.equal(h2.historyEntries()[0].label, "Saved version");
});
