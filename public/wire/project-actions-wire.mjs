// Task 5 — dashboard rename/delete action prep (flag default-off).
// Plans only: the bound mutation itself is the mount/adapter's, never
// dispatched from here, never replayed. Delete always confirms and
// warns about unsaved work; rename validates and no-ops when unchanged.
import { fe2Enabled } from "../r92-fe2.mjs";

const validId = (id) => typeof id === "string" && id.length > 0 && !/\s/.test(id);

export function planRename({ env = {}, project = {}, session = {}, rawTitle } = {}) {
  if (!fe2Enabled(env)) return { allowed: false, reason: "flag_off" };
  const id = project.id ?? project.projectId;
  if (!validId(id)) return { allowed: false, reason: "malformed_project" };
  if (session.accountBound !== true)
    return {
      allowed: false,
      reason: "account_mismatch",
      copy: "Sign in with the account that saved this site",
    };
  if (session.saveUnknown === true)
    return { allowed: false, reason: "save_unknown", copy: "Check save status before renaming." };
  if (typeof rawTitle !== "string") return { allowed: false, reason: "malformed_title" };
  const title = rawTitle
    // eslint-disable-next-line no-control-regex -- intentional: strip control chars from titles
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (!title) return { allowed: false, reason: "empty_title", copy: "Give your website a name." };
  if (title.length > 80)
    return {
      allowed: false,
      reason: "title_too_long",
      copy: "Keep the name to 80 characters or fewer.",
    };
  if (title === (project.title ?? "").trim()) return { allowed: false, reason: "unchanged", title };
  return { allowed: true, action: "rename", projectId: id, title, copy: `Rename to “${title}”?` };
}

export function planDelete({ env = {}, project = {}, session = {}, confirmed = false } = {}) {
  if (!fe2Enabled(env)) return { allowed: false, reason: "flag_off" };
  const id = project.id ?? project.projectId;
  if (!validId(id)) return { allowed: false, reason: "malformed_project" };
  if (session.accountBound !== true)
    return {
      allowed: false,
      reason: "account_mismatch",
      copy: "Sign in with the account that saved this site",
    };
  const title =
    typeof project.title === "string" && project.title.trim()
      ? project.title.trim()
      : "Untitled website";
  const warnings = [];
  if (session.dirty === true && session.currentProjectId === id)
    warnings.push("It has unsaved changes that will be lost.");
  if (session.saveUnknown === true)
    warnings.push("A save is still being checked — deleting now could remove a newer version.");
  if (confirmed !== true)
    return {
      allowed: false,
      reason: "needs_confirm",
      needsConfirm: true,
      warnings,
      copy: `Delete “${title}”? This can't be undone.${warnings.length ? " " + warnings.join(" ") : ""}`,
    };
  return {
    allowed: true,
    action: "delete",
    projectId: id,
    warnings,
    closeFirst: session.currentProjectId === id,
    copy: `“${title}” will be deleted.`,
  };
}
