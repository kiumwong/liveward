// Offline structured section contract. The caller supplies trusted revision data.
import { exactTheme } from "../public/section-theme.mjs";

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const FIELDS = Object.freeze({
  header: ["title", "ctaLabel", "ctaTarget"],
  hero: ["title", "body", "ctaLabel", "ctaTarget"],
  services: ["title", "body"],
  menu: ["title", "body"],
  about: ["title", "body"],
  gallery: ["title", "body"],
  contact: ["title", "body"],
  footer: ["title", "body"],
});
// Photos (#69, founder decision Dec 31). A section of a photo kind may carry
// `photos`: the image tags of that section, in order. Each is
// { attrs: [[name, value], ...], figure?: true }: the tag's attributes,
// exactly as Studio's photo editor writes them, from a fixed list of names
// with checked values, so a photo Replace, Remove, Add, framing or alt text
// change is kept as sections instead of turning the site into a whole page.
// `figure` wraps the tag the way the editor's Add does. The first section
// may carry `photosBefore` (added "at the top of the page") and the last
// `photosAfter` ("at the end of the page"). Bytes are embedded data: URIs, so
// a revision renders with no fetch; the renderer takes credits from the
// catalog ids in data-liveward-asset, never from free text.
export const PHOTO_KINDS = Object.freeze(["hero", "services", "menu", "about", "gallery"]);
export const MAX_SECTION_PHOTOS = 4;
export const MAX_PAGE_PHOTOS = 12;
export const MAX_PHOTO_SRC_CHARS = 120100;
export const MAX_PHOTOS_CHARS = 160000;
// Text stays within the original 64 KiB; photos add their own budget.
export const MAX_MANIFEST_BYTES = 65536 + MAX_PHOTOS_CHARS + 16384;
export const PHOTO_FIGURE_STYLE =
  "max-width:1120px;margin:48px auto;padding:0 24px;overflow:hidden";
const FRAME = /^\d{1,3},\d{1,3},\d\.\d\d$/;
const PHOTO_STYLE =
  /^(?:display:block;width:100%;aspect-ratio:4\/3;object-fit:cover;)?object-position:\d{1,3}% \d{1,3}%;transform:scale\(\d\.\d\d\)$/;
const plainText = (max) => (v) =>
  v.length <= max &&
  !Array.from(v).some((c) => {
    const n = c.codePointAt(0);
    return (n < 32 && n !== 9 && n !== 10) || n === 127;
  });
export const PHOTO_ATTRIBUTES = Object.freeze({
  class: (v) => v === "lw-photo",
  src: (v) =>
    v.length <= MAX_PHOTO_SRC_CHARS &&
    /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(v),
  alt: plainText(500),
  "data-liveward-asset": (v) => /^[a-z][a-z0-9-]{0,63}\.(?:hero|product-[1-3])$/.test(v),
  "data-slot": (v) => /^(?:hero|product-[1-3])$/.test(v),
  "data-lw-photo-id": (v) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(v),
  "data-lw-photo-source": (v) => /^[a-z][a-z0-9:._-]{0,39}$/.test(v),
  "data-lw-frame-desktop": (v) => FRAME.test(v),
  "data-lw-frame-phone": (v) => FRAME.test(v),
  style: (v) => PHOTO_STYLE.test(v),
  "data-lw-photo-decorative": (v) => v === "true",
  role: (v) => v === "presentation",
  width: (v) => /^[1-9]\d{0,4}$/.test(v),
  height: (v) => /^[1-9]\d{0,4}$/.test(v),
});
const PHOTO_LISTS = ["photos", "photosBefore", "photosAfter"];
// The last section may carry `credits`: the catalog ids the credits footer
// names, in order, when that differs from the photos shown (Studio keeps a
// credit line when a stock photo is replaced). Ids only; the renderer writes
// each credit from the catalog.
const CREDIT_ID = /^[a-z][a-z0-9-]{0,63}\.(?:hero|product-[1-3])$/;
// Returns the photo's src length; throws "Invalid photo" otherwise.
function validatePhoto(value) {
  const photo = record(value);
  const keys = Object.keys(photo).sort().join(",");
  if (!(keys === "attrs" || (keys === "attrs,figure" && photo.figure === true)))
    throw Error("Invalid photo");
  // Removing an added photo leaves its empty frame, as on a whole page.
  if (photo.figure === true && Array.isArray(photo.attrs) && photo.attrs.length === 0) return 0;
  if (!Array.isArray(photo.attrs) || photo.attrs.length < 2 || photo.attrs.length > 14)
    throw Error("Invalid photo");
  const names = new Set();
  let src = null;
  for (const pair of photo.attrs) {
    if (!Array.isArray(pair) || pair.length !== 2) throw Error("Invalid photo");
    const [name, value] = pair;
    if (
      typeof name !== "string" ||
      typeof value !== "string" ||
      !Object.hasOwn(PHOTO_ATTRIBUTES, name) ||
      names.has(name) ||
      !PHOTO_ATTRIBUTES[name](value)
    )
      throw Error("Invalid photo");
    names.add(name);
    if (name === "src") src = value;
  }
  if (src === null || !names.has("alt")) throw Error("Invalid photo");
  return src.length;
}
export const photoAttr = (photo, name) => photo.attrs.find(([n]) => n === name)?.[1] ?? null;

// The stored shape of each section: exactly id, kind, fields and, when it has
// one, its photo. Used wherever a manifest is stored or crosses a boundary.
export function storedSections(sections) {
  return sections.map((s) => {
    const out = { id: s.id, kind: s.kind, fields: { ...s.fields } };
    for (const list of PHOTO_LISTS)
      if (Array.isArray(s[list]))
        out[list] = s[list].map((p) => ({
          attrs: p.attrs.map(([n, v]) => [n, v]),
          ...(p.figure === true ? { figure: true } : {}),
        }));
    if (Array.isArray(s.credits)) out.credits = [...s.credits];
    return out;
  });
}
// The stored shape of a revision, without its id: the contract version, the
// sections and, when the site has one, its theme (#68).
export function storedRevision(revision) {
  return {
    sectionContractVersion: revision.sectionContractVersion,
    sections: storedSections(revision.sections),
    ...(Object.hasOwn(revision, "theme") ? { theme: exactTheme(revision.theme) } : {}),
  };
}
export function exactSectionKeys(section) {
  const keys = Object.keys(section ?? {});
  return (
    ["fields", "id", "kind"].every((k) => keys.includes(k)) &&
    keys.every((k) => ["fields", "id", "kind", "credits", ...PHOTO_LISTS].includes(k))
  );
}
function record(value) {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw Error("Invalid record");
  }
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !descriptor || !("value" in descriptor))
      throw Error("Invalid record");
    result[key] = descriptor.value;
  }
  return result;
}
function id(value) {
  return typeof value === "string" && ID.test(value) && !/[\r\n]/.test(value);
}
function validateValue(key, value, ids) {
  if (key === "ctaTarget") {
    if (!id(value) || !ids.has(value)) throw Error("Invalid CTA target");
  } else if (
    typeof value !== "string" ||
    value.length > (key === "body" ? 2000 : 160) ||
    !value.trim() ||
    /[<>]/.test(value) ||
    Array.from(value).some((char) => {
      const n = char.codePointAt(0);
      return (n < 32 && n !== 9 && n !== 10) || n === 127;
    })
  ) {
    throw Error("Invalid text");
  }
}
export function validateManifest(revision) {
  const r = record(revision);
  if (
    r.sectionContractVersion !== 1 ||
    !id(r.id) ||
    !Array.isArray(r.sections) ||
    r.sections.length < 1 ||
    r.sections.length > 32
  )
    throw Error("Unsupported section contract");
  if (Object.hasOwn(r, "theme") && !exactTheme(r.theme)) throw Error("Invalid theme");
  const ids = new Set();
  for (const section of r.sections) {
    const s = record(section);
    if (
      !id(s.id) ||
      ids.has(s.id) ||
      !Object.hasOwn(FIELDS, s.kind) ||
      Object.hasOwn(s, "children")
    )
      throw Error("Invalid section manifest");
    ids.add(s.id);
  }
  let photos = 0;
  let photoChars = 0;
  const last = r.sections.length - 1;
  r.sections.forEach((section, index) => {
    const s = record(section);
    for (const [key, value] of Object.entries(record(s.fields))) {
      if (!FIELDS[s.kind].includes(key)) throw Error("Invalid field");
      validateValue(key, value, ids);
    }
    for (const list of PHOTO_LISTS) {
      if (!Object.hasOwn(s, list)) continue;
      if (
        !Array.isArray(s[list]) ||
        (list === "photos" &&
          (!PHOTO_KINDS.includes(s.kind) || s[list].length > MAX_SECTION_PHOTOS)) ||
        (list === "photosBefore" && (index !== 0 || !s[list].length)) ||
        (list === "photosAfter" && (index !== last || !s[list].length))
      )
        throw Error("Invalid photo");
      for (const photo of s[list]) {
        photoChars += validatePhoto(photo);
        photos += 1;
      }
    }
  });
  if (photos > MAX_PAGE_PHOTOS || photoChars > MAX_PHOTOS_CHARS) throw Error("Invalid photo");
  r.sections.forEach((section, index) => {
    const s = record(section);
    if (!Object.hasOwn(s, "credits")) return;
    if (
      index !== last ||
      !Array.isArray(s.credits) ||
      s.credits.length > 16 ||
      s.credits.some((c) => typeof c !== "string" || !CREDIT_ID.test(c)) ||
      new Set(s.credits).size !== s.credits.length
    )
      throw Error("Invalid photo");
  });
  return ids;
}
export function previewEdit(revision, expectedScope, proposed) {
  const ids = validateManifest(revision);
  const scope = record(expectedScope);
  const patch = record(proposed);
  if (
    revision.id !== scope.revisionId ||
    patch.revisionId !== scope.revisionId ||
    patch.sectionId !== scope.sectionId ||
    !ids.has(scope.sectionId)
  )
    throw Error("Stale or wrong scope");
  if (Object.keys(patch).length !== 3 || !Object.hasOwn(patch, "changes"))
    throw Error("Invalid patch");
  const selected = revision.sections.find((s) => s.id === scope.sectionId);
  const changes = record(patch.changes);
  if (!Object.keys(changes).length) throw Error("Empty patch");
  for (const [key, value] of Object.entries(changes)) {
    if (!FIELDS[selected.kind].includes(key)) throw Error("Invalid field");
    validateValue(key, value, ids);
  }
  return {
    ...revision,
    sections: revision.sections.map((s) =>
      s.id === selected.id ? { ...s, fields: { ...s.fields, ...changes } } : s,
    ),
  };
}
// Preview only; apply requires owner-scoped CAS and an immutable new revision.
