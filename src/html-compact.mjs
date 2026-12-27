/**
 * Shrink fetched HTML before analysis by dropping parts that carry no design
 * evidence: comments, inline script bodies, inline SVG drawings and long
 * data: URIs (and, on request, moves <style> contents out). Script tags themselves stay (empty) so widget detection can
 * still read their src. Styles, attributes and visible markup are kept.
 *
 * One forward pass with indexOf, so cost stays linear in the input even for
 * hostile pages. An unclosed comment, script or SVG keeps the rest of the
 * page as it is, so later checks still treat it as raw text.
 */
const DATA_URI = /data:[^,"'()\s:<>]{0,100},[^"'()\s<>]{200,}/gi;

// Elements whose content is raw text: a "<script>" inside them is text, so
// they are skipped whole and left unchanged.
const RAW_TEXT = ["style", "textarea", "title", "xmp", "noembed", "noframes", "iframe", "noscript"];

// Case-insensitive ASCII match of tag `name` (lowercase) at `at`. Works on
// the original string, so offsets never shift the way String#toLowerCase can
// shift them (it lengthens some Unicode characters, such as "İ").
function nameAt(html, at, name) {
  for (let k = 0; k < name.length; k++)
    if ((html.charCodeAt(at + k) | 0x20) !== name.charCodeAt(k)) return false;
  const c = html.charCodeAt(at + name.length);
  // followed by whitespace, '/', '>' or the end of input
  return Number.isNaN(c) || c === 47 || c === 62 || c <= 32;
}

const SPECIAL = new Set([..."stxni"].map((c) => c.charCodeAt(0)));
const isLetter = (c) => (c | 0x20) >= 97 && (c | 0x20) <= 122;

// Index of the '>' that ends the tag opened at `lt`, skipping quoted
// attribute values, or -1 when the tag never ends.
function tagEnd(html, lt) {
  let afterEquals = false;
  for (let j = lt + 1; j < html.length; j++) {
    const c = html.charCodeAt(j);
    if (c === 62) return j;
    if ((c === 34 || c === 39) && afterEquals) {
      j = html.indexOf(c === 34 ? '"' : "'", j + 1);
      if (j < 0) return -1;
      afterEquals = false;
    } else if (c === 61) afterEquals = true;
    else if (c > 32) afterEquals = false;
  }
  return -1;
}

// The end of the first matching close tag (index after its '>'), or -1.
function closeTag(html, from, name) {
  for (let at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 2))
    if (nameAt(html, at + 2, name)) {
      const end = html.indexOf(">", at);
      return end < 0 ? -1 : end + 1;
    }
  return -1;
}

// The end of the </svg> that closes an <svg> whose open tag ends at `from`,
// counting nested <svg> elements, or -1.
function svgEnd(html, from) {
  let depth = 1;
  for (let lt = html.indexOf("<", from); lt >= 0; lt = html.indexOf("<", lt + 1)) {
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      if (close < 0) return -1;
      lt = close + 2;
    } else if (html.charCodeAt(lt + 1) === 47 && nameAt(html, lt + 2, "svg")) {
      const end = html.indexOf(">", lt);
      if (end < 0) return -1;
      if (--depth === 0) return end + 1;
      lt = end;
    } else if (isLetter(html.charCodeAt(lt + 1))) {
      const end = tagEnd(html, lt);
      if (end < 0) return -1;
      if (nameAt(html, lt + 1, "svg") && html.charCodeAt(end - 1) !== 47) depth++;
      lt = end;
    }
  }
  return -1;
}

function keep(out, text) {
  if (text) out.push(/data:/i.test(text) ? text.replace(DATA_URI, "data:,") : text);
}

// With a `styles` array, <style> contents are moved into it (the empty
// <style></style> tags stay), so a huge inline stylesheet can be sampled on
// its own budget instead of crowding visible markup out of the analysis.
export function compactHtml(html, styles) {
  if (typeof html !== "string" || !html) return html;
  const out = [];
  let kept = 0; // start of the text not yet copied to out
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      if (close < 0) break;
      keep(out, html.slice(kept, lt));
      kept = i = close + 3;
      continue;
    }
    if (!isLetter(html.charCodeAt(lt + 1))) {
      i = lt + 1;
      continue;
    }
    const open = tagEnd(html, lt);
    if (open < 0) break;
    // Only names starting s, t, x, n or i need a closer look.
    if (!SPECIAL.has(html.charCodeAt(lt + 1) | 0x20)) {
      i = open + 1;
      continue;
    }
    const raw = RAW_TEXT.find((name) => nameAt(html, lt + 1, name));
    if (raw) {
      // Left as it is; continue after its close tag.
      const end = closeTag(html, open + 1, raw);
      if (end < 0) break;
      if (styles && raw === "style") {
        const closeStart = html.lastIndexOf("</", end - 1);
        styles.push(html.slice(open + 1, closeStart));
        keep(out, html.slice(kept, open + 1));
        kept = closeStart;
      }
      i = end;
    } else if (nameAt(html, lt + 1, "script")) {
      const end = closeTag(html, open + 1, "script");
      if (end < 0) break;
      keep(out, html.slice(kept, lt));
      // Keep the script's opening tag (its src names embedded widgets).
      out.push(html.slice(lt, open + 1) + "</script>");
      kept = i = end;
    } else if (nameAt(html, lt + 1, "svg")) {
      const end = html.charCodeAt(open - 1) === 47 ? open + 1 : svgEnd(html, open + 1);
      if (end < 0) break;
      keep(out, html.slice(kept, lt));
      out.push("<svg></svg>");
      kept = i = end;
    } else i = open + 1;
  }
  keep(out, html.slice(kept));
  return out.join("");
}

// Block-level elements a long page is cut between, so each kept part starts
// at a whole element rather than in the middle of one.
const BLOCK = [
  "section",
  "article",
  "footer",
  "aside",
  "header",
  "nav",
  "main",
  "figure",
  "form",
  "table",
  "ul",
  "ol",
  "div",
];
const isBlockAt = (html, at) => BLOCK.some((name) => nameAt(html, at + 1, name));

/**
 * Fit compacted markup into `budget` characters. A page that fits is
 * returned unchanged. A longer page keeps its top (header, hero and first
 * sections) and its bottom (last sections and footer), cut at block-element
 * starts, and drops part of the middle, so the analysis sees how the page
 * begins and ends instead of only its first part.
 */
export function pageWindow(html, budget) {
  if (typeof html !== "string" || html.length <= budget) return html;
  const headLimit = Math.floor(budget * 0.7);
  // The last block start in the second half of the head budget.
  let headEnd = -1;
  for (
    let at = html.lastIndexOf("<", headLimit);
    at >= headLimit / 2;
    at = html.lastIndexOf("<", at - 1)
  )
    if (isBlockAt(html, at)) {
      headEnd = at;
      break;
    }
  if (headEnd < 0) {
    // No block start: cut in text, or before a tag the limit falls inside.
    const lt = html.lastIndexOf("<", headLimit - 1);
    headEnd = lt > html.lastIndexOf(">", headLimit - 1) ? lt : headLimit;
  }
  const tailBudget = budget - headEnd - 1;
  const tailFrom = html.length - tailBudget;
  // The first block start in the first half of the tail budget.
  let tailStart = -1;
  for (
    let at = html.indexOf("<", tailFrom);
    at >= 0 && at <= tailFrom + tailBudget / 2;
    at = html.indexOf("<", at + 1)
  )
    if (isBlockAt(html, at)) {
      tailStart = at;
      break;
    }
  if (tailStart < 0) {
    // No block start: start in text, or after a tag the cut falls inside.
    const lt = html.indexOf("<", tailFrom);
    const gt = html.indexOf(">", tailFrom);
    tailStart = gt >= 0 && (lt < 0 || gt < lt) ? gt + 1 : tailFrom;
  }
  if (tailStart < headEnd) return html.slice(0, headEnd);
  return html.slice(0, headEnd) + "\n" + html.slice(tailStart);
}
