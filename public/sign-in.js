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
    const timeout = setTimeout(() => reject(Error("Unavailable")), 10000);
    script.onload = () => {
      clearTimeout(timeout);
      if (window.turnstile?.render) resolve(window.turnstile);
      else reject(Error("Unavailable"));
    };
    script.onerror = () => {
      clearTimeout(timeout);
      reject(Error("Unavailable"));
    };
    document.head.append(script);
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
  try {
    challenge = await client.challenge();
    if (challenge.status !== "challenge") throw Error("Unavailable");
    const issued = challenge;
    const api = await loadProvider();
    status("Complete the security check to continue.");
    widget = api.render($("botChallenge"), {
      sitekey: challenge.siteKey,
      action: challenge.action,
      cData: challenge.intent,
      callback: async (token) => {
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
      },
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
  } catch {
    status("Sign-in unavailable. Cancel before trying again.");
  } finally {
    busy = false;
  }
};
const current = await client.session();
status(
  current.status === "anonymous"
    ? "Ready to sign in."
    : current.status === "authenticated"
      ? "You are signed in. Return to your original Studio tab."
      : "Public sign-in is not available right now.",
);
$("beginSignIn").hidden = current.status !== "anonymous";
if (location.hash === "#signin-failed" && current.status === "anonymous") {
  status("Google sign-in could not be completed. Cancel the previous attempt before trying again.");
  $("beginSignIn").hidden = true;
  $("cancelSignIn").hidden = false;
}
