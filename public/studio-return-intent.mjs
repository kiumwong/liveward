// Fixed, presentation-only navigation intent. No account or project data is stored here.
// Navigation owners call consume only after dashboard display succeeds or Home is chosen.
export function createMyWebsitesReturn({ location, history } = {}) {
  let pending = location?.hash === "#my-websites";
  const status = () => (pending && location?.hash === "#my-websites" ? "pending" : "none");
  const consume = () => {
    if (!pending) return false;
    pending = false;
    if (location?.hash !== "#my-websites") return true;
    try {
      history?.replaceState(history.state, "", location.pathname + location.search);
    } catch {
      // Navigation remains usable even if a browser declines history replacement.
    }
    return true;
  };
  return Object.freeze({
    status,
    onDashboardShown: consume,
    async routeDashboard({ refresh, show }) {
      const wasPending = status() === "pending";
      await refresh();
      if (wasPending && status() !== "pending") return false;
      // The existing stage owner decides whether the dashboard really appeared.
      if (show() !== true) return false;
      consume();
      return true;
    },
    onHomeChosen: consume,
  });
}
