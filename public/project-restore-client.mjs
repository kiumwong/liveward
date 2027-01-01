// Contract adapter for the existing bound workspace transport, to be mounted
// only after the shared router/transport owner agrees the two history routes.
// Never constructs an independent fetch or session binding.
import { CONTENT_CSP } from "./content-csp.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (value) => typeof value === "string" && uuid.test(value);
const pathFor = (projectId) => "/api/projects/" + projectId;
const unknown = () => ({ status: "outcome_unconfirmed" });
const changed = () => ({ status: "session_changed" });

export function createProjectRestoreClient({ transport, contextIsCurrent }) {
  if (typeof transport !== "function" || typeof contextIsCurrent !== "function")
    throw Error("Existing bound workspace transport required");
  const current = () => {
    try {
      return contextIsCurrent() === true;
    } catch {
      return false;
    }
  };
  async function request(path, body) {
    if (!current()) return changed();
    try {
      const response = await transport(path, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!current()) return changed();
      if (!response || response.redirected) return unknown();
      const value = await response.json();
      if (!current()) return changed();
      if (response.status === 200 && value && typeof value === "object") return value;
      if (value && Object.keys(value).length === 1) {
        if (response.status === 409 && value.error === "conflict") return { status: "conflict" };
        if (response.status === 404 && value.error === "not_found") return { status: "not_found" };
        if (response.status === 401 && value.error === "session_ended")
          return { status: "session_ended" };
        if (response.status === 409 && value.error === "session_changed") return changed();
        if (response.status === 503 && value.error === "capacity_unavailable")
          return { status: "capacity" };
      }
      return unknown();
    } catch {
      return current() ? unknown() : changed();
    }
  }
  return Object.freeze({
    async preview({ projectId, sourceRevisionId }) {
      if (!id(projectId) || !id(sourceRevisionId)) return { status: "invalid" };
      return request(pathFor(projectId) + "/history/" + sourceRevisionId);
    },
    // Trusted renderer, exact retained revision. This is the same GET used
    // by canonical Save/reopen; strip only its exact CSP meta for the
    // identical Studio journal hash. No client-side manifest conversion.
    async readRendered({ projectId, revisionId }) {
      if (!id(projectId) || !id(revisionId)) return { status: "invalid" };
      const result = await request(pathFor(projectId) + "/revisions/" + revisionId);
      const meta = '<meta http-equiv="Content-Security-Policy" content="' + CONTENT_CSP + '">';
      if (
        result?.projectId !== projectId ||
        result.revisionId !== revisionId ||
        result.revision?.id !== "rev-" + revisionId ||
        result.revision?.sectionContractVersion !== 1 ||
        typeof result.html !== "string" ||
        result.html.split(meta).length !== 2
      )
        return result?.status && result.status !== "ok" ? result : unknown();
      return {
        status: "ok",
        projectId,
        revisionId,
        revision: result.revision,
        html: result.html.replace(meta, ""),
      };
    },
    async restore({ projectId, sourceRevisionId, operationId, baseRevisionId, draftVersion }) {
      if (
        !id(projectId) ||
        !id(sourceRevisionId) ||
        !id(operationId) ||
        !id(baseRevisionId) ||
        !Number.isSafeInteger(draftVersion) ||
        draftVersion < 1 ||
        draftVersion >= Number.MAX_SAFE_INTEGER
      )
        return { status: "invalid" };
      return request(pathFor(projectId) + "/history/" + sourceRevisionId + "/restore", {
        operationId,
        baseRevisionId,
        draftVersion,
      });
    },
    async readCurrent(projectId) {
      if (!id(projectId)) return { status: "invalid" };
      const value = await request(pathFor(projectId));
      if (value?.project?.id === projectId) {
        const { revisionId, draftVersion, revision } = value.project;
        return { status: "ok", projectId, revisionId, draftVersion, revision };
      }
      return value?.status ? value : unknown();
    },
    async check({ projectId, operationId }) {
      if (!id(projectId) || !id(operationId)) return { status: "invalid" };
      return request(pathFor(projectId) + "/draft/operations/" + operationId);
    },
  });
}
