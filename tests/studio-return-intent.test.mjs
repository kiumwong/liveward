import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMyWebsitesReturn } from "../public/studio-return-intent.mjs";

function fixture(hash = "#my-websites") {
  const location = { hash, pathname: "/", search: "?demo=1" };
  const calls = [];
  const history = {
    state: { existing: true },
    replaceState(state, title, url) {
      calls.push({ state, title, url });
      location.hash = "";
    },
  };
  return { location, history, calls };
}

test("dashboard success consumes the fixed return intent once", () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  assert.equal(intent.status(), "pending");
  assert.equal(intent.onDashboardShown(), true);
  assert.equal(intent.status(), "none");
  assert.equal(intent.onDashboardShown(), false);
  assert.deepEqual(f.calls, [{ state: { existing: true }, title: "", url: "/?demo=1" }]);
});

test("explicit Home consumes a still-pending return, including after failed dashboard load", () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  assert.equal(intent.status(), "pending");
  assert.deepEqual(f.calls, []);
  assert.equal(intent.onHomeChosen(), true);
  assert.equal(createMyWebsitesReturn(f).status(), "none");
});

test("non-dashboard destinations are not consumed or rewritten", () => {
  for (const hash of ["", "#studioMain", "#inspiration"]) {
    const f = fixture(hash);
    const intent = createMyWebsitesReturn(f);
    assert.equal(intent.status(), "none");
    assert.equal(intent.onDashboardShown(), false);
    assert.equal(intent.onHomeChosen(), false);
    assert.deepEqual(f.calls, []);
  }
});

test("new navigation hash is preserved if it supersedes the captured intent", () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  f.location.hash = "#inspiration";
  assert.equal(intent.onHomeChosen(), true);
  assert.equal(intent.status(), "none");
  assert.deepEqual(f.calls, []);
  assert.equal(f.location.hash, "#inspiration");
});

test("history replacement failure does not prevent a current-document navigation", () => {
  const f = fixture();
  f.history.replaceState = () => {
    throw Error("History unavailable");
  };
  const intent = createMyWebsitesReturn(f);
  assert.equal(intent.onHomeChosen(), true);
  assert.equal(intent.status(), "none");
  assert.equal(intent.onHomeChosen(), false);
});

test("route waits for successful refresh and stage display before clearing the address", async () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  let release;
  const refreshed = new Promise((r) => (release = r));
  let shows = 0;
  const routed = intent.routeDashboard({
    refresh: () => refreshed,
    show: () => {
      shows++;
      return true;
    },
  });
  assert.equal(intent.status(), "pending");
  assert.equal(shows, 0);
  release();
  assert.equal(await routed, true);
  assert.equal(shows, 1);
  assert.equal(intent.status(), "none");
});

test("explicit Home during return refresh cannot send the person back into the dashboard", async () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  let release;
  const refreshed = new Promise((r) => (release = r));
  let shows = 0;
  const routed = intent.routeDashboard({
    refresh: () => refreshed,
    show: () => {
      shows++;
      return true;
    },
  });
  intent.onHomeChosen();
  release();
  assert.equal(await routed, false);
  assert.equal(shows, 0);
  // A later deliberate dashboard visit still works.
  assert.equal(await intent.routeDashboard({ refresh: async () => {}, show: () => true }), true);
});

test("failed refresh or absent stage leaves the return pending for recovery", async () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  await assert.rejects(
    intent.routeDashboard({
      refresh: async () => {
        throw Error("Unavailable");
      },
      show: () => assert.fail("stage should not show"),
    }),
    /Unavailable/,
  );
  assert.equal(await intent.routeDashboard({ refresh: async () => {}, show: () => false }), false);
  assert.equal(intent.status(), "pending");
  assert.deepEqual(f.calls, []);
});

test("a subsequent navigation hash wins even while the original refresh is pending", async () => {
  const f = fixture();
  const intent = createMyWebsitesReturn(f);
  let release;
  const refreshed = new Promise((r) => (release = r));
  const routed = intent.routeDashboard({
    refresh: () => refreshed,
    show: () => assert.fail("stale return should not show"),
  });
  f.location.hash = "#inspiration";
  release();
  assert.equal(await routed, false);
  assert.deepEqual(f.calls, []);
});

test("actual Studio route and both browser fixtures carry the return helper", () => {
  const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const entry = read("public/lw-landing-entry.mjs");
  assert.match(entry, /import \{ createMyWebsitesReturn \} from "\.\/studio-return-intent\.mjs"/);
  assert.match(entry, /returnIntent.routeDashboard\(/);
  assert.match(entry, /returnIntent.onHomeChosen\(\)/);
  assert.match(entry, /getElementById\("homeButton"\)/);
  for (const path of ["scripts/browser-quality.mjs", "scripts/browser-public-auth.mjs"]) {
    assert.match(read(path), /"studio-return-intent\.mjs"/);
  }
});
