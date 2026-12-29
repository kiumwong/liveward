// #208 saved-website favicon, owned by verified workspace composition.
// The saved v1 document stays the source of truth; no second storage mechanism.
// A bounded inert meta marker records deterministic settings, never image URLs.
import { buildSiteRevisionArtifact, findHeadEnd } from "./site-favicon.mjs";
import { prefix, suffix, existingMarker, stripSavedFaviconMarker } from "./v1-favicon-marker.mjs";
import {
  validPrivateDocument,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_CHARS,
} from "./workspace-runtime/document.mjs";

const documentOk = (html) => validPrivateDocument({ documentContractVersion: 1, html });

// Called only for intentionally new saved sites, before the existing save
// journal hashes bytes. The caller owns the decision to add a default.
export async function prepareNewSavedFavicon(html, { siteName, accent, mode = "default" } = {}) {
  if (!documentOk(html) || !["default", "none"].includes(mode)) return html;
  if (existingMarker(html) || html.includes(prefix)) return html;
  const end = findHeadEnd(html);
  if (end < 0) return html;
  let value = "none";
  if (mode === "default") {
    if (typeof siteName !== "string" || !siteName.isWellFormed()) return html;
    const name = siteName.slice(0, 256).normalize("NFC").trim();
    if (!name) return html;
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name));
    const seed = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
    const color =
      typeof accent === "string" && /^#[0-9a-f]{6}$/i.test(accent)
        ? accent.slice(1).toLowerCase()
        : "-";
    value = "default:" + seed + ":" + color;
  }
  const candidate = html.slice(0, end) + "\n" + prefix + value + suffix + html.slice(end);
  return documentOk(candidate) ? candidate : html;
}

// No passthrough of input icon markup. Repair first (as before), then generate
// bounded local PNG from the confirmed saved record's inert marker.
export function buildConfirmedV1FaviconExport({
  expectedRevisionId,
  revision,
  repair,
  limits = { maxChars: MAX_DOCUMENT_CHARS, maxBytes: MAX_DOCUMENT_BYTES },
}) {
  if (
    typeof expectedRevisionId !== "string" ||
    !expectedRevisionId ||
    revision?.id !== "rev-" + expectedRevisionId ||
    revision.documentContractVersion !== 1 ||
    !documentOk(revision.html)
  ) {
    return { ok: false, reason: "revision_unavailable" };
  }
  const intent = existingMarker(revision.html);
  return buildSiteRevisionArtifact(
    expectedRevisionId,
    {
      revisionId: expectedRevisionId,
      html: stripSavedFaviconMarker(repair(stripSavedFaviconMarker(revision.html)).html),
      ...(intent ? { faviconIntent: { ...intent, revisionId: expectedRevisionId } } : {}),
    },
    limits,
  );
}
