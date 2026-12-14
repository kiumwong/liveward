// Public-mode HTTP callback. Dependencies are trusted server factories only.
// Do not mount before public challenge/start/cancel/logout and session routing
// are ready. Existing controlled flow cookie and route remain unchanged.
const flowCookie = "__Host-liveward_public_oauth";
const sessionCookie = "__Host-liveward_session";
const clearFlow = `${flowCookie}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
function cookieValues(request, name) {
  return (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.split("=", 1)[0].trim() === name)
    .map((v) => (v.startsWith(name + "=") ? v.slice(name.length + 1) : ""));
}
function response(status, location, cookies = []) {
  const headers = new Headers({
    "Cache-Control": "no-store, private",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  if (location) headers.set("Location", location);
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(null, { status, headers });
}
const failed = () => response(303, "/sign-in.html#signin-failed");
export function createPublicGoogleCallbackRoute({
  mode,
  origin,
  clientId,
  clientSecret,
  store,
  createGoogleCallback,
  digestToken,
  issueSession,
  fetchImpl = fetch,
  clock = Date.now,
}) {
  return async function handle(request) {
    if (mode !== "public") return response(404);
    try {
      const url = new URL(request.url);
      if (
        new URL(origin).protocol !== "https:" ||
        new URL(origin).origin !== origin ||
        url.origin !== origin ||
        url.pathname !== "/api/auth/google/callback"
      )
        return response(404);
      if (request.method !== "GET") return response(405);
      if (
        !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId ?? "") ||
        typeof clientSecret !== "string" ||
        !clientSecret
      )
        return response(503);
      const rawFlow = cookieValues(request, flowCookie);
      // No existing account cookie (including malformed/duplicate cookies).
      // Account switching and prior-session rotation require a separate fence.
      if (
        rawFlow.length !== 1 ||
        cookieValues(request, sessionCookie).length !== 0 ||
        url.searchParams.has("error") ||
        url.searchParams.getAll("state").length !== 1 ||
        url.searchParams.getAll("code").length !== 1
      )
        return failed();
      const rawState = url.searchParams.get("state");
      const [stateDigest, browserDigest] = await Promise.all([
        digestToken(rawState),
        digestToken(rawFlow[0]),
      ]);
      if (!stateDigest || !browserDigest) return failed();
      const callback = createGoogleCallback({
        clientId,
        clientSecret,
        includeProfile: true,
        studioOrigin: origin,
        fetchImpl,
        clock: () => Math.floor(clock() / 1000),
        consumeIntent: async ({ state, sessionDigest, handoffId, now }) => {
          if (
            (await digestToken(state)) !== stateDigest ||
            sessionDigest !== browserDigest ||
            handoffId !== stateDigest
          )
            return null;
          return store.consume({ mode: "public", stateDigest, browserDigest, now: now * 1000 });
        },
      });
      const result = await callback({
        state: rawState,
        code: url.searchParams.get("code"),
        sessionDigest: browserDigest,
        handoffId: stateDigest,
      });
      if (
        result?.status !== "identity_verified" ||
        result.handoffId !== stateDigest ||
        result.sessionDigest !== browserDigest ||
        result.identity?.issuer !== "https://accounts.google.com" ||
        typeof result.identity.subject !== "string" ||
        !/^[\x21-\x7e]{1,255}$/.test(result.identity.subject)
      )
        return failed();
      const now = clock();
      const session = await issueSession({
        principal: { kind: "account", id: result.identity.subject },
        previousToken: null,
        now,
        expiresAt: now + 3600000,
        store: {
          rotate: ({ digest, previousDigest, now, expiresAt }) =>
            store.commit({
              mode: "public",
              stateDigest,
              browserDigest,
              identity: result.identity,
              previousDigest,
              sessionDigest: digest,
              now,
              expiresAt,
            }),
        },
      });
      return response(303, "/sign-in.html#complete", [session, clearFlow]);
    } catch {
      return failed();
    }
  };
}
