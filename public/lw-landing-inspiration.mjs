// Inspiration-resolution adapter contract (Job lane, flag-off).
// Generation accepts resolved reference EVIDENCE, never raw URLs.
// The real resolver (fetch safety, SSRF/redirect/size policy, evidence
// shape) is owned by the existing references handler (Claude/Dot);
// this contract is the fail-closed boundary Job wires against:
//   adapter.resolve(refs) -> Promise<Array<{url, trait, evidence}>>
// Validation: one result per ref, same order, url must match the
// requested ref exactly, evidence must be a non-null object.
// Any mismatch, throw, or missing adapter = unresolved, zero dispatch.
export async function resolveInspiration(refs, adapter) {
  const list = refs ?? [];
  if (!list.length) return Object.freeze({ status: "resolved", references: [] });
  if (list.every((r) => r && typeof r === "object" && "evidence" in r && r.evidence))
    return Object.freeze({ status: "resolved", references: list.map((r) => r.evidence) });
  if (!adapter || typeof adapter.resolve !== "function")
    return Object.freeze({
      status: "references_unresolved",
      failedUrls: list.map((r) => r.url),
    });
  let out;
  try {
    out = await adapter.resolve(list.map((r) => ({ url: r.url, trait: r.trait ?? "" })));
  } catch {
    return Object.freeze({
      status: "references_unresolved",
      failedUrls: list.map((r) => r.url),
    });
  }
  if (!Array.isArray(out) || out.length !== list.length)
    return Object.freeze({
      status: "references_unresolved",
      failedUrls: list.map((r) => r.url),
    });
  // Per-reference failure reporting for the composer (#229): the
  // user sees which website failed and can retry or remove it.
  // Dispatch stays all-or-nothing fail-closed either way.
  const failedUrls = [];
  for (let i = 0; i < list.length; i++) {
    const r = out[i];
    if (!r || r.url !== list[i].url || !r.evidence || typeof r.evidence !== "object")
      failedUrls.push(list[i].url);
  }
  if (failedUrls.length) return Object.freeze({ status: "references_unresolved", failedUrls });
  return Object.freeze({ status: "resolved", references: out.map((r) => r.evidence) });
}

// Plain copy for each reason a link could not be used (#229). Every line names
// the next step; unknown codes get the generic one.
const INSPIRATION_FAILURES = new Map([
  ["disabled", "Inspiration isn't available yet. Remove this link to create."],
  [
    "reference_limit",
    "Today's limit for checking websites is reached. Remove this link to create now, or retry after midnight UTC.",
  ],
  ["not_checked", "This link changed after it was checked. Retry or remove it."],
  ["permission_required", "Remove this link and add it again to confirm permission."],
  ["sign_in_required", "Sign in, then retry."],
  ["session_changed", "Your sign-in changed. Retry."],
  ["access_blocked", "This website blocks automated readers. Remove it or use another page."],
  ["rate_limited", "This website is limiting readers right now. Retry later or remove it."],
  ["page_not_found", "Page not found. Remove it and check the address."],
  ["non_html", "This link isn't a web page we can read. Remove it or use another page."],
  ["page_too_large", "This page is too large to read. Remove it or use a smaller page."],
  ["invalid_reference", "This address can't be used. Remove it and add a public HTTPS page."],
  ["unsafe_dns", "This address isn't public. Remove it or use another page."],
  ["dns_not_found", "Website not found. Remove it and check the address."],
  ["dns_no_address", "Website not found. Remove it and check the address."],
  ["redirect_limit", "This link redirects too often. Remove it and add the final address."],
  ["reference_timeout", "This website took too long to answer. Retry or remove it."],
]);
export const inspirationFailureCopy = (code) =>
  INSPIRATION_FAILURES.get(code) ?? "Couldn't check this website. Retry or remove it.";

// The same for a photo or screenshot (#176).
const PHOTO_FAILURES = new Map([
  ["disabled", "Photos aren't available right now. Remove this photo to create."],
  [
    "photo_limit",
    "Today's limit for checking photos is reached. Remove this photo to create now, or retry after midnight UTC.",
  ],
  ["not_checked", "This photo hasn't been checked. Retry or remove it."],
  ["sign_in_required", "Sign in, then retry."],
  ["session_changed", "Your sign-in changed. Retry."],
  ["photo_unclear", "We couldn't find a clear style in this photo. Retry or use another one."],
  ["photo_timeout", "Checking this photo took too long. Retry or remove it."],
]);
export const photoFailureCopy = (code) =>
  PHOTO_FAILURES.get(code) ?? "Couldn't check this photo. Retry or remove it.";
// Why a chosen file can't be used. Nothing has been sent at this point.
const PHOTO_FILE_PROBLEMS = new Map([
  ["too_large", "This file is over 25 MB. Choose a smaller photo."],
  ["unsupported_type", "Choose a JPG, PNG, WebP or iPhone (HEIC) photo."],
  [
    "heic_unreadable",
    "This browser can't open iPhone HEIC photos. Use Safari, or save the photo as JPG first.",
  ],
  ["too_many_pixels", "This photo has too many pixels. Choose a smaller one."],
]);
export const photoFileCopy = (reason) =>
  PHOTO_FILE_PROBLEMS.get(reason) ?? "We couldn't open this photo. Choose another one.";

// What "ready" rests on: say so when only part of a website was read (#54, #205).
const INSPIRATION_LIMITS = new Map([
  ["partial", "Ready. This page is very large, so only part of its structure was read."],
  ["page", "Ready. This page is long, so part of the middle was skipped."],
  ["styles", "Ready. Only some of its styles were read."],
  ["page_styles", "Ready. Part of this long page and some of its styles were skipped."],
]);
export const inspirationReadyCopy = (limit) => INSPIRATION_LIMITS.get(limit) ?? "Ready";
