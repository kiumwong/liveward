// Direct V8 contextual project action sheet: read/compare/restore immutable
// versions via one captured workspace lease and the existing durable journal.
// No content in storage, no simulated success, no change to published bytes.
import { adaptHistory } from "./history-adapter.mjs";
import { createProjectRestoreClient } from "./project-restore-client.mjs";
import { createProjectRestoreFlow } from "./project-restore-flow.mjs";
import { createProjectMetadataClient } from "./project-metadata-client.mjs";
import { savedCardPreview } from "./workspace-dashboard-v8.mjs";

export function mountDashboardHistoryMenu({
  document: doc,
  project,
  trigger,
  captureClient,
  isCurrent,
  canRestore,
  onRestored,
  onRenamed,
  onDismiss,
}) {
  const dialog = doc.createElement("dialog");
  dialog.className = "lw-v8-project-dialog";
  const head = doc.createElement("div");
  head.className = "lw-v8-project-dialog-top";
  const title = doc.createElement("h2");
  title.id = "lw-v8-project-dialog-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const close = doc.createElement("button");
  close.type = "button";
  close.textContent = "✕";
  close.setAttribute("aria-label", "Close");
  head.append(title, close);
  const body = doc.createElement("div");
  body.className = "lw-v8-project-dialog-body";
  dialog.append(head, body);
  doc.body.appendChild(dialog);
  let alive = true,
    serial = 0,
    captured = null,
    capturePending = null,
    metadataClient = null,
    metadataBusy = false,
    flow = null,
    previewPorts = null,
    base = null;
  const current = () => alive && dialog.open && isCurrent();
  // Keep the pending Check route available until the receipt is resolved.
  const busy = () =>
    metadataBusy || ["applying", "checking", "unknown"].includes(flow?.getState().phase);
  async function getCapture() {
    if (captured) return captured;
    if (!capturePending)
      capturePending = Promise.resolve()
        .then(captureClient)
        .then(async (lease) => {
          if (!alive) {
            await lease?.close?.();
            return null;
          }
          captured = lease;
          return lease;
        })
        .finally(() => {
          capturePending = null;
        });
    return capturePending;
  }
  const text = (tag, words) => {
    const n = doc.createElement(tag);
    n.textContent = words;
    body.appendChild(n);
    return n;
  };
  const action = (label, fn, primary = false) => {
    const b = text("button", label);
    b.type = "button";
    if (primary) b.className = "primary";
    b.onclick = fn;
    return b;
  };
  const show = (name) => {
    title.textContent = name;
    body.replaceChildren();
    close.disabled = busy();
  };
  function destroy({ focus = false } = {}) {
    if (!alive) return;
    alive = false;
    serial++;
    flow?.cancel();
    flow = null;
    metadataClient = null;
    previewPorts = null;
    base = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    const lease = captured;
    captured = null;
    try {
      Promise.resolve(lease?.close?.()).catch(() => {});
    } catch {
      /* best effort */
    }
    if (focus && trigger.isConnected) trigger.focus();
    onDismiss?.();
  }
  close.onclick = () => {
    if (!busy()) destroy({ focus: true });
  };
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    if (!busy()) destroy({ focus: true });
  });
  function unavailable(
    message = "Couldn't open saved versions. Reopen your website and try again.",
  ) {
    if (!current()) return;
    show("Version history");
    text("p", message);
    action("Back", menu);
  }
  function menu() {
    if (!current()) return;
    const token = ++serial;
    show(project.title || "Untitled website");
    action("Version history", () => void history());
    // Never show a dead Settings button on an old/inactive source.
    // Probe one owner-bound metadata read only when More is opened.
    if (typeof onRenamed === "function") void probeSettings(token);
  }
  async function probeSettings(token) {
    try {
      const lease = await getCapture();
      if (
        !current() ||
        token !== serial ||
        !lease?.contextIsCurrent?.() ||
        typeof lease.captureMetadataJournal !== "function" ||
        typeof lease.restoreTransport !== "function"
      )
        return;
      const client = createProjectMetadataClient({
        projectId: project.projectId,
        transport: lease.restoreTransport,
        captureJournal: lease.captureMetadataJournal,
        contextIsCurrent: () => current() && lease.contextIsCurrent(),
      });
      const result = await client.read();
      if (!current() || token !== serial || result.status !== "ok") return;
      metadataClient = client;
      const b = action("Website settings", () => void settings());
      body.insertBefore(b, body.firstChild);
    } catch {
      /* unavailable: do not expose an inert option */
    }
  }
  const metadataMessages = {
    unknown: "The name change is not confirmed. Check its status before trying another name.",
    conflict: "The name changed in another tab. Review the current name before trying again.",
    paused: "Website name changes are temporarily paused.",
    invalid: "Enter a website name of up to 65 characters.",
    pending: "A previous name change is not confirmed. Check its status.",
    intent_mismatch: "Enter exactly the original requested name to retry the same operation.",
    storage_unavailable:
      "Receipt storage is unavailable. Nothing new will be sent without a saved receipt.",
    confirmed_refresh_required:
      "The name change was confirmed. Refresh My websites to see the current name.",
    no_pending: "No pending name change was found.",
    cancelled_refresh_required:
      "The pending change was stopped. Refresh My websites to see the current name.",
  };
  async function settings(message = null) {
    if (!current() || !metadataClient || busy()) return;
    const token = ++serial;
    const valid = () => current() && token === serial && !!metadataClient;
    show("Website settings");
    text("p", "Checking website settings…");
    const site = await metadataClient.read();
    if (!valid()) return;
    const pending = await metadataClient.pending();
    if (!valid()) return;
    show("Website settings");
    if (message) {
      const status = text("p", message);
      status.setAttribute("role", "status");
    }
    if (site.status !== "ok") {
      text("p", "Couldn't load this website's current name. Try again.");
      action("Back", menu);
      return;
    }
    const label = text("label", "Website name");
    const input = doc.createElement("input");
    input.id = "lw-v8-website-name";
    input.type = "text";
    input.maxLength = 65;
    label.htmlFor = input.id;
    input.value = pending.record ? "" : site.title;
    if (pending.record) input.placeholder = "Original requested name";
    label.appendChild(input);
    text("small", "This is the name in My websites. Edit the site header separately.");
    text("small", "Page title and search description aren't available here yet.");
    if (pending.status !== "ok") {
      input.disabled = true;
      text("p", "Receipt storage is unavailable. Name changes are not available right now.");
    } else if (pending.record) {
      text("p", "A prior name change is unconfirmed. Current saved name: " + site.title);
      action(
        "Check name change",
        () => void settleMetadata(() => metadataClient.check(), valid),
        true,
      );
      if (site.writeAllowed) {
        text(
          "small",
          "If Check cannot confirm it, re-enter the exact original requested name to retry the same change.",
        );
        const retry = action(
          "Retry same name change",
          () =>
            void settleMetadata(
              () => metadataClient.retry(input.value, pending.record.expectedMetadataVersion),
              valid,
            ),
        );
        retry.disabled = true;
        input.addEventListener("input", () => {
          retry.disabled = !input.value.trim();
        });
        text(
          "small",
          "Forgot the requested name? Stop the pending change. If it already saved, the saved name will be kept.",
        );
        action(
          "Resolve pending name change",
          () => void settleMetadata(() => metadataClient.cancel(), valid),
        );
      } else input.disabled = true;
    } else if (site.writeAllowed) {
      const save = action(
        "Save settings",
        () =>
          void settleMetadata(() => metadataClient.save(input.value, site.metadataVersion), valid),
        true,
      );
      const update = () => {
        const value = input.value.trim();
        save.disabled = !value || value.length > 65 || value === site.title;
      };
      input.addEventListener("input", update);
      update();
    } else {
      input.disabled = true;
      text("p", "Website name changes are temporarily paused.");
    }
    action("Back", menu);
    if (!input.disabled) input.focus();
  }
  async function settleMetadata(run, valid) {
    if (!valid() || metadataBusy) return;
    metadataBusy = true;
    show("Website settings");
    text("p", "Checking name change…").setAttribute("role", "status");
    let result;
    try {
      result = await run();
    } catch {
      result = { status: "unknown" };
    }
    metadataBusy = false;
    if (!valid()) return;
    if (result.status === "saved" || result.status === "cancelled") {
      const latest = result.current;
      destroy();
      await onRenamed(latest);
      return;
    }
    await settings(
      metadataMessages[result.status] ||
        "Couldn't confirm the name change. Try Check before sending another change.",
    );
  }
  async function history() {
    if (!current() || busy()) return;
    const token = ++serial;
    const valid = () => current() && token === serial;
    show("Version history");
    text("p", "Checking saved versions…");
    try {
      await getCapture();
      if (!valid()) return;
      if (!captured?.contextIsCurrent?.() || typeof captured.restoreTransport !== "function")
        return unavailable();
      const historyResult = await captured.client.history(project.projectId);
      if (!valid() || !captured.contextIsCurrent()) return;
      const model = adaptHistory(historyResult, project.projectId);
      if (
        historyResult.status !== "ok" ||
        !model ||
        model.currentId !== project.revisionId ||
        !model.rows.every((r) => r.revisionId) ||
        model.rows.filter((r) => r.current).length !== 1
      )
        return unavailable(
          "This website's saved version changed. Return to My websites and refresh.",
        );
      const reopened = await captured.client.reopen(project.projectId);
      if (!valid() || !captured.contextIsCurrent()) return;
      if (
        reopened.status !== "ok" ||
        reopened.project?.id !== project.projectId ||
        reopened.project.revisionId !== model.currentId ||
        reopened.project.draftVersion !== model.draftVersion
      )
        return unavailable();
      base = {
        projectId: project.projectId,
        revisionId: model.currentId,
        draftVersion: model.draftVersion,
        leaseKey: String(token),
        html: reopened.project.revision?.html,
      };
      flow?.cancel();
      const ports = createProjectRestoreClient({
        transport: captured.restoreTransport,
        contextIsCurrent: () => valid() && captured.contextIsCurrent(),
      });
      previewPorts = ports;
      flow = createProjectRestoreFlow({
        ...ports,
        allowStructured: true,
        journal: captured.journal,
        getHead: () =>
          valid() && captured.contextIsCurrent() && base ? { ...base, clean: canRestore() } : null,
      });
      show("Version history");
      text("p", (project.title || "Untitled website") + " · Up to eight recent saved drafts");
      const rows = [...model.rows].sort(
        (a, b) => Number(b.current) - Number(a.current) || b.createdAt - a.createdAt,
      );
      for (const row of rows.slice(0, 8)) {
        const b = action(
          row.current ? "Current draft" : "Saved version",
          () => void compare(row, valid),
        );
        b.className = "lw-v8-history-row";
        const time = doc.createElement("small");
        time.textContent = new Date(row.createdAt).toLocaleString();
        b.appendChild(time);
        b.disabled = row.current;
      }
      text(
        "small",
        "Restoring creates a new draft version. Your published website stays unchanged.",
      );
      if (!canRestore())
        text("p", "Save or explicitly discard your unsaved edits before restoring.");
      action("Back", menu);
    } catch {
      if (valid()) unavailable();
    }
  }
  function appendPreview(label, html) {
    text("p", label);
    const built = savedCardPreview(doc, html);
    if (!built) return false;
    const frame = doc.createElement("iframe");
    frame.className = "lw-v8-history-preview";
    frame.title = label + " — simplified saved website preview";
    frame.setAttribute("sandbox", "");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.tabIndex = -1;
    frame.srcdoc = built.srcdoc;
    body.appendChild(frame);
    return true;
  }
  // Viewing a confirmed historical version never depends on the editor
  // being clean. Use read-only exact endpoints without creating any restore
  // intent when Save/Restore is blocked by local work.
  async function compareOnly(row, valid) {
    const head = base;
    const ports = previewPorts;
    if (!head || !ports) return { phase: "blocked" };
    const active = () => valid() && base === head && captured?.contextIsCurrent?.();
    try {
      const r = await ports.preview({
        projectId: head.projectId,
        sourceRevisionId: row.revisionId,
      });
      if (
        !active() ||
        r?.status !== "ok" ||
        r.projectId !== head.projectId ||
        r.sourceRevisionId !== row.revisionId ||
        r.revisionId !== head.revisionId ||
        r.draftVersion !== head.draftVersion ||
        r.revision?.id !== "rev-" + row.revisionId
      )
        return { phase: "blocked" };
      if (r.revision.documentContractVersion === 1 && typeof r.revision.html === "string")
        return { phase: "preview", revision: r.revision };
      if (r.revision.sectionContractVersion === 1) {
        const rendered = await ports.readRendered({
          projectId: head.projectId,
          revisionId: row.revisionId,
        });
        if (active() && rendered?.status === "ok" && typeof rendered.html === "string")
          return { phase: "preview", revision: { ...r.revision, html: rendered.html } };
      }
    } catch {
      /* read only; never imply success */
    }
    return { phase: "blocked" };
  }
  async function compare(row, valid) {
    if (!valid() || busy()) return;
    const selected = flow;
    show("Compare drafts");
    text("p", "Opening saved version…");
    const allowRestore = canRestore();
    const state = await (allowRestore ? selected.select(row.revisionId) : compareOnly(row, valid));
    if (!valid() || flow !== selected) return;
    show("Compare drafts");
    if (
      state.phase !== "preview" ||
      !appendPreview("Current version", base.html) ||
      !appendPreview("Earlier saved version", state.revision.html)
    ) {
      text(
        "p",
        state.message || "Couldn't display the saved versions. Your current draft is unchanged.",
      );
      action("Back to history", () => void history());
      return;
    }
    text("small", "Simplified previews; restoring retains the exact saved content.");
    if (allowRestore && canRestore())
      action("Restore to draft", () => void settle(selected.confirm, valid), true);
    else text("p", "Save or explicitly discard your unsaved edits before restoring.");
    action("Back to history", () => {
      selected.cancel();
      void history();
    });
  }
  async function settle(run, valid) {
    if (!valid()) return;
    const selected = flow;
    const pending = run();
    show("Restore saved version");
    text("p", "Checking the saved version…");
    close.disabled = true;
    const result = await pending;
    if (!valid() || flow !== selected) return;
    show("Restore saved version");
    text("p", result.message || "Couldn't confirm the restore.");
    if (result.phase === "restored") {
      // The shared editor will re-open the exact confirmed receipt; never
      // paint the preview as the new saved document.
      destroy();
      await onRestored(result);
      return;
    }
    if (result.phase === "unknown")
      action("Check restore status", () => void settle(selected.checkStatus, valid), true).focus();
    else action("Back to history", () => void history());
  }
  dialog.showModal();
  menu();
  return Object.freeze({
    destroy,
    busy,
    current,
  });
}
