// Editor rules shared by section generation, Save and the section routes (#69).
// No dependencies beyond plain data.
// Rules the #107 contract does not enforce yet (#69, LW110 Muse P1-3), so a
// charged generation can't come back as a blank or broken page: every
// section has visible text (a header needs its title), a button has both a
// label and a target, and a button never targets its own section. Returns
// fixed codes with section ids, never field values. The editor applies the
// same rules to every candidate.
export function revisionProblems(revision) {
  const problems = [];
  for (const s of revision?.sections ?? []) {
    const f = s?.fields ?? {};
    const text = s?.kind === "header" ? f.title : (f.title ?? f.body);
    if (typeof text !== "string" || !text.trim())
      problems.push({ code: "empty_section", id: s?.id });
    if ((f.ctaLabel === undefined) !== (f.ctaTarget === undefined))
      problems.push({ code: "partial_cta", id: s?.id });
    else if (f.ctaTarget !== undefined && f.ctaTarget === s?.id)
      problems.push({ code: "self_cta", id: s?.id });
  }
  return problems;
}
