// Inspiration picks in section-based Create (#69). Liveward's catalog features
// map onto the section kinds the renderer has; only the two features that need
// a form (a contact form, a newsletter signup) still make a whole page, where
// the model may write one. Shared by Studio and the server so both decide alike.
export const FORM_LIBRARY_PATTERNS = Object.freeze(["contact-form", "newsletter"]);

// True when every picked catalog id (pattern-variant) can be a section.
export function librarySectionable(ids) {
  return (
    Array.isArray(ids) &&
    ids.every(
      (id) => typeof id === "string" && !FORM_LIBRARY_PATTERNS.some((p) => id.startsWith(p + "-")),
    )
  );
}

// How each catalog pattern becomes a section, in the model's instructions.
const AS_SECTION = Object.freeze({
  hero: "a hero section",
  menu: "a menu section",
  services: "a services section",
  gallery: "a gallery section",
  reviews: "an about section titled for customer reviews, with two or three short quotes",
  faq: "a services section of common questions, each answered in a sentence",
  booking:
    "a hero or header button labelled for booking, whose ctaTarget is the contact section, and a contact section that says how to book",
  "hours-map": "a contact section with the opening hours and where to find the business",
});

// One instruction line for validated picks ({ pattern }), or "" when none map.
export function librarySectionInstruction(library) {
  const parts = [
    ...new Set(
      (Array.isArray(library) ? library : []).map((f) => AS_SECTION[f?.pattern]).filter(Boolean),
    ),
  ];
  return parts.length
    ? " The user picked features from Liveward's catalog; include each as: " +
        parts.join("; ") +
        "."
    : "";
}
