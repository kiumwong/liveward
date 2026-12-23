// #184 mount guard: identity response must be non-cacheable + expiry
// warning/save-block decisions. Pure logic, no network/secrets.
// Dot 7820783911 / ChatGPT 7820886743: non-cacheable authenticated
// identity response; hide draft on expiry/revocation.
// Round 52: throwing getters / revoked proxies / throwing toString
// in headers or the expiry input fail closed (bad_headers /
// save-blocked + draft hidden), never crash the guard.
export function identityResponseCacheable(headers = {}) {
  // Parse, don't substring-match: a quoted extension (x="no-store"), a
  // lookalike directive (no-store-foo), a cookie VALUE of "httponly", or
  // one HttpOnly cookie hiding a second non-HttpOnly one (array header)
  // must not pass. Duplicate header names combine, as HTTP list headers do.
  const h = {};
  try {
    for (const [k, v] of Object.entries(headers ?? {})) {
      const key = String(k).toLowerCase();
      h[key] = [...(h[key] ?? []), ...(Array.isArray(v) ? v : [v])];
    }
    const directives = (h["cache-control"] ?? [])
      .map(String)
      .join(",")
      .split(",")
      .map((d) => d.trim().toLowerCase().split("=")[0].trim());
    if (!directives.includes("no-store")) return { ok: false, reason: "cacheable_identity" };
    if (directives.includes("public")) return { ok: false, reason: "public_identity" };
    for (const cookie of (h["set-cookie"] ?? []).map(String)) {
      const attrs = cookie
        .split(";")
        .slice(1)
        .map((a) => a.trim().toLowerCase());
      if (!attrs.includes("httponly")) return { ok: false, reason: "cookie_not_httponly" };
    }
  } catch {
    return { ok: false, reason: "bad_headers" };
  }
  return { ok: true };
}
// Save may proceed only with active identity comfortably before expiry;
// inside warn window caller warns + offers export; expired = block+hide.
export function expiryDecision(input = {}) {
  let status, expiresAt, now, warnMs;
  try {
    ({ status, expiresAt, now } = input ?? {});
    warnMs = input?.warnMs ?? 5 * 60_000;
  } catch {
    return { save: false, hideDraft: true, warn: false, reason: "unreadable_identity" };
  }
  if (status !== "active")
    return { save: false, hideDraft: true, warn: false, reason: status ?? "inactive" };
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now))
    return { save: false, hideDraft: true, warn: false, reason: "unknown_expiry" };
  if (expiresAt <= now) return { save: false, hideDraft: true, warn: false, reason: "expired" };
  if (expiresAt - now <= warnMs)
    return { save: true, hideDraft: false, warn: true, offerExport: true, reason: "expiring_soon" };
  return { save: true, hideDraft: false, warn: false, reason: "ok" };
}
