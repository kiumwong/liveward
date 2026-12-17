import assert from "node:assert/strict";
import test from "node:test";
import { createStudioBuffer } from "../src/workspace/studio-buffer.mjs";

const ownerA = "fixture-account-A";
const ownerB = "fixture-account-B";
const projectId = "11111111-1111-4111-8111-111111111111";
const otherProject = "22222222-2222-4222-8222-222222222222";
const first = {
  projectId,
  baseRevisionId: null,
  draftVersion: 0,
  html: "<html><body>Unsaved A</body></html>",
};
const next = { ...first, html: "<html><body>Newer edit</body></html>" };

test("buffer invalidates old account handles and restores only the verified owner's bytes", () => {
  const buffer = createStudioBuffer({ mode: "test" });
  const a = buffer.activate(ownerA);
  assert.deepEqual(a.retain(first), { status: "retained" });
  const b = buffer.activate(ownerB);
  assert.equal(a.isCurrent(), false);
  assert.deepEqual(a.read(projectId), { status: "session_changed" });
  assert.deepEqual(a.retain(next), { status: "session_changed" });
  assert.deepEqual(a.discard(first), { status: "session_changed" });
  assert.deepEqual(b.read(projectId), { status: "empty" });
  const foreign = { ...first, html: "<html><body>Unsaved B</body></html>" };
  assert.deepEqual(b.retain(foreign), { status: "retained" });
  buffer.invalidate();
  assert.deepEqual(b.read(projectId), { status: "session_changed" });
  const restored = buffer.activate(ownerA);
  assert.equal(restored.isCurrent(), true);
  assert.equal(a.isCurrent(), false);
  assert.deepEqual(restored.read(projectId), { status: "ok", draft: first });
  const copy = restored.read(projectId).draft;
  copy.html = "modified outside buffer";
  assert.deepEqual(restored.read(projectId), { status: "ok", draft: first });
  buffer.purge();
  assert.deepEqual(restored.read(projectId), { status: "session_changed" });
  assert.deepEqual(buffer.activate(ownerB).read(projectId), { status: "empty" });
});

test("old save confirmation cannot discard newer unsaved edits; capacity never evicts", () => {
  const buffer = createStudioBuffer({ mode: "test", maxDrafts: 1 });
  const a = buffer.activate(ownerA);
  a.retain(first);
  a.retain(next);
  assert.deepEqual(a.discard(first), { status: "newer_local_draft" });
  assert.deepEqual(a.read(projectId), { status: "ok", draft: next });
  assert.deepEqual(a.retain({ ...first, projectId: otherProject }), { status: "capacity" });
  const b = buffer.activate(ownerB);
  assert.deepEqual(b.retain(first), { status: "capacity" });
  assert.deepEqual(b.read(projectId), { status: "empty" });
  const recovered = buffer.activate(ownerA);
  assert.deepEqual(recovered.discard(next), { status: "discarded" });
  assert.deepEqual(buffer.activate(ownerB).retain(first), { status: "retained" });
});

test("buffer refuses non-test mode, email identity and malformed draft records", () => {
  assert.throws(() => createStudioBuffer());
  assert.throws(() => createStudioBuffer({ mode: "test", maxDrafts: 9 }));
  const buffer = createStudioBuffer({ mode: "test" });
  assert.throws(() => buffer.activate("owner@example.com"));
  const a = buffer.activate(ownerA);
  assert.deepEqual(a.retain({ ...first, html: "not HTML" }), { status: "invalid" });
  assert.deepEqual(a.retain({ ...first, draftVersion: 1 }), { status: "invalid" });
  assert.deepEqual(a.read(projectId), { status: "empty" });
});

test("failed account transition invalidates the old handle without deleting its work", () => {
  const buffer = createStudioBuffer({ mode: "test" });
  const a = buffer.activate(ownerA);
  assert.deepEqual(a.retain(first), { status: "retained" });
  for (const invalid of [undefined, null, "", "owner@example.com", {}]) {
    const prior = buffer.activate(ownerA);
    assert.throws(() => buffer.activate(invalid), /Verified opaque account identity required/);
    assert.equal(prior.isCurrent(), false);
    assert.deepEqual(prior.read(projectId), { status: "session_changed" });
    assert.deepEqual(prior.retain(next), { status: "session_changed" });
    assert.deepEqual(prior.discard(first), { status: "session_changed" });
  }
  assert.deepEqual(buffer.activate(ownerB).read(projectId), { status: "empty" });
  assert.deepEqual(buffer.activate(ownerA).read(projectId), { status: "ok", draft: first });
});
