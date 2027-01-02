// AI refinement fix (founder report Dec 31: "AI refinement doesn't
// work"): readiness must not depend on the Create brief, every non-ok
// joined outcome must map to visible truthful panel copy, the 48,000
// outbound cap must refuse before dispatch, embedded images in
// srcset/CSS must be held back, and section sites must warn before a
// whole-page refinement converts them. Mocked only — no real generation.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  REFINE_HTML_MAX,
  isSectionBasedHtml,
  refineOutcomeCopy,
  refineReadiness,
} from "../public/refine-presentation.mjs";
import { holdLocalImages, restoreLocalImages } from "../public/curated-detection.js";
import { createMountedBoundGeneration } from "../public/join/studio-join.mjs";

const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
const ready = {
  joinedMode: true,
  projectId: "p1",
  draftRevision: 3,
  instruction: "Make the hero warmer",
};

test("readiness: reopened site + typed instruction enables Refine without any Create brief", () => {
  const r = refineReadiness(ready);
  assert.equal(r.enabled, true);
  assert.match(r.message, /Nothing changes until you apply/);
});

test("readiness: each disabled state has a distinct visible reason", () => {
  const cases = [
    [{ ...ready, inFlight: true }, "in_flight", /Refining/],
    [{ ...ready, busy: true }, "busy", /Wait for the current operation/],
    [{ ...ready, joinedMode: false, auth: false }, "sign_in_required", /Sign in/],
    [{ ...ready, projectId: null }, "no_website", /Create or open a website/],
    [{ ...ready, draftRevision: 0 }, "no_website", /Create or open a website/],
    [{ ...ready, candidate: true }, "candidate_pending", /Apply or discard the candidate/],
    [{ ...ready, pendingEdits: true }, "pending_edits", /Commit or discard your HTML edits/],
    [{ ...ready, instruction: "  " }, "empty_instruction", /Describe the change/],
    [{ ...ready, instruction: "x".repeat(4001) }, "instruction_too_long", /Shorten the change/],
    [
      { ...ready, outboundLength: REFINE_HTML_MAX + 1 },
      "page_too_large",
      /too large for AI refinement.*Nothing was sent/s,
    ],
  ];
  for (const [input, reason, pattern] of cases) {
    const r = refineReadiness(input);
    assert.equal(r.enabled, false, reason);
    assert.equal(r.reason, reason);
    assert.match(r.message, pattern, reason);
  }
  assert.equal(refineReadiness({ ...ready, outboundLength: REFINE_HTML_MAX }).enabled, true);
});

test("section-based sites warn before whole-page refinement, enabled or not", () => {
  const html = '<html><body data-liveward-theme="1"><h1>Hi</h1></body></html>';
  assert.equal(isSectionBasedHtml(html), true);
  assert.equal(isSectionBasedHtml("<html><body><h1>Hi</h1></body></html>"), false);
  assert.match(refineReadiness({ ...ready, sectionBased: true }).message, /section-based/);
  assert.match(
    refineReadiness({ ...ready, sectionBased: true, instruction: "" }).message,
    /Describe the change.*section-based/s,
  );
});

test("every non-ok joined outcome maps to visible copy; ok maps to null", () => {
  assert.equal(refineOutcomeCopy({ status: "ok" }), null);
  const outcomes = [
    { status: "local_busy" },
    { status: "blocked", reason: "empty_instruction" },
    { status: "blocked", reason: "instruction_too_long" },
    { status: "blocked", reason: "no_website" },
    { status: "blocked", reason: "candidate_pending" },
    { status: "blocked", reason: "pending_edits" },
    { status: "blocked", reason: "page_too_large", outboundLength: 90000 },
    { status: "blocked", reason: "page_incomplete" },
    { status: "blocked", reason: "editor_owner_unverified" },
    { status: "blocked", reason: "unverified" },
    { status: "blocked", reason: "account_changed" },
    { status: "blocked", reason: "account_check_pending" },
    { status: "blocked", reason: "editor_changed" },
    { status: "blocked", reason: "generation_in_flight" },
    { status: "blocked", reason: "seam_missing" },
    { status: "blocked", reason: "something_new" },
    { status: "stale", reason: "editor_changed" },
    { status: "stale", reason: "session_not_confirmed" },
    { status: "editor_changed" },
    { status: "session_changed" },
    { status: "invalid_input" },
    { status: "invalid_operation" },
    { status: "active" },
    { status: "conflict" },
    { status: "replay" },
    { status: "limit", reason: "personal_refine" },
    { status: "failed_counted" },
    { status: "sign_in_required" },
    { status: "forbidden" },
    { status: "unavailable" },
    { status: "disabled" },
    { status: "unknown", reason: "outcome_unconfirmed" },
    { status: "totally_unknown_status" },
    {},
    null,
  ];
  for (const outcome of outcomes) {
    const copy = refineOutcomeCopy(outcome);
    assert.equal(typeof copy, "string", JSON.stringify(outcome));
    assert.ok(copy.length > 20, JSON.stringify(outcome));
    assert.doesNotMatch(copy, /press Create/i, JSON.stringify(outcome));
  }
});

test("quota copy is truthful: counted only when the status says so", () => {
  assert.match(refineOutcomeCopy({ status: "failed_counted" }), /counted toward today's allowance/);
  assert.match(refineOutcomeCopy({ status: "unknown" }), /may have counted/);
  for (const outcome of [
    { status: "invalid_input" },
    { status: "active" },
    { status: "conflict" },
    { status: "unavailable" },
    { status: "session_changed" },
    { status: "stale", reason: "editor_changed" },
  ])
    assert.doesNotMatch(refineOutcomeCopy(outcome), /\bcounted\b/, JSON.stringify(outcome));
  // Local refusals may say nothing was sent; server outcomes may not.
  assert.match(
    refineOutcomeCopy({ status: "blocked", reason: "page_too_large", outboundLength: 90000 }),
    /90,000.*48,000.*Nothing was sent/s,
  );
  assert.doesNotMatch(refineOutcomeCopy({ status: "invalid_input" }), /Nothing was sent/);
});

test("hold covers img src, srcset, source, poster and CSS url(data:) and restores exactly", () => {
  const photo = "data:image/jpeg;base64," + "A".repeat(5000);
  const cssPhoto = "data:image/png;base64," + "B".repeat(4000);
  const html =
    `<html><head><style>.hero{background:url("${cssPhoto}")}.x{background:url(data:image/gif;base64,R0lGODlh)}</style></head>` +
    `<body><img src="${photo}" srcset="${photo} 1x, ${photo} 2x" alt="Shop">` +
    `<picture><source srcset="${photo}"><img src="/x.jpg" alt=""></picture>` +
    `<video poster="${photo}"></video>` +
    `<div style="background-image:url('${cssPhoto}')"></div></body></html>`;
  const { html: outbound, held } = holdLocalImages(html);
  assert.ok(!outbound.includes("AAAA"), "img/srcset bytes held");
  assert.ok(!outbound.includes("BBBB"), "CSS bytes held");
  assert.ok(!outbound.includes("R0lGODlh"), "unquoted CSS bytes held");
  assert.ok(held.length >= 5);
  // Restore is content-exact; attribute order / CSS quoting normalize,
  // as they already did for img src.
  const restored = restoreLocalImages(outbound, held);
  assert.ok(!restored.includes("liveward-local-"), "no placeholder survives restore");
  assert.ok(restored.includes(photo), "photo bytes restored");
  assert.ok(restored.includes(cssPhoto), "CSS photo bytes restored");
  assert.ok(restored.includes('alt="Shop"'), "other attributes preserved");
  // Non-data images are untouched.
  const plain =
    '<html><body><img src="https://example.com/a.jpg" srcset="https://example.com/a.jpg 1x"></body></html>';
  assert.deepEqual(holdLocalImages(plain), { html: plain, held: [] });
});

const A = {
  status: "active",
  epoch: 1,
  accountRef: "w1_" + "a".repeat(43),
  expiresAt: Date.now() + 600000,
};

function mounted({ preflight, response } = {}) {
  let fetches = 0;
  let identity = A;
  const gen = createMountedBoundGeneration({
    fetchFn: async () => {
      fetches++;
      return response
        ? response()
        : Response.json({ status: "completed", html: "<html><body>New</body></html>" });
    },
    getIdentity: () => identity,
    getOwner: () => identity,
    seam: {
      refinePreflight: preflight,
      captureCanonicalGeneration(kind) {
        return {
          input: { kind, prompt: "Make it warmer", html: "<html><body>Old</body></html>" },
          isCurrent: () => true,
          receive: () => true,
        };
      },
    },
  });
  return { gen, fetches: () => fetches, setIdentity: (v) => (identity = v) };
}

test("joined preflight refusals dispatch nothing and keep their distinct reason", async () => {
  for (const reason of ["empty_instruction", "candidate_pending", "pending_edits", "no_website"]) {
    const f = mounted({ preflight: () => ({ ok: false, reason }) });
    const r = await f.gen.submit("refine");
    assert.deepEqual({ status: r.status, reason: r.reason }, { status: "blocked", reason });
    assert.equal(f.fetches(), 0, reason);
    assert.match(refineOutcomeCopy(r), /\S/);
  }
  const big = mounted({
    preflight: () => ({ ok: false, reason: "page_too_large", outboundLength: 123456 }),
  });
  const r = await big.gen.submit("refine");
  assert.equal(r.outboundLength, 123456);
  assert.equal(big.fetches(), 0);
  assert.match(refineOutcomeCopy(r), /123,456/);
});

test("double submit while refining is local_busy and dispatches once", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const f = mounted({
    preflight: () => ({ ok: true }),
    response: async () => {
      await gate;
      return Response.json({ status: "completed", html: "<html><body>New</body></html>" });
    },
  });
  const first = f.gen.submit("refine");
  const second = await f.gen.submit("refine");
  assert.equal(second.status, "local_busy");
  assert.match(refineOutcomeCopy(second), /already running/);
  release();
  assert.equal((await first).status, "ok");
});

test("account switch mid-refine never applies and maps to session copy", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const f = mounted({
    preflight: () => ({ ok: true }),
    response: async () => {
      await gate;
      return Response.json({ status: "completed", html: "<html><body>New</body></html>" });
    },
  });
  const pending = f.gen.submit("refine");
  f.setIdentity({ ...A, epoch: 2, accountRef: "w1_" + "b".repeat(43) });
  release();
  const r = await pending;
  assert.notEqual(r.status, "ok");
  assert.match(refineOutcomeCopy(r), /changed|session/i);
});

test("wiring: readiness recomputes on render/input/reopen and never reads the Create brief", () => {
  const app = read("public/app.js");
  const readiness = app.slice(
    app.indexOf("function currentRefineReadiness"),
    app.indexOf("function updateCreationReady"),
  );
  assert.doesNotMatch(readiness, /\$\("prompt"\)/);
  assert.match(app, /updateRefineReady\(\);\n\}/); // render() tail
  assert.match(app, /\$\("refineInput"\)\.addEventListener\("input"[\s\S]*?updateRefineReady\(\)/);
  assert.match(app, /setCanonicalBrief:[\s\S]*?updateCreationReady\(\)/);
  assert.match(app, /refinePreflight: \(\) => refinePreflight\(\)/);
  assert.match(app, /setRefineInFlight:/);
  // Regression (hosted validate, Jan 1): the wrapper marks this submission
  // in flight before dispatch, so preflight must ignore its own flag or
  // every joined refinement refuses itself and no request is sent. The
  // Gemini native journey covers the end-to-end dispatch.
  assert.match(app, /currentRefineReadiness\(\{ ignoreOwnInFlight: true \}\)/);
  assert.match(app, /inFlight: ignoreOwnInFlight \? false : joinedRefineInFlight/);
  assert.match(app, /outbound\.html\.length > REFINE_HTML_MAX/);
  const join = read("public/join/studio-join.mjs");
  assert.match(join, /seam\.refinePreflight\(\)/);
  assert.match(join, /if \(kind !== "refine" && noWebsiteOpen\(r\)\)/);
  assert.match(join, /showRefine\(refineOutcomeCopy\(r\)\)/);
  assert.match(join, /refineSubmitting/);
  const html = read("public/index.html");
  assert.match(html, /id="refineHint"/);
  assert.match(html, /id="refineError"/);
});
