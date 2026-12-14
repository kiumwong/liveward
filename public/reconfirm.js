import { createAccountClosureClient } from "./account-closure-client.js";

// The return hash is only navigation context; server status is authoritative.
export async function mountClosureVerificationPage({ client, status, begin, hash }) {
  begin.hidden = true;
  let ready = false;
  begin.addEventListener("click", async () => {
    if (!ready) return;
    ready = false;
    begin.hidden = true;
    status.textContent = "Opening Google verification…";
    try {
      await client.begin();
    } catch {
      status.textContent =
        "Verification could not be started. Return to your original Studio tab to check status.";
    }
  });
  try {
    const result = await client.status();
    if (result?.available !== true) throw Error("Unavailable");
    if (result.status === "verified") {
      status.textContent =
        "Identity verified. Return to your original Studio tab to review account closure.";
    } else if (hash === "#failed" || hash === "#complete" || result.status === "waiting") {
      status.textContent =
        "Verification is not confirmed. Return to your original Studio tab to check status.";
    } else if (result.status === "available") {
      ready = true;
      begin.hidden = false;
      status.textContent = "Ready to verify your identity with Google.";
    } else {
      throw Error("Unavailable");
    }
  } catch {
    status.textContent = "Account verification is unavailable. Return to your original Studio tab.";
  }
}

if (typeof document !== "undefined") {
  void mountClosureVerificationPage({
    client: createAccountClosureClient({
      origin: location.origin,
      navigate: (url) => location.assign(url),
    }),
    status: document.getElementById("verificationStatus"),
    begin: document.getElementById("beginVerification"),
    hash: location.hash,
  });
}
