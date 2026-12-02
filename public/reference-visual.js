// Real layout measurement of a restricted, inert static projection.
const hex = (value) => {
  const m = value?.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!m || m[4] === "0") return null;
  return (
    "#" +
    m
      .slice(1, 4)
      .map((x) => Math.min(255, Number(x)).toString(16).padStart(2, "0"))
      .join("")
  );
};
const fontKind = (s) => {
  const first = s.split(",")[0];
  return /monospace|courier/i.test(first)
    ? "monospace"
    : /sans-serif|arial|helvetica|system-ui|inter/i.test(first)
      ? "sans-serif"
      : /serif|georgia|times/i.test(first)
        ? "serif"
        : null;
};
export function measureReference(doc, win, width, height) {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && win.getComputedStyle(el).visibility !== "hidden";
  };
  const body = doc.body;
  const elements = [
    ...doc.querySelectorAll(
      "header,nav,main,section,article,aside,footer,figure,div,p,h1,h2,button,a,img",
    ),
  ]
    .slice(0, 250)
    .filter(visible);
  const heading = [...doc.querySelectorAll("h1,h2")].find(visible);
  const hero = heading?.closest("section,header,main") ?? doc.querySelector("main,section") ?? body;
  const bs = win.getComputedStyle(body),
    hs = win.getComputedStyle(heading ?? body),
    ls = win.getComputedStyle(hero);
  const palette = (key) => {
    const counts = new Map();
    for (const el of [body, ...elements]) {
      const c = hex(win.getComputedStyle(el)[key]);
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map((x) => x[0]);
  };
  const media = elements
    .filter((x) => x.tagName === "IMG")
    .reduce((n, el) => {
      const r = el.getBoundingClientRect();
      return (
        n +
        Math.max(0, Math.min(width, r.right) - Math.max(0, r.left)) *
          Math.max(0, Math.min(height, r.bottom) - Math.max(0, r.top))
      );
    }, 0);
  return {
    headingPx: parseFloat(hs.fontSize),
    bodyPx: parseFloat(bs.fontSize),
    headingWeight: parseInt(hs.fontWeight, 10),
    font: fontKind(hs.fontFamily),
    layout: ls.display.includes("grid") ? "grid" : ls.display.includes("flex") ? "flex" : "block",
    alignment: ["center", "right"].includes(hs.textAlign) ? hs.textAlign : "left",
    background: palette("backgroundColor"),
    foreground: palette("color"),
    spacingPx: parseFloat(ls.paddingTop) || 0,
    heroWidthPct: Math.min(100, (hero.getBoundingClientRect().width / width) * 100),
    imageCoveragePct: Math.min(100, (media / (width * height)) * 100),
    sections: elements
      .filter((x) =>
        ["HEADER", "NAV", "MAIN", "SECTION", "ARTICLE", "ASIDE", "FOOTER", "FIGURE"].includes(
          x.tagName,
        ),
      )
      .slice(0, 12)
      .map((x) => x.tagName.toLowerCase()),
  };
}
async function measureAt(snapshot, width, height) {
  const frame = document.createElement("iframe");
  // Same-origin is necessary to inspect this inert projection; scripts stay forbidden.
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("tabindex", "-1");
  frame.referrerPolicy = "no-referrer";
  frame.style.cssText =
    "position:fixed;left:-20000px;top:0;width:" +
    width +
    "px;height:" +
    height +
    "px;opacity:0;pointer-events:none;border:0";
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Visual measurement timed out")), 2000);
      frame.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      frame.srcdoc = snapshot;
      document.body.append(frame);
    });
    if (!frame.contentDocument?.body || frame.contentWindow.location.href !== "about:srcdoc")
      throw Error("Unexpected reference frame");
    return measureReference(frame.contentDocument, frame.contentWindow, width, height);
  } finally {
    frame.remove();
  }
}
export async function analyzeProjection(snapshot) {
  if (typeof snapshot !== "string" || snapshot.length > 350000) return null;
  try {
    return {
      method: "static-browser-projection",
      desktop: await measureAt(snapshot, 1440, 900),
      mobile: await measureAt(snapshot, 390, 844),
    };
  } catch {
    return null;
  }
}
