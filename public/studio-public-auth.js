// Public availability is distinct from the legacy test session endpoint.
const mutation = { "Content-Type": "application/json", "X-Liveward-Mutation": "1" };
const secret = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const challengeLifetime = 300000;
const unavailable = () => ({ status: "unavailable" });
export function createPublicAuthClient({ fetchImpl = fetch, origin, clock = Date.now }) {
  async function request(path, body) {
    const response = await fetchImpl(path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...(body === undefined ? {} : { headers: mutation, body: JSON.stringify(body) }),
    });
    if (response.redirected) return unavailable();
    if (response.status === 404) return { status: "disabled" };
    if (!response.ok) return unavailable();
    return await response.json();
  }
  async function availability() {
    try {
      const value = await request("/api/auth/google/public/status");
      return value?.status === "available"
        ? { status: "available" }
        : value?.status === "disabled"
          ? { status: "disabled" }
          : unavailable();
    } catch {
      return unavailable();
    }
  }
  async function readPublicSession() {
    try {
      const value = await request("/api/auth/google/public/session");
      if (value?.status === "disabled") return { status: "disabled" };
      if (
        value?.status === "anonymous" &&
        value.actor === "visitor" &&
        value.expiresAt === null &&
        value.capacity === "unknown" &&
        Object.keys(value).length === 5 &&
        value.capabilities &&
        Object.keys(value.capabilities).length === 4 &&
        ["generate", "refine", "manageInvites", "publish"].every(
          (key) => value.capabilities[key] === false,
        )
      )
        return { status: "anonymous" };
      const expiry = Date.parse(value?.expiresAt);
      if (
        value?.status !== "authenticated" ||
        value.actor !== "member" ||
        !Number.isFinite(expiry) ||
        expiry <= clock()
      )
        return unavailable();
      const result = { status: "authenticated" };
      if (value.profile && typeof value.profile === "object") {
        const safe = (field) => (typeof field === "string" ? field : null);
        result.profile = {
          name: safe(value.profile.name),
          email: safe(value.profile.email),
          email_verified: value.profile.email_verified === true,
          hd: safe(value.profile.hd),
          locale: safe(value.profile.locale),
        };
      }
      return result;
    } catch {
      return unavailable();
    }
  }
  async function session() {
    const enabled = await availability();
    if (enabled.status === "disabled") return enabled;
    const result = await readPublicSession();
    // Provider readiness determines whether anonymous users can sign in, not
    // whether an existing session can be inspected or revoked.
    return enabled.status === "available" || result.status === "authenticated"
      ? result
      : unavailable();
  }
  async function challenge() {
    try {
      if ((await availability()).status !== "available") return unavailable();
      const value = await request("/api/auth/google/public/challenge", {});
      if (
        value?.status !== "challenge" ||
        !secret.test(value.intent ?? "") ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(value.siteKey ?? "") ||
        value.action !== "google_signin" ||
        !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt <= 0
      )
        return unavailable();
      // expiresAt is server time and the server enforces it. Never compare it
      // with this device's clock: one even slightly slow would refuse sign-in.
      // Keep a local deadline of the same maximum length instead.
      return {
        status: "challenge",
        intent: value.intent,
        siteKey: value.siteKey,
        action: value.action,
        expiresAt: clock() + challengeLifetime,
      };
    } catch {
      return unavailable();
    }
  }
  async function start(challenge, token) {
    try {
      if (
        challenge?.status !== "challenge" ||
        challenge.expiresAt <= clock() ||
        !secret.test(challenge.intent ?? "") ||
        typeof token !== "string" ||
        !/^[\x21-\x7e]{1,2048}$/.test(token)
      )
        return unavailable();
      const value = await request("/api/auth/google/public/start", {
        intent: challenge.intent,
        token,
      });
      if (value?.status !== "allocated") return unavailable();
      const u = new URL(value.authorizationUrl);
      const keys = [
        "client_id",
        "redirect_uri",
        "response_type",
        "scope",
        "state",
        "nonce",
        "code_challenge",
        "code_challenge_method",
      ];
      if (
        u.origin !== "https://accounts.google.com" ||
        u.pathname !== "/o/oauth2/v2/auth" ||
        u.username ||
        u.password ||
        u.hash ||
        [...u.searchParams].length !== keys.length ||
        keys.some((k) => u.searchParams.getAll(k).length !== 1) ||
        !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(
          u.searchParams.get("client_id") ?? "",
        ) ||
        u.searchParams.get("redirect_uri") !== origin + "/api/auth/google/callback" ||
        u.searchParams.get("response_type") !== "code" ||
        u.searchParams.get("scope") !== "openid email profile" ||
        u.searchParams.get("code_challenge_method") !== "S256" ||
        ["state", "nonce", "code_challenge"].some((k) => !secret.test(u.searchParams.get(k) ?? ""))
      )
        return unavailable();
      return { status: "allocated", authorizationUrl: u.href };
    } catch {
      return unavailable();
    }
  }
  async function cancel() {
    try {
      return (await request("/api/auth/google/public/cancel", {}))?.status === "cancelled"
        ? { status: "cancelled" }
        : unavailable();
    } catch {
      return unavailable();
    }
  }
  async function logout() {
    try {
      const result = await request("/api/auth/google/public/logout", {});
      if (
        result?.status !== "signed_out" ||
        typeof result !== "object" ||
        Object.keys(result).length !== 1
      )
        return unavailable();
      return (await readPublicSession()).status === "anonymous"
        ? { status: "anonymous" }
        : unavailable();
    } catch {
      return unavailable();
    }
  }
  return Object.freeze({ availability, session, challenge, start, cancel, logout });
}

// Attach to a dedicated account subsection inside the existing profile panel.
// No access to draft content, pilot input, product entitlements or storage.
export function mountPublicAccount({
  client,
  section,
  state,
  signIn,
  landingSignIn,
  refresh,
  logout,
  details,
  win = window,
}) {
  let busy = false;
  let refreshPending = false;
  function showSignIn(visible) {
    signIn.hidden = !visible;
    if (landingSignIn) landingSignIn.hidden = !visible;
  }
  function showProfile(profile) {
    if (!details) return;
    const rows = [
      profile?.name && "Name: " + profile.name,
      profile?.email &&
        "Email: " +
          profile.email +
          (profile.email_verified ? " (Google verified)" : " (not verified)"),
      profile?.hd && "Workspace: " + profile.hd,
      profile?.locale && "Language: " + profile.locale,
    ].filter(Boolean);
    details.textContent = rows.join("\n");
    details.hidden = rows.length === 0;
  }
  async function sync() {
    showProfile(null);
    if (busy) {
      refreshPending = true;
      return;
    }
    busy = true;
    logout.disabled = true;
    state.textContent = "Checking account status…";
    try {
      const result = await client.session();
      if (refreshPending) return;
      section.hidden = result.status === "disabled";
      showSignIn(result.status === "anonymous");
      // An unavailable status is not proof of a revoked session. Keep
      // explicit sign-out reachable without displaying an unverified profile.
      logout.hidden = !["authenticated", "unavailable"].includes(result.status);
      showProfile(result.status === "authenticated" ? result.profile : null);
      state.textContent =
        result.status === "authenticated"
          ? "Signed in with Google. Private saving requires an available workspace. Your saved websites stay private unless you publish them."
          : result.status === "anonymous"
            ? "Sign in or create an account in a separate tab. Your current draft stays here."
            : "Account status unavailable. Refresh to check again.";
    } finally {
      busy = false;
      logout.disabled = false;
      if (refreshPending) {
        refreshPending = false;
        void sync();
      }
    }
  }
  refresh.addEventListener("click", sync);
  logout.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    logout.disabled = true;
    showSignIn(false);
    showProfile(null);
    try {
      const result = await client.logout();
      logout.hidden = result.status === "anonymous";
      state.textContent =
        result.status === "anonymous"
          ? "Signed out. Saved websites remain in your account."
          : "Sign-out could not be confirmed. Refresh account status before retrying.";
      if (result.status === "anonymous") {
        const enabled = await client.availability();
        showSignIn(enabled.status === "available");
      }
    } finally {
      busy = false;
      logout.disabled = false;
      if (refreshPending) {
        refreshPending = false;
        void sync();
      }
    }
  });
  win.addEventListener("focus", sync);
  void sync();
}
