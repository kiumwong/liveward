// Public availability is distinct from the legacy test session endpoint.
const mutation = { "Content-Type": "application/json", "X-Liveward-Mutation": "1" };
const secret = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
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
  async function session() {
    try {
      const enabled = await availability();
      if (enabled.status !== "available") return enabled;
      const value = await request("/api/auth/google/public/session");
      if (value?.status === "anonymous") return { status: "anonymous" };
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
        value.expiresAt <= clock() ||
        value.expiresAt - clock() > 300000
      )
        return unavailable();
      return {
        status: "challenge",
        intent: value.intent,
        siteKey: value.siteKey,
        action: value.action,
        expiresAt: value.expiresAt,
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
      if ((await availability()).status !== "available") return unavailable();
      if ((await request("/api/auth/google/public/logout", {}))?.status !== "signed_out")
        return unavailable();
      return (await session()).status === "anonymous" ? { status: "anonymous" } : unavailable();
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
  closure,
  win = window,
}) {
  let busy = false;
  let closureTerminal = false;
  function showSignIn(visible) {
    signIn.hidden = !visible;
    if (landingSignIn) landingSignIn.hidden = !visible;
  }
  function showProfile(profile) {
    if (!details) return;
    const rows = [
      profile?.name,
      profile?.email &&
        (profile.email_verified ? profile.email + " (Google verified)" : profile.email),
      profile?.hd && "Workspace: " + profile.hd,
      profile?.locale && "Language: " + profile.locale,
    ].filter(Boolean);
    details.textContent = rows.join("\n");
    details.hidden = rows.length === 0;
  }
  // A terminal closure outcome only restricts this tab's account UI.
  // It grants no authority and must not be used as server-side session evidence.
  section.addEventListener("liveward:closure-outcome", (event) => {
    if (event.detail !== "closed" && event.detail !== "uncertain") return;
    closureTerminal = true;
    showProfile(null);
    showSignIn(false);
    logout.hidden = true;
    refresh.hidden = true;
    state.textContent =
      event.detail === "closed"
        ? "Account closed. Your current draft is unchanged."
        : "Account status uncertain. Do not repeat the closure request.";
  });
  async function sync() {
    if (busy || closureTerminal) return;
    busy = true;
    try {
      const result = await client.session();
      if (closureTerminal) return;
      section.hidden = result.status === "disabled";
      showSignIn(result.status === "anonymous");
      logout.hidden = result.status !== "authenticated";
      showProfile(result.status === "authenticated" ? result.profile : null);
      state.textContent =
        result.status === "authenticated"
          ? "Signed in with Google. Account saving and publishing are not available yet."
          : result.status === "anonymous"
            ? "Sign in or create an account in a separate tab. Your current draft stays here."
            : "Account status unavailable. Refresh to check again.";
      if (result.status === "authenticated") await closure?.sync();
      else closure?.suspend();
    } finally {
      busy = false;
    }
  }
  refresh.addEventListener("click", sync);
  logout.addEventListener("click", async () => {
    if (busy || closureTerminal) return;
    busy = true;
    logout.disabled = true;
    showSignIn(false);
    showProfile(null);
    closure?.suspend();
    try {
      const result = await client.logout();
      if (closureTerminal) return;
      logout.hidden = result.status === "anonymous";
      showSignIn(result.status === "anonymous");
      state.textContent =
        result.status === "anonymous"
          ? "Signed out. Your current draft is unchanged."
          : "Sign-out could not be confirmed. Refresh account status before retrying.";
    } finally {
      busy = false;
      logout.disabled = false;
    }
  });
  win.addEventListener("focus", sync);
  void sync();
}
