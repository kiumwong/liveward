// Click/tap selection preview for the section editor (#180, V0.6.0).
// Dot's disposition (#180 comment 7779822294): a renderer-only bridge in an
// opaque sandbox. The preview copy adds ONE static script, authorized by a
// per-frame nonce, that can only report which section was chosen:
//   parent.postMessage({ type, nonce, revisionId, sectionId }, "*")
// It never edits, applies, saves, fetches or navigates (clicks, Enter/Space
// and form submits are swallowed). The draft, export and publish keep using
// renderRevision() unchanged, so this markup never reaches stored or public
// HTML: exactRepair() rejects it and repairDocument() strips the script.
import { CONTENT_CSP } from "../public/content-csp.js";
import { SELECT_MESSAGE_TYPE } from "../public/section-select.js";
import { escapeHtml, renderRevision } from "./section-render.mjs";

// Own switch (Dot, #186 comment 7783065885): turning on structured section
// generation for V0.5.9 must not also turn on this V0.6 selection preview.
export function sectionSelectEnabled(env) {
  return env?.SECTION_GENERATION === "on" && env?.SECTION_SELECT === "on";
}

export const SELECT_NONCE = /^[A-Za-z0-9_-]{22,64}$/;

// Static source: no value is ever interpolated into it. The nonce and the
// revision id are read from the script element's own data attributes.
export const SELECT_SCRIPT =
  "(()=>{const s=document.currentScript,n=s.dataset.nonce,r=s.dataset.revision;" +
  "const all=document.querySelectorAll('[data-section-id]');" +
  "for(const el of all){el.tabIndex=0;el.setAttribute('role','button');" +
  // Links and controls inside a section are not separate keyboard stops in
  // selection mode, so Tab moves section to section (ChatGPT, #186).
  "for(const c of el.querySelectorAll('a,button,input,select,textarea,[tabindex]'))c.tabIndex=-1;" +
  "const h=el.querySelector('h1,h2,h3');" +
  "el.setAttribute('aria-label','Edit section: '+((h&&h.textContent.trim())||el.dataset.sectionKind||'section'));}" +
  "const pick=(e)=>{const el=e.target&&e.target.closest?e.target.closest('[data-section-id]'):null;" +
  "if(e.type==='keydown'&&e.key!=='Enter'&&e.key!==' ')return;" +
  "e.preventDefault();e.stopPropagation();if(!el)return;" +
  `parent.postMessage({type:${JSON.stringify(SELECT_MESSAGE_TYPE)},nonce:n,revisionId:r,sectionId:el.dataset.sectionId},'*');};` +
  "document.addEventListener('click',pick,true);document.addEventListener('keydown',pick,true);" +
  "document.addEventListener('submit',(e)=>e.preventDefault(),true);})();";

export const selectCsp = (nonce) => {
  // Fail loudly if the base policy ever stops blocking scripts in this exact
  // form, rather than serving a silently inert preview (Muse P2, #186).
  if (CONTENT_CSP.split("script-src 'none'").length !== 2) throw Error("Unexpected base CSP");
  return CONTENT_CSP.replace("script-src 'none'", `script-src 'nonce-${nonce}'`);
};

// Returns { html, nonce, revisionId, sections } for a revision accepted by
// validateManifest. Throws on an invalid revision or nonce.
export function renderSelectPreview(revision, nonce, options) {
  if (typeof nonce !== "string" || !SELECT_NONCE.test(nonce)) throw Error("Invalid nonce");
  const rendered = renderRevision(revision, options);
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_CSP}">`;
  if (rendered.html.split(meta).length !== 2 || !rendered.html.endsWith("\n</body></html>"))
    throw Error("Unexpected renderer output");
  const script =
    `<script nonce="${nonce}" data-nonce="${nonce}" data-revision="${escapeHtml(revision.id)}">` +
    SELECT_SCRIPT +
    "</script>";
  const html = rendered.html
    .replace(meta, `<meta http-equiv="Content-Security-Policy" content="${selectCsp(nonce)}">`)
    .replace(/\n<\/body><\/html>$/, "\n" + script + "\n</body></html>");
  return { html, nonce, revisionId: revision.id, sections: rendered.sections };
}

export function newSelectNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
