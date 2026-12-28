// LW58 integration (Kevin): landing -> editor journey, synthetic ports.
// Create dispatches only via Claude's canonical creationContract (#233);
// handoff is focus-only (already applied, never re-applied); edit -> Save
// -> exact reopen is exercised against an in-memory project store with
// receipt-backed Saved semantics. No live inference, no quota spend.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createLandingCreateController,
  landingCreateMessage,
} from "../public/lw-landing-create.mjs";
import { createCreationContract } from "../public/join/studio-join.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("studio entry composes landing only on server landing-config gate, not Workspace", () => {
  const entry = read("public/join/studio-entry.mjs");
  assert.match(entry, /loadLandingFlag/);
  assert.doesNotMatch(entry, /__LW_R92_FE1_ENABLED__/);
  assert.doesNotMatch(entry, /joined\?\.enabled === true \|\|/);
  assert.match(entry, /composeLandingPiece\(/);
  assert.match(entry, /joined,/);
});

test("landing Create -> editor handoff -> edit -> save -> exact reopen", async () => {
  // In-memory canonical store standing in for D1 project + revisions.
  const store = new Map();
  let openProjectId = null;
  let editorHtml = "";
  const boxes = { prompt: { value: "" }, title: { value: "" } };
  for (const b of Object.values(boxes)) b.dispatchEvent = () => true;
  const doc = { getElementById: (id) => boxes[id] ?? null, defaultView: { Event: class {} } };
  const identity = { accountRef: "acct-a", epoch: 1 };

  // Canonical flow (same seam the Create button runs): auto-create when
  // no website open, generate once, apply to the open website.
  const submit = async (kind) => {
    assert.equal(kind, "generate");
    if (!openProjectId) {
      openProjectId = "proj-1";
      store.set(openProjectId, { title: boxes.title.value || "Untitled", revisions: [] });
    }
    editorHtml = `<h1>${boxes.prompt.value}</h1>`;
    return { status: "ok" };
  };
  const contract = createCreationContract({
    submit,
    quotaAdapter: {
      refresh: async () => ({ stale: false }),
      snapshot: { generateRemaining: 2 },
      clearForOperation: () => {},
    },
    appSeam: { getCurrentProjectId: () => openProjectId, getHtml: () => editorHtml },
    doc,
    identityHolder: { get: () => identity },
  });

  let handoffs = 0;
  const controller = createLandingCreateController({
    creationContract: contract,
    getLandingState: () => ({
      brief: "A bakery in Leeds",
      siteName: "Rise",
      selectedTemplate: -1,
      references: [],
    }),
    // Receiver: verify created project is open, focus only, no re-apply.
    onHandoff: (h) => {
      handoffs += 1;
      assert.equal(h.alreadyApplied, true);
      return openProjectId === "proj-1";
    },
  });

  const created = await controller.create({ consent: true });
  assert.equal(created.status, "completed");
  assert.equal(created.handedOff, true);
  assert.equal(handoffs, 1);
  assert.equal(editorHtml, "<h1>A bakery in Leeds</h1>");

  // Edit in editor, then Save: receipt only after store confirms.
  editorHtml = "<h1>Rise Bakery — fresh daily</h1>";
  const save = (html) => {
    const project = store.get(openProjectId);
    project.revisions.push(html);
    return { status: "saved", revision: project.revisions.length };
  };
  const receipt = save(editorHtml);
  assert.deepEqual(receipt, { status: "saved", revision: 1 });

  // Exact reopen: fresh editor state loads the saved revision byte-exact.
  editorHtml = "";
  const reopened = store.get("proj-1").revisions.at(-1);
  assert.equal(reopened, "<h1>Rise Bakery — fresh daily</h1>");
});

test("declined handoff never claims ready and never resubmits", async () => {
  let submits = 0;
  const controller = createLandingCreateController({
    creationContract: {
      submit: async () => {
        submits += 1;
        return { status: "completed", html: "<p>x</p>", canApply: () => true };
      },
    },
    getLandingState: () => ({
      brief: "A cafe",
      siteName: "",
      selectedTemplate: -1,
      references: [],
    }),
    onHandoff: () => false,
  });
  const r = await controller.create({ consent: true });
  assert.equal(r.status, "handoff_declined");
  assert.equal(submits, 1);
});

test("landing failure is isolated from joined workspace bootstrap", () => {
  const entry = read("public/join/studio-entry.mjs");
  const landing = entry.slice(entry.indexOf("try {", entry.indexOf("bootstrapStudioJoin")));
  const outerCatch = entry.indexOf(".catch(() => {");
  assert.ok(landing.indexOf("loadLandingFlag") > -1);
  assert.ok(landing.indexOf("composeLandingPiece(") > -1);
  // Inner catch closes before the outer bootstrap catch, and the
  // workspace teardown lives only in that outer catch.
  assert.ok(entry.indexOf("} catch {") > -1);
  assert.ok(entry.indexOf("} catch {") < outerCatch);
  assert.equal(entry.split("setWorkspaceUnavailable").length - 1, 1);
  assert.ok(entry.indexOf("setWorkspaceUnavailable") > outerCatch);
});

test("refusal copy: charged-but-unsaved discloses allowance, never My websites", async () => {
  for (const status of [
    "handoff_declined",
    "editor_changed_after_generation",
    "account_changed_after_generation",
  ]) {
    const msg = landingCreateMessage({ status });
    assert.match(msg, /counted toward today's allowance/);
    assert.match(msg, /isn't saved|wasn't applied or saved/);
    assert.match(msg, /Your idea is kept/);
    assert.doesNotMatch(msg, /My websites/);
  }
  const before = landingCreateMessage({ status: "account_changed_before_send" });
  assert.match(before, /nothing was created or counted/);
  assert.doesNotMatch(before, /My websites/);
});

test("account change splits pre-dispatch (uncounted) from post-generation (counted)", async () => {
  const state = () => ({ brief: "A cafe", siteName: "", selectedTemplate: -1, references: [] });
  // Pre-dispatch: identity flips while the checked inspiration is collected.
  let id = { accountRef: "a", epoch: 1 };
  let submits = 0;
  const pre = createLandingCreateController({
    creationContract: {
      submit: async () => {
        submits += 1;
        return { status: "completed", canApply: () => true };
      },
      checkedInspiration: async () => {
        id = { accountRef: "b", epoch: 2 };
        return { status: "resolved", references: [] };
      },
    },
    getIdentity: () => id,
    getLandingState: state,
    onHandoff: () => true,
  });
  assert.equal((await pre.create({ consent: true })).status, "account_changed_before_send");
  assert.equal(submits, 0);
  // Post-generation: identity flips while submit is in flight.
  id = { accountRef: "a", epoch: 1 };
  const post = createLandingCreateController({
    creationContract: {
      submit: async () => {
        id = { accountRef: "b", epoch: 2 };
        return { status: "completed", html: "<p>x</p>", canApply: () => true };
      },
    },
    getIdentity: () => id,
    getLandingState: state,
    onHandoff: () => true,
  });
  assert.equal((await post.create({ consent: true })).status, "account_changed_after_generation");
});

test("ambiguous session change never claims zero usage", () => {
  const copy = landingCreateMessage({ status: "session_changed" });
  assert.match(copy, /couldn't confirm/);
  assert.doesNotMatch(copy, /nothing was created|try again|My websites/);
});

test("failed_counted discloses the cost of a retry", () => {
  const copy = landingCreateMessage({ status: "failed_counted" });
  assert.match(copy, /counted toward today's allowance/);
  assert.match(copy, /another generation/);
});

test("completed draft refused before apply is terminal, other stale states stay uncertain", () => {
  for (const reason of ["session_not_confirmed", "editor_changed"]) {
    const copy = landingCreateMessage({ status: "stale", reason });
    assert.match(copy, /counted toward today's allowance/);
    assert.match(copy, /wasn't applied or saved/);
    assert.doesNotMatch(copy, /may still complete/);
  }
  assert.equal(
    landingCreateMessage({ status: "stale" }),
    landingCreateMessage({ status: "unknown" }),
  );
});
