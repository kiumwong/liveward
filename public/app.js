import { previewDocument, embedArtwork, repairDocument, repairSummary } from "/design.js";
import { stripCuratedPhotos } from "/curated-photos.js";
import { listCuratedPhotos, swapCuratedPhoto, replaceWithUpload } from "/photo-swap.js";
import { analyzeProjection } from "/reference-visual.js";
const $ = (id) => document.getElementById(id);
const SAMPLE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunday Studio</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#2c352e;font:16px/1.6 Georgia,serif}nav{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5d8cd}main{padding:12% 7%;max-width:900px}h1{font-size:clamp(42px,8vw,88px);letter-spacing:-.06em;line-height:1;margin:20px 0}p{max-width:500px;color:#526052}small{font-family:system-ui;letter-spacing:.18em;text-transform:uppercase}.tag{display:inline-block;background:#c9d8b3;padding:12px 20px;border-radius:40px;color:#2c352e;font-family:system-ui}footer{padding:28px 7%;border-top:1px solid #d5d8cd}</style></head><body><nav><strong>Sunday Studio</strong><small>Design with intention</small></nav><main><small>Independent creative studio</small><h1>Make room for beautiful things.</h1><p>Thoughtful digital experiences for brands, people and ideas that deserve to be seen.</p><span class="tag">Explore our work</span><figure style="margin:48px 0 0"><img src="liveward-asset:botanical" alt="Original botanical illustration" style="display:block;width:100%;border-radius:4px"></figure></main><footer>Sunday Studio · A sample website</footer></body></html>';
let html = embedArtwork(SAMPLE),
  busy = false;
let references = [];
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
  $("preview").srcdoc = previewDocument(repaired.html);
  if ($("code").value !== html) $("code").value = html;
  renderPhotoSwap();
}
const SWAP_MESSAGES = {
  already_used: "That photo is already on the page.",
  does_not_fit: "That photo doesn't fit within the 160 KB page limit.",
  invalid_image: "That image couldn't be used. Choose a JPEG, PNG or WebP.",
  not_allowed: "That photo isn't available for this site.",
  no_photo: "That photo is no longer on the page.",
};
// Curated photo swap (#117 item 12): one row per curated photo, with a
// thumbnail and its place on the page, offering the other licensed photos
// for the same kind of business, no photo, or the person's own photo.
const SLOT_LABELS = { hero: "Main photo" };
const slotLabel = (slot) =>
  SLOT_LABELS[slot] ?? (/^product-(\d)$/.test(slot) ? "Product photo " + slot.slice(8) : "Photo");
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
let photoUndo = null; // { before, after } for one-step undo (LW121 Muse P2-5)
let photoFocus = ""; // control to refocus after the list re-renders (P2-3)
function applyPhotoChange(next, message, focusId) {
  photoUndo = { before: html, after: next };
  html = next;
  photoFocus = focusId;
  render();
  status(message);
}
function renderPhotoSwap() {
  const photos = listCuratedPhotos(html);
  $("photoSwap").hidden = !photos.length && !(photoUndo && photoUndo.after === html);
  $("photoUndo").disabled = busy || !(photoUndo && photoUndo.after === html);
  const items = photos.map((photo) => {
    const item = document.createElement("li");
    const id = "photoSwap" + photo.position;
    const thumb = document.createElement("img");
    thumb.className = "photo-thumb";
    thumb.alt = "";
    thumb.src = photo.src;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = slotLabel(photo.slot);
    const select = document.createElement("select");
    select.id = id;
    for (const [value, text] of [
      [photo.id, sentence(photo.title)],
      ...photo.alternatives.map((a) => [a.id, sentence(a.title)]),
      ["", "No photo"],
    ]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = photo.id;
    select.disabled = busy;
    select.onchange = () => {
      if (busy || select.value === photo.id) return;
      const out = swapCuratedPhoto(html, photo.position, select.value || null);
      if (!out.ok) {
        select.value = photo.id;
        return status(SWAP_MESSAGES[out.reason] ?? "That photo change didn't work.");
      }
      applyPhotoChange(
        out.html,
        select.value
          ? "Photo swapped. Review before publishing."
          : "Photo removed. Use Undo to bring it back.",
        select.value ? id : "photoUndo",
      );
    };
    // Replace this photo with the person's own, embedded locally. Needs a
    // description (alt text) and the rights confirmation (P2-4, P2-5).
    const altId = id + "Alt";
    const altLabel = document.createElement("label");
    altLabel.htmlFor = altId;
    altLabel.textContent = "Describe your photo (for screen readers)";
    const alt = document.createElement("input");
    alt.id = altId;
    alt.maxLength = 120;
    alt.placeholder = "For example: our front counter";
    alt.disabled = busy;
    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/jpeg,image/png,image/webp";
    file.id = id + "Upload";
    file.hidden = true;
    const upload = document.createElement("button");
    upload.type = "button";
    upload.id = id + "UploadButton";
    upload.className = "photo-upload";
    upload.textContent = "Use my own photo";
    upload.setAttribute("aria-label", "Use my own photo for " + slotLabel(photo.slot));
    upload.disabled = busy;
    upload.onclick = () => {
      if (!alt.value.trim()) {
        alt.focus();
        return status("Describe your photo first, so screen readers can announce it.");
      }
      if (!$("photoRights").checked) {
        $("photoRights").focus();
        return status("Confirm you have the right to use photos you upload.");
      }
      file.click();
    };
    file.onchange = async () => {
      const chosen = file.files[0];
      if (!chosen || busy) return;
      setBusy(true);
      let next = null;
      try {
        const image = await compressUpload(chosen);
        const out = replaceWithUpload(html, photo.position, image.src, {
          alt: alt.value.trim(),
          width: image.width,
          height: image.height,
        });
        if (!out.ok) throw Error(SWAP_MESSAGES[out.reason] ?? "That photo change didn't work.");
        next = out.html;
      } catch (e) {
        status(e.message);
        photoFocus = upload.id;
      } finally {
        file.value = "";
        setBusy(false);
      }
      if (next)
        applyPhotoChange(
          next,
          "Your photo replaced the " +
            slotLabel(photo.slot).toLowerCase() +
            ". It's embedded in the page, not uploaded anywhere. Use Undo to switch back.",
          "photoUndo",
        );
      else render();
    };
    item.append(thumb, label, select, altLabel, alt, upload, file);
    return item;
  });
  $("photoList").replaceChildren(...items);
  if (photoFocus) {
    const target = $(photoFocus);
    photoFocus = "";
    if (target && !target.disabled) target.focus();
  }
}
$("photoUndo").onclick = () => {
  if (busy || !photoUndo || photoUndo.after !== html) return;
  html = photoUndo.before;
  photoUndo = null;
  photoFocus = "photoSwap0";
  render();
  status("Photo change undone.");
};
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
  for (const control of $("photoSwap").querySelectorAll("select, button, input"))
    control.disabled = v;
  if (!v) $("photoUndo").disabled = !(photoUndo && photoUndo.after === html);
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
      },
      activity,
    );
    html = data.html;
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
// Compresses an uploaded image in the browser (nothing is sent anywhere):
// JPEG, PNG or WebP under 8 MB, scaled to at most 1000 px, WebP at 0.72.
async function compressUpload(file) {
  if (
    !file ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 8000000
  )
    throw Error("Choose a JPEG, PNG or WebP under 8 MB.");
  // Honour the camera's EXIF orientation, and refuse images too large to
  // decode safely on a phone (LW121 Muse P3).
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  if (bitmap.width * bitmap.height > 40000000) {
    bitmap.close();
    throw Error("That image is too large to process. Choose one under 40 megapixels.");
  }
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const src = canvas.toDataURL("image/webp", 0.72);
  if (!/^data:image\/(?:webp|png|jpeg);base64,/.test(src)) throw Error("Image conversion failed.");
  return { src, width: canvas.width, height: canvas.height };
}
$("imageUpload").onchange = async () => {
  const file = $("imageUpload").files[0];
  if (!file) return;
  setBusy(true);
  try {
    const { src } = await compressUpload(file);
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
