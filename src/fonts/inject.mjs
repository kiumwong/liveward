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
// Families named in font-family, the font shorthand or a custom property
// (for example --heading: "Fraunces", Georgia, serif), in document order.
export function usedFamilies(html) {
  const hits = [];
  for (const m of html.matchAll(/(?:font-family|font|--[\w-]+)\s*:\s*([^;}<]*)/gi)) {
    for (const family of Object.keys(FONT_MENU)) {
      const name = family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const at = m[1].search(new RegExp(`(?:^|[\\s,"'])${name}(?=$|[\\s,"'])`, "i"));
      if (at >= 0) hits.push([m.index + at, family]);
    }
  }
  hits.sort((x, y) => x[0] - y[0]);
  const used = [];
  for (const [, family] of hits) {
    if (!used.includes(family)) used.push(family);
    if (used.length === MAX_FAMILIES) break;
  }
  return used;
}

// SIL OFL 1.1 asks for the copyright notice and license with each copy, so
// every embedded family carries its notice and the license URL.
export const FONT_COPYRIGHT = Object.freeze({
  Fraunces: "Copyright 2020 The Fraunces Project Authors (github.com/undercasetype/Fraunces)",
  "Cormorant Garamond":
    "Copyright 2015 The Cormorant Project Authors (github.com/CatharsisFonts/Cormorant)",
  "DM Serif Display":
    "Copyright 2014-2017 Adobe Systems Incorporated (http://www.adobe.com/), with Reserved Font Name 'Source'. Copyright 2019 Google LLC.",
  "Instrument Serif":
    "Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif)",
  Newsreader:
    "Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)",
  "EB Garamond":
    "Copyright 2017 The EB Garamond Project Authors (https://github.com/octaviopardo/EBGaramond12)",
  "Bodoni Moda":
    "Copyright 2020 The Bodoni Moda Project Authors (https://github.com/indestructible-type/Bodoni)",
  "Space Grotesk":
    "Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)",
  "Plus Jakarta Sans":
    "Copyright 2020 The Plus Jakarta Sans Project Authors (https://github.com/tokotype/PlusJakartaSans)",
  "Inter Tight": "Copyright 2022 The Inter Project Authors (https://github.com/rsms/inter-tight)",
  Syne: "Copyright 2019 The Syne Project Authors (https://gitlab.com/bonjour-monde/fonderie/syne-typeface)",
  Anton: "Copyright 2020 The Anton Project Authors (https://github.com/googlefonts/AntonFont.git)",
});
export function fontNotice(family) {
  return `/* ${family}: ${FONT_COPYRIGHT[family]} Licensed under the SIL Open Font License 1.1, https://openfontlicense.org */`;
}
// regularOnly drops the italic face, used when the full family won't fit.
export function fontFaceCss(family, regularOnly = false) {
  const faces = FONT_MENU[family].faces.filter(([, , style]) => !regularOnly || style === "normal");
  return (
    fontNotice(family) +
    faces
      .map(
        ([key, weight, style]) =>
          `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${FONT_DATA[key]}) format("woff2");font-weight:${weight};font-style:${style};font-display:swap}`,
      )
      .join("")
  );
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
    const fits = (block) => clean.length + css.length + block.length + 64 <= budgetChars;
    let next = fontFaceCss(family);
    // Photo-heavy pages: keep the regular face when the italic won't fit.
    if (!fits(next)) next = fontFaceCss(family, true);
    if (!fits(next)) continue;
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
