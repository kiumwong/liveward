// Studio join (Job lane, Dec 21 21:28 ET) — JOIN ACTUAL LOCAL PAGE.
// Local candidate only: $0, no push, flag default-off. This module is
// the seam between the actual Studio page (index.html/app.js), the
// workspace mount (workspace-mount.mjs), the account generation wire,
// the save/reopen wire, and Kevin's quota presentation (#219 lane:
// consumed, not rebuilt — see kevin-account-quota-presentation.mjs).
//
// Dot-confirmed backend seams (composition #213 da8810cc, draft):
//   GET  /api/studio/config
//   POST /api/generate
//   GET  /api/workspace/quota
//   POST /api/projects/:id/draft  + operations read (exact read path
//        not yet confirmed — receipt check stays unknown, no resend)
// Nothing here invents a route beyond those four. Auth rides the
// same-origin cookie; no founder token is read, sent, or required in
// joined mode. Guest/section/publishing/billing/AI photos stay off:
// if config claims any of them on, the join refuses to mount.
import { sharedOnlyAllowance, validPersonalAllowance } from "../account-quota-client.mjs";
import { SAVE_LABELS } from "./save-reopen-wire.mjs";
import { presentQuota, lintQuotaCopy } from "./quota-presenter.mjs";
import {
  createAccountQuotaPresentation,
  isCanonicalQuotaView,
} from "./kevin-account-quota-presentation.mjs";
import { loadWorkspaceMountFlag } from "../studio-config-client.mjs";
import { createSectionStudioHost } from "../section-studio-host.mjs";
import { loadSectionEditingFlag } from "../studio-section-config-client.mjs";
import { rememberGeneratedSections } from "../section-generated.mjs";
import { asksForForm } from "../form-request.mjs";
import { createPaletteStudio, mountPalettePanel } from "./palette-studio.mjs";
import { createPaletteClientBridge } from "./palette-client-bridge.mjs";
import { createPaletteStudioHost } from "./palette-studio-host.mjs";
import { createAttemptRecovery } from "../create-attempt-recovery.mjs";
import { createCanonicalAdapter } from "../canonical-adapter.mjs";
import {
  createVerifiedWorkspacePorts,
  connectVerifiedWorkspaceLifecycle,
} from "./verified-workspace-ports.mjs";
import {
  createBoundEditorGenerationClient,
  createAccountEditorSnapshot,
} from "../account-generation-client.mjs";
import { refineOutcomeCopy } from "../refine-presentation.mjs";

export { refineOutcomeCopy };

export const JOIN_ENDPOINTS = Object.freeze({
  config: "/api/studio/config",
  identity: "/api/workspace/account-binding",
  generate: "/api/generate",
  quota: "/api/workspace/quota",
  draft: (projectId) => `/api/projects/${encodeURIComponent(projectId)}/draft`,
});
const ACCOUNT_REF = /^w1_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const OFF_FEATURES = Object.freeze([
  "guest",
  "guestGeneration",
  "guest_generation",
  "sectionEditing",
  "section_editing",
  "publishing",
  "publish",
  "billing",
  "payments",
  "aiPhotos",
  "ai_photos",
  "guestGenerationEnabled",
  "guestAccess",
  "sectionEditingEnabled",
  "publishingEnabled",
  "billingEnabled",
  "aiPhotosEnabled",
  "aiImageGeneration",
  "ai_image_generation",
  "guest_mode",
  "enable_guest",
  "enableGuest",
  "enableGuestGeneration",
  "ai_images",
  "aiImages",
  "subscriptionsEnabled",
  "subscriptions",
  "section_editing_enabled",
  "publish_enabled",
  "publishing_enabled",
  "billing_enabled",
  "ai_photos_enabled",
  "enablePublishing",
  "allowGuestGeneration",
  "aiPhotoGeneration",
  "paymentsEnabled",
  "checkoutEnabled",
  "customDomainEnabled",
  "customDomainsEnabled",
]);
// Off-feature matching is spelling-insensitive: case, "-" and "_"
// variants (Guest, GUEST_GENERATION, section-editing) are the same claim.
const normKey = (k) =>
  String(k)
    .toLowerCase()
    .replace(/[-_\s]/g, "");
const OFF_FEATURE_KEYS = new Set(OFF_FEATURES.map(normKey));
const isOffFeatureKey = (k) => OFF_FEATURE_KEYS.has(normKey(k));
const freeze = (o) => Object.freeze(o);
// Upper bound for a binding read that only confirms the session (focus check, pre-send, pre-apply).
const BINDING_CHECK_MS = 8000;
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// Bounds (defence-in-depth placeholders — confirm caps with Dot):
export const JOIN_HTML_MAX = 1_000_000;
export const JOIN_TITLE_MAX = 500;
// Well-formed, unexpired, verified identity. {verified:true} alone,
// a missing/malformed accountRef, or an expired binding never dispatch.
// Snapshot identity fields exactly once (changing/throwing getters
// cannot validate as one account and dispatch as another).
export function snapshotIdentity(identity, now = Date.now()) {
  try {
    if (!identity || typeof identity !== "object") return null;
    const verified = identity.verified;
    const accountRef = identity.accountRef;
    const expiresAt = identity.expiresAt;
    if (
      verified !== true ||
      typeof accountRef !== "string" ||
      !ACCOUNT_REF.test(accountRef) ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(now) ||
      expiresAt <= now ||
      expiresAt > now + 31 * 864e5
    )
      return null;
    return freeze({ verified: true, accountRef, expiresAt });
  } catch {
    return null;
  }
}
export function isBoundIdentity(identity, now = Date.now()) {
  return snapshotIdentity(identity, now) !== null;
}

// --- 1. Config flag + identity (Dot contract, Dec 21 NO-GO fix) ----
// Server config is { workspaceMountEnabled: boolean } — boolean true
// only; the old string "true" shape and any embedded account are NOT
// the contract and stay off. Identity comes separately from the
// cookie-bound account-binding endpoint: { status: "authenticated",
// accountRef: "w1_...", expiresAt: ISO }. No token, no browser
// storage, no synthesized epoch/keyId. Authenticated binding is the
// verified identity; anything else blocks generate/save closed.
export function parseStudioConfig(body) {
  const off = (reason) => freeze({ enabled: false, reason, flags: freeze({}), account: null });
  try {
    if (!isObj(body)) return off("config_malformed");
    // Off-features: strict boolean false only. "true"/1/"false"/nested
    // flags|features claims all refuse the join (fail closed).
    if (!Object.prototype.hasOwnProperty.call(body, "workspaceMountEnabled"))
      return off("config_malformed");
    for (const nest of ["flags", "features"]) {
      if (nest in body && !Object.prototype.hasOwnProperty.call(body, nest))
        return off("config_malformed");
      if (nest in body && body[nest] !== undefined && !isObj(body[nest]))
        return off("config_malformed");
    }
    // Deep nesting (incl. inside arrays) cannot hide an off-feature
    // claim, under any case/separator spelling.
    const seen = new Set();
    const stack = [body];
    while (stack.length) {
      const c = stack.pop();
      if (!c || typeof c !== "object" || seen.has(c)) continue;
      seen.add(c);
      for (const k of OFF_FEATURES)
        if (k in c && c[k] !== false) return off("off_feature_enabled:" + k);
      for (const [k, v] of Object.entries(c)) {
        if (c !== body && k === "workspaceMountEnabled" && v !== true)
          return off("config_malformed");
        if (isOffFeatureKey(k) && v !== false) return off("off_feature_enabled:" + k);
        if (v && typeof v === "object") stack.push(v);
      }
    }
    if (body.workspaceMountEnabled !== true) return off("flag_off");
  } catch {
    return off("config_malformed");
  }
  return freeze({
    enabled: true,
    reason: "flag_on",
    flags: freeze({ workspaceMountEnabled: true }),
    account: null, // identity is never embedded in config
  });
}

export function parseAccountBinding(body, now = Date.now()) {
  try {
    if (!isObj(body)) return null;
    // Snapshot each field exactly once: getters cannot validate as one
    // account/expiry and return as another.
    const status = body.status;
    const emailVerified = "emailVerified" in body ? body.emailVerified : undefined;
    const verified = "verified" in body ? body.verified : undefined;
    const accountRef = body.accountRef;
    const rawExpiry = body.expiresAt;
    if (status !== "authenticated") return null;
    // Present verified fields must be exactly true ("false"/0/null/1 refuse).
    if (emailVerified !== undefined && emailVerified !== true) return null;
    if (verified !== undefined && verified !== true) return null;
    if (typeof accountRef !== "string" || !ACCOUNT_REF.test(accountRef)) return null;
    // Full ISO timestamp with explicit zone only; date-only/timezone-less
    // expiries are ambiguous and refuse. Calendar fields are validated
    // component-wise: Date.parse rollover (Feb 30, 24:00) never extends
    // a binding.
    const m =
      typeof rawExpiry === "string" &&
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.exec(
        rawExpiry,
      );
    if (!m) return null;
    const [, yy, mo, dd, hh, mi, ss, zone] = m;
    if (!Number.isFinite(now)) return null;
    if (zone !== "Z") {
      const zm = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
      if (!zm || +zm[2] > 14 || +zm[3] > 59 || (+zm[2] === 14 && +zm[3] !== 0)) return null;
    }
    const probe = new Date(Date.UTC(+yy, +mo - 1, +dd));
    if (
      probe.getUTCFullYear() !== +yy ||
      probe.getUTCMonth() !== +mo - 1 ||
      probe.getUTCDate() !== +dd ||
      +hh > 23 ||
      +mi > 59 ||
      +(ss ?? 0) > 59
    )
      return null;
    const expiresAt = Date.parse(rawExpiry);
    // A binding is a session lease, not a perpetual credential:
    // far-future expiries (year 2999) refuse. Cap is a Dot-confirm
    // placeholder (31 days).
    if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + 31 * 864e5)
      return null;
    return freeze({
      status: "active",
      accountRef,
      verified: true,
      emailVerified: true,
      expiresAt,
      // Lease-local fence only (not a server epoch): identity switches
      // are detected by accountRef change, never by this number.
      epoch: 0,
    });
  } catch {
    return null;
  }
}

async function fetchJson(fetchFn, path) {
  // Identity body is exact JSON only: content-type required, bounded,
  // BOM/duplicate-key refused (parser differentials must not pick an
  // account). Oversize/malformed = no identity, never a partial read.
  try {
    const res = await fetchFn(path, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: { accept: "application/json" },
    });
    if (!res?.ok || res.redirected === true || !res.body) return null;
    const ct = res.headers?.get?.("content-type");
    if (typeof ct !== "string" || !/^application\/(json|[^;]*\+json)(;|$)/i.test(ct.trim())) {
      void res.body.cancel?.().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    const decoder = new globalThis.TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let size = 0,
      raw = "";
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 4096) return null;
        raw += decoder.decode(part.value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (hasDuplicateJsonKeys(raw)) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function fetchStudioConfig(fetchFn, loadFlag = loadWorkspaceMountFlag) {
  // Dot 55b8af63 (1): canonical private/no-store loader only; a cached
  // positive response must stay off, unlike a plain JSON body parse.
  const enabled = await loadFlag({ fetchFn }).catch(() => false);
  return enabled === true
    ? parseStudioConfig({ workspaceMountEnabled: true })
    : freeze({ enabled: false, reason: "flag_off", flags: freeze({}), account: null });
}

export async function fetchIdentity(fetchFn, now = Date.now()) {
  return parseAccountBinding(await fetchJson(fetchFn, JOIN_ENDPOINTS.identity), now);
}

// Canonical clients fence on identity-epoch shape {status:"active",
// epoch>=1, accountRef, expiresAt}; epoch 0 is the signed-out sentinel.
// The holder mints a new epoch only when the displayed binding changes.
// Dot HOLD #347 (second round): generation protection
// (unsavedDraftProject) is cleared only by a verified confirmed
// canonical first Save for the same current account/project/head.
// Unknown, error, unverified, stale, or detail-less events never
// clear it; genuinely newer edits stay guarded by
// readCanonicalDirty in the palette isDirty signal.
export function confirmedFirstSaveClearsDraftProtection({
  detail,
  unsavedDraftProject,
  currentProjectId,
  accountRef,
  head,
} = {}) {
  return (
    detail?.confirmed === true &&
    detail.firstSave === true &&
    typeof detail.projectId === "string" &&
    detail.projectId !== "" &&
    unsavedDraftProject === detail.projectId &&
    currentProjectId === detail.projectId &&
    typeof detail.accountRef === "string" &&
    detail.accountRef !== "" &&
    accountRef === detail.accountRef &&
    head?.projectId === detail.projectId &&
    head.revisionId === detail.revisionId &&
    head.draftVersion === detail.draftVersion &&
    head.accountRef === detail.accountRef
  );
}

export function createIdentityHolder(initial = null) {
  let epoch = 0;
  let current = null;
  let refreshSeq = 0; // older refresh landing last must not overwrite newer
  const apply = (identity) => {
    const snap = snapshotIdentity(identity);
    if (!snap) {
      if (current) epoch += 1; // signed-out is an epoch move, never reuse
      current = null;
      return null;
    }
    if (!current || current.accountRef !== snap.accountRef || current.expiresAt !== snap.expiresAt)
      epoch += 1;
    current = freeze({
      status: "active",
      epoch,
      accountRef: snap.accountRef,
      expiresAt: snap.expiresAt,
      verified: true,
    });
    return current;
  };
  const set = (identity) => {
    refreshSeq += 1;
    return apply(identity);
  };
  if (initial) set(initial);
  return freeze({
    get: () => (current && snapshotIdentity(current) ? current : null),
    set,
    clear: () => {
      refreshSeq += 1;
      current = null;
      epoch += 1;
    },
    async refresh(fetchFn) {
      const seq = ++refreshSeq;
      // Dot case 41: synchronously invalidate/hide prior identity before
      // await; never retain A while revalidating, clear() fences pending.
      if (current) epoch += 1;
      current = null;
      const identity = await fetchIdentity(fetchFn);
      if (seq !== refreshSeq) return current && snapshotIdentity(current) ? current : null;
      return apply(identity);
    },
  });
}

// Bound canonical transport: the ONLY fetch the canonical Save /
// Generate clients receive from the join. It stamps the account
// reference on every request and the mutation header on writes, so
// no caller can dispatch the legacy headerless shape. Same-origin
// cookie auth, no-store, redirects refused, no Authorization/token.
// Duplicate JSON keys are parser-differential smuggling (first-wins
// vs last-wins servers disagree); detect them at every object level.
// Input is already JSON.parse-valid, so this is a structural scan only.
function hasDuplicateJsonKeys(text) {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i++;
  };
  const str = () => {
    let out = "";
    i++; // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") {
        out += JSON.parse(
          text
            .slice(i, i + 6)
            .match(/^\\u[0-9a-fA-F]{4}|^\\./)[0]
            .padStart(2, "\\"),
        );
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
        i++; // colon
        if (value()) return true;
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++;
        return false; // }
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
        return false; // ]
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

export function createBoundCanonicalTransport({ fetchFn, identity } = {}) {
  return async (path, init = {}) => {
    const bound = snapshotIdentity(identity);
    if (!bound) throw new Error("canonical transport requires a bound identity");
    // Canonical routes only: /api/... same-origin, no traversal or
    // encoded separators, no protocol-relative/backslash/control smuggling.
    if (
      typeof path !== "string" ||
      !path.startsWith("/api/") ||
      path.includes("//") ||
      path.includes("\\") ||
      /[^\x21-\x7e]/.test(path) ||
      path.split("/").some((seg) => seg === ".." || seg === ".") ||
      /[?#;]/.test(path) ||
      path.includes("%") // any percent-encoding: downstream normalization must not reroute
    )
      throw new Error("canonical transport requires a canonical /api/ path");
    if (!init || typeof init !== "object" || Array.isArray(init))
      throw new Error("canonical transport init not allowed");
    for (const k of Object.keys(init))
      if (!["method", "headers", "body", "signal"].includes(k))
        throw new Error("canonical transport init key not allowed: " + k);
    // Snapshot init fields exactly once: getters cannot validate as
    // one request and dispatch as another (no spread re-read).
    const rawMethod = init.method;
    const rawHeaders = init.headers;
    const rawBody = init.body;
    const rawSignal = init.signal;
    if (rawMethod !== undefined && typeof rawMethod !== "string")
      throw new Error("canonical transport method not allowed");
    const method = String(rawMethod ?? "GET").toUpperCase();
    if (!["GET", "POST"].includes(method))
      throw new Error("canonical transport method not allowed");
    if (rawBody !== undefined && typeof rawBody !== "string")
      throw new Error("canonical transport body must be a JSON string");
    if (rawBody !== undefined) {
      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new Error("canonical transport body must be valid JSON");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("canonical transport body must be a JSON object");
      if (hasDuplicateJsonKeys(rawBody))
        throw new Error("canonical transport body has duplicate keys");
    }
    if (method === "GET" && rawBody !== undefined)
      throw new Error("canonical transport body not allowed on " + method);
    if (rawHeaders !== undefined && (rawHeaders === null || typeof rawHeaders !== "object"))
      throw new Error("canonical transport headers not allowed");
    // Strip stamped/auth/cookie and any caller x-liveward-* spoof first.
    const drop = new Set(["authorization", "cookie"]);
    const headers = {};
    const raw = rawHeaders ?? {};
    const entries =
      typeof raw.entries === "function" && !Array.isArray(raw)
        ? [...raw.entries()]
        : Array.isArray(raw)
          ? raw
          : Object.entries(raw);
    const seenNames = new Set();
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2)
        throw new Error("canonical transport header not allowed");
      const [k, v] = entry;
      // Duplicate normal header names are smuggling: refuse.
      // x-liveward-* duplicates keep the prior contract: first
      // legitimate UUID preserved, later spoofs stripped, one dispatch.
      if (
        typeof k === "string" &&
        !k.toLowerCase().startsWith("x-liveward-") &&
        seenNames.has(k.toLowerCase())
      )
        throw new Error("canonical transport header not allowed");
      if (
        typeof k === "string" &&
        ["__proto__", "constructor", "prototype"].includes(k.toLowerCase())
      )
        throw new Error("canonical transport header not allowed");
      // Dot 55b8af63 (4): preserve legitimate canonical operation /
      // quota-request UUIDs; strip every other x-liveward-* spoof.
      if (
        typeof k === "string" &&
        ["x-liveward-operation", "x-liveward-quota-request"].includes(k.toLowerCase()) &&
        typeof v === "string" &&
        UUID.test(v) &&
        !seenNames.has(k.toLowerCase())
      ) {
        seenNames.add(k.toLowerCase());
        headers[k] = v;
        continue;
      }
      if (
        typeof k !== "string" ||
        drop.has(k.toLowerCase()) ||
        k.toLowerCase().startsWith("x-liveward-")
      ) {
        if (typeof k === "string") seenNames.add(k.toLowerCase());
        continue;
      }
      if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) ||
        typeof v !== "string" ||
        /[^\x20-\x7e]/.test(v) ||
        seenNames.has(k.toLowerCase())
      )
        throw new Error("canonical transport header not allowed");
      seenNames.add(k.toLowerCase());
      headers[k] = v;
    }
    headers["X-Liveward-Account-Ref"] = bound.accountRef;
    {
      const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === "content-type");
      if (ctKey && !/^application\/(json|[^;\s]*\+json)(;|$)/i.test(headers[ctKey].trim()))
        throw new Error("canonical transport content-type not allowed");
    }
    if (method !== "GET") {
      headers["X-Liveward-Mutation"] = "1";
      const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === "content-type");
      if (ctKey && !/^application\/(json|[^;\s]*\+json)(;|$)/i.test(headers[ctKey].trim()))
        throw new Error("canonical transport content-type not allowed");
      if (rawBody !== undefined) {
        // A caller content-type cannot downgrade a JSON body to a
        // simple-request shape; only JSON types dispatch.
        if (ctKey && !/^application\/(json|[^;\s]*\+json)(;|$)/i.test(headers[ctKey].trim()))
          throw new Error("canonical transport content-type not allowed");
        if (!ctKey) headers["Content-Type"] = "application/json";
      }
    }
    if (
      rawSignal !== undefined &&
      (!rawSignal ||
        typeof rawSignal !== "object" ||
        typeof rawSignal.aborted !== "boolean" ||
        typeof rawSignal.addEventListener !== "function")
    )
      throw new Error("canonical transport signal not allowed");
    const dispatched = {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers,
    };
    if (rawBody !== undefined) dispatched.body = rawBody;
    if (rawSignal !== undefined) dispatched.signal = rawSignal;
    return fetchFn(path, dispatched);
  };
}

// --- 2. Quota fetch adapter consuming Kevin's interface -------------
// Kevin's canonical view (isCanonicalQuotaView) is the contract; this
// adapter only fetches GET /api/workspace/quota and maps the payload
// into that view + the frozen-copy presenter input. Malformed or
// partial payloads render unknown with no numbers. Identity switch
// clears the snapshot BEFORE any render (Kevin adapter decision,
// #219 comment 7934301962). Stop-waiting is presentation-only here:
// it never cancels or refunds a server request.
const resetSane = (v, canonical = false) => {
  // Daily reset: full ISO with zone, future, at most ~48h out, and a
  // real calendar time (24:00 / +99:99 rollover never renders known).
  const m =
    typeof v === "string" &&
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.exec(v);
  if (!m) return false;
  const [, yy, mo, dd, hh, mi, ss, zone] = m;
  const probe = new Date(Date.UTC(+yy, +mo - 1, +dd));
  if (
    probe.getUTCFullYear() !== +yy ||
    probe.getUTCMonth() !== +mo - 1 ||
    probe.getUTCDate() !== +dd ||
    +hh > 23 ||
    +mi > 59 ||
    +(ss ?? 0) > 59
  )
    return false;
  if (zone !== "Z") {
    const zm = /^[+-](\d{2}):?(\d{2})$/.exec(zone);
    if (!zm || +zm[1] > 14 || +zm[2] > 59 || (+zm[1] === 14 && +zm[2] !== 0)) return false;
  }
  const t = Date.parse(v);
  return Number.isFinite(t) && (canonical || (t > Date.now() && t <= Date.now() + 48 * 3600e3));
};
export function mapQuotaPayload(payload, { canonical = false } = {}) {
  try {
    if (!isObj(payload)) return null;
    const inner = isObj(payload.quota) ? payload.quota : null;
    const view = inner ?? payload;
    // Snapshot every field exactly once: getters cannot validate as
    // one quota and render as another (no spread re-read).
    const snap = {};
    for (const k of [
      "status",
      "known",
      "generateCap",
      "generateRemaining",
      "generationsRemaining",
      "refineCap",
      "refineRemaining",
      "refinementsRemaining",
      "sharedAttemptCap",
      "sharedAttemptsRemaining",
      "sharedRemaining",
      "sharedComputeExhausted",
      "inFlight",
      "guestGenerationEnabled",
      "resetAtUtc",
      "observedAtMs",
    ])
      snap[k] = view[k];
    // Any off-feature claim on wrapper or view refuses, any spelling.
    for (const src of inner ? [payload, view] : [view])
      for (const k of Object.keys(src)) if (isOffFeatureKey(k) && src[k] !== false) return null;
    // Wrapper fields conflicting with the inner view refuse, not mask
    // (aliases and caps included).
    if (inner)
      for (const k of Object.keys(snap)) if (k in payload && payload[k] !== snap[k]) return null;
    if (
      ("sharedComputeExhausted" in view && typeof snap.sharedComputeExhausted !== "boolean") ||
      ("inFlight" in view && typeof snap.inFlight !== "boolean")
    )
      return null;
    // Alias spellings are not the canonical view: any alias present refuses
    // (a partial/alias payload must not invent caps/guest=false as known).
    for (const alias of ["generationsRemaining", "refinementsRemaining", "sharedRemaining"])
      if (snap[alias] !== undefined) return null;
    const int = (v) => (Number.isInteger(v) ? v : null);
    const gen = int(snap.generateRemaining);
    const ref = int(snap.refineRemaining);
    const shared = int(snap.sharedAttemptsRemaining);
    if (gen === null || ref === null || shared === null) return null;
    // Already-canonical Kevin view: rebuild from the snapshot and
    // validate the rebuilt object, never the getter-bearing original.
    const candidate = {
      status: "known",
      known: true,
      generateCap: snap.generateCap,
      generateRemaining: gen,
      refineCap: snap.refineCap,
      refineRemaining: ref,
      sharedAttemptCap: 25,
      sharedAttemptsRemaining: shared,
      sharedComputeExhausted: snap.sharedComputeExhausted === true,
      inFlight: snap.inFlight === true,
      guestGenerationEnabled: false,
      resetAtUtc: typeof snap.resetAtUtc === "string" ? snap.resetAtUtc : "",
      observedAtMs: snap.observedAtMs,
    };
    // Only the exact canonical view is known: status/caps/flags/fresh
    // observation all required, nothing synthesized from a partial payload.
    if (
      snap.status !== "known" ||
      snap.known !== true ||
      !validPersonalAllowance(snap) ||
      snap.sharedAttemptCap !== 25 ||
      snap.guestGenerationEnabled !== false ||
      typeof snap.sharedComputeExhausted !== "boolean" ||
      typeof snap.inFlight !== "boolean" ||
      !Number.isSafeInteger(snap.observedAtMs) ||
      (!canonical &&
        (snap.observedAtMs > Date.now() + 5000 || Date.now() - snap.observedAtMs > 65_000))
    )
      return null;
    if (!resetSane(candidate.resetAtUtc, canonical)) return null;
    return isCanonicalQuotaView(candidate) ? freeze(candidate) : null;
  } catch {
    return null;
  }
}

export function presenterInputFromView(view) {
  if (!isCanonicalQuotaView(view))
    return freeze({ generations: null, refinements: null, sharedPool: "unknown" });
  return freeze({
    ...(sharedOnlyAllowance(view)
      ? { sharedOnly: true, sharedAttemptsRemaining: view.sharedAttemptsRemaining }
      : {}),
    generations: freeze({ remaining: view.generateRemaining }),
    refinements: freeze({ remaining: view.refineRemaining }),
    sharedPool:
      view.sharedAttemptsRemaining === 0 || view.sharedComputeExhausted ? "exhausted" : "available",
  });
}

export function createQuotaFetchAdapter({
  fetchFn,
  presentation,
  announce,
  clearAnnouncement = null,
  quotaClient = null,
  createAccountQuotaClient = null,
  getIdentity = null,
  isConfirmedSignedOut = null,
} = {}) {
  // Dot 55b8af63 (5): compose canonical quota client (account ref +
  // fresh quota-request header, verified view); raw GET is removed.
  let canonicalQuota = quotaClient;
  if (!canonicalQuota && typeof createAccountQuotaClient === "function") {
    try {
      canonicalQuota = createAccountQuotaClient({ fetchFn, getIdentity });
    } catch {
      canonicalQuota = null;
    }
  }
  let suspended = true;
  let localOperation = null;
  let epoch = 0;
  let refreshSeq = 0;
  const readCurrent = () => {
    if (suspended) return null;
    try {
      return mapQuotaPayload(canonicalQuota?.readView?.(), { canonical: true });
    } catch {
      return null;
    }
  };
  let lastAnnouncement = null;
  let lastAnnouncementRestated = false;
  // Dot 8119826445: a same-identity refresh of an already-known view
  // keeps the known copy on screen (no checking flicker); the final
  // render still replaces it, so failures are never masked. The key
  // is the verified account the known view was fetched for.
  let knownIdentityKey = null;
  const identityKey = () => {
    try {
      return snapshotIdentity(getIdentity?.())?.accountRef ?? null;
    } catch {
      return null;
    }
  };
  let quotaCopyVisible = false;
  let checkingPresentation = false;
  const clearAnnouncedQuota = (reset = false) => {
    let cleared = false;
    try {
      cleared = clearAnnouncement?.() === true;
    } catch {
      /* presentation only */
    }
    if (reset || cleared) {
      lastAnnouncement = null;
      lastAnnouncementRestated = false;
    }
  };
  const render = (outcome = null, { checking = false, presentFinal = null } = {}) => {
    // Presentation only: a settled signed-out answer must remain hidden even
    // when a later lifecycle invalidation or clearForOperation repaints quota.
    // Neither an absent lease by itself nor an unanswered check proves sign-out.
    if (isConfirmedSignedOut?.() === true && identityKey() === null) {
      outcome = { status: "sign_in_required" };
      checking = false;
      presentFinal = null;
    }
    checkingPresentation = checking;
    if (checking) clearAnnouncedQuota();
    // A11y residual: signed out, no new quota announcement is made
    // (below), so without clearing, the previous account's quota
    // copy stays in the live region as stale text. Clear quota-
    // origin copy only (a newer non-quota message survives) and
    // reset dedupe so sign-in re-announces the returning view.
    if (outcome?.status === "sign_in_required") clearAnnouncedQuota(true);
    const snapshot = outcome?.status === "sign_in_required" ? null : readCurrent();
    const presented = presentQuota(presenterInputFromView(snapshot));
    if (!lintQuotaCopy([presented.copy, presented.announcement]).ok)
      throw Error("stale quota copy rejected");
    quotaCopyVisible = false;
    try {
      const painted = presentation?.render(snapshot, outcome, {
        localActive: localOperation !== null,
        operationToken: localOperation,
        checking,
      });
      painted?.catch?.(() => {});
      const element = presentation?.element;
      const style = element?.ownerDocument?.defaultView?.getComputedStyle?.(element);
      // Do not hide the announcement if its separate visible source is absent,
      // hidden, or failed to paint. The production presenter is synchronous.
      quotaCopyVisible = Boolean(
        typeof presentation?.render === "function" &&
          !painted?.then &&
          element?.isConnected &&
          !element.hidden &&
          !element.closest?.("[hidden]") &&
          element.getClientRects?.().length &&
          (!style || !["hidden", "collapse"].includes(style.visibility)),
      );
    } catch {
      /* contained; announcement remains visible */
    }
    // A paired saved-view return owns its final announcement. Do not publish
    // bare quota first: the callback may combine with Saved or preserve a
    // newer unrelated message. Only a delivered result consumes the dedupe.
    if (!checking && typeof presentFinal === "function") {
      let delivered = false;
      try {
        delivered = presentFinal(freeze({ stale: false, presented, quotaCopyVisible })) === true;
      } catch {
        /* presentation only */
      }
      if (delivered) {
        lastAnnouncement = presented.announcement;
        lastAnnouncementRestated = quotaCopyVisible;
      }
    } else if (
      !checking &&
      outcome?.status !== "sign_in_required" &&
      presented.announcement &&
      (presented.announcement !== lastAnnouncement || quotaCopyVisible !== lastAnnouncementRestated)
    ) {
      // Neutral revalidation is visible but never announced; ordinary final
      // states dedupe. A visibility change is not a duplicate.
      lastAnnouncement = presented.announcement;
      lastAnnouncementRestated = quotaCopyVisible;
      try {
        announce?.(presented.announcement, {
          restated: quotaCopyVisible,
          quotaOrigin: true,
        })?.catch?.(() => {});
      } catch {
        /* contained */
      }
    }
    return presented;
  };
  return freeze({
    get snapshot() {
      return readCurrent();
    },
    async refresh({ presentFinal = null } = {}) {
      const myEpoch = epoch,
        mySeq = ++refreshSeq;
      const keyBefore = identityKey();
      // Keep-known only when the on-screen view is known AND belongs
      // to the identity still verified now; otherwise neutral
      // checking hides counts/reset before transport as before.
      const keepKnown =
        !suspended &&
        keyBefore !== null &&
        keyBefore === knownIdentityKey &&
        readCurrent() !== null;
      if (!keepKnown) {
        suspended = true;
        render(null, { checking: true });
      }
      let outcome = null;
      try {
        outcome = await canonicalQuota?.refresh?.();
      } catch {
        /* unavailable */
      }
      // Say why it went stale: a newer refresh (superseded) may be waited out once by the
      // caller; a signed-in session change (identity) never is.
      if (myEpoch !== epoch) return freeze({ stale: true, reason: "identity" });
      if (mySeq !== refreshSeq) return freeze({ stale: true, reason: "superseded" });
      if (keepKnown && identityKey() !== keyBefore) {
        // Account changed mid-refresh without an identity switch:
        // never leave the previous account's counts on screen.
        knownIdentityKey = null;
        suspended = true;
        try {
          canonicalQuota?.clear?.();
        } catch {
          /* still suspended */
        }
        render({ status: "session_changed" });
        return freeze({ stale: true, reason: "identity" });
      }
      suspended = outcome?.status !== "updated";
      const known = readCurrent() !== null;
      knownIdentityKey = known ? identityKey() : null;
      const presented = render(outcome, { presentFinal });
      return freeze({ stale: false, known, presented, quotaCopyVisible });
    },
    identitySwitch({ checking = false } = {}) {
      knownIdentityKey = null;
      clearAnnouncedQuota(true);
      suspended = true;
      localOperation = null;
      epoch += 1;
      refreshSeq += 1;
      try {
        canonicalQuota?.clear?.();
      } catch {
        /* still suspended */
      }
      return checking ? render(null, { checking: true }) : render({ status: "session_changed" });
    },
    clearForOperation() {
      knownIdentityKey = null;
      suspended = true;
      refreshSeq += 1;
      try {
        canonicalQuota?.clear?.();
      } catch {
        /* still suspended */
      }
      return render();
    },
    beginOperation() {
      knownIdentityKey = null;
      suspended = true;
      refreshSeq += 1;
      localOperation = Symbol();
      try {
        canonicalQuota?.clear?.();
      } catch {
        /* still suspended */
      }
      render({ status: "local_busy" });
      return localOperation;
    },
    endOperation(token) {
      if (token !== localOperation) return false;
      localOperation = null;
      render();
      return true;
    },
    // Presentation settlement only. A later real outcome or local operation
    // already replaced checking; it must not be overwritten by cleanup.
    settleChecking() {
      if (!checkingPresentation) return false;
      render({ status: "unknown" });
      return true;
    },
    renderOutcome: (outcome) => render(outcome),
  });
}

// --- 3. Generation via the canonical account-generation client ----
// Dot NO-GO fix: no hand-rolled POST (it omitted mutation/account/
// operation fields). The join only constructs the canonical client
// (composition #213 createAccountGenerationClient) over the bound
// transport and applies its completed result behind the lease fence.
// Without the canonical factory/client, generation blocks closed and
// dispatches nothing — there is no legacy fallback.
export function createGenerationDispatch() {
  return async () => {
    throw new Error("canonical generation client required; hand-rolled dispatch removed");
  };
}

// Mounted path: the owner comes only from a previously verified exact reopen,
// never from a click-time account stamp. The caller's fingerprint covers
// full input and editor state, including local-image masking/restore.
export function createMountedBoundGeneration({
  fetchFn,
  getIdentity,
  getOwner,
  seam,
  onBegin = () => {},
  onEnd = () => {},
  revalidate = null,
  confirmBeforeSend = null,
  onDispatch = null,
  // #69: resolves true only while the server's section editing signal is
  // on. Then Create asks for a section-based site, so it stays editable,
  // unless the idea asks for a form: sections have none (form-request.mjs).
  structuredGeneration = null,
}) {
  let active = false,
    displayed = null,
    port = null;
  const same = (a, b) =>
    !!a &&
    !!b &&
    a.accountRef === b.accountRef &&
    a.epoch === b.epoch &&
    a.expiresAt === b.expiresAt;
  const getSnapshot = () => {
    try {
      return displayed &&
        port?.isCurrent() === true &&
        same(displayed.identity, getOwner()) &&
        same(displayed.identity, getIdentity())
        ? displayed
        : null;
    } catch {
      return null;
    }
  };
  const client = createBoundEditorGenerationClient({
    fetchFn,
    getIdentity,
    getEditorSnapshot: getSnapshot,
    onDispatch,
  });
  return freeze({
    stopWaiting: () => client.stopWaiting(),
    // references: checked inspiration evidence for this one generation (#229).
    async submit(kind, { references = [], libraryFeatures = [] } = {}) {
      if (active) return freeze({ status: "local_busy" });
      if (!["generate", "refine"].includes(kind))
        return freeze({ status: "blocked", reason: "invalid_kind" });
      const owner = getOwner();
      if (!same(owner, getIdentity()))
        return freeze({ status: "blocked", reason: "editor_owner_unverified" });
      // Refine preflight (editor-owned): empty instruction, candidate or
      // HTML edits pending, no open website, and the 48,000-char outbound
      // cap each refuse here with their own reason, before dispatch.
      // Without it they collapsed into editor_changed and the wrapper
      // told the person to press Create again (founder report, Dec 31).
      if (kind === "refine" && typeof seam?.refinePreflight === "function") {
        let preflight = null;
        try {
          preflight = seam.refinePreflight();
        } catch {
          // A broken preflight fails closed: never dispatch unmeasured.
          return freeze({ status: "blocked", reason: "editor_changed" });
        }
        if (preflight && preflight.ok !== true)
          return freeze({
            status: "blocked",
            reason: typeof preflight.reason === "string" ? preflight.reason : "editor_changed",
            ...(typeof preflight.outboundLength === "number"
              ? { outboundLength: preflight.outboundLength }
              : {}),
          });
      }
      let structured = false;
      if (
        kind === "generate" &&
        !libraryFeatures.length &&
        typeof structuredGeneration === "function"
      ) {
        try {
          structured = (await structuredGeneration()) === true;
        } catch {
          structured = false;
        }
        if (active) return freeze({ status: "local_busy" });
        if (!same(owner, getIdentity()) || getOwner() !== owner)
          return freeze({ status: "blocked", reason: "editor_owner_unverified" });
      }
      try {
        port = seam?.captureCanonicalGeneration?.(kind);
        if (asksForForm(port?.input?.prompt)) structured = false;
        displayed = port
          ? createAccountEditorSnapshot(owner, {
              ...port.input,
              ...(references.length ? { references } : {}),
              ...(kind === "generate" && libraryFeatures.length ? { libraryFeatures } : {}),
              ...(structured ? { structured: true } : {}),
            })
          : null;
      } catch {
        displayed = null;
      }
      if (!getSnapshot()) return freeze({ status: "blocked", reason: "editor_changed" });
      const captured = displayed,
        receiver = port;
      active = true;
      let result,
        operationToken,
        applied = false;
      try {
        // Confirm the session immediately before anything is sent. Unconfirmed, nothing is
        // dispatched and nothing is charged.
        if (typeof confirmBeforeSend === "function") {
          let confirmed = false;
          try {
            confirmed = (await confirmBeforeSend(captured.identity)) === true;
          } catch {
            confirmed = false;
          }
          if (!confirmed) return freeze({ status: "blocked", reason: "unverified" });
          if (getSnapshot() !== captured)
            return freeze({ status: "blocked", reason: "editor_changed" });
        }
        operationToken = onBegin();
        result = await client.submit(captured);
        if (result.status !== "completed") return result;
        // The wait can be minutes. Before applying, read the account binding again, uncached:
        // an unreadable, signed-out, different or expired session refuses. This is in addition
        // to the epoch, lease and canApply checks below, never instead of them.
        if (typeof revalidate === "function") {
          let confirmed = false;
          try {
            confirmed = (await revalidate(captured.identity)) === true;
          } catch {
            confirmed = false;
          }
          if (!confirmed) return freeze({ status: "stale", reason: "session_not_confirmed" });
        }
        const canApply = () => getSnapshot() === captured && result.canApply?.() === true;
        if (!canApply() || receiver.receive(result.html, canApply) !== true)
          return freeze({ status: "stale", reason: "editor_changed" });
        applied = true;
        // The page the editor now holds keeps its sections for its first Save.
        if (result.revision) rememberGeneratedSections(result.html, result.revision);
        return freeze({ status: "ok" });
      } catch {
        return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
      } finally {
        active = false;
        onEnd(result, operationToken, applied);
      }
    },
  });
}

export function createCanonicalGeneration({
  fetchFn,
  identity,
  createAccountGenerationClient = null,
  generationClient = null,
  getIdentity = null,
  seam = null,
  onApply = null,
} = {}) {
  let client = generationClient;
  // Lazy: sign-in after bootstrap must construct (identity may be null at
  // bootstrap); the factory always receives the LIVE identity getter.
  const ensureClient = () => {
    if (client || typeof createAccountGenerationClient !== "function") return client;
    try {
      client = createAccountGenerationClient({
        // Canonical transport directly: bound wrapper stripped the
        // legitimate X-Liveward-Operation UUID (Dot blocker 4).
        fetchFn,
        getIdentity: getIdentity ?? (() => identity),
        captureEditor: () => {
          const l = seam?.lease?.() ?? null;
          return {
            html: seam?.getHtml?.() ?? l?.html ?? "",
            projectId: l?.projectId ?? null,
            draftRevision: l?.draftRevision ?? null,
            operationSeq: l?.operationSeq ?? null,
          };
        },
        isEditorCurrent: (capture) => {
          try {
            const now = seam?.lease?.();
            return (
              !!now &&
              now.html === capture?.html &&
              now.projectId === capture?.projectId &&
              (now.draftRevision ?? null) === capture?.draftRevision &&
              (now.operationSeq ?? null) === capture?.operationSeq
            );
          } catch {
            return false;
          }
        },
      });
    } catch {
      client = null;
    }
    return client;
  };
  if (identity) ensureClient();
  let inFlight = false;
  // Live identity (holder) wins over the bootstrap snapshot: sign-in
  // after bootstrap works, and a switch mid-flight never applies.
  const currentRef = () => {
    try {
      return snapshotIdentity(getIdentity ? getIdentity() : identity)?.accountRef ?? null;
    } catch {
      return null;
    }
  };
  let submitRef = null;
  let displayedHtmlOwner = null; // {ref, html} provenance, never re-stamp
  const identityOk = () => submitRef !== null && currentRef() === submitRef;
  return freeze({
    get available() {
      return !!client || typeof createAccountGenerationClient === "function";
    },
    stopWaiting() {
      try {
        return ensureClient()?.stopWaiting?.() === true;
      } catch {
        return false;
      }
    },
    async submit(kind, payload, fence) {
      if (kind !== "generate" && kind !== "refine")
        return freeze({ status: "blocked", reason: "invalid_kind" });
      if (inFlight) return freeze({ status: "blocked", reason: "generation_in_flight" });
      submitRef = currentRef();
      if (!identityOk()) return freeze({ status: "blocked", reason: "unverified" });
      // Case 41/42/43: retained A editor HTML must never dispatch under B.
      if (kind === "refine" && typeof payload?.html === "string") {
        if (
          displayedHtmlOwner &&
          displayedHtmlOwner.html === payload.html &&
          displayedHtmlOwner.ref !== submitRef
        )
          return freeze({ status: "blocked", reason: "editor_changed" });
        if (!displayedHtmlOwner || displayedHtmlOwner.html !== payload.html)
          displayedHtmlOwner = { ref: submitRef, html: payload.html };
      }
      inFlight = true;
      try {
        return await submitInner(kind, payload, fence);
      } finally {
        inFlight = false;
      }
    },
  });
  async function submitInner(kind, payload, fence) {
    if (!identityOk()) return freeze({ status: "blocked", reason: "unverified" });
    ensureClient();
    if (!client) return freeze({ status: "blocked", reason: "canonical_client_missing" });
    // Dot 55b8af63 (3): exact canonical signature
    // submit({kind,prompt,html?}, options); brief/instruction map to prompt.
    let submitFn = null;
    try {
      submitFn = client.submit;
    } catch {
      submitFn = null;
    }
    if (typeof submitFn !== "function")
      return freeze({ status: "blocked", reason: "canonical_client_missing" });
    const prompt =
      kind === "refine"
        ? (payload?.instruction ?? payload?.prompt)
        : (payload?.brief ?? payload?.prompt);
    const input = {
      kind,
      prompt,
      ...(kind === "refine" ? { html: payload?.html } : {}),
      ...(payload?.model !== undefined ? { model: payload.model } : {}),
      ...(payload?.references !== undefined ? { references: payload.references } : {}),
      ...(payload?.libraryFeatures !== undefined
        ? { libraryFeatures: payload.libraryFeatures }
        : {}),
    };
    let result;
    try {
      result = await submitFn.call(client, input, {});
    } catch {
      return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
    }
    // Post-await identity recheck: revoked/expired/switched never applies.
    if (!identityOk()) return freeze({ status: "stale", reason: "identity_changed" });
    try {
      // Snapshot result fields exactly once (getter TOCTOU cannot
      // validate as completed and settle as limit, or swap html).
      const rStatus = result?.status;
      const rCopy = result?.copy;
      const rLimitedBy = result?.limitedBy;
      const rReason = result?.reason;
      const rCanApply = result?.canApply;
      const copy = typeof rCopy === "string" && lintQuotaCopy(rCopy).ok ? rCopy : undefined;
      if (rStatus === "limit" || rStatus === "limited") {
        const reason = typeof rReason === "string" ? rReason : rLimitedBy;
        return freeze({
          status: "limit",
          limitedBy: String(reason).startsWith("shared") ? "shared" : "personal",
          reason,
          copy,
        });
      }
      const rawHtml = result?.html;
      const html = typeof rawHtml === "string" ? rawHtml : null;
      if (rStatus !== "completed" || !html)
        return freeze({
          status: ["blocked", "stale", "unknown"].includes(rStatus) ? rStatus : "unknown",
          reason:
            typeof rReason === "string" && /^[a-z0-9_:-]{1,80}$/i.test(rReason)
              ? rReason
              : "outcome_unconfirmed",
          copy,
        });
      if (html.length > JOIN_HTML_MAX)
        return freeze({ status: "blocked", reason: "html_too_large" });
      // Double fence, both required: canonical canApply === true AND
      // lease fence canApply === true, fail-closed on throw/missing.
      let canApply = false;
      try {
        canApply = typeof rCanApply === "function" && rCanApply.call(result) === true;
      } catch {
        canApply = false;
      }
      if (!canApply) return freeze({ status: "stale", reason: "can_apply_false" });
      let leaseOk = false;
      try {
        leaseOk = !!fence && typeof fence.canApply === "function" && fence.canApply() === true;
      } catch {
        leaseOk = false;
      }
      if (!leaseOk) return freeze({ status: "stale", reason: "lease_moved" });
      if (!identityOk()) return freeze({ status: "stale", reason: "identity_changed" });
      // The draft was applied; a throwing announce/refresh seam
      // after apply must not report unknown (retry would re-debit).
      try {
        onApply?.(html, freeze({ kind }));
      } catch {
        /* applied */
      }
      return freeze({ status: "ok", html });
    } catch {
      return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
    }
  }
}

// canApply lease fence over the app seam: the draft, project, and
// operation counter must be exactly as captured at submit time.
export function leaseFence(seam) {
  let lease = null;
  try {
    lease = seam.lease();
  } catch {
    lease = null;
  }
  const snap = (l) => {
    try {
      if (!l || typeof l !== "object") return null;
      const projectId = l.projectId,
        draftRevision = l.draftRevision,
        operationSeq = l.operationSeq,
        html = l.html;
      return typeof projectId === "string" &&
        projectId.length > 0 &&
        Number.isSafeInteger(draftRevision) &&
        draftRevision >= 0 &&
        Number.isSafeInteger(operationSeq) &&
        operationSeq >= 0 &&
        typeof html === "string"
        ? freeze({ projectId, draftRevision, operationSeq, html })
        : null;
    } catch {
      return null;
    }
  };
  const captured = snap(lease);
  return freeze({
    lease: captured,
    canApply: () => {
      try {
        if (!captured) return false;
        const now = snap(seam.lease());
        return (
          !!now &&
          now.projectId === captured.projectId &&
          now.draftRevision === captured.draftRevision &&
          now.operationSeq === captured.operationSeq &&
          now.html === captured.html
        );
      } catch {
        return false;
      }
    },
  });
}

// --- 4. Save through the bound canonical adapter -------------------
// Dot NO-GO fix: Save/Check go through the canonical bound client
// (journal + receipt + hash confirm inside it), constructed over the
// bound transport so account-ref + mutation headers are always sent.
// The join never hand-rolls the legacy {baseRevision,seq,
// idempotencyKey} body and never treats a bare 200 as Saved.
// Mapping: confirmed -> Saved (exact revisionId+draftVersion only);
// newer_revision -> conflict, never Saved, reopen before saving;
// outcome_unconfirmed/pending -> "Check save status", no resend;
// conflict/storage/session -> not saved, dispatch blocked as mapped.
// A legacy integer baseRevision cannot be synthesized into a UUID
// head: without baseRevisionId+draftVersion, save blocks closed.
export const receiptCheckStub = async () => null; // superseded by canonical check()

export function createJoinedSaver({
  fetchFn,
  identity,
  getIdentity = null,
  canonicalClient = null,
  createCanonicalSaveClient = null,
} = {}) {
  let client = canonicalClient;
  // Lazy + live identity: sign-in after bootstrap constructs, and the
  // factory never captures the stale bootstrap snapshot.
  const ensureClient = () => {
    if (client || typeof createCanonicalSaveClient !== "function") return client;
    try {
      client = createCanonicalSaveClient({
        fetchFn,
        getIdentity: getIdentity ?? (() => identity),
      });
    } catch {
      client = null;
    }
    return client;
  };
  if (identity) ensureClient();
  // Per-project latch state: unknown/conflict/head never leak across
  // projects. label/lastProjectId keep the single-label UI contract.
  const projects = new Map(); // id -> {unknown, conflict, baseRevisionId, draftVersion}
  const inFlight = new Set(); // projectIds with save/check dispatched
  let identityGen = 0; // bumped by identitySwitch: held settles discard
  let label = SAVE_LABELS.notSavedYet;
  let lastProjectId = null;
  const currentRef = () => {
    try {
      return snapshotIdentity(getIdentity ? getIdentity() : identity)?.accountRef ?? null;
    } catch {
      return null;
    }
  };
  const identityOk = (ref = currentRef()) => ref !== null && currentRef() === ref;
  const st = (id) => {
    if (!projects.has(id))
      projects.set(id, {
        unknown: false,
        conflict: false,
        baseRevisionId: null,
        draftVersion: null,
        label: SAVE_LABELS.notSavedYet,
      });
    return projects.get(id);
  };
  const anyUnknown = () => [...projects.values()].some((v) => v.unknown);
  const anyConflict = () => [...projects.values()].some((v) => v.conflict);

  // Exact receipt fence, fail-closed: confirmed only at base+1 with a
  // fresh uuid != base; newer only uuid != base and version > head;
  // malformed anything -> Check + unknown latched (never clears it).
  const settle = (result, ctx) => {
    const p = st(ctx.projectId);
    try {
      const rawStatus = result?.status;
      const status = rawStatus ?? (result?.kind === "saved" ? "confirmed" : result?.kind);
      const revisionId = result?.revisionId;
      const draftVersion = result?.draftVersion;
      const resultProjectId = result?.projectId;
      if (resultProjectId !== undefined && resultProjectId !== ctx.projectId)
        throw new Error("receipt project mismatch");
      const resultAction = result?.action;
      const resultReason = result?.reason;
      // Adapter-blocked (stale_head/no_client/flag_off/...) and terminal
      // canonical statuses are NOT unknown receipts: surface blocked,
      // never latch check_first deadlock. A pre-existing unknown latch
      // (check path) is preserved, not cleared, by a blocked check.
      const TERMINAL = [
        "storage_unavailable",
        "local_only",
        "busy",
        "not_found",
        "capacity",
        "unsupported_revision",
        "disabled",
        "invalid",
        "stale_history",
        "session_changed",
        "session_ended",
      ];
      if (
        (resultAction === "blocked" &&
          typeof resultReason === "string" &&
          /^[a-z0-9_]{1,60}$/.test(resultReason)) ||
        TERMINAL.includes(status)
      ) {
        const reason = resultAction === "blocked" ? resultReason : status;
        if (reason === "reopen_first") p.conflict = true;
        if (reason === "unknown_receipt_pending") p.unknown = true;
        if (!p.unknown) p.pendingCtx = null;
        label = p.unknown
          ? SAVE_LABELS.unknown
          : p.conflict
            ? SAVE_LABELS.conflict
            : SAVE_LABELS.unsaved;
        p.label = label;
        return freeze({ action: "blocked", reason, label, saveUnknown: p.unknown });
      }
      if (
        status === "not_saved" &&
        (revisionId === undefined || revisionId === null) &&
        (draftVersion === undefined || draftVersion === null)
      ) {
        p.pendingCtx = null;
        // Exact not_saved only: retry allowed, nothing resent here.
        p.unknown = false;
        label = p.conflict ? SAVE_LABELS.conflict : SAVE_LABELS.unsaved;
        p.label = label;
        return freeze({
          action: "retry_allowed",
          reason: "receipt_not_saved",
          label,
          saveUnknown: false,
        });
      }
      // Durable check after reload: dispatched base is in the canonical
      // journal, not this tab (ctx.draftVersion null). A valid fresh
      // receipt still settles, fenced by the known-head guard below.
      const durableCtx = !Number.isSafeInteger(ctx.draftVersion);
      if (status === "no_pending_operation" && !p.unknown) {
        // Durable journal empty after reload: nothing to check, and
        // Save must not be latched unknown by an empty journal.
        p.pendingCtx = null;
        label = p.label;
        return freeze({
          action: "none",
          reason: "no_pending_operation",
          label,
          saveUnknown: false,
        });
      }
      const freshId =
        (durableCtx || ctx.draftVersion >= 0) &&
        typeof revisionId === "string" &&
        UUID.test(revisionId) &&
        revisionId !== ctx.baseRevisionId;
      // A receipt settling below an already-reopened newer head is
      // stale: it must never regress the head or paint Saved.
      if (
        ((status === "confirmed" &&
          freshId &&
          (durableCtx
            ? Number.isSafeInteger(draftVersion) && draftVersion > 0
            : draftVersion === ctx.draftVersion + 1)) ||
          (status === "newer_revision" &&
            freshId &&
            Number.isSafeInteger(draftVersion) &&
            (durableCtx ? draftVersion > 0 : draftVersion > ctx.draftVersion))) &&
        p.draftVersion !== null &&
        Number.isSafeInteger(draftVersion) &&
        (draftVersion < p.draftVersion ||
          (draftVersion === p.draftVersion && revisionId !== p.baseRevisionId))
      ) {
        label = SAVE_LABELS.conflict;
        p.label = label;
        p.unknown = false;
        p.conflict = true;
        p.pendingCtx = null;
        return freeze({
          action: "conflict",
          reason: "stale_receipt",
          revisionId,
          draftVersion,
          label,
          saveUnknown: false,
        });
      }
      if (
        status === "confirmed" &&
        freshId &&
        Number.isSafeInteger(draftVersion) &&
        (durableCtx ? draftVersion > 0 : draftVersion === ctx.draftVersion + 1)
      ) {
        label = SAVE_LABELS.saved;
        p.label = label;
        p.unknown = false;
        p.conflict = false;
        p.pendingCtx = null;
        p.baseRevisionId = revisionId;
        p.draftVersion = draftVersion;
        return freeze({ action: "saved", revisionId, draftVersion, label, saveUnknown: p.unknown });
      }
      if (
        status === "newer_revision" &&
        freshId &&
        Number.isSafeInteger(draftVersion) &&
        (durableCtx ? draftVersion > 0 : draftVersion > ctx.draftVersion)
      ) {
        label = SAVE_LABELS.conflict;
        p.label = label;
        p.unknown = false;
        p.conflict = true;
        p.pendingCtx = null;
        return freeze({
          action: "conflict",
          reason: "newer_revision",
          revisionId,
          draftVersion,
          label,
          saveUnknown: p.unknown,
        });
      }
      if (status === "conflict") {
        label = SAVE_LABELS.conflict;
        p.label = label;
        p.conflict = true; // receipt resolved as conflict: reopen remedy
        p.unknown = false;
        p.pendingCtx = null;
        return freeze({ action: "conflict", reason: "conflict", label, saveUnknown: p.unknown });
      }
      label = SAVE_LABELS.unknown;
      p.label = label;
      p.unknown = true;
      return freeze({
        action: "unknown",
        reason: typeof status === "string" ? status : "outcome_unconfirmed",
        label,
        saveUnknown: true,
      });
    } catch {
      label = SAVE_LABELS.unknown;
      p.label = label;
      p.unknown = true;
      return freeze({ action: "unknown", reason: "outcome_unconfirmed", label, saveUnknown: true });
    }
  };
  const latchUnknown = (projectId, reason) => {
    const p = st(projectId);
    p.unknown = true;
    label = SAVE_LABELS.unknown;
    p.label = label;
    return freeze({ action: "unknown", reason, label, saveUnknown: true });
  };

  return freeze({
    get available() {
      return !!client || typeof createCanonicalSaveClient === "function";
    },
    // Identity switch: old account unknown/conflict/head/label never
    // deadlock or paint under the new account (bootstrap wires this).
    identitySwitch() {
      identityGen += 1;
      projects.clear();
      label = SAVE_LABELS.notSavedYet;
      lastProjectId = null;
    },
    state: (projectId = lastProjectId) => {
      const p = projectId ? projects.get(projectId) : null;
      return freeze({
        label: p ? p.label : label,
        saveUnknown: p ? p.unknown : anyUnknown(),
        conflict: p ? p.conflict : anyConflict(),
        projectId: projectId ?? null,
      });
    },
    // Reopen remedy for conflict (never clears a latched unknown:
    // that still requires exact Check settlement first).
    noteReopened(projectId, head = {}) {
      try {
        const { baseRevisionId = null, draftVersion } = head ?? {};
        const headOk =
          typeof projectId === "string" &&
          UUID.test(projectId) &&
          Number.isSafeInteger(draftVersion) &&
          draftVersion >= 0 &&
          draftVersion < Number.MAX_SAFE_INTEGER &&
          ((draftVersion === 0 && baseRevisionId === null) ||
            (draftVersion > 0 && typeof baseRevisionId === "string" && UUID.test(baseRevisionId)));
        if (!headOk) return freeze({ action: "blocked", reason: "invalid_head" });
        if (inFlight.has(projectId)) return freeze({ action: "blocked", reason: "save_in_flight" });
        const p = st(projectId);
        // Reopen never regresses a known head: a stale reopened base
        // would re-dispatch over a confirmed newer revision.
        if (p.draftVersion !== null && draftVersion < p.draftVersion)
          return freeze({ action: "blocked", reason: "stale_head" });
        if (
          p.draftVersion !== null &&
          draftVersion === p.draftVersion &&
          baseRevisionId !== p.baseRevisionId
        )
          return freeze({ action: "blocked", reason: "stale_head" });
        p.conflict = false;
        p.fence = { baseRevisionId, draftVersion };
        p.baseRevisionId = baseRevisionId;
        p.draftVersion = draftVersion;
        if (!p.unknown) {
          p.label = SAVE_LABELS.notSavedYet;
          if (lastProjectId === projectId) label = p.label;
        }
        return freeze({ action: "reopened", saveUnknown: p.unknown, conflict: false });
      } catch {
        return freeze({ action: "blocked", reason: "invalid_head" });
      }
    },
    label: () => label,
    async save({ projectId, baseRevisionId = null, draftVersion, html } = {}) {
      const gen = identityGen;
      const known = typeof projectId === "string" ? projects.get(projectId) : null;
      const ownerRef = currentRef();
      if (!identityOk(ownerRef))
        return freeze({
          action: "blocked",
          reason: "unverified",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      ensureClient();
      let saveFn = null;
      try {
        saveFn = client?.save;
      } catch {
        saveFn = null;
      }
      if (typeof saveFn !== "function")
        return freeze({
          action: "blocked",
          reason: "canonical_client_missing",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      const headOk =
        typeof projectId === "string" &&
        UUID.test(projectId) &&
        Number.isSafeInteger(draftVersion) &&
        draftVersion >= 0 &&
        draftVersion < Number.MAX_SAFE_INTEGER &&
        ((draftVersion === 0 && baseRevisionId === null) ||
          (draftVersion > 0 && typeof baseRevisionId === "string" && UUID.test(baseRevisionId))) &&
        typeof html === "string" &&
        html.trim().length > 0;
      if (!headOk)
        return freeze({
          action: "blocked",
          reason: "invalid_head",
          label,
          saveUnknown: known?.unknown ?? anyUnknown(),
        });
      if (html.length > JOIN_HTML_MAX)
        return freeze({
          action: "blocked",
          reason: "html_too_large",
          label,
          saveUnknown: known?.unknown ?? false,
        });
      const p = st(projectId);
      if (inFlight.has(projectId))
        return freeze({
          action: "blocked",
          reason: "save_in_flight",
          label,
          saveUnknown: p.unknown,
        });
      if (p.unknown)
        return freeze({
          action: "blocked",
          reason: "check_first",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      if (p.conflict)
        return freeze({
          action: "blocked",
          reason: "reopen_first",
          label: SAVE_LABELS.conflict,
          saveUnknown: p.unknown,
        });
      if (
        p.fence &&
        (p.fence.baseRevisionId !== baseRevisionId || p.fence.draftVersion !== draftVersion)
      )
        return freeze({ action: "blocked", reason: "stale_head", label, saveUnknown: p.unknown });
      // Once a head is known (confirmed/reopened/dispatched), only
      // that exact base may dispatch; replaying an older base blocks.
      if (
        p.draftVersion !== null &&
        (p.baseRevisionId !== baseRevisionId || p.draftVersion !== draftVersion)
      )
        return freeze({ action: "blocked", reason: "stale_head", label, saveUnknown: p.unknown });
      p.fence = null;
      // Single-flight latch set synchronously before any await.
      inFlight.add(projectId);
      lastProjectId = projectId;
      p.baseRevisionId = baseRevisionId;
      p.draftVersion = draftVersion;
      // Pin the dispatched base: noteReopened while unknown must not
      // move the receipt-check context to the reopened head.
      p.pendingCtx = { baseRevisionId, draftVersion };
      p.ownerRef = ownerRef;
      let result;
      try {
        result = await saveFn.call(client, { projectId, baseRevisionId, draftVersion, html });
      } catch {
        result = null;
      } finally {
        inFlight.delete(projectId);
      }
      // Explicit switch cleared this account's state: held settle
      // discards whole, never relatches/paints under the new account.
      if (gen !== identityGen)
        return freeze({ action: "blocked", reason: "identity_changed", label, saveUnknown: false });
      // Post-await identity recheck before painting Saved/conflict.
      if (!identityOk(ownerRef)) return latchUnknown(projectId, "identity_changed");
      return settle(result, { projectId, baseRevisionId, draftVersion });
    },
    async check(projectId = lastProjectId) {
      const gen = identityGen;
      if (projectId != null && !(typeof projectId === "string" && UUID.test(projectId)))
        return freeze({
          action: "blocked",
          reason: "invalid",
          label: anyUnknown() ? SAVE_LABELS.unknown : label,
          saveUnknown: anyUnknown(),
        });
      ensureClient();
      let earlyCheckFn = null;
      try {
        earlyCheckFn = client?.check;
      } catch {
        earlyCheckFn = null;
      }
      // Bound to the latched project + its exact dispatched base.
      if (!projectId || !projects.get(projectId)?.unknown) {
        // Dot: Check addresses the selected original durable journal
        // receipt even after reload (no transient latch in this tab).
        if (projectId && typeof earlyCheckFn === "function" && !anyUnknown()) {
          // fall through to canonical check below
        } else if (anyUnknown())
          return freeze({
            action: "blocked",
            reason: "cross_project_check",
            label: SAVE_LABELS.unknown,
            saveUnknown: true,
          });
        else if (projectId)
          return freeze({
            action: "blocked",
            reason: "canonical_client_missing",
            label,
            saveUnknown: false,
          });
        else return freeze({ action: "none", label, saveUnknown: false });
      }
      const p = st(projectId);
      const ownerRef = p.ownerRef ?? currentRef();
      // Pin durable-check owner before dispatch: a switch mid-check must
      // not let the next check dispatch A's journal under B.
      if (!p.ownerRef && ownerRef) p.ownerRef = ownerRef;
      if (!identityOk(ownerRef))
        return freeze({
          action: "unknown",
          reason: "unverified",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      ensureClient();
      let checkFn = null;
      try {
        checkFn = client?.check;
      } catch {
        checkFn = null;
      }
      if (typeof checkFn !== "function")
        return freeze({
          action: "blocked",
          reason: "canonical_client_missing",
          label: p.unknown ? SAVE_LABELS.unknown : label,
          saveUnknown: p.unknown,
        });
      if (inFlight.has(projectId))
        return freeze({
          action: "blocked",
          reason: "save_in_flight",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
      inFlight.add(projectId);
      lastProjectId = projectId;
      const ctx = {
        projectId,
        baseRevisionId: p.pendingCtx?.baseRevisionId ?? p.baseRevisionId,
        draftVersion: p.pendingCtx?.draftVersion ?? p.draftVersion,
      };
      let result;
      try {
        result = await checkFn.call(client, projectId);
      } catch {
        result = null;
      } finally {
        inFlight.delete(projectId);
      }
      if (gen !== identityGen)
        return freeze({ action: "blocked", reason: "identity_changed", label, saveUnknown: false });
      if (!identityOk(ownerRef)) return latchUnknown(projectId, "identity_changed");
      // not_recorded/no_pending/malformed newer never clear unknown;
      // only exact confirmed (base+1) or valid newer settle it.
      return settle(result, ctx);
    },
  });
}

// --- 5. Single live region ------------------------------------------
// Joined mode has exactly one announcer: #joinLiveRegion. Every other
// aria-live / role=status|alert|log in the page is demoted (text and
// layout untouched) so screen readers hear one queue, not fifteen.
// Exception: the landing Create status and clarify/inspire dialog errors
// are written only as textContent by lw-landing.mjs and are never routed
// through #joinLiveRegion, so demoting them silences Create pending /
// failure and dialog errors for screen-reader users. Keep those and the Library selection count
// live until landing announcements route through the single queue.
export const LIVE_REGION_KEEP_IDS = Object.freeze([
  "joinLiveRegion",
  "lw-landing-create-status",
  "lw-landing-progress-status",
  "lw-landing-clarify-error",
  "lw-landing-inspire-error",
  "lw-library-count",
  "lw-inspiration-status",
]);
export function demoteLiveRegions(doc, keepId = "joinLiveRegion", keepIds = LIVE_REGION_KEEP_IDS) {
  const keep = new Set(keepIds);
  keep.add(keepId);
  const els = doc.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"]');
  let demoted = 0;
  for (const el of els) {
    if (keep.has(el.id)) continue;
    el.removeAttribute?.("aria-live");
    if (["status", "alert", "log"].includes(el.getAttribute?.("role"))) el.removeAttribute("role");
    demoted += 1;
  }
  return demoted;
}

export function createLiveRegion(doc) {
  let el = doc.getElementById?.("joinLiveRegion");
  if (el) {
    el.hidden = false;
    if (el.style) {
      el.style.display = "";
      el.style.visibility = "";
    }
    el.removeAttribute?.("aria-hidden");
    el.setAttribute?.("role", "status");
    el.setAttribute?.("aria-live", "polite");
    el.setAttribute?.("aria-atomic", "true");
  }
  if (!el) {
    el = doc.createElement("p");
    el.id = "joinLiveRegion";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.className = "hint";
    (doc.querySelector("main") || doc.body).appendChild(el);
  }
  let quotaOrigin = false;
  const announce = (message, { restated = false, quotaOrigin: fromQuota = false } = {}) => {
    if (typeof message !== "string" || !message.trim()) return false;
    quotaOrigin = fromQuota === true;
    // Only messages with another visible presentation are clipped.
    // Ordinary status/error announcements retain their visible treatment.
    el.classList?.toggle("lw-restored-save-announcement", restated);
    // Clear-then-set so a repeat ("Saved" after a second save) is
    // a fresh mutation screen readers announce again.
    el.textContent = "";
    el.textContent = message;
    return true;
  };
  return freeze({
    element: el,
    announce,
    clearQuotaAnnouncement() {
      // Clear only quota-origin copy, including combined Saved + quota.
      // Newer non-quota status/error announcements remain visible.
      if (!quotaOrigin) return false;
      quotaOrigin = false;
      el.classList?.toggle("lw-restored-save-announcement", false);
      el.textContent = "";
      return true;
    },
    announceRestoredSave({ restored, saveLabel, quotaResult } = {}) {
      const quotaAnnouncement = quotaResult?.presented?.announcement;
      // The paired quota refresh can supersede the independent Saved mutation
      // before assistive technology reads it. Publish both in one atomic update,
      // but never overwrite an unrelated message or invent a saved/usage result.
      // Identical quota announcements may be suppressed; the current Saved
      // mutation or its exact return-checking predecessor can remain instead.
      if (
        restored !== true ||
        saveLabel !== SAVE_LABELS.saved ||
        quotaResult?.stale !== false ||
        typeof quotaAnnouncement !== "string" ||
        !quotaAnnouncement.trim() ||
        ![quotaAnnouncement, SAVE_LABELS.saved, "Checking saved website…"].includes(el.textContent)
      )
        return false;
      return announce(`${SAVE_LABELS.saved}. ${quotaAnnouncement}`, {
        restated: quotaResult.quotaCopyVisible === true,
        quotaOrigin: true,
      });
    },
  });
}

function seamHead(seam) {
  try {
    const h = seam?.head?.() ?? seam?.lease?.();
    if (h && typeof h === "object")
      return {
        projectId: h.projectId ?? null,
        baseRevisionId: h.baseRevisionId ?? h.revisionId ?? null,
        draftVersion: h.draftVersion,
      };
  } catch {
    /* seam unavailable: no head */
  }
  return null;
}

// --- 6. Bootstrap: config -> mount + wires, or legacy untouched -----
// Terminal presentation cleanup for a refresh that still belongs to the
// caller. It cannot write to a newer lifecycle or change any identity fence.
// Marks that the current hide/fence belongs to an ordinary navigation, so it may
// keep the return view. The marker covers the whole event dispatch, not one
// listener: for a real browser event the microtask checkpoint runs after each
// listener returns, so a microtask clear would drop the marker before the
// lifecycle listener (registered after the capture listener that set it) fences
// the view, and that fence would discard the return intent. It clears in a later
// task, once every listener of the dispatch has run, so an ignored pageshow or
// popstate cannot leave a future unrelated hide in the checking state.
export function createNavigationMarker(win) {
  let marked = false;
  let version = 0;
  return {
    mark() {
      marked = true;
      const mine = ++version;
      const clear = () => {
        if (mine === version) marked = false;
      };
      if (typeof win?.setTimeout === "function") win.setTimeout(clear, 0);
      else void Promise.resolve().then(clear);
    },
    active: () => marked,
    reset() {
      marked = false;
      version++;
    },
  };
}

export async function runCurrentQuotaRevalidation({ current, begin, work, settle }) {
  if (!current()) return null;
  try {
    begin();
    return await work();
  } finally {
    if (current()) settle();
  }
}

async function bootstrapStudioJoinInner({
  document: doc,
  window: win,
  fetchFn,
  createStudioMount,
  seam = null,
  canonicalClient = null,
  createCanonicalSaveClient = null,
  createAccountQuotaClient = null,
  quotaClient = null,
  captureClient = null,
  stagedWorkspace = null,
  localWorkspacePolicy = null,
  loadProductionWorkspace = null,
} = {}) {
  const config = await fetchStudioConfig(fetchFn);
  if (!config.enabled) {
    (seam ?? win?.__LW_JOIN_SEAM__)?.setWorkspaceUnavailable?.();
    if (doc?.documentElement) doc.documentElement.dataset.workspaceMount = "off";
    return freeze({ enabled: false, reason: config.reason });
  }
  const appSeam = seam ?? win?.__LW_JOIN_SEAM__ ?? null;
  let productionWorkspace = null;
  if (!stagedWorkspace && typeof loadProductionWorkspace === "function") {
    try {
      const loaded = await loadProductionWorkspace();
      if (typeof loaded?.productionMode === "symbol") productionWorkspace = loaded;
    } catch {
      /* incomplete reviewed asset pack stays unavailable */
    }
  }
  // An enabled config without actual canonical capture must never fall
  // through to the old founder-token generator or local project mutations.
  // The staging graph is deliberately test-only; production asset delivery
  // remains a separate reviewed gate.
  if (
    !(stagedWorkspace && localWorkspacePolicy) &&
    !productionWorkspace &&
    typeof captureClient !== "function" &&
    !canonicalClient
  ) {
    if (typeof appSeam?.setWorkspaceUnavailable === "function") appSeam.setWorkspaceUnavailable();
    else appSeam?.setJoinedMode?.(true);
    for (const id of ["generate", "refine", "newProjectButton"]) {
      const element = doc?.getElementById?.(id);
      element?.addEventListener?.(
        "click",
        (event) => {
          event.preventDefault?.();
          event.stopImmediatePropagation?.();
        },
        true,
      );
      if (element) element.disabled = true;
    }
    const signin = doc?.getElementById?.("signinState");
    if (signin)
      signin.textContent = "Private workspace is temporarily unavailable. Please try again later.";
    if (doc?.documentElement) doc.documentElement.dataset.workspaceMount = "off";
    return freeze({ enabled: false, reason: "canonical_workspace_unavailable" });
  }
  const live = createLiveRegion(doc);
  let mount = null;
  let quotaAdapter = null;
  let ports = null;
  let pendingReturnView = null;
  let returnSequence = 0;
  let neutralReturnPresentation = false;
  const navigationMarker = createNavigationMarker(win);
  // The verified ports report "signed out" and "the check failed or timed out" alike, as no
  // identity. Remember whether the server's latest answer really was signed out, for copy only.
  let signedOutAnswer = false;
  let latestCheck = 0;
  const observedFetch = async (input, init) => {
    if (input !== JOIN_ENDPOINTS.identity) return fetchFn(input, init);
    const check = ++latestCheck;
    signedOutAnswer = false;
    const response = await fetchFn(input, init);
    if (check === latestCheck) signedOutAnswer = response?.status === 401;
    return response;
  };
  let presentationRefresh = 0;
  const clearReturnView = () => {
    neutralReturnPresentation = false;
    navigationMarker.reset();
    pendingReturnView = null;
    returnSequence++;
    mount?.cancelReturnView?.();
  };
  if ((stagedWorkspace && localWorkspacePolicy) || productionWorkspace) {
    ports = createVerifiedWorkspacePorts({
      mode: productionWorkspace?.productionMode ?? "test",
      generated: productionWorkspace ?? stagedWorkspace,
      fetchFn: observedFetch,
      hide: () => {
        // The transient navigation/revalidation marker selects copy only,
        // never the validity of an account, lease, or restored website.
        const checking = navigationMarker.active() || neutralReturnPresentation;
        mount?.invalidateCanonicalIdentity?.();
        if (!checking) clearReturnView();
        quotaAdapter?.identitySwitch({ checking });
      },
      readIndexedDB: productionWorkspace ? () => win.indexedDB : localWorkspacePolicy.readIndexedDB,
      allowTransfer: productionWorkspace
        ? (html) => mount?.authorizeCloudDraftTransfer?.(html) === true
        : localWorkspacePolicy.allowTransfer,
      allowRollingTransfer: productionWorkspace
        ? (request) => mount?.authorizeRollingDraftTransfer?.(request) === true
        : localWorkspacePolicy.allowRollingTransfer,
      rollingAutosave: !!productionWorkspace || localWorkspacePolicy?.rollingAutosave === true,
      allowBriefTransfer: productionWorkspace
        ? (input) => mount?.authorizeCloudBriefTransfer?.(input) === true
        : localWorkspacePolicy.allowBriefTransfer,
    });
    captureClient = ports.captureClient;
  }
  const identityHolder = ports
    ? {
        get: ports.getIdentity,
        refresh: ports.refresh,
      }
    : createIdentityHolder(await fetchIdentity(fetchFn));
  const identity = identityHolder.get(); // null: blocks closed
  // Dot blocker 2: capture actual Save factory via canonical adapter
  // over captureBoundWorkspaceClient lease when composition supplies it.
  let saveClient = canonicalClient;
  let sharedAdapter = null;
  if (!saveClient && typeof captureClient === "function") {
    const adapter = createCanonicalAdapter({
      flags: { WORKSPACE_MOUNT_ENABLED: true, CANONICAL_CLIENT_ENABLED: true },
      captureClient,
      rollingAutosave: !!productionWorkspace || localWorkspacePolicy?.rollingAutosave === true,
      getDraftHtml: () => appSeam?.getHtml?.() ?? "",
      setDraftHtml: (html, project) => {
        if (appSeam?.replaceCanonicalProject?.(html, project) !== true)
          throw Error("Canonical editor seam unavailable");
      },
    });
    sharedAdapter = adapter;
    saveClient = {
      save: async ({ projectId, baseRevisionId, draftVersion, html }) => {
        const saved = await adapter.save(projectId, html, { baseRevisionId, draftVersion });
        if (saved?.kind === "saved" && unsavedDraftProject === projectId)
          unsavedDraftProject = null;
        return saved;
      },
      check: async (projectId) => adapter.check(projectId),
      open: async (projectId) => adapter.open(projectId),
      history: async (projectId) => adapter.history(projectId),
      refresh: (opts) => adapter.refresh(opts),
    };
  }
  const saver = createJoinedSaver({
    fetchFn,
    identity,
    getIdentity: identityHolder.get,
    canonicalClient: saveClient,
    createCanonicalSaveClient,
  });
  const historyRestoreEnabled =
    !!productionWorkspace || localWorkspacePolicy?.historyRestore === true;
  const dashboardV8Enabled = !!productionWorkspace || localWorkspacePolicy?.dashboardV8 === true;
  // The released feature follows the already verified workspace composition.
  // Older/partial app seams still Save/Download normally; unverified or
  // disabled workspace cannot activate it. Local fixtures remain explicit.
  const savedFaviconEnabled =
    (!!productionWorkspace || localWorkspacePolicy?.savedFavicon === true) &&
    typeof appSeam?.applyFirstSaveHtml === "function" &&
    typeof appSeam?.setConfirmedFaviconExport === "function";

  if (historyRestoreEnabled && doc.head) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = "/project-restore-v8.css";
    doc.head.appendChild(link);
  }
  if (dashboardV8Enabled && doc.head) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = "/workspace-dashboard-v8.css";
    doc.head.appendChild(link);
  }
  const createRollingDraftController = sharedAdapter?.rollingEnabled
    ? (await import("../rolling-draft-controller.mjs")).createRollingDraftController
    : null;
  mount = createStudioMount({
    document: doc,
    fetchFn,
    flags: config.flags,
    events: win,
    captureClient,
    canonicalAdapter: sharedAdapter,
    verifiedWorkspacePorts: ports,
    historyRestoreEnabled,
    dashboardV8Enabled,
    createRollingDraftController,
    rollingAutosaveMs:
      !productionWorkspace && localWorkspacePolicy?.rollingAutosave === true
        ? localWorkspacePolicy.rollingAutosaveMs
        : undefined,
    canAutosaveCanonical: (projectId) =>
      appSeam?.getCurrentProjectId?.() === projectId &&
      appSeam?.hasPendingEdits?.() === false &&
      sectionHost.leaveGuard().blocked !== true,
    savedFaviconEnabled,
    applyFirstSaveHtml: (original, prepared, projectId) =>
      appSeam?.applyFirstSaveHtml?.(original, prepared, projectId) === true,
    joinedLifecycleOwnsNavigation: !!ports,
    setCanonicalBrief: (brief, projectId) => appSeam?.setCanonicalBrief?.(brief, projectId),
    getDraftHtml: () => appSeam?.getHtml?.() ?? "",
    setDraftHtml: (html, project) => {
      if (appSeam?.replaceCanonicalProject?.(html, project) !== true)
        throw Error("Canonical editor seam unavailable");
    },
    downloadCurrentDraft: () => {
      const button = doc.getElementById?.("download");
      if (button && !button.disabled && typeof button.click === "function") button.click();
    },
    externalSave: async ({ projectId, baseRevisionId, draftVersion, html }) => {
      const head = seamHead(appSeam);
      // Seam head for a different project never redirects this save;
      // a matching seam head is authoritative whole (no field mixing
      // with the mount head), otherwise the mount head stands.
      if (head?.projectId && head.projectId !== projectId) {
        const blocked = freeze({
          action: "blocked",
          reason: "cross_project_head",
          label: SAVE_LABELS.unknown,
          saveUnknown: true,
        });
        live.announce(blocked.label);
        return blocked;
      }
      const seamHeadAuthoritative =
        head?.projectId === projectId &&
        (head.baseRevisionId != null || head.draftVersion !== undefined);
      const r = await saver.save({
        projectId,
        baseRevisionId: seamHeadAuthoritative ? head.baseRevisionId : (baseRevisionId ?? null),
        draftVersion: seamHeadAuthoritative ? head.draftVersion : draftVersion,
        html,
      });
      live.announce(r.label === SAVE_LABELS.saved ? "Saved" : r.label);
      return r;
    },
    externalCheckSave: async (projectId) => {
      const selected = projectId ?? seamHead(appSeam)?.projectId ?? undefined;
      const r = await saver.check(selected);
      live.announce(r.label);
      return r;
    },
  });
  // Quota: Kevin presentation consumed as-is (copy patched to frozen
  // "Resets daily" in the joined copy; interface unchanged).
  const quotaRoot = doc.createElement("div");
  quotaRoot.id = "joinQuota";
  // One presenter, moved rather than rebuilt. V8 Create places usage between
  // the hero and composer. Other routes retain the approved shared allowance
  // and recovery controls without floating a narrower generic card.
  const landingRoot = doc.querySelector("#lw-landing-root");
  if (landingRoot?.parentNode) landingRoot.parentNode.insertBefore(quotaRoot, landingRoot);
  else (doc.querySelector("main") || doc.body).appendChild(quotaRoot);
  const generationRef = { current: null };
  const presentation = createAccountQuotaPresentation({
    root: quotaRoot,
    onCheckAgain: () => quotaAdapter?.refresh(),
    onStopWaiting: () => generationRef.current?.stopWaiting?.() === true,
  });
  const placeQuota = (stage) => {
    const composer = landingRoot?.querySelector?.(".lw-landing-card");
    if (stage === "landing" && composer?.parentNode === landingRoot) {
      if (quotaRoot.parentNode !== landingRoot) landingRoot.insertBefore(quotaRoot, composer);
    } else if (landingRoot?.parentNode && quotaRoot.parentNode !== landingRoot.parentNode) {
      landingRoot.parentNode.insertBefore(quotaRoot, landingRoot);
    }
    // The workspace fallback must observe the single presenter's new location.
    mount.setCanonicalQuotaPresentation?.(presentation.element);
  };
  placeQuota("landing");
  quotaAdapter = createQuotaFetchAdapter({
    fetchFn,
    createAccountQuotaClient,
    quotaClient,
    getIdentity: identityHolder.get,
    isConfirmedSignedOut: () => signedOutAnswer,
    presentation,
    announce: (m, options) => live.announce(m, options),
    clearAnnouncement: () => live.clearQuotaAnnouncement(),
  });
  // R9.2 dashboard entry: refresh quota alongside the project list
  // (workspace-mount refreshes projects on this stage event), so a
  // settled "couldn't verify usage" state recovers on return instead
  // of persisting until Check again. Identity-fenced inside adapter.
  doc.addEventListener?.("liveward:stage", (e) => {
    placeQuota(e?.detail);
    if (e?.detail === "projects" && identityHolder.get()) quotaAdapter.refresh().catch(() => {});
  });
  // #69 section editor host wiring (Kevin, Job 8155610061 on #244):
  // mounts into the real #sectionsPanel only when the separate
  // section-config signal answers strict true and a verified
  // canonical head is open; otherwise legacy Studio is untouched and
  // no section call is made. Sync on stage changes (project open
  // lands in the editor stage) and once now; identity loss makes
  // readCanonicalHead return null, which tears the editor down and
  // restores the read-only outline on the next sync.
  let paletteStudioHost = null;
  const sectionHost = createSectionStudioHost({
    document: doc,
    fetchFn,
    getHead: () => mount.readCanonicalHead?.() ?? null,
    getAccountRef: () => identityHolder.get()?.accountRef ?? null,
    onAnnouncement: (m) => live.announce(m),
    // Validated Apply/Undo/Redo receipts advance the canonical head +
    // adapter write base (owner-fenced in workspace-mount); a
    // missing port fails closed and the head stays stale.
    onHeadAdvance: (receipt) => {
      const result = mount.advanceCanonicalHeadFromSectionReceipt?.(receipt) ?? {
        action: "blocked",
        reason: "port_unavailable",
      };
      // Section receipts exist only for section-based sites, where colour
      // editing is unsupported. A palette reopen here would reselect the
      // website in the shared adapter mid-edit and refuse the next Undo or
      // Redo as wrong_editor (#69 P0), so the palette is not reopened;
      // it only adopts the new head key so stage sync stays quiet.
      if (result?.action === "accept") paletteStudioHost?.adoptHeadKey?.();
      return result;
    },
    onSectionPreviewPaint: () => paletteStudioHost?.beforeSectionPreview(),
  });
  doc.addEventListener?.("liveward:stage", () => {
    sectionHost.sync().catch(() => {});
  });
  // #69 P0: the first Save gives a new website its first revision while
  // the person stays in the editor; Sections binds to it without a reopen.
  doc.addEventListener?.("liveward:canonical-saved", () => {
    sectionHost.sync().catch(() => {});
  });
  sectionHost.sync().catch(() => {});
  // Generation: canonical client only (see section 3). Verified
  // identity from account-binding; canApply + lease double fence;
  // apply only through the seam. No canonical client = blocked.
  // Create and its consent dialog take a hold while they are active. While held, a plain visible
  // focus re-checks the session without the full mount refresh (see refreshIdentity), so the open
  // website and the identity epoch survive an ordinary tab switch.
  let lifecycleHolds = 0;
  let releaseGenerationHold = null;
  let lifecycleRef = null;
  // A binding read made only to confirm the session. Bounded so a stalled check cannot hang
  // Create: a timeout counts as "not confirmed", never as confirmed.
  const readBindingBounded = () => {
    let timer = null;
    const limit = new Promise((_, reject) => {
      timer = (win ?? globalThis).setTimeout(
        () => reject(new Error("binding_check_timeout")),
        BINDING_CHECK_MS,
      );
    });
    return Promise.race([fetchIdentity(fetchFn), limit]).finally(() =>
      (win ?? globalThis).clearTimeout(timer),
    );
  };
  // The generated draft of the open website stays protected from the full mount refresh until it
  // is saved, or until another website is open.
  let unsavedDraftProject = null;
  const draftNeedsProtection = () => {
    try {
      return (
        unsavedDraftProject !== null && appSeam?.getCurrentProjectId?.() === unsavedDraftProject
      );
    } catch {
      return false;
    }
  };
  // The workspace Save bypasses the legacy saveClient.save wrapper
  // that used to clear unsavedDraftProject, so clear it here on the
  // verified confirmed first Save the mount reports; otherwise the
  // palette dirty banner can never clear after a first Save.
  doc.addEventListener?.("liveward:canonical-saved", (event) => {
    let currentProjectId = null;
    try {
      currentProjectId = appSeam?.getCurrentProjectId?.() ?? null;
    } catch {
      currentProjectId = null;
    }
    if (
      confirmedFirstSaveClearsDraftProtection({
        detail: event?.detail,
        unsavedDraftProject,
        currentProjectId,
        accountRef: identityHolder.get()?.accountRef ?? null,
        head: mount.readCanonicalHead?.() ?? null,
      })
    )
      unsavedDraftProject = null;
  });
  const holdLifecycle = () => {
    lifecycleHolds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lifecycleHolds = Math.max(0, lifecycleHolds - 1);
    };
  };
  // #68 palette host wiring (Kevin, 2026-12-29): real palette-studio
  // injection into #paletteStudio, gated by the SAME section-config
  // signal as section editing — signal off leaves the legacy
  // read-only palette untouched and makes no palette call. The
  // client is a bridge over the SAME canonical adapter (one bound
  // save client/journal); without that adapter palette does not
  // mount rather than inventing a second client. Legacy/token HTML
  // edits for real; structured sites gate honestly in the panel.
  if (sharedAdapter) {
    let paletteStorage = null;
    try {
      paletteStorage = win?.localStorage ?? null;
    } catch {
      // Blocked storage: palette still works, without reload lock.
    }
    paletteStudioHost = createPaletteStudioHost({
      document: doc,
      fetchFn,
      getHead: () => mount.readCanonicalHead?.() ?? null,
      getAccountRef: () => identityHolder.get()?.accountRef ?? null,
      createPaletteStudio,
      mountPalettePanel,
      client: createPaletteClientBridge({
        adapter: sharedAdapter,
        // Owner/head fence for the bridge's save_in_flight retry: any
        // project switch, account exit, or head move cancels it.
        currentIdentity: (projectId) => {
          const head = mount.readCanonicalHead?.() ?? null;
          const accountRef = identityHolder.get()?.accountRef ?? null;
          let currentProjectId = null;
          try {
            currentProjectId = appSeam?.getCurrentProjectId?.() ?? null;
          } catch {
            currentProjectId = null;
          }
          return head &&
            accountRef &&
            head.accountRef === accountRef &&
            head.projectId === projectId &&
            currentProjectId === projectId
            ? `${accountRef}|${head.projectId}|${head.revisionId}|${head.draftVersion}`
            : null;
        },
        saveCandidate: ({ projectId, baseRevisionId, draftVersion, html }) =>
          mount.savePaletteCandidate({
            projectId,
            accountRef: identityHolder.get()?.accountRef ?? null,
            baseRevisionId,
            draftVersion,
            html,
          }),
        checkCandidate: (projectId) => mount.checkPaletteCandidate(projectId),
        pendingCandidate: (projectId) => mount.readPalettePending(projectId),
      }),
      onPreviewFrame: (html) => {
        const frame = doc.getElementById?.("preview");
        if (frame) frame.srcdoc = html ?? appSeam?.getHtml?.() ?? "";
      },
      headUpdatePort: (applied) => {
        const head = mount.readCanonicalHead?.() ?? null;
        const accountRef = identityHolder.get()?.accountRef ?? null;
        const result =
          head && accountRef
            ? (mount.advanceCanonicalHeadFromPaletteReceipt?.({
                projectId: head.projectId,
                accountRef,
                baseRevisionId: head.revisionId,
                baseDraftVersion: head.draftVersion,
                revisionId: applied.revisionId,
                draftVersion: applied.draftVersion,
                html: applied.html,
              }) ?? { action: "blocked", reason: "port_unavailable" })
            : { action: "blocked", reason: "no_verified_head" };
        if (result?.action !== "accept")
          live.announce("Colours saved. Reopen the site before saving other changes.");
        return result;
      },
      isDirty: () => mount.readCanonicalDirty?.() !== false || draftNeedsProtection(),
      storageBackend: paletteStorage,
    });
    doc.addEventListener?.("liveward:stage", () => {
      paletteStudioHost.sync().catch(() => {});
    });
    // #68 P0: the first Save gives a new website its first revision
    // while the person stays in the editor; mount the palette then,
    // without a reopen from My websites. Only when not already
    // mounted: reopening a mounted palette on a later save would
    // reselect the website in the shared adapter and refuse the
    // next section Undo/Redo as wrong_editor (see onHeadAdvance).
    doc.addEventListener?.("liveward:canonical-saved", () => {
      // A mounted palette is never reopened here (wrong_editor guard
      // above), but its dirty banner must clear once this Save lands.
      if (paletteStudioHost.mounted) paletteStudioHost.refreshDirty();
      else paletteStudioHost.sync().catch(() => {});
    });
    paletteStudioHost.sync().catch(() => {});
  }
  let tabStorage = null;
  try {
    tabStorage = win?.sessionStorage ?? null;
  } catch {
    // Blocked storage: Create still works, without reload recovery.
  }
  const attemptRecovery = createAttemptRecovery({
    fetchFn,
    getIdentity: identityHolder.get,
    storage: tabStorage,
  });
  // The operation the current submit actually sent, if it got that far.
  let sentOperationId = null;
  const generation = createMountedBoundGeneration({
    fetchFn,
    getIdentity: identityHolder.get,
    structuredGeneration: () => loadSectionEditingFlag({ fetchFn, workspaceMounted: true }),
    getOwner: () => mount.readCanonicalEditorOwner?.() ?? null,
    seam: appSeam,
    onDispatch: (sent) => {
      sentOperationId = sent.operationId;
      attemptRecovery.sent(sent);
    },
    revalidate: async (before) => {
      const read = await readBindingBounded();
      return (
        !!read &&
        !!before &&
        read.accountRef === before.accountRef &&
        read.expiresAt === before.expiresAt &&
        read.expiresAt > Date.now()
      );
    },
    // Continue confirms the session right before dispatch, after any focus read has settled.
    confirmBeforeSend: async (before) => {
      try {
        await lifecycleRef?.whenIdle?.();
      } catch {
        /* the check below still decides */
      }
      const read = await readBindingBounded();
      return (
        !!read &&
        !!before &&
        read.accountRef === before.accountRef &&
        read.expiresAt === before.expiresAt &&
        read.expiresAt > Date.now()
      );
    },
    onBegin: () => {
      sentOperationId = null;
      releaseGenerationHold?.();
      releaseGenerationHold = holdLifecycle();
      return quotaAdapter.beginOperation();
    },
    onEnd: (result, token, applied) => {
      attemptRecovery.settled(sentOperationId, result?.status);
      sentOperationId = null;
      releaseGenerationHold?.();
      releaseGenerationHold = null;
      // Only a draft the receiver actually applied is an unsaved draft to protect; a completed
      // but unapplied result is neither opened nor saved.
      if (result?.status === "completed" && applied === true) {
        try {
          unsavedDraftProject = appSeam?.getCurrentProjectId?.() ?? null;
        } catch {
          unsavedDraftProject = null;
        }
      }
      if (quotaAdapter.endOperation(token)) quotaAdapter.refresh().catch(() => {});
    },
  });
  generationRef.current = generation;
  let creatingFromPrompt = false;
  // Create is making a new website: none is open, or the open one has never been saved. Refine,
  // and Create over a saved page, never count.
  let newWebsiteRunning = false;
  const openWebsiteHasSavedPage = () => {
    try {
      if ((appSeam?.getCurrentProjectId?.() ?? null) === null) return false;
      const head = mount.readCanonicalHead?.();
      return !head || head.revisionId !== null;
    } catch {
      return true;
    }
  };
  // The tab was hidden with its lease kept: on return nothing shows until the session is checked.
  let viewCovered = false;
  const coverView = (on) => {
    viewCovered = on;
    const view = doc.getElementById?.("studioMain");
    if (on) view?.setAttribute?.("data-account-check", "pending");
    else view?.removeAttribute?.("data-account-check");
  };
  let waitingForAccount = false;
  let refineSubmitting = false;
  // The account the page last showed as signed in, so a press is never sent as another one.
  let displayedAccountRef = null;
  // Waits for an account check that is already running (none before the lifecycle starts).
  // If the last check failed, a press starts a new one, so "press Create again" can work.
  const settleAccount = async ({ onWaiting } = {}) => {
    if (!lifecycleRef) return freeze({ ok: true });
    if (!identityHolder.get() && !signedOutAnswer) lifecycleRef.recheck()?.catch(() => {});
    return settleAccountCheck({
      whenIdle: lifecycleRef.whenIdle,
      getIdentity: identityHolder.get,
      isSignedOut: () => signedOutAnswer,
      getDisplayedRef: () => displayedAccountRef,
      onWaiting,
    });
  };
  const submit = async (kind, inspiration) => {
    const isRefine = kind === "refine";
    // Refine outcomes are presented in the Refine panel itself, never
    // only in the Create status line, and never by focusing Create.
    const showRefine = (note) => {
      const el = doc.getElementById?.("refineError");
      if (el) el.textContent = note;
      live.announce(note);
    };
    if (!appSeam) {
      if (isRefine) showRefine(refineOutcomeCopy({ status: "blocked", reason: "seam_missing" }));
      else live.announce("Sign in with a verified account to generate your site.");
      return freeze({ status: "blocked", reason: "seam_missing" });
    }
    if (isRefine && refineSubmitting) {
      showRefine(refineOutcomeCopy({ status: "local_busy" }));
      return freeze({ status: "local_busy" });
    }
    if (creatingFromPrompt || waitingForAccount) {
      if (isRefine)
        showRefine(
          "Another operation is already running. Wait for it to finish, then preview the refinement.",
        );
      return freeze({ status: "local_busy" });
    }
    // Progress + double-submit fence for refinement: the editor mirrors
    // in-flight state so renders cannot re-enable the button mid-flight,
    // and the instruction is locked so typing cannot silently void the
    // candidate fingerprint.
    let refineFocusBack = false;
    const finishRefine = (r) => {
      refineSubmitting = false;
      if (typeof appSeam.setRefineInFlight === "function") appSeam.setRefineInFlight(false);
      else {
        const btn = doc.getElementById?.("refine");
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Preview refinement";
        }
        const input = doc.getElementById?.("refineInput");
        if (input) input.disabled = false;
        appSeam.refreshRefineReadiness?.();
      }
      if (r.status === "ok") {
        const el = doc.getElementById?.("refineError");
        if (el) el.textContent = "";
        live.announce("Refinement ready to review");
      } else {
        showRefine(refineOutcomeCopy(r));
        if (r.reason === "empty_instruction") doc.getElementById?.("refineInput")?.focus?.();
        else if (refineFocusBack) doc.getElementById?.("refine")?.focus?.();
      }
      return r;
    };
    if (isRefine) {
      refineSubmitting = true;
      refineFocusBack = doc.activeElement === doc.getElementById?.("refine");
      const el = doc.getElementById?.("refineError");
      if (el) el.textContent = "";
      if (typeof appSeam.setRefineInFlight === "function") appSeam.setRefineInFlight(true);
      else {
        const btn = doc.getElementById?.("refine");
        if (btn) {
          btn.disabled = true;
          btn.textContent = "Refining…";
        }
        const input = doc.getElementById?.("refineInput");
        if (input) input.disabled = true;
      }
      live.announce("Refining your website…");
    }
    const say = (note) => {
      live.announce(note);
      // #creationHint lives inside the collapsed options panel, so it is never seen.
      // #status is the visible line under the create box: say it there.
      for (const id of ["creationHint", "status"]) {
        const el = doc.getElementById?.(id);
        if (el) el.textContent = note;
      }
    };
    if (lifecycleRef) {
      const checking = "Checking your account…";
      const statusLine = doc.getElementById?.("status");
      waitingForAccount = true;
      let account;
      try {
        account = await settleAccount({
          onWaiting: () => {
            live.announce(checking);
            if (statusLine) statusLine.textContent = checking;
          },
        });
      } catch {
        account = { ok: false, reason: "account_check_pending" };
      } finally {
        waitingForAccount = false;
      }
      if (!account.ok) {
        const refused = freeze({ status: "blocked", reason: account.reason, counted: false });
        if (isRefine) return finishRefine(refused);
        say(
          account.reason === "account_changed"
            ? "Your account changed, so nothing was sent. Check you're signed in as the right account, then press Create again."
            : "We couldn't check your account yet, so nothing was sent. Press Create again in a moment.",
        );
        // Nothing left the page, so the landing never reports this attempt as unconfirmed.
        return refused;
      }
      if (statusLine?.textContent === checking) statusLine.textContent = "";
    }
    newWebsiteRunning = kind === "generate" && !openWebsiteHasSavedPage();
    try {
      const r = await runSubmit(kind, inspiration, say);
      return isRefine ? finishRefine(r) : r;
    } catch {
      if (!isRefine) throw new Error("generation_submit_failed");
      return finishRefine(freeze({ status: "unknown", reason: "outcome_unconfirmed" }));
    } finally {
      newWebsiteRunning = false;
    }
  };
  const runSubmit = async (kind, inspiration, say) => {
    let r = await generation.submit(kind, inspiration);
    const noWebsiteOpen = (x) =>
      x.status === "blocked" &&
      !x.copy &&
      (x.reason === "editor_owner_unverified" || x.reason === "editor_changed");
    // Create with no website open is one user action: confirm there is no open
    // website, create one through the verified durable path with the user's name
    // and prompt, confirm the new website is the open one for the same verified
    // session, then generate once. No implicit retry of a refused or uncertain
    // creation; every stop says what to do next.
    if (
      noWebsiteOpen(r) &&
      kind === "generate" &&
      typeof mount.createWebsite === "function" &&
      appSeam?.getCurrentProjectId?.() === null
    ) {
      const prompt = String(doc.getElementById?.("prompt")?.value ?? "").trim();
      const options = appSeam.captureCreationOptions?.();
      const typed = String(options?.title ?? "").trim();
      const title = typed && typed !== "Sunday Studio" ? typed : "My website";
      if (!prompt || title.length > 120 || prompt.length > 4000 || options?.referenceCount > 0) {
        say(
          !prompt
            ? "Describe your project first."
            : "Shorten the website name (120 characters) or description (4,000 characters) and press Create again.",
        );
        return freeze({ status: "blocked", reason: "creation_input_invalid" });
      }
      const before = identityHolder.get();
      creatingFromPrompt = true;
      say("Creating your website…");
      try {
        const created = await mount.createWebsite({ title, brief: prompt });
        if (created?.action !== "created") {
          say(
            created?.action === "unknown" || created?.reason === "creation_unconfirmed"
              ? "We couldn't confirm your website was created. Check your websites before trying again."
              : created?.reason === "not_signed_in"
                ? "Your website wasn't created because you're not signed in. Sign in with Google, then press Create again."
                : "Your website wasn't created. Check your account, then press Create again.",
          );
          return freeze({ status: "blocked", reason: "creation_not_confirmed" });
        }
        const now = identityHolder.get();
        const sameSession =
          !!before &&
          !!now &&
          before.accountRef === now.accountRef &&
          before.epoch === now.epoch &&
          before.expiresAt === now.expiresAt;
        if (
          !sameSession ||
          !["opened", "reloaded", "already_open"].includes(created.opened) ||
          appSeam.getCurrentProjectId?.() !== created.projectId ||
          appSeam.restoreCreationOptions?.(options, created.projectId) !== true
        ) {
          say(
            "Your website was created, but generation did not start. Open it from your websites, then press Create.",
          );
          return freeze({ status: "blocked", reason: "creation_context_changed" });
        }
        r = await generation.submit(kind, inspiration);
      } finally {
        creatingFromPrompt = false;
      }
    }
    // Anything still blocked with no copy used to be silent: say what to do,
    // visibly, and move focus to the create box. Generate only — a refine
    // failure is explained in the Refine panel below, with its real
    // reason, and focus never jumps to Create.
    if (kind !== "refine" && noWebsiteOpen(r)) {
      say("Create or open a website in your workspace first, then press Create again.");
      mount.focusCreateWebsite?.();
      return r;
    }
    if (r.status === "limit")
      quotaAdapter.renderOutcome({
        status: "limit",
        reason:
          r.limitedBy === "shared"
            ? "shared_attempts"
            : kind === "refine"
              ? "personal_refine"
              : "personal_generate",
      });
    if (kind === "refine") return r;
    if (r.status === "ok") live.announce("Your site is ready to review");
    if (r.status !== "ok" && r.copy) live.announce(r.copy);
    return r;
  };
  // Intercept the actual page buttons in capture phase so the legacy
  // founder-token path can never run in joined mode.
  const intercept = (id, kind) => {
    const btn = doc.getElementById?.(id);
    btn?.addEventListener?.(
      "click",
      (e) => {
        e.preventDefault?.();
        e.stopImmediatePropagation?.();
        submit(kind).catch(() => {});
      },
      true,
    );
  };
  intercept("generate", "generate");
  intercept("refine", "refine");
  // Joined mode UI: token panel hidden + unused, stale session-only
  // copy replaced, publishing stays off, one live region only.
  appSeam?.setJoinedMode?.(true);
  appSeam?.setConfirmedFaviconExport?.(
    savedFaviconEnabled ? (repair) => mount.readConfirmedFaviconArtifact(repair) : null,
  );
  const retiredToken = doc.getElementById?.("token");
  if (retiredToken) {
    retiredToken.hidden = true;
    retiredToken.disabled = true;
    retiredToken.value = "";
  }
  const signin = doc.getElementById?.("signinState");
  const paintSignin = (verified) => {
    if (signin)
      signin.textContent = verified ? "Signed in" : "Sign in with a verified account to generate.";
  };
  paintSignin(identity?.verified);
  demoteLiveRegions(doc);
  // Mount save-status text feeds the single live region.
  const statusEl = doc.getElementById?.("workspaceSaveStatus");
  if (statusEl && typeof win?.MutationObserver === "function") {
    new win.MutationObserver(() => live.announce(statusEl.textContent)).observe(statusEl, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  const markReturnPresentation = () => {
    neutralReturnPresentation = true;
  };
  const markNavigationPresentation = () => navigationMarker.mark();
  const rememberReturnView = () => {
    // Capture-phase navigation/visibility events precede the existing fence.
    markNavigationPresentation();
    const intent = mount.captureReturnView?.();
    if (intent) {
      pendingReturnView = intent;
      returnSequence++;
    }
  };
  let lastIdentityRef = identity?.accountRef ?? null;
  const refreshIdentity = async (lifecycleCurrent = () => true) => {
    if (!lifecycleCurrent()) return null;
    // Ordinary visible focus while Create or its consent dialog is active: check the session
    // with one uncached read and change nothing else. Kept only when the controller still holds
    // the same identity (no invalidation, no pause) and the read matches it exactly and is
    // unexpired. Any difference, failure or invalidation falls through to the full refresh below,
    // which fences exactly as before. Pausing (hidden, pagehide, navigation) already cleared the
    // identity, so those paths never take this branch.
    // A verified editor is not a navigation request. File choosers, browser chrome and
    // ordinary focus can fire after a saved site was reopened (outside Create's hold).
    // Reuse the same exact bounded binding check, never an email or client hint.
    const editorHead = mount.readCanonicalHead?.();
    const protectingEditor =
      doc.getElementById?.("editor")?.hidden === false &&
      !!editorHead &&
      appSeam?.getCurrentProjectId?.() === editorHead.projectId &&
      ports?.getIdentity()?.accountRef === editorHead.accountRef;
    if (
      ports &&
      (lifecycleHolds + (creatingFromPrompt ? 1 : 0) > 0 ||
        draftNeedsProtection() ||
        viewCovered ||
        protectingEditor)
    ) {
      const held = ports.getIdentity();
      if (held) {
        let kept = false;
        try {
          const read = await readBindingBounded();
          const now = ports.getIdentity();
          kept =
            lifecycleCurrent() &&
            !!read &&
            !!now &&
            now.epoch === held.epoch &&
            now.accountRef === held.accountRef &&
            now.expiresAt === held.expiresAt &&
            read.accountRef === held.accountRef &&
            read.expiresAt === held.expiresAt &&
            read.expiresAt > Date.now();
        } catch {
          kept = false;
        }
        if (kept) {
          if (viewCovered) {
            coverView(false);
            // A covered element cannot hold focus: put it on the screen that is showing now.
            const at = ["editorHeading", "lw-landing-progress-heading"]
              .map((id) => doc.getElementById?.(id))
              .find((el) => el?.checkVisibility?.());
            at?.focus?.({ preventScroll: true });
          }
          return ports.getIdentity();
        }
      }
    }
    if (viewCovered) {
      if (!lifecycleCurrent()) return null;
      // Not confirmed as the same session: fence, which clears the old view, before showing it.
      ports?.invalidate();
      coverView(false);
    }
    const presentationToken = ++presentationRefresh;
    const sequenceAtStart = returnSequence;
    return runCurrentQuotaRevalidation({
      current: () => lifecycleCurrent() && presentationToken === presentationRefresh,
      begin() {
        markReturnPresentation();
        quotaAdapter.identitySwitch({ checking: true });
      },
      settle() {
        neutralReturnPresentation = false;
        // A current unsuccessful return must also end the temporary Saved
        // check; successful restoration has already consumed the intent.
        if (pendingReturnView && sequenceAtStart === returnSequence) clearReturnView();
        quotaAdapter.settleChecking();
      },
      async work() {
        if (ports) {
          const sequence = returnSequence;
          const intent = pendingReturnView;
          await mount.refreshIdentity();
          if (!lifecycleCurrent()) return null;
          const next = ports.getIdentity();
          saver.identitySwitch();
          // The mount refresh has already recaptured the single verified lease.
          paintSignin(!!next);
          displayedAccountRef = next?.accountRef ?? null;
          if (next) {
            // A verified different account is not an ordinary return to the
            // previously selected website. Discard only the ephemeral display
            // intent before proceeding with the existing guarded list refresh.
            if (intent && sequence === returnSequence && next.accountRef !== intent.accountRef) {
              clearReturnView();
              quotaAdapter.renderOutcome({ status: "session_changed" });
            }
            await mount.refreshProjects();
            if (
              !lifecycleCurrent() ||
              ports.getIdentity()?.accountRef !== next.accountRef ||
              ports.getIdentity()?.epoch !== next.epoch
            )
              return null;
            let restored = false;
            if (intent && sequence === returnSequence) {
              restored = await mount.restoreReturnView?.(
                intent,
                () => lifecycleCurrent() && sequence === returnSequence,
              );
              if (!lifecycleCurrent()) return null;
              if (sequence === returnSequence) pendingReturnView = null;
            }
            await quotaAdapter.refresh({
              presentFinal:
                restored === true && sequence === returnSequence
                  ? (quotaResult) =>
                      lifecycleCurrent() &&
                      presentationToken === presentationRefresh &&
                      sequence === returnSequence &&
                      live.announceRestoredSave({
                        restored,
                        saveLabel: statusEl?.textContent,
                        quotaResult,
                      })
                  : undefined,
            });
            if (!lifecycleCurrent()) return null;
          } else {
            if (intent && sequence === returnSequence) clearReturnView();
            // No verified identity. Dot 8122706818: this is the
            // signed-out presentation (paintSignin above already
            // treats it so), not an unknown-usage notice — hide the
            // quota section instead of implying edit/save/reopen.
            quotaAdapter.renderOutcome({ status: "sign_in_required" });
          }
          return next;
        }
        const next = await identityHolder.refresh(fetchFn);
        // Compare against the last displayed ref, not holder.get(): after
        // expiry get() is already null, and loss must still clear latches.
        if ((next?.accountRef ?? null) !== lastIdentityRef) {
          lastIdentityRef = next?.accountRef ?? null;
          saver.identitySwitch();
          quotaAdapter.identitySwitch();
          await saveClient?.refresh?.({ identityChanged: true }).catch(() => {});
          await mount.refreshIdentity?.().catch(() => {});
        }
        if (next) await quotaAdapter.refresh().catch(() => {});
        // Dot 8122706818: no verified identity on refresh (initial
        // signed-out mount included) hides the quota notice; the
        // landing sign-in prompt is the truthful next step.
        else quotaAdapter.renderOutcome({ status: "sign_in_required" });
        return next;
      },
    });
  };
  if (ports) {
    // Visibility may change before pagehide. Mark the neutral display
    // before the normal controller's listener invalidates the displayed view.
    doc?.addEventListener?.(
      "visibilitychange",
      () => {
        // Capture the confirmed saved base before the normal hidden fence.
        // Unsaved bytes stay in the bounded owner buffer, inaccessible until
        // a new verified same-account lease; no draft in the return intent.
        if (doc.visibilityState === "hidden") rememberReturnView();
      },
      true,
    );
    // Capture an ordinary navigation intention before the existing lifecycle fence.
    win?.addEventListener?.("pagehide", rememberReturnView, true);
    win?.addEventListener?.("popstate", rememberReturnView, true);
    win?.addEventListener?.("pageshow", rememberReturnView, true);
    doc.getElementById?.("publicAccountLogout")?.addEventListener?.("click", clearReturnView, true);
    doc.getElementById?.("publicAccountLogout")?.addEventListener?.(
      "click",
      () => {
        latestCheck++;
        signedOutAnswer = true;
      },
      true,
    );
    const lifecycle = connectVerifiedWorkspaceLifecycle({
      ports,
      doc,
      win,
      logout: doc.getElementById?.("publicAccountLogout"),
      refresh: refreshIdentity,
      start: true,
      keepWhileHidden: () => newWebsiteRunning,
      onKept: () => coverView(true),
    });
    lifecycleRef = lifecycle;
    await lifecycle.initial?.catch(() => {});
  } else {
    win?.addEventListener?.("focus", () => {
      refreshIdentity().catch(() => {});
    });
    await mount.refreshIdentity?.().catch(() => {});
    await mount.refreshProjects?.().catch(() => {});
    await quotaAdapter.refresh().catch(() => {});
  }
  if (sharedAdapter?.rollingEnabled) {
    doc?.addEventListener?.("liveward:draft-committed", () => {
      const head = mount.readCanonicalHead?.();
      if (
        head &&
        appSeam?.getCurrentProjectId?.() === head.projectId &&
        appSeam.hasPendingEdits?.() === false
      )
        mount.edit();
    });
  }
  // Quota adapter announces only its verified or unknown state.
  const creationContract = createCreationContract({
    submit,
    quotaAdapter,
    appSeam,
    doc,
    identityHolder,
    holdLifecycle,
    attemptRecovery,
    settleAccount,
  });
  return freeze({
    enabled: true,
    reason: "joined",
    creationContract,
    mount,
    generation,
    saver,
    quotaAdapter,
    identityHolder,
    refreshIdentity,
    liveRegion: live,
    submit,
    holdLifecycle,
    sectionGuard: () => sectionHost.leaveGuard(),
  });
}

// The one canonical create path, offered to other pieces (the landing composer)
// so they never run their own generation or quota client. submit() fills the
// page's own brief and name boxes, then runs exactly the same Create flow the
// Create button runs (auto-create when no website is open, one generation,
// verified session, quota, limit copy). The generated page is already applied
// to the open website by that flow; the returned canApply() only says whether
// that website is still the open one. Inspiration (#229) is off until
// enableInspiration() supplies the signed-in link checker; while off, any
// reference refuses before anything is sent. While on, submit() accepts only
// the evidence objects this contract itself resolved for the same account.
const MAX_INSPIRATION = 3;
export function createCreationContract({
  submit,
  quotaAdapter,
  appSeam,
  doc,
  identityHolder,
  holdLifecycle = null,
  attemptRecovery = null,
  settleAccount = null,
}) {
  const setBox = (id, value) => {
    const el = doc?.getElementById?.(id);
    if (!el) return false;
    el.value = value;
    el.dispatchEvent?.(
      new (doc.defaultView?.Event ?? globalThis.Event)("input", { bubbles: true }),
    );
    return true;
  };
  let busy = false;
  let loadTestingModels = null;
  let referenceClient = null;
  let photos = false;
  // Checked links for one account, by URL: Create reuses exactly what was
  // checked before consent instead of reading the websites a second time.
  let checked = { accountRef: null, evidence: new Map() };
  const checkedFor = (accountRef) => {
    if (checked.accountRef !== accountRef) checked = { accountRef, evidence: new Map() };
    return checked.evidence;
  };
  const settleInspiration = (failures, references = [], limits = []) =>
    freeze({
      status: failures.length ? "unresolved" : "resolved",
      references: failures.length ? [] : references,
      failedUrls: failures.map((f) => f.url),
      failures,
      limits,
    });
  // Forget links the person removed.
  const forgetRemoved = (known, refs) => {
    for (const url of known.keys()) if (!refs.some((r) => r?.url === url)) known.delete(url);
  };
  // What was checked for exactly this link and these notes, or null.
  const checkedEvidence = (known, r) => {
    const kept = known.get(r?.url);
    return kept && (kept.trait ?? "") === (r.trait ?? "") ? kept : null;
  };
  return freeze({
    get inspirationSupported() {
      return referenceClient !== null;
    },
    get photoInspirationSupported() {
      return photos;
    },
    enableInspiration(client, options = {}) {
      if (typeof client?.resolve !== "function") return;
      referenceClient = client;
      photos = options.photos === true && typeof client.resolvePhoto === "function";
    },
    // Founder testing models (gemini-testing.mjs). They join the page's own model
    // list, which the canonical flow reads, only while the server offers them.
    enableTestingModels(load) {
      if (typeof load === "function") loadTestingModels = load;
    },
    async testingModels() {
      const models = loadTestingModels ? await loadTestingModels() : [];
      const box = doc?.getElementById?.("model");
      if (box) {
        for (const o of [...box.options]) if (o.dataset.testing) o.remove();
        for (const { id, label, builtIn } of models) {
          if (builtIn) continue; // already in the list; it only carries a count
          const o = doc.createElement("option");
          o.value = id;
          o.textContent = label;
          o.dataset.testing = "true";
          box.append(o);
        }
      }
      return models;
    },
    // What happened to a generation whose response this page never received (#245).
    attemptRecovery,
    // Declared only because tests/creation-contract-templates.test.mjs proves, for every
    // starter, that the exact starter brief handed to submit() is what the canonical
    // flow receives in the prompt box, with selectedTemplate echoed. The contract adds,
    // changes and drops no prompt text; any caller that does not do the same must not rely on it.
    supportsSelectedTemplate: true,
    async submit(input = {}) {
      if (input.kind !== undefined && input.kind !== "generate")
        return freeze({ status: "blocked", reason: "invalid_kind" });
      const references = input.references ?? [];
      if (references.length > 0 && !referenceClient)
        return freeze({ status: "blocked", reason: "references_unsupported" });
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt) return freeze({ status: "blocked", reason: "invalid_input" });
      // selectedTemplate is metadata only (the template text must already be in the prompt).
      // It is validated and echoed back, never silently dropped or invented.
      const tpl = input.selectedTemplate ?? -1;
      if (!Number.isInteger(tpl) || tpl < -1)
        return freeze({ status: "blocked", reason: "invalid_input" });
      // The chosen AI model applies to this one creation. Refinement keeps the server's
      // default: a page can be too long for the smaller models.
      const modelBox = doc?.getElementById?.("model");
      const model = input.model ?? "auto";
      if (model !== "auto" && ![...(modelBox?.options ?? [])].some((o) => o.value === model))
        return freeze({ status: "blocked", reason: "invalid_input", counted: false });
      // The signed-in session is captured BEFORE anything is sent; no verified session, no create.
      const before = identityHolder?.get?.();
      if (!before?.accountRef) return freeze({ status: "blocked", reason: "unverified" });
      if (references.length > 0) {
        const issued = [...checkedFor(before.accountRef).values()];
        if (references.length > MAX_INSPIRATION || !references.every((r) => issued.includes(r)))
          return freeze({ status: "blocked", reason: "references_unverified" });
      }
      if (busy) return freeze({ status: "local_busy" });
      busy = true;
      try {
        if (!setBox("prompt", prompt)) return freeze({ status: "blocked", reason: "no_composer" });
        const name = typeof input.siteName === "string" ? input.siteName.trim() : "";
        // A fresh creation never inherits an old or template name: blank clears the box,
        // so the canonical flow applies its neutral default name.
        setBox("title", name);
        if (modelBox) modelBox.value = model;
        // Keep the identity check above on the original objects. Only add
        // selected IDs that actually appeared on this source.
        const selectedReferences = references.map((ref, i) => {
          const picks = input.borrowBySource?.[i];
          if (!Array.isArray(picks) || !picks.length) return ref;
          const borrow = (ref.observations?.features ?? [])
            .map((f) => f.id)
            .filter((id) => picks.includes(id));
          return borrow.length ? { ...ref, borrow } : ref;
        });
        const r = await submit("generate", {
          references: selectedReferences,
          ...(input.libraryFeatures?.length ? { libraryFeatures: [...input.libraryFeatures] } : {}),
        });
        if (r.status !== "ok") return r;
        const projectId = appSeam?.getCurrentProjectId?.() ?? null;
        const html = appSeam?.getHtml?.();
        if (!projectId || typeof html !== "string" || !html)
          return freeze({ status: "unknown", reason: "outcome_unconfirmed" });
        return freeze({
          status: "completed",
          html,
          projectId,
          selectedTemplate: tpl,
          canApply: () => {
            const now = identityHolder?.get?.();
            return (
              appSeam?.getCurrentProjectId?.() === projectId &&
              !!now &&
              now.accountRef === before.accountRef &&
              now.epoch === before.epoch
            );
          },
        });
      } finally {
        if (modelBox) modelBox.value = "auto";
        busy = false;
      }
    },
    async quota() {
      const idKey = () => {
        const i = identityHolder?.get?.();
        return i ? `${i.epoch ?? ""}:${i.accountRef ?? ""}` : "";
      };
      const startKey = idKey();
      let out = await quotaAdapter.refresh().catch(() => null);
      // An overlapping refresh (focus, identity bootstrap) supersedes this one although the
      // session is unchanged: read once more instead of calling a known allowance unavailable.
      // One retry only, and never across a session change.
      if (out?.stale === true && out.reason === "superseded" && idKey() === startKey)
        out = await quotaAdapter.refresh().catch(() => null);
      // Known only when this refresh itself succeeded and is current, in the same session;
      // a failed or superseded refresh never returns an older snapshot as if it were fresh.
      const fresh = !!out && out.stale === false && out.known === true && idKey() === startKey;
      const view = fresh ? quotaAdapter.snapshot : null;
      return freeze({ view: view ?? null, known: !!view, stale: !fresh });
    },
    clearQuota: () => quotaAdapter.clearForOperation?.(),
    // A photo (#176) has a page-made "photo:" key as its url and brings its image;
    // the image is used for this one check and never kept here.
    // refs: [{ url, trait, authorized }]. All-or-nothing: references are
    // returned only when every link has evidence; otherwise failures says why
    // for each one, and limits names each link read only in part. Links already checked are not read again; failed ones are,
    // so calling this again is the retry. Never generates.
    async resolveInspiration(refs = [], retained = refs) {
      const settle = settleInspiration;
      if (refs.length === 0) return settle([]);
      const all = (code) => refs.map((r) => ({ url: r?.url ?? r?.source ?? "", code }));
      if (!referenceClient) return settle(all("disabled"));
      if (refs.length > MAX_INSPIRATION) return settle(all("too_many"));
      const identity = identityHolder?.get?.();
      const accountRef = identity?.accountRef;
      const epoch = identity?.epoch;
      if (!accountRef) return settle(all("sign_in_required"));
      const known = checkedFor(accountRef);
      const outcomes = await Promise.all(
        refs.map(async (r) => {
          if (r.authorized !== true) return { code: "permission_required" };
          const trait = r.trait ?? "";
          const kept = checkedEvidence(known, r);
          if (kept) return { evidence: kept };
          const photo = r.url.startsWith("photo:");
          if (photo && !(photos && r.image)) return { code: "photo_failed" };
          const out = photo
            ? await referenceClient.resolvePhoto(r.image)
            : await referenceClient.resolve(r.url);
          return out.status === "resolved"
            ? { evidence: freeze({ ...out.evidence, ...(trait ? { trait } : {}) }) }
            : { code: out.code };
        }),
      );
      // Another account signed in meanwhile: nothing read for the first applies.
      const current = identityHolder?.get?.();
      if (
        current?.accountRef !== accountRef ||
        current?.epoch !== epoch ||
        known !== checked.evidence
      )
        return settle(all("session_changed"));
      const evidence = checkedFor(accountRef);
      const failures = [];
      const limits = [];
      outcomes.forEach((o, i) => {
        const { url } = refs[i];
        if (!o.evidence) return failures.push({ url, code: o.code });
        evidence.set(url, o.evidence);
        const { coverage, pageSampled, stylesSampled } = o.evidence;
        if (coverage === "partial") limits.push({ url, limit: "partial" });
        else if (pageSampled || stylesSampled)
          limits.push({
            url,
            limit: pageSampled ? (stylesSampled ? "page_styles" : "page") : "styles",
          });
      });
      forgetRemoved(evidence, retained);
      // Show successful detections even when a different website fails.
      // Keep the all-or-nothing evidence boundary for Create.
      return freeze({
        ...settle(
          failures,
          outcomes.map((o) => o.evidence),
          limits,
        ),
        detected: outcomes.map(({ evidence }) =>
          evidence ? (evidence.observations?.features ?? []).map((f) => f.id) : null,
        ),
        looks: outcomes.map(({ evidence }) =>
          evidence?.kind === "photo"
            ? { colors: evidence.observations.colors, mood: evidence.observations.mood }
            : null,
        ),
      });
    },
    // What Create uses after consent: only links already checked with these exact notes for
    // the signed-in account. Anything else is "not_checked"; this never reads a website.
    checkedInspiration(refs = []) {
      const accountRef = identityHolder?.get?.()?.accountRef;
      const known = accountRef ? checkedFor(accountRef) : new Map();
      forgetRemoved(known, refs);
      const usable = refs.map((r) => (r?.authorized === true ? checkedEvidence(known, r) : null));
      const failures = refs
        .filter((_, i) => !usable[i])
        .map((r) => ({ url: r?.url ?? "", code: "not_checked" }));
      return settleInspiration(failures, usable);
    },
    // Lets the landing wait for a running account check before it asks for consent or sends.
    settleAccount: async (options) =>
      typeof settleAccount === "function" ? settleAccount(options) : freeze({ ok: true }),
    // Held while the consent dialog is open: a plain focus re-checks the session instead of
    // running the full mount refresh. Returns the release function; releasing twice is safe.
    hold() {
      try {
        const release = typeof holdLifecycle === "function" ? holdLifecycle() : null;
        return typeof release === "function" ? release : () => {};
      } catch {
        return () => {};
      }
    },
  });
}

// Create can be pressed while the account is still being checked (on page load, or again when the
// tab comes back). An unfinished check is not a sign-out: wait for it, then decide. The wait is
// bounded, and it never carries a press made under one displayed account over to another one.
export async function settleAccountCheck({
  whenIdle,
  getIdentity,
  isSignedOut = () => true,
  getDisplayedRef = () => null,
  onWaiting = () => {},
  limitMs = BINDING_CHECK_MS,
  noticeMs = 100,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  const displayedRef = getDisplayedRef();
  let timer = null;
  const limit = new Promise((resolve) => {
    timer = setTimer(() => resolve(false), limitMs);
  });
  // Only a wait someone can notice is mentioned: with no check running this settles at once.
  const notice = setTimer(onWaiting, noticeMs);
  const settled = await Promise.race([
    Promise.resolve()
      .then(whenIdle)
      .then(
        () => true,
        () => true,
      ),
    limit,
  ]);
  clearTimer(timer);
  clearTimer(notice);
  const now = getIdentity();
  if (!now && (!settled || !isSignedOut()))
    return freeze({ ok: false, reason: "account_check_pending" });
  if (now && displayedRef && now.accountRef !== displayedRef)
    return freeze({ ok: false, reason: "account_changed" });
  // Settled without an identity is a real signed-out answer: the caller's own copy says so.
  return freeze({ ok: true });
}

const bootstrappedDocs = new WeakMap(); // doc -> "pending" | "joined" | "failed"
export async function bootstrapStudioJoin(opts = {}) {
  // One join per document: a second bootstrap must not double-intercept
  // buttons, duplicate the quota root, or double-dispatch generation.
  // A flag-off result has no side effects, so a later retry may join;
  // a failure after partial side effects stays fenced.
  const doc = opts.document;
  const trackable = doc && (typeof doc === "object" || typeof doc === "function");
  try {
    if (trackable) {
      if (bootstrappedDocs.has(doc))
        return freeze({ enabled: false, reason: "already_bootstrapped" });
      bootstrappedDocs.set(doc, "pending");
    }
    const result = await bootstrapStudioJoinInner(opts);
    if (trackable) {
      if (result.enabled) bootstrappedDocs.set(doc, "joined");
      else if (result.reason === "canonical_workspace_unavailable")
        bootstrappedDocs.set(doc, "failed");
      else bootstrappedDocs.delete(doc); // flag-off: retry allowed
    }
    return result;
  } catch {
    if (trackable) bootstrappedDocs.set(doc, "failed");
    try {
      (opts.seam ?? opts.window?.__LW_JOIN_SEAM__)?.setWorkspaceUnavailable?.();
      if (opts.document?.documentElement)
        opts.document.documentElement.dataset.workspaceMount = "off";
    } catch {
      /* fail closed regardless */
    }
    return freeze({ enabled: false, reason: "bootstrap_failed" });
  }
}
