import assert from "node:assert/strict";
import test from "node:test";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const receiptId = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
const html = "<html><body>Original</body></html>";
const hash = Buffer.from(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)),
).toString("hex");

function fixture({ draftVersion = 1, revisionId = receiptId, structured = false } = {}) {
  let record = {
    projectId,
    operationId,
    baseRevisionId: null,
    draftVersion: 0,
    contentHash: hash,
  };
  const calls = [];
  const journal = {
    read: async () => record,
    clear: async (project, op) => {
      if (project !== projectId || op !== record?.operationId) return false;
      record = null;
      return true;
    },
  };
  const client = createStudioSaveClient({
    mode: "test",
    journal,
    transport: async (path, init) => {
      calls.push({ path, method: init.method });
      if (path.endsWith(operationId)) {
        return Response.json({ status: "recorded", revisionId: receiptId, draftVersion: 1 });
      }
      const revision = structured
        ? { id: "rev-" + revisionId, sectionContractVersion: 1, sections: [] }
        : { id: "rev-" + revisionId, documentContractVersion: 1, html };
      return Response.json({
        project: { id: projectId, revisionId, draftVersion, revision },
      });
    },
  });
  return { client, calls, pending: () => record };
}

test("same-version different revision is uncertain, never clears the pending save", async () => {
  for (const structured of [false, true]) {
    const { client, calls, pending } = fixture({ revisionId: otherId, structured });
    assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
    assert.equal(pending().operationId, operationId);
    assert.ok(calls.every(({ method }) => method === "GET"));
  }
});

test("newer structured pointer settles the old receipt without sending HTML", async () => {
  const { client, calls, pending } = fixture({
    draftVersion: 2,
    revisionId: otherId,
    structured: true,
  });
  assert.deepEqual(await client.check(projectId), {
    status: "newer_revision",
    revisionId: otherId,
    draftVersion: 2,
  });
  assert.equal(pending(), null);
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("receipt pointing to its own non-document revision cannot confirm HTML", async () => {
  const { client, pending } = fixture({ structured: true });
  assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
  assert.equal(pending().operationId, operationId);
});
