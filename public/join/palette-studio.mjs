// #68 palette — Studio mount-ready joined module (Kevin, 2026-12-27).
//
// Job mounts this in the Design panel (single shared-Studio integration
// owner, #68 8096700092); Kevin owns this isolated module. It is bound to
// the REAL studio-save-client shapes on main, not the earlier fixture
// transport: client.reopen(projectId), client.save({projectId,
// baseRevisionId, draftVersion, html}), client.check(projectId) and
// client.replay(projectId, html). The save client owns the operation
// journal/idempotency; this module never invents an operationId or route.
//
// Rules: preview rewrites only the seven scoped :root token values and
// goes to the preview frame via onPreview — the saved document is never
// touched by preview/cancel (zero saves). Apply is one whole-document
// save (documentContractVersion 1, forced inside the save client) and
// "Applied" is claimed only after a confirmed receipt AND an exact
// reopen (revisionId + draftVersion + palette + non-token bytes).
// Next-50 successor: typing is never clobbered by an invalid partial
// colour, client exceptions/statuses never strand the panel in
// "applying", an unverified apply locks until reload, and Undo is
// one-shot (not a redo toggle).
// Structured (section-contract) sites arrive as unsupported_revision
// from reopen and are gated honestly — never converted to HTML to save
// colours (Dot, #68 8123506199). Legacy HTML without exactly one valid
// token block is unsupported and byte-identical. No inference, no quota.

export const PALETTE_TOKENS = Object.freeze([
  "--bg",
  "--surface",
  "--ink",
  "--muted",
  "--accent",
  "--accent-ink",
  "--line",
]);
const HEX = /^#[0-9a-fA-F]{6}$/;
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

// Opaque #rgb / #rrggbb / rgb() / rgba(alpha=1) / hsl() / hsla(alpha=1)
// normalise to #rrggbb; alpha<1, var(), named and color-mix values stay
// unsupported rather than guessed (generation prompt names no format).
export function normalizeColor(value) {
  if (typeof value !== "string") return null;
  const v = value
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  let m = v.match(/^#([0-9a-f]{3})$/);
  if (m) return "#" + [...m[1]].map((c) => c + c).join("");
  if (HEX.test(v)) return v;
  m = v.match(
    /^rgba?\(\s*([\d.]+)(%?)[ ,]+([\d.]+)(%?)[ ,]+([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/,
  );
  if (m) {
    const alpha = m[7] === undefined ? 1 : m[8] ? Number(m[7]) / 100 : Number(m[7]);
    if (alpha !== 1) return null;
    const ch = [1, 3, 5].map((i) => {
      const n = m[i + 1] ? (Number(m[i]) / 100) * 255 : Number(m[i]);
      return Math.round(Math.min(255, Math.max(0, n)));
    });
    return "#" + ch.map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  m = v.match(
    /^hsla?\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/,
  );
  if (m) {
    const alpha = m[4] === undefined ? 1 : m[5] ? Number(m[4]) / 100 : Number(m[4]);
    if (alpha !== 1) return null;
    const h = (((Number(m[1]) % 360) + 360) % 360) / 360;
    const sat = Number(m[2]) / 100;
    const lig = Number(m[3]) / 100;
    const f = (n) => {
      const k = (n + h * 12) % 12;
      return lig - sat * Math.min(lig, 1 - lig) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return (
      "#" +
      [f(0), f(8), f(4)]
        .map((x) =>
          Math.round(x * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }
  return null;
}

export function parsePalette(html) {
  if (typeof html !== "string") return { status: "unsupported", reason: "not-a-document" };
  const roots = [...html.matchAll(/:root\s*\{([^}]*)\}/g)];
  if (roots.length !== 1)
    return {
      status: "unsupported",
      reason: roots.length ? "multiple-root-blocks" : "no-root-block",
    };
  const palette = {};
  for (const token of PALETTE_TOKENS) {
    const hits = [...roots[0][1].matchAll(new RegExp(`(${token})\\s*:\\s*([^;}]+)`, "g"))];
    if (hits.length !== 1)
      return {
        status: "unsupported",
        reason: `token-${token}-${hits.length ? "duplicated" : "missing"}`,
      };
    const value = normalizeColor(hits[0][2]);
    if (!value) return { status: "unsupported", reason: `token-${token}-not-opaque-color` };
    palette[token] = value;
  }
  return { status: "ok", palette };
}

function luminance(hex) {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Plain-language warnings naming the pair; never silently recolours.
export function contrastWarnings(p) {
  const pairs = [
    ["--ink", "--bg", 4.5, "Body text on the page background"],
    ["--ink", "--surface", 4.5, "Body text on section backgrounds"],
    ["--muted", "--bg", 4.5, "Secondary text on the page background"],
    ["--accent-ink", "--accent", 4.5, "Button text on the accent colour"],
    ["--accent", "--bg", 3.0, "Accent headings/links on the page background"],
  ];
  return pairs
    .map(([fg, bg, min, label]) => ({ fg, bg, min, label, ratio: contrastRatio(p[fg], p[bg]) }))
    .filter((w) => w.ratio < w.min)
    .map((w) => ({
      ...w,
      message: `${w.label} may be hard to read (${w.ratio.toFixed(2)}:1, aim for ${w.min}:1).`,
    }));
}

export function validateCandidate(candidate) {
  if (!candidate || typeof candidate !== "object")
    return { status: "invalid", reason: "not-an-object" };
  const palette = {};
  for (const token of PALETTE_TOKENS) {
    palette[token] = normalizeColor(candidate[token] ?? "");
    if (!palette[token]) return { status: "invalid", reason: `token-${token}-not-opaque-color` };
  }
  const extra = Object.keys(candidate).filter((k) => !PALETTE_TOKENS.includes(k));
  if (extra.length) return { status: "invalid", reason: `unknown-token-${extra[0]}` };
  return { status: "ok", palette };
}

// Token-only rewrite inside the single :root block; layout, copy and
// photos stay byte-identical (asserted in tests via nonTokenBytes).
export function previewPalette(html, candidate) {
  const current = parsePalette(html);
  if (current.status !== "ok") return current;
  const valid = validateCandidate(candidate);
  if (valid.status !== "ok") return valid;
  let out = html;
  for (const token of PALETTE_TOKENS) {
    out = out.replace(
      new RegExp(`(:root\\s*\\{[^}]*?${token}\\s*:\\s*)[^;}]+?(\\s*(?:;|(?=\\})))`),
      `$1${valid.palette[token]}$2`,
    );
  }
  return {
    status: "previewing",
    html: out,
    palette: valid.palette,
    warnings: contrastWarnings(valid.palette),
  };
}

// Document with token values blanked: equality proves nothing else moved.
export function nonTokenBytes(html) {
  let out = String(html ?? "");
  for (const token of PALETTE_TOKENS)
    out = out.replace(new RegExp(`(:root\\s*\\{[^}]*?${token}\\s*:\\s*)[^;}]+`, "g"), "$1·");
  return out;
}

const onColor = (hex) =>
  contrastRatio(hex, "#000000") >= contrastRatio(hex, "#ffffff") ? "#000000" : "#ffffff";
const mix = (a, b, t) =>
  "#" +
  [1, 3, 5]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

// The five Design-tab presets already shown read-only in app.js, expanded
// to the full seven-token contract deterministically (surface/line are
// bg→ink mixes, muted is ink softened toward bg, accent-ink is the
// higher-contrast of black/white on the accent).
export const PALETTE_PRESETS = Object.freeze(
  [
    ["Matcha", "#f6f0e4", "#344b34", "#71865d"],
    ["Minimal", "#fafaf7", "#242424", "#777777"],
    ["Ocean", "#eff5f7", "#173c52", "#397a95"],
    ["Terracotta", "#fff3e8", "#733f2d", "#b76e50"],
    ["Midnight", "#202722", "#f2e9d6", "#adc69d"],
  ].map(([name, bg, ink, accent]) =>
    Object.freeze({
      name,
      palette: Object.freeze({
        "--bg": bg,
        "--surface": mix(bg, ink, 0.06),
        "--ink": ink,
        "--muted": mix(ink, bg, 0.35),
        "--accent": accent,
        "--accent-ink": onColor(accent),
        "--line": mix(bg, ink, 0.18),
      }),
    }),
  ),
);

const samePalette = (a, b) => !!a && !!b && PALETTE_TOKENS.every((t) => a[t] === b[t]);

// Joined controller. Host supplies the real save client, the projectId,
// onPreview(html|null) for the preview frame only, onApplied(head) so the
// editor buffer adopts the exact reopened document, and optionally a
// storage adapter {read(key), write(key,value), clear(key)} used only to
// restore an unconfirmed candidate after a page reload (the save
// client's journal already persists the operation itself).
export function createPaletteStudio({ client, projectId, onPreview, onApplied, storage } = {}) {
  if (!client?.reopen || !client?.save || !client?.check || !projectId)
    throw new TypeError("palette-studio: pass { client, projectId } from studio-save-client");
  const storeKey = `liveward:palette-pending:${projectId}`;
  let state = { name: "closed" };
  let head = null; // { revisionId, draftVersion, html, palette }
  let original = null; // palette at first open, for Reset
  let previous = null; // palette before last applied change, for Undo
  let seq = 0;

  const view = () => ({
    state: state.name,
    palette: head?.palette ?? null,
    candidate: state.candidate ?? head?.palette ?? null,
    warnings: state.warnings ?? [],
    message: state.message ?? "",
    announcement: state.message ?? "",
    announcementSeq: seq,
    canApply:
      state.name === "previewing" &&
      !!state.candidate &&
      !samePalette(state.candidate, head.palette),
    canCancel: state.name === "previewing" || state.name === "failed" || state.name === "invalid",
    canReset: !!head && state.name !== "applying" && state.name !== "unsupported" && !state.locked,
    canUndoPrevious: !!previous && state.name === "applied",
    locked: !!state.locked,
    recovery:
      state.name === "conflict" || state.name === "applied-unverified"
        ? { action: "reload", label: "Reload latest version" }
        : state.name === "unknown"
          ? { action: "check", label: "Check save status" }
          : null,
    head: head ? { revisionId: head.revisionId, draftVersion: head.draftVersion } : null,
  });
  const set = (next) => {
    state = next;
    seq++;
    return view();
  };
  const persistPending = async (candidate) => {
    try {
      if (candidate) await storage?.write(storeKey, JSON.stringify({ candidate }));
      else await storage?.clear(storeKey);
    } catch {
      // Reload-restore is best-effort; the journal still guards the save.
    }
  };

  async function open() {
    if (state.name === "applying") return view();
    let res;
    try {
      res = await client.reopen(projectId);
    } catch {
      return set({
        name: "failed",
        message: "Your saved website could not be loaded. Nothing has changed.",
      });
    }
    if (res?.status === "unsupported_revision")
      return set({
        name: "unsupported",
        message: "Colour editing isn't available for this site yet. Your site is unchanged.",
      });
    if (res?.status === "empty")
      return set({
        name: "unsupported",
        message: "Save your website first, then edit its colours.",
      });
    if (res?.status !== "ok")
      return set({
        name: "failed",
        message: "Your saved website could not be loaded. Nothing has changed.",
      });
    const p = res.project;
    const parsed = parsePalette(p.revision.html);
    if (parsed.status !== "ok")
      return set({
        name: "unsupported",
        message: "Colour editing isn't available for this site yet. Your site is unchanged.",
      });
    head = {
      revisionId: p.revisionId,
      draftVersion: p.draftVersion,
      html: p.revision.html,
      palette: parsed.palette,
    };
    original ??= parsed.palette;
    // A candidate persisted before an unconfirmed save re-enters locked:
    // edits stay blocked until Check save status resolves the journal.
    let restored = null;
    try {
      restored = JSON.parse((await storage?.read(storeKey)) ?? "null")?.candidate ?? null;
    } catch {
      restored = null;
    }
    if (
      restored &&
      validateCandidate(restored).status === "ok" &&
      !samePalette(restored, head.palette)
    )
      return set({
        name: "unknown",
        locked: true,
        candidate: restored,
        message: "A colour change may already have saved. Check save status before editing.",
      });
    // Reload recovery from the durable journal (Dot HOLD #347): the
    // persisted candidate can be cleared by a project switch or
    // teardown, but the account-bound journal still holds a lost
    // Apply. Probe it read-only and surface Check instead of normal
    // controls; only the explicit Check settles it, never a second
    // Apply. The candidate colours are unknown here, so the current
    // head palette stands in and Check reopens exactly.
    if (typeof client.pending === "function") {
      let pending = null;
      try {
        pending = await client.pending(projectId);
      } catch {
        pending = { pending: true };
      }
      if (pending?.pending === true)
        return set({
          name: "unknown",
          locked: true,
          candidate: head.palette,
          journalPending: true,
          message: "A colour change may already have saved. Check save status before editing.",
        });
    }
    return set({ name: "current", message: "" });
  }

  function preview(candidate) {
    if (!head || state.locked || state.name === "applying") return view();
    const p = previewPalette(head.html, candidate);
    if (p.status !== "previewing")
      // Keep exactly what the person typed (partial hex while editing)
      // so re-rendering never clobbers it; Apply stays gated off.
      return set({
        name: "invalid",
        candidate: { ...candidate },
        message: "That colour isn't valid yet. Use a hex colour like #2d463c.",
      });
    onPreview?.(p.html);
    return set({
      name: "previewing",
      candidate: p.palette,
      previewHtml: p.html,
      warnings: p.warnings,
      message:
        "Previewing colours — your saved site has not changed yet." +
        (p.warnings.length
          ? ` ${p.warnings.length} contrast warning${p.warnings.length === 1 ? "" : "s"} below.`
          : ""),
    });
  }

  function cancel() {
    if (state.locked || state.name === "applying") return view();
    onPreview?.(null);
    return set({
      name: "current",
      message: "Colour preview cancelled. Your saved site is unchanged.",
    });
  }

  // Verify a confirmed receipt against a fresh exact reopen. Anything
  // short of exact is reported unverified, never claimed applied.
  async function verifyApplied(
    receipt,
    candidate,
    priorPalette,
    priorHtml,
    { isUndo = false } = {},
  ) {
    let res;
    try {
      res = await client.reopen(projectId);
    } catch {
      res = null;
    }
    const p = res?.status === "ok" ? res.project : null;
    const parsed = p ? parsePalette(p.revision.html) : null;
    const exact =
      p &&
      p.revisionId === receipt.revisionId &&
      p.draftVersion === receipt.draftVersion &&
      parsed.status === "ok" &&
      samePalette(parsed.palette, candidate) &&
      nonTokenBytes(p.revision.html) === nonTokenBytes(priorHtml);
    if (!exact)
      // Locked: editing over an unverified head could conflict or
      // overwrite. Pending candidate stays persisted for reload/check.
      return set({
        name: "applied-unverified",
        locked: true,
        candidate,
        message:
          "Your colours saved, but the reopened site could not be verified exactly. Reload the latest version to check before editing.",
      });
    await persistPending(null);
    previous = isUndo ? null : priorPalette;
    head = {
      revisionId: p.revisionId,
      draftVersion: p.draftVersion,
      html: p.revision.html,
      palette: parsed.palette,
    };
    onPreview?.(null);
    onApplied?.({ ...head });
    return set({ name: "applied", message: "Colours applied and saved." });
  }

  async function applyCandidate(candidate, { isUndo = false } = {}) {
    const p = previewPalette(head.html, candidate);
    if (p.status !== "previewing") return preview(candidate);
    const priorPalette = head.palette;
    const priorHtml = head.html;
    await persistPending(p.palette);
    set({
      name: "applying",
      candidate: p.palette,
      previewHtml: p.html,
      message: "Saving colours…",
    });
    let res;
    try {
      res = await client.save({
        projectId,
        baseRevisionId: head.revisionId,
        draftVersion: head.draftVersion,
        html: p.html,
      });
    } catch {
      // A thrown save may still have reserved/recorded the operation;
      // treat as outcome-unknown, never as a clean failure to retry.
      res = { status: "outcome_unconfirmed" };
    }
    if (res?.status === "confirmed")
      return verifyApplied(res, p.palette, priorPalette, priorHtml, { isUndo });
    if (res?.status === "conflict") {
      await persistPending(null);
      return set({
        name: "conflict",
        locked: true,
        candidate: p.palette,
        message:
          "A newer version of your site exists. Reload it, then apply your colours again — nothing was overwritten.",
      });
    }
    if (
      res?.status === "outcome_unconfirmed" ||
      res?.status === "pending_operation" ||
      res?.status === "busy"
    )
      return set({
        name: "unknown",
        locked: true,
        candidate: p.palette,
        previewHtml: p.html,
        message: "We couldn't confirm that save. Check save status before editing colours again.",
      });
    await persistPending(null);
    return set({
      name: "failed",
      locked: res?.status === "session_changed" || res?.status === "session_ended",
      candidate: p.palette,
      previewHtml: p.html,
      message:
        res?.status === "capacity" ||
        res?.status === "disabled" ||
        res?.status === "storage_unavailable"
          ? "Saving is temporarily unavailable. Your site is unchanged — try again shortly."
          : res?.status === "local_only"
            ? "These colours stay on this device only and were not saved."
            : res?.status === "session_changed" || res?.status === "session_ended"
              ? "Your sign-in changed. Sign in again before editing colours."
              : "That palette could not be saved. Your site is unchanged.",
    });
  }

  return Object.freeze({
    view,
    open,
    preview,
    previewPreset(name) {
      const preset = PALETTE_PRESETS.find((x) => x.name === name);
      return preset ? preview(preset.palette) : view();
    },
    previewReset() {
      return original ? preview(original) : view();
    },
    cancel,
    async apply() {
      if (state.name !== "previewing" || !state.candidate) return view();
      if (samePalette(state.candidate, head.palette))
        return set({ ...state, message: "These are already your site's colours." });
      return applyCandidate(state.candidate);
    },
    async undoPrevious() {
      if (!previous || state.name !== "applied") return view();
      return applyCandidate(previous, { isUndo: true });
    },
    // Conflict recovery: reload the new head, re-preview the kept
    // candidate over the other writer's copy. Never overwrites.
    async reload() {
      if (state.name !== "conflict" && state.name !== "applied-unverified") return view();
      const candidate = state.candidate;
      const wasUnverified = state.name === "applied-unverified";
      await persistPending(null);
      const opened = await open();
      if (opened.state !== "current") return opened;
      if (wasUnverified && samePalette(head.palette, candidate)) {
        onPreview?.(null);
        onApplied?.({ ...head });
        return set({ name: "applied", message: "Colours applied and saved." });
      }
      return preview(candidate);
    },
    // Outcome-unknown recovery via the save client's journal check.
    // Confirmed = verify exact reopen, no second save. No pending
    // operation = the save never landed; reload and re-preview.
    async checkSave() {
      if (state.name !== "unknown") return view();
      const candidate = state.candidate;
      const priorPalette = head.palette;
      const priorHtml = head.html;
      let res;
      try {
        res = await client.check(projectId);
      } catch {
        res = null;
      }
      if (res?.status === "confirmed")
        return verifyApplied(res, candidate, priorPalette, priorHtml);
      if (
        res?.status === "no_pending_operation" ||
        res?.status === "not_saved" ||
        res?.status === "newer_revision" ||
        res?.status === "conflict"
      ) {
        if (state.journalPending && res?.status !== "newer_revision") {
          // Journal-derived recovery with no known candidate: the
          // lost operation conclusively did not land (or none was
          // recorded), so reload clean without claiming an Apply.
          await persistPending(null);
          const opened = await open();
          if (opened.state !== "current") return opened;
          onPreview?.(null);
          return set({ name: "current", message: "" });
        }
        await persistPending(null);
        const opened = await open();
        if (opened.state !== "current") return opened;
        if (samePalette(head.palette, candidate)) {
          // Palette matches but no receipt verified the exact bytes:
          // adopt the reopened head honestly, do not claim our save.
          await persistPending(null);
          onPreview?.(null);
          onApplied?.({ ...head });
          return set({
            name: "applied",
            message: "Your site already has these colours. Latest version loaded.",
          });
        }
        return preview(candidate);
      }
      return set({
        ...state,
        message: "Still couldn't confirm that save. Check again before editing colours.",
      });
    },
  });
}

const TOKEN_LABELS = {
  "--bg": "Background",
  "--surface": "Surface",
  "--ink": "Text",
  "--muted": "Muted text",
  "--accent": "Accent",
  "--accent-ink": "Text on accent",
  "--line": "Lines",
};

// Panel HTML for the Design tab. Exactly one aria-live region; the
// visible message is that region, so nothing is announced twice.
export function renderPalettePanel(v) {
  // No generic controls without a loaded palette: Dot's native QA on
  // #347 saw blank token fields and preset buttons beside a load
  // failure, which reads as a broken editor rather than an honest
  // state. Closed (first open in flight), unsupported, and failed
  // render the message only.
  if (v.state === "closed")
    return `<p class="hint" aria-live="polite">Loading your site's colours…</p>`;
  // A failed Apply keeps its candidate and Cancel; only a failed
  // first load (no candidate) is message-only.
  if (v.state === "unsupported" || (v.state === "failed" && !v.candidate))
    return `<p class="hint" aria-live="polite">${esc(v.message)}</p>`;
  const candidate = v.candidate ?? {};
  const fields = PALETTE_TOKENS.map((token) => {
    const value = candidate[token] ?? "";
    const id = `palette-token${token}`;
    return `<div class="palette-field"><label for="${esc(id)}">${esc(TOKEN_LABELS[token])}</label><span class="palette-swatch" aria-hidden="true" style="background:${esc(HEX.test(value) ? value : "transparent")}"></span><input id="${esc(id)}" data-palette-token="${esc(token)}" value="${esc(value)}" inputmode="text" autocomplete="off" spellcheck="false" ${v.locked || v.state === "applying" ? "disabled" : ""}></div>`;
  }).join("");
  const presets = PALETTE_PRESETS.map(
    (p) =>
      `<button type="button" data-palette-preset="${esc(p.name)}" ${v.locked || v.state === "applying" ? "disabled" : ""}>${esc(p.name)}</button>`,
  ).join("");
  const warnings = v.warnings.length
    ? `<ul class="palette-warnings">${v.warnings.map((w) => `<li>${esc(w.message)}</li>`).join("")}</ul>`
    : "";
  return `<div class="palette-panel"><div class="row">${presets}</div>${warnings}<div class="palette-fields">${fields}</div><div class="row"><button type="button" class="primary" data-palette-action="apply" ${v.canApply ? "" : "disabled"}>Apply colours</button><button type="button" data-palette-action="reset" ${v.canReset ? "" : "disabled"}>Reset</button><button type="button" data-palette-action="cancel" ${v.canCancel ? "" : "disabled"}>Cancel</button>${v.recovery ? `<button type="button" data-palette-action="${esc(v.recovery.action)}">${esc(v.recovery.label)}</button>` : ""}${v.canUndoPrevious ? `<button type="button" data-palette-action="undo">Undo palette change</button>` : ""}</div><p class="hint" aria-live="polite" data-announcement-seq="${esc(v.announcementSeq)}">${esc(v.announcement)}</p></div>`;
}

// DOM mount for Job: root is the Design-panel container. Re-renders on
// every action, delegates input/click/Escape, preserves typing focus.
export function mountPalettePanel({ root, studio } = {}) {
  if (!root || !studio) throw new TypeError("palette-studio: pass { root, studio }");
  const render = () => {
    const doc = root.ownerDocument;
    const active = doc?.activeElement;
    const activeId = active?.dataset?.paletteToken ? active.id : null;
    const sel = activeId ? [active.selectionStart, active.selectionEnd] : null;
    root.innerHTML = renderPalettePanel(studio.view());
    if (activeId) {
      const el = doc?.getElementById?.(activeId);
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(sel[0], sel[1]);
        } catch {
          // Colour inputs may not support selection; focus is enough.
        }
      }
    }
  };
  const candidateFromInputs = () =>
    Object.fromEntries(
      [...root.querySelectorAll("[data-palette-token]")].map((el) => [
        el.dataset.paletteToken,
        el.value,
      ]),
    );
  const onInput = (e) => {
    if (e.target?.dataset?.paletteToken) {
      studio.preview(candidateFromInputs());
      render();
    }
  };
  const onClick = async (e) => {
    const preset = e.target?.dataset?.palettePreset;
    const action = e.target?.dataset?.paletteAction;
    if (preset) studio.previewPreset(preset);
    else if (action === "apply") await studio.apply();
    else if (action === "reset") studio.previewReset();
    else if (action === "cancel") studio.cancel();
    else if (action === "reload") await studio.reload();
    else if (action === "check") await studio.checkSave();
    else if (action === "undo") await studio.undoPrevious();
    else return;
    render();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      studio.cancel();
      render();
    }
  };
  root.addEventListener("input", onInput);
  root.addEventListener("click", onClick);
  root.addEventListener("keydown", onKey);
  render();
  return Object.freeze({
    render,
    unmount() {
      root.removeEventListener("input", onInput);
      root.removeEventListener("click", onClick);
      root.removeEventListener("keydown", onKey);
      root.innerHTML = "";
    },
  });
}
