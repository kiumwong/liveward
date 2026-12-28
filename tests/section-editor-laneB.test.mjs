// Kevin next-100 Lane B (tasks 21-40) — #69/#180 delta tests, local only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";
import { createFixtureBackend } from "./section-editor-fixture.mjs";
import { createSectionSignalGate } from "../public/section-signal-gate.mjs";
import { mountStudioSectionHostWhenSignalled } from "../public/studio-host-bridge.mjs";
import {
  sectionControlsView,
  renderSectionPanel,
  renderSectionList,
} from "../public/section-view.mjs";

async function saved(transport, opts) {
  const backend = createFixtureBackend();
  const api = createSectionApiAdapter({ transport: transport ?? backend.transport, ...opts });
  api.acceptGenerated(backend.generateBody());
  await api.firstSave();
  return { backend, api };
}
const refused = () => {
  const e = new Error("refused");
  e.code = "section_transport_refused";
  return e;
};

test("cancel after zero-dispatch refusal drops pending; re-apply mints fresh id", async () => {
  const backend = createFixtureBackend();
  let refuse = true;
  const ids = [];
  const transport = async (r) => {
    if (r.path === "draft/section") {
      ids.push(r.body.operationId);
      if (refuse) throw refused();
    }
    return backend.transport(r);
  };
  const { api } = await saved(transport);
  await api.preview({ title: "One" });
  assert.equal(await api.apply(), "previewing"); // nothing sent
  api.cancel();
  assert.equal(api.pending, null);
  refuse = false;
  await api.preview({ title: "Two" });
  assert.equal(await api.apply(), "applied");
  assert.notEqual(ids[0], ids[1]); // never replay cancelled intent's id
});

test("new preview text invalidates retained apply operationId", async () => {
  const backend = createFixtureBackend();
  let refuse = true;
  const ids = [];
  const transport = async (r) => {
    if (r.path === "draft/section") {
      ids.push(r.body.operationId);
      if (refuse) throw refused();
    }
    return backend.transport(r);
  };
  const { api } = await saved(transport);
  await api.preview({ title: "One" });
  await api.apply();
  refuse = false;
  await api.preview({ title: "Changed" }); // previewing -> preview blocked? cancel first path below
  if (api.state === "previewing" && api.draftChanges.title === "One") api.cancel();
  await api.preview({ title: "Changed" });
  assert.equal(await api.apply(), "applied");
  assert.notEqual(ids[0], ids.at(-1));
});

test("undo refused zero-dispatch against unsaved draft and failed state", async () => {
  const backend = createFixtureBackend();
  const api = createSectionApiAdapter({ transport: backend.transport });
  api.acceptGenerated(backend.generateBody()); // draft, unsaved
  assert.equal(await api.undo(), "browsing");
  assert.equal(backend.posts("draft/undo").length, 0);
  const { backend: b2, api: a2 } = await saved();
  a2.state = "failed";
  assert.equal(await a2.undo(), "failed");
  assert.equal(b2.posts("draft/undo").length, 0);
});

test("preview candidate without sections is rejected, text kept", async () => {
  const backend = createFixtureBackend();
  const transport = async (r) =>
    r.path === "draft/section-preview"
      ? { status: 200, body: { revision: { id: "x" }, html: "<p>x</p>" } }
      : backend.transport(r);
  const { api } = await saved(transport);
  assert.equal(await api.preview({ title: "New" }), "editing");
  assert.equal(api.errorCode, "bad_preview_response");
  assert.equal(api.draftChanges.title, "New");
  assert.equal(api.candidate, null);
});

test("settle reopen failure keeps page provisional, never blank, unverified", async () => {
  const backend = createFixtureBackend();
  const transport = async (r) =>
    r.method === "GET" && r.path.startsWith("revisions/") && backend.posts("draft/section").length
      ? { status: 503, body: { error: "unavailable" } }
      : backend.transport(r);
  const { api } = await saved(transport);
  await api.preview({ title: "Kept page" });
  assert.equal(await api.apply(), "applied"); // receipt earns Applied
  assert.equal(api.reopenVerified, false);
  assert.match(api.base.html, /Kept page/); // candidate page, not blank
  assert.ok(api.base.manifest.sections.length);
  assert.match(api.message, /couldn't reopen/);
});

test("busy view during preview/undo in-flight; controls locked, cancel live", async () => {
  const { api } = await saved();
  api._writeBusy = true;
  api._previewInFlight = true;
  const v = sectionControlsView(api);
  assert.equal(v.busy, true);
  assert.match(renderSectionPanel(v), /aria-busy="true"/);
  assert.equal(v.controls.preview.disabled, true);
  assert.equal(v.controls.undo.disabled, true);
  assert.equal(v.controls.cancel.disabled, false); // escape hatch
});

test("live region visually hidden; listbox options are not buttons", async () => {
  const { api } = await saved();
  api.message = "Hello";
  const html = renderSectionPanel(sectionControlsView(api));
  assert.match(html, /aria-live="polite" style="position:absolute/);
  const list = renderSectionList([{ id: "hero", label: "Hero", selected: true, tabIndex: 0 }]);
  assert.doesNotMatch(list, /<button[^>]*role="option"/);
  assert.match(list, /<div role="option"/);
});

test("signal gate: only strict true after workspace mount enables", async () => {
  for (const flag of [false, "true", 1, null, undefined]) {
    const gate = createSectionSignalGate({ loadFlag: async () => flag });
    assert.equal(await gate.check({ workspaceMounted: true }), false);
  }
  let calls = 0;
  const gate = createSectionSignalGate({
    loadFlag: async () => {
      calls++;
      return true;
    },
  });
  assert.equal(await gate.check({ workspaceMounted: false }), false);
  assert.equal(calls, 0); // never ask before workspace mounted
  assert.equal(await gate.check({ workspaceMounted: true }), true);
});

test("signal gate: single-flight, reset/dispose supersede stale answers", async () => {
  let release;
  let calls = 0;
  const gate = createSectionSignalGate({
    loadFlag: () => {
      calls++;
      return new Promise((r) => {
        release = () => r(true);
      });
    },
  });
  const a = gate.check({ workspaceMounted: true });
  const b = gate.check({ workspaceMounted: true });
  assert.equal(calls, 1);
  gate.reset(); // account/workspace changed under the request
  release();
  assert.equal(await a, false);
  assert.equal(await b, false);
  const gate2 = createSectionSignalGate({
    loadFlag: async () => {
      throw new Error("404");
    },
  });
  assert.equal(await gate2.check({ workspaceMounted: true }), false); // legacy preserved
});

test("host mounts only on signal true; false leaves root untouched", async () => {
  const root = { innerHTML: "legacy", addEventListener() {}, removeEventListener() {} };
  const off = await mountStudioSectionHostWhenSignalled({
    loadFlag: async () => false,
    workspaceMounted: true,
    root,
    transport: async () => {
      throw new Error("must not call");
    },
  });
  assert.equal(off.mounted, false);
  assert.equal(root.innerHTML, "legacy");
  const backend = createFixtureBackend();
  const on = await mountStudioSectionHostWhenSignalled({
    loadFlag: async () => true,
    workspaceMounted: true,
    root: { innerHTML: "", addEventListener() {}, removeEventListener() {} },
    transport: backend.transport,
  });
  assert.equal(on.mounted, true);
  on.unmount();
});
