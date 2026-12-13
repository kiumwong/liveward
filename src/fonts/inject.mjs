// Embedded heading fonts for generated sites. The model picks one family
// from FONT_MENU by name in its CSS; after repair, injectFonts() adds the
// matching @font-face rules as data: URIs (CONTENT_CSP allows font-src
// data:). Nothing is fetched. Fonts are SIL OFL 1.1
// (docs/licenses/fonts-OFL.txt).
import { FONT_DATA } from "./fonts-data.mjs";
import { FONT_STYLE_ATTRIBUTE, stripInjectedFonts } from "../../public/design.js";

export { FONT_STYLE_ATTRIBUTE, stripInjectedFonts };

// family -> { faces: [[fontKey, weight, style]], use, category }
export const FONT_MENU = Object.freeze({
  Fraunces: { faces: [["fraunces-600", 600, "normal"]], use: "warm editorial serif" },
  "Cormorant Garamond": {
    faces: [
      ["cormorant-600", 600, "normal"],
      ["cormorant-500i", 500, "italic"],
    ],
    use: "elegant fine-dining serif",
  },
  "DM Serif Display": { faces: [["dm-serif-400", 400, "normal"]], use: "soft high-contrast serif" },
  "Instrument Serif": {
    faces: [
      ["instrument-serif-400", 400, "normal"],
      ["instrument-serif-400i", 400, "italic"],
    ],
    use: "calm, airy serif",
  },
  Newsreader: {
    faces: [
      ["newsreader-500", 500, "normal"],
      ["newsreader-500i", 500, "italic"],
    ],
    use: "trustworthy editorial serif",
  },
  "EB Garamond": {
    faces: [
      ["eb-garamond-500", 500, "normal"],
      ["eb-garamond-500i", 500, "italic"],
    ],
    use: "classic bookish serif",
  },
  "Bodoni Moda": {
    faces: [
      ["bodoni-500", 500, "normal"],
      ["bodoni-500i", 500, "italic"],
    ],
    use: "luxury fashion serif",
  },
  "Space Grotesk": { faces: [["space-grotesk-700", 700, "normal"]], use: "bold practical sans" },
  "Plus Jakarta Sans": { faces: [["jakarta-700", 700, "normal"]], use: "friendly modern sans" },
  "Inter Tight": { faces: [["inter-tight-600", 600, "normal"]], use: "crisp tech sans" },
  Syne: { faces: [["syne-700", 700, "normal"]], use: "artistic wide sans" },
  Anton: { faces: [["anton-400", 400, "normal"]], use: "condensed uppercase poster sans" },
});

const MAX_FAMILIES = 2;

export function fontMenuText() {
  return Object.entries(FONT_MENU)
    .map(([family, f]) => {
      const w = f.faces.find((x) => x[2] === "normal")[1];
      const italic = f.faces.some((x) => x[2] === "italic") ? " + italic" : "";
      return `"${family}" (${f.use}; weight ${w}${italic})`;
    })
    .join(", ");
}

// Families from the menu that the document's CSS names in a font-family
// declaration, in order of first use, at most MAX_FAMILIES.
export function usedFamilies(html) {
  const used = [];
  const css = [...html.matchAll(/font-family\s*:\s*([^;}"]*(?:"[^"]*"[^;}"]*)*)/gi)]
    .map((m) => m[1])
    .join(",");
  for (const raw of css.split(",")) {
    const name = raw.trim().replace(/^["']|["']$/g, "");
    const family = Object.keys(FONT_MENU).find((f) => f.toLowerCase() === name.toLowerCase());
    if (family && !used.includes(family)) used.push(family);
    if (used.length === MAX_FAMILIES) break;
  }
  return used;
}

export function fontFaceCss(family) {
  return FONT_MENU[family].faces
    .map(
      ([key, weight, style]) =>
        `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${FONT_DATA[key]}) format("woff2");font-weight:${weight};font-style:${style};font-display:swap}`,
    )
    .join("");
}

// Insert @font-face rules for the menu families the document uses. Returns
// the document unchanged when none are used or there is no head/html tag.
// Idempotent: an existing injected block is replaced.
export function injectFonts(html, budgetChars = Infinity) {
  const clean = stripInjectedFonts(html);
  const families = usedFamilies(clean);
  let css = "";
  const injected = [];
  for (const family of families) {
    const next = fontFaceCss(family);
    if (clean.length + css.length + next.length + 64 > budgetChars) continue;
    css += next;
    injected.push(family);
  }
  if (!css) return { html: clean, families: [] };
  const block = `<style ${FONT_STYLE_ATTRIBUTE}>${css}</style>`;
  const head = clean.match(/<head(?:\s[^>]*)?>/i);
  if (head) {
    const at = head.index + head[0].length;
    return { html: clean.slice(0, at) + block + clean.slice(at), families: injected };
  }
  const root = clean.match(/<html(?:\s[^>]*)?>/i);
  if (!root) return { html: clean, families: [] };
  const at = root.index + root[0].length;
  return {
    html: clean.slice(0, at) + "<head>" + block + "</head>" + clean.slice(at),
    families: injected,
  };
}
