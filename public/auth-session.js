// Studio authentication transport. No bearer credentials or browser storage.
// Authentication is not an entitlement; callers must keep product gates intact.
const unavailable = () => ({ status: "unavailable" });
const anonymous = () => ({ status: "anonymous" });
const disabled = () => ({ status: "disabled" });

export function createStudioAuth({ fetchImpl = fetch, clock = Date.now } = {}) {
  async function session() {
    try {
      const response = await fetchImpl("/api/auth/session", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (response.status === 404) return disabled();
      if (!response.ok || response.redirected) return unavailable();
      const value = await response.json();
      if (value?.status === "anonymous") return anonymous();
      const expiry = Date.parse(value?.expiresAt);
      const now = clock();
      if (
        value?.status !== "authenticated" ||
        !["member", "founder"].includes(value.actor) ||
        typeof value.expiresAt !== "string" ||
        !Number.isFinite(expiry) ||
        !Number.isFinite(now)
      )
        return unavailable();
      // Local expiry is only a UI hint; the server authorizes every action.
      if (expiry <= now) return { status: "expired" };
      return { status: "authenticated", expiresAt: value.expiresAt };
    } catch {
      return unavailable();
    }
  }

  async function logout() {
    try {
      const response = await fetchImpl("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
        body: "{}",
      });
      if (!response.ok || response.redirected) return unavailable();
      const value = await response.json();
      if (value?.status !== "signed_out") return unavailable();
      const confirmed = await session();
      return confirmed.status === "anonymous" ? confirmed : unavailable();
    } catch {
      // Never claim revocation from a lost or ambiguous acknowledgment.
      return unavailable();
    }
  }

  return Object.freeze({ session, logout });
}
