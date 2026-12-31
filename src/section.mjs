// Offline structured section contract. The caller supplies trusted revision data.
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
// Photos (#69, founder decision Dec 31): a section of these kinds may carry
// one stock photo, stored embedded so a revision renders without any fetch:
// { asset: "<catalog id>", src: "data:image/webp;base64,..." }. The renderer
// checks the id against the photo catalog and takes alt text and credits from
// it, so neither is ever model- or user-written. Same budget as an HTML page.
export const PHOTO_KINDS = Object.freeze(["hero", "services", "menu", "about", "gallery"]);
export const MAX_SECTION_PHOTOS = 4;
export const MAX_PHOTO_SRC_CHARS = 45100;
export const MAX_PHOTOS_CHARS = 110400;
// Text stays within the original 64 KiB; photos add their own budget.
export const MAX_MANIFEST_BYTES = 65536 + MAX_PHOTOS_CHARS + 4096;
const PHOTO_ASSET = /^[a-z][a-z0-9-]{0,63}\.(?:hero|product-[1-3])$/;
const PHOTO_SRC = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;
function validatePhoto(kind, value) {
  const photo = record(value);
  const keys = Object.keys(photo);
  if (
    !PHOTO_KINDS.includes(kind) ||
    keys.length !== 2 ||
    typeof photo.asset !== "string" ||
    !PHOTO_ASSET.test(photo.asset) ||
    typeof photo.src !== "string" ||
    photo.src.length > MAX_PHOTO_SRC_CHARS ||
    !PHOTO_SRC.test(photo.src)
  )
    throw Error("Invalid photo");
  return photo.src.length;
}
// The stored shape of each section: exactly id, kind, fields and, when it has
// one, its photo. Used wherever a manifest is stored or crosses a boundary.
export function storedSections(sections) {
  return sections.map((s) => ({
    id: s.id,
    kind: s.kind,
    fields: { ...s.fields },
    ...(s.photo ? { photo: { asset: s.photo.asset, src: s.photo.src } } : {}),
  }));
}
export function exactSectionKeys(section) {
  const keys = Object.keys(section ?? {})
    .sort()
    .join(",");
  return keys === "fields,id,kind" || keys === "fields,id,kind,photo";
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
  const assets = new Set();
  for (const section of r.sections) {
    const s = record(section);
    for (const [key, value] of Object.entries(record(s.fields))) {
      if (!FIELDS[s.kind].includes(key)) throw Error("Invalid field");
      validateValue(key, value, ids);
    }
    if (Object.hasOwn(s, "photo")) {
      photoChars += validatePhoto(s.kind, s.photo);
      if (assets.has(s.photo.asset)) throw Error("Invalid photo");
      assets.add(s.photo.asset);
      photos += 1;
    }
  }
  if (photos > MAX_SECTION_PHOTOS || photoChars > MAX_PHOTOS_CHARS) throw Error("Invalid photo");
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
