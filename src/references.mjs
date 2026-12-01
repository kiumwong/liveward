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
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function fail(message, status) {
  throw new ReferenceError(message, status);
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
  };
}
export function validateEvidence(value) {
  if (!Array.isArray(value) || value.length > 3)
    fail("At most three reference records are supported.");
  return value.map((e) => {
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
      observations: safeObservations(e.observations),
    };
  });
}
export async function inspectSnapshot(url, html, externalCss = "") {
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
    externalCss;
  const design = designSignals(css, markup, Boolean(externalCss));
  const colors = [
    ...new Set((css.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || []).map((c) => c.toLowerCase())),
  ].slice(0, 8);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([html, externalCss])),
  );
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return validateEvidence([
    { schemaVersion: 1, kind: "website", source, digest, observations: { counts, colors, design } },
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
      redirect: "error",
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
export function evidenceContext(evidence) {
  // No URLs, prose, repository code, source maps, personal data or license claims enter the model.
  return evidence.map((e) => ({
    kind: e.kind,
    observations: e.observations,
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

// Public DNS preflight for founder-only pilot. A/AAAA validation is not IP pinning:
// Worker fetch resolves independently. Do not attach private-network bindings or open to tenants.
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
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  // Conservative global unicast subset; reject mapped, local, transition and special ranges.
  if (!/^[23][a-f0-9]{3}:/i.test(value) || /^(?:2001|2002|3fff):/i.test(value)) return false;
  try {
    new URL("https://[" + value + "]/");
    return true;
  } catch {
    return false;
  }
}
async function boundedText(response, max, signal) {
  if (!response.body) fail("The website returned an empty page.", 422);
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  try {
    while (true) {
      if (signal?.aborted) fail("Website analysis timed out.", 502);
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await reader.cancel();
        fail("This page is too large for inspiration analysis.", 422);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (e) {
    if (e instanceof ReferenceError) throw e;
    fail("Website analysis was interrupted.", 502);
  }
}
export async function verifyPublicDns(
  hostname,
  fetcher = fetch,
  signal = AbortSignal.timeout(8000),
) {
  const results = await Promise.all(
    ["A", "AAAA"].map(async (type) => {
      const query =
        "https://cloudflare-dns.com/dns-query?name=" +
        encodeURIComponent(hostname) +
        "&type=" +
        type;
      const r = await fetcher(query, {
        headers: { Accept: "application/dns-json" },
        redirect: "error",
        signal,
      });
      if (!r.ok) fail("Could not verify the website's public DNS.", 422);
      const data = JSON.parse(await boundedText(r, 32768, signal));
      if (data.Status !== 0 || data.TC === true)
        fail("Could not verify the website's public DNS.", 422);
      return Array.isArray(data.Answer) ? data.Answer : [];
    }),
  ).catch((e) => {
    if (e instanceof ReferenceError) throw e;
    fail("Could not verify the website's public DNS.", 422);
  });
  const answers = results.flat();
  const addresses = answers.filter((a) => a.type === 1 || a.type === 28);
  if (!addresses.length || addresses.length > 64 || addresses.some((a) => !publicAddress(a.data)))
    fail("Only publicly reachable websites can be used.", 422);
  for (const answer of answers.filter((a) => a.type === 5))
    websiteSource("https://" + String(answer.data).replace(/\.$/, ""));
}
function isLocalService(url) {
  const host = new URL(url).hostname;
  return (
    host === "liveward.liveward-studio.workers.dev" ||
    host === "cloudflare-dns.com" ||
    host === "api.cloudflare.com"
  );
}
async function fetchPublicPage(start, fetcher, signal, cache, { css = false } = {}) {
  let url = websiteSource(start);
  const origin = new URL(url).origin,
    seen = new Set();
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(url);
    if (isLocalService(url) || seen.has(url) || (css && u.origin !== origin))
      fail("Unsafe or unsupported website redirect.", 422);
    seen.add(url);
    if (!cache.has(u.hostname)) {
      await verifyPublicDns(u.hostname, fetcher, signal);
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
      fail("Could not read this public website. Try another link.", 502);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || hop === 3) fail("Too many or invalid website redirects.", 422);
      try {
        url = websiteSource(new URL(location, url).href);
      } catch {
        fail("Unsafe or unsupported website redirect.", 422);
      }
      continue;
    }
    const mime = response.headers.get("content-type") ?? "";
    if (!response.ok || !(css ? /^text\/css(?:;|$)/i : /^text\/html(?:;|$)/i).test(mime)) {
      await response.body?.cancel();
      fail(
        "This website did not return accessible " +
          (css ? "CSS." : "HTML. Try another public page."),
        422,
      );
    }
    return { url, text: await boundedText(response, css ? 131072 : 524288, signal) };
  }
  fail("Too many website redirects.", 422);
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
export async function inspectInspirationLink(value, fetcher = fetch) {
  const source = websiteSource(value);
  const signal = AbortSignal.timeout(12000),
    cache = new Set();
  const page = await fetchPublicPage(source, fetcher, signal, cache);
  const html = page.text.slice(0, MAX_SNAPSHOT);
  const styles = [];
  for (const href of stylesheetLinks(html, page.url)) {
    try {
      const css = await fetchPublicPage(href, fetcher, signal, cache, { css: true });
      styles.push(css.text.slice(0, 65536));
    } catch {
      /* Optional stylesheet evidence can be unavailable. */
    }
  }
  return inspectSnapshot(page.url, html, styles.join("\n"));
}
