import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import process from "node:process";
import { URL } from "node:url";
import { setTimeout, clearTimeout } from "node:timers";
import http from "node:http";
import { spawn } from "node:child_process";

const html = readFileSync(
  new URL("../docs/prototypes/liveward-v060-r92.html", import.meta.url),
  "utf8",
);
const source = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

function fixture(storage = new Map()) {
  const nodes = new Map();
  const decodes = new Map();
  let writes = 0;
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
      setItem: (key, value) => {
        writes++;
        storage.set(key, value);
      },
    },
    createImageBitmap: (file) => new Promise((resolve) => decodes.set(file.marker, resolve)),
  });
  const run = (code) => vm.runInContext(code, context);
  // Parse the entire original script, then suppress only its initial DOM rendering.
  new vm.Script(source);
  run(source.slice(0, source.indexOf('$("footerYear").textContent=')));
  run(`
    render=()=>{};
    modal=(title,body,actions)=>{lastAction=title;globalThis.lastDialogActions=actions};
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
  return { run, select, resolve, storage, node, writes: () => writes };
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
    if (state === "unknown") run("checkOriginalSaveStatus()");
    else run('demoState.storage="normal";persistDraft(current())');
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
  assert.match(run("other.image.alt"), /re-add it here/i);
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

test("HTML apply requires an explicit current full-document confirmation; structured heads refuse", () => {
  const { run } = fixture();
  run(
    'form.text="A cafe";projects=[makeProject()];active=projects[0].id;pendingCode="<html><body>Replacement</body></html>";applyCode()',
  );
  assert.equal(run("current().format"), "structured-section");
  assert.equal(run("current().data.raw"), null);
  assert.equal(run("pendingImport"), null);
  run('current().format="full-html";applyCode()');
  assert.equal(run("lastAction"), "Replace this HTML draft?");
  assert.equal(run("current().data.raw"), null);
  run("cancelHtmlReplacement()");
  assert.equal(run("pendingImport"), null);
  assert.match(run("pendingCode"), /Replacement/);
  run("applyCode();current().next++;confirmImport()");
  assert.equal(run("current().data.raw"), null);
  run("applyCode();confirmImport()");
  assert.match(run("current().data.raw"), /Replacement/);
  assert.equal(run("current().history.length"), 1);
});

test("file import refuses structured heads and ignores late read after revision advances", async () => {
  const { run, node } = fixture();
  run('form.text="A cafe";projects=[makeProject()];active=projects[0].id');
  node("importFile").files = [{ text: () => Promise.resolve("<html>File</html>") }];
  await run("importHtml()");
  assert.equal(run("pendingImport"), null);
  run('current().format="full-html"');
  let resolve;
  node("importFile").files = [
    {
      text: () =>
        new Promise((r) => {
          resolve = r;
        }),
    },
  ];
  const importing = run("importHtml()");
  run("current().next++");
  resolve("<html>File</html>");
  await importing;
  assert.equal(run("pendingImport"), null);
  assert.equal(run("current().data.raw"), null);
});

// GitHub hosts the same stock Chrome used by the repository's browser gate.
// Local/production build environments opt out unless explicitly requested.
test(
  "R9.2 real Chrome renders both release shells and exercises HTML and private exit controls",
  {
    skip: process.env.GITHUB_ACTIONS !== "true" && process.env.LIVEWARD_R92_BROWSER !== "1",
    timeout: 140_000,
  },
  async () => {
    const driver = `<script>
  (()=>{const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const button=(name,root=document)=>Array.from(root.querySelectorAll("button")).find(b=>b.textContent.trim()===name);
  try{
    check(document.querySelectorAll(".starter").length===12,"starter gallery");
    check(document.documentElement.scrollWidth<=innerWidth+2,"landing overflow");
    // Seed only a deterministic fictional project; drive the actual UI buttons.
    form.text="A cafe with a real menu";form.name="R92 browser fixture";account=true;
    const project=makeProject();projects=[project];active=project.id;saveState="saved";go("editor");
    check(!button("Review & publish"),"private release exposes publication");
    button("HTML").click();const code=document.querySelector("textarea.code");
    check(!!code,"HTML editor absent");code.value="<html><body>Changed fixture</body></html>";
    code.dispatchEvent(new Event("input",{bubbles:true}));button("Apply HTML").click();
    check(document.querySelector("#dialogTitle").textContent==="Replace this HTML draft?","confirmation missing");
    button("Cancel",document.querySelector("#dialog")).click();
    check(project.data.raw===null,"cancel mutated draft");
    button("Apply HTML").click();button("Replace HTML draft",document.querySelector("#dialog")).click();
    check(project.data.raw.includes("Changed fixture"),"HTML replacement missing");
    selectRelease("0.6.0");check(!!button("Review & publish"),"full release missing publish");
    check(document.documentElement.scrollWidth<=innerWidth+2,"workspace overflow");
    const previousRevision=project.revision;const savedBeforeCheck=localStorage.getItem(key);
    demoState.storage="unknown";persistDraft(project);project.revision=project.next++;persistDraft(project);render();
    button("Check save status").focus();
    button("Check save status").click();
    check(document.activeElement.textContent.trim()==="Keep working","receipt safe focus missing");
    button("Keep working",document.querySelector("#dialog")).click();
    check(document.activeElement===button("Check save status"),"receipt close did not restore focus");
    button("Check save status").click();button("Check original receipt",document.querySelector("#dialog")).click();
    check(document.activeElement===button("Save changes"),"replacement save action not focused");
    check(localStorage.getItem(key)===savedBeforeCheck,"receipt check wrote storage");
    check(savedSnapshots.get(project.id).revision===previousRevision,"original receipt changed");
    check(saveState==="dirty"&&project.revision!==previousRevision,"newer revision falsely saved");
    document.querySelector("#navProfile").click();button("Sign out").click();
    button("Check save status",document.querySelector("#dialog")).click();
    check(localStorage.getItem(key)===savedBeforeCheck&&saveState==="dirty","signout status check saved newer draft");
    demoState.storage="unknown";persistDraft(project);document.querySelector("#navProfile").click();
    button("Sign out").click();check(document.querySelector("#dialogTitle").textContent==="Sign out without confirming save?","unsafe logout");
    button("Sign out without confirming save",document.querySelector("#dialog")).click();
    check(!account&&!current()&&!document.querySelector("#site"),"prior draft visible");
    document.body.dataset.r92Result="pass";
  }catch(e){document.body.dataset.r92Result="fail";document.body.dataset.r92Error=e.message}})();
  </script>`;
    const end = html.lastIndexOf("</body></html>");
    const served = html.slice(0, end) + driver + html.slice(end);
    const server = http.createServer((req, res) => {
      if (req.url === "/") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(served);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      for (const size of ["1440,900", "390,844"]) {
        const chrome = spawn(
          process.env.CHROME_BIN ?? "google-chrome",
          [
            "--headless",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-background-networking",
            "--no-first-run",
            "--virtual-time-budget=10000",
            "--window-size=" + size,
            "--dump-dom",
            "http://127.0.0.1:" + server.address().port + "/",
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        let output = "",
          errors = "";
        chrome.stdout.on("data", (x) => (output += x));
        chrome.stderr.on("data", (x) => (errors += x));
        const exit = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            chrome.kill();
            reject(Error("R9.2 browser fixture timed out"));
          }, 60_000);
          chrome.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          chrome.on("close", (code) => {
            clearTimeout(timer);
            resolve(code);
          });
        });
        assert.equal(exit, 0, errors.slice(-1000));
        const opening = output.match(/<body[^>]*>/)?.[0] ?? "";
        assert.match(opening, /data-r92-result="pass"/, size + " " + opening);
      }
    } finally {
      server.close();
    }
  },
);

test("Check save status button checks original receipt without writing a newer draft", () => {
  const { run, storage, writes } = fixture();
  run(
    'current().revision=7;current().next=8;save();current().revision=8;current().next=9;demoState.storage="unknown";persistDraft(current());retrySave()',
  );
  const before = [...storage.entries()],
    n = writes();
  const handler = run("lastDialogActions").match(/onclick="([^"]+)">Check original receipt/)[1];
  run(handler);
  assert.equal(writes(), n);
  assert.deepEqual([...storage.entries()], before);
  assert.equal(run("savedSnapshots.get('one').revision"), 7);
  assert.equal(run("current().revision"), 8);
  assert.equal(run("saveState"), "unknown");
  assert.match(run("saveMessage()"), /Last locally confirmed revision 7/);
  // New edits and the ordinary Save button cannot bypass unresolved receipt.
  run(
    'current().revision=9;current().next=10;demoState.storage="normal";persistDraft(current());saveAccount()',
  );
  assert.equal(writes(), n);
  assert.equal(run("pendingSaveReceipts.get('one').revision"), 8);
});

test("confirmed original receipt keeps later edits unsaved and never writes", () => {
  const { run, storage, writes } = fixture();
  run(
    'current().revision=7;current().next=8;save();demoState.storage="unknown";persistDraft(current());current().revision=8;current().next=9;persistDraft(current());retrySave()',
  );
  const n = writes(),
    before = [...storage.entries()];
  run("checkOriginalSaveStatus()");
  assert.equal(writes(), n);
  assert.deepEqual([...storage.entries()], before);
  assert.equal(run("savedSnapshots.get('one').revision"), 7);
  assert.equal(run("current().revision"), 8);
  assert.equal(run("saveState"), "dirty");
  assert.match(run("saveMessage()"), /Newer edits are not saved.*Revision 7 confirmed/);
  run("retrySave()");
  assert.equal(writes(), n + 1);
  assert.equal(run("saveState"), "saved");
  assert.equal(run("savedSnapshots.get('one').revision"), 8);
});

test("missing or unavailable receipt cannot claim success", () => {
  const { run, storage, writes } = fixture();
  run('current().revision=7;demoState.storage="unknown";persistDraft(current())');
  storage.clear();
  const before = writes();
  run("checkOriginalSaveStatus()");
  assert.equal(writes(), before);
  assert.equal(run("saveState"), "unknown");
  assert.match(run("saveMessage()"), /No original save receipt available/);
  run('demoState.session="expired";checkOriginalSaveStatus()');
  assert.equal(writes(), before);
  assert.equal(run("saveState"), "unknown");
});

test("signout dialog status action is read-only for all nonpending save states", () => {
  for (const state of ["dirty", "offline", "error", "conflict", "unknown", "saving", "session"]) {
    const { run, storage, writes } = fixture();
    run(
      `current().revision=7;current().next=8;save();current().revision=8;current().next=9;saveState="${state}";logout()`,
    );
    const handler = run("lastDialogActions").match(/onclick="([^"]+)">Check save status/)[1];
    const before = [...storage.entries()];
    const n = writes();
    run(handler);
    assert.equal(writes(), n, state);
    assert.deepEqual([...storage.entries()], before, state);
    assert.equal(run("saveState"), state);
    assert.equal(run("current().revision"), 8);
    assert.equal(run("account"), true);
    assert.match(run('$("status").textContent'), /No pending save receipt/);
  }
});

test("signout dialog confirms only a matching pending original and leaves newer edits dirty", () => {
  const { run, storage, writes } = fixture();
  run(
    'current().revision=7;current().next=8;save();demoState.storage="unknown";persistDraft(current());current().revision=8;current().next=9;persistDraft(current());logout()',
  );
  const handler = run("lastDialogActions").match(/onclick="([^"]+)">Check save status/)[1];
  const before = [...storage.entries()];
  const n = writes();
  run(handler);
  assert.equal(writes(), n);
  assert.deepEqual([...storage.entries()], before);
  assert.equal(run("savedSnapshots.get('one').revision"), 7);
  assert.equal(run("current().revision"), 8);
  assert.equal(run("saveState"), "dirty");
  run("logout()");
  run(run("lastDialogActions").match(/onclick="([^"]+)">Check save status/)[1]);
  assert.equal(writes(), n);
  assert.deepEqual([...storage.entries()], before);
  assert.equal(run("saveState"), "dirty");
  assert.match(run('$("status").textContent'), /Revision 7 confirmed/);
});

test("unmatched receipt stays visible and announces exactly once", () => {
  const { run, node, writes } = fixture();
  run(
    'render=announceStateChanges;current().revision=3;demoState.storage="unknown";persistDraft(current());render()',
  );
  const live = node("criticalAnnouncement");
  let mutations = 0,
    value = live.textContent;
  Object.defineProperty(live, "textContent", {
    get: () => value,
    set: (next) => {
      mutations++;
      value = next;
    },
  });
  const before = writes();
  run("checkOriginalSaveStatus();checkOriginalSaveStatus()");
  assert.equal(writes(), before);
  assert.equal(mutations, 1);
  assert.match(value, /Original save still unconfirmed/);
  assert.equal(node("status").textContent, "");
  assert.match(run("saveIndicator(current())"), /Original save still unconfirmed/);
});

test(
  "R9.2 Chromium keyboard reaches receipt controls and restores focus without saving",
  {
    skip: process.env.GITHUB_ACTIONS !== "true" && process.env.LIVEWARD_R92_BROWSER !== "1",
    timeout: 100_000,
  },
  async () => {
    // Seed only fictional prerequisite state. All focus and activation below
    // go through Chrome's key input, not script focus/click or DOM key events.
    const seed =
      "<script>form.text='A cafe with a menu';form.name='Keyboard fixture';account=true;" +
      "const q=makeProject();projects=[q];active=q.id;saveState='saved';go('editor');" +
      "const committed=save();const previousRevision=q.revision, savedBeforeCheck=localStorage.getItem(key);" +
      "demoState.storage='unknown';persistDraft(q);q.revision=q.next++;persistDraft(q);render();" +
      "window.receiptFixture={q,committed,previousRevision,savedBeforeCheck};</script>";
    const end = html.lastIndexOf("</body></html>");
    assert.ok(end > 0);
    const server = http.createServer((req, res) => {
      if (req.url !== "/") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html.slice(0, end) + seed + html.slice(end));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const profile = mkdtempSync(join(tmpdir(), "liveward-r92-keys-"));
    const chrome = spawn(
      process.env.CHROME_BIN ?? "google-chrome",
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--no-first-run",
        "--remote-debugging-pipe",
        "--user-data-dir=" + profile,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    let id = 0,
      buffer = "",
      stopped;
    const pending = new Map();
    function stop(error) {
      stopped ??= error;
      for (const entry of pending.values()) entry.reject(stopped);
      pending.clear();
    }
    chrome.once("close", () => rmSync(profile, { recursive: true, force: true }));
    chrome.on("error", stop);
    chrome.on("exit", (code) => stop(Error("Keyboard Chrome exited: " + code)));
    chrome.stdio[3].on("error", stop);
    chrome.stdio[4].on("error", stop);
    chrome.stdio[4].setEncoding("utf8");
    chrome.stdio[4].on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\0")) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const msg = JSON.parse(frame);
        const entry = pending.get(msg.id);
        if (!entry) continue;
        pending.delete(msg.id);
        if (msg.error) entry.reject(Error(msg.error.message));
        else entry.resolve(msg.result);
      }
    });
    function call(method, params = {}, sessionId) {
      if (stopped) return Promise.reject(stopped);
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(Error("Keyboard Chrome timed out: " + method));
        }, 8000);
        pending.set(requestId, {
          resolve: (x) => {
            clearTimeout(timer);
            resolve(x);
          },
          reject: (x) => {
            clearTimeout(timer);
            reject(x);
          },
        });
        chrome.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + "\0");
      });
    }
    try {
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ]) {
        const { browserContextId } = await call("Target.createBrowserContext");
        try {
          const { targetId } = await call("Target.createTarget", {
            url: "about:blank",
            browserContextId,
          });
          const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
          const tab = (method, params) => call(method, params, sessionId);
          const value = async (expression) => {
            const response = await tab("Runtime.evaluate", { expression, returnByValue: true });
            assert.ok(
              !response.exceptionDetails,
              response.exceptionDetails?.exception?.description,
            );
            return response.result.value;
          };
          await tab("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await tab("Page.bringToFront");
          const nav = await tab("Page.navigate", {
            url: "http://127.0.0.1:" + server.address().port + "/",
          });
          assert.ok(!nav.errorText, nav.errorText);
          let ready = false;
          for (let i = 0; i < 80 && !ready; i++) {
            ready = await value("Boolean(window.receiptFixture)");
            if (!ready) await new Promise((resolve) => setTimeout(resolve, 50));
          }
          assert.ok(ready, "fixture didn't render at " + width);
          assert.equal(
            await value(
              "receiptFixture.committed && sameReceipt(pendingSaveReceipts.get(receiptFixture.q.id), JSON.parse(receiptFixture.savedBeforeCheck).projects.find(p=>p.id===receiptFixture.q.id))",
            ),
            true,
            "fixture lacked a matching stored original receipt",
          );
          const focus = () => value("document.activeElement?.textContent?.trim() ?? ''");
          const dialog = () => value("document.querySelector('#dialog').open");
          const key = async (name, code) => {
            const params = {
              key: name,
              code: name,
              windowsVirtualKeyCode: code,
              nativeVirtualKeyCode: code,
            };
            await tab("Input.dispatchKeyEvent", {
              ...params,
              ...(name === "Enter"
                ? { type: "keyDown", text: "\r", unmodifiedText: "\r" }
                : { type: "rawKeyDown" }),
            });
            await tab("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
          };
          let selected = await focus();
          for (let i = 0; i < 60 && selected !== "Check save status"; i++) {
            await key("Tab", 9);
            selected = await focus();
          }
          assert.equal(selected, "Check save status", "not reachable by Tab at " + width);
          await key("Enter", 13);
          assert.equal(await dialog(), true);
          assert.equal(await focus(), "Keep working");
          await key("Enter", 13);
          assert.equal(await dialog(), false);
          assert.equal(await focus(), "Check save status");
          await key("Enter", 13);
          await key("Tab", 9);
          assert.equal(await focus(), "Check original receipt");
          await key("Enter", 13);
          assert.equal(await dialog(), false);
          assert.equal(await focus(), "Save changes");
          assert.equal(
            await value("localStorage.getItem(key) === receiptFixture.savedBeforeCheck"),
            true,
          );
          assert.equal(
            await value(
              "savedSnapshots.get(receiptFixture.q.id).revision === receiptFixture.previousRevision",
            ),
            true,
          );
          assert.equal(
            await value(
              "saveState === 'dirty' && receiptFixture.q.revision !== receiptFixture.previousRevision",
            ),
            true,
          );
        } finally {
          if (!stopped) await call("Target.disposeBrowserContext", { browserContextId });
        }
      }
    } finally {
      chrome.kill();
      server.closeAllConnections();
      server.close();
    }
  },
);
