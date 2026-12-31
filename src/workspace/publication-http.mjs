// Owner requests for publishing (#62). The workspace router serves them only when
// it is composed with the publishing ports (publication-release.mjs).
//
//   GET  /api/projects/:id/publication                  current status
//   POST /api/projects/:id/publication/review           the exact page to approve
//   POST /api/projects/:id/publication                  publish or unpublish
//   GET  /api/projects/:id/publication/operations/:op   what was recorded
//   GET  /api/projects/:id/publication/replies          form replies, newest first
//   GET  /api/projects/:id/publication/replies/before/:cursor   the next ones
//   POST /api/projects/:id/publication/replies          read, stop, resume, delete
//
// Same boundary as the workspace routes: same-origin JSON, session cookie, and
// the displayed account as a precondition. The owner, plan, limits and address
// rules are decided on the server.
import { allowSessionMutation } from "../auth/request-security.mjs";
import { digestToken } from "../auth/session.mjs";
import { PublicationError } from "../publication.mjs";
import { workspaceModeAllowed } from "../workspace-production-policy.mjs";
import { REPLY_CURSOR, REPLY_ID } from "./form-replies.mjs";
import { boundedBody, workspaceSessionToken } from "./http.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isUuid = (v) => typeof v === "string" && uuid.test(v);
const accountRef = /^w1_[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 4096;
const headers = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const json = (body, status = 200) => Response.json(body, { status, headers });
const refuse = (error, status) => json({ error }, status);

// Refusals the customer can act on. Anything else may have been recorded, so
// it is reported as unconfirmed and the same operation can be sent again.
const REFUSALS = {
  session_ended: 401,
  not_found: 404,
  revision_not_found: 404,
  invalid: 400,
  address_fixed: 400,
  invalid_address: 422,
  invalid_contact: 422,
  invalid_document: 422,
  unsupported_content: 422,
  address_taken: 409,
  review_changed: 409,
  stale_version: 409,
  not_published: 409,
  idempotency_conflict: 409,
  taken_down: 409,
  account_closed: 409,
  site_limit: 409,
  publishing_full: 409,
};

const only = (value, required, optional = []) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  required.every((k) => Object.hasOwn(value, k)) &&
  Object.keys(value).every((k) => required.includes(k) || optional.includes(k));

// Shapes only; the core validates every value.
function parseChange(body) {
  if (
    !only(
      body,
      ["operationId", "kind", "expectedEpoch"],
      ["revisionId", "digest", "address", "form"],
    )
  )
    return null;
  const { operationId, kind, expectedEpoch, revisionId, digest, address, form } = body;
  if (!isUuid(operationId)) return null;
  if (kind === "unpublish" && Object.keys(body).length !== 3) return null;
  if (kind !== "unpublish" && kind !== "publish") return null;
  if (form !== undefined && !only(form, ["contact"])) return null;
  return {
    opKey: operationId,
    kind,
    expectedEpoch,
    ...(kind === "publish" && { revisionId, reviewedDigest: digest, address, form }),
  };
}

const onlyWith = (body, key, valid) => only(body, ["action", key]) && valid(body[key]);
const isCursor = (v) => typeof v === "string" && REPLY_CURSOR.test(v);
function parseReplies(body) {
  const ok =
    (only(body, ["action"]) && ["stop", "resume"].includes(body.action)) ||
    (body?.action === "seen" && onlyWith(body, "through", isCursor)) ||
    (body?.action === "delete" &&
      (onlyWith(body, "through", isCursor) ||
        onlyWith(body, "id", (v) => typeof v === "string" && REPLY_ID.test(v))));
  return ok ? body : null;
}

const PATH =
  /^\/api\/projects\/([^/]+)\/publication(?:\/(review)|\/operations\/([^/]+)|\/(replies)(?:\/before\/([^/]+))?)?$/;
export const isPublicationPath = (path) => PATH.test(path);

// `accountBinding` is the workspace account binding. `bindPublisher(accountId)`
// returns a workspace publisher that rechecks that account in SQL.
export function createPublicationHttp({
  mode,
  studioOrigin,
  sitesOrigin,
  accountBinding,
  bindPublisher,
  clock = Date.now,
}) {
  const siteView = (s) => ({
    status: s.status,
    epoch: s.epoch,
    settled: s.settled,
    address: s.siteId ?? null,
    url: s.siteId ? `${sitesOrigin}/${s.siteId}/` : null,
    addressBase: `${sitesOrigin}/`,
    lastConfirmed: s.lastConfirmed,
    forms: s.forms,
    form: s.form,
    slots: s.slots,
  });
  return async function handle(request) {
    const url = new URL(request.url);
    const match = PATH.exec(url.pathname);
    if (!match) return null;
    if (!workspaceModeAllowed(mode)) return refuse("not_found", 404);
    const [, projectId, review, opKey, replies, before] = match;
    if (
      url.origin !== studioOrigin ||
      url.search ||
      !isUuid(projectId) ||
      (opKey && !isUuid(opKey)) ||
      (before && !isCursor(before))
    )
      return refuse("not_found", 404);
    const { method } = request;
    const reads = method === "GET" && !review;
    if (!reads && !(method === "POST" && !opKey && !before))
      return refuse("method_not_allowed", 405);
    const from = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    if (
      request.headers.has("Authorization") ||
      (from !== null && from !== studioOrigin) ||
      (site !== null && site !== "same-origin") ||
      (!reads && !allowSessionMutation(request, studioOrigin))
    )
      return refuse("forbidden", 403);
    try {
      const cookie = request.headers.get("Cookie");
      const token = workspaceSessionToken(cookie);
      if (!token) return refuse("session_ended", 401);
      let body = null;
      if (!reads) {
        try {
          body = await boundedBody(request, MAX_BODY);
        } catch {
          return refuse("invalid_request", 400);
        }
      }
      const expected = request.headers.get("X-Liveward-Account-Ref");
      if (!expected || !accountRef.test(expected)) return refuse("session_changed", 409);
      const account = await accountBinding.authorize(cookie, expected);
      if (account?.status === "anonymous") return refuse("session_ended", 401);
      if (account?.status === "session_changed") return refuse("session_changed", 409);
      if (
        account?.status !== "authenticated" ||
        account.accountRef !== expected ||
        !isUuid(account.accountId)
      )
        return refuse("outcome_unconfirmed", 503);
      const publisher = bindPublisher(account.accountId);
      const session = { sessionDigest: await digestToken(token), now: clock() };
      if (review) {
        const { revisionId, form } = body ?? {};
        if (
          !only(body, ["revisionId"], ["form"]) ||
          !isUuid(revisionId) ||
          (form !== undefined && !only(form, ["contact"]))
        )
          return refuse("invalid_request", 400);
        const { html, digest, forms } = await publisher.review(session, {
          projectId,
          revisionId,
          form,
        });
        return json({ revisionId, digest, html, forms });
      }
      if (replies) {
        if (reads) return json(await publisher.replies(session, { projectId, before }));
        const change = parseReplies(body);
        if (!change) return refuse("invalid_request", 400);
        return json({ form: await publisher.changeReplies(session, { projectId, ...change }) });
      }
      if (opKey) {
        const recorded = await publisher.operation(session, { projectId, opKey });
        return json(recorded ? { recorded: true, ...recorded } : { recorded: false });
      }
      if (reads) return json({ site: siteView(await publisher.status(session, { projectId })) });
      const change = parseChange(body);
      if (!change) return refuse("invalid_request", 400);
      const done = await publisher.change(session, { projectId, ...change });
      // Accepted. Only `site.status` says what the public can see.
      return json(
        {
          operation: { id: change.opKey, kind: done.kind, epoch: done.epoch, status: done.status },
          site: siteView(await publisher.status(session, { projectId })),
        },
        202,
      );
    } catch (e) {
      if (e instanceof PublicationError && Object.hasOwn(REFUSALS, e.code))
        return refuse(e.code, REFUSALS[e.code]);
      return refuse("outcome_unconfirmed", 503);
    }
  };
}
