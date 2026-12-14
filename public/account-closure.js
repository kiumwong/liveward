// Account closure controller; only authoritative server status reveals actions.
// An approved, independently reviewed client must supply authoritative status.
export function mountAccountClosure({
  enabled = false,
  client,
  section,
  status,
  begin,
  confirm,
  phrase,
  submit,
  cancel,
  refresh,
  openVerification,
}) {
  section.hidden = true;
  confirm.hidden = true;
  cancel.hidden = true;
  refresh.hidden = true;
  submit.disabled = true;
  phrase.value = "";
  if (enabled !== true || !client) return null;
  let stage = "idle";
  let busy = false;
  let generation = 0;
  function render(message) {
    status.textContent = message;
    begin.hidden = stage !== "idle";
    begin.disabled = busy;
    confirm.hidden = stage !== "verified";
    cancel.hidden = stage !== "waiting" && stage !== "verified";
    refresh.hidden = stage !== "recheck" && stage !== "waiting";
    refresh.disabled = busy;
    cancel.disabled = busy;
    phrase.disabled = busy || stage !== "verified";
    submit.disabled = busy || stage !== "verified" || phrase.value !== "DELETE";
  }
  function reset(message) {
    generation++;
    stage = "idle";
    busy = false;
    phrase.value = "";
    render(message);
  }
  async function sync() {
    if (busy || stage === "closed" || stage === "uncertain") return;
    const request = ++generation;
    try {
      const result = await client.status();
      if (request !== generation) return;
      if (result?.status === "verified" && result?.available === true) {
        stage = "verified";
        section.hidden = false;
        render(
          "Identity verified. Review the consequences and confirm only if you want to proceed.",
        );
      } else if (result?.status === "waiting" && result?.available === true) {
        stage = "waiting";
        phrase.value = "";
        section.hidden = false;
        render(
          "Verification is pending or has been cancelled. Try again after the request expires.",
        );
      } else if (result?.status === "available" && result?.available === true) {
        reset("Verify your Google identity before requesting account closure.");
        section.hidden = false;
      } else {
        reset("Account closure is unavailable.");
        section.hidden = true;
      }
    } catch {
      if (request !== generation) return;
      reset("Account closure is unavailable.");
      section.hidden = true;
    }
  }
  refresh.addEventListener("click", sync);
  begin.addEventListener("click", async () => {
    if (busy || stage !== "idle" || section.hidden) return;
    generation++;
    busy = true;
    render("Starting identity verification…");
    try {
      if (openVerification) openVerification();
      else await client.begin();
      // Opening the separate tab does not establish proof. A successful start
      // alone never unlocks confirmation; only the server status can do so.
      stage = "waiting";
      render("Complete Google verification in the separate tab, then check closure status here.");
    } catch {
      reset("Unable to start verification. No closure was requested.");
    } finally {
      busy = false;
      render(status.textContent);
    }
  });
  phrase.addEventListener("input", () => render(status.textContent));
  cancel.addEventListener("click", async () => {
    if (busy || (stage !== "waiting" && stage !== "verified")) return;
    generation++;
    busy = true;
    phrase.value = "";
    render("Cancelling…");
    try {
      await client.cancel();
      reset("Account closure cancelled.");
    } catch {
      reset("Cancellation could not be confirmed. Check account status before retrying.");
      section.hidden = true;
    }
  });
  submit.addEventListener("click", async () => {
    if (busy || stage !== "verified" || phrase.value !== "DELETE" || section.hidden) return;
    generation++;
    busy = true;
    render("Submitting account closure request…");
    try {
      const result = await client.confirm();
      phrase.value = "";
      if (result?.status === "closed" || result?.status === "closed_pending_confirmation") {
        stage = "closed";
        render(
          result.status === "closed"
            ? "Your account is closed. Permanent data erasure is pending."
            : "Your account is closed. Closure confirmation is pending; do not submit again.",
        );
      } else if (result?.status === "not_closed") {
        stage = "recheck";
        render("Your account was not closed. Check closure status before retrying.");
      } else {
        throw Error("Unconfirmed");
      }
    } catch {
      stage = "uncertain";
      phrase.value = "";
      render(
        "We could not confirm the outcome. Do not submit again until account status is checked.",
      );
    } finally {
      busy = false;
      render(status.textContent);
      if (stage === "closed" || stage === "uncertain") {
        section.dispatchEvent(
          new CustomEvent("liveward:closure-outcome", { bubbles: true, detail: stage }),
        );
      }
      status.focus();
    }
  });
  function suspend() {
    if (stage === "closed" || stage === "uncertain") return;
    generation++;
    phrase.value = "";
    section.hidden = true;
    if (!busy) reset("Account closure is unavailable.");
  }
  return Object.freeze({ sync, suspend });
}
