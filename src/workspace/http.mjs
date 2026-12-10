import { allowSessionMutation } from "../auth/request-security.mjs";
import { digestToken, readSessionCookie } from "../auth/session.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (v) => typeof v === "string" && uuid.test(v);
const maximumBody = 32768;
const responseHeaders = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const json = (body, status = 200) => Response.json(body, { status, headers: responseHeaders });
const error = (code, status) => json({ error: code }, status);

async function boundedBody(request) {
  if (!request.body) throw Error("Missing body");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let value = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximumBody) throw Error("Too large");
      value += decoder.decode(part.value, { stream: true });
    }
    value += decoder.decode();
    return JSON.parse(value);
  } catch (cause) {
    await reader.cancel().catch(() => {});
    throw cause;
  } finally {
    reader.releaseLock();
  }
}
const exactKeys = (value, keys) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const validBrief = (v) => typeof v === "string" && v.length <= 4000 && v.isWellFormed();
const validTitle = (v) =>
  typeof v === "string" && !!v.trim() && v.length <= 120 && v.isWellFormed() && !v.includes("\0");
const validVersion = (v) => Number.isSafeInteger(v) && v >= 1;

function projectView(value) {
  if (
    !value ||
    !isUuid(value.id) ||
    !validTitle(value.title) ||
    !validVersion(value.inputVersion) ||
    !(value.revisionId === null || isUuid(value.revisionId))
  )
    throw Error("Invalid project result");
  return {
    id: value.id,
    title: value.title,
    inputVersion: value.inputVersion,
    revisionId: value.revisionId,
  };
}
function resultResponse(result, action, expectedProjectId = null) {
  if (result?.status === "session_ended") return error("session_ended", 401);
  if (result?.status === "not_found") return error("not_found", 404);
  if (result?.status === "conflict") return error("conflict", 409);
  if (result?.status === "capacity") return error("capacity_unavailable", 503);
  if (result?.status !== "ok") return error("outcome_unconfirmed", 503);
  if (action === "list") {
    if (!Array.isArray(result.projects) || result.projects.length > 50)
      throw Error("Invalid project list");
    return json({ projects: result.projects.map(projectView) });
  }
  const project = projectView(result.project);
  if (expectedProjectId !== null && project.id !== expectedProjectId)
    throw Error("Mismatched project result");
  if (action === "read") {
    if (!validBrief(result.project.brief)) throw Error("Invalid brief");
    return json({ project: { ...project, brief: result.project.brief } });
  }
  return json({ project }, action === "create" ? 201 : 200);
}

// Not mounted in Worker. No migration or provider access.
// The injected canonical store must use the supplied digest and server clock
// in the same authoritative SQL statement/transaction as every scoped action.
// No owner, role, or account identity can be supplied by the browser.
export function createWorkspaceHttp({ mode, studioOrigin, store, clock = Date.now }) {
  return async function handle(request) {
    const url = new URL(request.url);
    const match = /^\/api\/projects(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return null;
    if (mode !== "test") return error("not_found", 404);
    try {
      const origin = new URL(studioOrigin);
      if (
        origin.protocol !== "https:" ||
        origin.origin !== studioOrigin ||
        url.origin !== studioOrigin ||
        url.search ||
        (match[1] && !uuid.test(match[1]))
      )
        return error("not_found", 404);
      const method = request.method;
      const action = match[1]
        ? method === "GET"
          ? "read"
          : method === "PATCH"
            ? "saveBrief"
            : null
        : method === "GET"
          ? "list"
          : method === "POST"
            ? "create"
            : null;
      if (!action) return error("method_not_allowed", 405);
      const originHeader = request.headers.get("Origin");
      const site = request.headers.get("Sec-Fetch-Site");
      if (
        (originHeader && originHeader !== studioOrigin) ||
        (site && site !== "same-origin") ||
        (method !== "GET" && !allowSessionMutation(request, studioOrigin))
      )
        return error("forbidden", 403);
      const token = readSessionCookie(request.headers.get("Cookie"));
      if (!token) return error("session_ended", 401);
      const sessionDigest = await digestToken(token);
      let body;
      if (method !== "GET") {
        try {
          body = await boundedBody(request);
        } catch {
          return error("invalid_request", 400);
        }
      }
      // Take the server timestamp after reading potentially slow request bodies.
      const now = clock();
      if (!sessionDigest || !Number.isSafeInteger(now) || now < 0)
        return error("outcome_unconfirmed", 503);
      const context = { sessionDigest, now };
      if (action === "list")
        return resultResponse(await store.list({ ...context, limit: 50 }), action);
      if (action === "read")
        return resultResponse(
          await store.read({ ...context, projectId: match[1] }),
          action,
          match[1],
        );
      if (action === "create") {
        if (
          !exactKeys(body, ["operationId", "title", "brief"]) ||
          !isUuid(body.operationId) ||
          !validTitle(body.title) ||
          !validBrief(body.brief)
        )
          return error("invalid_request", 400);
        return resultResponse(
          await store.create({
            ...context,
            operationId: body.operationId,
            title: body.title.trim(),
            brief: body.brief,
          }),
          action,
        );
      }
      if (
        !exactKeys(body, ["operationId", "expectedInputVersion", "brief"]) ||
        !isUuid(body.operationId) ||
        !validVersion(body.expectedInputVersion) ||
        body.expectedInputVersion >= Number.MAX_SAFE_INTEGER ||
        !validBrief(body.brief)
      )
        return error("invalid_request", 400);
      return resultResponse(
        await store.saveBrief({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          expectedInputVersion: body.expectedInputVersion,
          brief: body.brief,
        }),
        action,
        match[1],
      );
    } catch {
      return error("outcome_unconfirmed", 503);
    }
  };
}
