// Task 9 — single live-region announcement prep (flag default-off).
// One region, deduped: the same message never announces twice in the
// window; conflict/unknown interrupt politely-queued copy. The real
// SR pass (studio-sr-pass-dec21.md) still gates switch-on.
export function createAnnouncer({ windowMs = 4000, now = () => Date.now() } = {}) {
  let last = { message: null, at: -Infinity },
    current = null;
  return {
    announce(message, { priority = "polite" } = {}) {
      if (typeof message !== "string" || !message.trim())
        return { announced: false, reason: "empty" };
      const msg = message.trim(),
        t = now();
      if (msg === last.message && t - last.at < windowMs && priority !== "assertive")
        return { announced: false, reason: "duplicate", current };
      last = { message: msg, at: t };
      current = {
        message: msg,
        role: priority === "assertive" ? "alert" : "status",
        ariaLive: priority === "assertive" ? "assertive" : "polite",
      };
      return { announced: true, current };
    },
    announceSaveState(saveState) {
      const assertive = saveState === "Check save status" || saveState === "A newer version exists";
      return this.announce(saveState, { priority: assertive ? "assertive" : "polite" });
    },
    clear() {
      current = null;
      last = { message: null, at: -Infinity };
      return { current: null };
    },
    view() {
      return { regionCount: 1, current };
    },
  };
}
