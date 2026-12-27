// Kevin presentation rollback (Dot assignment, #235 Job re-proof):
// mountLanding shows the R9.2 root and hides legacy/header chrome
// before its wiring finishes, so a mid-init throw leaves a dead
// partial landing with legacy hidden, and the mounted flag makes
// showStage keep re-hiding legacy. Snapshot exactly the nodes
// mountLanding mutates up front; on failure restore them so the
// legacy Studio is usable again. A failed fence prevents a same-page
// retry from duplicating listeners the partial mount already added.
const PRESENTATION_IDS = [
  "lw-landing-root",
  "landing",
  "health",
  "projectsButton",
  "profileButton",
  "workspaceAvailability",
  "lw-landing-login",
  "lw-landing-get-started",
];

export function snapshotLandingPresentation(doc) {
  const nodes = PRESENTATION_IDS.map((id) => {
    const el = doc?.getElementById?.(id) ?? null;
    return el ? { el, hidden: el.hidden === true } : null;
  }).filter(Boolean);
  const root = doc?.getElementById?.("lw-landing-root") ?? null;
  const muted = doc?.querySelector?.("header .muted") ?? null;
  return {
    nodes,
    root,
    rootMounted: root?.dataset?.lwLandingMounted,
    rootHandle: root?.__lwLandingHandle,
    muted,
    mutedHidden: muted ? muted.hasAttribute?.("hidden") === true : false,
    workspaceMount: doc?.documentElement?.dataset?.workspaceMount,
  };
}

export function rollbackLandingPresentation(doc, snap) {
  if (!snap) return;
  for (const { el, hidden } of snap.nodes) el.hidden = hidden;
  if (snap.muted) {
    if (snap.mutedHidden) snap.muted.setAttribute("hidden", "");
    else snap.muted.removeAttribute("hidden");
  }
  if (snap.root) {
    if (snap.rootMounted === undefined) delete snap.root.dataset.lwLandingMounted;
    else snap.root.dataset.lwLandingMounted = snap.rootMounted;
    if (snap.rootHandle === undefined) delete snap.root.__lwLandingHandle;
    else snap.root.__lwLandingHandle = snap.rootHandle;
    // Fence same-page retry: partial wiring may already have added
    // listeners inside the root; legacy stays the usable surface
    // until reload.
    snap.root.dataset.lwLandingFailed = "true";
  }
  const de = doc?.documentElement;
  if (de) {
    if (snap.workspaceMount === undefined) delete de.dataset.workspaceMount;
    else de.dataset.workspaceMount = snap.workspaceMount;
  }
}
