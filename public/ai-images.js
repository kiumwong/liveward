// AI-generated images for issue #43 (second slice): photographs generated
// by Cloudflare Workers AI (FLUX.2 klein) for data-slot images no licensed
// photograph covers. This is an additional mode, not a replacement for the
// curated path: a slot is filled by a licensed photo first, by an
// AI-generated image second, by an illustration third, and is omitted only
// if none of those applies. An AI image is always labeled as AI-generated,
// never presented as a real photograph.
//
// The provider is Workers AI via the existing `AI` binding — no new
// credentials, no new account, no external egress. Cost is neurons from
// the same 10,000/day free pool as text generation (official Cloudflare
// pricing page, updated 2026-11-18); each image is reserved atomically
// before dispatch, so images can never push the account over budget.
//
// The binding constraint is byte size, not cost: the Worker has no image
// transcoder (Workers Free allows 10ms CPU per request; Cloudflare Images
// transformations are paid), so a generated image cannot be shrunk. The
// slice therefore requests a small image (512x512 JPEG) and embeds it
// only when the exact bytes fit the 160,000-char document cap (same
// preflight pattern as the curated photos). FLUX-1-schnell always
// generates 1024x1024, which essentially never fits, so klein at 512px
// is the primary. If klein is unavailable the slot falls through to
// illustration — the build still succeeds.
//
// Rules the code enforces:
// - An image is generated only for a data-slot tag still unfilled after
//   the curated step, and only when the remaining document budget is
//   at least AI_IMAGE_MIN_BUDGET_CHARS (so neurons are not spent on an
//   image that cannot fit).
// - Each image's neurons are reserved atomically before dispatch. A
//   failed reservation skips AI for that slot (no image call, no spend).
// - The image bytes are sniffed (JPEG/PNG magic) and the exact data-URI
//   length is measured. Only an image that fits the remaining cap is
//   embedded; anything else is recorded as unavailable with reason
//   "document size budget" and the slot falls through to illustration.
// - A generation failure (model unavailable, timeout, bad bytes, empty
//   image) is recorded as "generation failed" and the slot falls
//   through to illustration. The build never fails because an image did.
// - Every embedded AI image carries data-ai-image (the model id) and
//   is listed in a separate AI footer. It is never conflated with a
//   licensed photograph.
// - Already-embedded AI images are recognized (by data-ai-image + data
//   URI) and kept on re-run; the resolver never re-generates them.
import { CURATED_SAFETY_CHARS, MAX_DOCUMENT_CHARS } from "./curated-photos.js";

// FLUX.2 klein-4b: 5.37 neurons per input 512x512 tile + 26.05 per
// output 512x512 tile (official pricing page). A 512x512 image is one
// tile: 31.42 neurons. The bound below is the ceiling, so the
// reservation is conservative.
export const AI_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
export const AI_IMAGE_MODEL_LABEL = "FLUX.2 klein-4b";
export const AI_IMAGE_WIDTH = 512;
export const AI_IMAGE_HEIGHT = 512;
export const AI_IMAGE_STEPS = 4;
export const AI_IMAGE_NEURONS = 32;
export const AI_IMAGE_MAX_PER_BUILD = 4;
// Below this remaining budget, do not spend neurons on an image that
// cannot usefully fit.
export const AI_IMAGE_MIN_BUDGET_CHARS = 20000;
export const AI_IMAGE_ATTRIBUTE = "data-ai-image";
export const AI_IMAGE_FOOTER_ATTRIBUTE = "data-liveward-ai-images";

// Slot fill priority (hero first), mirroring the curated slot order.
const SLOT_PRIORITY = { hero: 0, "product-1": 1, "product-2": 2, "product-3": 3 };

function isBase64(value) {
  return typeof value === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function decodeBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes) {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// Sniff the image format from magic bytes. JPEG: FF D8 FF. PNG: 89 50
// 4E 47. WebP: RIFF....WEBP. Returns the MIME subtype or null.
export function sniffImageFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "webp";
  return null;
}

// Normalize whatever the image binding returns into a base64 string.
// FLUX models return { image: "<base64>" }; the SD family returns a
// ReadableStream of bytes. Anything else is a generation failure.
export async function normalizeImageResult(result) {
  if (result && typeof result.image === "string" && isBase64(result.image)) {
    return result.image;
  }
  const bytes =
    result instanceof Uint8Array
      ? result
      : result instanceof ArrayBuffer
        ? new Uint8Array(result)
        : result && typeof result.getReader === "function"
          ? await readStream(result)
          : null;
  if (!bytes || !bytes.length) return null;
  return encodeBase64(bytes);
}

async function readStream(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Build the image prompt from a slot's declared subject + alt + the
// document topic. Pure string composition (no model call), deterministic,
// capped at 500 chars. "No text, no watermark" is baked into the
// positive prompt because the model takes no negative_prompt.
export function buildAiImagePrompt(subject, alt, topic) {
  const what = cleanText((subject ? subject + " " : "") + (alt ?? ""));
  const about = cleanText(topic);
  let prompt = "Photograph of " + (what || "website hero image");
  if (about) prompt += ", for " + about;
  prompt += ". Professional photography, natural light, no text, no watermark.";
  if (prompt.length > 500) {
    prompt = prompt.slice(0, 497).replace(/\s+\S*$/, "") + "...";
  }
  return prompt;
}

// The exact attribute string the resolver inserts for an image, and its
// length — the preflight cost. Width/height are always present so the
// layout never shifts; data-ai-image labels the image as AI-generated.
export function aiImageAttributes(base64, format, width, height, model = AI_IMAGE_MODEL) {
  return (
    ' src="data:image/' +
    format +
    ";base64," +
    base64 +
    '" width="' +
    width +
    '" height="' +
    height +
    '" ' +
    AI_IMAGE_ATTRIBUTE +
    '="' +
    model +
    '"'
  );
}

export function aiImagesFooter(used, model = AI_IMAGE_MODEL) {
  if (!used.length) return "";
  const slots = used.map((u) => u.slot).join(", ");
  return `<footer class="liveward-ai-images" ${AI_IMAGE_FOOTER_ATTRIBUTE} style="font:12px/1.5 system-ui,sans-serif;color:#6b7280;margin:16px 0 0;padding:12px 0 0;border-top:1px solid #e5e7eb">AI-generated images: ${slots} (generated with ${model}; AI-generated imagery, not photographs).</footer>`;
}

const attrValue = (tag, name) => {
  const match = tag.match(
    new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"),
  );
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : "";
};

function stripAttributes(tag, names) {
  let out = tag;
  for (const name of names) {
    out = out.replace(
      new RegExp("\\s+" + name + "\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", "gi"),
      "",
    );
  }
  return out;
}

const isEmbeddedDataUri = (value) =>
  /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value);

function stripAiFooter(html) {
  return html.replace(
    new RegExp(`<footer\\b[^>]*${AI_IMAGE_FOOTER_ATTRIBUTE}[^>]*>[\\s\\S]*?<\\/footer\\s*>`, "gi"),
    "",
  );
}

function appendAiFooter(html, footer) {
  if (!footer) return html;
  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, footer + "</body>");
  if (/<\/html\s*>/i.test(html)) return html.replace(/<\/html\s*>/i, footer + "</html>");
  return html + footer;
}

function documentTopic(html) {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (title) return cleanText(title[1]);
  const heading = html.match(/<h1[^>]*>([\s\S]*?)<\/h1\s*>/i);
  if (heading) return cleanText(heading[1]);
  return "";
}

// Resolve still-unfilled data-slot images to AI-generated photographs.
// The input is the document AFTER the curated step (repairDocument with
// deferSlotImages): curated slots are already filled or recorded, and
// the remaining data-slot tags are unfilled. This function:
// - keeps already-embedded AI images (never re-generates them),
// - reserves neurons atomically per image, then generates in parallel,
// - embeds an image only when its exact bytes fit the remaining cap,
// - records every slot it could not fill with a reason, and leaves the
//   tag in place for the illustration fallback (a later repairDocument
//   pass without deferSlotImages converts it).
// runImage(modelId, input) is the image binding call; reserveNeurons(n)
// reserves n neurons and resolves true when the reservation held.
// Returns { html, used, unavailable }.
export async function resolveAiImages(
  input,
  { runImage, reserveNeurons, model = AI_IMAGE_MODEL, topic } = {},
) {
  const used = [];
  const unavailable = [];
  if (typeof input !== "string" || !input) return { html: input, used, unavailable };
  if (typeof runImage !== "function" || typeof reserveNeurons !== "function") {
    return { html: input, used, unavailable };
  }
  let html = stripAiFooter(input);
  const topicText = topic ?? documentTopic(html);
  const found = [];
  const alreadyUsed = [];
  const tagPattern = /<img\b[^>]*>/gi;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const tag = match[0];
    const slot = attrValue(tag, "data-slot");
    if (!slot) continue;
    const src = attrValue(tag, "src");
    const aiModel = attrValue(tag, AI_IMAGE_ATTRIBUTE);
    if (src && isEmbeddedDataUri(src) && aiModel) {
      alreadyUsed.push({ slot, model: aiModel });
      used.push({ slot, model: aiModel });
      continue;
    }
    if (src && isEmbeddedDataUri(src)) continue;
    const subject = attrValue(tag, "data-subject");
    const alt = attrValue(tag, "alt");
    found.push({ tag, index: match.index, slot, subject, alt });
  }
  if (!found.length) {
    html = appendAiFooter(html, aiImagesFooter(alreadyUsed, model));
    return { html, used, unavailable };
  }
  found.sort((a, b) => (SLOT_PRIORITY[a.slot] ?? 99) - (SLOT_PRIORITY[b.slot] ?? 99));
  const candidates = found.slice(0, AI_IMAGE_MAX_PER_BUILD);
  for (const extra of found.slice(AI_IMAGE_MAX_PER_BUILD)) {
    unavailable.push({ slot: extra.slot, reason: "image limit" });
  }
  // The footer reserve is the AI footer for every candidate slot (the
  // maximum); the real footer, for the images actually used, can only
  // be shorter, so the budget below is conservative. Already-embedded
  // images are already in the document, so their bytes are counted.
  const footerReserve = aiImagesFooter(
    [...alreadyUsed, ...candidates.map((c) => ({ slot: c.slot }))],
    model,
  ).length;
  let budget = MAX_DOCUMENT_CHARS - html.length - footerReserve - CURATED_SAFETY_CHARS;
  // Generate in parallel; each image is reserved before dispatch, and a
  // slot whose budget is already too small is skipped without spending.
  const generated = await Promise.all(
    candidates.map(async (candidate) => {
      if (budget < AI_IMAGE_MIN_BUDGET_CHARS) {
        return { candidate, reason: "document size budget" };
      }
      let reserved = false;
      try {
        reserved = await reserveNeurons(AI_IMAGE_NEURONS);
      } catch {
        reserved = false;
      }
      if (!reserved) return { candidate, reason: "quota" };
      const prompt = buildAiImagePrompt(candidate.subject, candidate.alt, topicText);
      let base64 = null;
      try {
        const result = await runImage(model, {
          prompt,
          width: AI_IMAGE_WIDTH,
          height: AI_IMAGE_HEIGHT,
          steps: AI_IMAGE_STEPS,
        });
        base64 = await normalizeImageResult(result);
      } catch {
        base64 = null;
      }
      if (!base64) return { candidate, reason: "generation failed" };
      let format = null;
      try {
        format = sniffImageFormat(decodeBase64(base64));
      } catch {
        format = null;
      }
      if (!format) return { candidate, reason: "generation failed" };
      return { candidate, base64, format };
    }),
  );
  // Embed in priority order while each image fits the remaining budget.
  const edits = [];
  for (const item of generated) {
    if (item.reason) {
      unavailable.push({ slot: item.candidate.slot, reason: item.reason });
      continue;
    }
    const cost = aiImageAttributes(
      item.base64,
      item.format,
      AI_IMAGE_WIDTH,
      AI_IMAGE_HEIGHT,
      model,
    ).length;
    if (cost > budget) {
      unavailable.push({ slot: item.candidate.slot, reason: "document size budget" });
      continue;
    }
    budget -= cost;
    used.push({ slot: item.candidate.slot, model });
    const cleaned = stripAttributes(item.candidate.tag, ["srcset", "src", "width", "height"]);
    const replacement = cleaned.replace(
      /\s*\/?>$/,
      aiImageAttributes(item.base64, item.format, AI_IMAGE_WIDTH, AI_IMAGE_HEIGHT, model) + ">",
    );
    edits.push({
      index: item.candidate.index,
      length: item.candidate.tag.length,
      replacement,
    });
  }
  edits.sort((a, b) => b.index - a.index);
  for (const edit of edits) {
    html = html.slice(0, edit.index) + edit.replacement + html.slice(edit.index + edit.length);
  }
  html = appendAiFooter(html, aiImagesFooter(used, model));
  return { html, used, unavailable };
}

// Replace AI image data URIs with their slot markers, so a refine
// request stays under the 48,000-char refinement input cap and the
// Worker re-generates the images after the refine. Only the AI src and
// the dimensions the resolver derived from it are removed; every other
// attribute (class, id, style, loading, data-slot, data-subject, alt,
// data-ai-image) stays exactly as emitted, so the slot re-resolves to
// a fresh AI image after the refine. Curated photos are left alone.
// Returns { html, stripped }.
export function stripAiImages(input) {
  const stripped = [];
  if (typeof input !== "string" || !input) return { html: input, stripped };
  let html = stripAiFooter(input);
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    if (!attrValue(tag, AI_IMAGE_ATTRIBUTE)) return tag;
    const src = attrValue(tag, "src");
    if (!src || !isEmbeddedDataUri(src)) return tag;
    stripped.push({ slot: attrValue(tag, "data-slot"), model: attrValue(tag, AI_IMAGE_ATTRIBUTE) });
    return stripAttributes(tag, ["src", "width", "height"]);
  });
  return { html, stripped };
}
