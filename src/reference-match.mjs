// Reference Match Check (palette) — deterministic, no model call.
//
// After a reference-guided generation, compare the generated document's
// CSS colors against the PRIMARY reference's distinctive palette colors
// and report exactly which colors are missing. When the check fails, the
// worker may run one bounded repair re-generation (see src/worker.mjs);
// the check itself costs no generation.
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
// Extraction scope is the document's CSS (every <style> block plus every
// inline style="..." attribute), not :root-only and not the whole
// document. The measured generations put their palette in :root
// variables, but the check must not depend on that: models split :root
// blocks and use literal colors, and a :root-only regex is brittle
// against both. A hex mentioned in body copy is not styling, so it
// does not count.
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

// Every hex color the document actually styles with: <style> blocks plus
// inline style attributes, normalized and deduped. 8-digit hex (with
// alpha) is ignored — neither the reference observations nor the model
// contract uses it.
export function extractOutputColors(html) {
  if (typeof html !== "string") return [];
  const css =
    [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]).join("\n") +
    "\n" +
    [...html.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
      .map((m) => m[1] ?? m[2])
      .join("\n");
  const found = new Set();
  for (const m of css.matchAll(/#[0-9a-f]{3}(?:[0-9a-f]{3})?\b/gi)) {
    const n = normalizeHex(m[0]);
    if (n) found.add(n);
  }
  return [...found];
}

export function checkReferencePalette(html, colors) {
  const distinctive = distinctiveColors(colors);
  if (distinctive.length === 0)
    return {
      kind: "palette",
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

// Repair instruction: names only the colors the check found missing, so
// the repair re-generation is told exactly what to fix.
export function repairPromptSuffix(missing) {
  const list = distinctiveColors(missing);
  if (list.length === 0) return "";
  return (
    "Repair note: the previous attempt did not use these exact reference colors: " +
    list.join(", ") +
    ". Regenerate the same website using these exact hex codes as your CSS variables; do not substitute your own palette for them."
  );
}
