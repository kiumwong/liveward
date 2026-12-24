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
    return Object.freeze({ status: "references_unresolved" });
  let out;
  try {
    out = await adapter.resolve(list.map((r) => ({ url: r.url, trait: r.trait ?? "" })));
  } catch {
    return Object.freeze({ status: "references_unresolved" });
  }
  if (!Array.isArray(out) || out.length !== list.length)
    return Object.freeze({ status: "references_unresolved" });
  for (let i = 0; i < list.length; i++) {
    const r = out[i];
    if (!r || r.url !== list[i].url || !r.evidence || typeof r.evidence !== "object")
      return Object.freeze({ status: "references_unresolved" });
  }
  return Object.freeze({ status: "resolved", references: out.map((r) => r.evidence) });
}
