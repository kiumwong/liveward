import {
  workspaceModeAllowed,
  workspaceRollingCapability,
  workspaceMetadataCapability,
} from "../workspace-production-policy.mjs";
import { allowSessionMutation } from "../auth/request-security.mjs";
import { digestToken, readSessionCookie } from "../auth/session.mjs";
import { MAX_REVISIONS } from "./revisions.mjs";
import {
  MAX_MANIFEST_BYTES,
  exactSectionKeys,
  storedRevision,
  storedSections,
  validateManifest,
} from "../section.mjs";
import { liftSectionPhotos } from "../section-photo-lift.mjs";
import { MAX_DOCUMENT_REQUEST_BYTES, validPrivateDocument } from "./document.mjs";
import { addSection, editSection, editTheme, isStructured, revisionHtml } from "./section-edit.mjs";
import { revisionProblems } from "../section-rules.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (v) => typeof v === "string" && uuid.test(v);
const maximumBody = 32768;
// Match the candidate generation/quota ingress. Count every occurrence of
// the session name, including malformed whitespace or a missing equals sign,
// rather than allowing an otherwise valid cookie to hide ambiguity.
export function workspaceSessionToken(cookie) {
  const parts = (cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.split("=", 1)[0].trim() === "__Host-liveward_session");
  return parts.length === 1 ? readSessionCookie(cookie) : null;
}
const responseHeaders = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const json = (body, status = 200) => Response.json(body, { status, headers: responseHeaders });
const error = (code, status) => json({ error: code }, status);

export async function boundedBody(request, limit = maximumBody) {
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
      if (total > limit) throw Error("Too large");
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
// The canonical draft (readCurrent) crossing the HTTP boundary. An empty
// draft is exactly { revisionId: null, draftVersion: 0, revision: null }.
// A stored revision must match its project's revision id, pass the shared
// section contract, carry no unknown keys and stay within 64 KiB. Anything
// else is malformed state: the caller answers 503 (LW60-HTTP-12).
const REVISION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_REVISION_BYTES = MAX_MANIFEST_BYTES;
// A stored revision crossing the HTTP boundary: its id must be "rev-" plus
// the expected bare id, and it must be an exact private document or an exact
// section manifest within 64 KiB. Anything else throws (answered as 503).
function checkRevision(revision, revisionId) {
  if (!REVISION_UUID.test(revisionId) || !revision || revision.id !== "rev-" + revisionId)
    throw Error("Invalid revision");
  if (Object.hasOwn(revision, "documentContractVersion")) {
    if (
      !exactKeys(revision, ["id", "documentContractVersion", "html"]) ||
      !validPrivateDocument({
        documentContractVersion: revision.documentContractVersion,
        html: revision.html,
      })
    )
      throw Error("Invalid private document");
    return revision;
  }
  const keys = ["id", "sectionContractVersion", "sections"];
  if (Object.hasOwn(revision, "theme")) keys.push("theme");
  if (!exactKeys(revision, keys)) throw Error("Invalid draft shape");
  validateManifest(revision);
  if (
    revision.sections.some((s) => !exactSectionKeys(s)) ||
    new TextEncoder().encode(JSON.stringify(storedRevision(revision))).byteLength >
      MAX_REVISION_BYTES
  )
    throw Error("Invalid draft shape");
  return revision;
}
function currentProjectView(value, project) {
  if (!validBrief(value.brief)) throw Error("Invalid brief");
  const { draftVersion, revision } = value;
  if (project.revisionId === null) {
    if (draftVersion !== 0 || revision !== null) throw Error("Invalid empty draft");
  } else {
    if (!validVersion(draftVersion) || draftVersion >= Number.MAX_SAFE_INTEGER)
      throw Error("Invalid draft");
    checkRevision(revision, project.revisionId);
  }
  return { ...project, brief: value.brief, draftVersion, revision };
}
// A saved section revision is exactly {sectionContractVersion, sections},
// rebuilt from plain data, valid under the contract and the editor's rules.
function savedSectionRevision(value) {
  try {
    if (!exactKeys(value, ["sectionContractVersion", "sections"])) return null;
    const revision = { id: "draft", ...JSON.parse(JSON.stringify(value)) };
    validateManifest(revision);
    return revisionProblems(revision).length ? null : revision;
  } catch {
    return null;
  }
}
const validDraftVersion = (v) => validVersion(v) && v < Number.MAX_SAFE_INTEGER;
const isRevisionUuid = (v) => typeof v === "string" && REVISION_UUID.test(v);
const invalidEdit = (code) => json({ error: "invalid_edit", code }, 400);
function resultResponse(result, action, expectedProjectId = null) {
  if (result?.status === "session_ended") return error("session_ended", 401);
  if (result?.status === "not_found") return error("not_found", 404);
  if (result?.status === "conflict") return error("conflict", 409);
  if (result?.status === "capacity") return error("capacity_unavailable", 503);
  if (result?.status !== "ok") return error("outcome_unconfirmed", 503);
  if (action === "list") {
    if (!Array.isArray(result.projects) || result.projects.length > 50)
      throw Error("Invalid project list");
    return json({
      projects: result.projects.map((p) => {
        const summary = projectView(p);
        if (p.publicationState === undefined) return summary;
        if (
          !["private", "published", "unpublished_changes", "unconfirmed"].includes(
            p.publicationState,
          )
        )
          throw Error("Invalid publication state");
        return { ...summary, publicationState: p.publicationState };
      }),
    });
  }
  const project = projectView(result.project);
  if (expectedProjectId !== null && project.id !== expectedProjectId)
    throw Error("Mismatched project result");
  if (action === "read") return json({ project: currentProjectView(result.project, project) });
  return json({ project }, action === "create" ? 201 : 200);
}

// Not mounted in Worker. No migration or provider access.
// The injected canonical store must use the supplied digest and server clock
// in the same authoritative SQL statement/transaction as every scoped action.
// No owner, role, or account identity can be supplied by the browser.
export function createWorkspaceHttp({
  mode,
  studioOrigin,
  store: legacyStore,
  revisions: legacyRevisions,
  accountBinding,
  bindStores,
  clock = Date.now,
  // Section editing and revision reads (#69) are off unless the caller
  // passes exactly true; off, those routes don't exist (404).
  sectionEditing = false,
  historyRestore = false,
  // Explicit local rehearsal; production requires process-local attested
  // capability from separately reviewed metadata DDL pins.
  projectMetadata = false,
  // Rolling working-copy routes are local review only until schema, restore,
  // erasure and release gates are independently accepted.
  rollingAutosave = false,
  rollingWritesAllowed = rollingAutosave,
}) {
  const capability =
    mode === "test"
      ? {
          available: rollingAutosave === true,
          writeAllowed: rollingAutosave === true && rollingWritesAllowed === true,
        }
      : workspaceRollingCapability(mode);
  const metadataCapability =
    mode === "test"
      ? { available: projectMetadata === true, writeAllowed: projectMetadata === true }
      : workspaceMetadataCapability(mode);
  return async function handle(request) {
    const url = new URL(request.url);
    // Groups: 1 project, 2 sub-route, 3 historical source, 4 restore suffix, 5 operation, 6 draft action, 7 revision.
    const match =
      /^\/api\/projects(?:\/([^/]+)(\/history(?:\/([^/]+)(\/restore)?)?|\/draft(?:\/operations\/([^/]+)|\/(section|section-preview|section-add|section-add-preview|theme|theme-preview|undo|redo))?|\/revisions\/([^/]+))?)?$/.exec(
        url.pathname,
      );
    const bindingRoute = url.pathname === "/api/workspace/account-binding";
    const capabilityRoute = url.pathname === "/api/workspace/rolling-capability";
    const rollingMatch = /^\/api\/projects\/([^/]+)\/rolling-draft(?:\/(promote|discard))?$/.exec(
      url.pathname,
    );
    const metadataMatch =
      /^\/api\/projects\/([^/]+)\/metadata(?:\/(check|cancel)|\/operations\/([^/]+))?$/.exec(
        url.pathname,
      );
    if (!match && !bindingRoute && !rollingMatch && !capabilityRoute && !metadataMatch) return null;
    if (metadataMatch && (!metadataCapability.available || !bindStores))
      return error("not_found", 404);
    if (
      (rollingMatch && !capability.available) ||
      ((rollingMatch || capabilityRoute) && !bindStores)
    )
      return error("not_found", 404);
    if (!workspaceModeAllowed(mode)) return error("not_found", 404);
    try {
      const origin = new URL(studioOrigin);
      if (
        origin.protocol !== "https:" ||
        origin.origin !== studioOrigin ||
        url.origin !== studioOrigin ||
        url.search ||
        (match?.[1] && !uuid.test(match[1])) ||
        (rollingMatch?.[1] && !isRevisionUuid(rollingMatch[1])) ||
        (metadataMatch?.[1] && !isRevisionUuid(metadataMatch[1])) ||
        (metadataMatch?.[3] && !isRevisionUuid(metadataMatch[3])) ||
        (match?.[5] && !REVISION_UUID.test(match[5])) ||
        (match?.[7] && !REVISION_UUID.test(match[7])) ||
        (match?.[3] && !REVISION_UUID.test(match[3]))
      )
        return error("not_found", 404);
      const method = request.method;
      let action = null;
      if (bindingRoute) {
        action = method === "GET" ? "accountBinding" : null;
      } else if (capabilityRoute) {
        action = method === "GET" ? "rollingCapability" : null;
      } else if (metadataMatch) {
        action = metadataMatch[3]
          ? method === "GET"
            ? "metadataReceipt"
            : null
          : metadataMatch[2]
            ? method === "POST"
              ? metadataMatch[2] === "cancel"
                ? "metadataCancel"
                : "metadataCheck"
              : null
            : method === "GET"
              ? "metadataRead"
              : method === "PATCH"
                ? "metadataRename"
                : null;
      } else if (rollingMatch) {
        action =
          rollingMatch[2] === "promote"
            ? method === "POST"
              ? "rollingPromote"
              : null
            : rollingMatch[2] === "discard"
              ? method === "POST"
                ? "rollingDiscard"
                : null
              : method === "GET"
                ? "rollingRead"
                : method === "PUT"
                  ? "rollingPut"
                  : null;
      } else if (match[3]) {
        if (historyRestore !== true || !bindStores) return error("not_found", 404);
        action = match[4]
          ? method === "POST"
            ? "restoreHistory"
            : null
          : method === "GET"
            ? "previewHistory"
            : null;
      } else if (match[5]) {
        action = method === "GET" ? "operationStatus" : null;
      } else if (match[6]) {
        action =
          method !== "POST"
            ? null
            : {
                section: "applySection",
                "section-preview": "previewSection",
                "section-add": "applyAddSection",
                "section-add-preview": "previewAddSection",
                theme: "applyTheme",
                "theme-preview": "previewTheme",
                undo: "undo",
                redo: "redo",
              }[match[6]];
      } else if (match[7]) {
        action = method === "GET" ? "readRevision" : null;
      } else if (match[2] === "/history") {
        action = method === "GET" ? "history" : null;
      } else if (match[2]) {
        action = method === "POST" ? "saveDocument" : null;
      } else if (match[1]) {
        action = method === "GET" ? "read" : method === "PATCH" ? "saveBrief" : null;
      } else {
        action = method === "GET" ? "list" : method === "POST" ? "create" : null;
      }
      if ((match?.[6] || match?.[7]) && sectionEditing !== true) return error("not_found", 404);
      if (!action) return error("method_not_allowed", 405);
      const originHeader = request.headers.get("Origin");
      const site = request.headers.get("Sec-Fetch-Site");
      if (
        request.headers.has("Authorization") ||
        (originHeader !== null && originHeader !== studioOrigin) ||
        (site !== null && site !== "same-origin") ||
        (method !== "GET" && !allowSessionMutation(request, studioOrigin))
      )
        return error("forbidden", 403);
      // Read-only, test-only account namespace. Do not accept identity from a
      // query, body, or request header; the injected resolver verifies the cookie.
      // All outcomes inherit private no-store and no CORS response headers.
      if (action === "accountBinding") {
        if (typeof accountBinding !== "function") return error("not_found", 404);
        const cookie = request.headers.get("Cookie");
        if (!workspaceSessionToken(cookie)) return json({ status: "anonymous" }, 401);
        try {
          const result = await accountBinding(cookie);
          if (result?.status === "anonymous") return json({ status: "anonymous" }, 401);
          if (
            !exactKeys(result, ["status", "accountRef", "expiresAt"]) ||
            result.status !== "authenticated" ||
            typeof result.accountRef !== "string" ||
            !/^w1_[A-Za-z0-9_-]{43}$/.test(result.accountRef) ||
            typeof result.expiresAt !== "string"
          )
            return json({ status: "unavailable" }, 503);
          const expires = Date.parse(result.expiresAt);
          const now = clock();
          if (
            !Number.isSafeInteger(expires) ||
            !Number.isSafeInteger(now) ||
            now < 0 ||
            expires <= now ||
            new Date(expires).toISOString() !== result.expiresAt
          )
            return json({ status: "unavailable" }, 503);
          return json(result);
        } catch {
          return json({ status: "unavailable" }, 503);
        }
      }
      const token = workspaceSessionToken(request.headers.get("Cookie"));
      if (!token) return error("session_ended", 401);
      const sessionDigest = await digestToken(token);
      let body;
      if (method !== "GET") {
        try {
          body = await boundedBody(
            request,
            ["saveDocument", "rollingPut", "rollingPromote"].includes(action)
              ? MAX_DOCUMENT_REQUEST_BYTES
              : metadataMatch
                ? 2048
                : maximumBody,
          );
        } catch {
          return error("invalid_request", 400);
        }
      }
      let store = legacyStore;
      let revisions = legacyRevisions;
      let restore;
      let rolling;
      let metadata;
      // The bound local adapter checks the displayed account before *every*
      // scoped operation. The ref is a precondition, not authorization.
      // bindStores uses the verified server owner and rechecks it in SQL.
      let authorizedUntil = null;
      const started = bindStores === undefined ? null : clock();
      if (bindStores !== undefined && (!Number.isSafeInteger(started) || started < 0))
        return error("outcome_unconfirmed", 503);
      if (bindStores !== undefined) {
        const expected = request.headers.get("X-Liveward-Account-Ref");
        if (!expected || !/^w1_[A-Za-z0-9_-]{43}$/.test(expected))
          return error("session_changed", 409);
        if (typeof bindStores !== "function" || typeof accountBinding?.authorize !== "function")
          return error("outcome_unconfirmed", 503);
        const result = await accountBinding.authorize(request.headers.get("Cookie"), expected);
        if (result?.status === "anonymous") return error("session_ended", 401);
        if (result?.status === "session_changed") return error("session_changed", 409);
        if (
          !exactKeys(result, ["status", "accountRef", "expiresAt", "accountId"]) ||
          result.status !== "authenticated" ||
          result.accountRef !== expected ||
          !isUuid(result.accountId) ||
          typeof result.expiresAt !== "string"
        )
          return error("outcome_unconfirmed", 503);
        authorizedUntil = Date.parse(result.expiresAt);
        if (
          !Number.isSafeInteger(authorizedUntil) ||
          new Date(authorizedUntil).toISOString() !== result.expiresAt
        )
          return error("outcome_unconfirmed", 503);
        ({ store, revisions, restore, rolling, metadata } = bindStores(result.accountId));
      }
      // Take the server timestamp after reading potentially slow request bodies
      // and resolving the binding; never admit a backwards clock or stale ref.
      const now = clock();
      if (
        !sessionDigest ||
        !Number.isSafeInteger(now) ||
        now < 0 ||
        (started !== null && now < started)
      )
        return error("outcome_unconfirmed", 503);
      if (authorizedUntil !== null && now >= authorizedUntil) return error("session_ended", 401);
      const context = { sessionDigest, now };
      if (capabilityRoute)
        return json({ available: capability.available, writeAllowed: capability.writeAllowed });
      if (metadataMatch) {
        if (!metadata) return error("outcome_unconfirmed", 503);
        if (
          ["metadataRename", "metadataCancel"].includes(action) &&
          !metadataCapability.writeAllowed
        )
          return error("metadata_paused", 409);
        const projectId = metadataMatch[1];
        const input = { ...context, projectId };
        let result;
        if (action === "metadataRead") {
          result = await metadata.read(input);
          if (result?.status === "ok") {
            if (
              result.projectId !== projectId ||
              !validTitle(result.title) ||
              !validDraftVersion(result.metadataVersion)
            )
              return error("outcome_unconfirmed", 503);
            return json({
              projectId,
              title: result.title,
              metadataVersion: result.metadataVersion,
              writeAllowed: metadataCapability.writeAllowed,
            });
          }
        } else if (["metadataReceipt", "metadataCancel"].includes(action)) {
          if (action === "metadataCancel") {
            if (
              !exactKeys(body, ["operationId", "expectedMetadataVersion", "contentHash"]) ||
              !isRevisionUuid(body.operationId) ||
              !validDraftVersion(body.expectedMetadataVersion) ||
              body.expectedMetadataVersion < 1 ||
              !/^[0-9a-f]{64}$/.test(body.contentHash ?? "")
            )
              return error("invalid_request", 400);
            result = await metadata.cancel({ ...input, ...body });
          } else result = await metadata.receipt({ ...input, operationId: metadataMatch[3] });
          const expectedOperation =
            action === "metadataCancel" ? body.operationId : metadataMatch[3];
          if (result?.status === "cancelled") {
            if (
              result.projectId !== projectId ||
              result.operationId !== expectedOperation ||
              !validDraftVersion(result.expectedMetadataVersion) ||
              result.expectedMetadataVersion < 1 ||
              !/^[0-9a-f]{64}$/.test(result.contentHash ?? "") ||
              (action === "metadataCancel" &&
                (result.expectedMetadataVersion !== body.expectedMetadataVersion ||
                  result.contentHash !== body.contentHash))
            )
              return error("outcome_unconfirmed", 503);
            return json({
              cancelled: {
                projectId,
                operationId: expectedOperation,
                expectedMetadataVersion: result.expectedMetadataVersion,
                contentHash: result.contentHash,
              },
            });
          }
          if (result?.status === "ok") {
            const receipt = result.receipt;
            if (
              !exactKeys(receipt, ["projectId", "operationId", "title", "metadataVersion"]) ||
              receipt.projectId !== projectId ||
              receipt.operationId !== expectedOperation ||
              !validTitle(receipt.title) ||
              receipt.title.length > 65 ||
              !validDraftVersion(receipt.metadataVersion) ||
              receipt.metadataVersion < 2
            )
              return error("outcome_unconfirmed", 503);
            return json({ receipt });
          }
        } else {
          if (
            !exactKeys(body, ["operationId", "expectedMetadataVersion", "title"]) ||
            !isRevisionUuid(body.operationId) ||
            !validDraftVersion(body.expectedMetadataVersion) ||
            typeof body.title !== "string" ||
            !body.title.trim() ||
            body.title.trim().length > 65 ||
            !body.title.isWellFormed() ||
            Array.from(body.title.trim()).some(
              (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
            )
          )
            return error("invalid_request", 400);
          const args = { ...input, ...body };
          result = await (action === "metadataCheck"
            ? metadata.checkRename(args)
            : metadata.rename(args));
          if (result?.status === "ok") {
            const receipt = result.receipt;
            if (
              !exactKeys(receipt, ["projectId", "operationId", "title", "metadataVersion"]) ||
              receipt.projectId !== projectId ||
              receipt.operationId !== body.operationId ||
              receipt.title !== body.title.trim() ||
              receipt.metadataVersion !== body.expectedMetadataVersion + 1
            )
              return error("outcome_unconfirmed", 503);
            return json({ receipt });
          }
        }
        if (result?.status === "invalid") return error("invalid_request", 400);
        return resultResponse(result, action);
      }
      if (rollingMatch) {
        if (!rolling) return error("outcome_unconfirmed", 503);
        if (action === "rollingPut" && !capability.writeAllowed)
          return error("rolling_paused", 409);
        const rollingContext = { ...context, projectId: rollingMatch[1] };
        let result;
        if (action === "rollingRead") {
          result = await rolling.read(rollingContext);
          if (result?.status === "empty") return json({ rolling: null });
          if (result?.status === "ok") {
            const r = result.rolling;
            if (
              !exactKeys(r, [
                "token",
                "baseRevisionId",
                "draftVersion",
                "html",
                "updatedAt",
                "stale",
              ]) ||
              !isRevisionUuid(r.token) ||
              !isRevisionUuid(r.baseRevisionId) ||
              !validDraftVersion(r.draftVersion) ||
              !Number.isSafeInteger(r.updatedAt) ||
              r.updatedAt < 0 ||
              typeof r.stale !== "boolean" ||
              !validPrivateDocument({ documentContractVersion: 1, html: r.html })
            )
              return error("outcome_unconfirmed", 503);
            return json({ rolling: r });
          }
        } else if (action === "rollingDiscard") {
          if (!exactKeys(body, ["expectedToken"]) || !isRevisionUuid(body.expectedToken))
            return error("invalid_request", 400);
          result = await rolling.discard({ ...rollingContext, expectedToken: body.expectedToken });
          if (result?.status === "empty") return json({ rolling: null });
        } else {
          if (
            !exactKeys(body, [
              "operationId",
              "baseRevisionId",
              "draftVersion",
              "expectedToken",
              "document",
            ]) ||
            !isRevisionUuid(body.operationId) ||
            !isRevisionUuid(body.baseRevisionId) ||
            !validDraftVersion(body.draftVersion) ||
            !(body.expectedToken === null || isRevisionUuid(body.expectedToken)) ||
            (action === "rollingPromote" && body.expectedToken === null) ||
            !validPrivateDocument(body.document)
          )
            return error("invalid_request", 400);
          const args = {
            ...rollingContext,
            operationId: body.operationId,
            baseRevisionId: body.baseRevisionId,
            draftVersion: body.draftVersion,
            expectedToken: body.expectedToken,
            html: body.document.html,
          };
          result = await (action === "rollingPromote" ? rolling.promote(args) : rolling.put(args));
          if (result?.status === "ok") {
            if (action === "rollingPromote") {
              if (
                !isRevisionUuid(result.revisionId) ||
                result.draftVersion !== body.draftVersion + 1
              )
                return error("outcome_unconfirmed", 503);
              return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
            }
            if (
              result.token !== body.operationId ||
              result.baseRevisionId !== body.baseRevisionId ||
              result.draftVersion !== body.draftVersion
            )
              return error("outcome_unconfirmed", 503);
            return json({
              token: result.token,
              baseRevisionId: result.baseRevisionId,
              draftVersion: result.draftVersion,
            });
          }
        }
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status === "rolling_limit" && action === "rollingPut")
          return error("rolling_limit", 429);
        if (result?.status === "stale_base" || result?.status === "unsupported_revision")
          return error(result.status, 409);
        return resultResponse(result, action);
      }
      if (action === "list")
        return resultResponse(
          await store.list({
            ...context,
            limit: 50,
            ...(request.headers.get("Accept") === "application/vnd.liveward.dashboard+json"
              ? { dashboard: true }
              : {}),
          }),
          action,
        );
      if (action === "read")
        return resultResponse(
          await store.readCurrent({ ...context, projectId: match[1] }),
          action,
          match[1],
        );
      if (action === "history") {
        if (!bindStores) return error("not_found", 404);
        if (typeof revisions?.history !== "function") return error("capacity_unavailable", 503);
        const result = await revisions.history({ ...context, projectId: match[1] });
        if (result?.status !== "ok") return resultResponse(result, action);
        const { projectId, revisionId, draftVersion, revisions: entries } = result;
        if (
          projectId !== match[1] ||
          !(
            revisionId === null ||
            (typeof revisionId === "string" && REVISION_UUID.test(revisionId))
          ) ||
          !Number.isSafeInteger(draftVersion) ||
          draftVersion < 0 ||
          draftVersion >= Number.MAX_SAFE_INTEGER ||
          (revisionId === null) !== (draftVersion === 0) ||
          !Array.isArray(entries) ||
          entries.length > MAX_REVISIONS ||
          entries.some(
            (r) =>
              !exactKeys(r, ["revisionId", "createdAt"]) ||
              typeof r.revisionId !== "string" ||
              !REVISION_UUID.test(r.revisionId) ||
              !Number.isSafeInteger(r.createdAt) ||
              r.createdAt < 0,
          ) ||
          new Set(entries.map((r) => r.revisionId)).size !== entries.length ||
          (revisionId === null
            ? entries.length !== 0
            : !entries.some((r) => r.revisionId === revisionId))
        )
          return error("outcome_unconfirmed", 503);
        return json({ projectId, revisionId, draftVersion, revisions: entries });
      }
      if (action === "previewHistory" || action === "restoreHistory") {
        if (!restore) return error("not_found", 404);
        const input = { ...context, projectId: match[1], sourceRevisionId: match[3] };
        if (action === "previewHistory") {
          const result = await restore.preview(input);
          if (result?.status !== "ok") return resultResponse(result, action);
          if (
            result.projectId !== match[1] ||
            result.sourceRevisionId !== match[3] ||
            !isRevisionUuid(result.revisionId) ||
            !validDraftVersion(result.draftVersion)
          )
            return error("outcome_unconfirmed", 503);
          const revision = checkRevision(result.revision, match[3]);
          return json({
            status: "ok",
            projectId: result.projectId,
            sourceRevisionId: result.sourceRevisionId,
            revisionId: result.revisionId,
            draftVersion: result.draftVersion,
            revision,
          });
        }
        if (
          !exactKeys(body, ["operationId", "baseRevisionId", "draftVersion"]) ||
          !isRevisionUuid(body.operationId) ||
          !isRevisionUuid(body.baseRevisionId) ||
          !validDraftVersion(body.draftVersion)
        )
          return error("invalid_request", 400);
        const result = await restore.restore({ ...input, ...body });
        if (["invalid", "already_current", "unsupported_revision"].includes(result?.status))
          return error("invalid_request", 400);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (!isRevisionUuid(result.revisionId) || result.draftVersion !== body.draftVersion + 1)
          return error("outcome_unconfirmed", 503);
        return json({
          status: "ok",
          revisionId: result.revisionId,
          draftVersion: result.draftVersion,
        });
      }
      if (action === "operationStatus") {
        if (!revisions) return error("capacity_unavailable", 503);
        const result = await revisions.operationStatus({
          ...context,
          projectId: match[1],
          operationId: match[5],
        });
        if (result?.status === "not_recorded") return json({ status: "not_recorded" });
        if (result?.status !== "recorded") return resultResponse(result, action);
        if (
          typeof result.revisionId !== "string" ||
          !REVISION_UUID.test(result.revisionId) ||
          !validVersion(result.draftVersion) ||
          result.draftVersion >= Number.MAX_SAFE_INTEGER
        )
          return error("outcome_unconfirmed", 503);
        return json({
          status: "recorded",
          revisionId: result.revisionId,
          draftVersion: result.draftVersion,
        });
      }
      if (
        [
          "readRevision",
          "previewSection",
          "applySection",
          "previewTheme",
          "applyTheme",
          "undo",
          "redo",
        ].includes(action)
      ) {
        // Section editing and revision reads exist only on the bound account
        // adapter, like history (#69).
        if (!bindStores) return error("not_found", 404);
        if (
          typeof revisions?.revisionAt !== "function" ||
          typeof revisions?.apply !== "function" ||
          typeof revisions?.undo !== "function" ||
          typeof revisions?.redo !== "function"
        )
          return error("capacity_unavailable", 503);
      }
      if (action === "readRevision") {
        const result = await revisions.revisionAt({
          ...context,
          projectId: match[1],
          revisionId: match[7],
        });
        if (result?.status !== "ok") return resultResponse(result, action);
        if (result.revisionId !== match[7]) return error("outcome_unconfirmed", 503);
        const revision = checkRevision(result.revision, match[7]);
        const html = revisionHtml(revision);
        if (typeof html !== "string") return error("outcome_unconfirmed", 503);
        return json({ projectId: match[1], revisionId: match[7], revision, html });
      }
      if (action === "previewSection" || action === "applySection") {
        const keys =
          action === "applySection"
            ? ["operationId", "baseRevisionId", "draftVersion", "sectionId", "changes"]
            : ["baseRevisionId", "sectionId", "changes"];
        if (
          !exactKeys(body, keys) ||
          !isRevisionUuid(body.baseRevisionId) ||
          typeof body.sectionId !== "string" ||
          (action === "applySection" &&
            (!isRevisionUuid(body.operationId) || !validDraftVersion(body.draftVersion)))
        )
          return error("invalid_request", 400);
        // The edit is always made on the stored base revision, never on the
        // current draft, so a replay of the same request yields the same
        // content and the store returns the same receipt. Apply's
        // compare-and-swap rejects a base that is no longer the draft.
        const base = await revisions.revisionAt({
          ...context,
          projectId: match[1],
          revisionId: body.baseRevisionId,
        });
        if (base?.status !== "ok") return resultResponse(base, action);
        if (base.revisionId !== body.baseRevisionId) return error("outcome_unconfirmed", 503);
        const stored = checkRevision(base.revision, body.baseRevisionId);
        if (!isStructured(stored)) return error("not_structured", 409);
        const edited = editSection(stored, body.sectionId, body.changes);
        if (!edited.ok) return invalidEdit(edited.code);
        if (action === "previewSection") {
          const revision = { ...edited.revision, id: "rev-candidate" };
          const html = revisionHtml(revision);
          if (typeof html !== "string") return invalidEdit("invalid_text");
          return json({ revision, html });
        }
        const result = await revisions.apply({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          baseRevisionId: body.baseRevisionId,
          draftVersion: body.draftVersion,
          revision: { ...edited.revision, id: "draft" },
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (!isRevisionUuid(result.revisionId) || result.draftVersion !== body.draftVersion + 1)
          return error("outcome_unconfirmed", 503);
        return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
      }
      // Colours (#68): the same base, compare-and-swap and receipt rules as a
      // section edit. Preview writes nothing.
      if (action === "previewTheme" || action === "applyTheme") {
        const keys =
          action === "applyTheme"
            ? ["operationId", "baseRevisionId", "draftVersion", "theme"]
            : ["baseRevisionId", "theme"];
        if (
          !exactKeys(body, keys) ||
          !isRevisionUuid(body.baseRevisionId) ||
          (action === "applyTheme" &&
            (!isRevisionUuid(body.operationId) || !validDraftVersion(body.draftVersion)))
        )
          return error("invalid_request", 400);
        const base = await revisions.revisionAt({
          ...context,
          projectId: match[1],
          revisionId: body.baseRevisionId,
        });
        if (base?.status !== "ok") return resultResponse(base, action);
        if (base.revisionId !== body.baseRevisionId) return error("outcome_unconfirmed", 503);
        const stored = checkRevision(base.revision, body.baseRevisionId);
        if (!isStructured(stored)) return error("not_structured", 409);
        const edited = editTheme(stored, body.theme);
        if (!edited.ok) return invalidEdit(edited.code);
        if (action === "previewTheme")
          return json({ revision: { ...edited.revision, id: "rev-candidate" }, html: edited.html });
        if (!edited.changed) return invalidEdit("empty_edit");
        const result = await revisions.apply({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          baseRevisionId: body.baseRevisionId,
          draftVersion: body.draftVersion,
          revision: { ...edited.revision, id: "draft" },
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (!isRevisionUuid(result.revisionId) || result.draftVersion !== body.draftVersion + 1)
          return error("outcome_unconfirmed", 503);
        return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
      }
      if (action === "previewAddSection" || action === "applyAddSection") {
        const keys =
          action === "applyAddSection"
            ? ["operationId", "baseRevisionId", "draftVersion", "kind"]
            : ["baseRevisionId", "kind"];
        if (
          !exactKeys(body, keys) ||
          !isRevisionUuid(body.baseRevisionId) ||
          typeof body.kind !== "string" ||
          (action === "applyAddSection" &&
            (!isRevisionUuid(body.operationId) || !validDraftVersion(body.draftVersion)))
        )
          return error("invalid_request", 400);
        const base = await revisions.revisionAt({
          ...context,
          projectId: match[1],
          revisionId: body.baseRevisionId,
        });
        if (base?.status !== "ok") return resultResponse(base, action);
        if (base.revisionId !== body.baseRevisionId) return error("outcome_unconfirmed", 503);
        const stored = checkRevision(base.revision, body.baseRevisionId);
        if (!isStructured(stored)) return error("not_structured", 409);
        const added = addSection(stored, body.kind);
        if (!added.ok) return invalidEdit(added.code);
        if (action === "previewAddSection") {
          const revision = { ...added.revision, id: "rev-candidate" };
          const html = revisionHtml(revision);
          if (typeof html !== "string") return invalidEdit("invalid_text");
          return json({ revision, html, sectionId: added.sectionId });
        }
        const result = await revisions.apply({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          baseRevisionId: body.baseRevisionId,
          draftVersion: body.draftVersion,
          revision: { ...added.revision, id: "draft" },
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (!isRevisionUuid(result.revisionId) || result.draftVersion !== body.draftVersion + 1)
          return error("outcome_unconfirmed", 503);
        return json({
          revisionId: result.revisionId,
          draftVersion: result.draftVersion,
          sectionId: added.sectionId,
        });
      }
      if (action === "undo") {
        if (
          !exactKeys(body, ["operationId", "revisionId", "draftVersion"]) ||
          !isRevisionUuid(body.operationId) ||
          !isRevisionUuid(body.revisionId) ||
          !validDraftVersion(body.draftVersion)
        )
          return error("invalid_request", 400);
        const result = await revisions.undo({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          revisionId: body.revisionId,
          draftVersion: body.draftVersion,
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status === "nothing_to_undo") return error("nothing_to_undo", 409);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (!isRevisionUuid(result.revisionId) || result.draftVersion !== body.draftVersion + 1)
          return error("outcome_unconfirmed", 503);
        return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
      }
      if (action === "redo") {
        if (
          !exactKeys(body, ["operationId", "revisionId", "draftVersion", "targetRevisionId"]) ||
          !isRevisionUuid(body.operationId) ||
          !isRevisionUuid(body.revisionId) ||
          !isRevisionUuid(body.targetRevisionId) ||
          !validDraftVersion(body.draftVersion)
        )
          return error("invalid_request", 400);
        const result = await revisions.redo({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          revisionId: body.revisionId,
          draftVersion: body.draftVersion,
          targetRevisionId: body.targetRevisionId,
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status === "nothing_to_redo") return error("nothing_to_redo", 409);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (
          !isRevisionUuid(result.revisionId) ||
          result.revisionId === body.revisionId ||
          result.revisionId === body.targetRevisionId ||
          result.draftVersion !== body.draftVersion + 1
        )
          return error("outcome_unconfirmed", 503);
        return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
      }
      if (action === "saveDocument") {
        // With section editing on (#69), the FIRST Save of a section-based
        // site may carry a section revision instead of a document. Later
        // changes go through the bounded section Apply, never a whole-revision
        // Save.
        const sectionSave =
          sectionEditing === true &&
          exactKeys(body, ["operationId", "baseRevisionId", "draftVersion", "revision"]);
        if (sectionSave && (body.baseRevisionId !== null || body.draftVersion !== 0))
          return error("invalid_request", 400);
        let saved = sectionSave ? savedSectionRevision(body.revision) : null;
        if (
          !(sectionSave
            ? saved !== null
            : exactKeys(body, ["operationId", "baseRevisionId", "draftVersion", "document"]) &&
              validPrivateDocument(body.document)) ||
          typeof body.operationId !== "string" ||
          !REVISION_UUID.test(body.operationId) ||
          !Number.isSafeInteger(body.draftVersion) ||
          body.draftVersion < 0 ||
          body.draftVersion >= Number.MAX_SAFE_INTEGER ||
          !(
            body.baseRevisionId === null ||
            (typeof body.baseRevisionId === "string" && REVISION_UUID.test(body.baseRevisionId))
          ) ||
          (body.baseRevisionId === null) !== (body.draftVersion === 0)
        )
          return error("invalid_request", 400);
        if (!revisions) return error("capacity_unavailable", 503);
        // A whole-page Save over a section revision keeps the sections when
        // the only change is to photos (Studio's photo editor) and the
        // sections render back to exactly the saved page (#69). Anything
        // else is stored as the whole page it is.
        if (!sectionSave && sectionEditing === true && body.baseRevisionId !== null) {
          const head =
            typeof revisions.revisionAt === "function"
              ? await revisions.revisionAt({
                  ...context,
                  projectId: match[1],
                  revisionId: body.baseRevisionId,
                })
              : null;
          if (head?.status === "ok" && head.revisionId === body.baseRevisionId) {
            const stored = checkRevision(head.revision, body.baseRevisionId);
            if (isStructured(stored)) {
              const lifted = liftSectionPhotos(stored, body.document.html);
              if (lifted && !revisionProblems(lifted).length)
                saved = { ...lifted, id: "draft", sections: storedSections(lifted.sections) };
            }
          }
        }
        const result = await revisions.apply({
          ...context,
          projectId: match[1],
          operationId: body.operationId,
          baseRevisionId: body.baseRevisionId,
          draftVersion: body.draftVersion,
          revision: saved ?? { id: "draft", ...body.document },
        });
        if (result?.status === "invalid") return error("invalid_request", 400);
        if (result?.status !== "ok") return resultResponse(result, action);
        if (
          typeof result.revisionId !== "string" ||
          !REVISION_UUID.test(result.revisionId) ||
          result.draftVersion !== body.draftVersion + 1
        )
          return error("outcome_unconfirmed", 503);
        return json({ revisionId: result.revisionId, draftVersion: result.draftVersion });
      }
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
