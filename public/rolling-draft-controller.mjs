// Presentation-only controller for one selected, verified working draft.
// The captured canonical adapter remains the sole owner/selection/HTTP gate.
// No immutable Save, publishing, localStorage or new transfer permission.
export function createRollingDraftController({
  adapter,
  isCurrent,
  canWrite,
  applyRecovered,
  onChange = () => {},
  newId = () => crypto.randomUUID(),
  delay = 10_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let selected = null,
    phase = "idle",
    slot = null,
    writeAllowed = true,
    timer = null;
  let revision = 0,
    queuedHtml = null;
  const view = () => ({ phase, hasCopy: !!slot, stale: slot?.stale === true, writeAllowed });
  const report = () => onChange(view());
  function cancelTimer() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  const current = (s) => s !== null && selected === s && isCurrent(s.head);
  function clear({ silent = false } = {}) {
    cancelTimer();
    selected = null;
    slot = null;
    writeAllowed = true;
    phase = "idle";
    queuedHtml = null;
    revision++;
    if (!silent) report();
  }
  function matches(s, r) {
    return (
      !s.structured &&
      r?.baseRevisionId === s.head.revisionId &&
      r?.draftVersion === s.head.draftVersion &&
      r.stale !== true
    );
  }
  async function readSlot(s) {
    try {
      return await adapter.readRolling(s.head.projectId);
    } catch {
      return { status: "outcome_unconfirmed" };
    }
  }
  async function refresh() {
    const s = selected;
    if (!current(s) || phase === "writing" || phase === "checking") return view();
    phase = "checking";
    report();
    const r = await readSlot(s);
    if (!current(s)) return view();
    const wasInitialRead = s.initialRead;
    s.initialRead = false;
    if (r?.status === "disabled") {
      clear();
      return view();
    }
    if (r?.status !== "ok") phase = "unavailable";
    else {
      writeAllowed = r.writeAllowed !== false;
      slot = r.rolling;
      phase = !slot ? "ready" : matches(s, slot) ? "choice" : "stale";
    }
    report();
    // Only a real local edit queued during the first bound read may schedule
    // when the server confirms an empty slot. Existing copies still require
    // an explicit choice; a hidden return alone never triggers an auto-write.
    if (wasInitialRead && phase === "ready" && queuedHtml !== null) queue(queuedHtml);
    return view();
  }
  async function bind(head, { structured = false } = {}) {
    clear({ silent: true });
    if (!adapter.rollingEnabled || !head?.revisionId) {
      report();
      return view();
    }
    const s = { head, structured, initialRead: true };
    selected = s;
    phase = "ready";
    return refresh();
  }
  async function recover() {
    const s = selected;
    if (!current(s) || phase !== "choice" || !matches(s, slot)) return false;
    // Re-read exact token before showing content; a different tab may have
    // written since the user's first read. Never replace local dirty HTML.
    const prior = slot;
    phase = "checking";
    report();
    const r = await readSlot(s);
    if (!current(s)) return false;
    if (r?.status !== "ok") {
      phase = "unavailable";
      report();
      return false;
    }
    writeAllowed = r.writeAllowed !== false;
    slot = r.rolling;
    if (!slot || slot.token !== prior.token || !matches(s, slot)) {
      phase = !slot ? "ready" : matches(s, slot) ? "choice" : "stale";
      report();
      return false;
    }
    const accepted = applyRecovered(slot.html, s.head) === true;
    phase = accepted ? "autosaved" : "choice";
    report();
    return accepted;
  }
  async function discard() {
    const s = selected;
    if (
      !current(s) ||
      !slot ||
      !["choice", "stale", "autosaved", "failed", "unsaved", "paused", "limited"].includes(phase)
    )
      return false;
    const expectedToken = slot.token;
    cancelTimer();
    phase = "checking";
    report();
    let r;
    try {
      r = await adapter.discardRolling(s.head.projectId, { expectedToken, confirmed: true });
    } catch {
      r = { status: "outcome_unconfirmed" };
    }
    if (!current(s)) return false;
    if (r?.status === "confirmed") {
      slot = null;
      phase = "ready";
      report();
      return true;
    }
    // No destructive retry on conflict or ambiguous acknowledgment.
    phase = "unavailable";
    report();
    return false;
  }
  function promotion() {
    cancelTimer();
    if (!selected) return { allowed: true };
    if (
      !current(selected) ||
      !["ready", "autosaved", "unsaved", "failed", "paused", "limited"].includes(phase)
    )
      return { allowed: false, reason: "rolling_resolution_required" };
    if (slot && !matches(selected, slot))
      return { allowed: false, reason: "rolling_resolution_required" };
    return { allowed: true, ...(slot ? { rollingToken: slot.token } : {}) };
  }
  function queue(html) {
    cancelTimer();
    const s = selected;
    const seq = ++revision;
    queuedHtml = html;
    if (current(s) && phase === "writing") return true;
    if (
      !current(s) ||
      s.structured ||
      !["ready", "autosaved", "unsaved", "paused"].includes(phase) ||
      (slot && !matches(s, slot))
    )
      return false;
    phase = writeAllowed ? "unsaved" : "paused";
    report();
    if (!writeAllowed || !canWrite(s.head, html)) return false;
    timer = setTimer(async () => {
      timer = null;
      if (!current(s) || seq !== revision || !canWrite(s.head, html)) return;
      const operationId = newId();
      const expectedToken = slot?.token ?? null;
      phase = "writing";
      report();
      const request = { operationId, expectedToken, html };
      let r;
      try {
        r = await adapter.putRolling(s.head.projectId, request);
      } catch {
        r = { status: "outcome_unconfirmed" };
      }
      if (!current(s)) return;
      if (
        r?.status === "confirmed" &&
        r.token === operationId &&
        r.baseRevisionId === s.head.revisionId &&
        r.draftVersion === s.head.draftVersion
      ) {
        slot = {
          token: operationId,
          baseRevisionId: r.baseRevisionId,
          draftVersion: r.draftVersion,
        };
        phase = seq === revision ? "autosaved" : "unsaved";
      } else if (r?.status === "outcome_unconfirmed") {
        // Verify exact token and bytes; otherwise block all automatic writes.
        const read = await readSlot(s);
        if (!current(s)) return;
        if (
          read?.status === "ok" &&
          read.rolling?.token === operationId &&
          read.rolling.html === html &&
          matches(s, read.rolling)
        ) {
          writeAllowed = read.writeAllowed !== false;
          slot = read.rolling;
          phase = seq === revision ? "autosaved" : "unsaved";
        } else phase = "unavailable";
      } else if (r?.status === "rolling_paused") {
        writeAllowed = false;
        phase = "paused";
      } else if (r?.status === "rolling_limit") phase = "limited";
      else if (["capacity", "local_only", "invalid"].includes(r?.status)) phase = "failed";
      else phase = "unavailable";
      report();
      if (phase === "unsaved" && seq !== revision && queuedHtml !== null) queue(queuedHtml);
    }, delay);
    return timer !== null;
  }
  // Export is read-only. A stale copy may be exported, never applied over a new base.
  async function readExport() {
    const s = selected,
      token = slot?.token;
    if (
      !current(s) ||
      !token ||
      !["choice", "stale", "autosaved", "unsaved", "failed", "paused", "limited"].includes(phase)
    )
      return null;
    const r = await readSlot(s);
    if (!current(s) || r?.status !== "ok" || r.rolling?.token !== token) return null;
    return r.rolling.html;
  }
  return Object.freeze({
    bind,
    clear,
    view,
    queue,
    recover,
    discard,
    promotion,
    cancelTimer,
    refresh,
    readExport,
  });
}
