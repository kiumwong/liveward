// Puts the Review & publish screen into Studio (#62). Loaded by the join entry
// only after the server's publishing switch answers true, and usable only while
// a verified account has a saved website open.
//
// It publishes the workspace's confirmed saved head and nothing else: the
// project and revision IDs the server returned for the last Save, Apply, Undo
// or Restore. Editing or saving never touches the public site.
import { createPublishClient } from "./publish-client.mjs";
import { mountPublishScreen } from "./publish-screen.mjs";
import { mountRepliesScreen } from "./replies-screen.mjs";

// `seam`: Studio's stage owner. `mount`: the private workspace mount.
// `getIdentity()`: the verified account, or null. `sectionGuard()`: whether a
// section edit is unfinished. `holdLifecycle()`: keeps an ordinary window focus
// from reopening the workspace while this screen is in use.
export function createPublishStudioHost({
  document: doc,
  fetchFn,
  seam,
  mount,
  getIdentity,
  sectionGuard = () => ({ blocked: false }),
  holdLifecycle = () => () => {},
  createClient = createPublishClient,
  mountScreen = mountPublishScreen,
  mountReplies = mountRepliesScreen,
}) {
  const stage = doc.getElementById("reviewStage");
  if (!stage || typeof seam?.setPublishHost !== "function" || !mount?.readCanonicalHead)
    return null;
  const root = doc.createElement("div");
  let screen = null;
  let bound = null; // { projectId, accountRef, replies } on screen
  let resume = null; // the same, when a tab switch closed the website
  let reopening = false;
  let release = null;
  let saving = false;

  const head = () => {
    const account = getIdentity();
    const at = mount.readCanonicalHead();
    return at && account && at.accountRef === account.accountRef && at.revisionId ? at : null;
  };
  // A website that is open with a draft but was never saved. Only a saved
  // version can be published, so the publish buttons ask for a save first.
  const neverSaved = () => {
    const account = getIdentity();
    const at = mount.readCanonicalHead();
    return at && account && at.accountRef === account.accountRef && !at.revisionId && seam.getHtml()
      ? at
      : null;
  };
  const same = (a, b) => a.projectId === b.projectId && a.accountRef === b.accountRef;
  const unsaved = () => {
    const buffer = mount.editorBuffer.view();
    return (
      mount.saveUnknown ||
      buffer.dirty ||
      seam.getHtml() !== buffer.html ||
      seam.hasPendingEdits() ||
      sectionGuard().blocked === true
    );
  };
  // Never another website's version, even while Studio is switching.
  const getSaved = () => {
    const at = head();
    return at && bound && same(at, bound)
      ? { revisionId: at.revisionId, unsaved: unsaved() }
      : { revisionId: null, unsaved: false };
  };
  const client = createClient({
    fetch: fetchFn,
    capture: () => {
      const ref = getIdentity()?.accountRef;
      return ref ? { accountRef: ref, isCurrent: () => getIdentity()?.accountRef === ref } : null;
    },
  });

  function close() {
    screen?.close();
    screen = bound = null;
    release?.();
    release = null;
  }
  function leave(to) {
    resume = null;
    close();
    seam.showStage(to);
  }
  // Save and Publish are two steps: this button only runs the workspace's own
  // private Save, and Publish asks for it while there is no saved version.
  const publishButton = doc.getElementById("reviewButton");
  const saveButton = doc.createElement("button");
  saveButton.id = "editorSaveButton";
  saveButton.type = "button";
  const note = doc.createElement("p");
  note.id = "editorSaveNote";
  note.className = "hint";
  note.setAttribute("role", "status");
  publishButton?.before(saveButton);
  publishButton?.closest(".editor-head")?.after(note);
  function paintSave() {
    const never = !!neverSaved();
    const buffer = mount.editorBuffer.view();
    const changed = never || (!!head() && (buffer.dirty || seam.getHtml() !== buffer.html));
    const text = saving ? "Saving…" : changed ? "Save" : "Saved";
    saveButton.hidden = !never && !head();
    if (saveButton.textContent !== text) saveButton.textContent = text;
    // aria-disabled keeps the focus while it saves.
    saveButton.setAttribute("aria-disabled", String(saving || !changed));
    saveButton.classList.toggle("primary", changed);
    publishButton?.classList.toggle("primary", !changed);
    if (!never && note.textContent) note.textContent = "";
  }
  async function save() {
    paintSave();
    if (saving || saveButton.getAttribute("aria-disabled") === "true") return;
    const at = neverSaved() ?? head();
    saving = true;
    note.textContent = "";
    paintSave();
    try {
      await mount.save();
    } catch {
      // The save status says what happened.
    } finally {
      saving = false;
      seam.refreshPublish();
      paintSave();
    }
    const now = neverSaved() ?? head();
    // The workspace explains a save that didn't go through.
    if (now && same(now, at) && saveButton.textContent === "Save")
      doc.getElementById("workspaceSaveStatus")?.scrollIntoView?.({ block: "center" });
  }
  saveButton.onclick = save;
  function open() {
    if (neverSaved()) {
      seam.showStage("editor");
      note.textContent = "Save this website first. Then you can publish it.";
      saveButton.focus();
      return false;
    }
    const at = head();
    if (!at) return false;
    close();
    resume = null;
    bound = { projectId: at.projectId, accountRef: at.accountRef };
    if (seam.showStage("review") !== true) {
      bound = null;
      return false;
    }
    release = holdLifecycle();
    screen = mountScreen({
      root,
      client,
      projectId: at.projectId,
      title: seam.getTitle(),
      getSaved,
      onBack: () => leave("editor"),
      onSave: async () => {
        // The workspace's own Save: its receipt and consent rules apply.
        const result = await mount.save();
        return !unsaved() && (result?.kind === "saved" || result?.reason === "clean");
      },
      onExport: () => doc.getElementById("download")?.click(),
      onReplies: openReplies,
      hasForm: () => /<form\b/i.test(seam.getHtml() ?? ""),
    });
    screen.focus();
    return true;
  }
  // The replies take the publish screen's place, for the same website.
  function openReplies() {
    if (!bound) return;
    screen?.close();
    bound.replies = true;
    screen = mountReplies({
      root,
      client,
      projectId: bound.projectId,
      title: seam.getTitle(),
      onBack: open,
    });
    screen.focus();
  }

  // Studio closes the website whenever the tab is hidden, such as after "Open
  // site". Whoever was publishing comes back to it: the workspace's own Open
  // reads the saved website again for the account that is verified now.
  function comeBack() {
    if (!resume || bound) return;
    const at = head();
    if (at) {
      const { replies } = resume;
      if (same(at, resume) && open() && replies) openReplies();
      resume = null;
      return;
    }
    const account = getIdentity();
    if (!account || reopening) return;
    if (account.accountRef !== resume.accountRef) {
      resume = null;
      return;
    }
    reopening = true;
    Promise.resolve(mount.open({ projectId: resume.projectId }))
      .then(
        (result) => {
          // Not verified yet: the next workspace change tries again.
          if (!head() && result?.reason !== "not_signed_in") resume = null;
        },
        () => (resume = null),
      )
      .finally(() => {
        reopening = false;
        if (head()) comeBack();
      });
  }
  const onStage = (event) => {
    if (event.detail === "review") return;
    if (bound) {
      const at = head();
      if (!at || !same(at, bound)) resume = bound;
      close();
    }
    if (event.detail === "projects") resume = null;
  };
  doc.addEventListener("liveward:stage", onStage);

  const legacy = [...stage.children];
  for (const el of legacy) el.hidden = true;
  stage.append(root);
  seam.setPublishHost({
    available: () => !!head() || !!neverSaved(),
    open,
  });
  paintSave();
  // Registered only by the capability-gated host. The dashboard supplies
  // an exact selected project/revision; we check again before review.
  mount.setDashboardPublicationLauncher?.((expected) => {
    const at = head();
    return at?.projectId === expected.projectId && at.revisionId === expected.revisionId
      ? open()
      : false;
  });

  return {
    open,
    // After the workspace settles: identity checks, reopen, Save.
    sync() {
      comeBack();
      seam.refreshPublish();
      paintSave();
      screen?.draftChanged?.();
    },
    get screen() {
      return screen;
    },
    dispose() {
      doc.removeEventListener("liveward:stage", onStage);
      close();
      root.remove();
      saveButton.remove();
      note.remove();
      publishButton?.classList.add("primary");
      for (const el of legacy) el.hidden = false;
      mount.setDashboardPublicationLauncher?.(null);
      seam.setPublishHost(null);
    },
  };
}

// The join entry's one call. Workspace changes are followed through the DOM
// the workspace already paints, so it needs no publishing hooks of its own.
export function attachPublishing({ document: doc, fetchFn, seam, joined }) {
  const css = doc.createElement("link");
  css.rel = "stylesheet";
  css.href = "/publish-screen.css";
  doc.head.append(css);
  const host = createPublishStudioHost({
    document: doc,
    fetchFn,
    seam,
    mount: joined.mount,
    getIdentity: joined.identityHolder.get,
    sectionGuard: joined.sectionGuard,
    holdLifecycle: joined.holdLifecycle,
  });
  const section = doc.getElementById("workspaceMount");
  if (!host || !section) return host;
  // Studio's own line; the publish button now says what is possible.
  const note = doc.getElementById("workspacePublishNote");
  if (note) note.textContent = "";
  for (const hint of doc.querySelectorAll("p.hint"))
    if (/Publishing\s+isn't available yet\./.test(hint.textContent))
      hint.textContent = hint.textContent
        .replace(/Publishing\s+isn't available yet\./, "")
        .replace(/\s+/g, " ")
        .trim();
  let queued = false;
  new doc.defaultView.MutationObserver(() => {
    if (queued) return;
    queued = true;
    globalThis.queueMicrotask(() => {
      queued = false;
      host.sync();
    });
  }).observe(section, { subtree: true, childList: true, characterData: true, attributes: true });
  return host;
}
