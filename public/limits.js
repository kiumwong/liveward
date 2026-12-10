// Limit screens (#117 item 16). Pure helpers: map a generation error code
// to the notice the Studio shows, and warn when few attempts are left.
// Only `pilot_limit` exists on the Worker today. `user_limit` (5 a day per
// signed-in person) and `guest_limit` (1 per guest, from a pool of 5 a day)
// are the codes the sign-in and guest-gate work will return; their copy is
// ready here so those PRs only add the server side.
export const LOW_ATTEMPTS = 3;

// Next midnight UTC after `now`, formatted in the viewer's own time zone.
export function nextResetLabel(now = Date.now(), locale, timeZone) {
  const d = new Date(now);
  const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  const options = { hour: "numeric", minute: "2-digit", timeZoneName: "short" };
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat(locale, options).format(new Date(reset));
}

const KEEP_WORKING =
  "You can still edit the text and HTML, swap photos, export or publish what you have.";

export function limitNotice(code, now = Date.now(), locale, timeZone) {
  const reset = "Resets at " + nextResetLabel(now, locale, timeZone) + ".";
  if (code === "pilot_limit")
    return {
      title: "Today's free generations are used up",
      body:
        "Liveward shares a small daily allowance across everyone during the pilot. " + KEEP_WORKING,
      reset,
    };
  if (code === "user_limit")
    return {
      title: "You've used your 5 generations for today",
      body: KEEP_WORKING,
      reset,
    };
  if (code === "guest_limit")
    return {
      title: "Sign in to keep generating",
      body:
        "Guests get one free generation. Sign in with Google to get more each day. " + KEEP_WORKING,
      reset: "",
    };
  return null;
}

// Short warning for the metrics line, or "" when there is nothing to say.
export function attemptsWarning(remaining) {
  if (!Number.isInteger(remaining) || remaining < 0 || remaining > LOW_ATTEMPTS) return "";
  if (remaining === 0) return "No generations left today.";
  return remaining === 1 ? "1 generation left today." : remaining + " generations left today.";
}
