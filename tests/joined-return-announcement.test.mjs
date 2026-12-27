import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLiveRegion, createQuotaFetchAdapter } from "../public/join/studio-join.mjs";

const fixture = () => {
  const attributes = new Map();
  const classes = new Set();
  const el = {
    id: "joinLiveRegion",
    hidden: true,
    textContent: "",
    style: { display: "none" },
    classList: {
      toggle: (name, enabled) => (enabled ? classes.add(name) : classes.delete(name)),
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
  };
  const live = createLiveRegion({ getElementById: () => el });
  return { live, el, attributes, classes };
};
const usage = "1 generation and 2 refinements remaining today.";
const current = (announcement = usage) => ({
  restored: true,
  saveLabel: "Saved",
  quotaResult: { stale: false, presented: { announcement }, quotaCopyVisible: true },
});

test("completed restore and paired quota result are announced together in one atomic region", () => {
  const { live, el, attributes, classes } = fixture();
  live.announce("Checking saved website…");
  live.announce("Saved");
  live.announce(usage);
  assert.equal(live.announceRestoredSave(current()), true);
  assert.equal(el.textContent, `Saved. ${usage}`);
  assert.equal(el.hidden, false);
  assert.equal(attributes.get("aria-live"), "polite");
  assert.equal(attributes.get("aria-atomic"), "true");
  assert.equal(attributes.get("role"), "status");
  assert.ok(classes.has("lw-restored-save-announcement"));
  live.announce("Please check your connection.");
  assert.equal(classes.has("lw-restored-save-announcement"), false);
  assert.equal(el.textContent, "Please check your connection.");
});

test("a current unknown quota message is preserved alongside a verified Saved result", () => {
  const { live, el } = fixture();
  const unknown = "Daily usage is unavailable right now.";
  live.announce(unknown);
  assert.equal(live.announceRestoredSave(current(unknown)), true);
  assert.equal(el.textContent, `Saved. ${unknown}`);
});

test("restore presentation cannot promote unconfirmed Saved or stale quota", () => {
  const { live, el } = fixture();
  for (const options of [
    { ...current(), restored: false },
    { ...current(), saveLabel: "Not saved yet" },
    { ...current(), saveLabel: "Check save status" },
    { ...current(), quotaResult: { stale: true } },
    { ...current(), quotaResult: null },
    {
      ...current(),
      quotaResult: { stale: false, presented: { announcement: "" } },
    },
  ]) {
    live.announce(usage);
    assert.equal(live.announceRestoredSave(options), false);
    assert.equal(el.textContent, usage);
  }
});

test("restore presentation does not overwrite a newer announcement", () => {
  const { live, el } = fixture();
  live.announce(usage);
  live.announce("You have signed out.");
  assert.equal(live.announceRestoredSave(current()), false);
  assert.equal(el.textContent, "You have signed out.");
});

test("restated return announcement is visually clipped, not removed from the accessibility tree", () => {
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const match = css.match(
    /html\[data-workspace-mount="on"\] #joinLiveRegion\.lw-restored-save-announcement \{([^}]+)\}/,
  );
  assert.ok(match);
  assert.match(match[1], /position: absolute;/);
  assert.match(match[1], /clip-path: inset\(50%\);/);
  assert.doesNotMatch(match[1], /display:\s*none|visibility:\s*hidden/);
});

test("quota dedupe retains atomic Saved truth after identical quota revalidation", async () => {
  const { live, el, classes } = fixture();
  const view = {
    status: "known",
    known: true,
    generateCap: 2,
    generateRemaining: 1,
    refineCap: 3,
    refineRemaining: 2,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: 20,
    sharedComputeExhausted: false,
    inFlight: false,
    guestGenerationEnabled: false,
    resetAtUtc: "2026-12-23T00:00:00.000Z",
    observedAtMs: Date.parse("2026-12-22T23:59:00Z"),
  };
  const visible = {
    isConnected: true,
    hidden: false,
    getClientRects: () => [1],
  };
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => view,
      refresh: async () => ({ status: "updated" }),
      clear() {},
    },
    presentation: { element: visible, render() {} },
    announce: live.announce,
  });
  const first = await adapter.refresh();
  assert.equal(first.known, true);
  assert.match(first.presented.announcement, /1 of 2 used today, 1 left/);
  assert.equal(el.textContent, first.presented.announcement);
  assert.ok(classes.has("lw-restored-save-announcement"));
  adapter.identitySwitch({ checking: true });
  live.announce("Saved");
  const quotaResult = await adapter.refresh({
    presentFinal: (result) =>
      live.announceRestoredSave({ restored: true, saveLabel: "Saved", quotaResult: result }),
  });
  assert.equal(quotaResult.known, true);
  assert.equal(quotaResult.presented.announcement, first.presented.announcement);
  assert.equal(el.textContent, `Saved. ${first.presented.announcement}`);
  assert.ok(classes.has("lw-restored-save-announcement"));
  // Even an unchanged message needs a visible fallback if its panel is hidden.
  visible.hidden = true;
  const fallback = await adapter.refresh();
  assert.equal(fallback.quotaCopyVisible, false);
  assert.equal(el.textContent, first.presented.announcement);
  assert.equal(classes.has("lw-restored-save-announcement"), false);
});

test("visible quota fallback and unrelated error remain visible", async () => {
  const { live, el, classes } = fixture();
  const adapter = createQuotaFetchAdapter({
    quotaClient: { readView: () => null, refresh: async () => ({ status: "unknown" }) },
    presentation: {
      element: { isConnected: true, hidden: true, getClientRects: () => [] },
      render() {},
    },
    announce: live.announce,
  });
  const quotaResult = await adapter.refresh();
  assert.equal(quotaResult.quotaCopyVisible, false);
  assert.equal(classes.has("lw-restored-save-announcement"), false);
  assert.ok(live.announceRestoredSave({ restored: true, saveLabel: "Saved", quotaResult }));
  assert.equal(classes.has("lw-restored-save-announcement"), false);
  live.announce("Please check your connection.");
  assert.equal(
    live.announceRestoredSave({ restored: true, saveLabel: "Saved", quotaResult }),
    false,
  );
  assert.equal(el.textContent, "Please check your connection.");
  assert.equal(classes.has("lw-restored-save-announcement"), false);
});

function pairedReturnFixture({ visible = true } = {}) {
  const { live, el, classes } = fixture();
  let view = {
    status: "known",
    known: true,
    generateCap: 2,
    generateRemaining: 1,
    refineCap: 3,
    refineRemaining: 2,
    sharedAttemptCap: 25,
    sharedAttemptsRemaining: 20,
    sharedComputeExhausted: false,
    inFlight: false,
    guestGenerationEnabled: false,
    resetAtUtc: "2026-12-23T00:00:00.000Z",
    observedAtMs: Date.parse("2026-12-22T23:59:00Z"),
  };
  let outcome = { status: "updated" };
  const writes = [];
  let text = el.textContent;
  Object.defineProperty(el, "textContent", {
    get: () => text,
    set: (value) => {
      text = value;
      if (value) writes.push(value);
    },
  });
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => view,
      refresh: async () => outcome,
      clear() {},
    },
    presentation: {
      element: { isConnected: true, hidden: !visible, getClientRects: () => (visible ? [1] : []) },
      render() {},
    },
    announce: live.announce,
    clearAnnouncement: live.clearQuotaAnnouncement,
  });
  const setView = (next) => {
    view = { ...view, ...next };
  };
  const setOutcome = (next) => {
    outcome = next;
  };
  const presentFinal = (quotaResult) =>
    live.announceRestoredSave({
      restored: true,
      saveLabel: "Saved",
      quotaResult,
    });
  return { live, el, classes, writes, adapter, setView, setOutcome, presentFinal };
}

test("changed actual quota on completed return is announced only once, combined with Saved", async () => {
  const { live, writes, adapter, setView, presentFinal } = pairedReturnFixture();
  const first = await adapter.refresh();
  assert.equal(first.known, true);
  assert.match(first.presented.announcement, /1 of 2 used today, 1 left/);
  adapter.identitySwitch({ checking: true });
  live.announce("Saved");
  writes.length = 0;
  setView({ generateRemaining: 0 });
  const next = await adapter.refresh({ presentFinal });
  assert.equal(next.known, true);
  assert.match(next.presented.announcement, /2 of 2 used today/);
  assert.notEqual(next.presented.announcement, first.presented.announcement);
  assert.deepEqual(writes, [`Saved. ${next.presented.announcement}`]);
  // Delivered combined copy participates in ordinary dedupe when a newer
  // unrelated status occupies the live region (there is no quota text to clear).
  live.announce("Website restored.");
  writes.length = 0;
  await adapter.refresh();
  assert.deepEqual(writes, []);
  setView({ generateRemaining: 2 });
  const ordinary = await adapter.refresh();
  assert.deepEqual(writes, [ordinary.presented.announcement]);
});

test("paired unknown quota stays honest and visible when its canonical panel is absent", async () => {
  const { live, writes, classes, adapter, setOutcome, presentFinal } = pairedReturnFixture({
    visible: false,
  });
  await adapter.refresh();
  adapter.identitySwitch({ checking: true });
  live.announce("Saved");
  writes.length = 0;
  setOutcome({ status: "unknown" });
  const next = await adapter.refresh({ presentFinal });
  assert.equal(next.known, false);
  assert.equal(next.quotaCopyVisible, false);
  assert.match(next.presented.announcement, /usage unavailable/);
  assert.deepEqual(writes, [`Saved. ${next.presented.announcement}`]);
  assert.equal(classes.has("lw-restored-save-announcement"), false);
});

test("a newer unrelated error is not overwritten by deferred returned quota, and ordinary refresh recovers", async () => {
  const { live, el, writes, adapter, setView, presentFinal } = pairedReturnFixture();
  await adapter.refresh();
  adapter.identitySwitch({ checking: true });
  live.announce("Please check your connection.");
  writes.length = 0;
  setView({ generateRemaining: 0 });
  const next = await adapter.refresh({ presentFinal });
  assert.equal(next.known, true);
  assert.deepEqual(writes, []);
  assert.equal(el.textContent, "Please check your connection.");
  // Rejected publication did not consume normal quota dedupe.
  await adapter.refresh();
  assert.deepEqual(writes, [next.presented.announcement]);
});

test("neutral revalidation clears only previous quota-origin text; fresh identical status can republish", async () => {
  const { live, el, writes, adapter } = pairedReturnFixture();
  const first = await adapter.refresh();
  assert.equal(el.textContent, first.presented.announcement);
  const pending = adapter.refresh();
  assert.equal(el.textContent, "", "prior quota text cleared before transport settles");
  await pending;
  assert.equal(el.textContent, first.presented.announcement);
  live.announce("Your connection was interrupted.");
  const unknown = adapter.refresh();
  assert.equal(el.textContent, "Your connection was interrupted.");
  writes.length = 0;
  await unknown;
  assert.deepEqual(writes, [], "same quota does not displace unrelated newer error");
  adapter.identitySwitch({ checking: true });
  assert.equal(el.textContent, "Your connection was interrupted.");
  await adapter.refresh();
  assert.equal(
    el.textContent,
    first.presented.announcement,
    "fresh quota can announce after invalidation",
  );
});

test("identity invalidation clears combined quota text, and ignores late deferred result", async () => {
  const { live, el, writes } = pairedReturnFixture();
  let resolveRefresh;
  const adapter = createQuotaFetchAdapter({
    quotaClient: {
      readView: () => null,
      refresh: () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
      clear() {},
    },
    announce: live.announce,
    clearAnnouncement: live.clearQuotaAnnouncement,
  });
  const combinedUnknown = current("Daily usage is unavailable right now.");
  live.announce("Saved");
  assert.ok(live.announceRestoredSave(combinedUnknown));
  const pending = adapter.refresh({
    presentFinal: () => assert.fail("stale result must not publish"),
  });
  assert.equal(el.textContent, "");
  adapter.identitySwitch();
  assert.doesNotMatch(el.textContent, /Saved/);
  writes.length = 0;
  resolveRefresh({ status: "updated" });
  assert.equal((await pending).stale, true);
  assert.deepEqual(writes, []);
});
