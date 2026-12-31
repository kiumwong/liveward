// Carries a guest's checked answers through the spam check page
// (docs/V0.6-forms.md). That page also runs Turnstile's script, so the answers
// on it are encrypted, and nothing is stored before the check. The seal holds
// for one form, one set of questions, one reply ID and one hour.
//
// The key is derived from the forms Worker's own Turnstile secret for this use
// only, so there is no second secret to keep.
export const SEAL_MS = 3600000;
const utf8 = new TextEncoder();

async function sealKey(secret) {
  const base = await crypto.subtle.importKey("raw", utf8.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: utf8.encode("liveward-form-seal-v1"),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
const algorithm = (iv, form) => ({ name: "AES-GCM", iv, additionalData: utf8.encode(form) });

// `form` names the form and its exact questions; `reply` is { id, answers }.
export async function sealReply(secret, form, { id, answers }, now) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = utf8.encode(JSON.stringify({ id, answers, until: now + SEAL_MS }));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(algorithm(iv, form), await sealKey(secret), text),
  );
  let binary = String.fromCharCode(...iv);
  for (let at = 0; at < sealed.length; at += 8192)
    binary += String.fromCharCode(...sealed.subarray(at, at + 8192));
  return btoa(binary);
}

// Returns { id, answers }, or null when it is changed, expired or for another form.
export async function openReply(secret, form, sealed, now) {
  try {
    const bytes = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
    const text = await crypto.subtle.decrypt(
      algorithm(bytes.subarray(0, 12), form),
      await sealKey(secret),
      bytes.subarray(12),
    );
    const { id, answers, until } = JSON.parse(new TextDecoder().decode(text));
    return until > now ? { id, answers } : null;
  } catch {
    return null;
  }
}
