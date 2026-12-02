// Inert structural projection, not an execution environment for reference sites.
const TAGS = new Set(
  "html head body main header nav footer section article aside div span p h1 h2 h3 h4 h5 h6 ul ol li a button figure figcaption img picture table thead tbody tr td th strong em small br hr blockquote label input select option textarea".split(
    " ",
  ),
);
const ATTRS = new Set(["class", "id", "style", "width", "height", "role", "hidden", "aria-hidden"]);
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'; font-src 'none'; frame-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const cleanCss = (css) =>
  css
    .replace(/@import[^;]*;?/gi, "")
    .replace(/url\([^)]*\)/gi, "none")
    .replace(/</g, "\\3c ");
export async function projectReference(html, externalCss, Rewriter) {
  if (typeof Rewriter !== "function") return null;
  const rewriter = new Rewriter().on("*", {
    element(el) {
      if (!TAGS.has(el.tagName)) {
        el.remove();
        return;
      }
      for (const [name, value] of [...el.attributes]) {
        if (!ATTRS.has(name) || value.length > 2048) el.removeAttribute(name);
        else if (name === "style") el.setAttribute(name, cleanCss(value));
      }
      if (el.tagName === "img") {
        el.setAttribute(
          "src",
          "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22640%22%20height%3D%22400%22%3E%3Crect%20width%3D%22640%22%20height%3D%22400%22%20fill%3D%22%23d2d2d2%22%2F%3E%3C%2Fsvg%3E",
        );
      }
    },
  });
  const inline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)]
    .map((m) => m[1])
    .join("\n")
    .slice(0, 50000);
  const cleaned = await rewriter
    .transform(new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }))
    .text();
  if (cleaned.length > 180000) return null;
  const head =
    '<meta http-equiv="Content-Security-Policy" content="' +
    POLICY +
    '"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    cleanCss(inline + "\n" + externalCss.slice(0, 100000)) +
    "</style>";
  const bodyTag = cleaned.match(/<body\b[^>]*>/i)?.[0] ?? "<body>";
  return (
    "<!doctype html><html><head>" +
    head +
    "</head>" +
    bodyTag +
    cleaned.replace(/<!doctype[^>]*>|<\/?(?:html|head|body)\b[^>]*>/gi, "") +
    "</body></html>"
  );
}
const finite = (v, min, max) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : null;
const colors = (v) =>
  Array.isArray(v)
    ? [
        ...new Set(
          v
            .filter((x) => typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x))
            .map((x) => x.toLowerCase()),
        ),
      ].slice(0, 6)
    : [];
const enums = (value, allowed) => (allowed.includes(value) ? value : null);
export function safeVisual(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const viewport = (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const sections = Array.isArray(v.sections)
      ? v.sections
          .filter((x) =>
            ["header", "nav", "main", "section", "article", "aside", "footer", "figure"].includes(
              x,
            ),
          )
          .slice(0, 12)
      : [];
    return {
      headingPx: finite(v.headingPx, 8, 200),
      bodyPx: finite(v.bodyPx, 8, 80),
      headingWeight: finite(v.headingWeight, 100, 900),
      font: enums(v.font, ["serif", "sans-serif", "monospace"]),
      layout: enums(v.layout, ["grid", "flex", "block"]),
      alignment: enums(v.alignment, ["left", "center", "right"]),
      background: colors(v.background),
      foreground: colors(v.foreground),
      spacingPx: finite(v.spacingPx, 0, 300),
      heroWidthPct: finite(v.heroWidthPct, 0, 100),
      imageCoveragePct: finite(v.imageCoveragePct, 0, 100),
      sections,
    };
  };
  const desktop = viewport(value.desktop),
    mobile = viewport(value.mobile);
  return desktop && mobile && desktop.bodyPx !== null && mobile.bodyPx !== null
    ? { method: "static-browser-projection", desktop, mobile }
    : null;
}
