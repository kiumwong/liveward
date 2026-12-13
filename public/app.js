import { previewDocument, embedArtwork, repairDocument, repairSummary } from "/design.js";
import { stripCuratedPhotos } from "/curated-photos.js";
import { analyzeProjection } from "/reference-visual.js";
import * as editor from "/section-editor.js";
const $ = (id) => document.getElementById(id);
const SAMPLE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunday Studio</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#2c352e;font:16px/1.6 Georgia,serif}nav{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5d8cd}main{padding:12% 7%;max-width:900px}h1{font-size:clamp(42px,8vw,88px);letter-spacing:-.06em;line-height:1;margin:20px 0}p{max-width:500px;color:#526052}small{font-family:system-ui;letter-spacing:.18em;text-transform:uppercase}.tag{display:inline-block;background:#c9d8b3;padding:12px 20px;border-radius:40px;color:#2c352e;font-family:system-ui}footer{padding:28px 7%;border-top:1px solid #d5d8cd}</style></head><body><nav><strong>Sunday Studio</strong><small>Design with intention</small></nav><main><small>Independent creative studio</small><h1>Make room for beautiful things.</h1><p>Thoughtful digital experiences for brands, people and ideas that deserve to be seen.</p><span class="tag">Explore our work</span><figure style="margin:48px 0 0"><img src="liveward-asset:botanical" alt="Original botanical illustration" style="display:block;width:100%;border-radius:4px"></figure></main><footer>Sunday Studio · A sample website</footer></body></html>';
let html = embedArtwork(SAMPLE),
  busy = false;
let references = [];
let sectionEditingAvailable = false;
let sectionRefineAvailable = false;
let sectionDraft = null; // { revision, sections, html }
let selectedSection = null;
let pendingSection = null; // { revision, sections, html } awaiting Apply
// Websites that could not be analyzed. They stay visible in the reference
// list (with the failure reason) until dismissed or added successfully, so a
// failed add is not lost after the transient status line changes.
let failedReferences = [];
// At most one failed entry per attempted page (the 3-reference cap bounds
// the list); the generation shortfall is capped so a long failure reason
// cannot blow up the generation message.
const MAX_FAILED_REFERENCES = 3;
const SHORTFALL_MAX_LENGTH = 500;
const SHORTFALL_MESSAGE_MAX_LENGTH = 120;
// Normalized identity for a submitted or evidence URL: the same
// normalization the server applies in websiteSource (origin + pathname,
// no query or fragment), with a single trailing slash folded so
// https://example.com/page/ and https://example.com/page are the same
// page after a redirect. websiteSource itself keeps the slash, so this is
// a client-side matching convenience only; the raw submitted URL is still
// what is displayed. Returns null when the value is not a parseable URL.
function canonicalReferenceIdentity(value) {
  try {
    const u = new URL(value);
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/$/, "") : u.pathname;
    return u.origin + path;
  } catch {
    return null;
  }
}
function clearFailedReferences(...values) {
  const identities = new Set(values.map((v) => canonicalReferenceIdentity(v) ?? v));
  failedReferences = failedReferences.filter((f) => !identities.has(f.identity ?? f.source));
}
// Record a failed add, keyed by normalized identity. A repeat failure for
// the same page updates the stored reason to the latest one instead of
// keeping the first (or adding a second entry), and the list is bounded to
// MAX_FAILED_REFERENCES, dropping the oldest entry when exceeded.
function recordFailedReference(url, message) {
  const identity = canonicalReferenceIdentity(url) ?? url;
  const existing = failedReferences.find((f) => (f.identity ?? f.source) === identity);
  if (existing) {
    existing.message = message;
    return;
  }
  failedReferences = [...failedReferences, { source: url, message, identity }].slice(
    -MAX_FAILED_REFERENCES,
  );
}
const studioSession = crypto.randomUUID();
function render(report = null) {
  const repaired = repairDocument(html);
  $("qualityReport").textContent = repairSummary(report ?? repaired.report);
  const curated = (report ?? repaired.report).curated;
  $("curatedStatus").textContent =
    curated && (curated.used.length || curated.unavailable.length)
      ? (curated.used.length
          ? "Illustrative stock photos: " +
            curated.used.map((u) => u.title).join(", ") +
            " (CC0, licensed; not this business's actual products or premises)."
          : "") +
        (curated.unavailable.length
          ? (curated.used.length ? " " : "") +
            "Not included: " +
            curated.unavailable
              .map((u) => u.industry + " " + u.slot + " (" + u.reason + ")")
              .join(", ") +
            "."
          : "")
      : "";
  if ($("code").value !== html) $("code").value = html;
  // Section editing applies only while the draft is exactly what the editor
  // produced; any other change (HTML edit, import, refine, artwork) ends it.
  if (sectionDraft && html !== sectionDraft.html) closeSectionEditor(true);
  $("preview").srcdoc = previewDocument(
    sectionDraft && selectedSection
      ? editor.highlightSection(pendingSection?.html ?? repaired.html, selectedSection)
      : repaired.html,
  );
}
function status(message) {
  $("status").textContent = message;
}
function referenceStatus(message) {
  $("referenceStatus").textContent = message;
}
function setBusy(v) {
  busy = v;
  for (const id of [
    "generate",
    "refine",
    "publish",
    "import",
    "sample",
    "download",
    "code",
    "imageUpload",
    "artwork",
    "insertArtwork",
    "model",
    "referenceUrl",
    "referenceConsent",
    "addReference",
    "clearReferences",
  ])
    $(id).disabled = v;
  for (const button of $("referenceList").querySelectorAll("button")) button.disabled = v;
  for (const control of $("sectionEditor").querySelectorAll("button,input,textarea,select"))
    control.disabled = v;
  if (!v) updateSectionButtons();
  updateCreationReady();
}
function complete(v) {
  return (
    typeof v === "string" &&
    v.length <= 160000 &&
    /^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(v) &&
    /<\/html>\s*$/i.test(v)
  );
}
async function api(path, body, onProgress) {
  const token = $("token").value.trim();
  if (!token) throw new Error("Enter the founder pilot token first.");
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      "X-Liveward-Session": studioSession,
      ...(onProgress ? { Accept: "application/x-ndjson" } : {}),
    },
    body: JSON.stringify(body),
  });
  if (onProgress && res.headers.get("content-type")?.includes("application/x-ndjson"))
    return readProgress(res, onProgress);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("The server returned an unexpected response (HTTP " + res.status + ").");
  }
  if (!res.ok) {
    const e = new Error(data.error || "Request failed");
    e.details = data;
    throw e;
  }
  return data;
}

async function readProgress(response, onProgress) {
  if (!response.body) throw Error("The activity stream was unavailable.");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    total = 0,
    result = null;
  function line(value) {
    if (!value.trim()) return;
    const event = JSON.parse(value);
    if (result) throw Error("Unexpected activity after the final result.");
    if (event.type === "progress" && typeof event.message === "string") onProgress(event.message);
    else if (
      event.type === "result" &&
      Number.isInteger(event.status) &&
      event.data &&
      typeof event.data === "object"
    )
      result = event;
    else throw Error("Unexpected activity stream response.");
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 1200000) throw Error("The activity stream exceeded its size limit.");
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        line(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    line(buffer);
  } catch {
    await reader.cancel().catch(() => {});
    throw Error("Activity stream interrupted. No automatic retry was made.");
  } finally {
    reader.releaseLock();
  }
  if (!result) throw Error("Connection ended before completion. No automatic retry was made.");
  if (result.status >= 400) {
    const e = new Error(result.data.error || "Request failed");
    e.details = result.data;
    throw e;
  }
  return result.data;
}
let activityStarted = 0,
  activityTimer = null;
function activity(message) {
  const item = document.createElement("li");
  item.textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s · " + message;
  $("activityLog").append(item);
}
function startActivity(title) {
  $("activityPanel").hidden = false;
  $("activityTitle").textContent = title;
  $("activityLog").replaceChildren();
  $("activityState").textContent = "In progress";
  $("activityProgress").hidden = false;
  activityStarted = Date.now();
  const tick = () => {
    $("activityTime").textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s elapsed";
  };
  tick();
  activityTimer = setInterval(tick, 1000);
  activity("Request submitted.");
}
function endActivity(success, message) {
  clearInterval(activityTimer);
  $("activityTime").textContent = Math.floor((Date.now() - activityStarted) / 1000) + "s elapsed";
  $("activityState").textContent = success ? "Complete" : "Failed";
  $("activityProgress").hidden = true;
  activity(message);
}
function showMetrics(data) {
  const m = data?.metrics;
  const parts = [];
  if (m) {
    if (m.totalTokens != null) parts.push(m.totalTokens.toLocaleString() + " tokens");
    else if (m.inputTokens != null || m.outputTokens != null)
      parts.push(
        "Input " + (m.inputTokens ?? "unknown") + ", output " + (m.outputTokens ?? "unknown"),
      );
    if (m.neurons != null) parts.push(m.neurons.toFixed(1) + " neurons");
    else parts.push("Neuron usage not reported");
    if (m.elapsedMs != null) parts.push((m.elapsedMs / 1000).toFixed(1) + "s");
  }
  if (data?.attemptsRemaining != null)
    parts.push(data.attemptsRemaining + " pilot attempts left today (UTC)");
  $("metrics").textContent = parts.join(" · ");
}
async function generate(refine) {
  if (busy) return;
  const prompt = $("prompt").value.trim();
  if (!prompt) return status("Describe your idea or the changes you want.");
  setBusy(true);
  showMetrics(null);
  startActivity(refine ? "Refining website" : "Generating website");
  status("Generating…");
  try {
    // Curated photos are stripped to their slot markers before a refine, so
    // the request stays under the 48,000-char refinement input cap; the
    // Worker re-resolves the slots in the refined document. User uploads
    // are left alone (the existing upload limit still applies to them).
    const stripped = refine ? stripCuratedPhotos(html) : { html, stripped: [] };
    if (stripped.stripped.length)
      activity(
        stripped.stripped.length +
          " curated photo(s) set aside for refining; they return with the refined website.",
      );
    const data = await api(
      "generate",
      {
        prompt,
        model: $("model").value,
        references,
        ...(refine ? { html: stripped.html } : {}),
        ...(!refine && sectionEditingAvailable && $("editableSections").checked
          ? { structured: true }
          : {}),
      },
      activity,
    );
    html = data.html;
    closeSectionEditor(false);
    if (!refine && data.revision && Array.isArray(data.sections))
      openSectionEditor(data.revision, data.sections, data.html);
    render(data.quality);
    showMetrics(data);
    status(
      "Website generated with " +
        data.model +
        "." +
        referenceShortfall() +
        " Review before publishing.",
    );
    endActivity(true, "Preview updated. Review your website." + referenceShortfall());
  } catch (e) {
    showMetrics(e.details);
    status(e.message + " Your previous draft is unchanged.");
    endActivity(false, e.message + " Your previous draft is unchanged.");
  } finally {
    setBusy(false);
  }
}
$("generate").onclick = () => generate(false);
$("refine").onclick = () => generate(true);
$("sample").onclick = () => {
  html = embedArtwork(SAMPLE);
  render();
  status("Sample loaded.");
};
$("code").oninput = () => {
  html = $("code").value;
  render();
};
$("import").onchange = async () => {
  const file = $("import").files[0];
  if (!file) return;
  if (file.size > 160000) {
    status("HTML file exceeds the pilot limit.");
    return;
  }
  try {
    const value = await file.text();
    if (!complete(value)) throw new Error("Choose a complete standalone HTML document.");
    html = value;
    render();
    status("HTML imported.");
  } catch (e) {
    status(e.message);
  } finally {
    $("import").value = "";
  }
};
$("download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  a.download = "liveward-website.html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("publish").onclick = async () => {
  if (busy) return;
  if (!complete(html)) return status("Complete the HTML document first.");
  if (!confirm("Publish this website to a public URL? Anyone with the link can view it.")) return;
  setBusy(true);
  startActivity("Publishing website");
  status("Publishing…");
  try {
    const result = await api("publish", { html, title: $("title").value }, activity);
    if (result.quality?.total) $("qualityReport").textContent = repairSummary(result.quality);
    const a = document.createElement("a");
    a.href = result.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = result.url;
    const remove = document.createElement("button");
    remove.textContent = "Unpublish this release";
    remove.onclick = async () => {
      if (!confirm("Remove this public website?")) return;
      remove.disabled = true;
      try {
        await api("unpublish", { id: result.id });
        $("published").replaceChildren();
        status("Release unpublished.");
      } catch (e) {
        status(e.message);
        remove.disabled = false;
      }
    };
    $("published").replaceChildren(a, remove);
    status("Published. Open the link to verify.");
    endActivity(true, "Public link available. Open it to verify.");
  } catch (e) {
    status(e.message);
    endActivity(
      false,
      e.message + " Check the release before retrying if the connection was interrupted.",
    );
  } finally {
    setBusy(false);
  }
};
function tab(code) {
  $("code").hidden = !code;
  $("preview").hidden = code;
  $("showCode").setAttribute("aria-pressed", String(code));
  $("showPreview").setAttribute("aria-pressed", String(!code));
}
$("showCode").onclick = () => tab(true);
$("showPreview").onclick = () => tab(false);
function mobile(on) {
  $("preview").classList.toggle("mobile", on);
  $("mobile").setAttribute("aria-pressed", String(on));
  $("desktop").setAttribute("aria-pressed", String(!on));
}
$("mobile").onclick = () => mobile(true);
$("desktop").onclick = () => mobile(false);
render();
fetch("/api/model-default")
  .then((r) => {
    if (!r.ok) throw Error("Default unavailable");
    return r.json();
  })
  .then((r) => {
    $("model").options[0].textContent = "Default · " + r.label;
  })
  .catch(() => {
    $("model").options[0].textContent = "Default · Unavailable";
  });
fetch("/api/health")
  .then((r) => r.json())
  .then((r) => {
    sectionEditingAvailable = r.sectionEditing === true;
    $("sectionOption").hidden = !sectionEditingAvailable;
    sectionRefineAvailable = sectionEditingAvailable && r.sectionRefine === true;
    $("health").textContent = r.configured
      ? "Pilot ready · v" + (r.version ?? "unknown")
      : "Cloud setup required";
  })
  .catch(() => {
    $("health").textContent = "Cloud service unavailable";
  });

function insertImage(src, alt) {
  if (!complete(html)) throw Error("Complete the HTML document first.");
  const escaped = alt
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  if (!/<\/body\s*>/i.test(html)) throw Error("Add a closing body tag first.");
  const next = html.replace(
    /<\/body\s*>/i,
    '<figure style="max-width:1120px;margin:48px auto;padding:0 24px"><img alt="' +
      escaped +
      '" src="' +
      src +
      '" style="display:block;width:100%;height:auto;object-fit:cover"></figure></body>',
  );
  if (!complete(next))
    throw Error("Image would exceed the 160 KB document limit. Remove another asset first.");
  html = next;
  render();
}
$("insertArtwork").onclick = () => {
  if (!$("artwork").value) {
    status("Choose an artwork first.");
    return;
  }
  try {
    insertImage(
      embedArtwork("liveward-asset:" + $("artwork").value),
      $("artwork").value + " illustration",
    );
    status("Original artwork inserted near the end of the page. Edit HTML to reposition.");
  } catch (e) {
    status(e.message);
  }
};
$("imageUpload").onchange = async () => {
  const file = $("imageUpload").files[0];
  if (!file) return;
  setBusy(true);
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8000000)
      throw Error("Choose a JPEG, PNG or WebP under 8 MB.");
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const src = canvas.toDataURL("image/webp", 0.72);
    if (!/^data:image\/(?:webp|png|jpeg);base64,/.test(src))
      throw Error("Image conversion failed.");
    insertImage(src, file.name.replace(/\.[^.]+$/, ""));
    status("Image compressed and embedded locally. Edit HTML to reposition.");
  } catch (e) {
    status(e.message);
  } finally {
    $("imageUpload").value = "";
    setBusy(false);
  }
};

function updateCreationReady() {
  const hasSummary = Boolean($("prompt").value.trim());
  $("generate").disabled = busy || !hasSummary;
  $("refine").disabled = busy || !hasSummary;
  $("creationHint").textContent = !hasSummary
    ? "Describe your project first."
    : !references.length
      ? "Ready to generate. Add inspiration to influence the design and outcome."
      : "Ready to generate with your selected website inspiration.";
  $("addReference").textContent = references.length
    ? "Add another (optional)"
    : "Add inspiration (recommended)";
  $("addReference").disabled = busy || references.length >= 3;
  $("referenceUrl").disabled = busy || references.length >= 3;
  $("insertArtwork").disabled = busy || !$("artwork").value;
  $("referenceCount").textContent = references.length + " of 3 websites added";
}
$("prompt").addEventListener("input", updateCreationReady);
$("artwork").addEventListener("change", updateCreationReady);
function renderReferences() {
  const list = $("referenceList");
  list.replaceChildren();
  for (const [index, e] of references.entries()) {
    const p = document.createElement("p");
    p.textContent =
      (index === 0 ? "Primary: " : "Additional: ") +
      e.source +
      (e.coverage === "partial"
        ? " · Partial source evidence only — page exceeded the analysis limit"
        : e.observations?.visual
          ? " · Browser layout measured"
          : e.projectionStatus === "signals-only"
            ? " · Source signals only — browser layout not measured"
            : " · Source signals ready");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.disabled = busy;
    remove.setAttribute("aria-label", "Remove inspiration " + e.source);
    remove.onclick = () => {
      if (busy) return;
      references = references.filter((_, i) => i !== index);
      renderReferences();
      referenceStatus("Website removed. You can add another.");
    };
    list.append(p, remove);
  }
  for (const failed of failedReferences) {
    const p = document.createElement("p");
    p.textContent = "Could not add " + failed.source + ": " + failed.message;
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.disabled = busy;
    dismiss.setAttribute("aria-label", "Dismiss failed inspiration " + failed.source);
    dismiss.onclick = () => {
      if (busy) return;
      failedReferences = failedReferences.filter((f) => f !== failed);
      renderReferences();
      referenceStatus("Failed website dismissed.");
    };
    list.append(p, dismiss);
  }
  if (!references.length && !failedReferences.length)
    list.textContent = "No inspiration yet — add a website for more tailored design.";
  updateCreationReady();
}
// How many inspiration websites the user tried to add versus how many were
// actually used, for the generation output. Empty when nothing failed.
// Lists at most MAX_FAILED_REFERENCES failures and caps the rendered string
// so a long failure reason cannot blow up the generation message.
function referenceShortfall() {
  if (!failedReferences.length) return "";
  const total = references.length + failedReferences.length;
  const listed = failedReferences.slice(0, MAX_FAILED_REFERENCES).map((f) => {
    const message =
      f.message.length > SHORTFALL_MESSAGE_MAX_LENGTH
        ? f.message.slice(0, SHORTFALL_MESSAGE_MAX_LENGTH) + "…"
        : f.message;
    return f.source + " could not be analyzed: " + message;
  });
  let text =
    " Generated with " +
    references.length +
    " of " +
    total +
    " inspiration website(s) — " +
    listed.join("; ") +
    ".";
  if (text.length > SHORTFALL_MAX_LENGTH) text = text.slice(0, SHORTFALL_MAX_LENGTH) + "…";
  return text;
}
async function addInspiration() {
  if (busy) return;
  if (references.length >= 3) return referenceStatus("You can add up to three websites.");
  if (!$("referenceConsent").checked) {
    referenceStatus("Confirm permission to use your selected websites.");
    $("referenceConsent").focus();
    return;
  }
  const entered = $("referenceUrl").value.trim();
  const url = entered && !/^[a-z][a-z0-9+.-]*:\/\//i.test(entered) ? "https://" + entered : entered;
  if (!url) {
    referenceStatus("Enter another website link.");
    $("referenceUrl").focus();
    return;
  }
  setBusy(true);
  referenceStatus("Verifying public DNS and analyzing website inspiration…");
  try {
    const data = await api("references", { url, authorized: true });
    if (references.some((e) => e.source === data.evidence.source)) {
      // A retry that lands on an already-added reference still clears the
      // stale failure for that page before reporting the duplicate.
      clearFailedReferences(url, data.evidence.source);
      renderReferences();
      return referenceStatus("This website is already added. Try a different link.");
    }
    if (data.evidence.coverage === "partial") {
      data.evidence.projectionStatus = "signals-only";
    } else if (data.projection) {
      referenceStatus("Measuring desktop and mobile reference layouts…");
      const visual = await analyzeProjection(data.projection);
      if (visual) {
        data.evidence.observations = { ...data.evidence.observations, visual };
        data.evidence.projectionStatus = "measured";
      } else {
        // The browser measurement fell back to static signals; say so on the
        // entry instead of showing the reference as fully measured.
        data.evidence.projectionStatus = "signals-only";
      }
    } else {
      // The API reported projectionStatus "unavailable" (or no projection
      // was supplied at all): source signals only, never measured. A
      // missing or failed projection must never be displayed as measured.
      data.evidence.projectionStatus = "signals-only";
    }
    references = [...references, data.evidence];
    // Clear by both the submitted URL and the final evidence source, so a
    // redirect (or query/fragment/trailing-slash normalization) does not
    // leave a stale failure behind after a successful retry.
    clearFailedReferences(url, data.evidence.source);
    $("referenceUrl").value = "";
    // Confirmation applies to the inspiration websites selected in this session.
    renderReferences();
    referenceStatus(
      data.evidence.coverage === "partial"
        ? "Website added with partial source evidence. Browser layout was not measured."
        : references.length === 3
          ? "All three websites added."
          : "Website added. Enter another link to add more inspiration.",
    );
  } catch (e) {
    // Keep the failure on the reference entry, not only in the transient
    // status line, so generation later states how many sites were used.
    recordFailedReference(url, e.message);
    renderReferences();
    referenceStatus(e.message + " Previously added websites are unchanged.");
  } finally {
    setBusy(false);
    if (references.length < 3) $("referenceUrl").focus();
  }
}
$("addReference").onclick = addInspiration;
$("referenceUrl").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void addInspiration();
  }
});
$("clearReferences").onclick = () => {
  references = [];
  failedReferences = [];
  renderReferences();
  $("referenceConsent").checked = false;
  referenceStatus("Inspiration cleared.");
};
renderReferences();

// Section editor (#117 item 11). Shown only after an editable-sections
// generation. The server validates and renders every edit; nothing here
// trusts field text as HTML.
function sectionStatus(message) {
  $("sectionStatus").textContent = message;
}
function openSectionEditor(revision, sections, draftHtml) {
  sectionDraft = { revision, sections, html: draftHtml };
  selectedSection = null;
  pendingSection = null;
  $("sectionEditor").hidden = false;
  renderSectionList();
  renderSectionFields();
  sectionStatus("Select a section to edit it.");
  // On a phone the editor sits below the controls: bring it into view.
  $("sectionEditor").scrollIntoView({ block: "nearest" });
}
function hasUnsavedSectionEdits() {
  if (!sectionDraft || !selectedSection) return false;
  const section = editor.sectionById(sectionDraft.revision, selectedSection);
  return !!pendingSection || editor.editState(section, sectionValues()).dirty;
}
function closeSectionEditor(changedElsewhere) {
  const wasOpen = !!sectionDraft;
  const lost = hasUnsavedSectionEdits();
  sectionDraft = null;
  selectedSection = null;
  pendingSection = null;
  $("sectionEditor").hidden = true;
  $("sectionList").replaceChildren();
  $("sectionFields").replaceChildren();
  if (wasOpen && changedElsewhere)
    status(
      "Section editing is off because the draft was changed outside the section editor." +
        (lost ? " Your unsaved section edits were discarded." : ""),
    );
}
function renderSectionList() {
  const items = sectionDraft.sections.map((entry) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.sectionId = entry.id;
    const title = editor.sectionById(sectionDraft.revision, entry.id)?.fields?.title;
    button.textContent = entry.label + (title ? ": " + title : "");
    button.setAttribute("aria-pressed", String(entry.id === selectedSection));
    button.onclick = () => selectSection(entry.id);
    li.append(button);
    return li;
  });
  $("sectionList").replaceChildren(...items);
}
function sectionLabel(id) {
  return sectionDraft?.sections.find((e) => e.id === id)?.label ?? id;
}
function focusSectionButton(id) {
  $("sectionList").querySelector(`button[data-section-id="${id}"]`)?.focus();
}
function focusFirstSectionField() {
  $("sectionFields").querySelector("[data-field]")?.focus();
}
function selectSection(id) {
  if (busy || !sectionDraft || !editor.validSectionId(id)) return;
  if (id === selectedSection) return focusFirstSectionField();
  const lost = hasUnsavedSectionEdits() ? sectionLabel(selectedSection) : null;
  selectedSection = id;
  pendingSection = null;
  renderSectionList();
  renderSectionFields();
  render();
  focusSectionButton(id);
  sectionStatus(
    (lost ? `Unsaved changes to ${lost} were discarded. ` : "") +
      `${sectionLabel(id)} is outlined in the preview. Change a field, then preview it.`,
  );
}
function renderSectionFields() {
  const section = selectedSection && editor.sectionById(sectionDraft?.revision, selectedSection);
  if (!section) {
    $("sectionFields").replaceChildren();
    updateSectionButtons();
    return;
  }
  const controls = [];
  for (const key of editor.SECTION_FIELDS[section.kind] ?? []) {
    const id = "sectionField-" + key;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = editor.FIELD_LABELS[key];
    let control;
    if (key === "ctaTarget") {
      control = document.createElement("select");
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Choose a section";
      control.append(none);
      // A button can't link to its own section.
      for (const entry of sectionDraft.sections.filter((e) => e.id !== section.id)) {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.label + " (" + entry.id + ")";
        control.append(option);
      }
    } else {
      control = document.createElement(key === "body" ? "textarea" : "input");
      if (key === "body") control.rows = 4;
    }
    control.id = id;
    control.dataset.field = key;
    control.value = section.fields?.[key] ?? "";
    let count = null;
    if (editor.FIELD_LIMITS[key]) {
      count = document.createElement("p");
      count.className = "hint field-count";
      count.id = id + "-count";
      count.textContent = editor.countLabel(key, control.value);
    }
    control.oninput = () => {
      if (count) count.textContent = editor.countLabel(key, control.value);
      if (pendingSection) {
        pendingSection = null;
        render();
        sectionStatus("Your preview was cleared because you changed a field. Preview it again.");
      }
      updateSectionButtons();
    };
    controls.push(label, control);
    if (count) controls.push(count);
  }
  $("sectionFields").replaceChildren(...controls);
  updateSectionButtons();
}
function sectionValues() {
  const values = {};
  for (const control of $("sectionFields").querySelectorAll("[data-field]"))
    values[control.dataset.field] = control.value;
  return values;
}
function updateSectionButtons() {
  const section = selectedSection && editor.sectionById(sectionDraft?.revision, selectedSection);
  const state = editor.editState(section, sectionValues());
  const problems = [...state.blanks, ...state.tooLong];
  $("sectionPreview").disabled = busy || !state.dirty || problems.length > 0;
  $("sectionApply").disabled = busy || !pendingSection;
  $("sectionCancel").disabled = busy || (!pendingSection && !state.dirty);
  // Tie each problem to its field, so a screen reader hears it there too.
  for (const control of $("sectionFields").querySelectorAll("[data-field]")) {
    const bad = problems.includes(control.dataset.field);
    const count = $(control.id + "-count");
    if (bad) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
    control.setAttribute(
      "aria-describedby",
      [count ? count.id : "", bad ? "sectionStatus" : ""].filter(Boolean).join(" ") || "",
    );
    if (!control.getAttribute("aria-describedby")) control.removeAttribute("aria-describedby");
  }
  if (problems.length) sectionStatus(editor.blankMessage(state.blanks, state.tooLong));
  $("sectionAi").hidden = !sectionRefineAvailable || !section;
  $("sectionRefine").disabled =
    busy || !section || state.dirty || !!pendingSection || !$("sectionInstruction").value.trim();
}
$("sectionInstruction").addEventListener("input", () => updateSectionButtons());
$("sectionRefine").onclick = async () => {
  // A pending candidate must be applied or cancelled first, so a second
  // click never charges another attempt or loses the first preview.
  if (busy || pendingSection || !sectionDraft || !selectedSection || !sectionRefineAvailable)
    return;
  const instruction = $("sectionInstruction").value.trim();
  if (!instruction) return sectionStatus("Describe the change you want first.");
  setBusy(true);
  sectionStatus("Rewriting this section with AI…");
  try {
    const data = await api("sections/refine", {
      revision: sectionDraft.revision,
      sectionId: selectedSection,
      instruction,
      model: $("model").value,
    });
    pendingSection = { revision: data.revision, sections: data.sections, html: data.html };
    const names = (data.changes ?? []).map((k) => editor.FIELD_LABELS[k] ?? k).join(", ");
    sectionStatus(
      "AI suggested a new " +
        (names || "version").toLowerCase() +
        ". Previewing it now. Apply to keep it, or Cancel." +
        (data.attemptsRemaining != null
          ? " " + data.attemptsRemaining + " generations left today."
          : ""),
    );
  } catch (e) {
    pendingSection = null;
    sectionStatus(e.message + " Your draft is unchanged.");
  } finally {
    setBusy(false);
    render();
    (pendingSection ? $("sectionApply") : $("sectionRefine")).focus();
  }
};
$("sectionPreview").onclick = async () => {
  if (busy || !sectionDraft || !selectedSection) return;
  const section = editor.sectionById(sectionDraft.revision, selectedSection);
  const state = editor.editState(section, sectionValues());
  if (state.blanks.length || state.tooLong.length)
    return sectionStatus(editor.blankMessage(state.blanks, state.tooLong));
  const changes = state.changes;
  if (!Object.keys(changes).length) return sectionStatus("Change a field before previewing.");
  setBusy(true);
  sectionStatus("Previewing…");
  try {
    const data = await api("sections/preview", {
      revision: sectionDraft.revision,
      sectionId: selectedSection,
      changes,
    });
    pendingSection = { revision: data.revision, sections: data.sections, html: data.html };
    sectionStatus("Previewing your change. Apply to keep it, or Cancel.");
  } catch (e) {
    pendingSection = null;
    sectionStatus(e.message + " Your draft is unchanged.");
  } finally {
    setBusy(false);
    render();
    // Preview was disabled while busy; put focus where the next step is.
    (pendingSection ? $("sectionApply") : $("sectionPreview")).focus();
  }
};
$("sectionApply").onclick = () => {
  if (busy || !pendingSection) return;
  const applied = pendingSection;
  const keep = selectedSection;
  html = applied.html;
  sectionDraft = { revision: applied.revision, sections: applied.sections, html: applied.html };
  pendingSection = null;
  selectedSection = keep;
  renderSectionList();
  renderSectionFields();
  render();
  focusSectionButton(keep);
  sectionStatus(
    "Change applied to your draft. Edits aren't saved yet: publish or export before you leave.",
  );
  status("Section updated. Review before publishing.");
};
$("sectionCancel").onclick = () => {
  if (busy || !sectionDraft) return;
  pendingSection = null;
  renderSectionFields();
  render();
  focusFirstSectionField();
  sectionStatus("Change discarded. Your draft is unchanged.");
};
