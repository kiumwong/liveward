import { workspaceModeAllowed } from "./workspace-production-policy.mjs";
// Offline #76 dispatch boundary. Never mount without the canonical atomic
// public-account ledger and a server-validated preparation/dispatch adapter.
import { allowSessionMutation } from "./auth/request-security.mjs";
import { digestToken } from "./auth/session.mjs";
import { validateManifest } from "./section.mjs";
import { revisionProblems } from "./section-rules.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const accountRefPattern = /^w1_[A-Za-z0-9_-]{43}$/;
const cookieName = "__Host-liveward_session";
const unknown = () => ({ status: "unknown" });
const refused = (status) => ({ status });
export const completeDocument = (html) =>
  typeof html === "string" &&
  html.length <= 160000 &&
  /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(html) &&
  /<\/html>\s*$/i.test(html);

async function sessionDigest(request) {
  const cookies = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.split("=", 1)[0].trim() === cookieName);
  if (cookies.length !== 1 || !cookies[0].startsWith(cookieName + "=")) return null;
  return digestToken(cookies[0].slice(cookieName.length + 1));
}

// These are server-prepared values, not caller-provided policy fields. Snapshot
// exactly what dispatch will consume before the first asynchronous operation.
function snapshot(prepared) {
  const { html, modelId, messages, completionParam, maxTokens, neurons, structured } =
    prepared ?? {};
  if (
    (structured !== undefined && (structured !== true || html !== null)) ||
    (html !== null && !completeDocument(html)) ||
    typeof modelId !== "string" ||
    !modelId ||
    modelId.length > 128 ||
    !["max_tokens", "max_completion_tokens"].includes(completionParam) ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1 ||
    !Number.isSafeInteger(neurons) ||
    neurons < 1 ||
    !Array.isArray(messages) ||
    messages.length !== 2 ||
    messages[0]?.role !== "system" ||
    messages[1]?.role !== "user" ||
    messages.some((message) => typeof message.content !== "string" || !message.content)
  )
    return null;
  // A section-based request counts as an ordinary generation. The flag is
  // present only when true, so the fingerprint of every HTML request is
  // unchanged.
  return Object.freeze({
    ...(structured === true ? { structured: true } : {}),
    kind: html === null ? "generate" : "refine",
    modelId,
    completionParam,
    maxTokens,
    neurons,
    messages: Object.freeze(messages.map(({ role, content }) => Object.freeze({ role, content }))),
  });
}

// Rebuilds the unsaved candidate revision from plain data and checks it
// against the section contract and the editor's own rules. Returns null on
// any mismatch, so a malformed provider result is never delivered.
function structuredRevision(value) {
  try {
    if (
      !value ||
      typeof value !== "object" ||
      Object.keys(value).sort().join(",") !== "id,sectionContractVersion,sections" ||
      value.id !== "draft" ||
      !Array.isArray(value.sections)
    )
      return null;
    const revision = JSON.parse(JSON.stringify(value));
    validateManifest(revision);
    return revisionProblems(revision).length ? null : revision;
  } catch {
    return null;
  }
}

async function fingerprint(operationId, input) {
  // Operation UUID salts the hash and keeps retries of this exact operation
  // stable across session rotation. The ledger never gets message content.
  const bytes = new TextEncoder().encode(JSON.stringify(["lw-free-v1", operationId, input]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "v1:" + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function matches(receipt, context, status) {
  return (
    receipt?.status === status &&
    receipt.operationId === context.operationId &&
    receipt.attemptId === context.attemptId &&
    receipt.day === context.day &&
    receipt.fingerprint === context.fingerprint &&
    receipt.kind === context.kind &&
    receipt.neurons === context.neurons &&
    receipt.accountId === context.accountId &&
    receipt.sessionDigest === context.sessionDigest
  );
}

// The trusted ledger port owns all database predicates and state transitions.
// "reserved" and "claimed" MUST mean this invocation's newly committed write,
// not an existing row/readback. Neither a catch nor a retry grants a permit.
// Shared ingress check for the test HTTP adapter and orchestrator. The
// returned digest is internal-only, never part of a wire response.
export async function inspectAccountGenerationRequest({ mode, request, studioOrigin }) {
  if (!workspaceModeAllowed(mode)) return refused("disabled");
  try {
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.pathname !== "/api/generate" ||
      url.search ||
      request.headers.has("Authorization") ||
      !allowSessionMutation(request, studioOrigin)
    )
      return refused("forbidden");
    const operationId = request.headers.get("X-Liveward-Operation");
    if (!uuid.test(operationId ?? "")) return refused("invalid_operation");
    const accountRef = request.headers.get("X-Liveward-Account-Ref");
    if (!accountRefPattern.test(accountRef ?? "")) return refused("session_changed");
    const digest = await sessionDigest(request);
    if (!digest) return refused("sign_in_required");
    return { status: "valid", operationId, sessionDigest: digest, accountRef };
  } catch {
    return unknown();
  }
}

export async function runAccountGeneration({
  mode,
  request,
  studioOrigin,
  prepared,
  ledger,
  accountBinding,
  dispatch,
  verifyDelivery,
  expectedIngress,
  // Set for a model only some accounts may use; checked before anything is reserved.
  admitAccount = null,
}) {
  if (!workspaceModeAllowed(mode)) return refused("disabled");
  try {
    // Freeze server-validated model input before awaiting ingress hashing.
    const input = snapshot(prepared);
    const ingress = await inspectAccountGenerationRequest({ mode, request, studioOrigin });
    if (ingress.status !== "valid") return refused(ingress.status);
    if (
      expectedIngress &&
      (ingress.operationId !== expectedIngress.operationId ||
        ingress.sessionDigest !== expectedIngress.sessionDigest ||
        ingress.accountRef !== expectedIngress.accountRef)
    )
      return refused("forbidden");
    if (!input) return refused("invalid_input");
    if (
      typeof accountBinding?.authorize !== "function" ||
      typeof ledger?.reserve !== "function" ||
      typeof ledger?.claim !== "function" ||
      typeof ledger?.finish !== "function" ||
      typeof dispatch !== "function" ||
      typeof verifyDelivery !== "function"
    )
      return refused("unavailable");
    const { operationId, sessionDigest: digest, accountRef } = ingress;
    // The same opaque display namespace as private workspace Save. It is
    // not a credential: authorize joins the cookie to the current public
    // session and resolves the server-side account ID. A browser account
    // switch between capture and fetch must not send another user's draft.
    const binding = await accountBinding.authorize(request.headers.get("Cookie"), accountRef);
    if (binding?.status === "anonymous") return refused("sign_in_required");
    if (binding?.status === "session_changed") return refused("session_changed");
    if (
      binding?.status !== "authenticated" ||
      binding.accountRef !== accountRef ||
      typeof binding.accountId !== "string" ||
      !uuid.test(binding.accountId) ||
      typeof binding.expiresAt !== "string" ||
      !(Date.parse(binding.expiresAt) > Date.now())
    )
      return unknown();
    const accountId = binding.accountId;
    const admitted = admitAccount ? await admitAccount(accountId) : "admitted";
    // Nothing is reserved or sent: the chosen model has no free requests left today.
    if (admitted === "used_up") return { status: "limit", reason: "shared_compute" };
    if (admitted !== "admitted") return refused("forbidden");
    const checked = await inspectAccountGenerationRequest({ mode, request, studioOrigin });
    if (
      checked.status !== "valid" ||
      checked.operationId !== operationId ||
      checked.sessionDigest !== digest ||
      checked.accountRef !== accountRef
    )
      return refused("session_changed");
    const context = Object.freeze({
      operationId,
      attemptId: crypto.randomUUID(),
      sessionDigest: digest,
      accountId,
      fingerprint: await fingerprint(operationId, input),
      kind: input.kind,
      neurons: input.neurons,
    });
    // No caller account ID, day, role, quota or provider override. Reserve
    // MUST derive the owner from current public OAuth provenance INSIDE its
    // atomic SQL write and require it to equal this server-verified accountId.
    const reservation = await ledger.reserve(context);
    if (
      reservation?.status === "active" ||
      (reservation?.status === "limit" && reservation.reason !== undefined)
    ) {
      const reason = reservation.reason;
      const active = reservation.status === "active";
      if (
        !active &&
        !(
          reason === "shared_attempts" ||
          reason === "shared_compute" ||
          reason === "testing_attempts" ||
          (reason === "personal_generate" && input.kind === "generate") ||
          (reason === "personal_refine" && input.kind === "refine")
        )
      )
        return unknown();
      const latest = await inspectAccountGenerationRequest({ mode, request, studioOrigin });
      if (latest.status === "unknown") return unknown();
      if (
        latest.status !== "valid" ||
        latest.operationId !== operationId ||
        latest.sessionDigest !== digest ||
        latest.accountRef !== accountRef
      )
        return refused("session_changed");
      const delivery = await verifyDelivery(Object.freeze({ accountId, sessionDigest: digest }));
      if (delivery !== "authorized")
        return delivery === "session_changed" ? refused("session_changed") : unknown();
      return active ? refused("active") : { status: "limit", reason };
    }
    if (
      ["sign_in_required", "session_changed", "limit", "active", "conflict", "replay"].includes(
        reservation?.status,
      )
    )
      return refused(reservation.status);
    if (reservation?.accountId !== accountId) return unknown();
    if (typeof reservation.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(reservation.day))
      return unknown();
    const bound = Object.freeze({
      ...context,
      day: reservation.day,
    });
    if (!matches(reservation, bound, "reserved")) return unknown();
    // Claim must atomically recheck public provenance, owner, fingerprint,
    // original UTC day, active operation and current session expiry/revocation.
    const claim = await ledger.claim(bound);
    if (!matches(claim, bound, "claimed")) return unknown();

    let outcome;
    try {
      outcome = await dispatch(input);
    } catch {
      outcome = null;
    }
    const html = outcome?.html;
    // A section-based result must carry its exact validated revision; an
    // HTML result must carry none. Anything else is treated as unknown.
    const revision = input.structured === true ? structuredRevision(outcome?.revision) : null;
    const shapeOk = input.structured === true ? revision !== null : outcome?.revision === undefined;
    const terminal =
      outcome?.status === "completed" && completeDocument(html) && shapeOk
        ? "completed"
        : outcome?.status === "failed_counted"
          ? "failed_counted"
          : "unknown";
    // Never supply output or prompt to the ledger; unknown remains charged
    // and unresolved. No release, fallback or automatic retry in this lane.
    const settled = await ledger.finish(Object.freeze({ ...bound, terminal }));
    if (!matches(settled, bound, "settled") || settled.terminal !== terminal) return unknown();
    if (terminal === "completed") {
      // Settle first, even when the original account is no longer current.
      // Do not use the earlier claim as permission to disclose output.
      const latest = await inspectAccountGenerationRequest({ mode, request, studioOrigin });
      if (latest.status === "unknown") return unknown();
      if (
        latest.status !== "valid" ||
        latest.operationId !== bound.operationId ||
        latest.sessionDigest !== bound.sessionDigest ||
        latest.accountRef !== accountRef
      )
        return refused("session_changed");
      const delivery = await verifyDelivery(
        Object.freeze({
          accountId: bound.accountId,
          sessionDigest: bound.sessionDigest,
        }),
      );
      if (delivery === "authorized")
        return revision ? { status: "completed", html, revision } : { status: "completed", html };
      return delivery === "session_changed" ? refused("session_changed") : unknown();
    }
    // Why a Gemini call failed (gemini-testing.mjs); other models give no reason.
    return terminal === "failed_counted" && /^ai_[a-z]{1,20}$/.test(outcome?.reason)
      ? { status: terminal, reason: outcome.reason }
      : refused(terminal);
  } catch {
    return unknown();
  }
}
