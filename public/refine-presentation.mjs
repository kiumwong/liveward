// AI refinement presentation rules (Dec 31 founder report: "AI refinement
// doesn't work"). Pure and dependency-free so the editor (app.js), the
// joined submit wrapper (join/studio-join.mjs) and unit tests share one
// truthful vocabulary for three questions that used to be silent:
//   1. Is Refine enabled, and if not, why (shown in the Refine panel)?
//   2. What does a non-ok refinement outcome mean for the person?
//   3. Is this a section-based site that whole-page refinement converts?
// Nothing here dispatches, counts quota, or touches the DOM. Quota copy
// is deliberately conservative: an attempt is only described as counted
// when the outcome status itself says so (failed_counted); local refusals
// say nothing was sent only where that is locally certain.

// The account-generation backend refuses refine HTML over 48,000 chars
// (src/account-generation-http.mjs), while the editor document cap is
// 160,000. The outbound page (after embedded photos are held back) must
// be measured against this limit before dispatch, not discovered as a
// silent invalid_input afterwards.
export const REFINE_HTML_MAX = 48000;
export const REFINE_INSTRUCTION_MAX = 4000;

export const SECTION_CONVERSION_WARNING =
  "This is a section-based website. AI refinement rewrites the whole page, " +
  "so applying the result may end section-by-section editing for this site. " +
  "Your current site stays unchanged until you apply a candidate.";

// Section-rendered pages carry the theme marker on <body>
// (src/section-render.mjs / src/section-photo-lift.mjs). That is the
// only section signal present in the editor's HTML itself.
export function isSectionBasedHtml(html) {
  return typeof html === "string" && /<body\b[^>]*\bdata-liveward-theme\s*=\s*"1"/i.test(html);
}

const fmt = (n) => Number(n).toLocaleString("en-US");

// Readiness for the Refine button. `outboundLength` is the length of the
// page as it would be sent (embedded photos held back), or null when it
// has not been measured; an unmeasured page never blocks here, the
// pre-dispatch preflight measures it for certain.
// Returns { enabled, reason, message }: message is always present so the
// panel can explain a disabled button instead of leaving it silent.
export function refineReadiness({
  joinedMode = false,
  auth = false,
  busy = false,
  inFlight = false,
  projectId = null,
  draftRevision = 0,
  instruction = "",
  candidate = false,
  pendingEdits = false,
  outboundLength = null,
  sectionBased = false,
} = {}) {
  const warn = sectionBased ? " " + SECTION_CONVERSION_WARNING : "";
  const no = (reason, message) => ({ enabled: false, reason, message: message + warn });
  if (inFlight) return no("in_flight", "Refining your website…");
  if (busy) return no("busy", "Wait for the current operation to finish, then refine.");
  if (!joinedMode && !auth)
    return no("sign_in_required", "Sign in and open a website to refine it with AI.");
  if (!projectId || !(draftRevision > 0))
    return no("no_website", "Create or open a website first, then describe a change here.");
  if (candidate)
    return no("candidate_pending", "Apply or discard the candidate below before refining again.");
  if (pendingEdits)
    return no("pending_edits", "Commit or discard your HTML edits before refining.");
  const text = typeof instruction === "string" ? instruction.trim() : "";
  if (!text)
    return no("empty_instruction", "Describe the change you want, then preview the refinement.");
  if (text.length > REFINE_INSTRUCTION_MAX)
    return no(
      "instruction_too_long",
      `Shorten the change to ${fmt(REFINE_INSTRUCTION_MAX)} characters or fewer ` +
        `(it is ${fmt(text.length)} now).`,
    );
  if (typeof outboundLength === "number" && outboundLength > REFINE_HTML_MAX)
    return no(
      "page_too_large",
      `This page is too large for AI refinement (${fmt(outboundLength)} characters ` +
        `after holding embedded photos back; the limit is ${fmt(REFINE_HTML_MAX)}). ` +
        "Remove embedded images or content, or edit the page manually. Nothing was sent.",
    );
  return {
    enabled: true,
    reason: null,
    message: sectionBased
      ? SECTION_CONVERSION_WARNING
      : "Preview a refinement of the whole website. Nothing changes until you apply it.",
  };
}

// Visible, truthful copy for every non-ok refinement outcome the joined
// path can return: local preflight refusals (blocked + reason), the
// mounted generation wrapper (blocked/stale/local_busy/unknown), and the
// account-generation client/server statuses (invalid_input, active,
// conflict, limit, failed_counted, unavailable, sign_in_required,
// session_changed, editor_changed, …). Unknown shapes still get a
// message — silence is the bug being fixed. Returns null for ok, whose
// presentation (candidate panel) already speaks for itself.
export function refineOutcomeCopy(result) {
  const status = typeof result?.status === "string" ? result.status : "";
  const reason = typeof result?.reason === "string" ? result.reason : "";
  if (status === "ok" || status === "completed") return null;
  const kept = "Your website and your instruction are unchanged.";
  // Local preflight / wrapper refusals: nothing was dispatched.
  if (status === "local_busy" || reason === "generation_in_flight")
    return "A generation or refinement is already running. Wait for it to finish — this press didn't start another one.";
  if (status === "blocked") {
    switch (reason) {
      case "empty_instruction":
        return "Describe the change you want first. Nothing was sent.";
      case "instruction_too_long":
        return `Shorten the change to ${fmt(REFINE_INSTRUCTION_MAX)} characters or fewer. Nothing was sent.`;
      case "no_website":
      case "no_project":
      case "no_project_open":
        return "Create or open a website first, then describe a change here. Nothing was sent.";
      case "candidate_pending":
        return "Apply or discard the candidate below before refining again. Nothing was sent.";
      case "pending_edits":
        return "Commit or discard your HTML edits before refining. Nothing was sent.";
      case "page_too_large": {
        const size =
          typeof result?.outboundLength === "number"
            ? ` (${fmt(result.outboundLength)} characters after holding embedded photos back; the limit is ${fmt(REFINE_HTML_MAX)})`
            : ` (the limit is ${fmt(REFINE_HTML_MAX)} characters after holding embedded photos back)`;
        return (
          `This page is too large for AI refinement${size}. ` +
          "Remove embedded images or content, or edit the page manually. Nothing was sent."
        );
      }
      case "page_incomplete":
        return "This page isn't a complete website document yet, so it can't be refined. Nothing was sent.";
      case "editor_owner_unverified":
      case "unverified":
      case "sign_in_required":
        return "We couldn't verify your signed-in account, so nothing was sent. Check you're signed in as the right account, reopen the website, then try again.";
      case "account_changed":
        return "Your account changed, so nothing was sent. Check you're signed in as the right account, then press Preview refinement again.";
      case "account_check_pending":
        return "We couldn't check your account yet, so nothing was sent. Press Preview refinement again in a moment.";
      case "editor_changed":
        return `The editor changed before the refinement could start, so nothing was sent. ${kept} Check the open website, then try again.`;
      case "invalid_kind":
      case "seam_missing":
      case "canonical_client_missing":
        return `Refinement isn't available right now. ${kept} Try again in a moment.`;
      default:
        return `The refinement didn't start. ${kept} Nothing was sent — try again in a moment.`;
    }
  }
  if (status === "stale" || status === "editor_changed")
    return (
      "The editor or account changed while refining, so the result was not applied. " +
      `${kept} Reopen the website and check today's allowance before trying again.`
    );
  if (
    status === "session_changed" ||
    reason === "session_not_confirmed" ||
    reason === "identity_changed"
  )
    return (
      "Your session changed, so the result was not applied. " +
      `${kept} Check you're signed in as the right account, reopen the website, then try again.`
    );
  switch (status) {
    case "invalid_input":
    case "invalid":
    case "invalid_operation":
      return (
        "That refinement couldn't be used — the instruction may be too long, or the page " +
        `too large or incomplete for AI refinement (limit ${fmt(REFINE_HTML_MAX)} characters ` +
        `after holding embedded photos back). ${kept} Shorten the instruction or simplify the page, then try again.`
      );
    case "active":
      return "Another generation or refinement is already running for your account. Wait for it to finish, then try again.";
    case "conflict":
    case "replay":
      return `Your website or session changed in the meantime, so that result was discarded. ${kept} Reopen the website, then try again.`;
    case "limit":
      return "You've used today's refinement allowance. It resets daily — see your allowance above for the exact reset time.";
    case "failed_counted":
      return `The refinement failed, and this attempt counted toward today's allowance. ${kept} You can try again if allowance remains.`;
    case "sign_in_required":
      return `Sign in with a verified account to refine. ${kept}`;
    case "forbidden":
      return `Refinement isn't available for this account right now. ${kept}`;
    case "unavailable":
    case "disabled":
      return `Refinement is temporarily unavailable. ${kept} Try again later.`;
    case "unknown":
    case "outcome_unconfirmed":
      return (
        "We couldn't confirm whether that refinement went through, and it may have counted " +
        `toward today's allowance. ${kept} Check your allowance before trying again — it won't be resent automatically.`
      );
    default:
      return (
        `The refinement didn't go through${status ? ` (${status})` : ""}. ${kept} ` +
        "Check today's allowance before trying again."
      );
  }
}
