// Offline private-document contract (#60). The string is data, not trusted
// Studio DOM, executable code, or permission to publish. Keep its exact bytes
// (including whitespace and embedded artwork) for owner-authorized reopen.
// Match the current Studio 160,000 UTF-16 code-unit boundary. A well-formed
// string takes at most 480,000 UTF-8 bytes; JSON escaping can expand further.
export const MAX_DOCUMENT_CHARS = 160000;
export const MAX_DOCUMENT_BYTES = 480000;
export const MAX_DOCUMENT_RECORD_BYTES = 960128;
export const MAX_DOCUMENT_REQUEST_BYTES = 1000000;

const byteLength = (value) => new TextEncoder().encode(value).byteLength;
const exactKeys = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

export function validPrivateDocument(document) {
  if (!exactKeys(document, ["documentContractVersion", "html"])) return false;
  const { html, documentContractVersion } = document;
  return (
    documentContractVersion === 1 &&
    typeof html === "string" &&
    html.isWellFormed() &&
    html.length <= MAX_DOCUMENT_CHARS &&
    byteLength(html) <= MAX_DOCUMENT_BYTES &&
    /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(html) &&
    /<\/html>\s*$/i.test(html)
  );
}

export function encodePrivateDocument(revision) {
  if (!exactKeys(revision, ["id", "documentContractVersion", "html"])) {
    throw Error("Invalid document revision");
  }
  const { documentContractVersion, html } = revision;
  const document = { documentContractVersion, html };
  if (!validPrivateDocument(document)) throw Error("Invalid private document");
  const content = JSON.stringify(document);
  if (byteLength(content) > MAX_DOCUMENT_RECORD_BYTES) throw Error("Document too large");
  return content;
}

export function decodePrivateDocument(content, id) {
  if (typeof content !== "string" || byteLength(content) > MAX_DOCUMENT_RECORD_BYTES) {
    throw Error("Invalid stored document");
  }
  const document = JSON.parse(content);
  if (!validPrivateDocument(document)) throw Error("Invalid stored document");
  return { id, ...document };
}
