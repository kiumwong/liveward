// Draft client; intentionally not mounted in Studio.
// Navigation is injected so the approved UI can preserve the current draft.
const root = "/api/auth/account/closure/";
const start = "/api/auth/google/reconfirm/start";
const secret = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const mutation = { "Content-Type": "application/json", "X-Liveward-Mutation": "1" };

function verifiedUrl(value, origin) {
  const url = new URL(value);
  const params = url.searchParams;
  const keys = [
    "client_id",
    "redirect_uri",
    "response_type",
    "scope",
    "state",
    "nonce",
    "code_challenge",
    "code_challenge_method",
    "prompt",
    "claims",
  ];
  if (
    url.origin !== "https://accounts.google.com" ||
    url.pathname !== "/o/oauth2/v2/auth" ||
    url.username ||
    url.password ||
    url.hash ||
    [...params].length !== keys.length ||
    keys.some((key) => params.getAll(key).length !== 1) ||
    !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(params.get("client_id")) ||
    params.get("redirect_uri") !== origin + "/api/auth/google/reconfirm/callback" ||
    params.get("response_type") !== "code" ||
    params.get("scope") !== "openid" ||
    params.get("prompt") !== "select_account" ||
    params.get("code_challenge_method") !== "S256" ||
    params.get("claims") !== JSON.stringify({ id_token: { auth_time: { essential: true } } }) ||
    ["state", "nonce", "code_challenge"].some((key) => !secret.test(params.get(key)))
  )
    throw Error("Invalid verification URL");
  return url.href;
}

export function createAccountClosureClient({ origin, fetchImpl = fetch, navigate }) {
  async function request(path, body, confirmation = false) {
    const response = await fetchImpl(path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...(body === undefined ? {} : { headers: mutation, body: JSON.stringify(body) }),
    });
    if (response.redirected || (!response.ok && !(confirmation && response.status === 409)))
      throw Error("Account action unavailable");
    const value = await response.json();
    if (!confirmation) return value;
    const expected = {
      200: ["closed"],
      202: ["closed_pending_confirmation"],
      409: ["not_closed", "unconfirmed"],
    };
    if (!expected[response.status]?.includes(value?.status)) throw Error("Closure unconfirmed");
    return { status: value.status };
  }
  return Object.freeze({
    async status() {
      const value = await request(root + "status");
      if (value?.available !== true || !["available", "waiting", "verified"].includes(value.status))
        return { available: false };
      return { available: true, status: value.status };
    },
    async begin() {
      const value = await request(start, {});
      if (value?.status !== "allocated" || typeof navigate !== "function")
        throw Error("Verification unavailable");
      const url = verifiedUrl(value.authorizationUrl, origin);
      await navigate(url);
    },
    async cancel() {
      const value = await request(root + "cancel", {});
      if (value?.status !== "cancelled") throw Error("Cancellation unconfirmed");
    },
    async confirm() {
      return request(root + "confirm", { confirmation: "DELETE" }, true);
    },
  });
}
