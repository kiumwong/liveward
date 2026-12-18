import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(
  new URL("../docs/prototypes/liveward-v060-r92.html", import.meta.url),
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
    account=true; releaseView="0.6.0";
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

test("safe exit hides private draft without writing uncertain revision and original owner recovers", () => {
  const { run, storage } = fixture();
  run(
    'const prior = JSON.stringify([...savedSnapshots]); demoState.storage="unknown";current().revision=3;persistDraft(current());logout()',
  );
  assert.equal(run("lastAction"), "Sign out without confirming save?");
  assert.equal(run("account"), true);
  const before = [...storage.entries()];
  run("finishExit(true)");
  assert.equal(run("current()"), null);
  assert.equal(run("account"), false);
  assert.deepEqual([...storage.entries()], before);
  run('authOutcome="foreign";verifyHiddenOwner()');
  assert.equal(run("current()"), null);
  run('authOutcome="normal";verifyHiddenOwner()');
  assert.equal(run("current().revision"), 3);
  assert.equal(run("saveState"), "unknown");
  assert.deepEqual([...storage.entries()], before);
});

test("unconfirmed server logout does not claim completion", () => {
  const { run } = fixture();
  run('demoState.logout="unknown";logout()');
  assert.equal(run("account"), false);
  assert.equal(run("current()"), null);
  assert.match(run("exitNotice"), /could not be confirmed/);
});

test("private release does not open gated publication or billing", () => {
  const { run } = fixture();
  run('releaseView="0.5.9";review();go("plans");go("checkout");publish()');
  assert.equal(run("screen"), "editor");
  assert.equal(run("current().live"), null);
  assert.equal(run("canDirectSelect(current())"), false);
  run('selectRelease("0.6.0");review()');
  assert.equal(run("screen"), "review");
});

test("remote photo fallback never copies local upload bytes or replaces actual photos silently", () => {
  const { run } = fixture();
  run(
    'current().data.image={kind:"upload",uri:"data:image/png;base64,SECRET",alt:"actual"};current().data.sections[1].image={kind:"licensed",uri:"data:image/png;base64,STOCK"};var other=remotePhotoData(current().data)',
  );
  assert.equal(run("other.image.kind"), "local-missing");
  assert.match(run("other.image.alt"), /re-add it here/);
  assert.equal(run("other.image.uri"), undefined);
  assert.equal(run("other.sections[1].image.uri"), "data:image/png;base64,STOCK");
  assert.match(run("uploadNotice(current())"), /Photos on this device only/);
  assert.match(run("current().data.image.uri"), /SECRET/);
});

test("source A, source B, and library selections retain separate origins and source removal is explicit", () => {
  const { run } = fixture();
  run(
    'renderInspire=()=>{};closeInspire=()=>{inspire=null};form=emptyBrief();inspire={origin:"brief",picks:[{id:"menu",source:"https://a.example/",sourceNote:"menu"},{id:"gallery",source:"https://b.example/",sourceNote:"gallery"},{id:"hours",source:""}]};inspireNext()',
  );
  assert.equal(run("form.refs.length"), 2);
  assert.equal(run("form.inspire.length"), 3);
  run("removeInspireRef(0)");
  assert.equal(run("lastAction"), "Remove this inspiration source?");
  assert.equal(run("form.inspire.length"), 3);
  run("removeInspireRef(0,true)");
  assert.equal(run("form.refs.length"), 1);
  assert.equal(run("form.inspire.length"), 2);
  assert.equal(run("form.inspire[0].source"), "https://b.example/");
  assert.equal(run("form.inspire[1].source"), "");
});

test("imported document cannot be silently replaced by structured theme controls", () => {
  const { run } = fixture();
  run(
    'current().data.raw="<html>Original</html>";theme(0);color(1,"#123456");font("Georgia");resetTheme()',
  );
  assert.equal(run("current().data.raw"), "<html>Original</html>");
  assert.equal(run("current().revision"), 2);
  assert.equal(run('contrastRatio("#ffffff","#000000")'), 21);
  assert.equal(run('contrastRatio("#777777","#777777")'), 1);
});

test("checkout unknown leaves plan unchanged", () => {
  const { run } = fixture();
  run('planState="Free";planChoice="Pro";checkoutOutcome="unknown";confirmPlan()');
  assert.equal(run("planState"), "Free");
  assert.equal(run("lastAction"), "Checkout not confirmed");
});
