import { studioModeAllowed } from "./studio-client-mode.mjs";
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
  if (!studioModeAllowed(mode) || typeof readBinding !== "function" || typeof hide !== "function")
    throw Error("Local binding controller requires test configuration");
  const buffer = createStudioBuffer({ mode, clock });
  let epoch = 0;
  let handle = null;
  let accountRef = null;
  let expiresAtMs = null;
  let timer = null;
  let verification = null;
  let leaseAbort = null;
  let disposed = false;

  function fence() {
    const captured = ++epoch;
    handle = null;
    accountRef = null;
    expiresAtMs = null;
    buffer.invalidate();
    const active = leaseAbort;
    leaseAbort = null;
    active?.abort();
    const pending = verification;
    verification = null;
    pending?.abort();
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
      const pending = new AbortController();
      verification = pending;
      try {
        const binding = await readBinding({ signal: pending.signal });
        if (verification === pending) verification = null;
        if (disposed || captured !== epoch) return { status: "session_changed" };
        // Snapshot the verified reader result once for the buffer and all
        // request ports. Never derive a second identity/expiry from storage.
        const verified = Object.freeze({
          status: binding?.status,
          accountRef: binding?.accountRef,
          expiresAt: binding?.expiresAt,
        });
        handle = buffer.activateVerified(verified);
        accountRef = verified.accountRef;
        expiresAtMs = Date.parse(verified.expiresAt);
        leaseAbort = new AbortController();
        if (!schedule(captured, expiresAtMs)) return { status: "session_changed" };
        return { status: "authenticated", handle };
      } catch {
        if (disposed || captured !== epoch) return { status: "session_changed" };
        fence();
        return { status: "unavailable" };
      } finally {
        if (verification === pending) verification = null;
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
    // Canonical Generation and quota clients use the very same live display
    // lease as Save. Positive lease epoch, opaque namespace, server expiry.
    // This is only a local request fence; cookie-bound server authorization
    // remains mandatory. Read afresh at dispatch / settlement / paint.
    readIdentity() {
      if (!handle) return null;
      if (!handle.isCurrent()) {
        fence();
        return null;
      }
      return Object.freeze({
        status: "active",
        epoch,
        accountRef,
        expiresAt: expiresAtMs,
      });
    },
    capture() {
      if (!handle || !handle.isCurrent()) {
        if (handle) fence();
        return null;
      }
      return Object.freeze({ handle, accountRef, signal: leaseAbort.signal });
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

// Local event adapter for the future Studio mount. The signal carries no
// identity or authority: it can only invalidate; recovery always reads a
// fresh verified binding. pagehide/hidden fence before a page can be cached.
export function connectStudioBindingLifecycle({
  mode,
  controller,
  page,
  visibility,
  signoutSignal,
  onBinding,
} = {}) {
  if (
    !studioModeAllowed(mode) ||
    !controller ||
    !page ||
    !visibility ||
    !signoutSignal ||
    typeof onBinding !== "function"
  )
    throw Error("Local lifecycle adapter requires explicit test configuration");
  let disposed = false;
  let generation = 0;
  function invalidate() {
    generation++;
    controller.invalidate();
  }
  async function refresh() {
    if (disposed) return { status: "session_changed" };
    if (visibility.visibilityState !== "visible") {
      invalidate();
      return { status: "session_changed" };
    }
    const captured = ++generation;
    try {
      const result = await controller.refresh();
      if (disposed || captured !== generation) return { status: "session_changed" };
      if (visibility.visibilityState !== "visible") {
        invalidate();
        return { status: "session_changed" };
      }
      if (result.status === "authenticated" && controller.current() === result.handle)
        onBinding(result.handle);
      return result;
    } catch {
      if (disposed || captured !== generation) return { status: "session_changed" };
      invalidate();
      return { status: "unavailable" };
    }
  }
  function onPageShow(event) {
    if (event.persisted) void refresh();
  }
  function onVisibility() {
    if (visibility.visibilityState === "visible") void refresh();
    else invalidate();
  }
  function onSignal(event) {
    if (event.data === "signout") invalidate();
  }
  page.addEventListener("pagehide", invalidate);
  page.addEventListener("pageshow", onPageShow);
  visibility.addEventListener("visibilitychange", onVisibility);
  signoutSignal.addEventListener("message", onSignal);
  return Object.freeze({
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      page.removeEventListener("pagehide", invalidate);
      page.removeEventListener("pageshow", onPageShow);
      visibility.removeEventListener("visibilitychange", onVisibility);
      signoutSignal.removeEventListener("message", onSignal);
      controller.dispose();
    },
  });
}
