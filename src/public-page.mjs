// Builds the public page from a saved document (#62). Runs before a publish is
// recorded; the result is what the customer reviews, and what is stored and
// served. Unmounted.
import { repairDocument } from "../public/design.js";
import { PublicationError } from "./publication.mjs";

// `planOf(owner)` resolves the account's plan on the server. `badge(html,
// plan)` applies the plan's "Made with Liveward" rule (#131). Both are
// required, so a Free site can't be published without its line by omission.
export function createPageBuilder({ planOf, badge }) {
  if (typeof planOf !== "function" || typeof badge !== "function")
    throw Error("A plan lookup and a badge step are required");
  return async function build(saved, { owner }) {
    // Photos were embedded when the document was saved; nothing is fetched.
    const { html, report } = repairDocument(saved, "preserve");
    if (report.unsupported)
      throw new PublicationError("unsupported_content", "The page has content we can't publish.");
    const plan = await planOf(owner);
    // A saved document may omit the doctype; a public page always has one.
    const page = /^\s*<!doctype html>/i.test(html) ? html : "<!doctype html>" + html;
    try {
      return await badge(page, plan);
    } catch (e) {
      if (e?.code !== "badge_placement") throw e;
      throw new PublicationError("unsupported_content", "The page has content we can't publish.");
    }
  };
}
