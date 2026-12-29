// V8 dashboard card. Project list provides title and confirmed saved revision
// only; never fetch private content just to make a thumbnail.
export function createDashboardV8Card({ document: doc, project, badge, onOpen }) {
  const name = project.title || "Untitled website";
  const hasDraft = typeof project.revisionId === "string" && project.revisionId.length > 0;
  const card = doc.createElement("li");
  card.className = "lw-workspace-card lw-v8-project-row";
  if (card.dataset) card.dataset.lwTitle = name.toLowerCase();
  const summary = doc.createElement("div");
  summary.className = "lw-v8-project-summary";
  // Keep V8's 96×72 frame. The list contract has no screenshot: a neutral
  // decorative placeholder is not a claimed preview of a customer's site.
  const placeholder = doc.createElement("span");
  placeholder.className = "lw-v8-project-placeholder";
  placeholder.setAttribute("aria-hidden", "true");
  const details = doc.createElement("div");
  details.className = "lw-v8-project-details";
  const title = doc.createElement("h2");
  title.textContent = name;
  const caption = doc.createElement("small");
  caption.textContent = badge || (hasDraft ? "Private draft" : "No saved draft yet");
  details.append(title, caption);
  summary.append(placeholder, details);
  const open = doc.createElement("button");
  open.type = "button";
  open.textContent = hasDraft ? "Open draft" : "Open website";
  open.setAttribute("aria-label", open.textContent + ": " + name);
  if (open.dataset) open.dataset.projectId = project.projectId;
  open.addEventListener("click", () => onOpen(project));
  card.append(summary, open);
  return { card, open };
}
