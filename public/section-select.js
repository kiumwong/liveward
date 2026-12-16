// Parent-side check for section selection messages from the renderer-only
// preview bridge (#180; src/section-select.mjs). Pure, no DOM access.
// A message is accepted only when it comes from the current preview frame and
// carries exactly { type, nonce, revisionId, sectionId } matching the frame's
// nonce, the current revision and one of that revision's section ids.
export const SELECT_MESSAGE_TYPE = "liveward-section-select";

export function validSelectMessage(event, expected) {
  if (!event || !expected || !expected.frameWindow || event.source !== expected.frameWindow)
    return null;
  // An opaque-sandbox frame posts from the "null" origin.
  if (event.origin !== "null") return null;
  const data = event.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const keys = Object.keys(data).sort().join(",");
  if (keys !== "nonce,revisionId,sectionId,type") return null;
  if (data.type !== SELECT_MESSAGE_TYPE) return null;
  // Formats are re-checked here so a parent bug (an empty expected nonce or
  // revision) can't widen what is accepted (Muse P2, #186).
  if (typeof expected.nonce !== "string" || !/^[A-Za-z0-9_-]{22,64}$/.test(expected.nonce))
    return null;
  if (data.nonce !== expected.nonce) return null;
  if (
    typeof expected.revisionId !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(expected.revisionId)
  )
    return null;
  if (data.revisionId !== expected.revisionId) return null;
  // sectionIds must be a Set; anything else fails closed.
  if (!(expected.sectionIds instanceof Set)) return null;
  if (typeof data.sectionId !== "string" || !expected.sectionIds.has(data.sectionId)) return null;
  return data.sectionId;
}
