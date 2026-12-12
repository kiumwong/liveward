// "Made with Liveward" badge (#117, plan table approved Dec 12): shown on
// Free sites, removable on Creator and Pro. Added at publish time, after
// repair, so the generator and the editor never see it.
//
// Published sites are served sandboxed with no navigation (SITE_CSP), so
// the badge is plain text, not a link. It uses inline styles only, which
// the site CSP allows, and sits in normal flow at the end of the body so it
// never covers the site's own content.
import { PLANS } from "./entitlements.mjs";

export const BADGE_ATTR = "data-liveward-badge";
export const BADGE_HTML =
  `<p ${BADGE_ATTR} style="all:revert;display:block;margin:0;padding:12px 16px;` +
  "font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;" +
  'color:#1f2421;background:#f4f4f0;border-top:1px solid #d9dbd3">Made with Liveward</p>';

// Fails toward showing the badge: only a plan that explicitly allows
// removing it goes without.
export const badgeRequired = (plan) => PLANS[plan]?.limits?.removeBadge !== true;

const EXISTING = new RegExp(`<p\\s+${BADGE_ATTR}\\b[^>]*>[\\s\\S]*?<\\/p>`, "gi");

// Returns the document with exactly one badge at the end of the body.
export function withBadge(html) {
  if (typeof html !== "string") return html;
  const clean = html.replace(EXISTING, "");
  const close = clean.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  if (close !== -1) return clean.slice(0, close) + BADGE_HTML + clean.slice(close);
  const end = clean.search(/<\/html\s*>(?![\s\S]*<\/html\s*>)/i);
  if (end !== -1) return clean.slice(0, end) + BADGE_HTML + clean.slice(end);
  return clean + BADGE_HTML;
}

// The document to publish for a plan.
export const publishable = (html, plan) => (badgeRequired(plan) ? withBadge(html) : html);
