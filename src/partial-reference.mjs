/**
 * Collect only allowlisted structural tag names from a bounded HTML prefix.
 * This is a conservative source observation, not a DOM renderer or sanitizer.
 * Never forward raw attributes, text, CSS, URLs, or the original document.
 */
const STRUCTURE = new Set([
  "header",
  "nav",
  "main",
  "section",
  "article",
  "aside",
  "footer",
  "h1",
  "h2",
  "img",
  "button",
  "form",
  "table",
  "ul",
  "ol",
]);
const USEFUL = new Set(["header", "nav", "main", "section", "article", "h1", "h2"]);
const RAW = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "iframe",
  "xmp",
  "noembed",
  "noframes",
  "noscript",
]);
const INERT = new Set(["template", "svg", "math"]);
const MAX_PREFIX = 524288;
const MAX_MARKUP = 100000;

export function partialStructure(prefix) {
  if (typeof prefix !== "string" || prefix.length > MAX_PREFIX) return null;
  const tagName = /<\/?([a-z][a-z0-9:-]*)(?=[\t\n\r\f />])/iy;
  let cursor = 0,
    size = 0,
    useful = false,
    head = false;
  const inert = [],
    chunks = [];
  while (cursor < prefix.length) {
    const start = prefix.indexOf("<", cursor);
    if (start === -1) break;
    if (prefix.startsWith("<!--", start)) {
      const end = prefix.indexOf("-->", start + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    tagName.lastIndex = start;
    const match = tagName.exec(prefix);
    const declaration = prefix[start + 1] === "!" || prefix[start + 1] === "?";
    if (!match && !declaration) {
      cursor = start + 1;
      continue;
    }
    // Never scan the same attribute region twice, including quoted ">" or "<".
    let end = match ? tagName.lastIndex : start + 2,
      quote = "";
    for (; end < prefix.length; end++) {
      const ch = prefix[end];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">" || ch === "<") break;
    }
    if (end === prefix.length) break;
    if (prefix[end] !== ">") {
      // A malformed opening boundary could hide fake structure. Use earlier evidence only.
      break;
    }
    cursor = end + 1;
    if (!match) continue;
    const tag = match[1].toLowerCase(),
      close = prefix[start + 1] === "/";
    if (inert.length && close && tag === inert.at(-1)) {
      inert.pop();
      continue;
    }
    if (close) {
      if (tag === "head" && !inert.length) head = false;
      continue;
    }
    if (INERT.has(tag)) {
      // Slash closes SVG/MathML tags but is ignored by HTML template.
      if (tag === "template" || prefix[end - 1] !== "/") inert.push(tag);
      continue;
    }
    if (tag === "plaintext") break;
    if (RAW.has(tag)) {
      // The regex uses only fixed allowlisted tag names. Real HTML raw-text end
      // tags terminate the mode even if surrounded by JS/CSS quotes.
      const rawEnd = new RegExp("</" + tag + "(?=[\\t\\n\\r\\f />])", "ig");
      rawEnd.lastIndex = cursor;
      const matchEnd = rawEnd.exec(prefix);
      if (!matchEnd) break;
      cursor = matchEnd.index;
      continue;
    }
    if (inert.length) continue;
    if (tag === "head") head = true;
    if (tag === "body") head = false;
    if (head || !STRUCTURE.has(tag)) continue;
    const mark = "<" + tag + ">";
    if (size + mark.length > MAX_MARKUP) break;
    chunks.push(mark);
    size += mark.length;
    if (USEFUL.has(tag)) useful = true;
  }
  return useful ? chunks.join("") : null;
}
