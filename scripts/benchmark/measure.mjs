// In-page quality measurements for the offline audit harness.
// The pure helpers (luminance, contrast, color parsing, large-text test)
// are exported for Node unit tests. The in-page collector is built from the
// same helpers' source so the browser runs exactly the tested math; see
// MEASURE_SOURCE. The collector returns bounded numeric findings only — no
// text content, attribute values or raw DOM.
/* global window, document, NodeFilter, getComputedStyle */
export function parseColor(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const digits =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((c) => c + c)
            .join("")
        : hex[1];
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgb = text.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(",").map((part) => Number(part.trim()));
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  return null;
}

export function relativeLuminance(r, g, b) {
  const channel = (c) => {
    const s = Math.max(0, Math.min(255, c)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(lighter, darker) {
  return (lighter + 0.05) / (darker + 0.05);
}

export function isLargeText(fontSizePx, fontWeight) {
  if (fontSizePx >= 24) return true;
  return fontSizePx >= 18.66 && Number(fontWeight) >= 700;
}

// Approximation of the accessible-name computation (aria-label,
// aria-labelledby, associated <label>, text content, title, placeholder).
// Full accname computation is a browser feature; anything this approximation
// cannot name is counted as unnamed and the check fails closed.
export function accessibleNameOf(el) {
  const labelledBy = el.getAttribute?.("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => el.ownerDocument?.getElementById(id)?.textContent?.trim() ?? "")
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }
  const label = el.getAttribute?.("aria-label");
  if (label?.trim()) return label.trim();
  if (el.tagName === "INPUT" && el.ownerDocument) {
    const doc = el.ownerDocument;
    if (el.id) {
      const forLabel = doc.querySelector(`label[for="${el.id}"]`);
      if (forLabel?.textContent?.trim()) return forLabel.textContent.trim();
    }
    const wrapping = el.closest?.("label");
    if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
    if (el.type === "submit" || el.type === "button") return el.value?.trim() ?? "";
  }
  const text = el.textContent?.trim();
  if (text) return text;
  const title = el.getAttribute?.("title");
  if (title?.trim()) return title.trim();
  const placeholder = el.getAttribute?.("placeholder");
  if (placeholder?.trim()) return placeholder.trim();
  return "";
}

// The in-page collector. It must be self-contained apart from the pure
// helpers above and the DOM; it runs via CDP Runtime.evaluate in the
// audited document, where document scripts are prohibited by the product
// CSP (the collector is harness instrumentation, not document code).
export function collectMeasurements() {
  const viewportWidth = window.innerWidth;
  const docEl = document.documentElement;
  const overflow = {
    documentWidth: docEl.scrollWidth,
    viewportWidth,
    wideElements: 0,
  };
  const all = docEl.querySelectorAll("*");
  for (const el of all) {
    if (el.getBoundingClientRect().right > viewportWidth + 2) overflow.wideElements += 1;
  }
  overflow.status =
    docEl.scrollWidth <= viewportWidth + 2 && overflow.wideElements === 0 ? "pass" : "fail";

  const images = { total: 0, broken: 0, missingAlt: 0, emptyAlt: 0 };
  for (const img of document.images) {
    images.total += 1;
    if (!img.complete || img.naturalWidth === 0) images.broken += 1;
    if (!img.hasAttribute("alt")) images.missingAlt += 1;
    else if (img.getAttribute("alt") === "") images.emptyAlt += 1;
  }
  images.status = images.broken === 0 && images.missingAlt === 0 ? "pass" : "fail";

  const controls = document.querySelectorAll(
    "button, a[href], input, select, textarea, [role='button']",
  );
  const names = { total: controls.length, unnamed: 0 };
  for (const el of controls) {
    if (!accessibleNameOf(el)) names.unnamed += 1;
  }
  names.status = names.unnamed === 0 ? "pass" : "fail";

  const h1 = { count: document.querySelectorAll("h1").length };
  h1.status = h1.count === 1 ? "pass" : "fail";

  const contrast = { checked: 0, pass: 0, fail: 0, unknown: 0, worstRatio: null };
  const walker = document.createTreeWalker(docEl, NodeFilter.SHOW_TEXT);
  let node;
  let sampled = 0;
  const maxSamples = 300;
  while ((node = walker.nextNode()) && sampled < maxSamples) {
    if (!node.textContent || !node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (el.getClientRects().length === 0 && style.position !== "fixed") continue;
    sampled += 1;
    const fg = parseColor(style.color);
    if (!fg || fg.a < 1) {
      contrast.unknown += 1;
      continue;
    }
    let bg = null;
    let complex = false;
    let current = el;
    while (current && current !== docEl.parentNode) {
      const s = getComputedStyle(current);
      if (s.backgroundImage && s.backgroundImage !== "none") {
        complex = true;
        break;
      }
      const c = parseColor(s.backgroundColor);
      if (c && c.a > 0) {
        bg = c.a < 1 ? null : c;
        if (c.a < 1) complex = true;
        break;
      }
      current = current.parentElement;
    }
    if (complex || !bg) {
      contrast.unknown += 1;
      continue;
    }
    const ratio = contrastRatio(
      Math.max(relativeLuminance(fg.r, fg.g, fg.b), relativeLuminance(bg.r, bg.g, bg.b)),
      Math.min(relativeLuminance(fg.r, fg.g, fg.b), relativeLuminance(bg.r, bg.g, bg.b)),
    );
    const required = isLargeText(parseFloat(style.fontSize), style.fontWeight) ? 3 : 4.5;
    contrast.checked += 1;
    if (contrast.worstRatio === null || ratio < contrast.worstRatio) contrast.worstRatio = ratio;
    if (ratio >= required) contrast.pass += 1;
    else contrast.fail += 1;
  }
  contrast.worstRatio =
    contrast.worstRatio === null ? null : Math.round(contrast.worstRatio * 100) / 100;
  contrast.status = contrast.fail > 0 ? "fail" : contrast.unknown > 0 ? "unknown" : "pass";

  const targets = { total: 0, tooSmall: 0, manual: 0 };
  for (const el of controls) {
    if (el.getClientRects().length === 0) continue;
    const rect = el.getBoundingClientRect();
    targets.total += 1;
    if (rect.width < 24 || rect.height < 24) {
      // Inline text links are a WCAG target-size exception; flag for manual
      // review instead of failing.
      if (el.tagName === "A" && getComputedStyle(el).display === "inline") targets.manual += 1;
      else targets.tooSmall += 1;
    }
  }
  targets.status = targets.tooSmall > 0 ? "fail" : targets.manual > 0 ? "unknown" : "pass";

  return { overflow, images, names, h1, contrast, targets, sampledTextNodes: sampled };
}

// Source for CDP Runtime.evaluate: the pure helpers plus the collector,
// wrapped so the browser runs exactly the tested math.
export const MEASURE_SOURCE = `(${[
  parseColor.toString(),
  relativeLuminance.toString(),
  contrastRatio.toString(),
  isLargeText.toString(),
  accessibleNameOf.toString(),
  collectMeasurements.toString(),
].join("\n")}\nreturn collectMeasurements();\n})()`;
