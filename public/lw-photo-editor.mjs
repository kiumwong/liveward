// Photo editor mounted in Studio #photosPanel (Job #165, local candidate,
// merged copy Dec 28 22:20 ET, final lane Dec 28 22:34 ET: iframe
// click-select via lw-photo-preview-bridge.mjs (nonce-CSP bridge, see that
// file's security model), V8-parity CSS improvements, and decorative /
// screen-reader preparation (NOT a screen-reader pass — deferred, no SR
// run; DOM/ARIA assertions only).
// Host contract: mountPhotoEditor({root,getHtml,commit,listCurated,
// swapCurated,saveLabel,projectKey}) — commit(nextHtml,note) is Studio
// commitDraft and
// the ONLY write path: Apply/Remove/Undo/Restore = draft edit = dirty. The
// editor owns NO store, NO Save/Check dispatch, NO receipt/baseRevision
// (Dot shared-head ruling: one saved head, owned by workspace-mount
// autosave/externalSave). saveState text mirrors host.saveLabel() (the
// mount label); a legacy host.store/projectId is deliberately not read.
// projectKey() is read only as an isolation fence (see fenceProject): the
// editor is a singleton that survives project switches, so pending
// Add/Replace drafts, the rights tick and in-flight uploads are bound to
// the project identity/epoch they started in and discarded on any change,
// even when the next project's HTML is byte-identical.
// Clicking a photo inside the site-preview iframe selects it here via
// selectSlot(), wired by the host through lw-photo-preview-bridge.mjs:
// sandbox="allow-scripts" (never allow-same-origin) + per-render CSP
// nonce so ONLY the injected bridge script runs and customer script /
// inline handlers stay blocked. Thumbnail click-select in this panel is
// the keyboard/screen-reader equivalent and remains primary. Host may
// pass onSelectionChange(id, position) to highlight the preview photo.
import {
  listPhotoSlots,
  applySlotEdit,
  insertPhotoSlot,
  removePhotoSlot,
  missingAltSlots,
  movePhotoSlot,
  DEFAULT_FRAME,
} from "./lw-photo-slots.mjs";
import { CURATED_CATALOG, photoDataUri } from "./curated-photos.js";
import { downscaleUpload, isSupportedUpload, uploadBudgetChars } from "./lw-photo-upload.mjs";
import { removePhotoCredit } from "./curated-credits.js";
const el = (tag, attrs = {}, text = "") => {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  if (text) e.textContent = text;
  return e;
};
export function mountPhotoEditor(host) {
  const {
    root,
    getHtml,
    commit,
    listCurated,
    swapCurated,
    saveLabel,
    onSelectionChange,
    projectKey,
  } = host; // store/projectId deliberately not read; projectKey is an isolation fence only
  root.innerHTML = "";
  // V8 CSS (accent tokens, selected framing state, clipped preview, pill
  // file button, equal framing pair, primary Apply, save-state pill) +
  // clickdrag thumbnail/drag styles + sheet/thumbnail styles. Compared
  // against the frozen V8 prototype (PR #259) Dec 31: phone sheet is the
  // V8 inspector's 54dvh foldable sheet and the preview/library geometry
  // follow V8, but full parity is NOT proven — the desktop editor now opens in
  // V8's two-column dialog, yet picker/library/AI states still differ.
  const style = el(
    "style",
    {},
    `#lwPhotoEditor{display:grid;gap:10px;accent-color:var(--accent,#214d41)}#lwPhotoEditor h4{margin:0;font-size:16px}#lwPhotoEditor label{font-size:13px;font-weight:600}#lwPhotoEditor button,#lwPhotoEditor input,#lwPhotoEditor select{min-height:44px;box-sizing:border-box}#lwPhotoEditor select,#lwPhotoEditor input[type=text],#lwPhotoEditor input:not([type]),#lwPhotoEditor input[type=file],#lwPhotoEditor input[type=range]{width:100%}#lwPhotoEditor :focus-visible{outline:3px solid var(--accent,#214d41);outline-offset:2px}#lwPhotoEditor .row{display:flex;flex-wrap:wrap;gap:8px}#lwPhotoEditor .vpRow>button{flex:1 1 0;min-width:0;padding-inline:8px}#lwPhotoEditor .btnRow>button{flex:1 1 40%;min-width:0;padding-inline:8px}#lwPhotoEditor button[aria-pressed=true]{background:var(--accent,#214d41);color:var(--accent-ink,#fff);border-color:var(--accent,#214d41)}#lwPhotoApply{background:var(--accent,#214d41);color:var(--accent-ink,#fff);border-color:var(--accent,#214d41)}#lwPhotoUpload::file-selector-button{min-height:36px;margin-right:8px;padding:0 14px;border:1px solid var(--line-strong,#cbd6cd);border-radius:999px;background:var(--accent-soft,#e4eee5);color:var(--text,#22352e);font:inherit;font-weight:600;cursor:pointer}.lwPhotoPreviewWrap{overflow:hidden;border:1px solid var(--line,#dfe5df);border-radius:12px;background:var(--panel-muted,#f6f0e4);touch-action:none;cursor:grab}.lwPhotoPreviewWrap[data-dragging=true]{cursor:grabbing}#lwPhotoPreview{display:block;width:100%;aspect-ratio:4/3;max-height:260px;object-fit:cover;pointer-events:none;-webkit-user-drag:none}#lwPhotoSaveState{justify-self:start;margin:0;padding:4px 12px;border-radius:999px;background:var(--accent-soft,#e4eee5);font-size:13px;font-weight:600}#lwPhotoLive:empty{display:none}#lwPhotoEditor .btnRow{padding-top:8px;border-top:1px solid var(--line,#dfe5df)}#lwPhotoEditor [hidden],#lwPhotoSheetOpen[hidden],#lwPhotoSheetBackdrop[hidden]{display:none!important}#lwPhotoRemove{color:#9b2c2c}
#lwPhotoEditor .sheetHead{display:flex;align-items:center;gap:8px}#lwPhotoEditor .sheetHead h4{flex:1}
#lwPhotoSheetClose,#lwPhotoSheetOpen,#lwPhotoSheetFold,#lwPhotoSheetBackdrop,.lwSheetHandle{display:none}
#lwPhotoThumbsLabel{margin:0}
#lwPhotoThumbs{display:flex;flex-wrap:wrap;gap:8px}
#lwPhotoLibraryThumbs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}#lwPhotoLibraryThumbs .lwThumb img{aspect-ratio:1.7}
#lwPhotoEditor .lwThumb{display:grid;gap:4px;align-content:start;padding:6px;text-align:left;font-size:12px;line-height:1.25;min-height:44px;min-width:44px;background:var(--panel-muted,#f6f0e4);border:2px solid var(--line,#dfe5df);border-radius:12px;color:var(--text,#22352e);font:inherit;font-weight:600;cursor:pointer}
#lwPhotoThumbs .lwThumb{flex:0 1 96px}
#lwPhotoEditor .lwThumb img{display:block;width:100%;aspect-ratio:4/3;height:auto;object-fit:cover;border-radius:8px;background:var(--panel-muted,#f6f0e4);pointer-events:none}
#lwPhotoEditor .lwThumb .lwThumbLabel{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;min-height:2.5em}
#lwPhotoEditor .lwThumb .lwThumbState{font-size:11px;font-weight:700;color:var(--accent,#214d41);min-height:1.25em}
#lwPhotoEditor button:disabled,#lwPhotoEditor input:disabled,#lwPhotoEditor select:disabled{opacity:.55;cursor:not-allowed}
@media (hover:hover){#lwPhotoEditor .lwThumb:hover{border-color:var(--accent,#214d41)}}
#lwPhotoSaveState[data-state=saved]{background:var(--accent,#214d41);color:var(--accent-ink,#fff)}
#lwPhotoSaveState[data-state=attention]{background:#fef3c7;color:#92400e}
#lwPhotoEditor .lwSliderHead{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
#lwPhotoEditor .lwSliderHead output{font-size:12px;font-weight:700;color:var(--muted,#62716a);font-variant-numeric:tabular-nums}
#lwPhotoAltCount{margin:0;font-size:12px;color:var(--muted,#62716a);text-align:right}
#lwPhotoEditor .lwThumb[aria-pressed=true]{border-color:var(--accent,#214d41);box-shadow:inset 0 0 0 2px var(--accent,#214d41);background:var(--accent-soft,#e4eee5);color:var(--text,#22352e)}
#lwPhotoEditor{container-type:inline-size}
.lwPhotoColumns{display:grid;gap:10px}
.lwPhotoFrameCol,.lwPhotoReplaceCol{display:grid;gap:10px;align-content:start;min-width:0}
/* V8 dialog is two columns (framing left, Replace/Upload right) at its
   860px width; the narrow inspector rail and phone sheet stay one column.
   Keyed to the editor's own width so the dialog shell slice only has to
   widen the mount, not restructure it again. */
@container (min-width:640px){.lwPhotoColumns{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
/* V8 photo dialog shell (desktop): native <dialog> at min(860px,96vw),
   radius 20px, backdrop #10261fc2, opened only by the explicit Edit-photo
   button; the editor node moves into it, so the rail shows just the
   button. The phone sheet below is unchanged. */
#lwPhotoDialog{width:min(860px,96vw);max-height:95dvh;border:0;border-radius:20px;padding:20px;background:var(--panel,#fff);color:var(--text,#22352e)}
#lwPhotoDialog::backdrop{background:#10261fc2}
#lwPhotoDialog #lwPhotoSheetClose{display:block;min-width:44px}
#lwPhotoDialog{overflow-y:auto}#lwPhotoDialog h4{font-size:20px}#lwPhotoTitle:focus{outline:none}
#lwPhotoDialog #lwPhotoAdd{justify-self:start;padding-inline:16px}
#lwPhotoDialog .btnRow{position:sticky;bottom:-20px;background:var(--panel,#fff);padding:12px 0 4px}
#lwPhotoDialogOpen{width:100%;min-height:44px}
@media (min-width:761px){#lwPhotoEditorMount>#lwPhotoEditor{display:none}}
@media (max-width:760px){#lwPhotoDialogOpen{display:none}}
@media (max-width:760px){
#lwPhotoSheetBackdrop{display:block;position:fixed;inset:0;background:rgba(20,32,27,.45);z-index:59}
#lwPhotoSheetBackdrop[hidden]{display:none}
#lwPhotoEditor{position:fixed;left:0;right:0;bottom:0;z-index:60;max-height:54dvh;overflow-y:auto;overscroll-behavior:contain;scroll-padding-top:64px;scroll-padding-bottom:168px;background:var(--panel,#fff);border-top:1px solid var(--line-strong,#cbd6cd);border-radius:20px 20px 0 0;box-shadow:0 -6px 36px rgba(20,32,27,.25);padding:0 16px calc(16px + env(safe-area-inset-bottom))}
#lwPhotoEditor[data-sheet=closed]{display:none}
#lwPhotoEditor[data-folded=true]{max-height:64px;overflow:hidden}
#lwPhotoSheetFold{display:block;min-width:44px}
#lwPhotoSheetOpen{display:block;width:100%}
#lwPhotoSheetOpen[hidden]{display:none}
#lwPhotoSheetClose{display:block;min-width:44px}
.lwSheetHandle{display:block;width:44px;height:5px;border-radius:999px;background:var(--line-strong,#cbd6cd);margin:8px auto 4px}
#lwPhotoEditor .sheetHead{position:sticky;top:0;background:var(--panel,#fff);padding:4px 0 8px;z-index:1}
#lwPhotoEditor .btnRow{position:sticky;bottom:0;background:var(--panel,#fff);border-top:1px solid var(--line-strong,#cbd6cd);box-shadow:0 -8px 16px rgba(20,32,27,.12);display:grid;grid-template-columns:repeat(2,minmax(0,1fr));padding-bottom:calc(8px + env(safe-area-inset-bottom))}
#lwPhotoEditor .btnRow>button{flex:none;padding-inline:6px;font-size:13px}
}
@media (prefers-reduced-motion:no-preference) and (max-width:760px){#lwPhotoEditor{animation:lwSheetUp .22s ease-out}@keyframes lwSheetUp{from{transform:translateY(24px);opacity:.6}to{transform:none;opacity:1}}}`,
  );
  const backdrop = el("div", { id: "lwPhotoSheetBackdrop" });
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.hidden = true;
  const openBtn = el("button", { id: "lwPhotoSheetOpen", type: "button" }, "Edit a photo");
  openBtn.hidden = true;
  const wrap = el("section", { id: "lwPhotoEditor" });
  wrap.setAttribute("aria-label", "Photo editor");
  wrap.dataset.sheet = "open";
  const handle = el("div", { className: "lwSheetHandle" });
  handle.setAttribute("aria-hidden", "true");
  const title = el("h4", { id: "lwPhotoTitle", tabIndex: -1 }, "Edit a photo");
  const foldBtn = el("button", { id: "lwPhotoSheetFold", type: "button" }, "Fold");
  foldBtn.setAttribute("aria-expanded", "true");
  const closeBtn = el("button", { id: "lwPhotoSheetClose", type: "button" }, "Close");
  closeBtn.setAttribute("aria-label", "Close photo editor");
  const head = el("div", { className: "sheetHead" });
  head.append(title, foldBtn, closeBtn);
  const pickerLabel = el("label", { htmlFor: "lwPhotoPick" }, "Photo to edit");
  const picker = el("select", { id: "lwPhotoPick" });
  const thumbsLabel = el(
    "p",
    { id: "lwPhotoThumbsLabel", className: "hint" },
    "Placed photos — tap one to edit it",
  );
  const thumbs = el("div", { id: "lwPhotoThumbs", role: "group" });
  thumbs.setAttribute("aria-labelledby", "lwPhotoThumbsLabel");
  // Add-a-photo (#165 V8 UX): explicit entry point, always available —
  // including on a page with no photos yet. Nothing is inserted until
  // Apply; placement is chosen and named, never a surprise append.
  const addBtn = el("button", { id: "lwPhotoAdd", type: "button" }, "Add a photo");
  const placementLabel = el("label", { htmlFor: "lwPhotoPlacement" }, "Where should it go?");
  const placement = el("select", { id: "lwPhotoPlacement" });
  placement.append(
    el("option", { value: "after-selected" }, "After the selected photo"),
    el("option", { value: "top" }, "At the top of the page"),
    el("option", { value: "end" }, "At the end of the page"),
  );
  placementLabel.hidden = true;
  placement.hidden = true;
  const preview = el("img", { id: "lwPhotoPreview", alt: "", draggable: false });
  preview.setAttribute("aria-hidden", "true"); // preview duplicates the page photo; the description field below is the accessible source
  const previewWrap = el("div", { className: "lwPhotoPreviewWrap", tabIndex: 0 });
  previewWrap.setAttribute("role", "group");
  previewWrap.setAttribute("aria-roledescription", "framing control");
  previewWrap.setAttribute("aria-label", "Photo framing preview");
  previewWrap.setAttribute("aria-describedby", "lwPhotoPreviewNote");
  previewWrap.append(preview);
  const previewNote = el(
    "p",
    { id: "lwPhotoPreviewNote", className: "hint" },
    "Preview — drag to reposition, or focus the preview and use the arrow keys (Shift for bigger steps). Not saved until you Apply; it saves with your website.",
  );
  const libLabel = el("label", { htmlFor: "lwPhotoLibrary" }, "Replace from library");
  const libThumbs = el("div", { id: "lwPhotoLibraryThumbs" });
  libThumbs.setAttribute("role", "group");
  libThumbs.setAttribute("aria-label", "Library photos");
  const library = el("select", { id: "lwPhotoLibrary" });
  const altLabel = el("label", { htmlFor: "lwPhotoAlt" }, "Describe this photo (alt text)");
  const alt = el("input", { id: "lwPhotoAlt", maxLength: 160 });
  const altHint = el(
    "p",
    { id: "lwPhotoAltHint", className: "hint" },
    "Read aloud to screen-reader visitors. Up to 160 characters.",
  );
  alt.setAttribute("aria-describedby", "lwPhotoAltHint");
  const captionLabel = el(
    "label",
    { htmlFor: "lwPhotoCaption" },
    "Caption (shown under the photo)",
  );
  const caption = el("input", { id: "lwPhotoCaption", maxLength: 160 });
  const captionHint = el(
    "p",
    { id: "lwPhotoCaptionHint", className: "hint" },
    "Optional visible text under this photo. Leave empty for no caption.",
  );
  caption.setAttribute("aria-describedby", "lwPhotoCaptionHint");
  const altCount = el("p", { id: "lwPhotoAltCount" });
  altCount.setAttribute("aria-hidden", "true");
  // Decorative is an explicit choice, never inferred from an empty field:
  // empty + untoggled = missing description (warning, not blocking).
  const decorativeLabel = el("label", {});
  decorativeLabel.style.cssText = "display:flex;align-items:center;gap:10px;min-height:44px";
  const decorative = el("input", { id: "lwPhotoDecorative", type: "checkbox" });
  decorative.style.cssText = "width:24px;height:24px;min-height:24px;vertical-align:middle";
  decorative.setAttribute("aria-describedby", "lwPhotoDecorativeNote");
  decorativeLabel.append(
    decorative,
    document.createTextNode(
      " Decorative only \u2014 this photo adds no information, so no description is needed.",
    ),
  );
  const decorativeNote = el(
    "p",
    { id: "lwPhotoDecorativeNote", className: "hint" },
    "Marked decorative: screen readers skip this photo, so the description field is off. Untick Decorative only to describe it instead.",
  );
  decorativeNote.hidden = true;
  const altWarning = el("p", { id: "lwPhotoAltWarning", className: "hint" });
  altWarning.hidden = true;
  altWarning.style.cssText = "border-left:4px solid #b45309;padding-left:8px";
  const altSummary = el("p", { id: "lwPhotoAltSummary", className: "hint" });
  altSummary.hidden = true;
  // Stale-alt prompt: shown after a replacement when the previous photo had
  // a description (or decorative marking). The old text is already cleared
  // from the field; it comes back only if the person explicitly keeps it.
  const altPrompt = el("div", { id: "lwPhotoAltPrompt" });
  altPrompt.hidden = true;
  altPrompt.setAttribute("role", "group");
  altPrompt.setAttribute("aria-labelledby", "lwPhotoAltPromptText");
  altPrompt.style.cssText =
    "border:1px solid #b45309;border-radius:8px;padding:10px;display:grid;gap:8px";
  const altPromptText = el("p", { id: "lwPhotoAltPromptText" });
  const altPromptRow = el("div", { className: "row" });
  const altKeep = el(
    "button",
    { id: "lwPhotoAltKeep", type: "button" },
    "Keep previous description",
  );
  const altClear = el("button", { id: "lwPhotoAltClear", type: "button" }, "Clear description");
  altPromptRow.append(altKeep, altClear);
  altPrompt.append(altPromptText, altPromptRow);
  const rightsLabel = el("label", {});
  rightsLabel.style.cssText = "display:flex;align-items:center;gap:10px;min-height:44px";
  const rights = el("input", { id: "lwPhotoRights", type: "checkbox" });
  rights.style.cssText = "width:24px;height:24px;min-height:24px;vertical-align:middle";
  rightsLabel.append(
    rights,
    document.createTextNode(" I own or have permission to use photos I upload."),
  );
  const rightsNote = el(
    "p",
    { id: "lwPhotoRightsNote", className: "hint" },
    "JPEG, PNG, WebP or iPhone HEIC, up to 25 MB. Large photos are resized to fit the page.",
  );
  const uploadLabel = el("label", { htmlFor: "lwPhotoUpload" }, "Or upload your photo");
  const upload = el("input", {
    id: "lwPhotoUpload",
    type: "file",
    accept: "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif",
  });
  upload.setAttribute("aria-describedby", "lwPhotoRightsNote");
  const vpRow = el("div", { className: "row vpRow" });
  const vpD = el("button", { id: "lwFrameDesktop", type: "button" }, "Desktop framing");
  const vpP = el("button", { id: "lwFramePhone", type: "button" }, "Phone framing");
  vpRow.append(vpD, vpP);
  const sliders = {};
  const sliderRows = [];
  for (const [k, label, min, max, step] of [
    ["x", "Horizontal position", 0, 100, 1],
    ["y", "Vertical position", 0, 100, 1],
    ["zoom", "Zoom", 1, 3, 0.05],
  ]) {
    const l = el("label", { htmlFor: "lwFrame" + k }, label);
    const out = el("output", { id: "lwFrame" + k + "Out" });
    out.setAttribute("aria-hidden", "true");
    const headRow = el("div", { className: "lwSliderHead" });
    headRow.append(l, out);
    const s = el("input", { id: "lwFrame" + k, type: "range", min, max, step });
    sliders[k] = s;
    sliderRows.push(headRow, s);
  }
  const frameRow = el("div", { className: "row vpRow" });
  const resetFrame = el("button", { id: "lwPhotoResetFrame", type: "button" }, "Reset framing");
  const removePhoto = el("button", { id: "lwPhotoRemove", type: "button" }, "Remove this photo");
  frameRow.append(resetFrame, removePhoto);
  const saveState = el("p", { id: "lwPhotoSaveState", role: "status" }, "Unsaved changes");
  const live = el("p", { id: "lwPhotoLive", className: "hint" });
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  live.setAttribute("role", "status");
  const btnRow = el("div", { className: "row btnRow" });
  const apply = el("button", { id: "lwPhotoApply", type: "button" }, "Apply to draft");
  const cancel = el("button", { id: "lwPhotoCancel", type: "button" }, "Cancel");
  const undo = el("button", { id: "lwPhotoUndo", type: "button" }, "Undo photo change");
  const restore = el("button", { id: "lwPhotoRestore", type: "button" }, "Restore earlier version");
  btnRow.append(apply, cancel, undo, restore);
  // V8 dialog columns: framing (preview, Desktop/Phone toggle, sliders,
  // Reset/Remove) left; Replace/Upload and description right. DOM order
  // inside each column follows the V8 dialog; ids and commit paths are
  // unchanged, so Cancel still writes nothing and Apply is the only write.
  const frameCol = el("div", { className: "lwPhotoFrameCol" });
  frameCol.append(previewWrap, previewNote, vpRow, ...sliderRows, frameRow);
  const replaceCol = el("div", { className: "lwPhotoReplaceCol" });
  replaceCol.append(
    libLabel,
    libThumbs,
    library,
    altLabel,
    alt,
    altHint,
    captionLabel,
    caption,
    captionHint,
    altCount,
    decorativeLabel,
    decorativeNote,
    altWarning,
    altSummary,
    altPrompt,
    rightsLabel,
    rightsNote,
    uploadLabel,
    upload,
  );
  const columns = el("div", { className: "lwPhotoColumns" });
  columns.append(frameCol, replaceCol);
  wrap.append(
    style,
    handle,
    head,
    addBtn,
    pickerLabel,
    picker,
    thumbsLabel,
    thumbs,
    placementLabel,
    placement,
    columns,
    saveState,
    live,
    btnRow,
  );
  // Direct V8 Media panel (#165, prototype pinned in #332): Website,
  // Uploads, Library, AI images, Brand, Unused. It lives in the inspector
  // rail (the Photos/Media host Kevin's #331 shell preserves); choosing a
  // placement or previewing a destination opens the existing dialog/sheet
  // editor staged, so Apply to draft is still the only write and Cancel
  // still writes nothing. AI images and Brand are truthful planned
  // panels: no fake generation, no fake logo/favicon persistence.
  const mediaStyle = el(
    "style",
    {},
    `#lwMediaPanel{display:grid;gap:11px;min-width:0}#lwMediaTabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}#lwMediaTabs button{padding:4px 1px;font-size:12px;min-height:44px;border-radius:9px;box-sizing:border-box}#lwMediaTabs button[aria-pressed=true]{background:#194f40;color:#fff;border-color:#194f40}#lwMediaBody{display:grid;grid-template-columns:minmax(0,1fr);gap:11px;min-width:0;overflow-wrap:anywhere}#lwMediaBody strong{font-size:14px}#lwMediaStatus{margin:0;font-size:13px}#lwMediaStatus:empty{display:none}#lwMediaStatus[data-error=true]{color:#9b2c2c;font-weight:600}.lwMediaGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.lwMediaGrid.wideMedia{grid-template-columns:minmax(0,1fr)}#lwMediaBody .lwMediaTile{display:block;width:100%;max-width:100%;padding:0;text-align:left;overflow:hidden;background:#fff;border:1px solid #dce6df;border-radius:11px;cursor:pointer;font:inherit}#lwMediaBody .lwMediaTile:hover{border-color:#194f40}.lwMediaCrop{height:82px;display:grid;place-items:center;background:#eaf1e9;overflow:hidden;color:#194f40;font-size:24px}.lwMediaCrop img{display:block;width:100%;height:82px;object-fit:cover}.wideMedia .lwMediaCrop,.wideMedia .lwMediaCrop img{height:112px}.lwMediaTile .lwMediaCaption{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:8px;font-size:12px}#lwMediaBody select,#lwMediaBody input[type=search]{display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;border:1px solid #cdd9cc;border-radius:10px;padding:10px;background:#fff;color:inherit;min-height:44px}#lwMediaBody button{min-height:44px;box-sizing:border-box}#lwMediaBody .lwMediaPrimary{background:#194f40;color:#fff;border-color:#194f40}.lwMediaUnit{display:grid;gap:4px;align-content:start}.lwMiniBrowser{background:#eff3ed;padding:12px;border-radius:10px;display:flex;align-items:center;gap:8px}`,
  );
  const mediaWrap = el("section", { id: "lwMediaPanel" });
  mediaWrap.setAttribute("aria-label", "Media");
  const mediaTabs = el("div", { id: "lwMediaTabs", role: "group" });
  mediaTabs.setAttribute("aria-label", "Media category");
  const mediaBody = el("div", { id: "lwMediaBody" });
  // Visible mirror of the polite live region: panel actions (Brand,
  // rights, upload outcomes, Move, Hide) happen outside the dialog, so
  // their feedback must be seen in the panel itself, not only announced.
  const mediaStatus = el("p", { id: "lwMediaStatus" });
  mediaStatus.setAttribute("aria-hidden", "true");
  mediaWrap.append(mediaStyle, mediaTabs, mediaStatus, mediaBody);
  const dialogOpenBtn = el("button", { id: "lwPhotoDialogOpen", type: "button" }, "Edit photo");
  const dialog = el("dialog", { id: "lwPhotoDialog" });
  dialog.setAttribute("aria-labelledby", "lwPhotoTitle");
  root.append(backdrop, mediaWrap, openBtn, dialogOpenBtn, wrap, dialog);

  let adding = false,
    addDraft = null,
    anchorId = null;
  let selectedId = null,
    viewport = "desktop",
    renderedAlt = null,
    drafts = new Map(),
    undoStack = [],
    earlierHtml = null,
    lastUpload = null,
    uploadBusy = false;
  let lastHtml = null,
    ownCommit = null,
    drag = null,
    uploadSeq = 0,
    projectEpoch = 0;
  // Media panel state. Session uploads are tab-only (Direct wording):
  // they persist only once placed on the page and saved through the
  // existing Save path. The project fence clears them on any switch.
  let mediaTab = "Website",
    mediaSearch = "",
    mediaTarget = null,
    sessionUploads = [],
    mediaSig = "";
  // Phone bottom sheet (<=760px): dialog semantics, backdrop, scroll lock
  // and focus trap apply only while the sheet is actually shown; desktop
  // stays a static side panel with no dialog role or sheet chrome.
  const phoneMq = window.matchMedia("(max-width:760px)");
  // Unified inspector (workspace-on, #281/#305): the phone sheet is modal,
  // so it must never open — or inert the page behind it — without the
  // person explicitly tapping "Edit a photo". It therefore starts closed
  // there; legacy workspace-off keeps its tab behaviour, where choosing
  // the Photos tab is the explicit intent and the sheet starts open.
  const workspaceOn = () => document.documentElement?.dataset?.workspaceMount === "on";
  let sheetOpen = !workspaceOn(),
    sheetIntent = false,
    sheetFolded = false,
    priorBodyOverflow = null,
    thumbSig = "",
    libThumbSig = "",
    inerted = [],
    foldedInerted = [],
    transferringBreakpoint = false;
  // A sheet inside a closed disclosure group is not shown, however it got
  // there: closed details ancestors make it ineligible, exactly like a
  // hidden ancestor, so backdrop, scroll lock and inert siblings release.
  const sheetEligible = () =>
    !root.closest("[hidden]") &&
    !root.closest("details:not([open])") &&
    root.getClientRects().length > 0;
  // Folded (V8 inspector .fold): the sheet shrinks to its head so the
  // canvas above is visible and usable — backdrop, scroll lock, inert
  // siblings and dialog semantics all release while folded, and return
  // on Expand. The staged draft is untouched either way.
  const sheetActive = () => phoneMq.matches && sheetOpen && !sheetFolded && sheetEligible();
  function applySheet() {
    const phone = phoneMq.matches,
      active = sheetActive();
    wrap.dataset.sheet = sheetOpen ? "open" : "closed";
    wrap.dataset.folded = String(phone && sheetOpen && sheetFolded);
    foldBtn.textContent = sheetFolded ? "Expand" : "Fold";
    foldBtn.setAttribute("aria-expanded", String(!sheetFolded));
    backdrop.hidden = !active;
    openBtn.hidden = !(phone && !sheetOpen);
    if (active) {
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.setAttribute("aria-labelledby", "lwPhotoTitle");
    } else {
      wrap.removeAttribute("role");
      wrap.removeAttribute("aria-modal");
      wrap.removeAttribute("aria-labelledby");
    }
    if (active) {
      if (priorBodyOverflow === null) {
        priorBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      }
    } else if (priorBodyOverflow !== null) {
      document.body.style.overflow = priorBodyOverflow;
      priorBodyOverflow = null;
    }
    // Modal prep (SR pass still deferred): aria-modal alone does not stop
    // screen-reader virtual-cursor or keyboard reach into the page behind
    // the sheet, so inert the sheet's ancestor siblings while it is up.
    // Restored exactly on close/desktop; elements already inert are left.
    if (active && !inerted.length) {
      for (let n = root; n && n !== document.body; n = n.parentElement)
        for (const sib of n.parentElement?.children ?? [])
          if (sib !== n && !sib.inert) {
            sib.inert = true;
            inerted.push(sib);
          }
    } else if (!active && inerted.length) {
      for (const sib of inerted) sib.inert = false;
      inerted = [];
    }
    // Folded sheet: only the visible head (title, Expand, Close) may stay
    // in tab/accessibility order. The clipped body below the 64px fold is
    // inert, so keyboard and screen-reader users cannot reach invisible
    // inputs or actions; Expand restores them with the draft untouched.
    const folded = phone && sheetOpen && sheetFolded;
    if (folded && !foldedInerted.length) {
      for (const child of wrap.children)
        if (child !== head && child !== style && child !== handle && !child.inert) {
          child.inert = true;
          foldedInerted.push(child);
        }
      if (foldedInerted.some((child) => child.contains(document.activeElement))) foldBtn.focus();
    } else if (!folded && foldedInerted.length) {
      for (const child of foldedInerted) child.inert = false;
      foldedInerted = [];
    }
  }
  function closeSheet() {
    if (!phoneMq.matches || !sheetOpen) return;
    sheetOpen = false;
    sheetIntent = false;
    sheetFolded = false;
    applySheet();
    openBtn.focus();
  }
  function openSheet() {
    sheetOpen = true;
    sheetIntent = true;
    sheetFolded = false;
    applySheet();
    title.focus();
  }
  // Desktop V8 dialog: move the same editor node into the native dialog
  // on explicit open and back to the rail on close, so ids, staged draft
  // and commit paths are identical. Cancel discards the staged change and
  // stays open; Close/Escape run that same Cancel
  // (writes nothing) before closing; focus returns to the open button.
  const openDialog = () => {
    if (phoneMq.matches || dialog.open) return;
    dialog.append(wrap);
    dialog.showModal();
    title.focus();
  };
  const closeDialog = () => {
    if (dialog.open) dialog.close();
  };
  dialog.addEventListener("close", () => {
    root.insertBefore(wrap, dialog);
    if (!transferringBreakpoint) dialogOpenBtn.focus();
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    cancel.onclick();
    closeDialog();
  });
  dialogOpenBtn.onclick = openDialog;
  foldBtn.onclick = () => {
    sheetFolded = !sheetFolded;
    applySheet();
    foldBtn.focus();
  };
  closeBtn.onclick = () => {
    if (dialog.open) {
      cancel.onclick();
      closeDialog();
    } else closeSheet();
  };
  openBtn.onclick = openSheet;
  backdrop.onclick = closeSheet;
  // Breakpoint crossing while editing: transfer the live session, never
  // strand it. Desktop dialog open -> phone: close the native dialog
  // without Cancel (the staged draft is preserved, nothing is Applied)
  // and open the operable phone sheet with focus on its title. Phone
  // sheet explicitly opened -> desktop: reopen the same draft in the
  // desktop dialog instead of leaving it hidden in the rail. A sheet
  // nobody explicitly opened (legacy auto-open) does not resurrect.
  const onBreakpointChange = () => {
    if (phoneMq.matches && dialog.open) {
      transferringBreakpoint = true;
      dialog.close();
      transferringBreakpoint = false;
      sheetOpen = true;
      sheetIntent = true;
      sheetFolded = false;
      applySheet();
      title.focus();
      // The dialog close event can land after this handler and reset
      // focus to the (now hidden) desktop open button; re-assert the
      // sheet title as the focus target on the next frame (Dot #328
      // carry-over assertion in browser-photo-swap).
      requestAnimationFrame(() => {
        if (phoneMq.matches && sheetOpen) title.focus();
      });
      return;
    }
    if (!phoneMq.matches && sheetOpen && sheetIntent) {
      sheetOpen = false;
      sheetIntent = false;
      sheetFolded = false;
      applySheet();
      openDialog();
      return;
    }
    applySheet();
  };
  if (phoneMq.addEventListener) phoneMq.addEventListener("change", onBreakpointChange);
  // Tab/stage toggles hide ancestors and disclosure groups toggle their
  // open attribute; re-evaluate lock/backdrop on either. In the unified
  // inspector, losing eligibility (Photos group closed, stage switched)
  // also ends the sheet session: returning must not resurrect a modal
  // nobody asked for, so the next open needs a fresh explicit tap.
  // Workspace-off tab switches keep the legacy sheet state.
  if (window.MutationObserver) {
    const mo = new MutationObserver(() => {
      if (workspaceOn() && sheetOpen && (!sheetIntent || !sheetEligible())) {
        sheetOpen = false;
        sheetIntent = false;
      }
      applySheet();
    });
    for (let n = root; n; n = n.parentElement)
      mo.observe(n, { attributes: true, attributeFilter: ["hidden", "open"] });
    // The workspace mount flips asynchronously after this editor mounts;
    // when the unified inspector arrives, an auto-opened legacy sheet
    // (no explicit tap) closes instead of inerting the inspector.
    if (document.documentElement)
      mo.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-workspace-mount"],
      });
  }
  const photoName = (s) =>
    s.id === "hero" ? "Main photo" : s.id.replace(/^photo-/, "Photo ").replace(/-/g, " ");
  // Truthful credits (#165): the in-page credits footer must name only the
  // curated photos actually on the page. A library swap rebuilds it inside
  // swapCurated, but Remove and own-photo Apply commit through the slot
  // layer, which knows nothing of the catalog — so the editor drops the
  // departing photo's credit line itself, exactly as the legacy swap panel
  // did (photo-swap.js settle/removePhotoCredit). The photo is identified
  // by its exact src against the host catalog list, never by position: an
  // upload or external photo earlier on the page must not shift the match
  // onto a different curated photo, and a non-curated photo matches nothing
  // and drops nothing. Undo/Restore need no credit handling: they commit
  // the exact prior HTML, footer included. Add-a-photo inserts an own
  // photo and likewise leaves every credit line truthful as-is.
  const curatedCreditTitle = (html, slot) =>
    listCurated && slot ? (listCurated(html).find((c) => c.src === slot.src)?.title ?? null) : null;
  // The curated entry for a slot, matched by document position (every
  // <img>), never by indexing the curated-only list with the slot's
  // position: an own/external photo before a curated one shifted that
  // index onto the next curated photo, so library alternatives and the
  // swap itself targeted the wrong photo. Exact-src match is the
  // fallback for a host list without documentPosition; no match means
  // this slot has no library alternatives and cannot be swapped.
  const curatedEntryFor = (html, slot) => {
    if (!listCurated || !slot || slot.position < 0) return null;
    const list = listCurated(html);
    return (
      list.find((c) => c.documentPosition === slot.position) ??
      list.find((c) => c.src === slot.src) ??
      null
    );
  };
  const dropCredit = (html, title) => (title ? removePhotoCredit(html, title) : html);
  const slots = () => listPhotoSlots(getHtml());
  const current = () =>
    adding
      ? {
          id: "__add",
          position: -1,
          src: addDraft?.src ?? "",
          alt: addDraft?.alt ?? "",
          decorative: !!addDraft?.decorative,
          altState: "missing",
          source: "upload:local",
          caption: addDraft?.caption ?? "",
          frameDesktop: addDraft?.frameDesktop ?? { ...DEFAULT_FRAME },
          framePhone: addDraft?.framePhone ?? { ...DEFAULT_FRAME },
        }
      : (slots().find((s) => s.id === selectedId) ?? slots()[0]);
  // Libfix: a draft is only valid for the exact slot state it started from.
  // The editor mounts once and survives document replacement (sample ->
  // created site, reopen, refine), slot ids repeat ("hero"), so an
  // id-keyed draft goes stale and the first non-library Apply wrote the
  // OLD document's src over the catalog photo, destroying catalog identity
  // and every library alternative. Base-snapshot check discards such
  // drafts; the person's own unapplied edits never move the slot, so they
  // are never discarded by it.
  const slotBase = (s) => ({
    src: s.src,
    alt: s.alt,
    decorative: s.decorative,
    source: s.source,
    caption: s.caption ?? "",
    frameDesktop: { ...s.frameDesktop },
    framePhone: { ...s.framePhone },
  });
  const baseMatches = (b, s) =>
    b.src === s.src &&
    b.alt === s.alt &&
    b.decorative === s.decorative &&
    b.source === s.source &&
    (b.caption ?? "") === (s.caption ?? "") &&
    b.frameDesktop.x === s.frameDesktop.x &&
    b.frameDesktop.y === s.frameDesktop.y &&
    b.frameDesktop.zoom === s.frameDesktop.zoom &&
    b.framePhone.x === s.framePhone.x &&
    b.framePhone.y === s.framePhone.y &&
    b.framePhone.zoom === s.framePhone.zoom;
  function draft() {
    fenceProject();
    if (adding) return addDraft;
    const s = current();
    if (!s) return null;
    const existing = drafts.get(s.id);
    if (existing && !baseMatches(existing.base, s)) drafts.delete(s.id);
    if (!drafts.has(s.id))
      drafts.set(s.id, { ...slotBase(s), base: slotBase(s), libraryId: "", staleAlt: null });
    return drafts.get(s.id);
  }
  // Editor commits are expected html changes; any other change is a
  // different document/revision, so Undo/Restore must not resurrect the
  // previous document's html into it.
  // After our own commit the host save label may still read "Saved" from
  // before the edit until autosave reacts. Never show that stale Saved:
  // hold "Unsaved changes" until the host label moves (Saving…/error),
  // after which the host mirror is truthful again.
  let commitSaveHold = false;
  function commitOwn(next, note) {
    ownCommit = next;
    commitSaveHold = true;
    commit(next, note);
    setSaveState();
  }
  function noteExternalChange() {
    const h = getHtml();
    if (lastHtml !== null && h !== lastHtml && h !== ownCommit) {
      if (undoStack.length || earlierHtml)
        say("The page changed outside the photo editor, so photo undo was reset.");
      undoStack = [];
      earlierHtml = null;
    }
    if (h !== lastHtml) ownCommit = null;
    lastHtml = h;
  }
  let lastSaid = "";
  function say(m) {
    live.textContent = m === lastSaid ? m + "\u00a0" : m;
    lastSaid = m;
    delete live.dataset.error;
    live.style.cssText = "";
    mediaStatus.textContent = m;
    delete mediaStatus.dataset.error;
  }
  // Errors must be seen where the person is: styled + scrolled to.
  function sayError(m) {
    say(m);
    live.dataset.error = "true";
    mediaStatus.dataset.error = "true";
    live.style.cssText = "color:#9b2c2c;font-weight:600";
    live.scrollIntoView({ block: "nearest" });
  }
  // Project isolation fence (#291 P0). The host key is "epoch:projectId":
  // the epoch increments on every switch/reset/reopen, so returning to the
  // same project — or opening a different project with byte-identical
  // HTML — is still a new binding. An id minted for the same workspace
  // (null -> id, same epoch) is adopted without discarding work; any other
  // identity change discards every pending/private thing: Add/Replace
  // drafts (incl. descriptions and stale-alt prompts), the rights tick,
  // the chosen file, Undo/Restore history, and any in-flight upload
  // (uploadSeq bump makes its completion a silent no-op, and uploadBusy
  // is released so the new project is not locked by the old upload).
  //
  // Cancel/new-selection invalidation (#291, Dot Dec 31): Cancel stays
  // enabled while an upload is preparing, and a fresh Add after Cancel
  // has the same mode, slot id ("__add") and HTML as the cancelled one,
  // so mode/slot/HTML fences cannot tell them apart. Any action that
  // supersedes the pending import — Cancel, a new Add, choosing another
  // photo or a library photo, Remove, Undo/Restore, iframe selection —
  // bumps the sequence (the in-flight completion becomes a silent no-op
  // and cannot repopulate a later preview) and releases the busy state
  // at once, so the editor is never locked by work the person abandoned
  // and a fresh upload cannot be unlocked by the stale completion
  // (its finally only releases when its sequence is still current).
  function invalidateUpload() {
    uploadSeq++;
    // Clear the chosen file too: otherwise re-choosing the same photo
    // after Cancel/a new selection fires no change event and the
    // restart silently does nothing.
    upload.value = "";
    if (!uploadBusy) return;
    uploadBusy = false;
    wrap.removeAttribute("aria-busy");
  }
  const parseProjectKey = () => {
    if (typeof projectKey !== "function") return null;
    let raw = null;
    try {
      raw = projectKey();
    } catch {
      raw = null;
    }
    // Fail closed: a host that provides projectKey but returns nothing
    // (or throws) is its own binding, so pending work is discarded on
    // entering and leaving that state instead of riding through it.
    if (raw === null || raw === undefined) return { epoch: "\0none", id: "" };
    const text = String(raw);
    const split = text.indexOf(":");
    return split < 0
      ? { epoch: text, id: "" }
      : { epoch: text.slice(0, split), id: text.slice(split + 1) };
  };
  let boundProject = parseProjectKey();
  function fenceProject() {
    const next = parseProjectKey();
    if (!next) return false;
    if (!boundProject) {
      boundProject = next;
      return false;
    }
    const changed =
      next.epoch !== boundProject.epoch || (boundProject.id !== "" && next.id !== boundProject.id);
    if (!changed) {
      if (!boundProject.id && next.id) boundProject = next;
      return false;
    }
    boundProject = next;
    projectEpoch++;
    adding = false;
    addDraft = null;
    anchorId = null;
    drafts.clear();
    undoStack = [];
    earlierHtml = null;
    lastUpload = null;
    sessionUploads = [];
    mediaTarget = null;
    mediaSearch = "";
    mediaTab = "Website";
    mediaSig = "";
    selectedId = null;
    renderedAlt = null;
    thumbSig = "";
    libThumbSig = "";
    drag = null;
    invalidateUpload();
    rights.checked = false;
    upload.value = "";
    alt.value = "";
    decorative.checked = false;
    preview.removeAttribute("src");
    commitSaveHold = false;
    ownCommit = null;
    lastHtml = null;
    live.textContent = "";
    mediaStatus.textContent = "";
    delete mediaStatus.dataset.error;
    mediaWrap.removeAttribute("aria-busy");
    lastSaid = "";
    delete live.dataset.error;
    live.style.cssText = "";
    return true;
  }
  const draftAltState = (d) =>
    d.decorative ? "decorative" : d.alt.trim() ? "described" : "missing";
  const missingNote = (html) => {
    const n = missingAltSlots(html).length;
    return n
      ? ` Note: ${n} photo${n === 1 ? "" : "s"} on this page ${n === 1 ? "has" : "have"} no description and ${n === 1 ? "isn't" : "aren't"} marked decorative \u2014 screen-reader visitors will get no description of ${n === 1 ? "it" : "them"}.`
      : "";
  };
  // A replacement invalidates the old description AND any decorative
  // marking. Stash them once (the first replacement's predecessor is the
  // truthful "previous"); clear the field immediately so stale text can
  // never ride along silently. suggestedAlt is the new photo's own
  // description when it has one (library catalog), else "".
  function replaceAlt(d, kind, suggestedAlt = "") {
    const prev = d.staleAlt ?? { alt: d.alt, decorative: d.decorative };
    d.alt = suggestedAlt;
    d.decorative = false;
    const worthAsking =
      (prev.alt.trim() || prev.decorative) &&
      !(suggestedAlt && suggestedAlt === prev.alt && !prev.decorative);
    d.staleAlt = worthAsking ? { ...prev, kind, suggestedAlt } : null;
    return d.staleAlt;
  }
  // Mirror only: the mount owns Saving/Saved/Check/conflict. Never paint
  // our own Saved; unknown/absent host label reads as unsaved, not saved.
  function setSaveState() {
    let label = null;
    try {
      label = typeof saveLabel === "function" ? saveLabel() : null;
    } catch {
      label = null;
    }
    if (commitSaveHold && typeof label === "string" && label && label !== "Saved")
      commitSaveHold = false;
    saveState.textContent =
      commitSaveHold || !(typeof label === "string" && label) ? "Unsaved changes" : label;
    saveState.dataset.state =
      saveState.textContent === "Saved"
        ? "saved"
        : /Check|conflict|Couldn't|Offline|Signed out|unavailable|limit|newer/i.test(
              saveState.textContent,
            )
          ? "attention"
          : "unsaved";
  }
  let notifiedSelection = undefined;
  function notifySelection() {
    if (selectedId === notifiedSelection) return;
    notifiedSelection = selectedId;
    if (typeof onSelectionChange === "function") {
      const s = current();
      try {
        onSelectionChange(selectedId, s ? s.position : -1);
      } catch {
        /* host highlight is best-effort */
      }
    }
  }
  const openEditor = () => {
    if (phoneMq.matches) openSheet();
    else openDialog();
  };
  const mediaTile = (parent, src, label, onClick) => {
    const b = el("button", { type: "button", className: "lwMediaTile" });
    b.setAttribute("aria-label", label);
    b.title = label;
    const crop = el("span", { className: "lwMediaCrop" });
    if (src) {
      const im = el("img", { alt: "", loading: "lazy", decoding: "async", draggable: false });
      im.src = src;
      crop.append(im);
    } else crop.textContent = "＋";
    b.append(crop, el("span", { className: "lwMediaCaption" }, label));
    b.onclick = onClick;
    parent.append(b);
    return b;
  };
  function renderMedia() {
    fenceProject();
    const list = slots();
    const placedSrcs = new Set(list.map((x) => x.src));
    const sig = JSON.stringify([
      mediaTab,
      mediaSearch,
      mediaTarget?.title ?? "",
      selectedId,
      list.map((x) => [x.id, x.src.length, x.src.slice(-16), x.caption ?? ""]),
      sessionUploads.map((u) => [u.title, u.hidden, placedSrcs.has(u.src)]),
      adding,
    ]);
    if (sig === mediaSig) return;
    mediaSig = sig;
    const searchWasFocused =
      mediaBody.contains(document.activeElement) && document.activeElement.id === "lwMediaSearch";
    mediaTabs.replaceChildren(
      ...["Website", "Uploads", "Library", "AI images", "Brand", "Unused"].map((name) => {
        const b = el("button", { type: "button" }, name);
        b.dataset.mediaTab = name;
        b.setAttribute("aria-pressed", String(mediaTab === name));
        b.onclick = () => {
          mediaTab = name;
          mediaSearch = "";
          mediaTarget = null;
          mediaSig = "";
          renderMedia();
          mediaTabs.querySelector(`[data-media-tab="${name}"]`)?.focus({ preventScroll: true });
        };
        return b;
      }),
    );
    const body = mediaBody;
    body.replaceChildren();
    const box = (tag, text, parent = body) => {
      const e = el(tag, {}, text);
      parent.append(e);
      return e;
    };
    const action = (text, fn, primary = false) => {
      const b = box("button", text);
      b.type = "button";
      if (primary) b.className = "lwMediaPrimary";
      b.onclick = fn;
      return b;
    };
    const searchBox = () => {
      const input = el("input", { id: "lwMediaSearch", type: "search", value: mediaSearch });
      input.placeholder = "Search images";
      input.setAttribute("aria-label", "Search images");
      input.oninput = () => {
        mediaSearch = input.value;
        mediaSig = "";
        renderMedia();
      };
      body.append(input);
      if (searchWasFocused) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return input;
    };
    const matches = (title) => title.toLowerCase().includes(mediaSearch.toLowerCase());
    // Destination picker (Direct target()): choose where this image goes,
    // then Preview placement stages it in the editor. Nothing is
    // committed until Apply to draft inside the editor.
    const targetView = () => {
      const back = action("← " + mediaTab, () => {
        mediaTarget = null;
        mediaSig = "";
        renderMedia();
        mediaTabs.querySelector(`[data-media-tab="${mediaTab}"]`)?.focus({ preventScroll: true });
      });
      back.focus({ preventScroll: true });
      box("strong", mediaTarget.title);
      const pick = el("select", { id: "lwMediaDestination" });
      pick.setAttribute("aria-label", "Image destination");
      for (const id of mediaTarget.eligible) {
        const s = list.find((x) => x.id === id);
        if (s) pick.append(el("option", { value: "slot:" + id }, photoName(s)));
      }
      if (mediaTarget.kind === "upload") pick.append(el("option", { value: "add" }, "Add to page"));
      if (!pick.options.length) {
        box(
          "small",
          "This library photo can't be placed on this website yet. Library photos replace a matching photo already on the page.",
        );
        return;
      }
      body.append(pick);
      action(
        "Preview placement",
        () => {
          const dest = pick.value;
          const target = mediaTarget;
          mediaTarget = null;
          mediaSig = "";
          invalidateUpload();
          if (dest === "add") {
            anchorId = current()?.id ?? null;
            adding = true;
            addDraft = {
              src: target.src,
              alt: "",
              decorative: false,
              source: "upload:local",
              libraryId: "",
              staleAlt: null,
              caption: "",
              placement: anchorId ? "after-selected" : "top",
              frameDesktop: { ...DEFAULT_FRAME },
              framePhone: { ...DEFAULT_FRAME },
            };
            sync();
            say(
              "Preview — this photo is not on your page yet. Add photo to page to keep it, or Cancel to leave your page unchanged.",
            );
          } else {
            selectedId = dest.slice(5);
            adding = false;
            addDraft = null;
            sync();
            if (target.kind === "library") chooseLibrary(target.libraryId);
            else {
              const d = draft();
              if (d) {
                d.src = target.src;
                d.source = "upload:local";
                d.libraryId = "";
                d.caption = "";
                d.frameDesktop = { ...DEFAULT_FRAME };
                d.framePhone = { ...DEFAULT_FRAME };
                replaceAlt(d, "upload", "");
              }
              sync();
              say(
                "Preview placement — not saved. Apply to draft to keep it, or Cancel to leave your page unchanged.",
              );
            }
          }
          openEditor();
        },
        true,
      );
    };
    if (mediaTarget) return targetView();
    if (mediaTab === "Website") {
      box(
        "small",
        `${list.length} image placement${list.length === 1 ? "" : "s"} · Select one to edit`,
      );
      if (!list.length)
        box(
          "small",
          "No photos on this page yet. Add a photo below, or choose one from Uploads or Library.",
        );
      const grid = box("div", "");
      grid.className = "lwMediaGrid" + (list.length === 1 ? " wideMedia" : "");
      list.forEach((s, i) => {
        const unit = el("div", { className: "lwMediaUnit" });
        grid.append(unit);
        mediaTile(unit, s.src, photoName(s) + (s.caption ? " — " + s.caption : ""), () => {
          invalidateUpload();
          selectedId = s.id;
          adding = false;
          addDraft = null;
          sync();
          say("Editing " + photoName(s) + ". Preview — not saved.");
          openEditor();
        });
        const row = el("div", { className: "row" });
        for (const [label, dir] of [
          ["Move earlier", -1],
          ["Move later", 1],
        ]) {
          const b = el("button", { type: "button" }, label);
          const neighbour = list[i + dir];
          b.disabled =
            (dir < 0 ? i === 0 : i === list.length - 1) ||
            !!s.unsupportedParent ||
            !!neighbour?.unsupportedParent;
          b.setAttribute("aria-label", `${label}: ${photoName(s)}`);
          b.onclick = () => {
            fenceProject();
            const out = movePhotoSlot(getHtml(), s.id, dir);
            if (!out.ok) {
              say(
                out.reason === "shared_figure"
                  ? "That photo shares a group caption with other photos, so it can't be moved on its own."
                  : out.reason === "unsupported_parent"
                    ? "That photo sits inside a responsive picture or a link, so it can't be moved safely yet."
                    : "That photo can't move there.",
              );
              return;
            }
            earlierHtml = getHtml();
            undoStack.push(getHtml());
            drafts.clear();
            selectedId = s.id;
            commitOwn(out.html, `Moved photo ${s.id}`);
            say(
              photoName(s) +
                (dir < 0 ? " moved earlier." : " moved later.") +
                " Unsaved changes — Undo photo change brings it back.",
            );
            mediaSig = "";
            sync();
            [...mediaBody.querySelectorAll("button")]
              .find((x) => x.getAttribute("aria-label") === `${label}: ${photoName(s)}`)
              ?.focus({ preventScroll: true });
          };
          row.append(b);
        }
        unit.append(row);
        if (s.unsupportedParent)
          unit.append(
            el(
              "small",
              {},
              "Inside a responsive picture or link — moving isn't available for this photo yet.",
            ),
          );
      });
      action("＋ Add a photo", () => {
        addBtn.onclick();
        openEditor();
      });
      action("＋ Add a gallery", () => {
        const tab = document.getElementById("tabSections");
        if (tab) tab.click();
        say(
          "Galleries are added from Sections. Choose Add section there, then place photos from Media.",
        );
      });
    } else if (mediaTab === "Brand") {
      box("small", "Reuse a logo in the site header and preview a browser icon.");
      const grid = box("div", "");
      grid.className = "lwMediaGrid";
      for (const name of ["Logo", "Favicon"]) {
        const unit = el("div", { className: "lwMediaUnit" });
        grid.append(unit);
        const tile = mediaTile(unit, null, name, () =>
          say(
            name +
              " isn't available yet. Logo and favicon choices are planned and will save with your website when they arrive.",
          ),
        );
        tile.dataset.brandTile = name;
      }
      const mini = box("div", "");
      mini.className = "lwMiniBrowser";
      box("span", "Your website", mini);
      box(
        "small",
        "Browser tab preview · Logo and favicon editing is planned, not available yet, so nothing here changes your live site icon.",
        mini,
      );
    } else if (mediaTab === "AI images") {
      box("strong", "Generate or edit an image");
      box(
        "small",
        "AI images are planned, not available yet. No image is generated and no allowance is used from this panel. Use your own uploads or the photo library for now.",
      );
    } else {
      const stock = mediaTab === "Library";
      const unused = mediaTab === "Unused";
      if (mediaTab === "Uploads") {
        const rightsRow = el("label", {});
        rightsRow.style.cssText = "display:flex;align-items:center;gap:10px;min-height:44px";
        const mediaRights = el("input", { id: "lwMediaRights", type: "checkbox" });
        mediaRights.style.cssText = "width:24px;height:24px;min-height:24px";
        mediaRights.checked = rights.checked;
        mediaRights.onchange = () => {
          rights.checked = mediaRights.checked;
        };
        rightsRow.append(
          mediaRights,
          document.createTextNode(" I own or have permission to use photos I upload."),
        );
        body.append(rightsRow);
        const file = el("input", {
          id: "lwMediaUpload",
          type: "file",
          multiple: true,
          accept: "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif",
        });
        file.hidden = true;
        body.append(file);
        // Fence at picker opening, not only on delivery: a picker opened
        // in project A and delivered after A→B (or A→B→A) must not start
        // decoding under the new project and populate its uploads.
        let pickerFence = null;
        const uploadBtn = action(
          "Upload image",
          () => {
            fenceProject();
            if (!rights.checked) {
              sayError(
                "Confirm you have the right to use photos you upload, then choose Upload image again.",
              );
              mediaRights.focus();
              return;
            }
            pickerFence = { epoch: projectEpoch, project: parseProjectKey(), input: file };
            file.click();
          },
          true,
        );
        file.onchange = async () => {
          const opened = pickerFence;
          pickerFence = null;
          const now = parseProjectKey();
          if (
            !opened ||
            opened.input !== file ||
            !file.isConnected ||
            opened.epoch !== projectEpoch ||
            (opened.project?.epoch ?? null) !== (now?.epoch ?? null) ||
            (opened.project?.id ?? "") !== (now?.id ?? "")
          ) {
            file.value = "";
            return;
          }
          fenceProject();
          const files = [...(file.files ?? [])];
          file.value = "";
          if (!files.length) return;
          if (!rights.checked) {
            sayError("Confirm you have the right to use photos you upload.");
            mediaRights.focus();
            return;
          }
          const epochAtStart = projectEpoch;
          let added = 0,
            skipped = 0;
          uploadBtn.disabled = true;
          uploadBtn.textContent = "Uploading…";
          mediaWrap.setAttribute("aria-busy", "true");
          say("Uploading your photo…");
          try {
            for (const f of files) {
              if (!isSupportedUpload(f)) {
                skipped++;
                continue;
              }
              const out = await downscaleUpload(f, {
                budgetChars: uploadBudgetChars(getHtml().length, 0),
              });
              if (fenceProject() || epochAtStart !== projectEpoch) return;
              if (out.ok && !sessionUploads.some((u) => u.src === out.src)) {
                sessionUploads.push({ src: out.src, title: f.name || "My photo", hidden: false });
                added++;
              } else skipped++;
            }
          } finally {
            mediaWrap.removeAttribute("aria-busy");
          }
          mediaSig = "";
          renderMedia();
          say(
            (added
              ? `${added} image${added === 1 ? "" : "s"} added to uploads. Choose one to place it on your page.`
              : "Those images couldn't be added. Choose JPEG, PNG, WebP or iPhone HEIC photos.") +
              (added && skipped
                ? ` ${skipped} file${skipped === 1 ? " was" : "s were"} skipped (unsupported, duplicate, or too large).`
                : ""),
          );
          [...mediaBody.querySelectorAll("button")]
            .find((x) => x.textContent === "Upload image")
            ?.focus({ preventScroll: true });
        };
      }
      box(
        "small",
        stock
          ? "Choose a stock image to place on your site."
          : unused
            ? "Uploads with no current placements. Hiding an upload preserves undo history."
            : "JPEG, PNG, WebP or iPhone HEIC. Stored in this tab only until you place and save them.",
      );
      searchBox();
      const grid = box("div", "");
      grid.className = "lwMediaGrid";
      let shown = 0;
      if (stock) {
        const curated = listCurated ? listCurated(getHtml()) : [];
        for (const asset of CURATED_CATALOG.assets) {
          if (!matches(asset.title + " " + asset.industry)) continue;
          shown++;
          const eligible = curated
            .filter((c) => c.alternatives.some((a) => a.id === asset.id))
            .map(
              (c) =>
                list.find(
                  (s) =>
                    (c.documentPosition !== undefined && s.position === c.documentPosition) ||
                    s.src === c.src,
                )?.id,
            )
            .filter(Boolean);
          const onPage = curated.some((c) => c.id === asset.id);
          const thumb = photoDataUri(
            asset,
            [...asset.variants].sort((a, b) => a.base64.length - b.base64.length)[0],
          );
          mediaTile(grid, thumb, asset.title + (onPage ? " · On your page" : ""), () => {
            mediaTarget = { kind: "library", libraryId: asset.id, title: asset.title, eligible };
            mediaSig = "";
            renderMedia();
          });
        }
      } else {
        const derived = list
          .filter((x) => x.source === "upload:local" || x.source === "embedded")
          .filter((x) => !sessionUploads.some((u) => u.src === x.src))
          .map((x) => ({ src: x.src, title: photoName(x), hidden: false, derived: true }));
        for (const u of [...sessionUploads, ...derived]) {
          const isUsed = placedSrcs.has(u.src);
          if (unused && (isUsed || u.hidden || u.derived)) continue;
          if (!unused && u.hidden) continue;
          if (!matches(u.title)) continue;
          shown++;
          const unit = el("div", { className: "lwMediaUnit" });
          grid.append(unit);
          mediaTile(unit, u.src, u.title + (isUsed && !unused ? " · On your page" : ""), () => {
            mediaTarget = {
              kind: "upload",
              src: u.src,
              title: u.title,
              eligible: list.map((x) => x.id),
            };
            mediaSig = "";
            renderMedia();
          });
          if (unused) {
            const hide = el("button", { type: "button" }, "Hide");
            hide.onclick = () => {
              u.hidden = true;
              mediaSig = "";
              renderMedia();
              say(
                u.title +
                  " hidden. It no longer shows in Uploads or Unused; use Restore hidden uploads to bring it back.",
              );
              [...mediaBody.querySelectorAll("button")]
                .find((x) => x.textContent === "Restore hidden uploads")
                ?.focus({ preventScroll: true });
            };
            unit.append(hide);
          }
        }
      }
      if (!shown)
        box(
          "small",
          mediaSearch
            ? "No matches."
            : unused
              ? "No unused uploads."
              : stock
                ? "No library photos match."
                : "Your uploads will appear here.",
          grid,
        ).style.gridColumn = "1/-1";
      if (unused)
        action("Restore hidden uploads", () => {
          const n = sessionUploads.filter((u) => u.hidden).length;
          for (const u of sessionUploads) u.hidden = false;
          mediaSig = "";
          renderMedia();
          say(
            n
              ? `${n} hidden upload${n === 1 ? "" : "s"} restored.`
              : "No hidden uploads to restore.",
          );
          [...mediaBody.querySelectorAll("button")]
            .find((x) => x.textContent === "Restore hidden uploads")
            ?.focus({ preventScroll: true });
        });
    }
  }
  function sync(keepFocus = false) {
    fenceProject();
    noteExternalChange();
    const list = slots();
    if (!list.some((s) => s.id === selectedId)) selectedId = list[0]?.id ?? null;
    picker.replaceChildren(
      ...(list.length
        ? list.map((s) => {
            const dd = drafts.get(s.id);
            const st = dd ? draftAltState(dd) : s.altState;
            return el(
              "option",
              { value: s.id },
              photoName(s) +
                (st === "missing"
                  ? " \u2014 no description"
                  : st === "decorative"
                    ? " \u2014 decorative"
                    : ""),
            );
          })
        : [el("option", { value: "" }, "No photos on this page")]),
    );
    picker.value = selectedId ?? "";
    picker.disabled = !list.length;
    const s = current(),
      d = draft();
    // Library: curated alternatives for this photo (real Studio catalog).
    const curated = curatedEntryFor(getHtml(), s);
    const alts = curated?.alternatives ?? [];
    library.replaceChildren(
      el("option", { value: "" }, "Keep current photo"),
      ...alts.map((a) => el("option", { value: a.id }, a.title)),
    );
    library.value = d?.libraryId ?? "";
    // Library choice previews immediately (sheet lane): the alternative's
    // thumbnail src when the catalog provides one, else the draft src.
    const previewSrc =
      (d?.libraryId ? alts.find((a) => a.id === d.libraryId)?.src : undefined) ?? d?.src;
    const empty = !s || !d;
    if (empty) {
      alt.value = "";
      caption.value = "";
      renderedAlt = "";
      preview.removeAttribute("src");
      altWarning.hidden = true;
      altSummary.hidden = true;
      altPrompt.hidden = true;
      decorative.checked = false;
      decorativeNote.hidden = true;
      altCount.textContent = "";
    }
    // Add mode: same preview/alt/framing/Apply/Cancel, no slot yet.
    title.textContent = adding ? "Add a photo" : "Edit a photo";
    addBtn.hidden = adding;
    placementLabel.hidden = !adding;
    placement.hidden = !adding;
    if (adding) {
      placement.value = addDraft.placement;
      placement.options[0].disabled = !anchorId;
      placement.options[0].textContent = anchorId
        ? "After the selected photo"
        : "After the selected photo (none selected)";
    }
    pickerLabel.hidden = adding;
    picker.hidden = adding;
    libLabel.hidden = adding;
    library.hidden = adding;
    removePhoto.hidden = adding;
    uploadLabel.textContent = adding ? "Choose your photo" : "Replace with your photo";
    apply.textContent = adding ? "Add photo to page" : "Apply to draft";
    previewWrap.hidden = empty || (adding && !d?.src);
    previewNote.textContent = adding
      ? d?.src
        ? "Preview — this is your new photo, not on the page yet. Drag to reposition, add a description, choose where it goes, then Add photo to page. Cancel leaves your page unchanged."
        : "Choose a photo below — you will see it here first. Nothing is added to your page until you choose Add photo to page."
      : empty
        ? "No photos on this page yet. Choose Add a photo above to put your first photo on the page."
        : "Preview — drag to reposition, or focus the preview and use the arrow keys (Shift for bigger steps). Not saved until you Apply; it saves with your website.";
    for (const c of [
      library,
      alt,
      caption,
      decorative,
      rights,
      upload,
      vpD,
      vpP,
      apply,
      cancel,
      removePhoto,
    ])
      c.disabled =
        empty ||
        (adding && c === apply && !d?.src) ||
        (uploadBusy && (c === removePhoto || c === apply || c === upload));
    for (const k of ["x", "y", "zoom"]) sliders[k].disabled = empty;
    if (s && d) {
      if (previewSrc) preview.src = previewSrc;
      else preview.removeAttribute("src");
      preview.alt = "";
      const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
      preview.style.objectPosition = `${f.x}% ${f.y}%`;
      preview.style.transform = `scale(${f.zoom})`;
      // Refresh the field when unfocused, or when it still shows the last
      // rendered value (a replacement changed the draft under a focused
      // field); never clobber text the person is actively typing.
      if (document.activeElement !== alt || alt.value === renderedAlt) alt.value = d.alt;
      if (document.activeElement !== caption) caption.value = d.caption ?? "";
      caption.disabled = !adding && (!!s.sharedFigure || !!s.captionBlocked);
      captionHint.textContent =
        !adding && s.sharedFigure
          ? "This photo shares a group caption with other photos, so its caption can't be edited on its own."
          : !adding && s.captionBlocked
            ? "This photo sits inside a responsive picture or a link, so a caption can't be added safely yet. Its other settings can still be edited."
            : "Optional visible text under this photo. Leave empty for no caption.";
      renderedAlt = d.alt;
      alt.disabled = d.decorative;
      decorative.checked = d.decorative;
      decorativeNote.hidden = !d.decorative;
      altCount.textContent = d.alt.length + " of 160 characters";
      const st = draftAltState(d);
      altWarning.hidden = st !== "missing";
      if (st === "missing")
        altWarning.textContent =
          "No description yet. Add alt text above, or mark this photo decorative if it adds no information. You can still apply and save \u2014 screen-reader visitors will get no description of this photo.";
      alt.setAttribute(
        "aria-describedby",
        d.decorative
          ? "lwPhotoAltHint lwPhotoDecorativeNote"
          : st === "missing"
            ? "lwPhotoAltHint lwPhotoAltWarning"
            : "lwPhotoAltHint",
      );
      const others = list.filter(
        (x) =>
          x.id !== s.id &&
          (drafts.get(x.id) ? draftAltState(drafts.get(x.id)) : x.altState) === "missing",
      ).length;
      altSummary.hidden = !others;
      if (others)
        altSummary.textContent = `${others} other photo${others === 1 ? "" : "s"} on this page ${others === 1 ? "has" : "have"} no description and ${others === 1 ? "isn't" : "aren't"} marked decorative.`;
      const stale = d.staleAlt;
      altPrompt.hidden = !stale;
      if (stale) {
        const prev = stale.decorative
          ? "This photo was marked decorative (no description)."
          : `The previous description was \u201c${stale.alt}\u201d.`;
        altPromptText.textContent =
          stale.kind === "library"
            ? `You replaced this photo. ${prev} The description field now shows the library photo's own description. Keep the previous one only if it still describes the new photo.`
            : `You replaced this photo, so its old description was cleared. ${prev} Keep it only if it still describes the new photo.`;
        altKeep.textContent = stale.decorative
          ? "Keep decorative marking"
          : "Keep previous description";
        altClear.textContent =
          stale.kind === "library" ? "Use library description" : "Clear description";
      }
      sliders.x.value = f.x;
      sliders.y.value = f.y;
      sliders.zoom.value = f.zoom;
      paintSliderText(f);
    }
    // Placed-photo thumbnails (click-select): rebuild only when
    // identity/selection changes, so slider syncs don't churn images or
    // drop focus; restore focus if rebuilt.
    const effSrc = (x) =>
      x.id === selectedId && previewSrc ? previewSrc : (drafts.get(x.id)?.src ?? x.src);
    const tSig =
      list.map((x) => x.id + ":" + effSrc(x).length + ":" + effSrc(x).slice(-24)).join("|") +
      "#" +
      selectedId;
    thumbsLabel.hidden = adding || !list.length;
    thumbs.hidden = adding || !list.length;
    if (tSig !== thumbSig) {
      thumbSig = tSig;
      const focusId = thumbs.contains(document.activeElement)
        ? document.activeElement.dataset.slotId
        : null;
      thumbs.replaceChildren(
        ...list.map((x) => {
          const b = el("button", { type: "button", className: "lwThumb" });
          b.dataset.slotId = x.id;
          b.dataset.lwThumb = x.id;
          b.setAttribute("aria-pressed", String(x.id === selectedId));
          b.setAttribute(
            "aria-label",
            "Edit " + photoName(x) + (x.id === selectedId ? ", currently selected" : ""),
          );
          b.title = photoName(x);
          const im = el("img", { alt: "", loading: "lazy", decoding: "async", draggable: false });
          im.src = effSrc(x);
          const lab = el("span", { className: "lwThumbLabel" }, photoName(x));
          const state = el(
            "span",
            { className: "lwThumbState" },
            x.id === selectedId ? "\u2713 Selected" : "",
          );
          state.setAttribute("aria-hidden", "true");
          b.append(im, lab, state);
          b.onclick = () => {
            invalidateUpload();
            selectedId = x.id;
            sync();
            say("Editing " + photoName(x) + ". Preview \u2014 not saved.");
            thumbs.querySelector(`[data-slot-id="${CSS.escape(x.id)}"]`)?.focus();
          };
          return b;
        }),
      );
      if (focusId) thumbs.querySelector(`[data-slot-id="${CSS.escape(focusId)}"]`)?.focus();
    }
    // Library thumbnails: Keep current + alternatives, two-way synced with
    // the select (kept for compatibility); same signature/focus rules.
    const lSig = (s?.id ?? "") + "|" + alts.map((a) => a.id).join("|") + "#" + (d?.libraryId ?? "");
    libThumbs.hidden = adding || !alts.length || empty;
    if (lSig !== libThumbSig) {
      libThumbSig = lSig;
      const focusLib = libThumbs.contains(document.activeElement)
        ? document.activeElement.dataset.libraryId
        : null;
      const mkThumb = (id, label, src) => {
        const b = el("button", { type: "button", className: "lwThumb" });
        b.dataset.libraryId = id;
        b.setAttribute("aria-pressed", String((d?.libraryId ?? "") === id));
        b.setAttribute(
          "aria-label",
          (id ? "Replace with " + label : label) +
            ((d?.libraryId ?? "") === id ? ", currently selected" : ""),
        );
        b.title = label;
        if (src) {
          const im = el("img", { alt: "", loading: "lazy", decoding: "async", draggable: false });
          im.src = src;
          b.append(im);
        }
        const lab = el("span", { className: "lwThumbLabel" }, label);
        const state = el(
          "span",
          { className: "lwThumbState" },
          (d?.libraryId ?? "") === id ? "\u2713 Selected" : "",
        );
        state.setAttribute("aria-hidden", "true");
        b.append(lab, state);
        b.onclick = () => chooseLibrary(id);
        return b;
      };
      libThumbs.replaceChildren(
        mkThumb("", "Keep current photo", s?.src),
        ...alts.map((a) => mkThumb(a.id, a.title, a.src)),
      );
      if (focusLib !== null && focusLib !== undefined)
        libThumbs.querySelector(`[data-library-id="${CSS.escape(focusLib)}"]`)?.focus();
    }
    const curFrame = d ? (viewport === "desktop" ? d.frameDesktop : d.framePhone) : null;
    resetFrame.textContent = "Reset " + viewport + " framing";
    resetFrame.disabled =
      !curFrame ||
      (curFrame.x === DEFAULT_FRAME.x &&
        curFrame.y === DEFAULT_FRAME.y &&
        curFrame.zoom === DEFAULT_FRAME.zoom);
    vpD.setAttribute("aria-pressed", String(viewport === "desktop"));
    vpP.setAttribute("aria-pressed", String(viewport === "phone"));
    undo.disabled = !undoStack.length;
    restore.disabled = !earlierHtml || earlierHtml === getHtml();
    setSaveState();
    renderMedia();
    applySheet();
    notifySelection();
    if (keepFocus) picker.focus();
  }
  addBtn.onclick = () => {
    fenceProject();
    invalidateUpload();
    anchorId = current()?.id ?? null;
    adding = true;
    addDraft = {
      src: "",
      alt: "",
      decorative: false,
      source: "upload:local",
      libraryId: "",
      staleAlt: null,
      caption: "",
      placement: anchorId ? "after-selected" : "top",
      frameDesktop: { ...DEFAULT_FRAME },
      framePhone: { ...DEFAULT_FRAME },
    };
    upload.value = "";
    sync();
    say(
      "Add a photo: choose your photo, preview it here, describe it, choose where it goes, then Add photo to page. Nothing changes until then.",
    );
    upload.focus();
  };
  placement.onchange = () => {
    if (addDraft) addDraft.placement = placement.value;
    sync();
    placement.focus();
  };
  picker.onchange = () => {
    invalidateUpload();
    selectedId = picker.value;
    sync();
    say("Editing " + picker.options[picker.selectedIndex].textContent + ". Preview — not saved.");
  };
  function chooseLibrary(id) {
    invalidateUpload();
    const d = draft(),
      s = current();
    if (!d || !s) {
      sync();
      return;
    }
    d.libraryId = id;
    if (id) {
      d.caption = ""; // a caption describes the old photo; never carry it over
      d.frameDesktop = { ...DEFAULT_FRAME };
      d.framePhone = { ...DEFAULT_FRAME };
      // Peek at the swap to learn the library photo's own description, so
      // the field never carries the previous photo's text into Apply
      // (previously Apply overwrote the catalog alt with the stale one).
      let suggested = "";
      const entry = curatedEntryFor(getHtml(), s);
      if (swapCurated && entry) {
        const peek = swapCurated(getHtml(), entry.position, id);
        if (peek.ok) suggested = listPhotoSlots(peek.html)[s.position]?.alt ?? "";
      }
      const stale = replaceAlt(d, "library", suggested);
      say(
        "Library photo chosen. Framing reset." +
          (stale
            ? " Check the description \u2014 the previous one is not kept unless you choose it."
            : " Description updated for the new photo.") +
          " Preview \u2014 not saved.",
      );
    } else if (d.staleAlt?.kind === "library") {
      // un-replacing restores the original description exactly
      d.alt = d.staleAlt.alt;
      d.decorative = d.staleAlt.decorative;
      d.staleAlt = null;
      say("Kept current photo. Its description is back as it was. Preview \u2014 not saved.");
    }
    sync();
  }
  library.onchange = () => chooseLibrary(library.value);
  alt.oninput = () => {
    const d = draft();
    if (!d) return;
    d.alt = alt.value;
    renderedAlt = alt.value;
    if (alt.value.trim() && d.staleAlt) d.staleAlt = null; // typing a new description resolves the prompt
    sync();
    alt.focus();
  };
  caption.oninput = () => {
    const d = draft();
    if (!d) return;
    d.caption = caption.value;
    sync();
    caption.focus();
  };
  decorative.onchange = () => {
    const d = draft();
    if (!d) return;
    d.decorative = decorative.checked;
    if (decorative.checked) d.staleAlt = null; // explicit decorative choice resolves the prompt; typed alt stays in the draft if un-toggled before Apply
    say(
      decorative.checked
        ? "Marked decorative. Screen readers will skip this photo. Preview \u2014 not saved."
        : "Decorative marking removed. Add a description, or this photo will have none. Preview \u2014 not saved.",
    );
    sync();
    decorative.focus();
  };
  altKeep.onclick = () => {
    const d = draft();
    if (!d?.staleAlt) return;
    d.alt = d.staleAlt.alt;
    d.decorative = d.staleAlt.decorative;
    d.staleAlt = null;
    say(
      d.decorative
        ? "Kept the decorative marking for the new photo. Preview \u2014 not saved."
        : "Previous description kept. Check it still describes the new photo. Preview \u2014 not saved.",
    );
    sync();
    (d.decorative ? decorative : alt).focus();
  };
  altClear.onclick = () => {
    const d = draft();
    if (!d?.staleAlt) return;
    const kind = d.staleAlt.kind;
    d.staleAlt = null;
    say(
      kind === "library"
        ? "Using the library photo's description. Preview \u2014 not saved."
        : "Description cleared. Add a new one, or mark the photo decorative. Preview \u2014 not saved.",
    );
    sync();
    alt.focus();
  };
  vpD.onclick = () => {
    viewport = "desktop";
    sync();
  };
  vpP.onclick = () => {
    viewport = "phone";
    sync();
  };
  for (const k of ["x", "y", "zoom"])
    sliders[k].oninput = () => {
      const d = draft();
      if (!d) return;
      const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
      f[k] = Number(sliders[k].value);
      sync();
      sliders[k].focus();
    };
  // Drag framing: the photo content follows the pointer, so dragging right
  // lowers object-position x (more of the left side shows). Sliders stay in
  // sync; nothing is committed until Apply, exactly like slider framing.
  const clampFrame = (f) => {
    f.x = Math.min(100, Math.max(0, f.x));
    f.y = Math.min(100, Math.max(0, f.y));
  };
  function paintSliderText(f) {
    sliders.x.setAttribute("aria-valuetext", Math.round(f.x) + " percent across");
    sliders.y.setAttribute("aria-valuetext", Math.round(f.y) + " percent down");
    sliders.zoom.setAttribute("aria-valuetext", Number(f.zoom).toFixed(2) + " times zoom");
    for (const k of ["x", "y", "zoom"]) {
      const o = document.getElementById("lwFrame" + k + "Out");
      if (o)
        o.textContent =
          k === "zoom" ? Number(f.zoom).toFixed(2) + "\u00d7" : Math.round(f[k]) + "%";
    }
  }
  function paintFrame() {
    const d = draft();
    if (!d) return;
    const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
    preview.style.objectPosition = `${f.x}% ${f.y}%`;
    preview.style.transform = `scale(${f.zoom})`;
    sliders.x.value = f.x;
    sliders.y.value = f.y;
    sliders.zoom.value = f.zoom;
    paintSliderText(f);
  }
  previewWrap.addEventListener("pointerdown", (e) => {
    fenceProject();
    const d = draft();
    if (!d || e.button > 0) return;
    const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: f.x,
      y: f.y,
      w: previewWrap.getBoundingClientRect().width || 1,
      h: previewWrap.getBoundingClientRect().height || 1,
      moved: false,
    };
    try {
      previewWrap.setPointerCapture(e.pointerId);
    } catch {
      /* inactive pointer: drag still tracked on the element */
    }
    previewWrap.dataset.dragging = "true";
  });
  previewWrap.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = draft();
    if (!d) return;
    const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
    f.x = drag.x - ((e.clientX - drag.startX) / drag.w) * 100;
    f.y = drag.y - ((e.clientY - drag.startY) / drag.h) * 100;
    clampFrame(f);
    if (Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) > 3)
      drag.moved = true;
    paintFrame();
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    delete previewWrap.dataset.dragging;
    sync();
    if (moved)
      say(
        viewport +
          " framing moved. Preview — not saved until you Apply; it saves with your website.",
      );
  };
  previewWrap.addEventListener("pointerup", endDrag);
  previewWrap.addEventListener("pointercancel", endDrag);
  previewWrap.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 10 : 2;
    let dx = 0,
      dy = 0;
    if (e.key === "ArrowRight") dx = step;
    else if (e.key === "ArrowLeft") dx = -step;
    else if (e.key === "ArrowDown") dy = step;
    else if (e.key === "ArrowUp") dy = -step;
    else return;
    const d = draft();
    if (!d) return;
    e.preventDefault();
    const f = viewport === "desktop" ? d.frameDesktop : d.framePhone;
    f.x -= dx;
    f.y -= dy;
    clampFrame(f);
    paintFrame();
    sync();
    previewWrap.focus();
    say(
      viewport + " framing moved. Preview — not saved until you Apply; it saves with your website.",
    );
  });
  resetFrame.onclick = () => {
    const d = draft();
    if (!d) return;
    if (viewport === "desktop") d.frameDesktop = { ...DEFAULT_FRAME };
    else d.framePhone = { ...DEFAULT_FRAME };
    sync();
    resetFrame.focus();
    say(
      (viewport === "desktop" ? "Desktop" : "Phone") +
        " framing reset to centered, no zoom. The other framing is unchanged. Preview — not saved until you Apply; it saves with your website.",
    );
  };
  removePhoto.onclick = () => {
    fenceProject();
    invalidateUpload();
    const s = current();
    if (!s) {
      sync();
      return;
    }
    const creditTitle = curatedCreditTitle(getHtml(), s);
    const removed = removePhotoSlot(getHtml(), s.id);
    if (!removed.ok) {
      say("That photo is no longer on the page.");
      sync();
      return;
    }
    const out = { ...removed, html: dropCredit(removed.html, creditTitle) };
    const d = drafts.get(s.id);
    const hadPreview =
      !!d &&
      (d.libraryId ||
        d.src !== s.src ||
        d.alt !== s.alt ||
        d.decorative !== s.decorative ||
        (d.caption ?? "") !== (s.caption ?? "") ||
        d.staleAlt ||
        JSON.stringify(d.frameDesktop) !== JSON.stringify(s.frameDesktop) ||
        JSON.stringify(d.framePhone) !== JSON.stringify(s.framePhone));
    earlierHtml = getHtml();
    undoStack.push(getHtml());
    drafts.delete(s.id);
    upload.value = "";
    const remaining = listPhotoSlots(out.html);
    selectedId = (remaining[s.position] ?? remaining[s.position - 1] ?? remaining[0])?.id ?? null;
    commitOwn(out.html, "Removed photo " + s.id);
    say(
      photoName(s) +
        " removed from the page." +
        (hadPreview ? " Its unapplied preview changes were discarded." : "") +
        " Unsaved changes — Undo photo change brings it back exactly; it saves with your website." +
        missingNote(out.html),
    );
    sync();
    if (remaining.length) picker.focus();
    else undo.focus();
  };
  upload.onchange = async () => {
    fenceProject();
    const file = upload.files[0];
    if (!file || uploadBusy) return;
    if (!isSupportedUpload(file)) {
      sayError("That file type can't be used. Choose a JPEG, PNG, WebP or iPhone HEIC photo.");
      upload.value = "";
      return;
    }
    if (!rights.checked) {
      sayError("Confirm you have the right to use photos you upload.");
      rights.focus();
      upload.value = "";
      return;
    }
    const slotAtStart = current();
    if (!slotAtStart) return;
    const seqAtStart = ++uploadSeq;
    const epochAtStart = projectEpoch;
    const htmlAtStart = getHtml();
    const addingAtStart = adding;
    uploadBusy = true;
    upload.disabled = true;
    apply.disabled = true;
    wrap.setAttribute("aria-busy", "true");
    say("Preparing your photo\u2026");
    try {
      const budgetChars = uploadBudgetChars(getHtml().length, adding ? 0 : slotAtStart.src.length);
      const out = await downscaleUpload(file, { budgetChars });
      // Stale-callback fence: a project switch/reset, Cancel, or new
      // selection while preparing discards this upload silently — it
      // must not stage, preview, or even announce itself afterwards.
      // A document/mode/slot
      // change within the same project is announced and also discarded.
      if (fenceProject() || seqAtStart !== uploadSeq || epochAtStart !== projectEpoch) return;
      if (
        getHtml() !== htmlAtStart ||
        adding !== addingAtStart ||
        current()?.id !== slotAtStart.id
      ) {
        say("Photo changed while yours was preparing. Choose it again for this photo.");
        upload.value = "";
        return;
      }
      if (!out.ok) {
        sayError(
          out.reason === "too_large"
            ? "That photo is over 25 MB. Choose a smaller photo."
            : out.reason === "page_too_full"
              ? "This page is too full for an uploaded photo. Remove something first."
              : out.reason === "does_not_fit"
                ? "That photo doesn't fit within the page limit of 160,000 characters, even resized. Choose a simpler photo."
                : out.reason === "heic_unreadable"
                  ? "That iPhone HEIC photo couldn't be opened in this browser. Export or share it as JPEG (on iPhone: Settings, Camera, Formats, Most Compatible for new photos), then choose it again."
                  : out.reason === "too_many_pixels"
                    ? "That image is too large to process. Choose one under 40 megapixels."
                    : out.reason === "unsupported_type"
                      ? "That file type can't be used. Choose a JPEG, PNG, WebP or iPhone HEIC photo."
                      : "That image couldn't be opened. Choose a JPEG, PNG, WebP or iPhone HEIC photo.",
        );
        upload.value = "";
        return;
      }
      const d = draft();
      if (!d) return;
      if (!sessionUploads.some((u) => u.src === out.src))
        sessionUploads.push({ src: out.src, title: file.name || "My photo", hidden: false });
      d.src = out.src;
      d.source = "upload:local";
      d.libraryId = "";
      if (adding) {
        d.frameDesktop = { ...DEFAULT_FRAME };
        d.framePhone = { ...DEFAULT_FRAME };
        lastUpload = {
          width: out.width,
          height: out.height,
          resized: out.resized,
          chars: out.chars,
          budgetChars,
        };
        say(
          (out.resized
            ? `Photo ready, resized to ${out.width}\u00d7${out.height} to fit the page. `
            : "Photo ready. ") +
            "Preview above — it is not on your page yet. Add a description, check where it will go, then Add photo to page. Cancel leaves your page unchanged.",
        );
        sync();
        return;
      }
      const staleUpload = replaceAlt(d, "upload", "");
      d.caption = "";
      d.frameDesktop = { ...DEFAULT_FRAME };
      d.framePhone = { ...DEFAULT_FRAME };
      lastUpload = {
        width: out.width,
        height: out.height,
        originalWidth: out.originalWidth,
        originalHeight: out.originalHeight,
        resized: out.resized,
        chars: out.chars,
        budgetChars,
      };
      say(
        (out.resized
          ? `Uploaded photo resized to ${out.width}\u00d7${out.height} to fit the page. Framing reset.`
          : "Uploaded photo chosen. Framing reset.") +
          (staleUpload
            ? " Its old description was cleared \u2014 keep it only if it still describes this photo."
            : " Add a description for it, or mark it decorative.") +
          " Apply to add it to your draft; it saves with your website.",
      );
      sync();
    } finally {
      // Only the current upload releases the busy state; a stale
      // completion must not unlock or repaint the new project's editor.
      if (seqAtStart === uploadSeq) {
        uploadBusy = false;
        wrap.removeAttribute("aria-busy");
        sync();
      }
    }
  };
  apply.onclick = () => {
    fenceProject();
    if (adding) {
      const d = addDraft;
      if (!d?.src) {
        sayError("Choose your photo first — you will preview it here before it is added.");
        upload.focus();
        return;
      }
      const out = insertPhotoSlot(getHtml(), {
        src: d.src,
        alt: d.decorative ? "" : d.alt,
        decorative: d.decorative,
        frameDesktop: d.frameDesktop,
        framePhone: d.framePhone,
        caption: d.caption ?? "",
        placement: d.placement,
        anchorId,
      });
      if (!out.ok) {
        sayError(
          out.reason === "does_not_fit"
            ? "That photo doesn't fit within the page limit of 160,000 characters. Choose a simpler photo, or remove something from the page first."
            : out.reason === "unsupported_parent"
              ? "That photo sits inside a responsive picture or a link, so a new photo can't be added right after it safely yet. Choose the top or end of the page instead."
              : "That photo couldn't be added there. Choose a different place for it.",
        );
        return;
      }
      earlierHtml = getHtml();
      undoStack.push(getHtml());
      const where =
        d.placement === "top"
          ? "at the top of the page"
          : d.placement === "end"
            ? "at the end of the page"
            : "after the selected photo";
      adding = false;
      addDraft = null;
      selectedId = out.id;
      upload.value = "";
      commitOwn(out.html, "Added photo " + out.id);
      say(
        `Photo added ${where} and selected above, so you can see exactly where it landed. Unsaved changes — it saves with your website. Undo photo change removes it.` +
          missingNote(out.html),
      );
      sync();
      return;
    }
    const s = current(),
      d = draft();
    if (!s || !d) return;
    // Apply with an untouched draft is a truthful no-op: it must not
    // canonicalize the slot into a new unsaved revision (this also means
    // a stray Apply after a project switch changes nothing at all).
    if (
      !d.libraryId &&
      !d.staleAlt &&
      d.src === s.src &&
      d.alt === s.alt &&
      d.decorative === s.decorative &&
      (d.caption ?? "") === (s.caption ?? "") &&
      d.source === s.source &&
      JSON.stringify(d.frameDesktop) === JSON.stringify(s.frameDesktop) &&
      JSON.stringify(d.framePhone) === JSON.stringify(s.framePhone)
    ) {
      say("No change to apply.");
      sync();
      return;
    }
    // An unresolved upload prompt means the old description's fate was
    // never decided; Apply must not decide it silently either way. (A
    // library prompt may apply as-is: the field already holds the new
    // photo's own description, not the stale one.)
    if (d.staleAlt?.kind === "upload" && !d.alt.trim() && !d.decorative) {
      say("Choose whether to keep or clear the previous description first.");
      altKeep.focus();
      return;
    }
    let html = getHtml();
    // Own-photo replace: the replaced curated photo's credit line leaves
    // with it (library swaps rebuild the footer inside swapCurated, so
    // they need no drop here). Captured before any commit, by exact src.
    const replacedCreditTitle =
      !d.libraryId && d.source === "upload:local" ? curatedCreditTitle(html, s) : null;
    // Defense in depth (libfix): unless the person replaced the photo
    // (library/upload), Apply never writes a src different from the
    // slot's current one.
    if (!d.libraryId && d.source !== "upload:local" && d.src !== s.src) {
      d.src = s.src;
      d.source = s.source;
    }
    if (d.libraryId && swapCurated) {
      const entry = curatedEntryFor(html, s);
      const out = entry
        ? swapCurated(html, entry.position, d.libraryId)
        : { ok: false, reason: "no_photo" };
      if (!out.ok) {
        say("That photo change didn't work.");
        return;
      }
      html = out.html;
      const swapped = listPhotoSlots(html)[s.position];
      d.src = swapped.src;
      d.source = "catalog:" + d.libraryId;
    }
    const edit = {
      id: s.id,
      src: d.src,
      alt: d.decorative ? "" : d.alt,
      decorative: d.decorative,
      source: d.source,
      caption: d.libraryId ? "" : (d.caption ?? ""),
      frameDesktop: d.frameDesktop,
      framePhone: d.framePhone,
    };
    // Library swap may rename data-slot; address the swapped tag by position.
    const targetId = d.libraryId ? (listPhotoSlots(html)[s.position]?.id ?? s.id) : s.id;
    const edited = applySlotEdit(html, targetId, edit);
    const out = edited.ok
      ? { ...edited, html: dropCredit(edited.html, replacedCreditTitle) }
      : edited;
    if (!out.ok) {
      say(
        out.reason === "does_not_fit"
          ? "That photo doesn't fit within the page limit of 160,000 characters."
          : "That photo is no longer on the page.",
      );
      return;
    }
    if (out.html === getHtml()) {
      say("No change to apply.");
      sync();
      return;
    } // double-Apply: truthful no-op, no duplicate Undo
    earlierHtml = getHtml();
    undoStack.push(getHtml());
    drafts.delete(s.id);
    commitOwn(out.html, "Edited photo " + s.id);
    say("Photo change applied. Unsaved changes." + missingNote(out.html));
    sync();
  };
  cancel.onclick = () => {
    fenceProject();
    invalidateUpload();
    if (adding) {
      adding = false;
      addDraft = null;
      upload.value = "";
      sync();
      say("Add a photo cancelled. Nothing changed on your page.");
      addBtn.focus();
      return;
    }
    const s = current();
    if (s) drafts.delete(s.id);
    upload.value = "";
    picker.focus();
    sync();
    say("Photo preview cancelled. Nothing changed.");
  };
  undo.onclick = () => {
    fenceProject();
    invalidateUpload();
    const prev = undoStack.pop();
    if (prev === undefined) {
      sync();
      return;
    }
    if (prev === earlierHtml) earlierHtml = null;
    drafts.clear();
    upload.value = "";
    commitOwn(prev, "Undid photo change");
    say("Photo change undone.");
    sync();
  };
  restore.onclick = () => {
    fenceProject();
    invalidateUpload();
    if (!earlierHtml || earlierHtml === getHtml()) {
      earlierHtml = null;
      sync();
      return;
    }
    const target = earlierHtml;
    earlierHtml = null;
    undoStack.push(getHtml());
    drafts.clear();
    upload.value = "";
    commitOwn(target, "Restored earlier photo version");
    say("Restored earlier version — unsaved new revision. This is not Undo and does not publish.");
    sync();
  };
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (sheetActive()) {
        e.preventDefault();
        closeSheet();
      } else cancel.onclick();
      return;
    }
    if (e.key === "Tab" && sheetActive()) {
      const f = [
        ...wrap.querySelectorAll(
          "button:not([disabled]),input:not([disabled]),select:not([disabled]),.lwPhotoPreviewWrap[tabindex]",
        ),
      ].filter((x) => x.getClientRects().length > 0);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && (i === f.length - 1 || i < 0)) {
        e.preventDefault();
        f[0].focus();
      }
    }
  });
  sync();
  return {
    sync,
    refreshSaveLabel: setSaveState,
    // Iframe click-select entry point (bridge-validated id only; unknown
    // ids are refused, never guessed). Does not steal focus: the person
    // clicked the preview, the panel updates and announces politely.
    selectSlot(id) {
      fenceProject();
      const s = slots().find((x) => x.id === id);
      if (!s) return false;
      invalidateUpload();
      selectedId = id;
      sync();
      say("Editing " + photoName(s) + ". Preview \u2014 not saved.");
      return true;
    },
    state: () => {
      const d = draft();
      return {
        adding,
        projectEpoch,
        pendingAdd: adding ? !!addDraft?.src : false,
        selectedId,
        sheetOpen,
        sheetActive: sheetActive(),
        phone: phoneMq.matches,
        saveState: saveState.textContent,
        lastUpload,
        restoreAvailable: !!earlierHtml && earlierHtml !== getHtml(),
        slots: slots().map((s) => s.id),
        altState: d ? draftAltState(d) : null,
        decorative: !!d?.decorative,
        staleAltPending: !!d?.staleAlt,
        missingAltCount: missingAltSlots(getHtml()).length,
        mediaTab,
        sessionUploads: sessionUploads.length,
        caption: d ? (d.caption ?? "") : null,
        viewport,
        frame: d ? { ...(viewport === "desktop" ? d.frameDesktop : d.framePhone) } : null,
      };
    },
  };
}
