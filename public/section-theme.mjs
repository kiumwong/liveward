// Theme contract for structured sites (#68): seven opaque colours, stored with
// the sections in one revision. Pure and shared by the server and Studio. The
// tokens and their order are the ones in the approved V8 Direct palette panel.
export const THEME_TOKENS = Object.freeze([
  "--bg",
  "--surface",
  "--ink",
  "--muted",
  "--accent",
  "--accent-ink",
  "--line",
]);

// What the panel shows, and resets to, for a site with no stored theme. It
// describes the renderer's original look; choosing it stores no theme, so the
// page returns to its original bytes.
export const ORIGINAL_THEME = Object.freeze({
  "--bg": "#ffffff",
  "--surface": "#f2f4f7",
  "--ink": "#1f4e79",
  "--muted": "#1b1b1b",
  "--accent": "#a8432c",
  "--accent-ink": "#ffffff",
  "--line": "#e4e4e4",
});

const HEX = /^#[0-9a-f]{6}$/;

// The theme as plain data in token order, or null unless it is exactly the
// seven tokens as lowercase #rrggbb. Accessors are refused without running.
export function exactTheme(value) {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== THEME_TOKENS.length
  )
    return null;
  const theme = {};
  for (const token of THEME_TOKENS) {
    const color = Object.getOwnPropertyDescriptor(value, token)?.value;
    if (typeof color !== "string" || color.length !== 7 || !HEX.test(color)) return null;
    theme[token] = color;
  }
  return theme;
}

export const sameTheme = (a, b) => THEME_TOKENS.every((token) => a[token] === b[token]);

// The colours to show for a structured revision.
export const themeOf = (revision) => exactTheme(revision?.theme) ?? { ...ORIGINAL_THEME };
