// #165 shared curated-photo credits footer (local prep, 2026-12-15).
//
// One builder for the Worker pre-resolve (src/curated-preresolve.mjs,
// committed document) and the Studio preview resolver
// (public/curated-preview.js, preview only), so the disclosure a user
// sees in preview is byte-identical to the one that ships. Pure string
// helpers, no imports beyond the detection constants.
import { CREDITS_ATTRIBUTE } from "./curated-detection.js";

const escapeHtml = (v) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const nonEmpty = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function curatedCreditsFooter(assets) {
  if (!Array.isArray(assets)) return "";
  // Fail closed on incomplete catalog metadata: an asset missing its
  // title, license, version, or creator/source is omitted rather than
  // rendered as a fabricated "via undefined (undefined undefined)"
  // disclosure. Complete credits still ship.
  const parts = [];
  for (const asset of assets) {
    const title = nonEmpty(asset?.title);
    const license = nonEmpty(asset?.license);
    const licenseVersion = nonEmpty(asset?.licenseVersion);
    const creator = nonEmpty(asset?.creator);
    const source = nonEmpty(asset?.source);
    // License version is optional: the Pixabay Content License has no
    // version number, and inventing one would be a false credit.
    if (!title || !license || (!creator && !source)) continue;
    const credit = creator ? `by ${escapeHtml(creator)}` : `via ${escapeHtml(source)}`;
    parts.push(
      `\u201c${escapeHtml(title)}\u201d ${credit} (${escapeHtml(license)}${licenseVersion ? " " + escapeHtml(licenseVersion) : ""})`,
    );
  }
  if (!parts.length) return "";
  return (
    `<footer class="liveward-photo-credits" ${CREDITS_ATTRIBUTE} style="display:block!important;visibility:visible!important;opacity:1!important;background:#fff!important;color:#374151!important;font:12px/1.5 system-ui,sans-serif;margin:32px 0 0;padding:16px;border-top:1px solid #e5e7eb">Illustrative stock photos: ` +
    parts.join(" \u00b7 ") +
    ". These licensed stock images do not show this business's actual products or premises.</footer>"
  );
}

// Takes one photo's credit out of the footer, for a photo the person removed
// or replaced with their own. Every other credit stays as written; the footer
// goes when nothing is left to credit.
export function removePhotoCredit(html, title) {
  const footer = extractCreditsFooter(html);
  if (!footer) return html;
  const m = footer.match(
    /^([\s\S]*?Illustrative stock photos: )([\s\S]*)(\. These licensed [\s\S]*)$/,
  );
  if (!m) return html;
  const parts = m[2].split(" \u00b7 ");
  const at = parts.findIndex((part) => part.startsWith(`\u201c${escapeHtml(title)}\u201d `));
  if (at < 0) return html;
  parts.splice(at, 1);
  return html.replace(footer, () => (parts.length ? m[1] + parts.join(" \u00b7 ") + m[3] : ""));
}

const FOOTER_PATTERN = new RegExp(
  `<footer\\b[^>]*${CREDITS_ATTRIBUTE}[^>]*>[\\s\\S]*?<\\/footer\\s*>`,
  "gi",
);

export function stripCreditsFooter(html) {
  return typeof html === "string" ? html.replace(FOOTER_PATTERN, "") : "";
}

// First existing credits footer, verbatim, or "" — used to preserve
// credits for legacy unmarked embeds whose asset cannot be identified
// from the metadata catalog (see curated-preresolve.mjs).
export function extractCreditsFooter(html) {
  if (typeof html !== "string") return "";
  const match = html.match(new RegExp(FOOTER_PATTERN.source, "i"));
  return match ? match[0] : "";
}

export function appendCreditsFooter(html, footer) {
  if (typeof html !== "string") return "";
  if (typeof footer !== "string" || !footer) return html;
  // Replacer function, not a replacement string: a credit containing
  // "$&" or "$`" must insert verbatim, not expand to the matched
  // </body> / preceding document and corrupt or duplicate the page.
  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, () => footer + "</body>");
  if (/<\/html\s*>/i.test(html)) return html.replace(/<\/html\s*>/i, () => footer + "</html>");
  return html + footer;
}
