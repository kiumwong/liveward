import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(
  new URL("../docs/prototypes/liveward-v060-r91.html", import.meta.url),
  "utf8",
);
const source = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

function fixture(storage = new Map()) {
  const nodes = new Map();
  const decodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) {
      nodes.set(id, { addEventListener() {}, textContent: "", value: "" });
    }
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: {
      getElementById: node,
      createElement() {
        let marker;
        return {
          getContext: () => ({ drawImage: (bitmap) => (marker = bitmap.marker) }),
          toDataURL: () => "data:image/webp;base64," + marker,
        };
      },
    },
    window: { addEventListener() {}, scrollTo() {} },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    createImageBitmap: (file) => new Promise((resolve) => decodes.set(file.marker, resolve)),
  });
  const run = (code) => vm.runInContext(code, context);
  // Parse the entire original script, then suppress only its initial DOM rendering.
  new vm.Script(source);
  run(source.slice(0, source.indexOf('$("footerYear").textContent=')));
  run(`
    render=()=>{};
    modal=(title)=>{lastAction=title};
    closeDialog=()=>{};
    account=true;
    screen="editor";
    active="one";
    if(!projects.length){projects=[{id:"one",name:"Test",slug:"test",revision:2,brief:emptyBrief(),
      data:{sections:[{label:"Hero"},{label:"Story"}]},live:null}];save()}
    saveState="saved";
    checks=[true,true,true];
  `);
  const select = (marker, alt) => {
    node("upload").files = [{ marker, type: "image/png", size: 10 }];
    node("photoRights").checked = true;
    node("photoAlt").value = alt;
    return run("uploadPhoto()");
  };
  const resolve = (marker) => decodes.get(marker)({ marker, width: 100, height: 100, close() {} });
  return { run, select, resolve, storage, node };
}

test("same-project reopen preserves unknown and failed save state until confirmation", () => {
  for (const state of ["unknown", "failed"]) {
    const { run } = fixture();
    run(`demoState.storage="${state}";persistDraft(current());go("projects");openProject("one")`);
    assert.equal(run("saveState"), state === "failed" ? "error" : state);
    if (state === "unknown") {
      assert.match(run("saveIndicator(current())"), /Check save status/);
    }
    run("logout()");
    assert.equal(run("account"), true);
    run('demoState.storage="normal";persistDraft(current())');
    assert.equal(run("saveState"), "saved");
    run("logout()");
    assert.equal(run("account"), false);
  }
});

test("unknown publication reconciles the original revision without dispatching twice", () => {
  for (const committed of [false, true]) {
    const { run } = fixture();
    run(`
      current().live={revision:1,slug:"test",data:clone(current().data)};
      demoState.publish="unknown";
      confirmPublish(2,"test");
      var original=current().publishOperation.id;
      publish();unpublish();deleteProject("one");
    `);
    assert.equal(run("current().publishOperation.id"), run("original"));
    assert.equal(run("current().live.revision"), 1);
    assert.match(run("publicationStatus(current())"), /unknown/);
    run(`current().revision=3;reconcilePublication("one",original,${committed})`);
    assert.equal(run("current().live.revision"), committed ? 2 : 1);
    assert.equal(run("current().revision"), 3);
    assert.equal(run("current().publishOperation"), undefined);
  }
});

test("unknown unpublish blocks deletion until reconciliation", () => {
  const { run } = fixture();
  run(`
    current().live={revision:1,slug:"test",data:clone(current().data)};
    demoState.publish="unknown";
    unpublish(true);
    var original=current().publishOperation.id;
    deleteProject("one");
  `);
  assert.equal(run("projects.length"), 1);
  assert.equal(run("current().live.revision"), 1);
  run('reconcilePublication("one",original,true)');
  assert.equal(run("current().live"), null);
});

test("shared capacity does not imply personal allowance exhaustion", () => {
  const { run } = fixture();
  run('demoState.generation="shared"');
  assert.match(run("usageUI()"), /Shared capacity unavailable/);
  assert.match(run("usageUI()"), /Personal usage is not verified/);
  assert.doesNotMatch(run("usageUI()"), /5 \/ 5/);
  run('demoState.generation="quota"');
  assert.match(run("usageUI()"), /5 \/ 5/);
});

test("newest upload owns the bytes and description regardless of decode order", async () => {
  for (const order of [
    ["A", "B"],
    ["B", "A"],
  ]) {
    const { run, select, resolve } = fixture();
    run('photoMode="upload"');
    const a = select("A", "Description A");
    const b = select("B", "Description B");
    for (const marker of order) {
      resolve(marker);
      await (marker === "A" ? a : b);
    }
    assert.equal(run("candidate.data.image.alt"), "Description B");
    assert.equal(run("candidate.data.image.uri"), "data:image/webp;base64,B");
  }
});

test("cancel, project navigation and slot switches invalidate pending image decode", async () => {
  for (const action of [
    "cancelPhotoUpload()",
    'go("projects");openProject("one")',
    "changePhotoSlot(1);changePhotoSlot(0)",
  ]) {
    const { run, select, resolve } = fixture();
    run('photoMode="upload"');
    const pending = select("A", "Description A");
    run(action);
    resolve("A");
    await pending;
    assert.equal(run("candidate"), null);
  }
});

test("unknown publish and removal recover the original operation after reload", () => {
  for (const kind of ["publish", "unpublish"]) {
    for (const committed of [true, false]) {
      const before = fixture();
      before.run(`
        current().live={revision:1,slug:"test",data:clone(current().data)};
        save();
        demoState.publish="unknown";
        ${kind === "publish" ? 'confirmPublish(2,"test")' : "unpublish(true)"};
      `);
      const original = before.run("current().publishOperation.id");
      const after = fixture(before.storage);
      assert.equal(after.run("current().publishOperation.id"), original);
      assert.match(after.run("publicationStatus(current())"), /unknown/);
      after.run("publish();unpublish();deleteProject('one')");
      assert.equal(after.run("current().publishOperation.id"), original);
      after.run(`reconcilePublication("one",${JSON.stringify(original)},${committed})`);
      assert.equal(
        after.run("current().live?.revision"),
        committed ? (kind === "publish" ? 2 : undefined) : 1,
      );
      assert.equal(after.run("current().publishOperation"), undefined);
      assert.equal(fixture(after.storage).run("current().publishOperation"), undefined);
    }
  }
});

test("publication never starts without persistent operation identity", () => {
  for (const action of ['confirmPublish(2,"test")', "unpublish(true)"]) {
    const { run, storage } = fixture();
    run(`
      current().live={revision:1,slug:"test",data:clone(current().data)};
      save();
      demoState.storage="failed";
      demoState.publish="unknown";
      ${action};
    `);
    assert.equal(run("current().publishOperation"), undefined);
    assert.equal(run("current().live.revision"), 1);
    assert.equal(fixture(storage).run("current().publishOperation"), undefined);
  }
});

test("persistent announcement regions distinguish recovery and suppress repeat entries", () => {
  const { run, node } = fixture();
  for (const id of ["saveAnnouncement", "quotaAnnouncement", "publicationAnnouncement"]) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*aria-live="polite"'));
  }
  assert.match(html, /id="criticalAnnouncement"[^>]*role="alert"/);
  run("announceStateChanges()");
  assert.match(node("saveAnnouncement").textContent, /Local demo copy confirmed/);
  run('saveState="unknown";demoState.generation="shared";announceStateChanges()');
  const alert = node("criticalAnnouncement");
  assert.match(alert.textContent, /Save status unknown/);
  assert.match(alert.textContent, /Shared capacity unavailable/);
  assert.doesNotMatch(alert.textContent, /Personal generation allowance reached/);
  let writes = 0;
  let value = alert.textContent;
  Object.defineProperty(alert, "textContent", {
    get: () => value,
    set: (next) => {
      writes++;
      value = next;
    },
  });
  run("announceStateChanges();announceStateChanges()");
  assert.equal(writes, 0);
  run('saveState="saved";demoState.generation="normal";announceStateChanges()');
  assert.equal(value, "");
  assert.match(node("saveAnnouncement").textContent, /Local demo copy confirmed/);
  run('demoState.publish="unknown";confirmPublish(2,"test");announceStateChanges()');
  assert.match(value, /Publication unknown/);
  run('reconcilePublication("one",current().publishOperation.id,true);announceStateChanges()');
  assert.match(node("publicationAnnouncement").textContent, /Published demo revision 2/);
});
