// #208 reserved canonical marker only. Independent of gated workspace runtime.
import { findHeadEnd } from "./site-favicon.mjs";
export const prefix = '<meta name="liveward-favicon-v1" content="';
export const suffix = '">';
const mark =
  /^<meta name="liveward-favicon-v1" content="(none|default:([a-f0-9]{64}):([a-f0-9]{6}|-))">$/;
function scanMarkers(html) {
  if (typeof html !== "string") return [];
  const matches = [];
  const end = findHeadEnd(html, (token, start, finish) => {
    const match = mark.exec(token);
    if (match) matches.push({ match, start, finish });
  });
  return end < 0 ? [] : matches;
}
export function existingMarker(html) {
  const matches = scanMarkers(html);
  if (matches.length !== 1) return null;
  const { match } = matches[0];
  if (match[1] === "none") return { mode: "none" };
  return { mode: "default", siteName: match[2], accent: match[3] === "-" ? null : "#" + match[3] };
}
// Strip only exact internal meta elements identified by the existing bounded
// head scanner. Leave arbitrary or malformed user markup to ordinary repair.
// Remove the generated leading newline only when present.
export function stripSavedFaviconMarker(html) {
  const matches = scanMarkers(html);
  for (const { start, finish } of matches.reverse()) {
    const begin = html[start - 1] === "\n" ? start - 1 : start;
    html = html.slice(0, begin) + html.slice(finish);
  }
  return html;
}
