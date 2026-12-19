// Test-only client seam. Capture one verified display epoch for the entire
// operation; never read the newer account's header on behalf of an older draft.
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const project = new RegExp(
  "^/api/projects/(" + uuid + ")(/draft(?:/operations/(" + uuid + "))?)?$",
);
const changed = () => Response.json({ error: "session_changed" }, { status: 409 });
const invalid = () => Response.json({ error: "invalid_request" }, { status: 400 });
const unavailable = () => Response.json({ error: "outcome_unconfirmed" }, { status: 503 });
const exactError = (value, code) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  value.error === code;

function permitted(path, method) {
  if (path === "/api/projects") return method === "GET" || method === "POST";
  const match = typeof path === "string" && project.exec(path);
  if (!match) return false;
  if (match[3]) return method === "GET";
  if (match[2]) return method === "POST";
  return method === "GET" || method === "PATCH";
}

export function captureBoundStudioTransport({ mode, controller, transport } = {}) {
  if (mode !== "test" || typeof transport !== "function") return null;
  const captured = controller?.capture();
  if (!captured || !/^w1_[A-Za-z0-9_-]{43}$/.test(captured.accountRef)) return null;
  const current = () => {
    try {
      return controller.current() === captured.handle;
    } catch {
      return false;
    }
  };
  const discard = (response) => {
    try {
      void response?.body?.cancel().catch(() => {});
    } catch {
      /* best effort */
    }
  };
  async function request(path, init = {}) {
    if (!current()) return changed();
    const method = init.method ?? "GET";
    const body = init.body;
    if (
      !permitted(path, method) ||
      (method === "GET" ? body !== undefined : typeof body !== "string")
    )
      return invalid();
    const headers = new Headers();
    headers.set("X-Liveward-Account-Ref", captured.accountRef);
    if (method !== "GET") {
      headers.set("Content-Type", "application/json");
      headers.set("X-Liveward-Mutation", "1");
    }
    const opts = {
      method,
      headers,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      ...(body === undefined ? {} : { body }),
    };
    // No await between the last current check and dispatch. The server
    // independently compares the actual cookie and captured namespace.
    if (!current()) return changed();
    let response;
    try {
      response = await transport(path, opts);
    } catch {
      return current() ? unavailable() : changed();
    }
    if (!current()) {
      discard(response);
      return changed();
    }
    if (!response || response.redirected) {
      discard(response);
      return unavailable();
    }
    if (response.status === 409 || response.status === 401) {
      let value;
      try {
        value = await response.json();
      } catch {
        return current() ? unavailable() : changed();
      }
      if (!current()) return changed();
      if (
        (response.status === 409 && exactError(value, "session_changed")) ||
        (response.status === 401 && exactError(value, "session_ended"))
      ) {
        controller.invalidate();
        return changed();
      }
      // Do not forward arbitrary error envelopes with unexpected content.
      if (response.status === 409 && exactError(value, "conflict"))
        return Response.json({ error: "conflict" }, { status: 409 });
      return unavailable();
    }
    // Do not expose the raw response/body to display code. A late parse must
    // still check the same epoch, even if headers arrived before invalidation.
    return Object.freeze({
      status: response.status,
      redirected: false,
      async json() {
        if (!current()) {
          discard(response);
          return { error: "session_changed" };
        }
        try {
          const data = await response.json();
          return current() ? data : { error: "session_changed" };
        } catch {
          if (!current()) return { error: "session_changed" };
          throw Error("Workspace response unavailable");
        }
      },
    });
  }
  return Object.freeze({ transport: request, contextIsCurrent: current });
}
