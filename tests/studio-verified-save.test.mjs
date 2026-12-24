import assert from "node:assert/strict";
import test from "node:test";
import { createStudioBuffer } from "../src/workspace/studio-buffer.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const draft = {
  projectId,
  baseRevisionId: null,
  draftVersion: 0,
  html: "<html><body>Private draft</body></html>",
};
const binding = (owner, expiry) => ({
  status: "authenticated",
  accountRef: "w1_" + owner.repeat(43),
  expiresAt: new Date(expiry).toISOString(),
});

function fixture(expireAt) {
  let now = 1000;
  let record = null;
  let committed = null;
  let writes = 0;
  const calls = [];
  const buffer = createStudioBuffer({ mode: "test", clock: () => now });
  const owner = buffer.activateVerified(binding("A", 2000));
  assert.deepEqual(owner.retain(draft), { status: "retained" });
  const journal = {
    read: async () => record,
    reserve: async (value) => {
      record = value;
      if (expireAt === "reserve") now = 2000;
      return true;
    },
    clear: async (project, operation) => {
      if (record?.projectId !== project || record?.operationId !== operation) return false;
      record = null;
      return true;
    },
  };
  const client = (handle) =>
    createStudioSaveClient({
      mode: "test",
      contextIsCurrent: handle.isCurrent,
      allowTransfer: () => true,
      newId: () => operationId,
      journal,
      transport: async (path, init) => {
        calls.push(init.method);
        if (init.method === "POST") {
          writes++;
          const body = JSON.parse(init.body);
          assert.equal(body.document.html, draft.html);
          assert.equal(body.operationId, operationId);
          committed = {
            id: projectId,
            revisionId,
            draftVersion: 1,
            revision: {
              id: "rev-" + revisionId,
              documentContractVersion: 1,
              html: body.document.html,
            },
          };
          return {
            status: 200,
            json: async () => {
              if (expireAt === "reply") now = 2000;
              return { revisionId, draftVersion: 1 };
            },
          };
        }
        if (path.endsWith(operationId)) {
          return Response.json(
            committed
              ? { status: "recorded", revisionId, draftVersion: 1 }
              : { status: "not_recorded" },
          );
        }
        return Response.json({
          project: committed ?? {
            id: projectId,
            revisionId: null,
            draftVersion: 0,
            revision: null,
          },
        });
      },
    });
  return { buffer, owner, client, calls, pending: () => record, writes: () => writes };
}

test("verified lease expiry during reservation prevents any HTML dispatch", async () => {
  const f = fixture("reserve");
  const old = f.client(f.owner);
  assert.deepEqual(await old.save(draft), { status: "session_changed" });
  assert.deepEqual(f.calls, ["GET"]);
  assert.equal(f.writes(), 0);
  assert.equal(f.pending().operationId, operationId);
  assert.equal(Object.hasOwn(f.pending(), "html"), false);
  assert.deepEqual(f.owner.read(projectId), { status: "session_changed" });
  const other = f.buffer.activateVerified(binding("B", 3000));
  assert.deepEqual(other.read(projectId), { status: "empty" });
  const fresh = f.buffer.activateVerified(binding("A", 3000));
  assert.deepEqual(fresh.read(projectId), { status: "ok", draft });
  assert.deepEqual(await f.client(fresh).check(projectId), { status: "outcome_unconfirmed" });
  assert.equal(f.writes(), 0);
  assert.equal(f.pending().operationId, operationId);
});

test("verified lease expiry while parsing a committed reply fences old UI; same owner checks without resend", async () => {
  const f = fixture("reply");
  const old = f.client(f.owner);
  assert.deepEqual(await old.save(draft), { status: "session_changed" });
  assert.equal(f.writes(), 1);
  assert.equal(f.pending().operationId, operationId);
  assert.deepEqual(f.owner.read(projectId), { status: "session_changed" });
  const other = f.buffer.activateVerified(binding("B", 3000));
  assert.deepEqual(other.read(projectId), { status: "empty" });
  const fresh = f.buffer.activateVerified(binding("A", 3000));
  assert.deepEqual(fresh.read(projectId), { status: "ok", draft });
  const client = f.client(fresh);
  const receipt = await client.check(projectId);
  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.revisionId, revisionId);
  assert.equal(f.pending(), null);
  const reopened = await client.reopen(projectId);
  assert.equal(reopened.status, "ok");
  assert.equal(reopened.project.revision.html, draft.html);
  assert.equal(f.writes(), 1);
  assert.equal(f.owner.isCurrent(), false);
});
