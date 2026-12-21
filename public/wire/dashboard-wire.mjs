// Task 1 — FE-2 dashboard/reopen wiring prep (flag default-off).
// Prep only: adapts FE-2 cards to the mount dashboard surface. Mount
// logic is NOT forked — the mount's badge fn is injected and wins, so
// card, header and SR announcement can never disagree. No fetch here;
// ChatGPT's real #184/#204 routes feed `projects` once mounted.
import { fe2Enabled, fe2Card, fe2Dashboard, fe2Reopen } from "../r92-fe2.mjs";

export const BADGE_STATES = [
  "Saved",
  "Not saved yet",
  "Check save status",
  "Unsaved changes",
  "Saving…",
];

export function buildDashboardView({
  env = {},
  listState = "ready",
  projects = [],
  mountBadge = null,
} = {}) {
  if (!fe2Enabled(env))
    return { surface: "legacy_studio", mounted: false, cards: [], state: "off" };
  if (listState === "loading")
    return {
      surface: "r92_fe2",
      mounted: true,
      state: "loading",
      cards: [],
      statusCopy: "Loading your websites…",
    };
  if (listState === "failed")
    return {
      surface: "r92_fe2",
      mounted: true,
      state: "failed",
      cards: [],
      statusCopy: "We couldn't load your websites. Check your connection and try again.",
      retryAllowed: true,
    };
  if (listState !== "ready")
    return {
      surface: "r92_fe2",
      mounted: true,
      state: "failed",
      cards: [],
      statusCopy: "We couldn't load your websites. Check your connection and try again.",
      retryAllowed: true,
    };

  const seen = new Set();
  let droppedDuplicates = 0;
  const unique = [];
  for (const p of Array.isArray(projects) ? projects : []) {
    const id = p?.id ?? p?.projectId;
    if (typeof id === "string" && id) {
      if (seen.has(id)) {
        droppedDuplicates++;
        continue;
      }
      seen.add(id);
    }
    unique.push(p);
  }
  const base = fe2Dashboard(
    env,
    unique.map((p) => ({ ...p, id: p?.id ?? p?.projectId })),
  );
  const cards = base.cards.map((card, i) => {
    const injected = typeof mountBadge === "function" ? mountBadge(unique[i]) : null;
    const saveState = BADGE_STATES.includes(injected) ? injected : card.saveState;
    return {
      ...card,
      saveState,
      badgeSource: BADGE_STATES.includes(injected) ? "mount" : "fe2",
      ariaLabel: `${card.title} — ${saveState}`,
      minTargetPx: 44,
    };
  });
  return {
    surface: "r92_fe2",
    mounted: true,
    state: cards.length ? "ready" : "empty",
    cards,
    emptyCopy: base.emptyCopy,
    droppedDuplicates,
  };
}

// Reopen guard: FE-2 account/unknown checks + exact-revision CAS base
// (list `revision` mapped to `baseRevision`, contract M2), whitespace-id
// and dirty-other-project blocks. Never auto-rebinds across accounts.
export function planReopen({ env = {}, project = {}, session = {} } = {}) {
  if (!fe2Enabled(env)) return { allowed: false, reason: "flag_off" };
  const id = project.id ?? project.projectId;
  if (typeof id !== "string" || !id || /\s/.test(id))
    return {
      allowed: false,
      reason: "malformed_project",
      copy: "This website can't be opened right now.",
    };
  const baseRevision = project.baseRevision ?? project.revision;
  if (!Number.isInteger(baseRevision) || baseRevision < 0)
    return {
      allowed: false,
      reason: "malformed_revision",
      copy: "This website can't be opened right now.",
    };
  const guard = fe2Reopen(
    {
      accountBound: session.accountBound === true && project.accountBound !== false,
      saveUnknown: session.saveUnknown === true,
      revision: baseRevision,
    },
    { type: "reopen" },
  );
  if (!guard.allowed) return guard;
  if (session.dirty === true && session.currentProjectId && session.currentProjectId !== id)
    return {
      allowed: false,
      reason: "unsaved_changes",
      copy: "You have unsaved changes on another website. Save or discard them first.",
    };
  if (session.conflict === true)
    return {
      allowed: false,
      reason: "conflict",
      copy: "Resolve the newer-version conflict first.",
    };
  return { allowed: true, step: "workspace", target: { projectId: id, baseRevision } };
}
