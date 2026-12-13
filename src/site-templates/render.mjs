// Renders model-written site content (validated by content.mjs) into a
// complete standalone HTML document using a hand-designed template. All text
// is escaped here; the output obeys CONTENT_CSP (inline styles, data: images
// and data: fonts only). Photo slots resolve to curated licensed photos where
// the industry matches; the rest keep the template's designed placeholder.
import { resolveCuratedPhotos } from "../../public/curated-photos.js";
import { TEMPLATES, PLACEHOLDERS } from "./templates.mjs";
import { FONT_DATA } from "./fonts-data.mjs";

function fontFace(f) {
  return `@font-face{font-family:Display;src:url(data:font/woff2;base64,${FONT_DATA[f.key]}) format("woff2");font-weight:${f.weight};font-style:${f.style};font-display:swap}`;
}

const esc = (s = "") =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
// *phrase* -> <em>phrase</em> after escaping (one accent phrase per heading).
const rich = (s = "") =>
  esc(s)
    .replace(/\*([^*]{1,80})\*/, "<em>$1</em>")
    .replace(/\*/g, "");
const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "section";

const BASE = `
*,*::before,*::after{box-sizing:border-box}html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
img{display:block;max-width:100%}a{color:inherit}p{margin:0}
.wrap{width:min(1200px,100% - 56px);margin-inline:auto}
h1,h2,h3{font-family:var(--display);font-weight:var(--display-weight);letter-spacing:var(--display-track);line-height:1.04;margin:0;text-wrap:balance}
h1{font-size:clamp(2.7rem,6.2vw,5.6rem)}
h2{font-size:clamp(2.1rem,3.8vw,3.4rem)}
h3{font-size:1.3rem;line-height:1.2}
.eyebrow{font-size:.76rem;font-weight:600;letter-spacing:.16em;text-transform:uppercase;color:var(--accent)}
.lede{font-size:clamp(1.06rem,1.35vw,1.24rem);color:var(--muted);max-width:40ch;text-wrap:pretty}
.muted{color:var(--muted)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.5em;padding:.95em 1.55em;border-radius:var(--radius);background:var(--accent);color:var(--accent-ink);font-weight:600;text-decoration:none;font-size:.95rem;border:1.5px solid var(--accent);white-space:nowrap}
.btn.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
.actions{display:flex;flex-wrap:wrap;gap:12px}
/* top bar + nav */
.topbar{display:none;background:var(--deep);color:var(--deep-ink);font-size:.82rem}
.topbar .wrap{display:flex;justify-content:space-between;gap:16px;padding:9px 0}
.topbar b{color:var(--accent)}
.nav{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 90%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.nav .wrap{display:flex;align-items:center;justify-content:space-between;height:76px;gap:24px}
.brand{font-family:var(--display);font-weight:var(--display-weight);font-size:1.45rem;letter-spacing:var(--display-track);text-decoration:none;line-height:1}
.nav ul{display:flex;gap:30px;list-style:none;margin:0;padding:0;font-size:.92rem;color:var(--muted)}
.nav ul a{text-decoration:none}.nav ul a:hover{color:var(--ink)}
.nav .btn{padding:.7em 1.2em;font-size:.88rem}
/* media + placeholders */
.media{position:relative;overflow:hidden;border-radius:var(--card);background:var(--ph)}
.media img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.media figcaption{position:absolute;left:18px;bottom:14px;right:18px;font-size:.78rem;letter-spacing:.04em;color:var(--ph-ink);opacity:.8;font-style:italic}
.media.has-photo figcaption{display:none}
/* hero base */
.hero{padding:clamp(48px,8vw,112px) 0 clamp(56px,8vw,104px);position:relative}
.hero__grid{display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(36px,5vw,80px);align-items:center}
.hero__copy{display:grid;gap:26px;justify-items:start;align-content:center}
.hero__media{aspect-ratio:4/5}
.proof{display:flex;flex-wrap:wrap;gap:24px 44px;padding-top:22px;border-top:1px solid var(--line);width:100%}
.proof div{font-size:.86rem;color:var(--muted);line-height:1.35}
.proof b{display:block;font-family:var(--display);font-weight:var(--display-weight);letter-spacing:var(--display-track);color:var(--ink);font-size:1.55rem;margin-bottom:4px}
.badge{position:absolute;left:18px;right:18px;bottom:18px;padding:14px 18px;border-radius:calc(var(--card) * .6 + 4px);background:color-mix(in srgb,var(--surface) 94%,transparent);color:var(--ink);font-size:.88rem;line-height:1.4;backdrop-filter:blur(6px);box-shadow:0 10px 30px -12px rgba(0,0,0,.35)}
.badge b{display:block;font-family:var(--display);font-weight:var(--display-weight);font-size:1.12rem;margin-bottom:2px}
.media.has-badge figcaption{display:none}
/* hero: split-reverse */
.hero--split-reverse .hero__grid{grid-template-columns:.9fr 1.1fr}
.hero--split-reverse .hero__media{order:-1}
/* hero: centered */
.hero--centered .hero__grid{grid-template-columns:1fr;text-align:center}
.hero--centered .hero__copy{justify-items:center}
.hero--centered .lede{max-width:48ch}
.hero--centered .proof{justify-content:center;border:0;padding-top:4px}
.hero--centered .hero__media{aspect-ratio:21/8;width:100%;margin-top:12px}
/* hero: poster (full-bleed) */
.hero--poster{padding:0;min-height:min(92vh,860px);display:grid;align-items:end;color:var(--ink)}
.hero--poster .hero__media{position:absolute;inset:0;aspect-ratio:auto;border-radius:0}
.hero--poster .hero__media::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,color-mix(in srgb,var(--bg) 35%,transparent) 0%,color-mix(in srgb,var(--bg) 10%,transparent) 35%,color-mix(in srgb,var(--bg) 92%,transparent) 88%,var(--bg))}
.hero--poster .hero__media figcaption{top:110px;bottom:auto;right:28px;left:auto;text-align:right}
.hero--poster .hero__grid{position:relative;grid-template-columns:1fr;padding:180px 0 clamp(56px,7vw,96px)}
.hero--poster .hero__copy{max-width:920px}
.hero--poster .proof{border-color:color-mix(in srgb,var(--ink) 22%,transparent)}
.hero--poster .badge{display:none}
/* hero: arch */
.hero--arch .hero__mediawrap{position:relative;padding:0 0 48px 48px}
.hero--arch .hero__media2{position:absolute;left:0;bottom:0;width:38%;aspect-ratio:3/4;border-radius:999px 999px 18px 18px;border:6px solid var(--bg)}
/* hero: editorial */
.hero--editorial .hero__grid{grid-template-columns:1fr;gap:44px}
.hero--editorial h1{font-size:clamp(2.9rem,7vw,6.4rem);max-width:15ch}
.hero--editorial .hero__copy{grid-template-columns:1.2fr 1fr;align-items:end;gap:40px 80px;justify-items:stretch}
.hero--editorial .hero__copy>.eyebrow,.hero--editorial .hero__copy>h1{grid-column:1/-1}
.hero--editorial .proof{border:0;padding:0;justify-content:flex-end;flex-wrap:nowrap}
.hero--editorial .proof div{border-left:1px solid var(--line);padding-left:20px}
.hero--editorial .hero__media{aspect-ratio:21/7}
.hero--editorial .stack{display:grid;gap:24px;justify-items:start}
/* hero: stacked */
.hero--stacked .hero__grid{grid-template-columns:1fr;gap:40px}
.hero--stacked .hero__copy{grid-template-columns:1fr auto;align-items:end;gap:28px 48px;justify-items:stretch}
.hero--stacked .hero__copy>.eyebrow,.hero--stacked .hero__copy>h1{grid-column:1/-1}
.hero--stacked .hero__media{aspect-ratio:16/7}
.hero--stacked .proof{grid-column:1/-1}
.hero--stacked .stack{display:grid;gap:24px;justify-items:start}
/* hero: masthead */
.hero--masthead .hero__grid{grid-template-columns:1fr;text-align:center;gap:48px}
.hero--masthead .hero__copy{justify-items:center}
.hero--masthead h1{font-size:clamp(3rem,7.6vw,7rem);max-width:16ch}
.hero--masthead .lede{max-width:52ch;font-size:1.2rem}
.hero--masthead .row{display:grid;grid-template-columns:1fr 1.6fr 1fr;gap:40px;align-items:stretch;text-align:left;border-top:1px solid var(--ink);padding-top:28px}
.hero--masthead .row .note{display:grid;gap:14px;align-content:start;font-size:.96rem}
.hero--masthead .row .note b{font-family:var(--display);font-weight:var(--display-weight);font-size:1.4rem;display:block}
.hero--masthead .hero__media{aspect-ratio:16/10}
.hero--masthead .proof{display:none}
/* hero: product mock */
.hero--product .hero__grid{grid-template-columns:1fr;text-align:center;gap:56px}
.hero--product .hero__copy{justify-items:center}
.hero--product .lede{max-width:52ch}
.hero--product .proof{justify-content:center;border:0;padding:0}
.mock{border-radius:18px;border:1px solid var(--line);background:#fff;box-shadow:0 40px 80px -40px rgba(20,20,60,.35),0 2px 6px rgba(0,0,0,.04);overflow:hidden;text-align:left;max-width:1040px;margin-inline:auto;width:100%}
.mock__bar{display:flex;gap:7px;padding:14px 16px;border-bottom:1px solid var(--line);background:var(--surface)}
.mock__bar i{width:11px;height:11px;border-radius:50%;background:var(--line)}
.mock__body{display:grid;grid-template-columns:200px 1fr;min-height:340px}
.mock__side{border-right:1px solid var(--line);padding:20px;display:grid;gap:12px;align-content:start}
.mock__side i{height:10px;border-radius:5px;background:var(--surface)}
.mock__side i:nth-child(2){background:color-mix(in srgb,var(--accent) 25%,#fff);width:80%}
.mock__main{padding:24px;display:grid;grid-template-columns:repeat(3,1fr);gap:16px;align-content:start}
.mock__main .k{border:1px solid var(--line);border-radius:12px;padding:16px;display:grid;gap:6px}
.mock__main .k span{font-size:.74rem;color:var(--muted)}
.mock__main .k b{font-family:var(--display);font-size:1.5rem;letter-spacing:-.03em}
.mock__chart{grid-column:1/-1;height:150px;border-radius:12px;border:1px solid var(--line);background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 14%,transparent),transparent),repeating-linear-gradient(90deg,transparent 0 59px,var(--surface) 59px 60px);position:relative;overflow:hidden}
.mock__chart::after{content:"";position:absolute;inset:30% -2% 0 -2%;background:linear-gradient(170deg,transparent 48%,var(--accent) 48.6% 49.6%,transparent 50%);opacity:.9}
/* sections */
.sec{padding:clamp(72px,9vw,128px) 0;border-top:1px solid var(--line)}
.sec.tint{background:var(--surface)}
.sec.dark{background:var(--deep);color:var(--deep-ink);border-top:0}
.sec.dark .lede,.sec.dark .muted{color:color-mix(in srgb,var(--deep-ink) 72%,transparent)}
.sec.dark .eyebrow{color:color-mix(in srgb,var(--deep-ink) 70%,transparent)}
.sec__head{display:grid;grid-template-columns:1fr 1fr;gap:20px 48px;align-items:end;margin-bottom:clamp(40px,5vw,68px)}
.sec__head .lede{justify-self:end}
.sec__head h2{margin-top:14px}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:var(--card);overflow:hidden}
.features article{background:var(--bg);padding:34px 30px 38px;display:grid;gap:14px;align-content:start}
.sec.tint .features article{background:var(--surface)}
.features .num{font-family:var(--display);color:var(--accent);font-size:.95rem}
.features p{color:var(--muted)}
.menu{display:grid;grid-template-columns:1fr 1fr;gap:16px 72px}
.menu.single{grid-template-columns:1fr;max-width:760px}
.menu .group h3{margin:0 0 10px;padding-bottom:12px;border-bottom:2px solid currentColor}
.item{display:grid;grid-template-columns:1fr auto;gap:2px 16px;padding:16px 0;border-bottom:1px dashed var(--line)}
.item .name{font-weight:600}
.item .price{font-family:var(--display);font-weight:var(--display-weight);font-size:1.12rem}
.item .desc{grid-column:1/-1;color:var(--muted);font-size:.94rem}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:20px}
.tier{border:1px solid var(--line);border-radius:var(--card);padding:34px 32px;display:grid;gap:16px;align-content:start;background:var(--bg)}
.tier.feature{background:var(--deep);color:var(--deep-ink);border-color:var(--deep)}
.tier.feature .muted{color:color-mix(in srgb,var(--deep-ink) 72%,transparent)}
.tier.feature .eyebrow{color:color-mix(in srgb,var(--deep-ink) 75%,transparent)}
.tier .amount{font-family:var(--display);font-weight:var(--display-weight);font-size:2.8rem;letter-spacing:var(--display-track);line-height:1}
.tier ul{margin:0;padding:0;list-style:none;display:grid;gap:9px;font-size:.95rem}
.tier li{padding-left:22px;position:relative}
.tier li::before{content:"";position:absolute;left:0;top:.62em;width:10px;height:1.5px;background:var(--accent)}
.tier.feature li::before{background:currentColor}
.split{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(36px,6vw,104px);align-items:start}
.split .body{display:grid;gap:20px;font-size:1.1rem}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:var(--line);border-radius:var(--card);overflow:hidden;border:1px solid var(--line)}
.sec.dark .stats{background:color-mix(in srgb,var(--deep-ink) 16%,transparent);border-color:transparent}
.stats div{background:var(--bg);padding:30px}
.sec.tint .stats div{background:var(--surface)}
.sec.dark .stats div{background:var(--deep)}
.stats b{display:block;font-family:var(--display);font-weight:var(--display-weight);font-size:clamp(2.2rem,4vw,3.4rem);letter-spacing:var(--display-track);line-height:1;margin-bottom:10px;color:var(--accent)}
.sec.dark .stats b{color:var(--deep-ink)}
.about-media{aspect-ratio:4/5}
.table{width:100%;border-collapse:collapse}
.table td{padding:19px 0;border-bottom:1px solid var(--line);vertical-align:top}
.table tr:first-child td{border-top:1px solid var(--line)}
.table td:first-child{font-weight:600;width:45%}
.table td:last-child{text-align:right;color:var(--muted)}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:36px;counter-reset:s}
.steps article{display:grid;gap:12px;padding-top:26px;border-top:2px solid currentColor;counter-increment:s;align-content:start}
.steps article::before{content:counter(s,decimal-leading-zero);font-family:var(--display);color:var(--accent);font-size:1rem}
.sec.dark .steps article::before{color:inherit;opacity:.7}
.faq{border-top:1px solid var(--line);max-width:900px}
.faq details{border-bottom:1px solid var(--line);padding:24px 0}
.faq summary{cursor:pointer;font-weight:600;font-size:1.1rem;list-style:none;display:flex;justify-content:space-between;gap:20px}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";color:var(--accent);font-size:1.5rem;line-height:1;font-weight:400}
.faq details[open] summary::after{content:"\\2013"}
.faq p{margin-top:12px;color:var(--muted);max-width:68ch}
.gallery{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
.gallery figure{margin:0;display:grid;gap:12px}
.gallery .media{aspect-ratio:4/5}
.gallery figcaption.cap{font-size:.92rem;color:var(--muted)}
.gallery figcaption.cap b{display:block;color:var(--ink);font-weight:600}
.cta{text-align:center;display:grid;gap:26px;justify-items:center}
.cta h2{font-size:clamp(2.3rem,5.2vw,4.6rem);max-width:17ch}
.cta .btn{background:var(--deep-ink);color:var(--deep);border-color:var(--deep-ink)}
footer{padding:72px 0 40px;font-size:.92rem;color:var(--muted)}
footer .cols{display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:32px;padding-bottom:44px;border-bottom:1px solid var(--line)}
footer h4{margin:0 0 12px;font-size:.74rem;letter-spacing:.16em;text-transform:uppercase;color:var(--ink)}
footer .brand{display:block;margin-bottom:12px;color:var(--ink);font-size:1.7rem}
footer .legal{padding-top:24px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
@media (max-width:900px){
 .nav ul{display:none}
 .hero__grid,.hero--split-reverse .hero__grid,.split,.sec__head,.menu{grid-template-columns:1fr}
 .hero--split-reverse .hero__media{order:0}
 .sec__head .lede{justify-self:start}
 .hero__media{aspect-ratio:4/3}
 .hero--editorial .hero__copy,.hero--stacked .hero__copy{grid-template-columns:1fr}
 .hero--editorial .proof{justify-content:flex-start;flex-wrap:wrap}
 .hero--editorial .hero__media,.hero--stacked .hero__media,.hero--centered .hero__media{aspect-ratio:4/3}
 .hero--masthead .row{grid-template-columns:1fr}
 .hero--arch .hero__mediawrap{padding:0 0 32px 32px}
 .gallery{grid-template-columns:1fr 1fr}
 .mock__body{grid-template-columns:1fr}.mock__side{display:none}
 footer .cols{grid-template-columns:1fr 1fr}
}
@media (max-width:600px){
 body{font-size:16px}
 .wrap{width:calc(100% - 40px)}
 .nav .wrap{height:64px}.nav .btn{display:none}
 .topbar .wrap span:last-child{display:none}
 .hero--poster .hero__grid{padding-top:140px}
 .hero--poster .hero__media figcaption{display:none}
 .proof{gap:18px 28px}
 .stats div{padding:22px}
 .gallery{grid-template-columns:1fr}
 .mock__main{grid-template-columns:1fr 1fr}.mock__main .k:nth-child(3){display:none}
 .table td:first-child{width:auto}
 footer .cols{grid-template-columns:1fr}
}`;

function media(t, { slot, subject, alt, caption } = {}, cls = "", badge = "") {
  const img = slot
    ? `<img data-slot="${esc(slot)}" data-subject="${esc(subject || "")}" alt="${esc(alt || "")}" loading="lazy">`
    : "";
  const cap = alt ? `<figcaption>${esc(caption || alt)}</figcaption>` : "";
  return `<figure class="media ${cls}${badge ? " has-badge" : ""}" style="margin:0">${img}${cap}${badge}</figure>`;
}

const S = {
  features: (s) =>
    `<div class="features">${s.items
      .map(
        (it, i) =>
          `<article><span class="num">${String(i + 1).padStart(2, "0")}</span><h3>${esc(it.title)}</h3><p>${esc(it.body)}</p></article>`,
      )
      .join("")}</div>`,
  menu: (s) =>
    `<div class="menu${s.groups.length === 1 ? " single" : ""}">${s.groups
      .map(
        (g) =>
          `<div class="group"><h3>${esc(g.title)}</h3>${g.items
            .map(
              (it) =>
                `<div class="item"><span class="name">${esc(it.name)}</span><span class="price">${esc(it.price)}</span>${it.desc ? `<span class="desc">${esc(it.desc)}</span>` : ""}</div>`,
            )
            .join("")}</div>`,
      )
      .join("")}</div>`,
  pricing: (s) =>
    `<div class="tiers">${s.tiers
      .map(
        (t) =>
          `<div class="tier${t.featured ? " feature" : ""}"><span class="eyebrow">${esc(t.name)}</span><span class="amount">${esc(t.price)}</span><p class="muted">${esc(t.body)}</p><ul>${(t.includes || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`,
      )
      .join("")}</div>`,
  about: (s, t) =>
    `<div class="split"><div class="body">${s.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}</div>${
      s.stats?.length
        ? `<div class="stats">${s.stats.map((x) => `<div><b>${esc(x.value)}</b><span class="muted">${esc(x.label)}</span></div>`).join("")}</div>`
        : s.image
          ? media(t, s.image, "about-media")
          : ""
    }</div>`,
  schedule: (s) =>
    `<table class="table"><tbody>${s.rows.map((r) => `<tr><td>${esc(r.label)}</td><td>${esc(r.value)}</td></tr>`).join("")}</tbody></table>`,
  steps: (s) =>
    `<div class="steps">${s.items.map((it) => `<article><h3>${esc(it.title)}</h3><p class="muted">${esc(it.body)}</p></article>`).join("")}</div>`,
  faq: (s) =>
    `<div class="faq">${s.items.map((it) => `<details><summary>${esc(it.q)}</summary><p>${esc(it.a)}</p></details>`).join("")}</div>`,
  gallery: (s, t) =>
    `<div class="gallery">${s.items
      .slice(0, 3)
      .map(
        (it, i) =>
          `<figure>${media(t, { slot: `product-${i + 1}`, subject: it.subject, alt: it.alt })}<figcaption class="cap"><b>${esc(it.title)}</b>${esc(it.body || "")}</figcaption></figure>`,
      )
      .join("")}</div>`,
};

function hero(c, t) {
  const h = c.hero;
  const id0 = c.sections[0] ? slug(c.sections[0].nav || c.sections[0].title) : "contact";
  const actions = `<div class="actions"><a class="btn" href="#contact">${esc(h.primaryCta)}</a>${h.secondaryCta ? `<a class="btn ghost" href="#${id0}">${esc(h.secondaryCta)}</a>` : ""}</div>`;
  const proof = h.proof?.length
    ? `<div class="proof">${h.proof.map((p) => `<div><b>${esc(p.value)}</b>${esc(p.label)}</div>`).join("")}</div>`
    : "";
  const badge = h.badge
    ? `<div class="badge"><b>${esc(h.badge.title)}</b>${esc(h.badge.body)}</div>`
    : "";
  const img = { slot: "hero", ...(h.image || {}) };
  const m = media(t, img, "hero__media", t.hero === "masthead" ? "" : badge);
  const eyebrow = `<p class="eyebrow">${esc(h.eyebrow)}</p>`;
  const h1 = `<h1>${rich(h.title)}</h1>`;
  const lede = `<p class="lede">${esc(h.subtitle)}</p>`;
  switch (t.hero) {
    case "editorial":
    case "stacked":
      return `<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}<div class="stack">${lede}${actions}</div>${proof}</div>${m}</div>`;
    case "masthead": {
      const notes = (h.proof || [])
        .slice(0, 2)
        .map((p) => `<div><b>${esc(p.value)}</b>${esc(p.label)}</div>`)
        .join("");
      return `<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}${lede}${actions}</div><div class="row"><div class="note">${notes}</div>${m}<div class="note">${h.badge ? `<div><b>${esc(h.badge.title)}</b>${esc(h.badge.body)}</div>` : ""}${(h.proof || [])[2] ? `<div><b>${esc(h.proof[2].value)}</b>${esc(h.proof[2].label)}</div>` : ""}</div></div></div>`;
    }
    case "product":
      return `<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}${lede}${actions}${proof}</div><div class="mock" aria-hidden="true"><div class="mock__bar"><i></i><i></i><i></i></div><div class="mock__body"><div class="mock__side"><i></i><i></i><i></i><i></i><i></i></div><div class="mock__main">${(
        h.proof || []
      )
        .slice(0, 3)
        .map((p) => `<div class="k"><span>${esc(p.label)}</span><b>${esc(p.value)}</b></div>`)
        .join("")}<div class="mock__chart"></div></div></div></div></div>`;
    case "arch":
      return `<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}${lede}${actions}${proof}</div><div class="hero__mediawrap">${m}${media(t, { slot: "product-2", subject: c.hero.image2?.subject, alt: c.hero.image2?.alt }, "hero__media2")}</div></div>`;
    case "poster":
      return `${m}<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}${lede}${actions}${proof}</div></div>`;
    default:
      return `<div class="wrap hero__grid"><div class="hero__copy">${eyebrow}${h1}${lede}${actions}${proof}</div>${m}</div>`;
  }
}

export function renderSite(c, templateId = c.template) {
  const t = TEMPLATES[templateId] ?? TEMPLATES.hearth;
  const sections = c.sections.filter((s) => S[s.kind]);
  const nav = sections.filter((s) => s.nav).slice(0, 4);
  const vars = Object.entries(t.vars)
    .map(([k, v]) => `--${k}:${v}`)
    .join(";");
  const body = sections
    .map((s, i) => {
      let cls = (t.surfaces && t.surfaces[s.kind]) ?? "";
      // The closing CTA band is dark; never stack two dark bands.
      if (cls === "dark" && i === sections.length - 1) cls = "tint";
      const head = `<div class="sec__head"><div><p class="eyebrow">${esc(s.eyebrow || "")}</p><h2>${rich(s.title)}</h2></div>${s.intro ? `<p class="lede">${esc(s.intro)}</p>` : "<span></span>"}</div>`;
      return `<section class="sec ${cls}" id="${slug(s.nav || s.title)}"><div class="wrap">${head}${S[s.kind](s, t)}</div></section>`;
    })
    .join("\n");
  const ct = c.contact || {};
  const topbar = `<div class="topbar"><div class="wrap"><span>${esc(c.hero.badge?.body || ct.hours || "")}</span><span>Call <b>${esc(ct.phone || "")}</b></span></div></div>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(c.brand.name)} | ${esc(c.brand.tagline)}</title><meta name="description" content="${esc(c.hero.subtitle)}"><style>${t.fonts.map(fontFace).join("")}:root{${vars};--ph:${PH(t)};--ph-ink:${t.placeholder === "soft" ? "var(--ink)" : t.placeholder === "mono" ? "#f1efea" : "var(--deep-ink)"}}${BASE}${t.css || ""}</style></head><body>
${topbar}<header class="nav"><div class="wrap"><a class="brand" href="#top">${esc(c.brand.name)}</a><ul>${nav.map((s) => `<li><a href="#${slug(s.nav)}">${esc(s.nav)}</a></li>`).join("")}</ul><a class="btn" href="#contact">${esc(c.hero.primaryCta)}</a></div></header>
<main id="top"><section class="hero hero--${t.hero}">${hero(c, t)}</section>
${body}
<section class="sec dark" id="contact"><div class="wrap cta"><p class="eyebrow">${esc(c.cta.eyebrow)}</p><h2>${rich(c.cta.title)}</h2><p class="lede" style="max-width:52ch">${esc(c.cta.body)}</p><a class="btn" href="#top">${esc(c.cta.button)}</a></div></section></main>
<footer><div class="wrap"><div class="cols"><div><span class="brand">${esc(c.brand.name)}</span><p>${esc(c.brand.tagline)}</p></div><div><h4>Visit</h4><p>${esc(ct.address || "")}</p></div><div><h4>Hours</h4><p>${esc(ct.hours || "")}</p></div><div><h4>Contact</h4><p>${esc(ct.phone || "")}<br>${esc(ct.email || "")}</p></div></div><div class="legal"><span>© ${new Date().getUTCFullYear()} ${esc(c.brand.name)}</span><a href="#top">Back to top ↑</a></div></div></footer>
</body></html>`;
  const out = resolveCuratedPhotos(html);
  // Drop photo slots that found no licensed photo: the designed panel stays.
  return out.html
    .replace(/<img\b(?![^>]*\ssrc=)[^>]*data-slot[^>]*>/g, "")
    .replace(/(<figure class="media[^"]*)("[^>]*>)(<img\b[^>]*\ssrc=)/g, "$1 has-photo$2$3");
}

function PH(t) {
  return PLACEHOLDERS[t.placeholder] || PLACEHOLDERS.grain;
}
