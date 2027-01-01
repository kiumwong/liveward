// V8 dashboard card. The list supplies title and revision ID only. Never
// fetch every private document just to populate the dashboard.
import { CONTENT_CSP } from "./content-csp.js";

const allowedTags = new Set(
  "a abbr article aside b blockquote br caption code dd div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img li main nav ol p pre section small span strong style table tbody td th thead tr ul".split(
    " ",
  ),
);
const voidTags = new Set(["br", "hr", "img"]);
// Keep only bounded, correctly labelled raster signatures. Unsupported,
// oversized and malformed images remain absent in the simplified view.
export function savedPreviewBitmap(value) {
  if (typeof value !== "string" || value.length > 128000) return false;
  const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  try {
    const bytes = atob(match[2].slice(0, 20));
    switch (match[1].toLowerCase()) {
      case "png":
        return bytes.startsWith("\x89PNG\r\n\x1a\n");
      case "jpeg":
        return bytes.startsWith("\xff\xd8\xff");
      case "gif":
        return bytes.startsWith("GIF87a") || bytes.startsWith("GIF89a");
      case "webp":
        return bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP";
      default:
        return false;
    }
  } catch {
    return false;
  }
}

const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// Parse only in an inert template; never insert its nodes into the parent
// document. Reconstruct a deliberately non-interactive HTML-only subset
// rather than assigning untrusted source or parser-serialized markup.
// No navigation capable element, external URL, or event handler survives.
// CSS and inline bitmap images are retained with the existing strict CSP.
export function savedCardPreview(document, html) {
  if (typeof html !== "string" || !html || html.length > 160000) return null;
  const template = document.createElement("template");
  if (!template.content?.querySelector) return null;
  template.innerHTML = html;
  const htmlText = (tag) => {
    const el = template.content.querySelector(tag);
    return el?.namespaceURI === "http://www.w3.org/1999/xhtml" ? el.textContent : "";
  };
  const pageTitle = htmlText("title").replace(/\s+/g, " ").trim();
  const heading = htmlText("h1").replace(/\s+/g, " ").trim();
  const rawTitle = pageTitle || (heading ? "Heading: " + heading : "");
  const title = rawTitle.length > 120 ? rawTitle.slice(0, 119) + "…" : rawTitle;
  const serialize = (node, depth = 0) => {
    if (depth > 64) return "";
    if (node.nodeType === 3) return escape(node.textContent);
    if (node.nodeType !== 1 || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return "";
    const tag = node.localName;
    if (!allowedTags.has(tag)) return "";
    if (tag === "style")
      return "<style>" + String(node.textContent).replaceAll("<", "\\3c ") + "</style>";
    let attrs = "";
    for (const name of ["class", "id", "alt", "width", "height", "role"]) {
      const value = node.getAttribute(name);
      if (value != null) attrs += " " + name + '="' + escape(value) + '"';
    }
    if (tag === "img") {
      const src = node.getAttribute("src");
      if (savedPreviewBitmap(src)) attrs += ' src="' + src + '"';
    }
    return (
      "<" +
      tag +
      attrs +
      ">" +
      (voidTags.has(tag)
        ? ""
        : Array.from(node.childNodes, (child) => serialize(child, depth + 1)).join("") +
          "</" +
          tag +
          ">")
    );
  };
  const body = Array.from(template.content.childNodes, (node) => serialize(node)).join("");
  if (!body.trim()) return null;
  return {
    title,
    srcdoc:
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="' +
      CONTENT_CSP +
      '"><meta charset="utf-8"></head><body>' +
      body +
      "</body></html>",
  };
}

export const dashboardPublicationLabel = (state) =>
  ({
    private: "Private draft",
    published: "Published",
    unpublished_changes: "Unpublished changes",
    unconfirmed: "Publication unconfirmed",
  })[state] ?? "Publication status unavailable";

export function createDashboardV8Card({
  document: doc,
  project,
  badge,
  onOpen,
  onPreview,
  onMore,
  onPublish,
}) {
  const name = project.title || "Untitled website";
  const hasDraft = typeof project.revisionId === "string" && project.revisionId.length > 0;
  const card = doc.createElement("li");
  card.className = "lw-workspace-card lw-v8-project-row";
  if (card.dataset) {
    card.dataset.lwTitle = name.toLowerCase();
    card.dataset.lwSortName = name;
    card.dataset.lwPublication = project.publicationState ?? "unknown";
  }
  const summary = doc.createElement("div");
  summary.className = "lw-v8-project-summary";
  const placeholder = doc.createElement("span");
  placeholder.className = "lw-v8-project-placeholder";
  const details = doc.createElement("div");
  details.className = "lw-v8-project-details";
  const title = doc.createElement("h2");
  title.textContent = name;
  const caption = doc.createElement("small");
  const publication = doc.createElement("span");
  publication.className = "lw-v8-project-state";
  publication.dataset.state = project.publicationState ?? "unknown";
  publication.textContent = dashboardPublicationLabel(project.publicationState);
  const captionText = badge || (hasDraft ? "Saved website" : "Idea only · Not saved yet");
  caption.textContent = captionText;
  details.append(publication, title, caption);
  summary.append(placeholder, details);
  const open = doc.createElement("button");
  open.type = "button";
  open.className = "lw-v8-project-edit primary";
  open.textContent = hasDraft ? "Edit website" : "Continue idea";
  open.setAttribute("aria-label", open.textContent + ": " + name);
  if (open.dataset) open.dataset.projectId = project.projectId;
  open.addEventListener("click", () => onOpen(project));
  if (hasDraft && (typeof onMore === "function" || typeof onPublish === "function")) {
    const actions = doc.createElement("div");
    actions.className = "lw-v8-project-actions";
    actions.appendChild(open);
    if (typeof onPublish === "function") {
      const publish = doc.createElement("button");
      publish.type = "button";
      publish.textContent =
        project.publicationState === "published"
          ? "Manage site"
          : project.publicationState === "unpublished_changes"
            ? "Review changes"
            : "Review & publish";
      publish.setAttribute("aria-label", publish.textContent + ": " + name);
      publish.addEventListener("click", () => onPublish(project));
      actions.appendChild(publish);
    }
    if (typeof onMore === "function") {
      const more = doc.createElement("button");
      more.type = "button";
      more.textContent = "•••";
      more.setAttribute("aria-label", "More options for " + name);
      more.addEventListener("click", () => onMore(project, more));
      actions.appendChild(more);
    }
    card.append(summary, actions);
  } else card.append(summary, open);
  if (!hasDraft || typeof onPreview !== "function") {
    placeholder.setAttribute("aria-hidden", "true");
    return { card, open };
  }
  // Explicitly load only this confirmed revision. The V8 image frame stays
  // the same size; prompt-only projects never offer a fake preview.
  const preview = doc.createElement("button");
  preview.type = "button";
  preview.textContent = "Preview";
  preview.setAttribute("aria-label", "Preview saved website: " + name);
  placeholder.appendChild(preview);
  preview.addEventListener("click", async () => {
    if (preview.disabled) return;
    preview.disabled = true;
    preview.textContent = "Loading…";
    try {
      const result = await onPreview(project);
      const built = result && savedCardPreview(doc, result.html);
      if (!built || !result.isCurrent()) {
        preview.textContent = "Retry preview";
        return;
      }
      if (built.title) {
        title.textContent = built.title;
        card.dataset.lwTitle = (name + " " + built.title).toLowerCase();
        open.setAttribute("aria-label", open.textContent + ": " + built.title);
      }
      caption.textContent = captionText + " · Simplified site preview";
      const frame = doc.createElement("iframe");
      frame.className = "lw-v8-project-preview";
      frame.setAttribute("title", "Simplified saved website preview: " + title.textContent);
      frame.setAttribute("sandbox", "");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.srcdoc = built.srcdoc;
      const focused = doc.activeElement === preview;
      placeholder.replaceChildren(frame);
      if (focused) open.focus?.();
    } catch {
      preview.textContent = "Retry preview";
    } finally {
      preview.disabled = false;
    }
  });
  return { card, open };
}
