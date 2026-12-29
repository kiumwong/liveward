// Kevin (Muse) #69 + #180 real joined-Studio host bridge — local prep
// 2026-12-27, against main e5a9a60c (read-only seam check) + Claude
// #244 successor ee8ba5b contract (Dot 8109271834, ChatGPT 8110034479,
// fixture successor accepted ChatGPT 8123408314).
//
// NOT wired into Studio, NOT pushed, switch stays off. This is the
// liftable host layer Job/Claude mount in shared files:
//  - Fail-closed gate: mounts ONLY when the host passes enabled===true
//    from a server-verified signal. Main today has no such signal:
//    studio-join/workspace-mount/canonical-adapter REFUSE to mount if
//    config claims sectionEditing, and studio-config-client accepts
//    only exact {workspaceMountEnabled:true}. ChatGPT 8139092791
//    ruled a SEPARATE /api/studio/section-config boolean (Claude
//    integrates into #244 successor, not wired on main 2106b102);
//    section-signal-gate.mjs consumes it, enabled stays false until
//    that signal answers strict true after workspace mount.
//  - Real transport for the adapter: same-origin cookie fetch to
//    /api/projects/{projectId}/<allowlisted path>, JSON only,
//    redirects refused; non-JSON/redirect/network throws, which the
//    adapter treats as outcome-unknown for writes (never success).
//  - Preview routing to the existing #preview iframe srcdoc, only on
//    change (main app.js replaces the frame on srcdoc change; avoid
//    gratuitous reloads). Ordinary preview is sandbox="" — no bridge
//    script can run there; #180 tap needs Claude's renderer-only
//    select-preview frame (Dot 7779822294), list/keyboard works here.
//  - #180 selection aligned to the successor session: preselected
//    first section is the list selection, terminal states
//    (applied/undone/redone/nothing-to-undo/browsing) can switch, previewing
//    or typed-but-unpreviewed text blocks a switch until explicit
//    discard, and the bridge rebinds (new revisionId) after
//    first-Save/apply/undo/redo/reopen so stale tap messages are rejected.
import { createJoinedSectionMount } from "./joined-mount.mjs";
import { createSectionSignalGate } from "./section-signal-gate.mjs";
import { createJoinedSelection } from "./joined-selection.mjs";
import { renderSectionList, renderSelectModeToggle } from "./section-view.mjs";
// Zero-dispatch refusals (bad route/account, unserialisable body) are
// DEFINITIVE: the adapter must not label them outcome-unknown.
const refusal = (msg) => Object.assign(new Error(msg), { code: "section_transport_refused" });

// #244 4bcfefa / main 7c247f80 alignment: every workspace route needs
// the displayed-account binding header (studio-join canonical
// transport) and mutations need X-Liveward-Mutation: 1. Without them
// the real routes refuse; the fixture transport never showed it.
const ACCOUNT_REF = /^w1_[A-Za-z0-9_-]{43}$/;
const ROUTES = [
  ["GET", /^revisions\/[^/.][^/]*$/],
  ["GET", /^draft\/operations\/[^/.][^/]*$/],
  ["GET", /^history$/],
  ["POST", /^draft(\/(section-preview|section|undo|redo))?$/],
];

export function createSectionTransport({ fetchFn, projectId, accountRef, getAccountRef } = {}) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn required");
  if (!projectId || typeof projectId !== "string") throw new TypeError("projectId required");
  return async ({ method, path, body }) => {
    if (!ROUTES.some(([m, re]) => m === method && re.test(path)))
      throw refusal(`section transport: route not allowlisted: ${method} ${path}`);
    // Snapshot per call: a signed-out / account-switched host fails
    // closed with zero dispatch, never sends as the previous account.
    let ref;
    try {
      ref = typeof getAccountRef === "function" ? getAccountRef() : accountRef;
    } catch {
      throw refusal("section transport: account check failed");
    }
    if (typeof ref !== "string" || !ACCOUNT_REF.test(ref))
      throw refusal("section transport: verified accountRef required");
    let payload;
    if (body !== undefined) {
      try {
        payload = JSON.stringify(body);
      } catch {
        throw refusal("section transport: body not serialisable");
      }
    }
    const res = await fetchFn(`/api/projects/${encodeURIComponent(projectId)}/${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        Accept: "application/json",
        "X-Liveward-Account-Ref": ref,
        ...(method === "GET" ? {} : { "X-Liveward-Mutation": "1" }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: payload }),
    });
    if (!res || res.redirected) throw new Error("section transport: redirect refused");
    const text = await res.text();
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      throw new Error("section transport: non-JSON response");
    }
    return { status: res.status, body: parsed };
  };
}

export function createStudioSectionHost({
  enabled,
  root,
  previewFrame,
  fetchFn,
  accountRef,
  getAccountRef,
  transport,
  projectId,
  idFactory,
  nonce,
  frameId,
  onAnnouncement,
  onSettledReceipt,
  // Parent-DOM tap overlay (inspector-dom) replaces the renderer
  // bridge for tap-to-select: boolean or () => boolean, evaluated
  // live so an absent viewport / unsupported site stays honest.
  tapSelectAvailable = false,
} = {}) {
  if (enabled !== true) {
    // Switch off (today's main): no mount, no calls, root untouched.
    return Object.freeze({
      mounted: false,
      reason: "section-editing-off",
      selectFromList: () => ({ rejected: true, reason: "section-editing-off" }),
      handleBridgeMessage: () => ({ rejected: true, reason: "section-editing-off" }),
    });
  }
  if (!root) throw new TypeError("root (sections panel container) required");
  const mount = createJoinedSectionMount({
    root,
    transport:
      transport ?? createSectionTransport({ fetchFn, projectId, accountRef, getAccountRef }),
    // Dot 8123472822: canonical operation IDs (workspace-mount /
    // account-generation mintOperationId), never the fixture counter.
    idFactory: idFactory ?? (() => globalThis.crypto.randomUUID()),
    onPreviewHtml: (html) => {
      if (html != null && previewFrame && previewFrame.srcdoc !== html) previewFrame.srcdoc = html;
    },
    onSettledReceipt,
  });

  let selection = null;
  let selectionKey = null;
  let pendingTypedId = null,
    disposed = false;

  // (Re)build #180 selection whenever the base revision/sections move
  // (first-Save, apply, undo, redo, reopen, new project). Preserves mode;
  // the new binding carries the new revisionId so tap messages from
  // the old frame/revision are rejected as stale.
  function syncSelection() {
    const base = mount.session.base;
    const key = base
      ? `${base.revisionId}|${base.draftVersion}|${JSON.stringify(base.manifest?.sections ?? [])}`
      : "none";
    if (
      selection &&
      key === selectionKey &&
      (mount.session.selectedId == null || selection.selectedId === mount.session.selectedId)
    )
      return selection;
    const mode = selection?.mode ?? "preview";
    if (selection?.pendingId || pendingTypedId)
      onAnnouncement?.(
        "Your pending section switch was cleared because the site changed. Your current change is still here.",
      );
    selection = createJoinedSelection({
      session: mount.session,
      projectId,
      revisionId: base?.revisionId ?? null,
      nonce,
      frameId,
    });
    if (mode === "select") selection.setMode("select");
    selectionKey = key;
    pendingTypedId = null;
    return selection;
  }

  const typedDirty = () => {
    const t = mount.typedTitle;
    if (t == null) return false;
    const cur = mount.session.base?.manifest?.sections?.find(
      (s) => s.id === mount.session.selectedId,
    );
    return t !== (cur?.fields?.title ?? "");
  };

  function finishSelect(result) {
    if (result && !result.rejected && !result.requiresResolve) {
      // Enter through the mount so typed text for the old section is
      // cleared and the panel re-renders with focus restore.
      mount.selectSection(result.selectedId);
      syncSelection();
      onAnnouncement?.(result.announcement ?? selection.announcement());
    }
    return result;
  }

  function guardTyped(id) {
    if (id !== mount.session.selectedId && typedDirty() && mount.session.state !== "previewing") {
      pendingTypedId = id;
      return {
        requiresResolve: true,
        pendingId: id,
        state: "typed-unpreviewed",
        selectedId: mount.session.selectedId,
        announcement: "Finish or discard your typed change before switching sections.",
      };
    }
    return null;
  }

  const host = {
    mounted: true,
    mount,
    get session() {
      return mount.session;
    },
    get selection() {
      return syncSelection();
    },
    // Host calls after panel actions it did not initiate (apply/undo/redo
    // clicks inside the panel) — or observes root mutations — so the
    // #180 binding follows the new revision.
    refresh() {
      if (disposed) return selection;
      mount.render();
      return syncSelection();
    },
    async acceptGenerated(body) {
      if (disposed) return mount.session.state;
      const s = await mount.acceptGenerated(body);
      syncSelection();
      return s;
    },
    async firstSave() {
      if (disposed) return mount.session.state;
      const s = await mount.firstSave();
      syncSelection();
      return s;
    },
    async openProjectRevision(read, opts = {}) {
      if (disposed) return { rejected: true, reason: "disposed" };
      // Dot 8123472822: reopen/Apply use the actual project revision
      // pointer (stored UUID), never the structured manifest ID
      // ("rev-<uuid>", src/workspace/http.mjs invariant). No pointer
      // or a mismatched manifest fails closed with zero calls.
      const pointer = opts.revisionId ?? read?.revisionId ?? null;
      const manifestId = read?.revision?.id ?? null;
      if (!pointer || typeof pointer !== "string")
        return { rejected: true, reason: "revision-pointer-required" };
      if (manifestId && manifestId !== pointer && manifestId !== `rev-${pointer}`)
        return { rejected: true, reason: "revision-pointer-mismatch" };
      const s = await mount.load(pointer, {
        draftVersion: opts.draftVersion ?? read?.draftVersion,
      });
      syncSelection();
      return s;
    },
    async load(revisionId, opts) {
      if (disposed) return mount.session.state;
      const s = await mount.load(revisionId, opts);
      syncSelection();
      return s;
    },
    setSelectMode(on) {
      if (disposed) return { rejected: true, reason: "disposed" };
      // Tap mode needs a bound frame or the parent-DOM overlay;
      // list/keyboard still work without either.
      const overlay =
        typeof tapSelectAvailable === "function"
          ? tapSelectAvailable() === true
          : tapSelectAvailable === true;
      if (on && !overlay && ![nonce, frameId, projectId].every((v) => typeof v === "string" && v))
        return { rejected: true, reason: "bridge-not-bound", mode: syncSelection().mode };
      return syncSelection().setMode(on ? "select" : "preview");
    },
    selectFromList(id) {
      if (disposed) return { rejected: true, reason: "disposed" };
      syncSelection();
      return guardTyped(id) ?? finishSelect(selection.selectFromList(id));
    },
    handleBridgeMessage(msg) {
      if (disposed) return { rejected: true, reason: "disposed" };
      syncSelection();
      // Typed guard applies to taps too, but only for a bound message:
      // let the selection controller reject forged/stale first.
      if (
        msg &&
        msg.frameId === frameId &&
        msg.nonce === nonce &&
        msg.projectId === projectId &&
        msg.revisionId === mount.session.base?.revisionId &&
        typeof msg.sectionId === "string" &&
        Object.keys(msg).every((k) =>
          ["nonce", "projectId", "revisionId", "frameId", "sectionId"].includes(k),
        ) &&
        selection.mode === "select"
      ) {
        const blocked = guardTyped(msg.sectionId);
        if (blocked) return blocked;
      }
      return finishSelect(selection.handleBridgeMessage(msg));
    },
    key(name) {
      if (disposed) return { rejected: true, reason: "disposed" };
      syncSelection();
      if (name === "Enter" || name === " ") {
        const rows = selection.rows();
        const focused = rows.find((r) => r.tabIndex === 0)?.id;
        if (focused) {
          const blocked = guardTyped(focused);
          if (blocked) return blocked;
        }
      }
      return finishSelect(selection.key(name));
    },
    confirmDiscardAndSelect() {
      if (disposed) return { rejected: true, reason: "disposed" };
      syncSelection();
      if (pendingTypedId) {
        const id = pendingTypedId;
        pendingTypedId = null;
        mount.clearTyped();
        return finishSelect(selection.selectFromList(id));
      }
      return finishSelect(selection.confirmDiscardAndSelect());
    },
    keepEditing() {
      if (disposed) return { rejected: true, reason: "disposed" };
      pendingTypedId = null;
      return syncSelection().keepEditing();
    },
    rows() {
      return disposed ? [] : syncSelection().rows();
    },
    leaveGuard: () => mount.leaveGuard(),
    // Editor-shell HTML + actions Job mounts beside the preview.
    shellHtml() {
      if (disposed) return "";
      const sel = syncSelection();
      const bound =
        (typeof tapSelectAvailable === "function"
          ? tapSelectAvailable() === true
          : tapSelectAvailable === true) ||
        [nonce, frameId, projectId].every((v) => typeof v === "string" && v);
      return (
        renderSelectModeToggle({
          mode: sel.mode,
          available: bound,
          unsupported: mount.session.state === "unsupported",
        }) + renderSectionList(sel.rows())
      );
    },
    shellAction(action, id) {
      if (disposed) return { rejected: true, reason: "disposed" };
      if (action === "toggle-select") return host.setSelectMode(syncSelection().mode !== "select");
      if (action === "select-section") return host.selectFromList(id);
      return { rejected: true, reason: "unknown-action" };
    },
    get disposed() {
      return disposed;
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      selection = null;
      pendingTypedId = null;
      mount.unmount();
    },
  };
  return host;
}

// Signal-first mount (ChatGPT 8139092791): ask the separate server
// signal only once the workspace is mounted; anything but strict
// true returns the inert off-host and touches no root/transport.
export async function mountStudioSectionHostWhenSignalled({
  loadFlag,
  fetchFn,
  workspaceMounted = false,
  ...hostOpts
} = {}) {
  const gate = createSectionSignalGate({ loadFlag, fetchFn });
  const enabled = await gate.check({ workspaceMounted });
  gate.dispose();
  return createStudioSectionHost({ ...hostOpts, fetchFn, enabled });
}
