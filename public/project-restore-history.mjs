// Integration seam for the existing canonical history region. Caller owns the
// active editor head, the isolated preview renderer, and the saved-head update.
// No parallel workspace, new storage namespace or implicit save is created.
import { adaptHistory } from "./history-adapter.mjs";
import { createProjectRestorePanel } from "./project-restore-panel.mjs";

export function createProjectRestoreHistory({
  document: doc,
  list,
  panelHost,
  flow,
  getHead,
  formatSavedAt,
  renderPreview,
  clearPreview,
  onRestored,
  onStateChange,
}) {
  let closed = false;
  let epoch = 0;
  const panel = createProjectRestorePanel({
    document: doc,
    flow,
    renderPreview,
    clearPreview,
    onRestored,
    onStateChange,
  });
  panelHost.appendChild(panel.element);
  const cannotReplace = () =>
    ["applying", "checking", "unknown", "detached"].includes(flow.getState().phase);
  const safeHead = () => {
    try {
      return getHead();
    } catch {
      return null;
    }
  };
  function current(head) {
    const next = safeHead();
    return (
      head &&
      next &&
      head.leaseKey === next.leaseKey &&
      head.projectId === next.projectId &&
      head.revisionId === next.revisionId &&
      head.draftVersion === next.draftVersion &&
      next.clean === true
    );
  }
  function render(payload) {
    if (closed || cannotReplace()) return false;
    const head = safeHead();
    const adapted = head && adaptHistory(payload, head.projectId);
    if (
      !adapted ||
      adapted.currentId !== head.revisionId ||
      adapted.draftVersion !== head.draftVersion
    )
      return false;
    if (
      !adapted.rows.every((row) => row.revisionId !== null) ||
      new Set(adapted.rows.map((row) => row.revisionId)).size !== adapted.rows.length ||
      adapted.rows.filter((row) => row.current).length !== 1
    )
      return false;
    const token = ++epoch;
    // A previous preview is temporary and must not survive replacement.
    panel.dismiss();
    list.replaceChildren();
    for (const row of adapted.rows) {
      const li = doc.createElement("li");
      const text = doc.createElement("span");
      const time = formatSavedAt(row.createdAt);
      text.textContent =
        "Saved version" + (row.current ? " (current)" : "") + (time ? " — " + time : "");
      li.appendChild(text);
      if (!row.current) {
        const button = doc.createElement("button");
        button.type = "button";
        button.textContent = "Preview version";
        button.setAttribute("aria-label", "Preview saved version" + (time ? " — " + time : ""));
        button.disabled = !head.clean;
        button.addEventListener("click", () => {
          if (closed || token !== epoch || !current(head) || cannotReplace()) return;
          void panel.open(row.revisionId, button);
        });
        li.appendChild(button);
      }
      list.appendChild(li);
    }
    return true;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    epoch++;
    panel.dispose();
    list.replaceChildren();
  }
  return Object.freeze({ render, dispose, element: panel.element });
}
