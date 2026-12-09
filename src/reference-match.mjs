// Reference Match Check (palette) — deterministic, no model call.
//
// After a reference-guided generation, compare the generated document's
// CSS colors against the PRIMARY reference's distinctive palette colors
// and report exactly which colors are missing. This is report-only:
// automatic repair is disabled pending explicit founder authorization,
// so a failed check never spends a second generation attempt. The
// evidence is syntactic CSS only; it does not prove that a color wins
// the cascade or appears in computed/rendered styles.
//
// The report shape follows the #43 design draft §2.4 pattern (the report
// names the mismatch) so a future image check can plug in alongside this
// one under the same `referenceMatch` umbrella: an image check would add
// a second report entry with kind "image" (asset identity, not pixels).
// This module is palette-only for now; it does not pre-empt #43's
// resolver work.
//
// Distinctiveness is colorimetric, not frequency-based: reference
// observations carry a palette list (up to 8 hexes, no per-color counts),
// so a color counts as distinctive when a reader would notice it as
// "the brand's color" — a visible tint, not black/white/grey. The
// measure is RGB chroma (max channel minus min channel): pure black,
// white and greys have chroma 0, and near-greys fall below the bar.
// Validated against the 2026-12-06 measurement (1 full / 1 partial /
// 1 miss over three references):
// - Sweetgreen's 8 colors -> 5 distinctive; the generation used all 8.
// - Kinfolk's 8 colors -> 4 distinctive (the pale blues/greens); the
//   generation used 0 of 8 exact hexes.
// - Glossier's 5 colors -> 2 distinctive (#0600ff, #fbd1da); the
//   generation used neither.
// Kinfolk's #dbded5 (chroma 9, a sage grey-green) falls below the bar:
// it is a real tint, but close enough to grey that requiring its exact
// hex would be brittle. MIN_DISTINCTIVE_CHROMA is the single tuning
// knob if production shows the bar is too strict or too loose.
//
// Extraction scope is color-bearing CSS declarations in every <style>
// block plus every inline style="..." attribute, not :root-only and not
// the whole document. Comments, selectors, strings, url(...) values and
// unused custom-property definitions are not palette evidence. A custom
// property counts only when a color-bearing declaration references it
// (transitively); a var() fallback counts only when the named property
// has no definition in the document. This remains a syntactic check:
// selector matching, specificity, media applicability and computed
// styles are not evaluated.
export const MIN_DISTINCTIVE_CHROMA = 12;

export function normalizeHex(value) {
  if (typeof value !== "string") return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  return h.length === 3 ? "#" + [...h].map((c) => c + c).join("") : "#" + h;
}

export function hexChroma(hex) {
  const n = normalizeHex(hex);
  if (!n) return 0;
  const r = parseInt(n.slice(1, 3), 16);
  const g = parseInt(n.slice(3, 5), 16);
  const b = parseInt(n.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b);
}

// Distinctive reference colors: normalized, deduped, chroma at or above
// the bar, in first-seen order (reference observations already cap at 8).
export function distinctiveColors(colors) {
  if (!Array.isArray(colors)) return [];
  const seen = new Set();
  const out = [];
  for (const c of colors) {
    const n = normalizeHex(c);
    if (!n || seen.has(n) || hexChroma(n) < MIN_DISTINCTIVE_CHROMA) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= 8) break;
  }
  return out;
}

// Blank CSS comments and string contents before parsing. Both can
// mention a reference hex without styling anything with it. Quotes are
// retained so declaration structure remains recognizable.
function blankCommentsAndStrings(css) {
  const chars = [...css];
  let quote = null;
  for (let i = 0; i < chars.length; i += 1) {
    const c = chars[i];
    const next = chars[i + 1];
    if (quote) {
      if (c === "\\") {
        chars[i] = " ";
        if (i + 1 < chars.length) chars[i + 1] = chars[i + 1] === "\n" ? "\n" : " ";
        i += 1;
      } else if (c === quote) {
        quote = null;
      } else if (c !== "\n") {
        chars[i] = " ";
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < chars.length && !(chars[i] === "*" && chars[i + 1] === "/")) {
        if (chars[i] !== "\n") chars[i] = " ";
        i += 1;
      }
      if (i < chars.length) {
        chars[i] = " ";
        if (i + 1 < chars.length) chars[i + 1] = " ";
        i += 1;
      }
    }
  }
  return chars.join("");
}

function matchingDelimiter(text, openIndex, open, close) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function splitTopLevel(text, delimiter) {
  const parts = [];
  let start = 0;
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (c === "[") brackets += 1;
    else if (c === "]") brackets = Math.max(0, brackets - 1);
    else if (c === "{") braces += 1;
    else if (c === "}") braces = Math.max(0, braces - 1);
    else if (c === delimiter && parens === 0 && brackets === 0 && braces === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseDeclaration(segment) {
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (c === "[") brackets += 1;
    else if (c === "]") brackets = Math.max(0, brackets - 1);
    else if (c === "{") braces += 1;
    else if (c === "}") braces = Math.max(0, braces - 1);
    else if (c === ":" && parens === 0 && brackets === 0 && braces === 0) {
      const rawProperty = segment.slice(0, i).trim();
      const value = segment.slice(i + 1).trim();
      if (!value) return null;
      if (/^--[^\s:;{}()[\]]+$/.test(rawProperty))
        return { property: rawProperty, value, custom: true };
      if (/^-?[a-z_][a-z0-9_-]*$/i.test(rawProperty))
        return { property: rawProperty.toLowerCase(), value, custom: false };
      return null;
    }
  }
  return null;
}

function addDeclaration(segment, declarations) {
  const declaration = parseDeclaration(segment);
  if (declaration) declarations.push(declaration);
}

// Collect declarations from a rule block while discarding every selector
// and at-rule prelude. Nested rules are handled recursively; declarations
// that appear beside nested rules are retained.
function collectBlockDeclarations(css, declarations, depth = 0) {
  let start = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (c === "[") brackets += 1;
    else if (c === "]") brackets = Math.max(0, brackets - 1);
    else if (parens === 0 && brackets === 0 && c === ";") {
      addDeclaration(css.slice(start, i), declarations);
      start = i + 1;
    } else if (parens === 0 && brackets === 0 && c === "{") {
      const prelude = css.slice(start, i);
      const close = matchingDelimiter(css, i, "{", "}");
      const inner = css.slice(i + 1, close);
      const possibleDeclaration = parseDeclaration(prelude);
      if (possibleDeclaration?.custom) {
        // A custom-property value may itself contain a block. It is a
        // definition, not a nested style rule, and counts only if used.
        addDeclaration(prelude + "{" + inner + "}", declarations);
      } else if (depth < 64) {
        collectBlockDeclarations(inner, declarations, depth + 1);
      }
      i = close;
      start = close + 1;
    } else if (parens === 0 && brackets === 0 && c === "}") {
      addDeclaration(css.slice(start, i), declarations);
      start = i + 1;
    }
  }
  addDeclaration(css.slice(start), declarations);
}

function collectStylesheetDeclarations(css, declarations) {
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (c === "(") parens += 1;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (c === "[") brackets += 1;
    else if (c === "]") brackets = Math.max(0, brackets - 1);
    else if (parens === 0 && brackets === 0 && c === "{") {
      const close = matchingDelimiter(css, i, "{", "}");
      collectBlockDeclarations(css.slice(i + 1, close), declarations);
      i = close;
    }
  }
}

const COLOR_PROPERTIES = new Set([
  "accent-color",
  "background",
  "background-color",
  "background-image",
  "border",
  "border-block",
  "border-block-color",
  "border-color",
  "border-image",
  "border-image-source",
  "border-inline",
  "border-inline-color",
  "box-shadow",
  "caret-color",
  "color",
  "column-rule",
  "column-rule-color",
  "fill",
  "filter",
  "flood-color",
  "lighting-color",
  "mask",
  "mask-image",
  "outline",
  "outline-color",
  "scrollbar-color",
  "stop-color",
  "stroke",
  "text-decoration",
  "text-decoration-color",
  "text-emphasis-color",
  "text-shadow",
  "-webkit-mask",
  "-webkit-mask-image",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
]);

function isColorBearingProperty(property) {
  return (
    COLOR_PROPERTIES.has(property) ||
    /^border-(top|right|bottom|left)(-color)?$/.test(property) ||
    /^border-(block|inline)(-(start|end))?(-color)?$/.test(property)
  );
}

function blankUrlFunctions(value) {
  const chars = [...value];
  for (const match of value.matchAll(/(?<![-\w])url\s*\(/gi)) {
    const open = match.index + match[0].lastIndexOf("(");
    const close = matchingDelimiter(value, open, "(", ")");
    for (let i = match.index; i <= Math.min(close, chars.length - 1); i += 1) chars[i] = " ";
  }
  return chars.join("");
}

function collectHexes(text, found) {
  for (const match of text.matchAll(/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z_-])/gi)) {
    const normalized = normalizeHex(match[0]);
    if (normalized) found.add(normalized);
  }
}

function collectColorsFromValue(value, definitions, found, visited = new Set(), depth = 0) {
  if (depth > 64) return;
  const cleaned = blankUrlFunctions(value);
  const varSpans = [];
  for (const match of cleaned.matchAll(/(?<![-\w])var\s*\(/gi)) {
    const open = match.index + match[0].lastIndexOf("(");
    const close = matchingDelimiter(cleaned, open, "(", ")");
    varSpans.push({ start: match.index, open, close });
  }
  // Nested var() calls are reached through the outer call's fallback or
  // definition, so only process outermost spans here.
  const outerSpans = [];
  for (const span of varSpans) {
    const currentOuter = outerSpans[outerSpans.length - 1];
    if (!currentOuter || span.start >= currentOuter.close) outerSpans.push(span);
  }
  let cursor = 0;
  for (const span of outerSpans) {
    collectHexes(cleaned.slice(cursor, span.start), found);
    const inner = cleaned.slice(span.open + 1, span.close);
    const [rawName, ...fallbackParts] = splitTopLevel(inner, ",");
    const name = rawName.trim();
    const fallback = fallbackParts.length ? fallbackParts.join(",") : null;
    if (/^--[^\s:;{}()[\]]+$/.test(name)) {
      if (definitions.has(name) && !visited.has(name)) {
        visited.add(name);
        for (const definition of definitions.get(name))
          collectColorsFromValue(definition, definitions, found, visited, depth + 1);
        visited.delete(name);
      } else if (fallback !== null && (!definitions.has(name) || visited.has(name))) {
        collectColorsFromValue(fallback, definitions, found, visited, depth + 1);
      }
    }
    cursor = Math.min(span.close + 1, cleaned.length);
  }
  collectHexes(cleaned.slice(cursor), found);
}

// Every hex color named by a color-bearing CSS declaration, normalized
// and deduped. 8-digit hex (with alpha) is ignored — neither the
// reference observations nor the model contract uses it.
export function extractOutputColors(html) {
  if (typeof html !== "string") return [];
  const declarations = [];
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi))
    collectStylesheetDeclarations(blankCommentsAndStrings(match[1]), declarations);
  for (const match of html.matchAll(/(?<![-\w])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const css = blankCommentsAndStrings(match[1] ?? match[2]);
    for (const segment of splitTopLevel(css, ";")) addDeclaration(segment, declarations);
  }

  const definitions = new Map();
  for (const declaration of declarations) {
    if (!declaration.custom) continue;
    const values = definitions.get(declaration.property) ?? [];
    values.push(declaration.value);
    definitions.set(declaration.property, values);
  }

  const found = new Set();
  for (const declaration of declarations) {
    if (declaration.custom || !isColorBearingProperty(declaration.property)) continue;
    collectColorsFromValue(declaration.value, definitions, found);
  }
  return [...found];
}

export function checkReferencePalette(html, colors) {
  const distinctive = distinctiveColors(colors);
  if (distinctive.length === 0)
    return {
      kind: "palette",
      evidence: "syntactic-css-only",
      checked: false,
      passed: true,
      distinctive: [],
      present: [],
      missing: [],
      reason: "no-distinctive-colors",
    };
  const output = new Set(extractOutputColors(html));
  const present = distinctive.filter((c) => output.has(c));
  const missing = distinctive.filter((c) => !output.has(c));
  return {
    kind: "palette",
    evidence: "syntactic-css-only",
    checked: true,
    passed: missing.length === 0,
    distinctive,
    present,
    missing,
    reason: null,
  };
}

// The check runs against the PRIMARY reference only (index 0): the
// generation prompt says the primary reference guides visual language,
// while supporting references are complementary details — their colors
// may legitimately be absent, so checking against them would false-fail.
export function checkReferenceMatch(html, references) {
  if (!Array.isArray(references) || references.length === 0)
    return {
      kind: "palette",
      evidence: "syntactic-css-only",
      checked: false,
      passed: true,
      distinctive: [],
      present: [],
      missing: [],
      reason: "no-references",
    };
  const colors = references[0]?.observations?.colors ?? [];
  return checkReferencePalette(html, colors);
}

// Prompt companion (cheap, not the fix): name the exact distinctive hex
// codes in the generation prompt so the model has them by name. The
// measurement showed the prompt already says "adopt palette" and the
// model ignored it in 2 of 3 cases, so this is a companion to the
// check, not a replacement for it. Returns "" when there is nothing
// distinctive to name, so messages without references are unchanged.
export function referencePalettePrompt(colors) {
  const distinctive = distinctiveColors(colors);
  if (distinctive.length === 0) return "";
  return (
    "Use these exact reference colors as your CSS variables: " +
    distinctive.join(", ") +
    ". Do not substitute your own palette for these colors."
  );
}
