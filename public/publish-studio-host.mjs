// Puts the Review & publish screen into Studio (#62). Loaded by the join entry
// only after the server's publishing switch answers true, and usable only while
// a verified account has a saved website open.
//
// It publishes the workspace's confirmed saved head and nothing else: the
// project and revision IDs the server returned for the last Save, Apply, Undo
// or Restore. Editing or saving never touches the public site.
import { createPublishClient } from "./publish-client.mjs";
import { mountPublishScreen } from "./publish-screen.mjs";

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
}) {
  const stage = doc.getElementById("reviewStage");
  if (!stage || typeof seam?.setPublishHost !== "function" || !mount?.readCanonicalHead)
    return null;
  const root = doc.createElement("div");
  let screen = null;
  let bound = null; // { projectId, accountRef } on screen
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
  // version can be published, so the publish buttons save it first.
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
  // The workspace's own Save, with its consent and receipt rules. The page to
  // publish is still reviewed afterwards. When it doesn't save, the workspace
  // says why, so bring that into view.
  async function saveThenOpen(at) {
    if (saving) return false;
    saving = true;
    try {
      await mount.save();
    } catch {
      // The save status says what happened.
    } finally {
      saving = false;
    }
    const now = head();
    if (now && same(now, at) && !unsaved()) {
      // Whoever moved on while it saved stays where they are.
      return doc.getElementById("editor")?.hidden === false ? open() : false;
    }
    doc.getElementById("workspaceSaveStatus")?.scrollIntoView?.({ block: "center" });
    return false;
  }
  function open() {
    const first = neverSaved();
    if (first) return saveThenOpen(first);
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
    });
    screen.focus();
    return true;
  }

  // Studio closes the website whenever the tab is hidden, such as after "Open
  // site". Whoever was publishing comes back to it: the workspace's own Open
  // reads the saved website again for the account that is verified now.
  function comeBack() {
    if (!resume || bound) return;
    const at = head();
    if (at) {
      if (same(at, resume)) open();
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
    label: () => (neverSaved() ? "Save & review" : "Review & publish"),
    open,
  });

  return {
    open,
    // After the workspace settles: identity checks, reopen, Save.
    sync() {
      comeBack();
      seam.refreshPublish();
      screen?.draftChanged();
    },
    get screen() {
      return screen;
    },
    dispose() {
      doc.removeEventListener("liveward:stage", onStage);
      close();
      root.remove();
      for (const el of legacy) el.hidden = false;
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
