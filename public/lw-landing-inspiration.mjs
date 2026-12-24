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
