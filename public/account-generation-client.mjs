// Standalone account-generation transport for the v0.5.9 Studio candidate.
// No global bootstrap, bearer token, guest path, autosave, or provider retry.
// The editor owns the identity/project/document epoch and any application of HTML.
import { captureBinding, ACCOUNT_REF_HEADER } from "./bound-request.mjs";

const ENDPOINT = "/api/generate";
const NDJSON = "application/x-ndjson";
const MAX_RESPONSE_BYTES = 1_000_000;
const OP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const limits = new Set([
  "personal_generate",
  "personal_refine",
  "shared_attempts",
  "shared_compute",
  "testing_attempts",
]);
const codes = Object.freeze({
  completed: 200,
  invalid_operation: 400,
  invalid_input: 400,
  sign_in_required: 401,
  session_changed: 401,
  forbidden: 403,
  disabled: 404,
  active: 409,
  conflict: 409,
  replay: 409,
  limit: 429,
  failed_counted: 502,
  unknown: 503,
  unavailable: 503,
});
const result = (status) => Object.freeze({ status });
const exact = (value, keys) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
// Reject unpaired UTF-16 surrogates without requiring newer Safari string APIs.
function wellFormed(value) {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
const complete = (html) =>
  typeof html === "string" &&
  wellFormed(html) &&
  html.length <= 160000 &&
  /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(html) &&
  /<\/html>\s*$/i.test(html);

const sectionRevision = (r) =>
  !!r &&
  typeof r === "object" &&
  !Array.isArray(r) &&
  exact(r, ["id", "sectionContractVersion", "sections"]) &&
  r.id === "draft" &&
  r.sectionContractVersion === 1 &&
  Array.isArray(r.sections) &&
  r.sections.length > 0 &&
  r.sections.length <= 32;

function prepare(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    if (
      Object.keys(input).some(
        (k) =>
          ![
            "kind",
            "prompt",
            "html",
            "model",
            "references",
            "libraryFeatures",
            "structured",
          ].includes(k),
      )
    )
      return null;
    const { kind, prompt, html, model, references, libraryFeatures, structured } = input;
    if (
      !["generate", "refine"].includes(kind) ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      prompt.length > 4000 ||
      !wellFormed(prompt) ||
      (kind === "generate" ? html !== undefined && html !== null : !complete(html)) ||
      (model !== undefined && typeof model !== "string") ||
      (references !== undefined && !Array.isArray(references)) ||
      (libraryFeatures !== undefined && !Array.isArray(libraryFeatures)) ||
      // Section-based Create (#69): Generate only, never with feature picks.
      (structured !== undefined &&
        (structured !== true || kind !== "generate" || libraryFeatures?.length > 0))
    )
      return null;
    // JSON serialization happens before the first await and the server still
    // validates model, references, features and conservative compute bounds.
    const body = JSON.stringify({
      prompt,
      ...(kind === "refine" ? { html } : {}),
      ...(model === undefined ? {} : { model }),
      ...(references === undefined ? {} : { references }),
      ...(libraryFeatures === undefined ? {} : { libraryFeatures }),
      ...(structured === true ? { structured: true } : {}),
      allowExternalFallback: false,
    });
    if (new globalThis.TextEncoder().encode(body).byteLength > 240000) return null;
    return { kind, body, structured: structured === true };
  } catch {
    return null;
  }
}

// A progress line (src/live-progress.mjs): a stage and at most a section kind,
// both from fixed lists. Anything else stays in the reply and is refused there.
const SECTIONS = new Set([
  "header",
  "hero",
  "services",
  "menu",
  "about",
  "gallery",
  "contact",
  "footer",
]);
const MAX_PROGRESS_FRAMES = 400;
function progressFrame(line) {
  if (line.length > 200 || !line.startsWith('{"type":"progress"')) return null;
  try {
    const frame = JSON.parse(line);
    if (frame.type !== "progress") return null;
    const { stage, section, live } = frame;
    if (stage === "sent" && exact(frame, ["type", "stage", "live"]) && typeof live === "boolean")
      return Object.freeze({ stage, live });
    if (stage === "writing" && exact(frame, ["type", "stage"])) return Object.freeze({ stage });
    if (stage === "writing" && exact(frame, ["type", "stage", "section"]) && SECTIONS.has(section))
      return Object.freeze({ stage, section });
    if (stage === "checking" && exact(frame, ["type", "stage"])) return Object.freeze({ stage });
  } catch {
    // Not a progress line.
  }
  return null;
}

async function readBounded(response, current, signal, onProgress = null) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new globalThis.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  let count = 0,
    frames = 0,
    output = "";
  const takeProgress = () => {
    for (let end; onProgress && (end = output.indexOf("\n")) !== -1; ) {
      const frame = progressFrame(output.slice(0, end));
      if (!frame || ++frames > MAX_PROGRESS_FRAMES) return;
      output = output.slice(end + 1);
      try {
        onProgress(frame);
      } catch {
        // The screen must never stop the reply.
      }
    }
  };
  try {
    while (current()) {
      const part = await reader.read();
      if (!current()) return null;
      if (part.done) return output + decoder.decode();
      count += part.value.byteLength;
      if (count > MAX_RESPONSE_BYTES) return null;
      output += decoder.decode(part.value, { stream: true });
      takeProgress();
    }
    return null;
  } catch {
    return null;
  } finally {
    // A cancellation must not strand the client busy if a broken stream's
    // underlying cancel callback never settles. It is not a retry/refund.
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

// Duplicate JSON keys are parser-differential smuggling (first-wins vs
// last-wins disagree); reject at every object level before JSON.parse.
function hasDuplicateJsonKeys(text) {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i++;
  };
  const str = () => {
    let out = "";
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") {
        const m = text.slice(i, i + 6).match(/^\\u[0-9a-fA-F]{4}|^\\./);
        out += JSON.parse('"' + m[0] + '"');
        i += text[i + 1] === "u" ? 6 : 2;
      } else out += text[i++];
    }
    i++;
    return out;
  };
  const value = () => {
    ws();
    if (text[i] === "{") {
      i++;
      const keys = new Set();
      ws();
      if (text[i] === "}") {
        i++;
        return false;
      }
      for (;;) {
        ws();
        const k = str();
        if (keys.has(k)) return true;
        keys.add(k);
        ws();
        i++;
        if (value()) return true;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++;
        return false;
      }
    }
    if (text[i] === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return false;
      }
      for (;;) {
        if (value()) return true;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++;
        return false;
      }
    }
    if (text[i] === '"') {
      str();
      return false;
    }
    while (i < text.length && !" ,}]".includes(text[i])) i++;
    return false;
  };
  try {
    return value();
  } catch {
    return true;
  }
}

function decode(raw, type, status, kind, structured = false) {
  try {
    if (hasDuplicateJsonKeys(raw)) return null;
    let actual = status,
      body;
    if (type === NDJSON) {
      if (status !== 200 || !raw.endsWith("\n") || raw.slice(0, -1).includes("\n")) return null;
      const frame = JSON.parse(raw);
      if (
        !exact(frame, ["type", "status", "data"]) ||
        frame.type !== "result" ||
        !Number.isInteger(frame.status)
      )
        return null;
      actual = frame.status;
      body = frame.data;
    } else if (type === "application/json") body = JSON.parse(raw);
    else return null;
    if (
      !body ||
      !Object.hasOwn(body, "status") ||
      typeof body.status !== "string" ||
      !Object.hasOwn(codes, body.status) ||
      codes[body.status] !== actual
    )
      return null;
    if (body.status === "completed") {
      // A section-based Create also returns the revision the page was
      // rendered from; the server already verified one against the other.
      if (structured)
        return exact(body, ["status", "html", "revision"]) &&
          complete(body.html) &&
          sectionRevision(body.revision)
          ? { status: "completed", html: body.html, revision: body.revision }
          : null;
      return exact(body, ["status", "html"]) && complete(body.html)
        ? { status: "completed", html: body.html }
        : null;
    }
    if (body.status === "limit")
      return exact(body, ["status", "reason"]) &&
        limits.has(body.reason) &&
        (body.reason !== "personal_generate" || kind === "generate") &&
        (body.reason !== "personal_refine" || kind === "refine")
        ? { status: "limit", reason: body.reason }
        : null;
    if (
      body.status === "failed_counted" &&
      exact(body, ["status", "reason"]) &&
      /^ai_[a-z]{1,20}$/.test(body.reason)
    )
      return { status: "failed_counted", reason: body.reason };
    return exact(body, ["status"]) ? { status: body.status } : null;
  } catch {
    return null;
  }
}

// getIdentity uses identity-epoch.mjs's currently displayed identity.
// captureEditor returns an opaque synchronous lease (project/editor epoch),
// and isEditorCurrent checks that exact lease without network or side effects.
// A successful result's canApply() MUST be checked synchronously immediately
// before mutating the editor, even when the result is later staged for review.
export function createAccountGenerationClient({
  fetchFn,
  getIdentity,
  captureEditor,
  isEditorCurrent,
  clock = Date.now,
  mintOperationId = () => globalThis.crypto.randomUUID(),
  onDispatch = null,
} = {}) {
  if (
    ![fetchFn, getIdentity, captureEditor, isEditorCurrent, clock, mintOperationId].every(
      (fn) => typeof fn === "function",
    )
  )
    throw Error("Explicit account and editor ports required");
  let active = null;
  let latest = null;
  async function perform(input, options, signal) {
    let currentStatus = () => "unknown";
    try {
      const stream = options?.stream ?? true;
      const onProgress = options?.onProgress ?? null;
      if (
        !options ||
        typeof options !== "object" ||
        Array.isArray(options) ||
        Object.keys(options).some((k) => k !== "stream" && k !== "onProgress") ||
        typeof stream !== "boolean" ||
        (onProgress !== null && typeof onProgress !== "function")
      )
        return result("invalid_input");
      // Capture before serializing input. A getter/transport cannot silently
      // transfer a captured request to a different displayed account/editor.
      const start = clock();
      const binding = captureBinding(getIdentity(), start);
      if (!binding) return result("sign_in_required");
      const editor = captureEditor();
      if (editor === null || editor === undefined) return result("editor_changed");
      let dispatch = null;
      currentStatus = () => {
        try {
          if (signal.aborted) return "unknown";
          const now = clock(),
            current = captureBinding(getIdentity(), now);
          if (
            !Number.isFinite(now) ||
            now < start ||
            !current ||
            current.epoch !== binding.epoch ||
            current.accountRef !== binding.accountRef ||
            current.expiresAt !== binding.expiresAt
          )
            return "session_changed";
          if ((dispatch !== null && latest !== dispatch) || isEditorCurrent(editor) !== true)
            return "editor_changed";
          return "current";
        } catch {
          return "unknown";
        }
      };
      const current = () => currentStatus() === "current";
      const prepared = prepare(input);
      if (!prepared) return result("invalid_input");
      const op = mintOperationId();
      if (typeof op !== "string" || !OP_ID.test(op)) return result("unknown");
      const before = currentStatus();
      if (before !== "current") return result(before);
      // A later intentional send invalidates any earlier staged result,
      // even if the editor lease itself has not moved yet.
      dispatch = Symbol();
      latest = dispatch;
      // Lets the host remember this operation across a reload. Observes only.
      try {
        onDispatch?.({
          operationId: op,
          accountRef: binding.accountRef,
          kind: prepared.kind,
        });
      } catch {
        // Bookkeeping must never stop or alter the request.
      }
      const response = await fetchFn(ENDPOINT, {
        method: "POST",
        signal,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          [ACCOUNT_REF_HEADER]: binding.accountRef,
          "X-Liveward-Operation": op,
          Accept: stream ? NDJSON : "application/json",
          ...(stream && onProgress ? { "X-Liveward-Progress": "1" } : {}),
        },
        body: prepared.body,
      });
      const received = currentStatus();
      if (received !== "current") {
        void response?.body?.cancel().catch(() => {});
        return result(received);
      }
      if (!response || response.redirected || !Number.isInteger(response.status))
        return result("unknown");
      const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      const raw = await readBounded(response, current, signal, type === NDJSON ? onProgress : null);
      const after = currentStatus();
      if (after !== "current") return result(after);
      if (raw === null) return result("unknown");
      const decoded = decode(raw, type, response.status, prepared.kind, prepared.structured);
      if (!decoded) return result("unknown");
      if (decoded.status === "completed") return Object.freeze({ ...decoded, canApply: current });
      return Object.freeze(decoded);
    } catch {
      const status = currentStatus();
      return result(status === "current" ? "unknown" : status);
    }
  }
  return Object.freeze({
    async submit(input, options = {}) {
      if (active) return result("local_busy");
      const controller = new globalThis.AbortController();
      let settle;
      const stopped = new Promise((resolve) => {
        settle = resolve;
      });
      const operation = { controller, settle };
      active = operation;
      try {
        const outcome = await Promise.race([perform(input, options, controller.signal), stopped]);
        return controller.signal.aborted ? result("unknown") : outcome;
      } finally {
        if (active === operation) active = null;
      }
    },
    // Stops waiting locally, never cancels/refunds a server-side operation.
    // No automatic timeout or retry; server admission remains authoritative.
    stopWaiting() {
      const operation = active;
      if (!operation || operation.controller.signal.aborted) return false;
      operation.settle(result("unknown"));
      operation.controller.abort();
      return true;
    },
  });
}

// Dot case 42: only factory-minted snapshots accepted by bound adapter.
// Canonical serializer validates/bounds before independent JSON copy, so
// nested references/features cannot mutate after capture.
const editorSnapshots = new WeakSet();
function freezeJson(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}
export function createAccountEditorSnapshot(identity, input, now = Date.now()) {
  try {
    const binding = captureBinding(identity, now);
    const prepared = prepare(input);
    if (!binding || !prepared) return null;
    const body = JSON.parse(prepared.body);
    delete body.allowExternalFallback;
    const snapshot = Object.freeze({
      identity: Object.freeze({ status: "active", ...binding }),
      input: freezeJson({ kind: prepared.kind, ...body }),
    });
    editorSnapshots.add(snapshot);
    return snapshot;
  } catch {
    return null;
  }
}
export function createBoundEditorGenerationClient({
  getIdentity,
  getEditorSnapshot,
  clock = Date.now,
  ...ports
} = {}) {
  if (![getIdentity, getEditorSnapshot, clock].every((fn) => typeof fn === "function"))
    throw Error("Explicit verified identity and displayed editor ports required");
  const matches = (snapshot) => {
    try {
      if (!editorSnapshots.has(snapshot) || snapshot !== getEditorSnapshot()) return false;
      const now = clock();
      const current = captureBinding(getIdentity(), now);
      const displayed = captureBinding(snapshot.identity, now);
      return (
        !!current &&
        !!displayed &&
        current.epoch === displayed.epoch &&
        current.accountRef === displayed.accountRef &&
        current.expiresAt === displayed.expiresAt
      );
    } catch {
      return false;
    }
  };
  let submitted = null;
  const client = createAccountGenerationClient({
    ...ports,
    clock,
    getIdentity,
    captureEditor: () => {
      const snapshot = getEditorSnapshot();
      return snapshot === submitted && matches(snapshot) ? snapshot : null;
    },
    isEditorCurrent: matches,
  });
  return Object.freeze({
    async submit(snapshot, options = {}) {
      if (!matches(snapshot)) return result("editor_changed");
      const input = snapshot.input;
      if (!matches(snapshot)) return result("editor_changed");
      submitted = snapshot;
      try {
        return client.submit(input, options);
      } finally {
        submitted = null;
      }
    },
    stopWaiting: () => client.stopWaiting(),
  });
}
