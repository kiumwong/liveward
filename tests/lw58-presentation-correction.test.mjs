// #227 single presentation correction (Kevin, 2026-12-26): Job's
// ordinary-navigation captures on #235 0f7ec119 (8096697364) + Dot
// FULL HOLD (8096708735). Source-contract regressions; ordinary
// 1440/390 verification is Job's, ChatGPT R9.2 + Dot review separate.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("joined dashboard is the mount stage; legacy temporary view never co-renders", () => {
  const app = read("public/app.js");
  assert.match(app, /\$\("projectsView"\)\.hidden = joinedMount \? true/);
  assert.match(app, /mountEl\.hidden = name !== "projects" && name !== "editor"/);
  const mount = read("public/workspace-mount.mjs");
  assert.match(mount, /section\.hidden = !!editorEl\?\.hidden/);
});

test("signed-in account panel never asks to sign in", () => {
  const join = read("public/join/studio-join.mjs");
  assert.match(join, /paintSignin\(!!next\)/);
  assert.match(join, /"Signed in"/);
  assert.doesNotMatch(join, /Your websites are saved to your account/);
  const app = read("public/app.js");
  assert.doesNotMatch(app, /Sign in with Google to access your private websites/);
});

test("dashboard with no active project is neutral; unknown usage stays off it", () => {
  const mount = read("public/workspace-mount.mjs");
  assert.match(mount, /Choose a website to open, or create a new one\./);
  assert.match(mount, /quota\?\.mounted && quota\.known && !joinedQuotaVisible/);
});

test("consent visible label equals accessible name and instruction quote", () => {
  const mount = read("public/workspace-mount.mjs");
  assert.doesNotMatch(mount, /Include embedded images in private cloud save/);
  assert.match(mount, /aria-label", "Include embedded images in my private saved website"/);
  const bridge = read("scripts/lib/joined-studio-bridge.mjs");
  assert.doesNotMatch(bridge, /Include embedded images in private cloud save/);
});

test("editor to My websites return refreshes list, no editor-control bleed", () => {
  const app = read("public/app.js");
  assert.match(app, /liveward:stage/);
  const mount = read("public/workspace-mount.mjs");
  assert.match(mount, /addEventListener\?\.\("liveward:stage"/);
  assert.match(mount, /mountStage === "projects"\)\s*\n?\s*refreshProjects\(\)/);
  assert.match(mount, /saveBtn\.hidden = onDashboard \|\|/);
  assert.match(mount, /consentLabel\.hidden =\s*\n?\s*mountStage === "projects"/);
  // Failed refresh under matched identity keeps the loaded list.
  assert.doesNotMatch(
    mount,
    /result\.action !== "accept" \|\| !Array\.isArray\(result\.projects\)\) \{\s*\n\s*listEl\.innerHTML = "";/,
  );
});

test("dashboard status stays neutral after saving an active project", () => {
  const mount = read("public/workspace-mount.mjs");
  // Dot 8100859285 sub-check: externalSaveLabel ("Saved") must not
  // override neutral dashboard copy on the projects stage.
  assert.match(
    mount,
    /mountStage === "projects"\s*\n\s*\? \/\/ #227 \(Dot 8100859285\)[\s\S]*?"Choose a website to open, or create a new one\."\s*\n\s*: \(externalSaveLabel \?\?/,
  );
});

test("failed list refresh labels retained list last-known with retry", () => {
  const mount = read("public/workspace-mount.mjs");
  assert.match(mount, /id="workspaceListRetry"[^>]*>Retry loading your websites</);
  assert.match(mount, /any list shown is last-known and unconfirmed/);
  assert.match(mount, /listRetryBtn\.hidden = !listRefreshFailed || listRevisionMismatch/);
  assert.match(mount, /listRetryBtn\.addEventListener\("click"/);
  // Success and identity loss/switch clear the failure state.
  assert.match(
    mount,
    /listRefreshFailed = false;\s*\n\s*listRevisionMismatch = false;\s*\n\s*listFailedAccountRef = null;\s*\n\s*listEl\.innerHTML = "";/,
  );
  assert.match(mount, /currentAccountRef !== listFailedAccountRef/);
  // Transport failure no longer wipes the retained list.
  assert.doesNotMatch(mount, /Couldn't load your websites — try again/);
});

test("overlapping refresh sequence guard + two-tab reopen (ChatGPT 8102440715)", () => {
  const mount = read("public/workspace-mount.mjs");
  assert.match(mount, /let listReadSequence = 0;/);
  assert.match(mount, /reason: "superseded"/);
  assert.match(mount, /id="workspaceListReopen"[^>]*>Reopen newer saved version</);
  assert.match(mount, /result\.reason === "stale_history" && !!canonicalHead/);
  // Dirty edits route to explicit conflict choice, never implicit discard.
  assert.match(mount, /listReopenBtn\.addEventListener\("click"/);
  assert.match(
    mount,
    /canonicalConflict = true;\s*\n\s*externalSaveLabel = "A newer version exists/,
  );
  // Main #205 sampling disclosure preserved in reconciled app.js.
  const app = read("public/app.js");
  assert.match(app, /function samplingNote\(e\)/);
  assert.match(app, /Browser layout measured on sampled styles/);
});

test("dashboard entry refreshes quota, not only the project list", () => {
  const join = read("public/join/studio-join.mjs");
  assert.match(
    join,
    /addEventListener\?\.\("liveward:stage"[\s\S]{0,200}detail === "projects"[\s\S]{0,120}quotaAdapter\.refresh\(\)/,
  );
});
