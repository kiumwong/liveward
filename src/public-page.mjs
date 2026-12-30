// Builds the public page from a saved document (#62). Runs before a publish is
// recorded; the result is what the customer reviews, and what is stored and
// served.
import { repairDocument } from "../public/design.js";
import { PublicationError } from "./publication.mjs";
import { existingMarker, stripSavedFaviconMarker } from "../public/v1-favicon-marker.mjs";
import { finalizeNormalizedSiteFavicon } from "../public/site-favicon.mjs";
import {
  validPrivateDocument,
  MAX_DOCUMENT_CHARS,
  MAX_DOCUMENT_BYTES,
} from "./workspace/document.mjs";

// `planOf(owner)` resolves the account's plan on the server. `badge(html,
// plan)` applies the plan's "Made with Liveward" rule (#131). Both are
// required, so a Free site can't be published without its line by omission.
// The caller opts in only for a saved-v1 workspace publication composition.
// Independent legacy publication sources preserve their existing behavior.
export function createPageBuilder({ planOf, badge, savedFavicon = false }) {
  if (typeof planOf !== "function" || typeof badge !== "function")
    throw Error("A plan lookup and a badge step are required");
  return async function build(saved, { owner, revisionId, documentContractVersion }) {
    // Only the owner-scoped workspace builder supplies this v1 discriminator,
    // never the request or a mutable editor draft. Structured manifests and
    // older independent publication sources do not acquire favicon intent.
    const eligible =
      savedFavicon === true &&
      documentContractVersion === 1 &&
      typeof revisionId === "string" &&
      revisionId.length > 0 &&
      validPrivateDocument({ documentContractVersion: 1, html: saved });
    const intent = eligible ? existingMarker(saved) : null;
    // Photos were embedded when the document was saved; nothing is fetched.
    const { html, report } = repairDocument(saved, "preserve");
    if (report.unsupported)
      throw new PublicationError("unsupported_content", "The page has content we can't publish.");
    const plan = await planOf(owner);
    // A saved document may omit the doctype; a public page always has one.
    const page = /^\s*<!doctype html>/i.test(html) ? html : "<!doctype html>" + html;
    try {
      const badged = await badge(page, plan);
      if (!eligible) return badged;
      // Preserve ordinary repair and badge behavior. Remove only exact internal
      // metadata and append the bounded PNG to the final page BEFORE the caller
      // computes its existing artifact digest. No saved revision is modified.
      const clean = stripSavedFaviconMarker(badged);
      if (!intent || intent.mode !== "default") return clean;
      return finalizeNormalizedSiteFavicon(clean, {
        revisionId,
        intent: { ...intent, revisionId },
        maxChars: MAX_DOCUMENT_CHARS,
        maxBytes: MAX_DOCUMENT_BYTES,
      });
    } catch (e) {
      if (e?.code !== "badge_placement") throw e;
      throw new PublicationError("unsupported_content", "The page has content we can't publish.");
    }
  };
}
