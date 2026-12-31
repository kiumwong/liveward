// Section-based Create results waiting for their first Save (#69).
//
// Section generation returns a page and the section revision it was
// rendered from. Studio edits the page as HTML, so the revision is kept
// here, keyed by the exact page bytes, until the first Save of a new
// website. If the page is saved unchanged, the Save stores the section
// revision instead, so the site stays section-editable. Any change to the
// page before that Save makes it an ordinary HTML save. Memory only: a
// reload or another tab simply saves HTML, which is always safe.
const MAX = 8;
const pending = new Map();

const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export function rememberGeneratedSections(html, revision) {
  if (typeof html !== "string" || !html || !plain(revision)) return false;
  const { sectionContractVersion, sections } = revision;
  if (sectionContractVersion !== 1 || !Array.isArray(sections) || !sections.length) return false;
  pending.delete(html);
  pending.set(html, JSON.stringify({ sectionContractVersion, sections }));
  while (pending.size > MAX) pending.delete(pending.keys().next().value);
  return true;
}

// The exact {sectionContractVersion, sections} body for a first Save of
// these exact bytes, or null.
export function generatedSectionsFor(html) {
  const kept = typeof html === "string" ? pending.get(html) : undefined;
  return kept ? JSON.parse(kept) : null;
}

export function clearGeneratedSections() {
  pending.clear();
}
