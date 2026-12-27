// Benchmark prompt sets. Starters are read from a ref's public/app.js so a
// run compares each ref against its own starter wording; the "fixed" set is
// ref-independent so prompt changes cannot hide behind starter edits.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const slug = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Extract the static STARTERS literal from app.js without executing the
// rest of the browser module. The literal is our own reviewed source.
export function startersFromAppSource(source) {
  const m = /^const STARTERS = (\[[\s\S]*?\n\]);/m.exec(source);
  if (!m) throw new Error("STARTERS literal not found in public/app.js");
  const list = vm.runInNewContext(m[1], Object.create(null), { timeout: 1000 });
  return list.map((s) => ({
    id: "starter-" + slug(s.type),
    prompt: String(s.prompt).replace("{name}", s.example),
  }));
}

export function starterPrompts(repoDir) {
  return startersFromAppSource(readFileSync(join(repoDir, "public/app.js"), "utf8"));
}

// Short prompts like the ones customers actually type, with no design hints.
export const FIXED_PROMPTS = Object.freeze([
  {
    id: "fixed-cafe",
    prompt:
      "Website for Crumb & Craft, a neighbourhood café and bakery. Show the menu, opening hours and location.",
  },
  {
    id: "fixed-florist",
    prompt:
      "Website for Petal & Stem, a florist doing bouquets, weddings and same-day delivery in town.",
  },
  {
    id: "fixed-plumber",
    prompt:
      "Website for Northside Plumbing, a family-run plumber offering emergency repairs, boiler servicing and bathroom installs.",
  },
  {
    id: "fixed-accountant",
    prompt:
      "Website for Ledger Lane, a small accounting firm helping freelancers and small businesses with tax returns and bookkeeping.",
  },
  {
    id: "fixed-yoga",
    prompt:
      "Website for Stillwater Yoga, a yoga studio with beginner classes, a weekly timetable and intro offer.",
  },
  {
    id: "fixed-architect",
    prompt:
      "Portfolio website for Hale Studio, a two-person architecture practice focused on residential extensions.",
  },
]);

// Pick prompts for a run. spec is "starters", "fixed", "all" or a JSON file
// path holding [{id, prompt}]. ids, when given, filters and orders.
export function selectPrompts(spec, repoDir, ids = []) {
  let list;
  if (spec === "starters") list = starterPrompts(repoDir);
  else if (spec === "fixed") list = [...FIXED_PROMPTS];
  else if (spec === "all") list = [...FIXED_PROMPTS, ...starterPrompts(repoDir)];
  else {
    list = JSON.parse(readFileSync(spec, "utf8"));
    if (
      !Array.isArray(list) ||
      !list.every((p) => typeof p?.id === "string" && typeof p?.prompt === "string")
    )
      throw new Error("Prompt file must be a JSON array of {id, prompt}");
  }
  if (!ids.length) return list;
  return ids.map((id) => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new Error(`Unknown prompt id ${id}`);
    return p;
  });
}
