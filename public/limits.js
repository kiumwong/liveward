// Limit screens (#117 item 16). Pure helpers: map a generation error code
// to the notice the Studio shows, and warn when few attempts are left.
// Only `pilot_limit` exists on the Worker today. `user_limit` (5 a day per
// signed-in person), `guest_limit` (this guest used their 1) and
// `guest_pool_limit` (the shared guest pool of 5 a day is used up) are the
// codes the sign-in and guest-gate work will return. Gate (LW120 Muse): the
// server must not return the guest codes until that PR adds an in-panel
// sign-in action and re-reviews this copy.
export const LOW_ATTEMPTS = 3;

// Next midnight UTC after `now`, with its weekday, in the viewer's own time
// zone, so "today or tomorrow" is never ambiguous. It uses the device clock;
// a server-sent resetAt is a later improvement.
export function nextResetLabel(now = Date.now(), locale, timeZone) {
  const d = new Date(now);
  const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  const options = { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat(locale, options).format(new Date(reset));
}

// Every limit is checked before the model runs, so a blocked try never
// counts (LW120 Muse P2-9).
const NOT_COUNTED = "This try didn't use a generation.";
// State-honest (LW120 Muse P1): Studio publishing is off in V0.5.2 and
// photo swapping isn't on main yet, so neither is promised. When
// publishing returns for signed-in accounts, the publish line comes back
// for user_limit only, with a test. Owner: Claude, with the publishing PR.
const KEEP_WORKING = "You can still edit the text and HTML and export what you have.";
const GUEST_KEEP_WORKING =
  "You can still edit the text and HTML and export what you have. Sign in to save your work.";

export function limitNotice(code, now = Date.now(), locale, timeZone) {
  const reset = "Resets " + nextResetLabel(now, locale, timeZone) + ".";
  if (code === "pilot_limit")
    return {
      title: "Today's shared free generations are used up",
      body:
        "During the pilot everyone shares 25 free generations a day. " +
        NOT_COUNTED +
        " " +
        KEEP_WORKING,
      reset,
    };
  if (code === "user_limit")
    return {
      title: "You've used your 5 generations for today",
      body: NOT_COUNTED + " " + KEEP_WORKING,
      reset,
    };
  if (code === "guest_limit")
    return {
      title: "Sign in to keep generating",
      body:
        "Guests get one free generation. Sign in with Google for up to 5 a day. " +
        NOT_COUNTED +
        " " +
        GUEST_KEEP_WORKING,
      reset: "",
      action: "sign_in",
    };
  if (code === "guest_pool_limit")
    return {
      title: "Today's free guest generations are used up",
      body:
        "Guests share 5 free generations a day during the pilot. Sign in with Google for up to 5 of your own a day. " +
        NOT_COUNTED +
        " " +
        GUEST_KEEP_WORKING,
      reset,
      action: "sign_in",
    };
  return null;
}

// Short warning for the metrics line, or "" when there is nothing to say.
// `attemptsRemaining` is the shared pilot pool today, so the warning says so
// (LW120 Muse P2-5). When per-person caps land, the server must say which
// cap the number counts and this copy must name it.
export function attemptsWarning(remaining) {
  if (!Number.isInteger(remaining) || remaining < 0 || remaining > LOW_ATTEMPTS) return "";
  if (remaining === 0) return "No shared pilot generations left today (UTC).";
  return remaining === 1
    ? "1 shared pilot generation left today (UTC)."
    : remaining + " shared pilot generations left today (UTC).";
}
