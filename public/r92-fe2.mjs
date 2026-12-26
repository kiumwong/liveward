// R9.2 FE-2 dashboard+reopen (flag-off prep). Needs #184/#204 mounted.
export function fe2Enabled(env = {}) {
  return env?.R92_FE2_ENABLED === "true" && env?.R92_FE1_ENABLED === "true";
}
export function fe2Card(p = {}) {
  const saved = p.saved === true && p.dirty !== true;
  return {
    id: p.id ?? null,
    title: typeof p.title === "string" && p.title.trim() ? p.title.trim() : "Untitled website",
    saveState: saved ? "Saved" : p.saveUnknown ? "Check save status" : "Not saved yet",
    canReopen: typeof p.id === "string" && p.id.length > 0 && p.accountBound === true,
    reopenCopy: p.accountBound === true ? null : "Sign in with the account that saved this site",
    publishAllowed:
      saved &&
      p.dirty === false &&
      p.accountBound === true &&
      p.release === "v0.6.0" &&
      p.publishCapable === true &&
      p.publishEligible === true &&
      typeof p.savedRevision === "string" &&
      p.savedRevision.length > 0 &&
      p.currentRevision === p.savedRevision,
  };
}
export function fe2Dashboard(env = {}, projects = []) {
  if (!fe2Enabled(env)) return { surface: "legacy_studio", mounted: false, cards: [] };
  const cards = (Array.isArray(projects) ? projects : []).map(fe2Card);
  return {
    surface: "r92_fe2",
    mounted: true,
    cards,
    emptyCopy: cards.length ? null : "No websites yet — describe your business to create one.",
  };
}
export function fe2Reopen(state = {}, event = {}) {
  if (event.type !== "reopen") return { allowed: false, reason: "unknown_event" };
  if (!state.accountBound)
    return {
      allowed: false,
      reason: "account_mismatch",
      copy: "Sign in with the account that saved this site",
    };
  if (state.saveUnknown)
    return {
      allowed: false,
      reason: "save_unknown",
      copy: "Check save status first — we won't overwrite a newer version.",
    };
  return { allowed: true, step: "workspace", revision: state.revision ?? null };
}
