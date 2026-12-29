// Iframe click-select for the photo editor (Job #165, Dec 28 final lane).
//
// SECURITY MODEL — read before enabling. The Studio preview is a srcdoc
// iframe holding untrusted customer HTML. Today it is sandbox="" with CSP
// script-src 'none': no script runs, and the parent cannot hear clicks.
// This module makes click-select possible WITHOUT letting customer script
// run, by combining three independent barriers:
//
//  1. sandbox="allow-scripts" ONLY. No allow-same-origin (the frame keeps
//     an opaque origin: no parent DOM, no cookies, no storage), no
//     allow-popups / allow-forms / allow-top-navigation / allow-modals /
//     allow-downloads. `applyPhotoPreviewSandbox` sets exactly this and
//     nothing else; the kill switch in app.js restores sandbox="".
//  2. A per-render CSP nonce. The preview document's CSP is rewritten to
//     script-src 'nonce-<128-bit random>' (no 'unsafe-inline', no
//     'unsafe-eval', no host sources). The ONLY script that can run is
//     the bridge script injected here carrying that nonce. Customer
//     inline <script>, external <script src>, inline event handlers
//     (onclick=...), and javascript: URLs stay blocked exactly as under
//     script-src 'none'. The nonce is minted after the customer HTML
//     exists, lives only in the preview document (never in saved HTML),
//     and is re-minted on every render, so authored markup cannot know
//     or guess it. connect-src 'none' + img-src data: also block CSS /
//     beacon exfiltration of the nonce. If customer markup smuggles a
//     second CSP meta past repair, browsers enforce the intersection of
//     both policies: the bridge is blocked and click-select fails safe
//     (thumbnails still work), never open.
//  3. A per-render message token + strict parent-side validation. The
//     bridge posts {type, token, slotId, index}; the parent accepts a
//     message only if event.source is the current preview frame's
//     contentWindow, event.origin is the opaque "null", the token
//     matches the current render exactly, and (slotId, index) matches a
//     slot in the CURRENT draft (allowlist from listPhotoSlots). Stale
//     frames, stale tokens, other windows, and invented ids are dropped
//     and counted in stats.rejected. Even a forged accepted message can
//     only select a photo in the editor — it cannot commit, save, or
//     read anything; selection is the entire blast radius.
//
// The bridge script itself: capture-phase click listener, finds the
// clicked <img>, preventDefault (a photo wrapped in <a> must not
// navigate the preview), posts the slot identity, and outlines the
// selected photo (preview-only attribute, never saved). It reads no
// page text, sends no src/alt/content, and makes no network requests.
// Parent -> bridge highlight messages carry the same token and are
// checked against event.source === window.parent inside the bridge.
//
// Keyboard/screen-reader path is unchanged and primary: picker +
// placed-photo thumbnails in the panel. The bridge adds no tab stops
// inside the customer page (that would duplicate the panel controls in
// a document the customer owns).
//
// Host wiring (app.js patch): setPreview() mints nonce+token, rewrites
// the previewDocument() output with photoPreviewDocument(), sets the
// sandbox BEFORE assigning srcdoc (sandbox changes only apply on
// navigation), and attachPhotoPreviewSelect() routes validated selects
// to editor.selectSlot(). Kill switch: LW_PHOTO_IFRAME_SELECT=false
// restores sandbox="" + the original script-src 'none' document.

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function makePreviewSecret() {
  const bytes = new Uint8Array(16); // 128 bits
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const PHOTO_PREVIEW_SANDBOX = "allow-scripts";

export function applyPhotoPreviewSandbox(frame) {
  // Exactly allow-scripts: adding allow-same-origin here would let the
  // frame script reach the parent origin and void the whole model.
  frame.setAttribute("sandbox", PHOTO_PREVIEW_SANDBOX);
  frame.setAttribute("referrerpolicy", "no-referrer");
}

export function photoPreviewCsp(nonce) {
  if (!TOKEN_RE.test(nonce)) throw new Error("invalid preview nonce");
  return (
    "default-src 'none'; script-src 'nonce-" +
    nonce +
    "'; style-src 'unsafe-inline'; img-src data:; font-src data:;" +
    " base-uri 'none'; form-action 'none'; object-src 'none';" +
    " frame-src 'none'; connect-src 'none'"
  );
}

// Bridge source. Slot-id derivation MUST mirror listPhotoSlots exactly:
// explicit data-lw-photo-id wins; otherwise data-slot, else hero /
// photo-<position+1>, with -2/-3 suffixes for repeated legacy bases
// (explicit ids do not consume the legacy counter).
function bridgeSource(token) {
  return (
    "(function(){var TOKEN=" +
    JSON.stringify(token) +
    ";" +
    "function slotIds(){var imgs=document.querySelectorAll('img'),seen={},out=[];" +
    "for(var i=0;i<imgs.length;i++){var id=imgs[i].getAttribute('data-lw-photo-id');" +
    "if(!id){var base=imgs[i].getAttribute('data-slot')||(i===0?'hero':'photo-'+(i+1));" +
    "var n=(seen[base]||0)+1;seen[base]=n;id=n===1?base:base+'-'+n;}out.push(id);}return out;}" +
    "function outline(index){var imgs=document.querySelectorAll('img');" +
    "for(var i=0;i<imgs.length;i++){if(i===index){imgs[i].setAttribute('data-lw-preview-selected','true');" +
    "imgs[i].style.outline='3px solid #214d41';imgs[i].style.outlineOffset='-3px';}" +
    "else if(imgs[i].getAttribute('data-lw-preview-selected')){" +
    "imgs[i].removeAttribute('data-lw-preview-selected');imgs[i].style.outline='';imgs[i].style.outlineOffset='';}}}" +
    "document.addEventListener('click',function(e){var t=e.target;" +
    "var img=t&&t.closest?t.closest('img'):null;if(!img)return;" +
    "e.preventDefault();e.stopPropagation();" +
    "var imgs=document.querySelectorAll('img'),index=-1;" +
    "for(var i=0;i<imgs.length;i++)if(imgs[i]===img)index=i;" +
    "if(index<0)return;outline(index);" +
    "window.parent.postMessage({type:'lw-photo-select',token:TOKEN," +
    "slotId:slotIds()[index],index:index},'*');},true);" +
    "window.addEventListener('message',function(e){" +
    "if(e.source!==window.parent)return;var d=e.data;" +
    "if(!d||d.type!=='lw-photo-highlight'||d.token!==TOKEN)return;" +
    "if(typeof d.index!=='number'||d.index<0)return;" +
    "if(slotIds()[d.index]!==d.slotId)return;outline(d.index);});" +
    "})();"
  );
}

// Rewrite a previewDocument() string (CSP meta first in <head>) into a
// click-select preview document. Throws rather than guessing if the
// input does not carry the expected CSP meta — a silent fallback could
// ship a document whose policy nobody reviewed.
export function photoPreviewDocument(doc, { nonce, token } = {}) {
  if (!TOKEN_RE.test(nonce ?? "")) throw new Error("invalid preview nonce");
  if (!TOKEN_RE.test(token ?? "")) throw new Error("invalid preview token");
  const cspMeta = /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*">/i;
  if (!cspMeta.test(doc)) throw new Error("preview document has no CSP meta to rewrite");
  const withCsp = doc.replace(
    cspMeta,
    '<meta http-equiv="Content-Security-Policy" content="' + photoPreviewCsp(nonce) + '">',
  );
  const script = '<script nonce="' + nonce + '">' + bridgeSource(token) + "</script>";
  // Inject as the last thing in <body> so every <img> exists when the
  // listener attaches (it is delegated, so this is belt-and-braces) and
  // the script sits after all customer markup it must not be confused
  // with. Preview-only: this string is never saved.
  if (/<\/body\s*>/i.test(withCsp))
    return withCsp.replace(/<\/body\s*>/i, () => script + "</body>");
  return withCsp + script;
}

// Parent-side listener. getFrame() must return the CURRENT preview frame
// element (setPreview replaces the element on each render); getSlots()
// returns the current draft's [{id, position}] allowlist.
export function attachPhotoPreviewSelect({ getFrame, getSlots, onSelect }) {
  let token = null;
  const stats = { accepted: 0, rejected: 0, lastReject: null };
  const reject = (why) => {
    stats.rejected++;
    stats.lastReject = why;
  };
  function onMessage(e) {
    const frame = getFrame();
    if (!frame || e.source !== frame.contentWindow) return reject("source");
    if (e.origin !== "null") return reject("origin");
    const d = e.data;
    if (!d || typeof d !== "object" || d.type !== "lw-photo-select") return reject("shape");
    if (!token || d.token !== token) return reject("token");
    if (
      typeof d.slotId !== "string" ||
      d.slotId.length > 64 ||
      !Number.isInteger(d.index) ||
      d.index < 0 ||
      d.index > 999
    )
      return reject("fields");
    const slot = (getSlots() ?? []).find((s) => s.id === d.slotId && s.position === d.index);
    if (!slot) return reject("allowlist");
    stats.accepted++;
    onSelect(slot.id, slot.position);
  }
  window.addEventListener("message", onMessage);
  return {
    setToken(next) {
      token = TOKEN_RE.test(next ?? "") ? next : null;
    },
    highlight(slotId, index) {
      const frame = getFrame();
      if (!frame?.contentWindow || !token) return false;
      // Opaque origin: targetOrigin must be "*". The token + the
      // bridge's source check are what authenticate this message; it
      // carries only a slot id the frame already contains.
      frame.contentWindow.postMessage({ type: "lw-photo-highlight", token, slotId, index }, "*");
      return true;
    },
    detach() {
      window.removeEventListener("message", onMessage);
      token = null;
    },
    stats,
  };
}
