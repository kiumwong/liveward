/**
 * Shrink fetched HTML before analysis by dropping parts that carry no design
 * evidence: comments, inline script bodies, inline SVG drawings and long
 * data: URIs. Script tags themselves stay (empty) so widget detection can
 * still read their src. Styles, attributes and visible markup are kept.
 *
 * One forward pass with indexOf, so cost stays linear in the input even for
 * hostile pages. An unclosed comment, script or SVG keeps the rest of the
 * page as it is, so later checks still treat it as raw text.
 */
const DATA_URI = /data:[^,"'()\s:<>]{0,100},[^"'()\s<>]{200,}/gi;

function boundary(lower, at) {
  const c = lower.charCodeAt(at);
  // whitespace, '/', '>' or end of input
  return Number.isNaN(c) || c === 47 || c === 62 || c <= 32;
}

function keep(out, text) {
  out.push(text.includes("data:") ? text.replace(DATA_URI, "data:,") : text);
}

export function compactHtml(html) {
  if (typeof html !== "string" || !html) return html;
  const lower = html.toLowerCase();
  const out = [];
  let i = 0;
  while (i < html.length) {
    const lt = lower.indexOf("<", i);
    if (lt < 0) break;
    if (lower.startsWith("<!--", lt)) {
      const end = lower.indexOf("-->", lt + 4);
      if (end < 0) break;
      keep(out, html.slice(i, lt));
      i = end + 3;
      continue;
    }
    const tag =
      lower.startsWith("<script", lt) && boundary(lower, lt + 7)
        ? "script"
        : lower.startsWith("<svg", lt) && boundary(lower, lt + 4)
          ? "svg"
          : null;
    if (!tag) {
      keep(out, html.slice(i, lt + 1));
      i = lt + 1;
      continue;
    }
    const open = lower.indexOf(">", lt);
    const close = open < 0 ? -1 : lower.indexOf("</" + tag, open + 1);
    const closeEnd = close < 0 ? -1 : lower.indexOf(">", close);
    if (closeEnd < 0) break;
    keep(out, html.slice(i, lt));
    // Keep the script's opening tag (its src names embedded widgets).
    out.push(tag === "script" ? html.slice(lt, open + 1) + "</script>" : "<svg></svg>");
    i = closeEnd + 1;
  }
  if (i < html.length) keep(out, html.slice(i));
  return out.join("");
}
