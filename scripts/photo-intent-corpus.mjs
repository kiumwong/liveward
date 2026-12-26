// Frozen v1 corpus contract. Validate before invoking the detector.
const taxonomy = [
  "dessert-cafe",
  "florist",
  "events",
  "hotel",
  "real-estate",
  "fitness",
  "beauty-wellness",
  "home-services",
  "education",
  "professional",
  "retail",
  "creative-studio",
];
const expectedGroups = { business: 72, multilingual: 24, unsupported: 24 };

export function validateCorpus(corpus) {
  if (corpus?.version !== 1 || !Array.isArray(corpus.cases) || corpus.cases.length !== 120) {
    throw Error("Unexpected benchmark shape");
  }
  const groups = new Set(Object.keys(expectedGroups));
  const industries = new Set(taxonomy);
  const counts = new Map([...groups].map((group) => [group, 0]));
  const perIndustry = new Map(
    taxonomy.map((industry) => [industry, { business: 0, multilingual: 0 }]),
  );
  const ids = new Set();
  for (const entry of corpus.cases) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw Error("Invalid benchmark case");
    const { id, brief, expected, group } = entry;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      ids.has(id) ||
      typeof brief !== "string" ||
      !brief.trim() ||
      !groups.has(group) ||
      (group === "unsupported") !== (expected === null) ||
      (expected !== null && !industries.has(expected))
    ) {
      throw Error("Invalid or duplicate benchmark case");
    }
    ids.add(id);
    counts.set(group, counts.get(group) + 1);
    if (expected !== null) perIndustry.get(expected)[group]++;
  }
  for (const [group, expected] of Object.entries(expectedGroups)) {
    if (counts.get(group) !== expected) throw Error("Unexpected benchmark group balance");
  }
  for (const counts of perIndustry.values()) {
    if (counts.business !== 6 || counts.multilingual !== 2)
      throw Error("Unexpected benchmark industry balance");
  }
  return { cases: corpus.cases, groups, industries };
}
