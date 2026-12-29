import test from "node:test";
import assert from "node:assert/strict";
import { createProjectRestorePanel } from "../public/project-restore-panel.mjs";

function fixture({ previewWorks = true } = {}) {
  let focused,
    cleared = 0,
    saves = 0,
    previews = 0,
    delivered = 0;
  const doc = {
    createElement(tag) {
      return {
        tag,
        hidden: false,
        children: [],
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        },
        appendChild(child) {
          this.children.push(child);
        },
        append(...items) {
          this.children.push(...items);
        },
        focus() {
          focused = this;
        },
        remove() {},
      };
    },
  };
  let state = { phase: "idle" };
  const flow = {
    getState: () => state,
    select: async () => (state = { phase: "preview", revision: { id: "fixture" } }),
    cancel: () => (state = { phase: "idle" }),
    confirm: async () => {
      saves++;
      return (state = { phase: "restored", message: "Restored" });
    },
    checkStatus: async () => state,
  };
  const panel = createProjectRestorePanel({
    document: doc,
    flow,
    renderPreview: async (_value, { isCurrent }) => {
      previews++;
      return isCurrent() && previewWorks;
    },
    clearPreview: () => {
      cleared++;
    },
    onRestored: () => {
      delivered++;
    },
  });
  const [heading, note, actions] = panel.element.children;
  const [confirm, cancel, check] = actions.children;
  return {
    panel,
    heading,
    note,
    confirm,
    cancel,
    check,
    focus: () => focused,
    counts: () => ({ cleared, saves, previews, delivered }),
  };
}

test("isolated preview enables explicit confirmation; Cancel is the initially focused safe choice", async () => {
  const f = fixture();
  await f.panel.open("fixture");
  assert.equal(f.confirm.hidden, false);
  assert.equal(f.cancel.hidden, false);
  assert.equal(f.focus(), f.cancel);
  assert.equal(f.counts().saves, 0);
  f.confirm.onclick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(f.counts().saves, 1);
  assert.equal(f.counts().delivered, 1);
  assert.equal(f.confirm.hidden, true);
});

test("failed rendering keeps restore unavailable and leaves no usable confirm action", async () => {
  const f = fixture({ previewWorks: false });
  await f.panel.open("fixture");
  assert.equal(f.confirm.hidden, true);
  assert.equal(f.cancel.hidden, false);
  assert.match(f.note.textContent, /draft is unchanged/);
  f.confirm.onclick();
  assert.equal(f.counts().saves, 0);
});

test("cancel clears temporary preview and returns focus to the history entry", async () => {
  const f = fixture();
  let focus = 0;
  await f.panel.open("fixture", {
    focus() {
      focus++;
    },
  });
  f.cancel.onclick();
  assert.equal(f.panel.element.hidden, true);
  assert.equal(focus, 1);
  assert.equal(f.counts().cleared, 2);
  assert.equal(f.counts().saves, 0);
});
