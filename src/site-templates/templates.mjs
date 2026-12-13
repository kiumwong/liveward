// Liveward site templates. Each template is a complete, hand-designed visual
// system: fonts, palette, hero layout and section styling. The model only
// writes copy as JSON (src/site-templates/content.mjs); everything visual
// lives here. Fonts are OFL, embedded as data: URIs (allowed by CONTENT_CSP).

const F = (key, weight = 400, style = "normal") => ({ key, weight, style });

// Placeholder treatments for photo slots that have no photo yet. Each is an
// intentional, on-brand panel, never a cartoon.
export const PLACEHOLDERS = {
  grain:
    "radial-gradient(120% 90% at 80% 0%,color-mix(in srgb,var(--accent) 55%,transparent),transparent 60%),radial-gradient(100% 80% at 0% 100%,color-mix(in srgb,var(--accent) 30%,var(--deep)),transparent 70%),var(--deep)",
  lines:
    "repeating-linear-gradient(90deg,transparent 0 38px,color-mix(in srgb,var(--deep-ink) 9%,transparent) 38px 39px),linear-gradient(160deg,color-mix(in srgb,var(--accent) 35%,var(--deep)),var(--deep))",
  dots: "radial-gradient(color-mix(in srgb,var(--deep-ink) 16%,transparent) 1.2px,transparent 1.6px) 0 0/18px 18px,linear-gradient(150deg,color-mix(in srgb,var(--accent) 40%,var(--deep)),var(--deep))",
  soft: "repeating-radial-gradient(circle at 50% 115%,transparent 0 26px,color-mix(in srgb,var(--accent) 22%,transparent) 26px 27px),radial-gradient(90% 70% at 50% 100%,color-mix(in srgb,var(--accent) 22%,var(--surface)),var(--surface))",
  mono: "repeating-linear-gradient(115deg,transparent 0 46px,rgba(255,255,255,.04) 46px 47px),linear-gradient(135deg,#2a2a2a,#0e0e0e)",
};

export const TEMPLATES = {
  hearth: {
    name: "Hearth",
    fits: "cafés, bakeries, coffee roasters, delis, farm shops",
    fonts: [F("fraunces-600", 600)],
    vars: {
      bg: "#f6f1e8",
      surface: "#fffaf2",
      ink: "#221b16",
      muted: "#6b5e53",
      line: "#e2d6c5",
      accent: "#a94a22",
      "accent-ink": "#fff",
      deep: "#2f2520",
      "deep-ink": "#f6efe4",
      display: "Display,'Iowan Old Style',Georgia,serif",
      "display-weight": "600",
      "display-track": "-0.02em",
      radius: "4px",
      card: "6px",
    },
    hero: "split",
    placeholder: "grain",
    surfaces: { menu: "tint", about: "dark", gallery: "" },
    css: `.hero h1 em{font-style:normal;color:var(--accent)}`,
  },

  trattoria: {
    name: "Trattoria",
    fits: "restaurants, wine bars, bistros, supper clubs, caterers",
    fonts: [F("cormorant-600", 600), F("cormorant-500i", 500, "italic")],
    vars: {
      bg: "#17110e",
      surface: "#201814",
      ink: "#f3e9dc",
      muted: "#b9a893",
      line: "#3a2d25",
      accent: "#d0a45a",
      "accent-ink": "#17110e",
      deep: "#0f0b09",
      "deep-ink": "#f3e9dc",
      display: "Display,'Cormorant Garamond',Garamond,serif",
      "display-weight": "600",
      "display-track": "-0.005em",
      radius: "0px",
      card: "0px",
    },
    hero: "poster",
    placeholder: "grain",
    surfaces: { menu: "tint", about: "", features: "" },
    css: `
h1{font-size:clamp(3rem,7.4vw,6.6rem);line-height:.95}
h1 em,h2 em{font-style:italic;font-weight:500;color:var(--accent)}
.eyebrow{letter-spacing:.32em;color:var(--accent)}
.nav{background:transparent;border:0;position:absolute;left:0;right:0}
.nav ul{color:var(--ink);letter-spacing:.18em;text-transform:uppercase;font-size:.74rem}
.btn{letter-spacing:.16em;text-transform:uppercase;font-size:.76rem;padding:1.1em 1.8em}
.btn.ghost{color:var(--ink);border-color:color-mix(in srgb,var(--ink) 40%,transparent)}
.sec__head{text-align:center;justify-items:center;grid-template-columns:1fr}
.sec__head .lede{justify-self:center;text-align:center}
.menu{max-width:880px;margin-inline:auto}
.menu .group h3{text-align:center;border:0;font-style:italic;font-weight:500;font-size:1.8rem;color:var(--accent)}
.item .name{font-family:var(--display);font-size:1.35rem;font-weight:600;letter-spacing:.01em}
.item{border-bottom:0;grid-template-columns:auto 1fr auto;align-items:baseline}
.item::after{content:"";grid-column:2;grid-row:1;border-bottom:1px dotted var(--line);margin:0 8px;transform:translateY(-4px)}
.item .price{grid-column:3;grid-row:1;color:var(--accent)}
.item .desc{font-style:italic;font-family:var(--display);font-size:1.05rem}
.features article{background:transparent;text-align:center;justify-items:center}
.features{background:transparent;border:0;gap:48px}
.features .num{display:none}
.features h3{font-size:1.8rem;font-weight:600}
.features article::before{content:"";width:40px;height:1px;background:var(--accent)}
.split .body p:first-child::first-letter{font-family:var(--display);float:left;font-size:4.2em;line-height:.8;padding:6px 10px 0 0;color:var(--accent)}
.cta h2{font-weight:600}`,
  },

  bloom: {
    name: "Bloom",
    fits: "florists, gift shops, boutiques, plant shops, stationers",
    fonts: [F("dm-serif-400", 400)],
    vars: {
      bg: "#f8eee9",
      surface: "#fff7f3",
      ink: "#2c1d20",
      muted: "#7a6266",
      line: "#ead6cf",
      accent: "#b8445f",
      "accent-ink": "#fff",
      deep: "#3a2429",
      "deep-ink": "#fbefe9",
      display: "Display,Georgia,serif",
      "display-weight": "400",
      "display-track": "-0.01em",
      radius: "999px",
      card: "28px",
    },
    hero: "arch",
    placeholder: "soft",
    surfaces: { gallery: "tint", about: "dark" },
    css: `
h1 em,h2 em{font-style:normal;color:var(--accent)}
.hero__media{border-radius:999px 999px 28px 28px;aspect-ratio:4/5}
.gallery .media{border-radius:999px 999px 20px 20px}
.features article{background:var(--surface)}
.features{background:transparent;border:0;gap:18px}
.features article{border-radius:var(--card);border:1px solid var(--line)}`,
  },

  civic: {
    name: "Civic",
    fits: "plumbers, electricians, roofers, cleaners, movers, auto repair, contractors",
    fonts: [F("space-grotesk-700", 700)],
    vars: {
      bg: "#ffffff",
      surface: "#f3f5f8",
      ink: "#0d1726",
      muted: "#526075",
      line: "#dde3eb",
      accent: "#ff6a13",
      "accent-ink": "#0d1726",
      deep: "#0d1726",
      "deep-ink": "#eef2f7",
      display: "Display,system-ui,sans-serif",
      "display-weight": "700",
      "display-track": "-0.035em",
      radius: "10px",
      card: "14px",
    },
    hero: "split",
    placeholder: "lines",
    surfaces: { pricing: "tint", steps: "", faq: "" },
    css: `
.hero h1 em{font-style:normal;background:linear-gradient(transparent 62%,color-mix(in srgb,var(--accent) 55%,transparent) 62% 92%,transparent 92%)}
.topbar{display:block}
.btn{font-weight:700}`,
  },

  ledger: {
    name: "Ledger",
    fits: "accountants, lawyers, consultants, financial advisers, insurance, real estate",
    fonts: [F("newsreader-500", 500), F("newsreader-500i", 500, "italic")],
    vars: {
      bg: "#fbfaf6",
      surface: "#f2f0e8",
      ink: "#13213a",
      muted: "#56607a",
      line: "#dcdacf",
      accent: "#1f6b58",
      "accent-ink": "#fff",
      deep: "#13213a",
      "deep-ink": "#eef0f4",
      display: "Display,Charter,'Iowan Old Style',Georgia,serif",
      "display-weight": "500",
      "display-track": "-0.015em",
      radius: "2px",
      card: "2px",
    },
    hero: "editorial",
    placeholder: "lines",
    surfaces: { features: "", about: "tint", pricing: "", steps: "dark" },
    css: `
h1 em,h2 em{font-style:italic;color:var(--accent)}
.features{display:block;border:0;background:none;border-top:1px solid var(--ink)}
.features article{display:grid;grid-template-columns:80px 1fr 1.3fr;gap:24px;padding:28px 0;border-bottom:1px solid var(--line);background:none}
.features .num{font-size:1.1rem}
.features h3{font-size:1.5rem;font-weight:500}
@media (max-width:700px){.features article{grid-template-columns:48px 1fr}.features article p{grid-column:2}}
.sec.dark h2 em{color:#8fd1bd}`,
  },

  calm: {
    name: "Calm",
    fits: "yoga studios, spas, massage, therapists, wellness coaches, meditation",
    fonts: [F("instrument-serif-400", 400), F("instrument-serif-400i", 400, "italic")],
    vars: {
      bg: "#eef0e8",
      surface: "#f7f7f1",
      ink: "#1f2d26",
      muted: "#5d6b62",
      line: "#d3d9cc",
      accent: "#3f6150",
      "accent-ink": "#fff",
      deep: "#24372d",
      "deep-ink": "#eef0e8",
      display: "Display,Georgia,serif",
      "display-weight": "400",
      "display-track": "-0.01em",
      radius: "999px",
      card: "22px",
    },
    hero: "centered",
    placeholder: "soft",
    surfaces: { pricing: "tint", schedule: "", features: "" },
    css: `
h1{font-size:clamp(3rem,7vw,6.2rem);line-height:1}
h1 em,h2 em{font-style:italic;color:var(--accent)}
.features{background:transparent;border:0;gap:16px}
.features article{border-radius:var(--card);background:var(--surface)}
.features .num{font-style:italic}`,
  },

  studio: {
    name: "Studio",
    fits: "photographers, designers, architects, artists, videographers, creative studios",
    fonts: [F("syne-700", 700)],
    vars: {
      bg: "#f1efea",
      surface: "#e8e5de",
      ink: "#111111",
      muted: "#5f5c57",
      line: "#cfcbc2",
      accent: "#111111",
      "accent-ink": "#f1efea",
      deep: "#111111",
      "deep-ink": "#f1efea",
      display: "Display,system-ui,sans-serif",
      "display-weight": "700",
      "display-track": "-0.03em",
      radius: "0px",
      card: "0px",
    },
    hero: "stacked",
    placeholder: "mono",
    surfaces: { gallery: "", about: "dark", pricing: "" },
    css: `
h1{font-size:clamp(3.2rem,9.5vw,9.5rem);line-height:.9;text-transform:uppercase;letter-spacing:-.04em}
h2{text-transform:uppercase;letter-spacing:-.03em}
h1 em{font-style:normal;-webkit-text-stroke:1.5px var(--ink);color:transparent}
.eyebrow{color:var(--ink)}
.btn{border-radius:0;text-transform:uppercase;letter-spacing:.08em;font-size:.8rem}
.features{background:none;border:0;border-top:1px solid var(--ink);gap:0}
.features article{border-right:1px solid var(--line);background:none}
@media (min-width:901px){.gallery{grid-template-columns:1.4fr 1fr 1fr}
.gallery figure:first-child{grid-row:span 2}
.gallery figure:first-child .media{aspect-ratio:auto;height:100%;min-height:420px}}`,
  },

  pulse: {
    name: "Pulse",
    fits: "gyms, personal trainers, martial arts, sports clubs, dance studios, climbing",
    fonts: [F("anton-400", 400)],
    vars: {
      bg: "#0b0b0c",
      surface: "#151517",
      ink: "#f4f4f0",
      muted: "#a3a3a0",
      line: "#2a2a2d",
      accent: "#d4ff3a",
      "accent-ink": "#0b0b0c",
      deep: "#d4ff3a",
      "deep-ink": "#0b0b0c",
      display: "Display,Impact,'Arial Narrow',sans-serif",
      "display-weight": "400",
      "display-track": "0",
      radius: "0px",
      card: "0px",
    },
    hero: "poster",
    placeholder: "mono",
    surfaces: { pricing: "tint", schedule: "", features: "", about: "dark" },
    css: `
h1,h2,h3{text-transform:uppercase}
h1{font-size:clamp(3.6rem,10vw,9.6rem);line-height:.88}
h2{font-size:clamp(2.4rem,5vw,4.4rem);line-height:.95}
h3{font-family:var(--display);font-size:1.6rem;letter-spacing:.01em;font-weight:400}
h1 em,h2 em{font-style:normal;color:var(--accent)}
.btn{text-transform:uppercase;letter-spacing:.08em;font-weight:800;font-size:.85rem}
.btn.ghost{color:var(--ink);border-color:var(--ink)}
.hero--poster .hero__media{filter:none}
.tier.feature{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
.tier.feature .muted,.tier.feature .eyebrow{color:color-mix(in srgb,var(--accent-ink) 70%,transparent)}
.tier .amount{font-size:3.6rem}
.features{background:var(--line)}
.features article{background:var(--bg)}
.features .num{font-family:var(--display);font-size:2.6rem;color:var(--accent)}
.sec.dark .stats b{color:var(--deep-ink)}
.cta{background:none}
.cta .btn{background:var(--deep-ink);color:var(--deep);border-color:var(--deep-ink)}
.sec.dark h2 em{color:inherit;text-decoration:underline;text-decoration-thickness:.08em;text-underline-offset:.08em}`,
  },

  clinic: {
    name: "Clinic",
    fits: "dentists, clinics, vets, pet groomers, physios, childcare, pharmacies",
    fonts: [F("jakarta-700", 700)],
    vars: {
      bg: "#ffffff",
      surface: "#eef7f5",
      ink: "#0f2a2e",
      muted: "#4f6669",
      line: "#dbe8e6",
      accent: "#0f766e",
      "accent-ink": "#fff",
      deep: "#0f3d3e",
      "deep-ink": "#eaf6f4",
      display: "Display,system-ui,sans-serif",
      "display-weight": "700",
      "display-track": "-0.03em",
      radius: "999px",
      card: "20px",
    },
    hero: "split",
    placeholder: "dots",
    surfaces: { features: "tint", pricing: "", faq: "tint" },
    css: `
.hero h1 em{font-style:normal;color:var(--accent)}
.hero__media{border-radius:32px}
.features{background:transparent;border:0;gap:16px}
.features article{border-radius:var(--card);background:#fff;box-shadow:0 1px 2px rgba(15,42,46,.06),0 8px 24px -12px rgba(15,42,46,.18)}
.features .num{display:inline-grid;place-items:center;width:40px;height:40px;border-radius:12px;background:var(--surface);font-family:inherit;font-weight:700}
.badge{border-radius:18px}`,
  },

  folio: {
    name: "Folio",
    fits: "bookstores, record shops, galleries, publishers, libraries, antique shops",
    fonts: [F("eb-garamond-500", 500), F("eb-garamond-500i", 500, "italic")],
    vars: {
      bg: "#f3eee3",
      surface: "#ebe4d5",
      ink: "#1d1a16",
      muted: "#5f574c",
      line: "#cfc5b2",
      accent: "#8c2f1b",
      "accent-ink": "#fff",
      deep: "#1d1a16",
      "deep-ink": "#f3eee3",
      display: "Display,'EB Garamond',Garamond,Georgia,serif",
      "display-weight": "500",
      "display-track": "-0.01em",
      radius: "0px",
      card: "0px",
    },
    hero: "masthead",
    placeholder: "lines",
    surfaces: { features: "", about: "tint", schedule: "" },
    css: `
body{font-family:Charter,'Iowan Old Style',Georgia,serif}
h1 em,h2 em{font-style:italic;color:var(--accent)}
.eyebrow{font-family:system-ui,sans-serif}
.nav .wrap{border-bottom:3px double var(--ink)}
.nav{border:0}
.features{background:none;border:0;gap:0;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.features article{border-left:1px solid var(--line);background:none;padding:8px 28px}
.features article:first-child{border-left:0;padding-left:0}
.features .num{font-style:italic;font-size:1.2rem}
.features h3{font-size:1.6rem;font-weight:500}
.split .body p:first-child::first-letter{font-family:var(--display);float:left;font-size:4.6em;line-height:.78;padding:6px 10px 0 0;color:var(--accent)}`,
  },

  launch: {
    name: "Launch",
    fits: "software, apps, agencies, startups, IT services, online courses",
    fonts: [F("inter-tight-600", 600)],
    vars: {
      bg: "#fbfbfd",
      surface: "#f2f2f7",
      ink: "#0b0d12",
      muted: "#5b6070",
      line: "#e3e4ea",
      accent: "#4f46e5",
      "accent-ink": "#fff",
      deep: "#0b0d12",
      "deep-ink": "#eceef5",
      display: "Display,system-ui,sans-serif",
      "display-weight": "600",
      "display-track": "-0.045em",
      radius: "10px",
      card: "16px",
    },
    hero: "product",
    placeholder: "dots",
    surfaces: { features: "", pricing: "tint", steps: "", faq: "" },
    css: `
h1{font-size:clamp(2.8rem,6.6vw,5.8rem);line-height:1}
.hero h1 em{font-style:normal;background:linear-gradient(90deg,var(--accent),#0ea5e9);-webkit-background-clip:text;background-clip:text;color:transparent}
.features{background:transparent;border:0;gap:16px}
.features article{border:1px solid var(--line);border-radius:var(--card);background:#fff}
.features .num{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--accent) 12%,#fff);font-family:inherit;font-weight:600;font-size:.85rem}`,
  },

  atelier: {
    name: "Atelier",
    fits: "hair salons, beauty, barbers, fashion, jewelers, bridal, tailors",
    fonts: [F("bodoni-500", 500), F("bodoni-500i", 500, "italic")],
    vars: {
      bg: "#efe9e3",
      surface: "#f7f3ee",
      ink: "#1b1715",
      muted: "#6e625a",
      line: "#d9cfc5",
      accent: "#8a6d55",
      "accent-ink": "#fff",
      deep: "#1b1715",
      "deep-ink": "#efe9e3",
      display: "Display,Didot,'Bodoni 72',Georgia,serif",
      "display-weight": "500",
      "display-track": "-0.02em",
      radius: "0px",
      card: "0px",
    },
    hero: "split-reverse",
    placeholder: "grain",
    surfaces: { pricing: "tint", about: "dark", features: "" },
    css: `
h1{font-size:clamp(2.8rem,6.4vw,6rem);line-height:1}
h1 em,h2 em{font-style:italic;color:var(--accent)}
.nav ul{text-transform:uppercase;letter-spacing:.2em;font-size:.72rem;color:var(--ink)}
.btn{text-transform:uppercase;letter-spacing:.18em;font-size:.74rem;padding:1.15em 2em}
.hero__media{aspect-ratio:3/4}
.features{background:none;border:0;gap:40px}
.features article{background:none;padding:0;border-top:1px solid var(--ink);padding-top:24px}
.features .num{font-style:italic}`,
  },
};
