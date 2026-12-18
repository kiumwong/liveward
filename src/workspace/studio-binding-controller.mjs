// Test-only lifecycle seam for the private Studio mount. No network or DOM
// defaults: the caller supplies a verified binding reader and synchronous hide.
import { createStudioBuffer } from "./studio-buffer.mjs";

export function createStudioBindingController({
  mode,
  readBinding,
  hide,
  clock = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (mode !== "test" || typeof readBinding !== "function" || typeof hide !== "function")
    throw Error("Local binding controller requires test configuration");
  const buffer = createStudioBuffer({ mode, clock });
  let epoch = 0;
  let handle = null;
  let timer = null;
  let disposed = false;

  function fence() {
    const captured = ++epoch;
    handle = null;
    buffer.invalidate();
    const previous = timer;
    timer = null;
    try {
      if (previous !== null) clearTimer(previous);
    } finally {
      hide();
    }
    return captured;
  }

  function schedule(captured, expiresAt) {
    if (captured !== epoch || disposed) return false;
    if (!handle?.isCurrent()) {
      fence();
      return false;
    }
    const now = clock();
    // Limit timer length; browser suspension can delay delivery, so callers
    // must also refresh on pageshow/visibility regain and identity changes.
    if (!Number.isSafeInteger(now) || now < 0 || now >= expiresAt) {
      fence();
      return false;
    }
    timer = setTimer(
      () => {
        if (captured !== epoch || disposed) return;
        timer = null;
        try {
          schedule(captured, expiresAt);
        } catch {
          if (captured === epoch) fence();
        }
      },
      Math.min(expiresAt - now, 60000),
    );
    return true;
  }

  return Object.freeze({
    async refresh() {
      if (disposed) return { status: "session_changed" };
      // Hide before the awaited read. Never preserve a visible previous
      // account while a session refresh is unresolved.
      const captured = fence();
      if (disposed || captured !== epoch) return { status: "session_changed" };
      try {
        const binding = await readBinding();
        if (disposed || captured !== epoch) return { status: "session_changed" };
        handle = buffer.activateVerified(binding);
        if (!schedule(captured, Date.parse(binding.expiresAt)))
          return { status: "session_changed" };
        return { status: "authenticated", handle };
      } catch {
        if (disposed || captured !== epoch) return { status: "session_changed" };
        fence();
        return { status: "unavailable" };
      }
    },
    current() {
      if (!handle) return null;
      if (!handle.isCurrent()) {
        fence();
        return null;
      }
      return handle;
    },
    invalidate() {
      if (!disposed) fence();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        fence();
      } finally {
        buffer.purge();
      }
    },
  });
}
