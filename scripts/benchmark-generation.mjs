#!/usr/bin/env node
// Reusable website-generation benchmark runner. Operator tool only: never
// run in CI (it consumes Workers AI quota). See docs/benchmark-runner.md.
//
// It compares git refs (for example main vs a PR branch) by loading each
// ref's own src/generation.mjs from a temporary git worktree, so every
// variant uses that ref's exact prompt, model registry, repair and font
// code. Inference goes to the Workers AI REST API with a dedicated,
// read-scoped testing token; no production secret or Worker is involved.
//
// Safety:
// - Before every generation it reads account-wide Workers AI neurons used
//   since 00:00 UTC (GraphQL analytics) and refuses to start a call whose
//   worst-case bound would exceed the run budget or the remaining daily free
//   allowance minus a reserve kept for the production app. Unknown usage
//   stops the run (fail closed). No retries; a quota/rate error stops it.
// - The token is read from CLOUDFLARE_AI_TOKEN only when set (it may instead
//   be injected by the environment's network proxy) and is never printed.
// - The console shows ids, statuses and numbers only, never prompts or HTML.
//   Outputs go to --out, which must be outside the repository.
/* global document, innerWidth */ // used only inside page.evaluate (browser context)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULTS,
  capacityDecision,
  neuronsFromUsage,
  sumUsage,
  summaryMarkdown,
  toCsv,
  usageQuery,
  utcMidnight,
} from "./benchmark/lib.mjs";
import { selectPrompts } from "./benchmark/prompts.mjs";

const API = "https://api.cloudflare.com/client/v4";
const DEFAULT_ACCOUNT = "3ebd6e1ef3ec9a510212708e40c49302"; // Liveward account (not a secret)
const CALL_TIMEOUT_MS = 300000;

const HELP = `Usage: node scripts/benchmark-generation.mjs --out <dir> [options]

  --out <dir>          Results directory, outside the repository (required)
  --refs <a,b>         Git refs to compare, in order (default: origin/main,HEAD)
  --prompts <set>      fixed | starters | all | <file.json> (default: fixed)
  --ids <a,b>          Only these prompt ids, in this order
  --limit <n>          Max generations in this run (default: ${DEFAULTS.maxGenerations})
  --model <key>        Model key from MODELS (default: gemma)
  --run-budget <n>     Max neurons this run may spend, worst case (default: ${DEFAULTS.runBudgetNeurons})
  --reserve <n>        Daily neurons kept free for production (default: ${DEFAULTS.reserveNeurons})
  --daily-free <n>     Account daily free allowance (default: ${DEFAULTS.dailyFreeNeurons})
  --no-render          Skip screenshots and browser checks
  --dry-run            Print the plan and worst-case bounds; no network calls

Environment: CLOUDFLARE_AI_TOKEN (Workers AI Read + Account Analytics Read),
optional CLOUDFLARE_ACCOUNT_ID.`;

function parseArgs(argv) {
  const o = {
    refs: ["origin/main", "HEAD"],
    prompts: "fixed",
    ids: [],
    limit: DEFAULTS.maxGenerations,
    model: "gemma",
    runBudget: DEFAULTS.runBudgetNeurons,
    reserve: DEFAULTS.reserveNeurons,
    dailyFree: DEFAULTS.dailyFreeNeurons,
    render: true,
    dryRun: false,
  };
  const num = (v, k) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`--${k} must be a non-negative number`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--help" || a === "-h") {
      console.log(HELP);
      process.exit(0);
    } else if (a === "--out") o.out = resolve(v());
    else if (a === "--refs") o.refs = v().split(",").filter(Boolean);
    else if (a === "--prompts") o.prompts = v();
    else if (a === "--ids") o.ids = v().split(",").filter(Boolean);
    else if (a === "--limit") o.limit = num(v(), "limit");
    else if (a === "--model") o.model = v();
    else if (a === "--run-budget") o.runBudget = num(v(), "run-budget");
    else if (a === "--reserve") o.reserve = num(v(), "reserve");
    else if (a === "--daily-free") o.dailyFree = num(v(), "daily-free");
    else if (a === "--no-render") o.render = false;
    else if (a === "--dry-run") o.dryRun = true;
    else throw new Error(`Unknown option ${a}\n\n${HELP}`);
  }
  if (!o.out) throw new Error(`--out is required\n\n${HELP}`);
  return o;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

async function loadVariant(ref, index, worktreeRoot, modelKey) {
  const sha = git("rev-parse", "--verify", ref + "^{commit}");
  const dir = join(worktreeRoot, `v${index}-${sha.slice(0, 8)}`);
  git("worktree", "add", "--detach", "--quiet", dir, sha);
  const gen = await import(pathToFileURL(join(dir, "src/generation.mjs")).href);
  const design = await import(pathToFileURL(join(dir, "public/design.js")).href);
  const model = gen.MODELS[modelKey];
  if (!model) throw new Error(`Model ${modelKey} is not in ${ref}'s MODELS`);
  // Prompt version: hash of the system prompt for a prompt with no
  // industry-specific additions, so it changes only when the brief does.
  const promptVersion = sha256(gen.generationMessages("", "", model)[0].content).slice(0, 12);
  return {
    name: index === 0 ? "A" : String.fromCharCode(65 + index),
    ref,
    sha,
    dir,
    gen,
    design,
    model,
    promptVersion,
  };
}

function authHeaders() {
  const token = process.env.CLOUDFLARE_AI_TOKEN;
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function accountNeuronsToday(accountId) {
  try {
    const res = await fetch(API + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders() },
      body: JSON.stringify(usageQuery(accountId, utcMidnight())),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return { value: null, status: res.status };
    return { value: sumUsage(await res.json()), status: res.status };
  } catch {
    return { value: null, status: "network" };
  }
}

// Provider shaped like the Workers AI binding: run(modelId, options).
function restProvider(accountId) {
  return {
    async run(modelId, options) {
      const res = await fetch(`${API}/accounts/${accountId}/ai/run/${modelId}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify(options),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.success === false) {
        const e = new Error(String(body?.errors?.[0]?.message ?? "provider error"));
        e.status = res.status;
        throw e;
      }
      return body.result;
    },
  };
}

function planJobs(variants, promptsByVariant, limit) {
  // Same prompt ids for every variant (starters keep each ref's own
  // wording). Interleave variants per prompt so an early stop leaves pairs.
  const jobs = [];
  for (const { id } of promptsByVariant[0])
    for (const [vi, v] of variants.entries()) {
      if (jobs.length >= limit) return jobs;
      const prompt = promptsByVariant[vi].find((x) => x.id === id);
      if (!prompt) throw new Error(`Prompt ${id} missing for ${v.ref}`);
      const messages = v.gen.generationMessages(prompt.prompt, "", v.model);
      jobs.push({
        id: "g" + String(jobs.length + 1).padStart(2, "0"),
        variant: v,
        prompt,
        messages,
        bound: v.gen.dispatchBound(v.model, messages),
      });
    }
  return jobs;
}

async function render(jobs, rows, out, csp) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  try {
    for (const job of jobs) {
      const row = rows.find((r) => r.id === job.id);
      if (!row || row.status !== "ok") continue;
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ]) {
        const ctx = await browser.newContext({
          javaScriptEnabled: false,
          viewport: { width: w, height: h },
          deviceScaleFactor: 1,
          reducedMotion: "reduce",
        });
        try {
          const page = await ctx.newPage();
          // Serve only the document; every other request is refused, and
          // the product CSP blocks anything that is not a data: URI.
          await page.route("**/*", (r) =>
            r.request().url() === "https://bench.invalid/"
              ? r.fulfill({
                  status: 200,
                  contentType: "text/html; charset=utf-8",
                  headers: { "content-security-policy": csp },
                  body: job.html,
                })
              : r.abort(),
          );
          await page.goto("https://bench.invalid/", { timeout: 30000 });
          const m = await page.evaluate(() => {
            const hrefs = [...document.querySelectorAll('a[href^="#"]')].map((a) =>
              a.getAttribute("href").slice(1),
            );
            return {
              overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
              h1Count: document.querySelectorAll("h1").length,
              sections: document.querySelectorAll("section").length,
              brokenAnchors: hrefs.filter((id) => id && !document.getElementById(id)).length,
              imagesMissingAlt: [...document.images].filter((i) => !i.hasAttribute("alt")).length,
            };
          });
          row["overflow" + w] = m.overflow;
          if (w === 1440)
            Object.assign(row, {
              h1Count: m.h1Count,
              sections: m.sections,
              brokenAnchors: m.brokenAnchors,
              imagesMissingAlt: m.imagesMissingAlt,
            });
          await page.screenshot({ path: join(out, "screens", `${job.id}-${w}.png`) });
        } catch {
          row.renderError = true;
        } finally {
          await ctx.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

function galleryHtml(rows) {
  // Blind gallery: ids only, so scoring is not biased by variant.
  const cards = rows
    .filter((r) => r.status === "ok")
    .map(
      (r) =>
        `<figure><figcaption>${r.id}</figcaption><img src="screens/${r.id}-1440.png" alt="${r.id} desktop" width="720"><img src="screens/${r.id}-390.png" alt="${r.id} mobile" width="195"></figure>`,
    )
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>Benchmark screens</title><style>body{font:14px system-ui;margin:24px;background:#f4f4f2}figure{display:flex;gap:12px;align-items:flex-start;margin:0 0 32px}figcaption{width:40px;font-weight:700}img{border:1px solid #ccc;background:#fff}</style>\n${cards}\n`;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const repo = git("rev-parse", "--show-toplevel");
  const rel = relative(repo, o.out);
  if (!rel.startsWith("..") && !isAbsolute(rel))
    throw new Error("--out must be outside the repository so results are never committed");
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT;
  const worktreeRoot = mkdtempSync(join(tmpdir(), "liveward-bench-"));
  const variants = [];
  try {
    for (const [i, ref] of o.refs.entries())
      variants.push(await loadVariant(ref, i, worktreeRoot, o.model));
    const promptsByVariant = variants.map((v) => selectPrompts(o.prompts, v.dir, o.ids));
    const jobs = planJobs(variants, promptsByVariant, o.limit);

    console.log(`Model ${o.model}; ${jobs.length} generation(s) planned`);
    for (const v of variants)
      console.log(`  ${v.name} = ${v.ref} ${v.sha.slice(0, 8)} prompt ${v.promptVersion}`);
    for (const j of jobs)
      console.log(`  ${j.id} ${j.variant.name} ${j.prompt.id} worst-case ${j.bound} neurons`);
    const worst = jobs.reduce((n, j) => n + j.bound, 0);
    console.log(
      `Worst-case total ${worst} neurons; run budget ${o.runBudget}; reserve ${o.reserve}; token ${process.env.CLOUDFLARE_AI_TOKEN ? "set" : "not set (expects proxy injection)"}`,
    );
    if (o.dryRun) return;

    mkdirSync(join(o.out, "html"), { recursive: true });
    mkdirSync(join(o.out, "screens"), { recursive: true });
    const start = await accountNeuronsToday(accountId);
    if (start.value === null)
      throw new Error(
        `Cannot read today's Workers AI usage (status ${start.status}); stopping before any generation.`,
      );
    const meta = {
      runId: new Date().toISOString().replace(/[:.]/g, "-"),
      startedAt: new Date().toISOString(),
      model: `${o.model} (${variants[0].model.id})`,
      variants: variants.map(({ name, ref, sha, promptVersion }) => ({
        name,
        ref,
        sha,
        promptVersion,
      })),
      runBudgetNeurons: o.runBudget,
      reserveNeurons: o.reserve,
      dailyFreeNeurons: o.dailyFree,
      usedAtRunStart: start.value,
      runSpent: 0,
      stoppedReason: null,
      capacityChecks: [],
    };
    const provider = restProvider(accountId);
    const rows = [];
    for (const job of jobs) {
      const usage = await accountNeuronsToday(accountId);
      const decision = capacityDecision({
        usedTodayAnalytics: usage.value,
        usedAtRunStart: meta.usedAtRunStart,
        runSpent: meta.runSpent,
        bound: job.bound,
        dailyFreeNeurons: o.dailyFree,
        reserveNeurons: o.reserve,
        runBudgetNeurons: o.runBudget,
      });
      meta.capacityChecks.push({ id: job.id, at: new Date().toISOString(), ...decision });
      if (!decision.ok) {
        meta.stoppedReason = `${job.id}: ${decision.reason}`;
        console.log(`STOP before ${job.id}: ${decision.reason}`);
        break;
      }
      const row = {
        id: job.id,
        variant: job.variant.name,
        ref: job.variant.ref,
        promptVersion: job.variant.promptVersion,
        promptId: job.prompt.id,
        model: job.variant.model.id,
        bound: job.bound,
      };
      const t0 = Date.now();
      try {
        const result = await job.variant.gen.generateText(
          provider,
          job.variant.model,
          job.messages,
        );
        job.html = result.html;
        writeFileSync(join(o.out, "html", `${job.id}.html`), result.html);
        const fontsBlock = /<style\s+data-liveward-fonts[^>]*>([\s\S]*?)<\/style>/i.exec(
          result.html,
        );
        Object.assign(row, {
          status: "ok",
          latencyMs: result.metrics.elapsedMs,
          inputTokens: result.metrics.inputTokens,
          outputTokens: result.metrics.outputTokens,
          neurons: result.metrics.neurons ?? neuronsFromUsage(job.variant.model, result.metrics),
          htmlChars: result.html.length,
          fonts: fontsBlock
            ? [
                ...new Set(
                  [...fontsBlock[1].matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1]),
                ),
              ].join(" + ")
            : "",
          photos: result.quality?.curated?.used?.length ?? 0,
          repairs: summarizeRepairs(result.quality ?? {}),
        });
      } catch (e) {
        const m = e?.metrics ?? {};
        Object.assign(row, {
          status: "error",
          errorCode: e?.code ?? "runner_error",
          latencyMs: m.elapsedMs ?? Date.now() - t0,
          inputTokens: m.inputTokens ?? null,
          outputTokens: m.outputTokens ?? null,
          neurons: m.neurons ?? neuronsFromUsage(job.variant.model, m),
        });
      }
      // Unknown usage is charged at the worst-case bound.
      meta.runSpent += Number.isFinite(row.neurons) ? row.neurons : job.bound;
      rows.push(row);
      console.log(
        `${row.id} ${row.variant} ${row.status}${row.errorCode ? " " + row.errorCode : ""} ${row.latencyMs}ms in ${row.inputTokens ?? "?"} out ${row.outputTokens ?? "?"} neurons ${row.neurons ?? "?"}`,
      );
      if (row.errorCode === "provider_limit" || row.errorCode === "model_unavailable") {
        meta.stoppedReason = `${row.id}: ${row.errorCode}`;
        break;
      }
    }
    meta.runSpent = Math.round(meta.runSpent * 100) / 100;

    if (o.render && rows.some((r) => r.status === "ok")) {
      const { CONTENT_CSP } = await import(
        pathToFileURL(join(variants[0].dir, "public/content-csp.js")).href
      );
      await render(jobs, rows, o.out, CONTENT_CSP);
    }
    writeFileSync(join(o.out, "results.json"), JSON.stringify({ meta, rows }, null, 2) + "\n");
    writeFileSync(join(o.out, "results.csv"), toCsv(rows) + "\n");
    writeFileSync(join(o.out, "summary.md"), summaryMarkdown(meta, rows));
    writeFileSync(join(o.out, "index.html"), galleryHtml(rows));
    console.log(`Spent ~${meta.runSpent} neurons. Results in ${o.out}`);
  } finally {
    for (const v of variants) {
      try {
        git("worktree", "remove", "--force", v.dir);
      } catch {
        // best effort; `git worktree prune` cleans up leftovers
      }
    }
    if (existsSync(worktreeRoot)) rmSync(worktreeRoot, { recursive: true, force: true });
  }
}

// Repair counts only (numbers), e.g. "images:2 styles:1".
function summarizeRepairs(report) {
  return Object.entries(report)
    .filter(([k, v]) => k !== "total" && typeof v === "number" && v > 0)
    .map(([k, v]) => `${k}:${v}`)
    .join(" ");
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
