// Builds the public page from a saved document (#62). Runs before a publish is
// recorded; the result is what the customer reviews, and what is stored and
// served.
import { repairDocument } from "../public/design.js";
import { formsPerWebsite } from "./plan-capabilities.mjs";
import { PublicationError } from "./publication.mjs";
import { formIdFor, markForms, openForms, validContact } from "./site-forms.mjs";
import { existingMarker, stripSavedFaviconMarker } from "../public/v1-favicon-marker.mjs";
import { finalizeNormalizedSiteFavicon } from "../public/site-favicon.mjs";
import {
  validPrivateDocument,
  MAX_DOCUMENT_CHARS,
  MAX_DOCUMENT_BYTES,
} from "./workspace/document.mjs";

// A form Liveward can't receive (all of them while forms are off, see
// site-forms.mjs) is published switched off, and says so: nobody can send an
// answer the owner would never get. The saved version keeps it.
const FORM_NOTE =
  '<p data-liveward-form-note style="grid-column:1/-1;width:100%;margin:12px 0 0;font:inherit">' +
  "This form isn’t available yet.</p>" +
  "<style>[data-liveward-form] :disabled{opacity:.55!important;cursor:not-allowed!important}</style>";
const FORM_TAGS =
  /<(\/?)(form|input|select|textarea|button|body|html)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
export function switchOffForms(html) {
  let open = false;
  const close = () => {
    open = false;
    return FORM_NOTE + "</div>";
  };
  const page = html.replace(FORM_TAGS, (tag, slash, element, attributes) => {
    const name = element.toLowerCase();
    if (name === "form") {
      if (slash) return open ? close() : "";
      // Browsers ignore a form inside a form.
      if (open) return "";
      open = true;
      return "<div data-liveward-form" + attributes.replace(/\/$/, "") + ">";
    }
    if (name === "body" || name === "html") return slash && open ? close() + tag : tag;
    return open && !slash ? "<" + element + " disabled" + attributes + ">" : tag;
  });
  return open ? page + close() : page;
}

// `planOf(owner)` resolves the account's plan on the server. `badge(html,
// plan)` applies the plan's "Made with Liveward" rule (#131). Both are
// required, so a Free site can't be published without its line by omission.
// `forms` allows working forms (docs/V0.6-forms.md). A page gets one only when
// its owner chose it for this publish: `form` is that choice, { contact }.
// The caller opts in only for a saved-v1 workspace publication composition.
// Independent legacy publication sources preserve their existing behavior.
export function createPageBuilder({ planOf, badge, savedFavicon = false, forms = false }) {
  if (typeof planOf !== "function" || typeof badge !== "function")
    throw Error("A plan lookup and a badge step are required");
  async function build(saved, { owner, projectId, revisionId, documentContractVersion, form }) {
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
    if (form && (forms !== true || !validContact(form.contact)))
      throw new PublicationError("invalid", "Invalid form choice.");
    const plan = await planOf(owner);
    const marked =
      form && projectId
        ? markForms(saved, form.contact, formsPerWebsite(plan))
        : { html: saved, forms: [] };
    const { html: repaired, report } = repairDocument(switchOffForms(marked.html), "preserve");
    const html = report.unsupported
      ? null
      : await openForms(
          repaired,
          marked.forms,
          marked.forms.length ? await formIdFor(projectId) : "",
          form?.contact,
        );
    if (html === null)
      throw new PublicationError("unsupported_content", "The page has content we can't publish.");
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
  }
  // How many of a page's forms its owner could turn on.
  build.readyForms = async (saved, owner) =>
    forms === true ? markForms(saved, "", formsPerWebsite(await planOf(owner))).forms.length : 0;
  return build;
}
