import { partialStructure } from "./partial-reference.mjs";
import { compactHtml, pageWindow } from "./html-compact.mjs";
import { safeVisual, projectReference } from "./visual-reference.mjs";
import { detectFeatures, safeFeatures, PATTERNS } from "./feature-detect.mjs";
import {
  LIBRARY_FEATURES,
  MAX_LIBRARY_FEATURES,
  PHOTO_MOODS,
  tooClose,
} from "../public/feature-labels.js";
// Reference providers return observations, never executable source or instructions.
const SHA256 = /^[a-f0-9]{64}$/i;
const SHA1 = /^[a-f0-9]{40}$/i;
const TAGS = [
  "header",
  "nav",
  "main",
  "section",
  "article",
  "aside",
  "footer",
  "h1",
  "h2",
  "img",
  "button",
  "form",
  "table",
  "ul",
  "ol",
];
const COUNTS = [
  ...TAGS,
  "modules",
  "parsed_javascript_files",
  "parse_failures",
  "findings",
  "relevant_files",
  "stars",
  "dependencies",
  "devDependencies",
];
const LANGUAGES = [
  "JavaScript",
  "TypeScript",
  "HTML",
  "CSS",
  "Python",
  "Rust",
  "Go",
  "Java",
  "C#",
  "Ruby",
  "PHP",
  "Swift",
  "Kotlin",
  "C++",
  "C",
];
const LICENSES = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "GPL-2.0",
  "GPL-2.0-only",
  "GPL-3.0",
  "GPL-3.0-only",
  "AGPL-3.0",
  "AGPL-3.0-only",
  "LGPL-3.0",
  "MPL-2.0",
  "Unlicense",
  "CC0-1.0",
];
const PERMISSIVE = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC"];
const TECH = [
  "react",
  "vue",
  "svelte",
  "next",
  "nuxt",
  "astro",
  "tailwindcss",
  "vite",
  "express",
  "typescript",
  "@angular/core",
  "@sveltejs/kit",
  "lucide-react",
  "recharts",
];
const MAX_SNAPSHOT = 100000;
// HTML is read up to RAW_HTML_BYTES, then compacted (comments, inline
// scripts, inline SVG and long data: URIs dropped). Only a page still over
// HTML_CHARS after that is analyzed as a partial prefix.
const RAW_HTML_BYTES = 2097152;
const HTML_CHARS = 524288;
const INLINE_CSS_CHARS = 131072;
const DESIGN_SIGNALS = [
  "flex",
  "grid",
  "responsive-media",
  "fluid-type",
  "rounded",
  "shadow",
  "gradient",
  "sticky",
  "animation",
  "serif",
  "sans-serif",
  "monospace",
  "large-type",
  "generous-spacing",
  "columns",
  "video",
  "svg",
  "external-css",
];
export class ReferenceError extends Error {
  constructor(message, status = 400, code = "invalid_reference") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function fail(message, status, code) {
  throw new ReferenceError(message, status, code);
}
const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 100000000 ? v : null);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export function websiteSource(value) {
  if (typeof value !== "string" || value.length > 500)
    fail("Enter a valid HTTPS website reference.");
  let u;
  try {
    u = new URL(value);
  } catch {
    fail("Enter a valid HTTPS website reference.");
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes(".") ||
    /^[\d.]+$/.test(u.hostname) ||
    u.hostname.includes(":") ||
    /\.(local|internal|localhost|test|invalid|onion|home|lan|arpa)$/i.test(u.hostname) ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(u.hostname)
  )
    fail("Use a public HTTPS website reference.");
  // Canonical reference URL. Do not retain query or fragment.
  return u.origin + u.pathname;
}
export function repoSource(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    fail("Enter a GitHub repository URL.");
  }
  const m = u.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})\/?$/);
  if (
    u.origin !== "https://github.com" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !m ||
    [".", ".."].includes(m[2])
  )
    fail("Use a public https://github.com/owner/repository URL.");
  return { owner: m[1], repo: m[2], source: "https://github.com/" + m[1] + "/" + m[2] };
}
function policy(license) {
  return PERMISSIVE.includes(license) ? "review-candidate" : "analysis-only";
}
function safeObservations(o) {
  if (!plain(o)) fail("Invalid reference observations.");
  const counts = {};
  if (plain(o.counts))
    for (const k of COUNTS) {
      const n = count(o.counts[k]);
      if (n !== null) counts[k] = n;
    }
  const colors = Array.isArray(o.colors)
    ? [
        ...new Set(
          o.colors
            .filter((v) => typeof v === "string" && /^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(v))
            .map((v) => v.toLowerCase()),
        ),
      ].slice(0, 8)
    : [];
  const technologies = Array.isArray(o.technologies)
    ? TECH.filter((v) => o.technologies.includes(v))
    : [];
  return {
    counts,
    colors,
    technologies,
    language: LANGUAGES.includes(o.language) ? o.language : null,
    design: Array.isArray(o.design) ? DESIGN_SIGNALS.filter((v) => o.design.includes(v)) : [],
    ...(safeVisual(o.visual) ? { visual: safeVisual(o.visual) } : {}),
    // An empty list means detection ran and found nothing; absent means a
    // record from before detection existed.
    ...(Array.isArray(o.features) ? { features: safeFeatures(o.features) } : {}),
  };
}
// A photo or screenshot has only these fields (#176): no source, no text and
// nothing that identifies the image.
function photoRecord(e) {
  if (typeof e.digest !== "string" || !SHA256.test(e.digest) || !plain(e.observations))
    fail("Invalid reference evidence.");
  const { colors, features = [] } = safeObservations(e.observations);
  const words = Array.isArray(e.observations.mood) ? e.observations.mood : [];
  const trait = userIntent(e.trait);
  const borrow = borrowIds(e.borrow, features);
  return {
    schemaVersion: 1,
    kind: "photo",
    provider: "workers-ai-vision",
    source: "local:photo",
    digest: e.digest.toLowerCase(),
    policy: "analysis-only",
    observations: {
      colors: colors.slice(0, 6),
      mood: PHOTO_MOODS.filter((word) => words.includes(word)).slice(0, 4),
      features,
    },
    ...(trait ? { trait } : {}),
    ...(borrow.length ? { borrow } : {}),
  };
}
// Photo records are refused unless the caller's switch is on.
export function validateEvidence(value, { photos = false } = {}) {
  if (!Array.isArray(value) || value.length > 3)
    fail("At most three reference records are supported.");
  return value.map((e) => {
    if (photos && plain(e) && e.schemaVersion === 1 && e.kind === "photo") return photoRecord(e);
    if (!plain(e) || e.schemaVersion !== 1 || !["website", "repository", "rea"].includes(e.kind))
      fail("Invalid reference evidence.");
    const kind = e.kind;
    const source =
      kind === "website"
        ? websiteSource(e.source)
        : kind === "repository"
          ? repoSource(e.source).source
          : "local:rea";
    const revision =
      kind === "repository" && typeof e.revision === "string" && SHA1.test(e.revision)
        ? e.revision.toLowerCase()
        : null;
    if (kind === "repository" && !revision) fail("Repository evidence needs a commit SHA.");
    const digest =
      typeof e.digest === "string" && SHA256.test(e.digest) ? e.digest.toLowerCase() : null;
    if (kind !== "repository" && !digest) fail("Reference evidence needs an artifact digest.");
    const license = kind === "repository" && LICENSES.includes(e.license) ? e.license : null;
    const partial = kind === "website" && e.coverage === "partial";
    const observations = safeObservations(e.observations);
    if (partial) delete observations.visual;
    return {
      schemaVersion: 1,
      kind,
      provider:
        kind === "website"
          ? "html-heuristics"
          : kind === "repository"
            ? "github-public-api"
            : "rea-local-import",
      source,
      revision,
      digest,
      license,
      policy: kind === "repository" ? policy(license) : "analysis-only",
      observations,
      ...(partial ? { coverage: "partial" } : {}),
      // Sampling flags: which analysis inputs were cut or sampled. Not used
      // with partial coverage, which already says more than these do.
      ...(kind === "website" && !partial && (e.pageSampled === true || e.stylesSampled === true)
        ? {
            sourceSampled: true,
            ...(e.pageSampled === true ? { pageSampled: true } : {}),
            // How the page was sampled: absent on older (prefix-only) evidence.
            ...(e.pageSampled === true && e.pageWindow === "top-bottom"
              ? { pageWindow: "top-bottom" }
              : {}),
            ...(e.stylesSampled === true ? { stylesSampled: true } : {}),
          }
        : {}),
      // Layout was measured on fewer styles than the page has (only
      // meaningful together with a measured layout).
      ...(kind === "website" && !partial && e.layoutSampled === true && observations.visual
        ? { layoutSampled: true }
        : {}),
      ...(kind === "website" && userIntent(e.trait) ? { trait: userIntent(e.trait) } : {}),
      ...(kind === "website" && borrowIds(e.borrow, observations.features).length
        ? { borrow: borrowIds(e.borrow, observations.features) }
        : {}),
    };
  });
}
// The user's own note on what to borrow from a reference ("the menu layout").
// It is user-authored, like the project description, never text from the
// reference site. Bounded to one plain line of 200 characters.
// Feature ids the user ticked on this reference; only ids of features that
// survived validation are kept.
function borrowIds(value, features = []) {
  if (!Array.isArray(value)) return [];
  const known = new Set(features.map((f) => f.id));
  return [...new Set(value.filter((id) => typeof id === "string" && known.has(id)))];
}
export const MAX_TRAIT = 200;
function userIntent(value) {
  if (typeof value !== "string") return null;
  const text = Array.from(value, (char) => {
    const n = char.codePointAt(0);
    return n < 32 || n === 127 || char === "<" || char === ">" ? " " : char;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TRAIT)
    .trim();
  return text || null;
}
export async function inspectSnapshot(url, html, externalCss = "", inlineCss = "") {
  const source = websiteSource(url);
  if (typeof html !== "string" || !html.trim() || html.length > MAX_SNAPSHOT)
    fail("Choose an authorized HTML snapshot under 100,000 characters.");
  // Approximate structural counts; no DOM execution, fetching or text extraction.
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const counts = {};
  for (const tag of TAGS)
    counts[tag] = [...markup.matchAll(new RegExp("<" + tag + "(?=\\s|/?>)", "gi"))].length;
  const css =
    [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]).join("\n") +
    "\n" +
    [...markup.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
      .map((m) => m[1] ?? m[2])
      .join("\n") +
    "\n" +
    inlineCss.slice(0, INLINE_CSS_CHARS) +
    "\n" +
    externalCss;
  const design = designSignals(css, markup, Boolean(externalCss));
  const colors = [
    ...new Set((css.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || []).map((c) => c.toLowerCase())),
  ].slice(0, 8);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify(inlineCss ? [html, externalCss, inlineCss] : [html, externalCss]),
    ),
  );
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return validateEvidence([
    {
      schemaVersion: 1,
      kind: "website",
      source,
      digest,
      observations: { counts, colors, design, features: detectFeatures(html) },
    },
  ])[0];
}
async function githubJson(fetcher, path, optional = false) {
  // All destinations fixed by this module, not by remote content or user URLs.
  let res;
  try {
    res = await fetcher("https://api.github.com" + path, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Liveward-founder-pilot",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    fail("GitHub reference unavailable or timed out.", 502);
  }
  if (res.status === 404 && optional) return null;
  if (res.status === 403 || res.status === 429)
    fail("GitHub public API limit or access restriction. Try later.", 429);
  if (!res.ok) fail("GitHub reference unavailable.", 502);
  if (!res.body) fail("GitHub returned an empty response.", 502);
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 131072) {
        await reader.cancel();
        fail("GitHub response exceeded the reference limit.", 502);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof ReferenceError) throw e;
    fail("GitHub returned an invalid or interrupted response.", 502);
  }
}
export async function inspectRepository(url, fetcher = fetch) {
  const { owner, repo, source } = repoSource(url);
  const path = "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo);
  const meta = await githubJson(fetcher, path);
  if (
    !plain(meta) ||
    meta.private !== false ||
    meta.full_name?.toLowerCase() !== (owner + "/" + repo).toLowerCase()
  )
    fail("Only explicitly public repositories are supported.");
  const branch = meta.default_branch;
  if (typeof branch !== "string" || branch.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(branch))
    fail("Unsupported repository default branch.");
  const commit = await githubJson(fetcher, path + "/commits/" + encodeURIComponent(branch));
  const revision = commit?.sha;
  if (typeof revision !== "string" || !SHA1.test(revision))
    fail("GitHub did not return a commit identity.", 502);
  const licenseFile = await githubJson(fetcher, path + "/license?ref=" + revision, true);
  const license = licenseFile?.license?.spdx_id;
  // This is a declared license candidate, not a legal review or reuse grant.
  const observations = {
    language: meta.language,
    counts: { stars: meta.stargazers_count },
    technologies: [],
  };
  const manifest = await githubJson(fetcher, path + "/contents/package.json?ref=" + revision, true);
  if (
    manifest?.encoding === "base64" &&
    typeof manifest.content === "string" &&
    manifest.content.length <= 50000
  ) {
    try {
      const pkg = JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(atob(manifest.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)),
        ),
      );
      const deps = plain(pkg.dependencies) ? Object.keys(pkg.dependencies) : [];
      const dev = plain(pkg.devDependencies) ? Object.keys(pkg.devDependencies) : [];
      observations.technologies = TECH.filter((x) => deps.includes(x) || dev.includes(x));
      observations.counts.dependencies = deps.length;
      observations.counts.devDependencies = dev.length;
    } catch {
      /* Invalid package manifest is not evidence. */
    }
  }
  return validateEvidence([
    { schemaVersion: 1, kind: "repository", source, revision, license, observations },
  ])[0];
}
export function importReaSummary(raw) {
  if (!plain(raw)) fail("Choose a local REA JavaScript summary JSON.");
  // REA 7 JavaScript summary view; no raw graph, paths, snippets or logs retained.
  const r = raw.normalized_result ?? raw;
  const s = r.summary;
  if (
    r.parent_operation !== "analyze_javascript_application" ||
    !plain(s) ||
    !plain(s.statistics) ||
    typeof s.root_artifact_sha256 !== "string" ||
    !SHA256.test(s.root_artifact_sha256)
  )
    fail("Expected REA JavaScript application summary evidence.");
  return validateEvidence([
    {
      schemaVersion: 1,
      kind: "rea",
      digest: s.root_artifact_sha256,
      observations: { counts: s.statistics },
    },
  ])[0];
}
export async function analyzeReference(input, providers = {}) {
  if (!plain(input) || input.authorized !== true)
    fail("Confirm permission to analyze the reference.");
  const adapters = {
    website: providers.website ?? inspectSnapshot,
    repository: providers.repository ?? inspectRepository,
    rea: providers.rea ?? importReaSummary,
  };
  if (!Object.hasOwn(adapters, input.kind)) fail("Unsupported reference type.");
  if (input.kind === "website")
    return validateEvidence([await adapters.website(input.url, input.html)])[0];
  if (input.kind === "repository")
    return validateEvidence([await adapters.repository(input.url)])[0];
  return validateEvidence([await adapters.rea(input.summary)])[0];
}
function withoutFeatures(observations) {
  if (!observations?.features) return observations;
  const rest = { ...observations };
  delete rest.features;
  return rest;
}
// Features the user picked from Liveward's own catalog, with no reference
// site. Only catalog ids are accepted; output is enums only.
export function validateLibraryFeatures(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_LIBRARY_FEATURES)
    fail("Pick up to " + MAX_LIBRARY_FEATURES + " library features.");
  const picked = [];
  for (const id of value) {
    if (typeof id !== "string" || !LIBRARY_FEATURES.includes(id)) fail("Unknown library feature.");
    if (!picked.includes(id)) picked.push(id);
  }
  return picked.map((id) => {
    const pattern = Object.keys(PATTERNS).find(
      (p) => id.startsWith(p + "-") && PATTERNS[p].variants.includes(id.slice(p.length + 1)),
    );
    return { kind: PATTERNS[pattern].kind, pattern, variant: id.slice(pattern.length + 1) };
  });
}
export function evidenceContext(evidence) {
  // No URLs, source prose, repository code, source maps, personal data or license claims enter the model.
  // userWantsToBorrow is the user's own note, not text from the reference.
  // Detected features reach the model only when the user ticked them.
  return evidence.map((e, index) => ({
    priority: index === 0 ? "primary" : "supporting",
    kind: e.kind,
    observations: withoutFeatures(e.observations),
    ...(e.borrow?.length
      ? {
          borrowFeatures: e.observations.features
            .filter((f) => e.borrow.includes(f.id))
            // The provider stays in detection: the model only needs the
            // generic pattern to build a CTA to the user's own destination.
            .map(({ kind, pattern, variant }) => ({ kind, pattern, variant })),
        }
      : {}),
    ...(e.borrow?.length && tooClose(e.borrow.length, e.observations.features.length)
      ? { closeness: "high" }
      : {}),
    ...(e.coverage === "partial" ? { coverage: "partial" } : {}),
    ...(e.sourceSampled === true ? { sourceSampled: true } : {}),
    ...(e.trait ? { userWantsToBorrow: e.trait } : {}),
    ...(e.kind === "photo"
      ? {
          guidance:
            "The user's own photo or screenshot: base the palette on these colors and the overall feel on the mood words. The image itself is not available for the page.",
        }
      : {}),
    usage: "original-design-only",
  }));
}

// Static CSS observations, not computed styles or a screenshot. No selector or arbitrary text enters the model.
function designSignals(css, markup, external) {
  const patterns = {
    flex: /display\s*:\s*(?:inline-)?flex\b/i,
    grid: /display\s*:\s*(?:inline-)?grid\b/i,
    "responsive-media": /@media\b/i,
    "fluid-type": /font-size\s*:\s*clamp\(/i,
    rounded: /border-radius\s*:\s*[1-9]/i,
    shadow: /box-shadow\s*:\s*(?!none\b)/i,
    gradient: /(?:linear|radial)-gradient\(/i,
    sticky: /position\s*:\s*(?:sticky|fixed)\b/i,
    animation: /@keyframes\b|animation\s*:/i,
    serif: /font-family\s*:[^;{}]*(?:\bGeorgia\b|\bTimes\b|(?<!sans-)\bserif\b)/i,
    "sans-serif": /font-family\s*:[^;{}]*(?:sans-serif|system-ui|Arial)/i,
    monospace: /font-family\s*:[^;{}]*monospace/i,
    "large-type": /font-size\s*:\s*(?:[4-9]\d|[1-9]\d{2})px\b/i,
    "generous-spacing": /(?:padding|gap|margin)\s*:\s*(?:[4-9]\d|[1-9]\d{2})px\b/i,
    columns: /grid-template-columns\s*:|column-count\s*:/i,
  };
  const result = Object.entries(patterns)
    .filter(([, pattern]) => pattern.test(css))
    .map(([key]) => key);
  if (/<video\b/i.test(markup)) result.push("video");
  if (/<svg\b/i.test(markup)) result.push("svg");
  if (external) result.push("external-css");
  return result;
}

// Public DNS preflight. A/AAAA validation is not IP pinning: Worker fetch resolves
// independently. Do not attach private-network bindings: the founder accepted the
// remaining risk for signed-in accounts (#229, DECISIONS) only without them.
// IPv6 classification is longest-prefix against the IANA "IPv6
// Special-Purpose Address Space" registry,
// https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml
// (accessed 2026-12-03; registry last updated 2025-10-09). The parent
// 2001::/23 IETF Protocol Assignments block is marked Globally
// Reachable=False, qualified by footnote [1] ("unless allowed by a more
// specific allocation"): the unallocated remainder is NOT globally
// reachable, and only a more-specific allocation marked Globally
// Reachable=True is treated as public. Those allocations are the
// 2001:1::1/128, 2001:1::2/128 and 2001:1::3/128 anycast addresses
// (RFC 7723, RFC 8155, RFC 9665), AMT 2001:3::/32 (RFC 7450), AS112-v6
// 2001:4:112::/48 (RFC 7535), ORCHIDv2 2001:20::/28 (RFC 7343) and Drone
// Remote ID DETs 2001:30::/28 (RFC 9374), plus Direct Delegation AS112
// 2620:4f:8000::/48 (RFC 7534) outside 2001::/23. Denied outright, even
// where they sit inside 2001::/23: Teredo 2001::/32 (RFC 4380, Global
// value N/A), benchmarking 2001:2::/48 (RFC 5180, False), ORCHID
// 2001:10::/28 (RFC 4843, deprecated 2014-03), documentation
// 2001:db8::/32 (RFC 3849, False) and 3fff::/20 (RFC 9637, False), and
// 6to4 2002::/16 (RFC 3056, N/A). Real provider space such as
// 2001:4860::/32 (Google) must resolve.
const IPV6_GLOBAL_RANGES = [
  // 2001:1::1/128 Port Control Protocol anycast (RFC 7723).
  { prefix: [0x20, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01], bits: 128 },
  // 2001:1::2/128 Traversal Using Relays around NAT anycast (RFC 8155).
  { prefix: [0x20, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02], bits: 128 },
  // 2001:1::3/128 DNS-SD Service Registration Protocol anycast (RFC 9665).
  { prefix: [0x20, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x03], bits: 128 },
  // 2001:3::/32 AMT (RFC 7450).
  { prefix: [0x20, 0x01, 0x00, 0x03], bits: 32 },
  // 2001:4:112::/48 AS112-v6 (RFC 7535).
  { prefix: [0x20, 0x01, 0x00, 0x04, 0x01, 0x12], bits: 48 },
  // 2001:20::/28 ORCHIDv2 (RFC 7343).
  { prefix: [0x20, 0x01, 0x00, 0x20], bits: 28 },
  // 2001:30::/28 Drone Remote ID DETs (RFC 9374).
  { prefix: [0x20, 0x01, 0x00, 0x30], bits: 28 },
  // 2620:4f:8000::/48 Direct Delegation AS112 Service (RFC 7534).
  { prefix: [0x26, 0x20, 0x00, 0x4f, 0x80, 0x00], bits: 48 },
];
const IPV6_SPECIAL_RANGES = [
  { prefix: [0x20, 0x01, 0x00, 0x00], bits: 32 },
  { prefix: [0x20, 0x01, 0x00, 0x02, 0x00, 0x00], bits: 48 },
  { prefix: [0x20, 0x01, 0x00, 0x10], bits: 28 },
  { prefix: [0x20, 0x01, 0x0d, 0xb8], bits: 32 },
  { prefix: [0x20, 0x02], bits: 16 },
  { prefix: [0x3f, 0xff, 0x00], bits: 20 },
  // 2001::/23 parent: the unallocated remainder is not globally reachable.
  { prefix: [0x20, 0x01, 0x00], bits: 23 },
];
function matchesPrefix(bytes, prefix, bits) {
  const full = Math.floor(bits / 8);
  for (let i = 0; i < full; i++) if (bytes[i] !== prefix[i]) return false;
  const rest = bits % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (bytes[full] & mask) === (prefix[full] & mask);
}
// Parse an IPv6 address into its 16 bytes, normalizing :: compression
// and embedded IPv4 (e.g. ::ffff:93.184.216.34). Returns null for
// malformed input: more than one "::", a group over four hex digits, a
// non-hex group, the wrong group count, or an invalid embedded quad.
function parseIpv6(value) {
  if (typeof value !== "string" || value.includes("%")) return null;
  let text = value;
  if (text.includes(".")) {
    const match = text.match(/^(.*:)?((?:\d{1,3}\.){3}\d{1,3})$/);
    if (!match) return null;
    const octets = match[2].split(".").map(Number);
    if (octets.some((n) => n > 255)) return null;
    text =
      (match[1] ?? "") +
      ((octets[0] << 8) | octets[1]).toString(16) +
      ":" +
      ((octets[2] << 8) | octets[3]).toString(16);
  }
  const compression = text.indexOf("::");
  if (compression !== -1 && text.indexOf("::", compression + 2) !== -1) return null;
  let groups;
  if (compression !== -1) {
    const left = text.slice(0, compression) ? text.slice(0, compression).split(":") : [];
    const right = text.slice(compression + 2) ? text.slice(compression + 2).split(":") : [];
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  } else {
    groups = text.split(":");
    if (groups.length !== 8) return null;
  }
  const bytes = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    const n = parseInt(group, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes;
}
export function publicAddress(value) {
  if (typeof value !== "string") return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) {
    const parts = value.split(".").map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b, c] = parts;
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  // Global unicast only (2000::/3). Longest-prefix classification: a
  // more-specific Globally Reachable=True allocation in
  // IPV6_GLOBAL_RANGES wins over the 2001::/23 parent denial; anything
  // else inside a special-purpose range is rejected. Mapped, local and
  // transition ranges never reach this branch: they fall outside
  // 2000::/3. Real provider space such as 2001:4860::/32 (Google) must
  // resolve; previously every 2001::/16 address was rejected.
  const bytes = parseIpv6(value);
  if (!bytes || (bytes[0] & 0xe0) !== 0x20) return false;
  if (IPV6_GLOBAL_RANGES.some((range) => matchesPrefix(bytes, range.prefix, range.bits)))
    return true;
  return !IPV6_SPECIAL_RANGES.some((range) => matchesPrefix(bytes, range.prefix, range.bits));
}
async function boundedText(response, max, signal, allowPartial = false) {
  if (!response.body) fail("The website returned an empty page.", 422);
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = "",
    ended = false,
    cancelling = false;
  const cancelReader = () => {
    if (ended || cancelling) return;
    cancelling = true;
    // Cancellation closes pending reads even if the source never settles cleanup.
    void reader.cancel().catch(() => {});
  };
  const checkTime = () => {
    if (signal?.aborted)
      fail("Website analysis timed out. Try again or use another page.", 504, "reference_timeout");
  };
  signal?.addEventListener("abort", cancelReader, { once: true });
  try {
    while (true) {
      checkTime();
      const { done, value } = await reader.read();
      checkTime();
      if (done) {
        ended = true;
        return { text: text + decoder.decode(), partial: false };
      }
      const remaining = max - bytes;
      // Count actual delivered bytes, not a possibly compressed or inaccurate Content-Length.
      if (value.byteLength > remaining) {
        if (!allowPartial)
          fail(
            "This page is too large for inspiration analysis. Try a smaller page.",
            422,
            "page_too_large",
          );
        // Do not flush a UTF-8 code point cut off at the boundary.
        text += decoder.decode(value.subarray(0, remaining), { stream: true });
        return { text, partial: true };
      }
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } catch (e) {
    checkTime();
    if (e instanceof ReferenceError) throw e;
    fail("Website analysis was interrupted. Try again.", 502, "fetch_failed");
  } finally {
    signal?.removeEventListener("abort", cancelReader);
    cancelReader();
    reader.releaseLock();
  }
}
// Fixed public resolvers, no arbitrary resolver URL, no DNSSEC opt-out.
const DNS_PROVIDERS = [
  { id: "cloudflare", endpoint: "https://cloudflare-dns.com/dns-query" },
  { id: "google", endpoint: "https://dns.google/resolve" },
];
const DNS_FAILURE = "dns_unavailable";
// Distinct DNS failure kinds. All are reported outwardly as 503
// `dns_unavailable`, but the kind is recorded in metrics (and on the thrown
// error) so a burst of failures can be diagnosed instead of collapsing six
// different causes into one code. Never log hostnames or URLs.
const DNS_KINDS = ["dns_transport", "dns_bad_status", "dns_mixed_nxdomain"];
function dnsFailure(kind) {
  const error = new ReferenceError(
    "Public DNS verification is temporarily unavailable. Retry or try another website.",
    503,
    DNS_FAILURE,
  );
  error.kind = kind;
  return error;
}
function dnsUnavailable() {
  return dnsFailure("dns_transport");
}
function unsafeDns() {
  return new ReferenceError(
    "This website resolves to a private or restricted network address and cannot be analyzed.",
    422,
    "unsafe_dns",
  );
}
async function queryDns(provider, hostname, type, fetcher, signal) {
  try {
    const query = provider.endpoint + "?name=" + encodeURIComponent(hostname) + "&type=" + type;
    const r = await fetcher(query, {
      headers: { Accept: "application/dns-json" },
      redirect: "manual",
      signal,
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw dnsFailure("dns_transport");
    }
    const data = JSON.parse((await boundedText(r, 32768, signal)).text);
    if (!plain(data) || !Number.isInteger(data.Status)) throw dnsFailure("dns_transport");
    const answers = data.Answer ?? [];
    if (!Array.isArray(answers) || answers.length > 128) throw dnsFailure("dns_transport");
    let addresses = [];
    for (const answer of answers) {
      if (!plain(answer) || !Number.isInteger(answer.type)) throw dnsFailure("dns_transport");
      if (answer.type === 1 || answer.type === 28) {
        if (!publicAddress(answer.data)) throw unsafeDns();
        if ((answer.type === 1) !== /^\d+\.\d+\.\d+\.\d+$/.test(answer.data))
          throw dnsFailure("dns_transport");
        addresses.push(answer.data);
      }
      if (answer.type === 5) {
        // A CNAME alias that is itself a restricted or local name is unsafe.
        // An alias that merely cannot be parsed is a malformed answer, not
        // evidence of a private destination: report it as a retryable DNS
        // failure instead of a permanent "private or restricted" verdict.
        const alias = String(answer.data).replace(/\.$/, "");
        if (!/^[a-z0-9.-]+$/i.test(alias)) throw dnsFailure("dns_transport");
        if (
          /^[\d.]+$/.test(alias) ||
          /\.(local|internal|localhost|test|invalid|onion|home|lan|arpa)$/i.test(alias) ||
          !alias.includes(".")
        )
          throw unsafeDns();
        try {
          if (isLocalService(websiteSource("https://" + alias))) throw unsafeDns();
        } catch (e) {
          if (e instanceof ReferenceError && e.code === "unsafe_dns") throw e;
          throw dnsFailure("dns_transport");
        }
      }
    }
    if (data.TC === true || ![0, 3].includes(data.Status)) throw dnsFailure("dns_bad_status");
    if (data.Status === 3 && addresses.length) throw dnsFailure("dns_bad_status");
    return { status: data.Status, addresses };
  } catch (e) {
    if (e instanceof ReferenceError && e.code === "unsafe_dns") throw e;
    if (e instanceof ReferenceError && e.code === DNS_FAILURE) throw e;
    throw dnsUnavailable();
  }
}
export async function verifyPublicDns(
  hostname,
  fetcher = fetch,
  signal = AbortSignal.timeout(8000),
  observe = () => {},
) {
  // Fail-closed same-resolver family verification (V0.4.1). Both
  // families must COMPLETE in the same attempt — a definitive,
  // well-formed resolver answer (Status 0 or 3) — for the check to pass.
  // The Worker fetch resolves independently and is not pinned to the
  // verified address, so accepting one family's public addresses while
  // the other family failed or returned NXDOMAIN would let the fetch
  // resolve to an address DNS verification never saw. Never fall back
  // from an observed unsafe address. A transport failure, timeout,
  // malformed answer or bad resolver status in either family is
  // incomplete: retry the next attempt, and if none remain throw 503
  // dns_unavailable with the last observed kind. One family NOERROR
  // with public addresses and the other NOERROR with no records (NODATA)
  // is success, as is both families NOERROR with addresses. One family
  // NOERROR and the other NXDOMAIN is a conflict: the families disagree
  // about whether the name exists, so retry under the bounded deadline
  // and, if still conflicting, throw 503 dns_unavailable with kind
  // dns_mixed_nxdomain. Do not fetch in any of these failure cases.
  // The last observed DNS failure kind is reported via observe() and on
  // the thrown error so telemetry can distinguish transport failures,
  // bad resolver statuses and mixed NXDOMAIN.
  const providers = [DNS_PROVIDERS[0], DNS_PROVIDERS[1], DNS_PROVIDERS[0]];
  let lastKind = null;
  for (let attempt = 1; attempt <= providers.length; attempt++) {
    const provider = providers[attempt - 1];
    if (signal.aborted) break;
    observe({ attempt, provider: provider.id });
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(2200)]);
    const pair = await Promise.allSettled(
      ["A", "AAAA"].map((type) => queryDns(provider, hostname, type, fetcher, attemptSignal)),
    );
    const unsafe = pair.find((r) => r.status === "rejected" && r.reason?.code === "unsafe_dns");
    if (unsafe) throw unsafe.reason;
    for (const r of pair)
      if (r.status === "rejected" && DNS_KINDS.includes(r.reason?.kind)) lastKind = r.reason.kind;
    const fulfilled = pair.filter((r) => r.status === "fulfilled").map((r) => r.value);
    // Incomplete: either family failed, timed out or answered malformed.
    // Never pass on a single family's answer; retry the next attempt.
    if (fulfilled.length < 2) continue;
    if (fulfilled.every((v) => v.status === 3))
      fail(
        "This domain does not exist in public DNS. Check the website address.",
        422,
        "dns_not_found",
      );
    if (fulfilled.every((v) => v.status === 0 && v.addresses.length === 0))
      fail(
        "This domain has no public IPv4 or IPv6 address. Try another website.",
        422,
        "dns_no_address",
      );
    if (fulfilled.some((v) => v.status === 3)) {
      // Mixed NXDOMAIN: one family says the name does not exist while
      // the other is NOERROR (with or without addresses). Conflict:
      // retry, and fail unavailable if it persists. Do not fetch.
      lastKind = "dns_mixed_nxdomain";
      continue;
    }
    const addresses = fulfilled.flatMap((v) => v.addresses);
    if (addresses.length === 0) continue;
    if (addresses.length > 64) throw unsafeDns();
    observe({ resolved: provider.id });
    return;
  }
  if (signal.aborted)
    fail("Website analysis timed out. Try again or use another page.", 504, "reference_timeout");
  const error = dnsUnavailable();
  if (lastKind) {
    error.kind = lastKind;
    observe({ dnsKind: lastKind });
  }
  throw error;
}
function isLocalService(url) {
  const host = new URL(url).hostname;
  return (
    host === "liveward.liveward-studio.workers.dev" ||
    host === "cloudflare-dns.com" ||
    host === "dns.google" ||
    host === "one.one.one.one" ||
    host === "api.cloudflare.com"
  );
}
// Analysis and projection windows for stylesheet text.
const EXTERNAL_CSS_CHARS = 65536;
const PROJECTION_INLINE_CSS = 50000;
// Mirrors the slice of the CSS argument inside projectReference.
const PROJECTION_CSS = 100000;
// Marks which analysis inputs were sampled, for honest Studio copy.
function withSampling(evidence, { page = false, styles = false, layout = false }) {
  if (page) {
    evidence.pageSampled = true;
    evidence.pageWindow = "top-bottom";
  }
  if (styles) evidence.stylesSampled = true;
  if (layout) evidence.layoutSampled = true;
  if (page || styles) evidence.sourceSampled = true;
  return evidence;
}
// Bounded sample of a large inline stylesheet: its start (variables, base
// rules) and its end (often the page's own overrides).
function sampleCss(css) {
  if (css.length <= INLINE_CSS_CHARS) return css;
  const tail = INLINE_CSS_CHARS / 4;
  return css.slice(0, INLINE_CSS_CHARS - tail - 1) + "\n" + css.slice(-tail);
}
async function fetchPublicPage(
  start,
  fetcher,
  signal,
  cache,
  { css = false, observe = () => {} } = {},
) {
  let url = websiteSource(start);
  const origin = new URL(url).origin,
    seen = new Set();
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(url);
    if (isLocalService(url) || seen.has(url) || (css && u.origin !== origin))
      fail("Unsafe or unsupported website redirect.", 422, "unsafe_redirect");
    seen.add(url);
    if (!cache.has(u.hostname)) {
      await verifyPublicDns(u.hostname, fetcher, signal, observe);
      cache.add(u.hostname);
    }
    let response;
    try {
      response = await fetcher(url, {
        method: "GET",
        headers: {
          Accept: css ? "text/css" : "text/html",
          "User-Agent": "Liveward-Inspiration-Pilot",
        },
        redirect: "manual",
        signal,
      });
    } catch {
      if (signal.aborted) fail("Website analysis timed out. Try again.", 504, "reference_timeout");
      fail(
        "Could not retrieve this public website. Try again or another link.",
        502,
        "fetch_failed",
      );
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || hop === 3)
        fail(
          "Too many or invalid website redirects. Use the final address.",
          422,
          "redirect_limit",
        );
      try {
        url = websiteSource(new URL(location, url).href);
      } catch {
        fail("Unsafe or unsupported website redirect.", 422);
      }
      continue;
    }
    const mime = response.headers.get("content-type") ?? "";
    if (response.status === 429) {
      // A rate limit is transient, not a permanent access block: report it
      // separately so the Studio can tell the user to retry later. No
      // automatic retry is attempted; retry policy is a founder decision.
      await response.body?.cancel();
      fail(
        "This website is rate-limiting automated access right now. Try again later or try another public page.",
        429,
        "rate_limited",
      );
    }
    if ([401, 403].includes(response.status)) {
      await response.body?.cancel();
      const blocked = new ReferenceError(
        "This website restricts automated access. Try another public page.",
        422,
        "access_blocked",
      );
      // The final public address, for the optional browser fallback.
      blocked.url = url;
      throw blocked;
    }
    if (response.status === 404) {
      await response.body?.cancel();
      fail("This website page was not found. Check the address.", 422, "page_not_found");
    }
    if (!response.ok || !(css ? /^text\/css(?:;|$)/i : /^text\/html(?:;|$)/i).test(mime)) {
      await response.body?.cancel();
      fail(
        "This website did not return accessible " +
          (css ? "CSS." : "HTML. Try another public page."),
        422,
        "non_html",
      );
    }
    if (css) return { url, ...(await boundedText(response, 131072, signal)) };
    const page = await boundedText(response, RAW_HTML_BYTES, signal, true);
    // Inline styles are sampled separately (up to INLINE_CSS_CHARS), so a
    // large stylesheet in the head neither forces the partial path nor
    // pushes the page's landmarks out of the snapshot window.
    const styles = [];
    const text = compactHtml(page.text, styles);
    const allCss = styles.join("\n");
    const inlineCss = sampleCss(allCss);
    return text.length > HTML_CHARS
      ? { url, text: text.slice(0, HTML_CHARS), partial: true }
      : {
          url,
          text,
          inlineCss,
          inlineSampled: allCss.length > INLINE_CSS_CHARS,
          partial: page.partial,
        };
  }
  fail("Too many website redirects. Use the final address.", 422, "redirect_limit");
}
function stylesheetLinks(html, url) {
  const out = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = tag[0].match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!rel || !(rel[1] ?? rel[2] ?? rel[3]).split(/\s+/).includes("stylesheet")) continue;
    const href = tag[0].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!href) continue;
    try {
      const next = websiteSource(new URL(href[1] ?? href[2] ?? href[3], url).href);
      if (new URL(next).origin === new URL(url).origin && !out.includes(next)) out.push(next);
    } catch {
      /* Ignore unsupported stylesheet locations. */
    }
    if (out.length === 2) break;
  }
  return out;
}
// A page whose content only appears after its scripts run: almost no text
// or structure in the served HTML, but scripts present.
export function needsBrowser(html) {
  if (typeof html !== "string" || !/<script\b/i.test(html)) return false;
  const body = (html.match(/<body\b[^>]*>([\s\S]*)/i)?.[1] ?? html).replace(
    /<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  const text = body
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const blocks = (body.match(/<(?:section|article|header|footer|main|h1|h2|img|p)\b/gi) || [])
    .length;
  return text.length < 200 && blocks < 4;
}
// A rendered page that is a bot challenge or block notice, not the site.
const CHALLENGE =
  /challenge-platform|cf-chl|captcha|<title>\s*(?:just a moment|attention required|access denied|forbidden)/i;
// Strong evidence of a block page, enough to tell the person the site
// blocked the browser: a challenge or denial title, or a challenge script
// on a page with almost no content. A word like "captcha" in ordinary page
// text is not enough.
const CHALLENGE_TITLE = /<title>\s*(?:just a moment|attention required|access denied|forbidden)/i;
const strongChallenge = (html) =>
  CHALLENGE_TITLE.test(html) || (/challenge-platform|cf-chl/i.test(html) && needsBrowser(html));
// Minimal robots.txt check for the browser fallback: longest matching Allow
// or Disallow rule in the group for "*" (or a group naming Liveward).
export function robotsAllows(robots, path) {
  if (typeof robots !== "string") return true;
  let applies = false,
    inAgents = false,
    best = { length: -1, allow: true };
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase(),
      val = m[2].trim();
    if (key === "user-agent") {
      if (!inAgents) applies = false;
      inAgents = true;
      if (val === "*" || /liveward/i.test(val)) applies = true;
      continue;
    }
    inAgents = false;
    if (!applies || (key !== "allow" && key !== "disallow") || !val) continue;
    const prefix = val.replace(/\*.*$/, "").replace(/\$$/, "");
    if (path.startsWith(prefix) && prefix.length > best.length)
      best = { length: prefix.length, allow: key === "allow" };
  }
  return best.allow;
}
// Fails open: a missing, unreachable or slow robots.txt allows the render.
// robots.txt is advisory; Browser Run's bot identity is what lets a site
// refuse it. Wildcard rules are truncated at the first "*", which can only
// over-block.
async function robotsPermit(url, fetcher) {
  try {
    const u = new URL(url);
    const res = await fetcher(u.origin + "/robots.txt", {
      method: "GET",
      headers: { Accept: "text/plain", "User-Agent": "Liveward-Inspiration-Pilot" },
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return true;
    }
    const text = (await res.text()).slice(0, 65536);
    return robotsAllows(text, u.pathname + u.search);
  } catch {
    return true;
  }
}
// Browser fallback: Cloudflare's browser renders the page (it identifies
// itself as a bot, so a site that blocks bots still blocks it). The result
// is untrusted HTML handled exactly like a fetched page. Returns evidence,
// or null when the fallback is unavailable or the render is unusable.
async function renderedEvidence(url, fetcher, browser) {
  if (!browser?.render) return { reason: "unavailable" };
  if (!(await robotsPermit(url, fetcher))) return { reason: "robots" };
  let html;
  try {
    html = await browser.render(url);
  } catch {
    // A provider error, quota response or timeout: not proof the site blocked it.
    return { reason: "failed" };
  }
  // render resolves null when the browser was not used (daily limit
  // reached or the counter unavailable).
  if (html === null) return { reason: "unavailable" };
  if (typeof html !== "string") return { reason: "failed" };
  // Only strong challenge evidence is reported as the site blocking it; an
  // ambiguous match is still not used, but reported neutrally.
  if (CHALLENGE.test(html)) return { reason: strongChallenge(html) ? "blocked" : "failed" };
  if (needsBrowser(html)) return { reason: "failed" };
  const styles = [];
  const compact = compactHtml(html, styles);
  const markup = pageWindow(compact, MAX_SNAPSHOT);
  if (!markup.trim()) return { reason: "failed" };
  const css = styles.join("\n");
  let evidence;
  try {
    evidence = await inspectSnapshot(url, markup, "", sampleCss(css));
  } catch {
    return { reason: "failed" };
  }
  browser.onRendered?.();
  return {
    evidence: withSampling(evidence, {
      page: compact.length > MAX_SNAPSHOT,
      styles: css.length > INLINE_CSS_CHARS,
    }),
  };
}
// What the person sees when a site refused the plain read and the browser
// fallback did not produce evidence, so they can tell whether it was tried.
const BLOCKED_AFTER = {
  blocked:
    "This website blocks automated readers, including Cloudflare's browser. Try another public page.",
  failed:
    "This website restricts automated access, and Cloudflare's browser couldn't read the page either. Try another public page.",
  robots:
    "This website restricts automated access, and its robots.txt asks readers like Liveward's browser not to visit this page. Try another public page.",
  unavailable:
    "This website restricts automated access, and Cloudflare's browser is not available right now (it may have reached today's limit). Try again later or use another public page.",
};
export async function inspectInspirationLink(
  value,
  fetcher = fetch,
  observe = () => {},
  onProjection,
  onProjectionError,
  browser,
) {
  const source = websiteSource(value);
  const signal = AbortSignal.timeout(12000),
    cache = new Set();
  let page;
  try {
    page = await fetchPublicPage(source, fetcher, signal, cache, { observe });
  } catch (error) {
    // Only a 401/403 from a host that passed the public DNS check falls
    // back to the browser; every other failure stays as it was.
    if (!(error instanceof ReferenceError) || error.code !== "access_blocked" || !browser)
      throw error;
    const { evidence, reason } = await renderedEvidence(error.url ?? source, fetcher, browser);
    if (!evidence) throw new ReferenceError(BLOCKED_AFTER[reason], error.status, error.code);
    onProjectionError?.("rendered-source");
    return evidence;
  }
  if (!page.partial && browser && needsBrowser(page.text)) {
    const { evidence } = await renderedEvidence(page.url, fetcher, browser);
    if (evidence) {
      onProjectionError?.("rendered-source");
      return evidence;
    }
  }
  if (page.partial) {
    // Scan only the retained prefix, but do not spend the analysis window
    // on long raw-text/head content before the actual page structure.
    const markup = partialStructure(page.text);
    if (!markup)
      fail(
        "This page is too large and its first part offered no usable design evidence. Try a smaller page.",
        422,
        "page_too_large",
      );
    const evidence = await inspectSnapshot(page.url, markup);
    onProjectionError?.("partial-source");
    return { ...evidence, coverage: "partial" };
  }
  const html = pageWindow(page.text, MAX_SNAPSHOT);
  const styles = [];
  // Whether any stylesheet text that analysis would have read was left out:
  // a sheet cut at its analysis window, or one dropped for exceeding the read
  // cap. A sheet that is missing or times out is unavailable, not sampled.
  let sheetsSampled = false;
  for (const href of stylesheetLinks(html, page.url)) {
    try {
      const css = await fetchPublicPage(href, fetcher, signal, cache, { css: true, observe });
      if (css.text.length > EXTERNAL_CSS_CHARS) sheetsSampled = true;
      styles.push(css.text.slice(0, EXTERNAL_CSS_CHARS));
    } catch (error) {
      if (error instanceof ReferenceError && error.code === "page_too_large") sheetsSampled = true;
      /* Optional stylesheet evidence can be unavailable. */
    }
  }
  const externalCss = styles.join("\n");
  const inlineCss = page.inlineCss ?? "";
  const evidence = await inspectSnapshot(page.url, html, externalCss, inlineCss);
  const stylesSampled = sheetsSampled || page.inlineSampled === true;
  let layoutSampled = false;
  if (onProjection) {
    try {
      const projectionCss = inlineCss.slice(0, PROJECTION_INLINE_CSS) + "\n" + externalCss;
      const snapshot = await projectReference(html, projectionCss, globalThis.HTMLRewriter);
      // The projection measured layout with fewer styles than the page has.
      if (snapshot)
        layoutSampled =
          stylesSampled ||
          inlineCss.length > PROJECTION_INLINE_CSS ||
          projectionCss.length > PROJECTION_CSS;
      if (snapshot) onProjection(snapshot);
      // A missing projection is not an analysis failure, but it must not be
      // silent either: report it so the Studio can say the reference uses
      // source signals only instead of implying a measured layout.
      else if (onProjectionError) onProjectionError("projection-unavailable");
    } catch {
      if (onProjectionError) onProjectionError("projection-unavailable");
    }
  }
  return withSampling(evidence, {
    page: page.text.length > MAX_SNAPSHOT,
    styles: stylesSampled,
    layout: layoutSampled,
  });
}
