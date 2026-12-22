// #184/V0.5.9 per-project remote-revision markers (round 23,
// 2026-12-18). A single-slot marker was overwritten/ignored when a
// second project saved remotely, silently unblocking edit/delete/
// rename against an unseen newer head. Canonical state is now
// `remoteRevisions`: a frozen { projectId: revision } map, monotonic
// per project, cleared only for the project actually satisfied
// (reload/ack/resolve/open at-or-above) or explicitly discarded.
// `remoteRevision` is kept as a derived compat view (the open
// project's marker, else the earliest recorded other marker) and as
// a legacy input: sessions carrying only the old single slot are
// read correctly and normalized into the map on the next write.
// Both fields are omitted when no marker is pending.
//
// Round 24: the map is BOUNDED. A same-account tab (or a crafted/
// restored session) could otherwise record markers for unboundedly
// many project ids, growing every session copy forever. At most
// MAX_REMOTE_MARKERS markers are kept, least-recently-recorded
// first out — but the open project's marker (which is also the
// conflicted/quarantined buffer's project) is NEVER evicted, and
// neither is the project being recorded. Eviction loses a guard,
// so it is never silent: `remoteMarkersOverflow: true` is set and
// stays set until the caller refetches fresh server state and
// calls clearMarkerOverflow. While overflow is set, guards that
// have no server CAS to fall back on (delete/rename/restore/
// announce) fail closed for projects without a marker, since the
// evicted marker may have been theirs. Edit/dispatch stay allowed:
// dispatch CASes on baseRevision, so a stale base becomes a
// preserved 409 conflict, never a silent overwrite. Malformed or
// oversized input (bad ids/revisions, a map already over the cap)
// is treated the same way: valid markers are kept, the rest sets
// overflow instead of being silently dropped. `remoteMarkerOrder`
// (frozen, oldest first) records eviction order explicitly,
// because plain-object key order reorders numeric project ids.
//
// Round 25: overflow carries a monotonic generation
// (`remoteMarkersOverflowGeneration`, kept even after a clear so
// it never repeats). Every marker loss (eviction, refusal,
// malformed/oversized input) advances it, so a refetch can only
// clear the overflow it actually saw: capture
// markerOverflowGeneration at refetch start and pass it (with
// `now`) to clearMarkerOverflow — a flood during the refetch that
// evicts post-snapshot markers advances the generation and the
// stale clear is refused. Clearing also requires a live identity:
// overflow preserved across sign-out/expiry/quarantine cannot be
// cleared until re-login plus a fresh refetch. Only an actual
// raise refreshes eviction order; an equal/lower re-record does
// not. A corrupt order list (non-array, duplicate, ghost, or
// missing entries) is malformed input and sets overflow.
// Round 52: throwing getters / revoked proxies anywhere in the
// session (marker map, legacy slot, order list, autosave, identity,
// options, or an unrelated enumerable field copied into the result)
// fail closed instead of crashing: unreadable marker state is
// malformed input (overflow set, generation advances, readable
// markers kept), and a session whose other fields cannot be copied
// safely is reduced to the marker state alone — identity dropped,
// so nothing renders or saves under an unproven identity.
export const MAX_REMOTE_MARKERS = 64;
const UNREADABLE = Symbol("unreadable");
const read = (obj, prop) => {
  try { return obj?.[prop]; } catch { return UNREADABLE; }
};
const isArr = (v) => { try { return Array.isArray(v); } catch { return false; } };
const openIdOf = (session, openProjectId) =>
  openProjectId !== undefined ? openProjectId
    : read(read(session, "autosave"), "projectId");
const int = (v) => Number.isInteger(v) && v >= 0;
// Canonical project id, as elsewhere: no whitespace anywhere, and
// bounded length so one marker cannot carry an unbounded key.
const key = (v) => typeof v === "string" && v.length > 0 &&
  v.length <= 256 && !/\s/.test(v);

// Raw entries in recorded order, merging the canonical map with any
// legacy slot (max wins, so a divergent pair can never downgrade a
// marker). Malformed entries are reported, never trusted. Built via
// Map/fromEntries so "__proto__"/"constructor" project ids are
// plain own properties, not prototype pollution.
function readEntries(session) {
  const found = new Map();
  let malformed = false;
  const map = read(session, "remoteRevisions");
  if (map === UNREADABLE) malformed = true;
  else if (map !== undefined && map !== null) {
    if (typeof map !== "object" || isArr(map)) malformed = true;
    else {
      let pids;
      try { pids = Object.keys(map); } catch { pids = null; }
      if (pids === null) malformed = true;
      else for (const pid of pids) {
        const rev = read(map, pid);
        if (rev !== UNREADABLE && key(pid) && int(rev)) found.set(pid, rev);
        else malformed = true;
      }
    }
  }
  const legacy = read(session, "remoteRevision");
  if (legacy === UNREADABLE) malformed = true;
  else if (legacy !== undefined && legacy !== null) {
    const pid = read(legacy, "projectId");
    const rev = read(legacy, "revision");
    if (pid !== UNREADABLE && rev !== UNREADABLE && key(pid) && int(rev))
      found.set(pid, Math.max(found.get(pid) ?? 0, rev));
    else malformed = true;
  }
  const entries = new Map();
  const order = read(session, "remoteMarkerOrder");
  if (order === UNREADABLE) malformed = true;
  else if (order !== undefined && order !== null) {
    let list = null;
    if (isArr(order)) {
      list = [];
      const len = read(order, "length");
      if (!int(len)) { malformed = true; list = null; }
      else for (let i = 0; i < len; i++) {
        const pid = read(order, i);
        if (pid === UNREADABLE) { malformed = true; list = null; break; }
        list.push(pid);
      }
    }
    if (list === null || list.length !== found.size ||
        list.some((pid) => !key(pid) || !found.has(pid)) ||
        new Set(list).size !== list.length)
      malformed = true;
    if (list !== null)
      for (const pid of list)
        if (key(pid) && found.has(pid) && !entries.has(pid))
          entries.set(pid, found.get(pid));
  }
  for (const [pid, rev] of found)
    if (!entries.has(pid)) entries.set(pid, rev);
  return { entries, malformed };
}

// Projects whose marker must survive any eviction: the open project
// and the autosave buffer's project (same thing in normal flow;
// the buffer's project is also the conflicted/quarantined one).
function protectedIds(session, openProjectId, extra) {
  const ids = new Set();
  for (const pid of [openProjectId, openIdOf(session), extra])
    if (key(pid)) ids.add(pid);
  return ids;
}

// Trim to the cap keeping every protected marker plus the most
// recently recorded others, in recorded order.
function trim(entries, protect) {
  if (entries.size <= MAX_REMOTE_MARKERS) return { entries, evicted: false };
  const others = [...entries.keys()].filter((pid) => !protect.has(pid));
  const keepOthers = new Set(
    others.slice(others.length - Math.max(0,
      MAX_REMOTE_MARKERS - [...protect].filter((pid) => entries.has(pid)).length)));
  const kept = new Map([...entries].filter(
    ([pid]) => protect.has(pid) || keepOthers.has(pid)));
  return { entries: kept, evicted: kept.size < entries.size };
}

// Stored overflow generation; a present-but-junk value is
// malformed marker state (fail closed, generation restarts past
// the loss so a captured generation can never match it by luck).
function storedGeneration(session) {
  const g = read(session, "remoteMarkersOverflowGeneration");
  if (g === UNREADABLE) return { value: 0, malformed: true };
  if (g === undefined || g === null) return { value: 0, malformed: false };
  return int(g) ? { value: g, malformed: false }
                : { value: 0, malformed: true };
}

function normalize(session, openProjectId, extra) {
  const { entries, malformed } = readEntries(session);
  const stored = storedGeneration(session);
  const lost = malformed || stored.malformed ||
    entries.size > MAX_REMOTE_MARKERS;
  const flag = read(session, "remoteMarkersOverflow");
  const overflow = flag === true || flag === UNREADABLE || lost;
  const trimmed = trim(entries, protectedIds(session, openProjectId, extra));
  return { entries: trimmed.entries,
           overflow: overflow || trimmed.evicted,
           // Unaccounted loss in the raw input advances the
           // generation once, when first normalized; the stored
           // value then carries it without re-advancing.
           generation: stored.value + (lost || trimmed.evicted ? 1 : 0) };
}

// Current overflow generation, including loss still unaccounted
// in a raw (crafted/restored) session. Capture this when a
// refetch starts; pass it to clearMarkerOverflow when it lands.
export function markerOverflowGeneration(session) {
  const { entries, malformed } = readEntries(session);
  const stored = storedGeneration(session);
  const lost = malformed || stored.malformed ||
    entries.size > MAX_REMOTE_MARKERS;
  return stored.value + (lost ? 1 : 0);
}

export function remoteMarkers(session) {
  const { entries } = normalize(session, openIdOf(session));
  return Object.freeze(Object.fromEntries(entries));
}

export function markerRevision(session, projectId) {
  if (!key(projectId)) return null;
  const map = remoteMarkers(session);
  return Object.hasOwn(map, projectId) ? map[projectId] : null;
}

// True when a marker may have been lost (evicted, refused, or
// malformed/oversized input): unmarked projects are NOT proven
// current, so non-CAS guards must fail closed until a refetch.
export function markerOverflow(session) {
  const flag = read(session, "remoteMarkersOverflow");
  if (flag === true || flag === UNREADABLE) return true;
  const { entries, malformed } = readEntries(session);
  return malformed || storedGeneration(session).malformed ||
    entries.size > MAX_REMOTE_MARKERS;
}

// Session copy carrying `entries`, with the derived compat view
// synced to the (possibly just-changed) open project. The
// generation is kept even when overflow is clear (and even with
// no markers) so it stays monotonic and never repeats (no ABA
// match for a stale refetch clear).
function applyMarkers(session, entries, openProjectId, overflow, generation) {
  const markerKeys = new Set(["remoteRevision", "remoteRevisions",
    "remoteMarkerOrder", "remoteMarkersOverflow",
    "remoteMarkersOverflowGeneration"]);
  let rest = {};
  let restUnreadable = false;
  if (session !== null && session !== undefined) {
    let keys;
    try { keys = Reflect.ownKeys(session); } catch { keys = null; }
    if (keys === null) restUnreadable = true;
    else for (const k of keys) {
      if (markerKeys.has(k)) continue;
      let desc;
      try { desc = Object.getOwnPropertyDescriptor(session, k); }
      catch { desc = null; }
      if (!desc?.enumerable) continue;
      const v = read(session, k);
      if (v === UNREADABLE) { restUnreadable = true; break; }
      rest[k] = v;
    }
    if (restUnreadable) rest = {};
  }
  // An unreadable session copy cannot prove identity/autosave:
  // overflow stands so non-CAS guards fail closed after re-login.
  if (restUnreadable) overflow = true;
  const gen = int(generation) && generation > 0
    ? { remoteMarkersOverflowGeneration: generation } : {};
  if (!entries.size)
    return { ...rest, ...gen,
             ...(overflow ? { remoteMarkersOverflow: true } : {}) };
  const pids = [...entries.keys()];
  const shown = entries.has(openProjectId) ? openProjectId : pids[0];
  return { ...rest, ...gen,
           remoteRevisions: Object.freeze(Object.fromEntries(entries)),
           remoteRevision: Object.freeze(
             { projectId: shown, revision: entries.get(shown) }),
           remoteMarkerOrder: Object.freeze(pids),
           ...(overflow ? { remoteMarkersOverflow: true } : {}) };
}

// Record/raise one project's marker; every other project's stands
// unless the cap forces out the least-recently-recorded
// non-protected marker (overflow set). If nothing may be evicted,
// the new marker is refused and overflow set — fail closed, never
// evict the open/conflicted project to make room.
export function withRemoteMarker(session, projectId, revision,
                                 openProjectId) {
  openProjectId = openIdOf(session, openProjectId);
  const { entries, overflow, generation } =
    normalize(session, openProjectId, projectId);
  // Each fresh loss (unrecordable head, eviction, refusal)
  // advances the generation past any refetch already in flight.
  if (!key(projectId) || !int(revision))
    return applyMarkers(session, entries, openProjectId, true, generation + 1);
  if (entries.has(projectId)) {
    // Only an actual raise refreshes eviction order: an equal or
    // lower re-record is stale news and must not protect this
    // marker at a fresher marker's expense.
    if (revision > entries.get(projectId)) {
      entries.delete(projectId);
      entries.set(projectId, revision);
    }
    return applyMarkers(session, entries, openProjectId, overflow, generation);
  }
  if (entries.size >= MAX_REMOTE_MARKERS) {
    const protect = protectedIds(session, openProjectId, projectId);
    const victim = [...entries.keys()].find((pid) => !protect.has(pid));
    if (victim === undefined)
      return applyMarkers(session, entries, openProjectId, true, generation + 1);
    entries.delete(victim);
    entries.set(projectId, revision);
    return applyMarkers(session, entries, openProjectId, true, generation + 1);
  }
  entries.set(projectId, revision);
  return applyMarkers(session, entries, openProjectId, overflow, generation);
}

// Clear only one project's marker; the rest keep blocking. Overflow
// is NOT cleared: an evicted marker is still unaccounted for.
export function withoutRemoteMarker(session, projectId,
                                    openProjectId) {
  openProjectId = openIdOf(session, openProjectId);
  const { entries, overflow, generation } = normalize(session, openProjectId);
  entries.delete(projectId);
  return applyMarkers(session, entries, openProjectId, overflow, generation);
}

// Normalize legacy/derived fields without changing any marker
// (sign-out, buffer drop): all pending markers survive, bounded.
export function syncRemoteMarkers(session,
                                  openProjectId) {
  openProjectId = openIdOf(session, openProjectId);
  const { entries, overflow, generation } = normalize(session, openProjectId);
  return applyMarkers(session, entries, openProjectId, overflow, generation);
}

// The ONLY way overflow clears: the caller has refetched fresh
// server state (project list/heads) under the live identity, so
// every project's current head is known again. Markers themselves
// are untouched — each still clears only when satisfied. The
// mount caller passes { now, generation } captured at refetch
// start: clearing while signed out/expired/quarantined (the
// refetch cannot have run under this identity), after the
// identity's expiry, or when a marker loss during the refetch
// advanced the generation, is refused — overflow stands and the
// caller refetches again. Omitting the options keeps the old
// unconditional clear for an already-live session only; the
// identity must still be active.
export function clearMarkerOverflow(session,
                                    openProjectId,
                                    options = {}) {
  openProjectId = openIdOf(session, openProjectId);
  const { entries, overflow, generation } = normalize(session, openProjectId);
  const refuse = () =>
    applyMarkers(session, entries, openProjectId, overflow, generation);
  if (!options || typeof options !== "object" || isArr(options))
    return refuse();
  const identity = read(session, "identity");
  if (read(identity, "status") !== "active") return refuse();
  const now = read(options, "now");
  const gen = read(options, "generation");
  if (now === UNREADABLE || gen === UNREADABLE) return refuse();
  const expiresAt = read(identity, "expiresAt");
  if (now !== undefined &&
      !(Number.isFinite(now) && Number.isFinite(expiresAt) &&
        expiresAt > now))
    return refuse();
  if (gen !== undefined && gen !== generation)
    return refuse();
  return applyMarkers(session, entries, openProjectId, false, generation);
}
