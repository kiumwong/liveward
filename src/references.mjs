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
    /\.(local|internal|localhost|test|invalid)$/i.test(u.hostname)
  )
    fail("Use a public HTTPS website reference.");
  // A label only. Never fetched by the Worker. Do not retain query or fragment.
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
export async function inspectSnapshot(url, html) {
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
  const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)]
    .map((m) => m[1])
    .join("\n");
  const colors = [
    ...new Set((css.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || []).map((c) => c.toLowerCase())),
  ].slice(0, 8);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return validateEvidence([
    { schemaVersion: 1, kind: "website", source, digest, observations: { counts, colors } },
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

// Founder pilot: exact known public origins only. Do not relax to arbitrary hosts
// without a separately isolated egress service and DNS/redirect safeguards.
export const INSPIRATION_ORIGINS = Object.freeze([
  "https://example.com",
  "https://linear.app",
  "https://stripe.com",
  "https://www.apple.com",
  "https://www.airbnb.com",
  "https://www.notion.com",
  "https://www.figma.com",
  "https://www.shopify.com",
  "https://www.awwwards.com",
  "https://www.webflow.com",
  "https://webflow.com",
]);
export async function inspectInspirationLink(value, fetcher = fetch) {
  const source = websiteSource(value);
  const u = new URL(source);
  if (!INSPIRATION_ORIGINS.includes(u.origin))
    fail(
      "This website is not supported in the current pilot. Try another public inspiration website.",
    );
  // Queries/fragments are discarded by websiteSource; no incoming headers, cookies, auth or redirect.
  let response;
  try {
    response = await fetcher(source, {
      method: "GET",
      headers: { Accept: "text/html", "User-Agent": "Liveward-Inspiration-Pilot" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    fail(
      "Could not read this website. Use its final public HTTPS address or try another site.",
      502,
    );
  }
  if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    fail("This website did not return accessible HTML. Try another public page.", 422);
  }
  if (!response.body) fail("The website returned an empty page.", 422);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 524288) {
        await reader.cancel();
        fail("This page is too large for the current inspiration pilot.", 422);
      }
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
  } catch (e) {
    if (e instanceof ReferenceError) throw e;
    fail("Website analysis was interrupted. Try another page.", 502);
  }
  // Use a bounded prefix for the existing static analyzer. Digest covers the analyzed prefix only.
  const evidence = await inspectSnapshot(source, html.slice(0, MAX_SNAPSHOT));
  return evidence;
}
