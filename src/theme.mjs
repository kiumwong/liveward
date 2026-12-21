// Offline #68 feasibility contract. No HTML rewrite, inference or DOM access.
// A future trusted renderer must attach this CSS once to a compatible document.
const KEYS = ["primary", "background", "text", "accent"];
const HEX = /^#[0-9a-fA-F]{6}$/;
export const THEME_VERSION = 1;

const normalizeColor = (color) => {
  if (typeof color !== "string" || !HEX.test(color)) throw new Error("Invalid color");
  return color.toLowerCase();
};

export function validatePalette(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid palette");
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new Error("Invalid palette");
  }
  if (Reflect.ownKeys(value).length !== KEYS.length) throw new Error("Invalid palette");
  return Object.fromEntries(
    KEYS.map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) throw new Error("Invalid palette");
      return [key, normalizeColor(descriptor.value)];
    }),
  );
}

function luminance(color) {
  const hex = normalizeColor(color);
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

export function contrastRatio(a, b) {
  const levels = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (levels[0] + 0.05) / (levels[1] + 0.05);
}

function onColor(color) {
  return contrastRatio(color, "#000000") >= contrastRatio(color, "#ffffff") ? "#000000" : "#ffffff";
}

// Match #110 trusted renderer's exact 6% sRGB primary tint. This is a
// checked rendering role, not a seventh user-supplied CSS token.
export function alternateBackground(primary, background) {
  const a = normalizeColor(primary);
  const b = normalizeColor(background);
  return (
    "#" +
    [1, 3, 5]
      .map((i) => {
        const value = Math.round(
          parseInt(a.slice(i, i + 2), 16) * 0.06 + parseInt(b.slice(i, i + 2), 16) * 0.94,
        );
        return value.toString(16).padStart(2, "0");
      })
      .join("")
  );
}

export function compileTheme(palette) {
  const p = validatePalette(palette);
  const onPrimary = onColor(p.primary);
  const onAccent = onColor(p.accent);
  const alt = alternateBackground(p.primary, p.background);
  const checks = [
    ["body-text", p.text, p.background, 4.5],
    ["primary-text", onPrimary, p.primary, 4.5],
    ["accent-text", onAccent, p.accent, 4.5],
    ["primary-on-background", p.primary, p.background, 4.5],
    ["accent-on-background", p.accent, p.background, 3],
    ["body-text-on-alt", p.text, alt, 4.5],
    ["primary-on-alt", p.primary, alt, 4.5],
    ["accent-on-alt", p.accent, alt, 3],
  ].map(([pair, foreground, background, minimum]) => {
    const ratio = contrastRatio(foreground, background);
    return { pair, ratio, minimum, passes: ratio >= minimum };
  });
  // Fixed selector and fixed property names; input can only be six hex digits.
  const css = `[data-liveward-theme="1"] {\n${[
    ...KEYS.map((key) => `  --lw-${key}: ${p[key]};`),
    `  --lw-on-primary: ${onPrimary};`,
    `  --lw-on-accent: ${onAccent};`,
  ].join("\n")}\n}\n`;
  return { version: THEME_VERSION, palette: p, css, checks };
}

// Preset examples only; final visual choices require design acceptance.
export const PRESETS = Object.freeze({
  editorial: Object.freeze({
    primary: "#2d463c",
    background: "#fbf8f1",
    text: "#242720",
    accent: "#a44a27",
  }),
  midnight: Object.freeze({
    primary: "#c9d4ff",
    background: "#151a28",
    text: "#f5f5fa",
    accent: "#ebad66",
  }),
  coastal: Object.freeze({
    primary: "#17566a",
    background: "#f5f9fa",
    text: "#18323b",
    accent: "#a65a36",
  }),
});

// The compatibility flag must originate from validated server-owned revision
// metadata, not an arbitrary marker embedded in generated/imported HTML.
export function applyTheme(revision, palette) {
  if (!revision || revision.themeContractVersion !== THEME_VERSION) {
    throw new Error("Unsupported theme contract");
  }
  const compiled = compileTheme(palette);
  // Contrast is enforced here, not left to callers. Settled rule (ChatGPT
  // LW68-THEME-03/04): there is no warn-and-commit band, so any failing check
  // blocks. Text pairs need 4.5:1; the 3:1 accent-on-background check covers
  // non-text roles only, and accent rendered as text on the background must
  // meet 4.5:1 (a template contract, see docs/V0.6-theme-engine.md).
  const failing = compiled.checks.filter((check) => !check.passes);
  if (failing.length) {
    const detail = failing
      .map(({ pair, ratio, minimum }) => `${pair} ${ratio.toFixed(2)}:1 < ${minimum}:1`)
      .join(", ");
    throw new Error(`Insufficient contrast: ${detail}`);
  }
  // This changes only theme metadata. Persistence must create a new immutable
  // revision using owner-scoped CAS; do not mutate a published revision in place.
  return {
    ...revision,
    palette: Object.freeze(compiled.palette),
    themeCss: compiled.css,
    themeChecks: Object.freeze(compiled.checks.map((check) => Object.freeze(check))),
  };
}
