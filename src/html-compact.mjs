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

// Case-insensitive ASCII match of `name` (lowercase) at `at`. Works on the
// original string, so offsets never shift the way String#toLowerCase can
// shift them (it lengthens some Unicode characters, such as "İ").
function nameAt(html, at, name) {
  for (let k = 0; k < name.length; k++)
    if ((html.charCodeAt(at + k) | 0x20) !== name.charCodeAt(k)) return false;
  const c = html.charCodeAt(at + name.length);
  // followed by whitespace, '/', '>' or the end of input
  return Number.isNaN(c) || c === 47 || c === 62 || c <= 32;
}

// The end of the matching close tag (index after its '>'), or -1.
function closeTag(html, from, name) {
  for (let at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 2))
    if (nameAt(html, at + 2, name)) {
      const end = html.indexOf(">", at);
      return end < 0 ? -1 : end + 1;
    }
  return -1;
}

function keep(out, text) {
  if (text) out.push(/data:/i.test(text) ? text.replace(DATA_URI, "data:,") : text);
}

export function compactHtml(html) {
  if (typeof html !== "string" || !html) return html;
  const out = [];
  let kept = 0; // start of the text not yet copied to out
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    let end, replacement;
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      if (close < 0) break;
      end = close + 3;
      replacement = "";
    } else {
      const tag = nameAt(html, lt + 1, "script")
        ? "script"
        : nameAt(html, lt + 1, "svg")
          ? "svg"
          : null;
      if (!tag) {
        i = lt + 1;
        continue;
      }
      const open = html.indexOf(">", lt);
      end = open < 0 ? -1 : closeTag(html, open + 1, tag);
      if (end < 0) break;
      // Keep the script's opening tag (its src names embedded widgets).
      replacement = tag === "script" ? html.slice(lt, open + 1) + "</script>" : "<svg></svg>";
    }
    keep(out, html.slice(kept, lt));
    out.push(replacement);
    kept = i = end;
  }
  keep(out, html.slice(kept));
  return out.join("");
}
