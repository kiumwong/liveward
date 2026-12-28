// Kevin (Muse) #69 signal gate — local, 2026-12-28.
// ChatGPT ruling 8139092791: section editing gets a SEPARATE bounded
// server-owned presentation boolean (GET /api/studio/section-config,
// Claude integrates the route into the #244 successor); the exact
// one-key /api/studio/config workspace contract stays unchanged.
// This is the Kevin/Job-side consumer: it wraps the injected loader
// (ChatGPT's loadSectionEditingFlag shape) and decides mount/no-mount.
// Fail-closed in every direction: only strict `true` from the loader,
// only after the workspace is mounted, mounts anything. False, 404,
// timeout, throw, malformed, dispose, or a superseded load all leave
// legacy Studio exactly as it was — no mount, no section calls.
export function createSectionSignalGate({ loadFlag, fetchFn } = {}) {
  let generation = 0;
  let inFlight = null;
  let disposed = false;
  let controller = null;

  return {
    get disposed() {
      return disposed;
    },
    // Returns true only if the server signal said strict true for
    // THIS load. Single-flight: concurrent callers share one request.
    // A new workspace/account context must call reset() first, which
    // supersedes any in-flight answer from the old context.
    async check({ workspaceMounted = false } = {}) {
      if (disposed || workspaceMounted !== true) return false;
      if (typeof loadFlag !== "function") return false;
      if (inFlight) return inFlight;
      const gen = generation;
      controller = new globalThis.AbortController();
      const signal = controller.signal;
      inFlight = (async () => {
        try {
          const flag = await loadFlag({ fetchFn, workspaceMounted: true, signal });
          return !disposed && gen === generation && flag === true;
        } catch {
          return false; // loader failure preserves legacy Studio
        } finally {
          if (gen === generation) {
            inFlight = null;
            controller = null;
          }
        }
      })();
      return inFlight;
    },
    // Account/workspace change: an answer fetched for the previous
    // context must never enable controls in the new one.
    reset() {
      generation++;
      inFlight = null;
      controller?.abort();
      controller = null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      this.reset();
    },
  };
}
