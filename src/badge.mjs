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
// Every declaration is inline and !important: an inline !important
// declaration outranks any author stylesheet, !important and cascade
// layers included, so a Free site's own CSS can't hide or shrink it.
// Residual risk (documented in docs/V0.6-plans.md): CSS can still act on
// ancestors (html/body clipping or transforms) or cover the badge with an
// overlay. That hides the site's own content too, and is a policy matter
// for review, not something markup can prevent.
const BADGE_STYLE = [
  "all:revert",
  "display:block",
  "position:static",
  "visibility:visible",
  "opacity:1",
  "margin:0",
  "padding:12px 16px",
  "font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
  "text-align:center",
  "color:#1f2421",
  "background:#f4f4f0",
  "border-top:1px solid #d9dbd3",
  "transform:none",
  "clip-path:none",
  "filter:none",
]
  .map((d) => d + " !important")
  .join(";");
export const BADGE_HTML = `<p ${BADGE_ATTR} style="${BADGE_STYLE}">Made with Liveward</p>`;

// Fails toward showing the badge: only a plan that explicitly allows
// removing it goes without.
export const badgeRequired = (plan) => PLANS[plan]?.limits?.removeBadge !== true;

// A small HTML tokenizer, enough to find real tags: it skips comments,
// doctypes and other markup declarations, and the contents of raw-text
// elements, the way a browser does. So "</body>" inside a comment, a script
// or a textarea is never mistaken for the end of the body, and only an
// attribute named exactly data-liveward-badge marks a badge.
const RAW_TEXT = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
]);
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g;
// Inside SVG and MathML, script, style, title and textarea are ordinary
// elements whose contents a browser tokenizes as tags, so no raw-text
// skipping happens there.
const FOREIGN = new Set(["svg", "math"]);

function scan(html) {
  const tags = [];
  let i = 0;
  let open = null; // what an unterminated construct at the end needs closing
  let foreign = 0; // open svg/math elements
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end === -1) {
        open = "-->";
        break;
      }
      i = end + 3;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][^\s/>]*)/.exec(html.slice(lt, lt + 64));
    if (!m) {
      if (/^<[!?]/.test(html.slice(lt, lt + 2))) {
        const end = html.indexOf(">", lt);
        if (end === -1) {
          open = ">";
          break;
        }
        i = end + 1;
      } else i = lt + 1;
      continue;
    }
    // The tag ends at the first ">" outside a quoted attribute value.
    let j = lt + m[0].length;
    let quote = null;
    for (; j < html.length; j++) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (j >= html.length) {
      open = (quote ?? "") + ">";
      break;
    }
    const name = m[2].toLowerCase();
    const closing = m[1] === "/";
    const attrs = closing
      ? []
      : [...html.slice(lt + m[0].length, j).matchAll(ATTR)].map((a) => a[1].toLowerCase());
    if (FOREIGN.has(name)) foreign = Math.max(0, foreign + (closing ? -1 : 1));
    tags.push({ start: lt, end: j + 1, name, closing, attrs, foreign: foreign > 0 });
    i = j + 1;
    // Everything after <plaintext> is text, end tags included.
    if (!closing && name === "plaintext" && !foreign) break;
    if (!closing && !foreign && RAW_TEXT.has(name)) {
      const re = new RegExp(`</${name}[\\s/>]`, "ig");
      re.lastIndex = i;
      const close = re.exec(html);
      if (!close) {
        open = `</${name}>`;
        break;
      }
      i = close.index;
    }
  }
  return { tags, open };
}

// Returns the document with every badge removed.
export function stripBadge(html) {
  if (typeof html !== "string") return html;
  const { tags } = scan(html);
  // Remove existing badges. A badge is text only, so removal stops at the
  // very next tag: an exact-attribute <p> and its text, plus a </p> only if
  // that is the next tag. Any other tag (a new <p>, a <div>, a parent's end
  // tag) closes the paragraph in the browser too, so nothing after it is
  // ever removed.
  const cuts = [];
  for (let k = 0; k < tags.length; k++) {
    const t = tags[k];
    if (t.closing || t.name !== "p" || !t.attrs.includes(BADGE_ATTR)) continue;
    const next = tags[k + 1];
    if (next?.closing && next.name === "p") cuts.push([t.start, next.end]);
    else cuts.push([t.start, next ? next.start : html.length]);
  }
  let clean = html;
  for (const [from, to] of cuts.reverse()) clean = clean.slice(0, from) + clean.slice(to);
  return clean;
}

// Markup that would keep an appended badge from showing: a frameset page
// has no body, plaintext turns the rest of the page into text, and a badge
// left inside an open template, select, details or dialog, or an element
// marked hidden or inert, is not rendered. An open svg or math alone is
// fine: a <p> breaks out of foreign content back into the body. But an
// open SVG foreignObject, desc or title, or MathML annotation-xml, takes
// the <p> in, where it is clipped or not rendered (checked in Chromium).
// Elements are matched by name with a simple stack, so an unusual page is
// refused rather than published with a badge nobody sees.
const CONTAINERS = new Set(["template", "select", "details", "dialog"]);
const INTEGRATION = new Set(["foreignobject", "desc", "title", "annotation-xml"]);
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
function blocker(tags, at) {
  for (const t of tags)
    if (!t.closing && (t.name === "frameset" || t.name === "plaintext")) return t.name;
  const stack = [];
  for (const t of tags) {
    if (t.start >= at) break;
    if (t.closing) {
      const k = stack.findLastIndex((name) => name === t.name);
      if (k !== -1) stack.splice(k);
    } else if (
      !VOID.has(t.name) &&
      (CONTAINERS.has(t.name) ||
        (t.foreign && INTEGRATION.has(t.name)) ||
        t.attrs.includes("hidden") ||
        t.attrs.includes("inert"))
    )
      stack.push(t.name);
  }
  return stack.length ? stack.at(-1) : null;
}

export class BadgePlacementError extends Error {
  constructor(reason) {
    super("The Made with Liveward badge can't be shown on this page (" + reason + ").");
    this.code = "badge_placement";
    this.reason = reason;
  }
}

// Returns the document with exactly one badge, appended to the real body.
// Throws BadgePlacementError when the page's markup would hide it; the
// publish route refuses such a publish with that code.
export function withBadge(html) {
  if (typeof html !== "string") return html;
  const clean = stripBadge(html);
  const scanned = scan(clean);
  const tags = scanned.tags;
  const last = (name) => tags.findLast((t) => t.closing && t.name === name);
  const at = last("body") ?? last("html");
  const where = at ? at.start : clean.length;
  const reason = blocker(tags, where);
  if (reason) throw new BadgePlacementError(reason);
  if (at) return clean.slice(0, at.start) + BADGE_HTML + clean.slice(at.start);
  // No closing tag: close whatever the document leaves open, then append.
  return clean + (scanned.open ?? "") + BADGE_HTML;
}

// The document to publish for a plan. It's decided on every publish from
// the plan at that moment: a paid plan strips any badge (an upgrade
// followed by a republish removes it), and Free adds exactly one (a
// downgrade followed by a republish brings it back). Releases already live
// keep the badge state they were published with until republished.
export const publishable = (html, plan) =>
  badgeRequired(plan) ? withBadge(html) : stripBadge(html);
