import { createPublicGoogleStart } from "./public-google-start.mjs";
import { createPublicOAuthAllocator } from "./public-oauth-allocation.mjs";

const secret = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const webClient = /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const denied = (status) => ({ status });

// Unmounted integration candidate. The route adapter supplies a trusted cookie
// context (not request JSON), an existing challenge lookup, and a verifier.
// Until prior-session binding exists, this slice only starts from a browser
// without an account session cookie, and never authorizes a callback.
export function createPublicGoogleStartIntegration({
  enabled = false,
  origin,
  clientId,
  clock = Date.now,
  db,
  policy,
  lookupChallenge,
  verifyChallenge,
  createIntent,
  digestState,
}) {
  return async (request, context) => {
    if (enabled !== true) return denied("disabled");
    try {
      if (!webClient.test(clientId ?? "")) return denied("unavailable");
      if (context?.hasAccountCookie !== false || !secret.test(context.browserDigest ?? ""))
        return denied("denied");
      // Keep the authorization URL request-local. It must not be exposed if
      // an insert fails or commits without a confirmed acknowledgement.
      let authorizationUrl;
      const allocateFlow = createPublicOAuthAllocator({
        db,
        clock,
        policy,
        createFlow: async () => {
          const intent = await createIntent(Math.floor(clock() / 1000));
          if (
            !secret.test(intent?.state ?? "") ||
            !secret.test(intent?.nonce ?? "") ||
            !secret.test(intent?.verifier ?? "") ||
            !secret.test(intent?.challenge ?? "") ||
            intent.challengeMethod !== "S256" ||
            !Number.isSafeInteger(intent.expiresAt)
          )
            throw Error("Invalid OAuth intent");
          const stateDigest = await digestState(intent.state);
          if (!secret.test(stateDigest ?? "")) throw Error("Invalid state digest");
          const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
          target.search = new URLSearchParams({
            client_id: clientId,
            redirect_uri: origin + "/api/auth/google/callback",
            response_type: "code",
            scope: "openid email profile",
            state: intent.state,
            nonce: intent.nonce,
            code_challenge: intent.challenge,
            code_challenge_method: "S256",
          }).toString();
          authorizationUrl = target.href;
          return {
            stateDigest,
            verifier: intent.verifier,
            nonce: intent.nonce,
            expiresAt: intent.expiresAt * 1000,
          };
        },
      });
      const start = createPublicGoogleStart({
        enabled,
        origin,
        clock,
        lookupChallenge,
        verifyChallenge,
        allocateFlow,
      });
      const result = await start(request, context.browserDigest);
      if (result.status !== "allocated") return denied(result.status);
      if (!authorizationUrl) return denied("unavailable");
      return { status: "allocated", authorizationUrl };
    } catch {
      return denied("unavailable");
    }
  };
}
