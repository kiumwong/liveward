// Studio section editor helpers (#117 item 11). Pure functions, no DOM, so
// they are unit-tested in Node. The trusted renderer and the contract checks
// stay on the server (/api/sections/preview); these only build the form,
// work out what changed, and add a preview-only highlight.

// Editable fields per section kind; mirrors src/section.mjs FIELDS.
export const SECTION_FIELDS = Object.freeze({
  header: ["title", "ctaLabel", "ctaTarget"],
  hero: ["title", "body", "ctaLabel", "ctaTarget"],
  services: ["title", "body"],
  menu: ["title", "body"],
  about: ["title", "body"],
  gallery: ["title", "body"],
  contact: ["title", "body"],
  footer: ["title", "body"],
});
export const FIELD_LABELS = Object.freeze({
  title: "Heading",
  body: "Text",
  ctaLabel: "Button label",
  ctaTarget: "Button links to",
});
export const FIELD_LIMITS = Object.freeze({ title: 160, body: 2000, ctaLabel: 160 });

const ID = /^[a-z][a-z0-9-]{0,63}$/;
export const validSectionId = (id) => typeof id === "string" && ID.test(id);

export function sectionById(revision, id) {
  return revision?.sections?.find((s) => s.id === id) ?? null;
}

// Edit state for the form (LW122 ChatGPT 1). `dirty` is any field that
// differs from the draft, including one cleared to blank, so Cancel stays
// available. `blanks` lists text fields cleared to blank: the contract can't
// clear a field, so Preview is refused with a field-specific message rather
// than silently dropping the blank and restoring the old text. `changes` is
// what Preview sends, and only when there are no blanks.
export function editState(section, values) {
  const changes = {};
  const blanks = [];
  const tooLong = [];
  if (!section) return { changes, blanks, tooLong, dirty: false };
  for (const key of SECTION_FIELDS[section.kind] ?? []) {
    if (!Object.hasOwn(values, key)) continue;
    const value = String(values[key]);
    const before = section.fields?.[key] ?? "";
    if (value === before) continue;
    if (key !== "ctaTarget" && !value.trim()) blanks.push(key);
    else if (key === "ctaTarget" && !value) blanks.push(key);
    else if (FIELD_LIMITS[key] && value.length > FIELD_LIMITS[key]) tooLong.push(key);
    else changes[key] = value;
  }
  return {
    changes,
    blanks,
    tooLong,
    dirty: Object.keys(changes).length + blanks.length + tooLong.length > 0,
  };
}
// The message for fields Preview can't send. A cleared dropdown asks for a
// choice, not text; over-long text names the limit instead of being cut.
export function blankMessage(blanks, tooLong = []) {
  const parts = [];
  const text = blanks.filter((k) => k !== "ctaTarget").map((k) => FIELD_LABELS[k] ?? k);
  if (text.length)
    parts.push(
      text.join(" and ") + " can't be empty. Type new text, or Cancel to restore the original.",
    );
  if (blanks.includes("ctaTarget"))
    parts.push("Choose a section for the button to link to, or Cancel to restore the original.");
  for (const k of tooLong)
    parts.push(`${FIELD_LABELS[k] ?? k} is too long: keep it to ${FIELD_LIMITS[k]} characters.`);
  return parts.join(" ");
}
// "12 / 160" under a text field, so a long paste is visible, never cut.
export const countLabel = (key, value) =>
  FIELD_LIMITS[key] ? `${String(value ?? "").length} / ${FIELD_LIMITS[key]}` : "";

// Preview-only outline around the selected section. The id is checked
// against the contract's id pattern before it reaches the selector, and the
// style is never part of the draft, export or publish.
const HIGHLIGHT =
  "{outline:3px solid #2563eb;outline-offset:-3px;box-shadow:inset 0 0 0 9999px rgba(37,99,235,.06)}";
export function highlightSection(html, id) {
  if (!validSectionId(id) || typeof html !== "string") return html;
  const style =
    '<style data-liveward-highlight>[data-section-id="' + id + '"]' + HIGHLIGHT + "</style>";
  return /<\/head\s*>/i.test(html) ? html.replace(/<\/head\s*>/i, style + "</head>") : html;
}
