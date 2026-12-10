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
  for (const section of r.sections) {
    const s = record(section);
    for (const [key, value] of Object.entries(record(s.fields))) {
      if (!FIELDS[s.kind].includes(key)) throw Error("Invalid field");
      validateValue(key, value, ids);
    }
  }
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
