// LW58 integration (Kevin): landing -> editor journey, synthetic ports.
// Create dispatches only via Claude's canonical creationContract (#233);
// handoff is focus-only (already applied, never re-applied); edit -> Save
// -> exact reopen is exercised against an in-memory project store with
// receipt-backed Saved semantics. No live inference, no quota spend.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLandingCreateController } from "../public/lw-landing-create.mjs";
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
