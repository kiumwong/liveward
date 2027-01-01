// #69 P0 (Dec 31): the founder's section editing journey in real Chromium,
// against the actual production Worker composition on local D1 with the mock
// provider only. Create -> Editor -> first Save without reopening -> Sections
// -> select -> edit heading -> Preview (no write) -> Apply (one revision) ->
// Undo -> Redo -> reload and reopen from My websites. No inference, no spend.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A small real PNG for the photo editor's own-photo upload.
const PHOTO_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
  "base64",
);

export async function runSectionJourney({ browser, width, listenerOrigin, get, counts, account }) {
  const label = `sections ${width}px`;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    ignoreHTTPSErrors: true,
  });
  try {
    await context.route("**/*", (r) =>
      new URL(r.request().url()).origin === listenerOrigin ? r.continue() : r.abort(),
    );
    await context.addCookies([
      {
        name: "__Host-liveward_session",
        value: account.token,
        domain: "127.0.0.1",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const ck = { Cookie: "__Host-liveward_session=" + account.token };
    const ref = (await (await get("/api/workspace/account-binding", ck)).json()).accountRef;
    const api = async (path) => {
      const res = await get(path, { ...ck, "X-Liveward-Account-Ref": ref });
      assert.equal(res.status, 200, label + " " + path);
      return res.json();
    };
    const signal = await (await get("/api/studio/section-config", {})).json();
    assert.deepEqual(signal, { sectionEditingEnabled: true }, label + ": signal on");

    const p = await context.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const writes = [];
    p.on("request", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/api/") && r.method() === "POST")
        writes.push(u.pathname.replace(/[0-9a-f-]{36}/g, ":id"));
    });
    const html = () => p.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? "");
    const waitHtml = (re, timeout = 20000) =>
      p.waitForFunction(
        (source) => new RegExp(source).test(globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? ""),
        re.source,
        { timeout },
      );
    const saved = () =>
      p.waitForFunction(
        () =>
          globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() === "Saved",
        {},
        { timeout: 20000 },
      );
    const projectId = () => p.evaluate(() => globalThis.__LW_JOIN_SEAM__?.getCurrentProjectId?.());
    const current = async () => (await api("/api/projects/" + (await projectId()))).project;
    const panel = p.locator("#sectionsPanel");
    const openSections = async () => {
      await p.evaluate(() => {
        const d = globalThis.document.querySelector('[data-inspector-group="sections"]');
        if (d && !d.open) d.open = true;
      });
      await panel.locator("[data-section-select]").waitFor({ state: "attached", timeout: 20000 });
      await panel.locator("[data-section-title]").scrollIntoViewIfNeeded();
    };
    const act = async (name) => {
      const b = panel.locator(`[data-section-action="${name}"]`);
      await p.waitForFunction(
        (n) =>
          !globalThis.document.querySelector(`#sectionsPanel [data-section-action="${n}"]`)
            ?.disabled,
        name,
        { timeout: 20000 },
      );
      await b.scrollIntoViewIfNeeded();
      await b.click();
    };

    // 1. Create from a prompt with no website open.
    await p.goto(listenerOrigin + "/");
    await p.waitForFunction(
      () =>
        globalThis.document.documentElement.dataset.workspaceMount === "on" &&
        !globalThis.document.documentElement.dataset.studioFirstPaint,
      {},
      { timeout: 20000 },
    );
    const generations = counts.generation;
    await p.fill("#prompt", "A corner cafe called Corner Cafe");
    await p.waitForFunction(() => !globalThis.document.getElementById("generate").disabled);
    await p.click("#generate");
    await waitHtml(/Corner Cafe/, 30000);
    assert.equal(counts.generation, generations + 1, label + ": one generation");
    assert.match(await html(), /liveward-sections\//, label + ": a section-based page");
    assert.doesNotMatch(await html(), /Content-Security-Policy/);
    // Photos (#69): the hero and menu carry real catalog photos with credits.
    const photoCount = (page) =>
      (page.match(/<img class="lw-photo" src="data:image\/webp;base64,/g) ?? []).length;
    assert.equal(photoCount(await html()), 2, label + ": two section photos");
    assert.match(await html(), /Illustrative stock photos:/, label + ": photo credits");
    const shownPhotos = await p.evaluate(() => {
      const frames = [...globalThis.document.querySelectorAll("iframe")];
      for (const f of frames) {
        const imgs = [...(f.contentDocument?.querySelectorAll("img.lw-photo") ?? [])];
        if (imgs.length) return imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
      }
      return -1;
    });
    assert.ok(shownPhotos === 2 || shownPhotos === -1, label + ": photos decode in the preview");

    // 2. First Save while staying in the editor.
    await p.click("#workspaceSave");
    await saved();
    const first = await current();
    assert.equal(first.draftVersion, 1, label + ": first Save");
    assert.equal(first.revision.sectionContractVersion, 1, label + ": stored as sections");
    assert.deepEqual(
      first.revision.sections.filter((x) => x.photos?.length).map((x) => x.id),
      ["hero", "menu"],
      label + ": photos stored with their sections",
    );

    // 3. Sections: select, edit, Preview writes nothing.
    await openSections();
    await panel.locator("[data-section-select]").selectOption("hero");
    await panel.locator("[data-section-title]").fill("Evening Cafe");
    const beforePreview = writes.length;
    await act("preview");
    await p.waitForFunction(
      () =>
        /Preview — not saved yet/.test(
          globalThis.document.getElementById("sectionsPanel")?.innerText ?? "",
        ),
      {},
      { timeout: 20000 },
    );
    assert.equal((await current()).draftVersion, 1, label + ": Preview saves nothing");
    assert.ok(
      writes.slice(beforePreview).every((w) => !w.endsWith("/draft/section")),
      label + ": Preview sends no Apply",
    );

    // 4. Apply: exactly one new revision, editor shows it, Save status settles.
    const beforeApply = writes.length;
    await act("apply");
    await waitHtml(/Evening Cafe/);
    await saved();
    assert.deepEqual(
      writes.slice(beforeApply).filter((w) => w.includes("/draft")),
      ["/api/projects/:id/draft/section"],
      label + ": one Apply",
    );
    const applied = await current();
    assert.equal(applied.draftVersion, 2);
    assert.equal(photoCount(await html()), 2, label + ": photos kept through a text edit");
    assert.equal(applied.revision.sections[0].fields.title, "Evening Cafe");

    // 5. Undo and Redo, each one saved revision.
    await act("undo");
    await waitHtml(/Corner Cafe/);
    assert.equal((await current()).draftVersion, 3, label + ": Undo saved");
    await act("redo");
    await waitHtml(/Evening Cafe/);
    assert.equal((await current()).draftVersion, 4, label + ": Redo saved");
    await saved();

    // 5b. Photos (#69): Replace the hero photo with an own photo and Add one
    // through Studio's photo editor, Save each, and the site stays
    // section-based; then edit a section again with both photos kept.
    const pngPath = join(await mkdtemp(join(tmpdir(), "lw-section-photo-")), "photo.png");
    await writeFile(pngPath, PHOTO_PNG);
    const openPhotos = async () => {
      await p.evaluate(() => {
        const d = globalThis.document.querySelector('[data-inspector-group="components"]');
        if (d && !d.open) d.open = true;
        const sheet = globalThis.document.getElementById("lwPhotoSheetOpen");
        if (sheet && sheet.getClientRects().length && !sheet.hidden) sheet.click();
        const dlgBtn = globalThis.document.getElementById("lwPhotoDialogOpen");
        const dlg = globalThis.document.getElementById("lwPhotoDialog");
        if (dlgBtn && dlgBtn.getClientRects().length && dlg && !dlg.open) dlgBtn.click();
      });
      await p.locator("#lwPhotoUpload").waitFor({ state: "attached", timeout: 20000 });
    };
    const stagePhoto = async (alt) => {
      await p.evaluate(() => {
        const r = globalThis.document.getElementById("lwPhotoRights");
        if (r && !r.checked) r.click();
      });
      await p.locator("#lwPhotoUpload").setInputFiles(pngPath);
      await p.waitForFunction(
        () =>
          /Photo ready|Apply to add it/.test(
            globalThis.document.getElementById("lwPhotoLive")?.textContent,
          ),
        {},
        { timeout: 20000 },
      );
      await p.evaluate((text) => {
        const a = globalThis.document.getElementById("lwPhotoAlt");
        a.value = text;
        a.dispatchEvent(new Event("input", { bubbles: true }));
      }, alt);
      await p.evaluate(() => globalThis.document.getElementById("lwPhotoApply").click());
    };
    const savedAsSections = async (re, why) => {
      const before = (await current()).draftVersion;
      await p.evaluate(() => globalThis.document.getElementById("workspaceSave").click());
      await p.waitForFunction(
        (v) =>
          globalThis.document.getElementById("workspaceSaveStatus")?.textContent.trim() ===
            "Saved" && v !== null,
        before,
        { timeout: 20000 },
      );
      const head = await current();
      assert.ok(head.draftVersion > before, label + ": " + why + " saved");
      assert.equal(
        head.revision.sectionContractVersion,
        1,
        label + ": " + why + " kept as sections",
      );
      assert.match(JSON.stringify(head.revision.sections), re, label + ": " + why + " stored");
      return head;
    };
    await openPhotos();
    await stagePhoto("Our counter");
    await waitHtml(/alt="Our counter"/);
    const replaced = await savedAsSections(/Our counter/, "photo Replace");
    assert.match(
      JSON.stringify(replaced.revision.sections[0].photos),
      /data:image\/(?:webp|png|jpeg);base64,/,
      label + ": own photo embedded in the hero",
    );
    await p.evaluate(() => globalThis.document.getElementById("lwPhotoAdd").click());
    await stagePhoto("Added photo");
    await waitHtml(/alt="Added photo"/);
    await savedAsSections(/Added photo/, "photo Add");
    // On a phone the photo editor is a sheet; close it before Sections.
    await p.evaluate(() => {
      const c = globalThis.document.getElementById("lwPhotoSheetClose");
      if (c && c.getClientRects().length) c.click();
    });
    await openSections();
    await panel.locator("[data-section-select]").selectOption("hero");
    await panel.locator("[data-section-title]").fill("Morning Cafe");
    await act("preview");
    await act("apply");
    await waitHtml(/Morning Cafe/);
    await saved();
    const afterPhotos = await current();
    assert.equal(afterPhotos.revision.sections[0].fields.title, "Morning Cafe");
    assert.match(await html(), /alt="Our counter"/, label + ": photos kept through a section edit");
    assert.match(await html(), /alt="Added photo"/);

    // 5c. Add section (#281/#308): Preview writes nothing, Apply saves one
    // revision with the new section and every photo kept, Undo removes it,
    // Redo brings it back.
    await openSections();
    const addAbout = panel.locator('[data-add-kind="about"]');
    await p.waitForFunction(
      () => !globalThis.document.querySelector('#sectionsPanel [data-add-kind="about"]')?.disabled,
      {},
      { timeout: 20000 },
    );
    await addAbout.scrollIntoViewIfNeeded();
    const beforeAdd = writes.length;
    await addAbout.click();
    await p.waitForFunction(
      () =>
        globalThis.document
          .getElementById("sectionsPanel")
          ?.querySelector('[data-section-action="apply"]:not([disabled])'),
      {},
      { timeout: 20000 },
    );
    assert.equal(
      (await current()).draftVersion,
      afterPhotos.draftVersion,
      label + ": add Preview saves nothing",
    );
    await act("apply");
    await waitHtml(/About us/);
    await saved();
    assert.deepEqual(
      writes.slice(beforeAdd).filter((w) => w.includes("/draft")),
      ["/api/projects/:id/draft/section-add-preview", "/api/projects/:id/draft/section-add"],
      label + ": one add Preview, one add Apply",
    );
    const added = await current();
    assert.equal(added.draftVersion, afterPhotos.draftVersion + 1, label + ": add saved once");
    assert.ok(
      added.revision.sections.some((x) => x.id === "about"),
      label + ": about stored",
    );
    assert.match(await html(), /alt="Our counter"/, label + ": photos kept through Add section");
    assert.match(await html(), /alt="Added photo"/);
    assert.match(await html(), /Illustrative stock photos:/, label + ": credits kept");
    await act("undo");
    await p.waitForFunction(
      () => !/About us/.test(globalThis.__LW_JOIN_SEAM__?.getHtml?.() ?? ""),
      {},
      { timeout: 20000 },
    );
    assert.ok(
      !(await current()).revision.sections.some((x) => x.id === "about"),
      label + ": Undo removes it",
    );
    await act("redo");
    await waitHtml(/About us/);
    await saved();
    const redone = await current();
    assert.ok(
      redone.revision.sections.some((x) => x.id === "about"),
      label + ": Redo restores it",
    );
    assert.match(await html(), /alt="Added photo"/);
    const photoVersion = redone.draftVersion;

    // 6. Reload and reopen from My websites: the same page, still editable.
    const id = await projectId();
    const exact = await html();
    await p.reload();
    await p.waitForFunction(
      () => globalThis.document.documentElement.dataset.workspaceMount === "on",
      {},
      { timeout: 20000 },
    );
    const card = p.locator(`#workspaceProjectList button[data-project-id='${id}']`).first();
    if (!(await card.isVisible())) await p.locator("#projectsButton").click();
    await card.waitFor({ state: "visible", timeout: 20000 });
    await card.click();
    await p.waitForFunction((e) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === e, exact, {
      timeout: 20000,
    });
    await openSections();
    assert.equal(
      await panel.locator("[data-section-title]").isDisabled(),
      false,
      label + ": reopened site is section-editable",
    );
    const overflow = await p.evaluate(
      () => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
    );
    assert.equal(overflow, false, label + ": no horizontal overflow");
    assert.equal(counts.generation, generations + 1, label + ": no further generation");
    assert.doesNotMatch(
      await p.evaluate(() => globalThis.document.body.innerText),
      /could not be loaded|Reopen the site before saving/,
      label + ": no false failure messages",
    );
    if (process.env.LW_SECTION_SHOTS)
      await p.screenshot({ path: `${process.env.LW_SECTION_SHOTS}/sections-${width}.png` });

    // 7. A whole-page edit (the same commit path as photos, Refine and
    // colours) is saved as a whole page, never refused, and reopens exactly;
    // Sections then truthfully report that they are unavailable.
    const whole = exact.replace("Morning Cafe", "Morning Cafe and Bakery");
    assert.notEqual(whole, exact);
    await p.evaluate((next) => {
      const code = globalThis.document.getElementById("code");
      code.value = next;
      code.dispatchEvent(new Event("input"));
      code.dispatchEvent(new Event("change"));
    }, whole);
    await waitHtml(/Morning Cafe and Bakery/);
    const beforeWhole = writes.length;
    await p.locator("#workspaceSave").click();
    await saved();
    assert.deepEqual(
      writes.slice(beforeWhole).filter((w) => w.includes("/draft")),
      ["/api/projects/:id/draft"],
      label + ": one whole-page Save",
    );
    const asPage = await current();
    assert.equal(asPage.draftVersion, photoVersion + 1, label + ": whole-page Save stored");
    assert.equal(asPage.revision.documentContractVersion, 1);
    assert.equal(asPage.revision.html, whole);
    await p.reload();
    await p.waitForFunction(
      () => globalThis.document.documentElement.dataset.workspaceMount === "on",
      {},
      { timeout: 20000 },
    );
    const again = p.locator(`#workspaceProjectList button[data-project-id='${id}']`).first();
    if (!(await again.isVisible())) await p.locator("#projectsButton").click();
    await again.waitFor({ state: "visible", timeout: 20000 });
    await again.click();
    await p.waitForFunction((e) => globalThis.__LW_JOIN_SEAM__?.getHtml?.() === e, whole, {
      timeout: 20000,
    });
    await p.evaluate(() => {
      const d = globalThis.document.querySelector('[data-inspector-group="sections"]');
      if (d && !d.open) d.open = true;
    });
    await p.waitForFunction(
      () =>
        /isn't available for this version of the site/.test(
          globalThis.document.getElementById("sectionsPanel")?.textContent ?? "",
        ),
      {},
      { timeout: 20000 },
    );
    assert.equal(counts.generation, generations + 1, label + ": still no further generation");
    assert.equal(errors.length, 0, errors.join("; ").slice(0, 300));
    console.log(
      `PASS #69 section journey ${width}px: Create (section-based) -> first Save without reopen -> select -> edit -> Preview (no write) -> Apply (one revision) -> Undo -> Redo -> photo Replace and Add saved as sections -> section edit again -> Add section Preview/Apply/Undo/Redo with photos kept -> reload and reopen, still editable -> whole-page edit saved as a page, reopened exactly, Sections say unavailable`,
    );
  } finally {
    await context.close();
  }
}
