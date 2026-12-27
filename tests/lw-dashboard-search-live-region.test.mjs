import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const mount = fs.readFileSync(new URL("../public/workspace-mount.mjs", import.meta.url), "utf8");
// ChatGPT ruling Dec 24: one shared polite live region, no second.
// Visible search count is ordinary text; settled results announce
// through #workspaceSaveStatus only while the dashboard is active.
test("dashboard search uses the one shared announcer, count is ordinary text", () => {
  assert.doesNotMatch(mount, /id="lw-workspace-project-search-status" role=/);
  assert.match(mount, /id="workspaceSaveStatus" role="status" aria-atomic="true"/);
  assert.equal((mount.match(/role="status"/g) || []).length, 1);
  assert.match(mount, /aria-describedby="lw-workspace-project-search-status"/);
  assert.match(mount, /dashboardActive\(\)/);
  assert.match(mount, /cancelSearchAnnouncement\(\)/);
  assert.match(mount, /No websites match your search/);
  assert.match(mount, /Search cleared\./);
});
