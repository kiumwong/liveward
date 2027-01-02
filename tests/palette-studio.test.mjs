// #68 palette joined-Studio acceptance — extracted 2026-12-29 from
// palette-photos-studio.test.mjs (8 palette tests, assertions unchanged;
// #165 photos tests stay in Job's lane). Real studio-save-client over an
// in-memory transport; no network/inference/spend.
// joined-client evidence, not real-D1/browser evidence (Job/Dot owed).
import assert from "node:assert/strict";
import test from "node:test";
import {
  RENDERER_CSP_META,
  createStudioSaveClient,
} from "../public/workspace-runtime/studio-save-client.mjs";
import {
  PALETTE_PRESETS,
  createPaletteStudio,
  nonTokenBytes,
  parsePalette,
  renderPalettePanel,
} from "../public/join/palette-studio.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
let uuidSeq = 0;
const newId = () => `22222222-2222-4222-8222-${String(++uuidSeq).padStart(12, "0")}`;

const TOKENS =
  ":root{--bg:#f6f0e4;--surface:#efe7d8;--ink:#344b34;--muted:#5c6b5c;--accent:#71865d;--accent-ink:#ffffff;--line:#d8cfba}";
const doc = (body = "<h1>Café — “quoted” &amp; escaped</h1>") =>
  `<!doctype html><html><head><style>${TOKENS}</style></head><body>${body}</body></html>`;
const CANDIDATE = {
  "--bg": "#eff5f7",
  "--surface": "#e2edf1",
  "--ink": "#173c52",
  "--muted": "#47606e",
  "--accent": "#397a95",
  "--accent-ink": "#ffffff",
  "--line": "#c3d5dd",
};

// In-memory workspace server behind the real save client.
function harness(initialHtml, { structured = false, dropSaveResponse = false } = {}) {
  let head = {
    revisionId: newId(),
    draftVersion: 1,
    html: initialHtml,
  };
  const operations = new Map();
  const posts = [];
  let journalRecord = null;
  // A whole-page Save turns a section head into a whole-page head (#69).
  let sectionHead = structured;
  const client = createStudioSaveClient({
    mode: "test",
    newId,
    allowTransfer: () => true,
    journal: {
      read: async () => journalRecord,
      reserve: async (record) => {
        if (journalRecord) return false;
        journalRecord = record;
        return true;
      },
      clear: async (_project, op) => {
        if (journalRecord?.operationId !== op) return false;
        journalRecord = null;
        return true;
      },
    },
    transport: async (path, init) => {
      if (init.method === "GET" && path.includes("/draft/operations/")) {
        const op = path.split("/").pop();
        const recorded = operations.get(op);
        return Response.json(
          recorded ? { status: "recorded", ...recorded } : { status: "not_recorded" },
        );
      }
      if (init.method === "POST" && path.endsWith("/draft")) {
        const body = JSON.parse(init.body);
        posts.push(body);
        if (operations.has(body.operationId))
          return Response.json(operations.get(body.operationId));
        if (body.baseRevisionId !== head.revisionId || body.draftVersion !== head.draftVersion)
          return Response.json({ error: "conflict" }, { status: 409 });
        head = {
          revisionId: newId(),
          draftVersion: head.draftVersion + 1,
          html: body.document.html,
        };
        sectionHead = false;
        const receipt = { revisionId: head.revisionId, draftVersion: head.draftVersion };
        operations.set(body.operationId, receipt);
        // Applied server-side, response lost/malformed: outcome unknown.
        return dropSaveResponse ? Response.json({}) : Response.json(receipt);
      }
      if (sectionHead && path.includes("/revisions/"))
        return Response.json({
          projectId,
          revisionId: head.revisionId,
          revision: { id: "rev-" + head.revisionId, sectionContractVersion: 1, sections: [] },
          html: head.html.replace("<head>", "<head>" + RENDERER_CSP_META),
        });
      const revision = sectionHead
        ? { id: "rev-" + head.revisionId, sectionContractVersion: 1, sections: [] }
        : { id: "rev-" + head.revisionId, documentContractVersion: 1, html: head.html };
      return Response.json({
        project: {
          id: projectId,
          revisionId: head.revisionId,
          draftVersion: head.draftVersion,
          revision,
        },
      });
    },
  });
  return {
    client,
    posts,
    head: () => head,
    otherWriter(html) {
      head = { revisionId: newId(), draftVersion: head.draftVersion + 1, html };
    },
  };
}

test("#68 preview/cancel: zero saves, saved bytes identical, preview frame only", async () => {
  const h = harness(doc());
  const previews = [];
  const studio = createPaletteStudio({
    client: h.client,
    projectId,
    onPreview: (html) => previews.push(html),
  });
  assert.equal((await studio.open()).state, "current");
  const v = studio.preview(CANDIDATE);
  assert.equal(v.state, "previewing");
  assert.equal(v.canApply, true);
  assert.match(previews.at(-1), /--bg:#eff5f7/);
  assert.equal(nonTokenBytes(previews.at(-1)), nonTokenBytes(doc()));
  assert.equal(studio.cancel().state, "current");
  assert.equal(previews.at(-1), null);
  assert.equal(h.posts.length, 0);
  assert.equal(h.head().html, doc());
});

test("#68 apply once: confirmed receipt + exact reopen, copy/photos untouched, undo is a new revision", async () => {
  const body = `<h1>Café</h1><img alt="counter" src="data:image/png;base64,iVBORw0KGgo=">`;
  const h = harness(doc(body));
  let applied = null;
  const studio = createPaletteStudio({
    client: h.client,
    projectId,
    onApplied: (head) => (applied = head),
  });
  await studio.open();
  studio.previewPreset("Ocean");
  const v = await studio.apply();
  assert.equal(v.state, "applied");
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].document.documentContractVersion, 1);
  assert.equal(applied.revisionId, h.head().revisionId);
  assert.equal(applied.draftVersion, 2);
  assert.deepEqual(parsePalette(h.head().html).palette, PALETTE_PRESETS[2].palette);
  assert.equal(nonTokenBytes(h.head().html), nonTokenBytes(doc(body)));
  const undone = await studio.undoPrevious();
  assert.equal(undone.state, "applied");
  assert.equal(h.head().draftVersion, 3);
  assert.equal(parsePalette(h.head().html).palette["--bg"], "#f6f0e4");
});

test("#68 unsupported legacy site: honest gate, zero saves", async () => {
  const h = harness("<!doctype html><html><body>Legacy</body></html>");
  const studio = createPaletteStudio({ client: h.client, projectId });
  const v = await studio.open();
  assert.equal(v.state, "unsupported");
  assert.match(v.message, /available for this site yet/);
  assert.equal((await studio.apply()).state, "unsupported");
  assert.equal(h.posts.length, 0);
});

test("#69 section-based site: colours apply as one whole-page Save", async () => {
  const h = harness(doc(), { structured: true });
  const studio = createPaletteStudio({ client: h.client, projectId });
  assert.equal((await studio.open()).state, "current");
  studio.preview(CANDIDATE);
  assert.equal(h.posts.length, 0);
  assert.equal((await studio.apply()).state, "applied");
  assert.equal(h.posts.length, 1);
  assert.ok(h.posts[0].document.html);
  assert.equal(h.head().draftVersion, 2);
});

test("#68 conflict locks, reload re-previews over the other writer, never overwrites", async () => {
  const h = harness(doc("<h1>Original</h1>"));
  const studio = createPaletteStudio({ client: h.client, projectId });
  await studio.open();
  studio.preview(CANDIDATE);
  h.otherWriter(doc("<h1>Other writer</h1>"));
  const conflicted = await studio.apply();
  assert.equal(conflicted.state, "conflict");
  assert.equal(conflicted.locked, true);
  assert.equal(h.head().html, doc("<h1>Other writer</h1>"));
  const reloaded = await studio.reload();
  assert.equal(reloaded.state, "previewing");
  const applied = await studio.apply();
  assert.equal(applied.state, "applied");
  assert.match(h.head().html, /Other writer/);
  assert.equal(parsePalette(h.head().html).palette["--bg"], CANDIDATE["--bg"]);
});

test("#68 outcome-unconfirmed locks edits; check resolves with no second save", async () => {
  const h = harness(doc(), { dropSaveResponse: true });
  const studio = createPaletteStudio({ client: h.client, projectId });
  await studio.open();
  studio.preview(CANDIDATE);
  const unknown = await studio.apply();
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.locked, true);
  assert.equal(studio.preview(PALETTE_PRESETS[0].palette).state, "unknown");
  const checked = await studio.checkSave();
  assert.equal(checked.state, "applied");
  assert.equal(h.posts.length, 1);
  assert.equal(parsePalette(h.head().html).palette["--bg"], CANDIDATE["--bg"]);
});

test("#68 panel: one live region, escaped values, apply gated", async () => {
  const h = harness(doc());
  const studio = createPaletteStudio({ client: h.client, projectId });
  await studio.open();
  const html = renderPalettePanel(studio.view());
  assert.equal((html.match(/aria-live/g) ?? []).length, 1);
  assert.match(html, /data-palette-action="apply" disabled/);
  assert.doesNotMatch(html, /<script/);
});

test("#68 typing a partial colour is never clobbered and Apply stays gated", async () => {
  const h = harness(doc());
  const studio = createPaletteStudio({ client: h.client, projectId });
  await studio.open();
  const partial = { ...CANDIDATE, "--bg": "#eff" };
  // #eff is a valid shorthand; use a truly partial value:
  partial["--bg"] = "#ef";
  const v = studio.preview(partial);
  assert.equal(v.state, "invalid");
  assert.equal(v.candidate["--bg"], "#ef");
  assert.equal(v.canApply, false);
  assert.match(renderPalettePanel(v), /value="#ef"/);
  assert.equal((await studio.apply()).state, "invalid");
  assert.equal(h.posts.length, 0);
  assert.equal(studio.cancel().state, "current");
});

test("#68 a throwing save client locks as outcome-unknown, check resolves, undo is one-shot", async () => {
  const h = harness(doc());
  let failSave = true;
  const client = {
    reopen: h.client.reopen,
    check: h.client.check,
    save: async (args) => {
      if (failSave) throw new Error("network");
      return h.client.save(args);
    },
  };
  const studio = createPaletteStudio({ client, projectId });
  await studio.open();
  studio.preview(CANDIDATE);
  const v = await studio.apply();
  assert.equal(v.state, "unknown");
  assert.equal(v.locked, true);
  const checked = await studio.checkSave();
  assert.equal(checked.state, "previewing");
  failSave = false;
  assert.equal((await studio.apply()).state, "applied");
  assert.equal((await studio.undoPrevious()).state, "applied");
  assert.equal(studio.view().canUndoPrevious, false);
  assert.equal(parsePalette(h.head().html).palette["--bg"], "#f6f0e4");
});

test("#68 closed/unsupported/failed-load render message only, no blank controls (Dot HOLD #347)", async () => {
  const closed = renderPalettePanel({
    state: "closed",
    candidate: null,
    warnings: [],
    message: "",
    announcement: "",
    announcementSeq: 0,
    canApply: false,
    canCancel: false,
    canReset: false,
    canUndoPrevious: false,
    locked: false,
    recovery: null,
  });
  assert.match(closed, /Loading your site's colours/);
  assert.doesNotMatch(closed, /data-palette-token|data-palette-preset/);

  const failing = createPaletteStudio({
    client: {
      reopen: async () => ({ status: "save_in_flight" }),
      save: async () => ({}),
      check: async () => ({}),
    },
    projectId,
  });
  const failed = await failing.open();
  assert.equal(failed.state, "failed");
  const failedHtml = renderPalettePanel(failed);
  assert.match(failedHtml, /could not be loaded/);
  assert.doesNotMatch(failedHtml, /data-palette-token|data-palette-preset/);

  const structured = createPaletteStudio({
    client: {
      reopen: async () => ({ status: "unsupported_revision" }),
      save: async () => ({}),
      check: async () => ({}),
    },
    projectId,
  });
  const unsupportedHtml = renderPalettePanel(await structured.open());
  assert.match(unsupportedHtml, /available for this site yet/);
  assert.doesNotMatch(unsupportedHtml, /data-palette-token|data-palette-preset/);
});

test("#347 journal-pending on reopen surfaces Check, resolves without second Apply", async () => {
  const h = harness(doc());
  let pending = true;
  let saves = 0;
  const studio = createPaletteStudio({
    client: {
      reopen: async () => h.client.reopen(projectId),
      save: async () => {
        saves++;
        return { status: "confirmed" };
      },
      check: async () => {
        pending = false;
        return { status: "no_pending_operation" };
      },
      pending: async () => ({ pending }),
    },
    projectId,
  });
  const opened = await studio.open();
  assert.equal(opened.state, "unknown");
  assert.equal(opened.locked, true);
  assert.equal(opened.recovery.action, "check");
  const checked = await studio.checkSave();
  assert.equal(checked.state, "current");
  assert.equal(saves, 0);
});
