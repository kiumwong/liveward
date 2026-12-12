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

// Only fields the user actually changed are sent. Empty means "no change":
// the contract does not allow clearing a field.
export function changedFields(section, values) {
  const out = {};
  if (!section) return out;
  for (const key of SECTION_FIELDS[section.kind] ?? []) {
    if (!Object.hasOwn(values, key)) continue;
    const value = String(values[key]);
    const before = section.fields?.[key] ?? "";
    if (value !== before && (key === "ctaTarget" || value.trim())) out[key] = value;
  }
  return out;
}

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
