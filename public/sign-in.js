import { createPublicAuthClient } from "/studio-public-auth.js";
const client = createPublicAuthClient({ origin: location.origin });
const $ = (id) => document.getElementById(id);
const status = (text) => {
  $("accountStatus").textContent = text;
};
let widget = null,
  busy = false,
  challenge = null,
  provider = null;
function loadProvider() {
  if (provider) return provider;
  provider = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(Error("Unavailable"));
    };
    const timeout = setTimeout(fail, 10000);
    script.onload = () => {
      clearTimeout(timeout);
      if (typeof window.turnstile?.render === "function") resolve(window.turnstile);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    // Do not cache a failed load forever; explicit cancellation can permit a new attempt.
    provider = null;
    throw error;
  });
  return provider;
}
function clearWidget() {
  if (widget !== null) {
    window.turnstile?.remove(widget);
    widget = null;
  }
  challenge = null;
  $("googleContinue").hidden = true;
  $("googleContinue").removeAttribute("href");
}
async function cancel() {
  if (busy) return;
  busy = true;
  $("cancelSignIn").disabled = true;
  clearWidget();
  const result = await client.cancel();
  status(
    result.status === "cancelled"
      ? "Sign-in cancelled. Return to Studio or try again."
      : "Cancellation could not be confirmed. Return to Studio and check your account status.",
  );
  $("beginSignIn").hidden = result.status !== "cancelled";
  $("cancelSignIn").hidden = result.status === "cancelled";
  $("cancelSignIn").disabled = false;
  busy = false;
}
$("cancelSignIn").onclick = cancel;
$("beginSignIn").onclick = async () => {
  if (busy) return;
  busy = true;
  $("beginSignIn").hidden = true;
  $("cancelSignIn").hidden = false;
  let stage = "challenge";
  try {
    challenge = await client.challenge();
    if (challenge.status !== "challenge") throw Error("Unavailable");
    const issued = challenge;
    stage = "provider";
    const api = await loadProvider();
    stage = "render";
    widget = api.render($("botChallenge"), {
      sitekey: challenge.siteKey,
      action: challenge.action,
      cData: challenge.intent,
      callback: (token) => queueMicrotask(() => void complete(token)),
      "error-callback": () => {
        if (challenge === issued) {
          challenge = null;
          status("Security check unavailable. Cancel before trying again.");
        }
      },
      "expired-callback": () => {
        if (challenge === issued) {
          challenge = null;
          status("Security check expired. Cancel before trying again.");
        }
      },
    });
    if (challenge === issued) status("Complete the security check to continue.");
    async function complete(token) {
      if (busy || challenge !== issued) return;
      busy = true;
      const current = challenge;
      challenge = null;
      $("cancelSignIn").disabled = true;
      try {
        const result = await client.start(current, token);
        if (result.status !== "allocated") throw Error("Unavailable");
        $("googleContinue").href = result.authorizationUrl;
        $("googleContinue").hidden = false;
        status("Security check complete. Continue with Google.");
      } catch {
        status("Sign-in could not be started. Cancel before trying again.");
      } finally {
        busy = false;
        $("cancelSignIn").disabled = false;
      }
    }
  } catch {
    const message =
      stage === "challenge"
        ? "Sign-in challenge unavailable."
        : stage === "provider"
          ? "Security check service could not load."
          : "Security check could not be displayed.";
    status(message + " Cancel before trying again.");
  } finally {
    busy = false;
  }
};
const current = await client.session();
if (current.status === "authenticated") {
  $("accountHeading").textContent = "Welcome back";
  $("signInIntro").hidden = true;
  $("returnStudio").textContent = "Continue in Studio";
  $("returnStudio").classList.add("primary");
  $("returnProjects").hidden = false;
}
status(
  current.status === "anonymous"
    ? "Ready to sign in."
    : current.status === "authenticated"
      ? "You are signed in. Continue your idea or open a saved website."
      : "Public sign-in is not available right now.",
);
$("beginSignIn").hidden = current.status !== "anonymous";
if (location.hash === "#signin-failed" && current.status === "anonymous") {
  status("Google sign-in could not be completed. Cancel the previous attempt before trying again.");
  $("beginSignIn").hidden = true;
  $("cancelSignIn").hidden = false;
}
