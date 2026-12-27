#!/usr/bin/env node
/* global document, innerWidth */ // used only inside page.evaluate (browser context)
// Reusable website-generation benchmark runner. Operator tool only: never
// run in CI (it consumes Workers AI quota). See docs/benchmark-runner.md.
//
// It compares git refs (for example main vs a PR branch). Each ref's own
// src/generation.mjs is loaded from a temporary git worktree inside a child
// process (scripts/benchmark/variant-worker.mjs) that has no credentials in
// its environment; this process performs the network calls for it. So every
// variant uses that ref's exact prompt, model registry, repair and font
// code, and that code never runs where the token is.
//
// Safety:
// - Only refs whose commit is on an origin branch are accepted (reviewed,
//   pushed code), unless --allow-local is given for your own local commits.
// - Before every generation it reads account-wide Workers AI neurons used
//   since 00:00 UTC (GraphQL analytics) and refuses a call whose worst-case
//   bound would exceed the run budget or the remaining daily free allowance
//   minus a reserve kept for the production app. Unknown usage stops the
//   run (fail closed). Overrides may only make limits stricter.
// - No retries; a quota, rate-limit or authorization error stops the run.
// - The token is read from CLOUDFLARE_AI_TOKEN and is never printed. The
//   console shows ids, statuses and numbers only, never prompts or HTML.
//   Outputs go to --out, which must be outside the repository.
import { execFileSync, fork } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULTS,
  capacityDecision,
  childEnv,
  neuronsFromUsage,
  shuffled,
  sumUsage,
  summaryMarkdown,
  toCsv,
  usageQuery,
  utcMidnight,
  validateLimits,
} from "./benchmark/lib.mjs";
import {
  AttemptLedger,
  DispatchGate,
  PILOT_ATTEMPT_LIMIT,
  messagesHash,
  requestBound,
} from "./benchmark/gate.mjs";
// The runner's own (checked-out, trusted) model registry: rates and caps
// for its bound checks never come from the benchmarked branch.
import { MODELS } from "../src/generation.mjs";

const API = "https://api.cloudflare.com/client/v4";
const CALL_TIMEOUT_MS = 300000;
const RETENTION_DAYS = 30;
const WORKER = fileURLToPath(new URL("./benchmark/variant-worker.mjs", import.meta.url));

const HELP = `Usage: node scripts/benchmark-generation.mjs --out <dir> [options]

  --out <dir>          Results directory, outside the repository (required)
  --refs <a,b>         Git refs to compare, in order (default: origin/main,HEAD)
  --prompts <set>      fixed | starters | all | <file.json> (default: fixed)
  --ids <a,b>          Only these prompt ids, in this order
  --ledger <file>      Attempt ledger shared by every run of this pilot (required
                       for live runs; outside the repository). At most
                       ${PILOT_ATTEMPT_LIMIT} attempts are ever dispatched per ledger.
  --limit <n>          Max generations in this run, 1-${DEFAULTS.maxGenerations} (default: ${DEFAULTS.maxGenerations})
  --model <key>        Model key from MODELS (default: gemma)
  --run-budget <n>     Worst-case neurons for this run, at most ${DEFAULTS.runBudgetNeurons} (default)
  --reserve <n>        Daily neurons kept for production, at least ${DEFAULTS.reserveNeurons} (default)
  --daily-free <n>     Account daily free allowance, at most ${DEFAULTS.dailyFreeNeurons} (default)
  --allow-local        Accept commits that are not on an origin branch (your own work only)
  --no-render          Skip screenshots and browser checks
  --dry-run            Print the plan and worst-case bounds; no network calls

Environment: CLOUDFLARE_AI_TOKEN (Workers AI Read + Account Analytics Read)
and CLOUDFLARE_ACCOUNT_ID (otherwise the token's only account is used).`;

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
    allowLocal: false,
    render: true,
    dryRun: false,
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
    else if (a === "--ledger") o.ledger = resolve(v());
    else if (a === "--ids") o.ids = v().split(",").filter(Boolean);
    else if (a === "--limit") o.limit = Number(v());
    else if (a === "--model") o.model = v();
    else if (a === "--run-budget") o.runBudget = Number(v());
    else if (a === "--reserve") o.reserve = Number(v());
    else if (a === "--daily-free") o.dailyFree = Number(v());
    else if (a === "--allow-local") o.allowLocal = true;
    else if (a === "--no-render") o.render = false;
    else if (a === "--dry-run") o.dryRun = true;
    else throw new Error(`Unknown option ${a}\n\n${HELP}`);
  }
  if (!o.out) throw new Error(`--out is required\n\n${HELP}`);
  if (!o.dryRun && !o.ledger) throw new Error(`--ledger is required for live runs\n\n${HELP}`);
  const errors = validateLimits(o);
  if (errors.length) throw new Error(errors.join("\n"));
  if (o.prompts !== "fixed" && o.prompts !== "starters" && o.prompts !== "all")
    o.prompts = resolve(o.prompts);
  return o;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

// --out must not resolve (through symlinks) into the repository.
function assertOutsideRepo(out, repo) {
  let probe = out;
  while (!existsSync(probe)) probe = resolve(probe, "..");
  const real = join(realpathSync(probe), relative(probe, out));
  const rel = relative(realpathSync(repo), real);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)))
    throw new Error("Output and ledger paths must be outside the repository");
}

function authHeaders() {
  const token = process.env.CLOUDFLARE_AI_TOKEN;
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function resolveAccountId() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  const res = await fetch(API + "/accounts?per_page=5", {
    headers: authHeaders(),
    signal: AbortSignal.timeout(30000),
  }).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(body?.result) || body.result.length !== 1)
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID: the token does not resolve to exactly one account.",
    );
  return body.result[0].id;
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

async function runModel(accountId, modelId, options) {
  const res = await fetch(`${API}/accounts/${accountId}/ai/run/${modelId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify(options),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.success === false)
    return {
      ok: false,
      status: res.status,
      message: String(body?.errors?.[0]?.message ?? "provider error"),
    };
  return { ok: true, result: body.result };
}

// One child process per variant. Its only network path is gate.dispatch(),
// and only for the job the runner is currently running.
function startVariant(dir, getGate) {
  const child = fork(WORKER, [dir], { env: childEnv(process.env), cwd: dir, stdio: "inherit" });
  let waiter = null;
  let currentJob = null;
  child.on("message", async (msg) => {
    if (msg.type === "run") {
      const gate = getGate();
      const reply = gate
        ? await gate.dispatch(currentJob, msg.modelId, msg.options)
        : { ok: false, status: 403, message: "no dispatch gate" };
      child.send({ type: "runResult", reqId: msg.reqId, ...reply });
    } else if (waiter) {
      const w = waiter;
      waiter = null;
      if (msg.type === "fatal") w.reject(new Error(msg.message));
      else w.resolve(msg);
    }
  });
  child.on("exit", () => waiter?.reject(new Error("variant process exited")));
  return {
    request(msg, jobId = null) {
      currentJob = jobId;
      return new Promise((res, rej) => {
        waiter = { resolve: res, reject: rej };
        child.send(msg);
      }).finally(() => {
        currentJob = null;
      });
    },
    stop() {
      if (child.connected) child.send({ type: "exit" });
      setTimeout(() => child.kill(), 2000).unref();
    },
  };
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
          await page.screenshot({ path: join(out, "screens", `${row.blindId}-${w}.png`) });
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
  // Blind gallery: shuffled blind ids only, so scoring is not biased by variant.
  const cards = [...rows]
    .filter((r) => r.status === "ok" && !r.renderError)
    .sort((a, b) => a.blindId.localeCompare(b.blindId))
    .map(
      (r) =>
        `<figure><figcaption>${r.blindId}</figcaption><img src="screens/${r.blindId}-1440.png" alt="${r.blindId} desktop" width="720"><img src="screens/${r.blindId}-390.png" alt="${r.blindId} mobile" width="195"></figure>`,
    )
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>Benchmark screens</title><style>body{font:14px system-ui;margin:24px;background:#f4f4f2}figure{display:flex;gap:12px;align-items:flex-start;margin:0 0 32px}figcaption{width:40px;font-weight:700}img{border:1px solid #ccc;background:#fff}</style>\n${cards}\n`;
}

// Repair counts only (numbers), e.g. "images:2 styles:1".
function summarizeRepairs(report) {
  return Object.entries(report ?? {})
    .filter(([k, v]) => k !== "total" && typeof v === "number" && v > 0)
    .map(([k, v]) => `${k}:${v}`)
    .join(" ");
}

function fontsIn(html) {
  const block = /<style\s+data-liveward-fonts[^>]*>([\s\S]*?)<\/style>/i.exec(html);
  if (!block) return "";
  return [...new Set([...block[1].matchAll(/font-family:"([^"]+)"/g)].map((m) => m[1]))].join(
    " + ",
  );
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const repo = git("rev-parse", "--show-toplevel");
  assertOutsideRepo(o.out, repo);
  if (o.ledger) assertOutsideRepo(o.ledger, repo);
  if (o.ledger && !o.dryRun) mkdirSync(resolve(o.ledger, ".."), { recursive: true });
  const ledger = o.ledger ? new AttemptLedger(o.ledger) : null;
  let gate = null;
  const worktreeRoot = mkdtempSync(join(tmpdir(), "liveward-bench-"));
  const variants = [];
  try {
    for (const [i, ref] of o.refs.entries()) {
      const sha = git("rev-parse", "--verify", ref + "^{commit}");
      if (!o.allowLocal && !git("branch", "-r", "--contains", sha))
        throw new Error(
          `${ref} (${sha.slice(0, 8)}) is not on any origin branch. Push it first, or pass --allow-local for your own commits.`,
        );
      const dir = join(worktreeRoot, `v${i}-${sha.slice(0, 8)}`);
      git("worktree", "add", "--detach", "--quiet", dir, sha);
      const variant = { name: String.fromCharCode(65 + i), ref, sha, dir };
      variant.proc = startVariant(dir, () => gate);
      variants.push(variant);
      const plan = await variant.proc.request({
        type: "plan",
        modelKey: o.model,
        promptSpec: o.prompts,
        ids: o.ids,
      });
      Object.assign(variant, {
        promptVersion: plan.promptVersion,
        csp: plan.csp,
        model: plan.model,
        jobs: plan.jobs,
      });
    }

    // Same prompt ids for every variant (starters keep each ref's own
    // wording). Interleave variants per prompt so an early stop leaves pairs.
    const jobs = [];
    for (const { promptId } of variants[0].jobs)
      for (const v of variants) {
        if (jobs.length >= o.limit) break;
        const vj = v.jobs.find((j) => j.promptId === promptId);
        if (!vj) throw new Error(`Prompt ${promptId} missing for ${v.ref}`);
        const trusted = MODELS[o.model];
        if (!trusted || trusted.id !== v.model.id)
          throw new Error(`${v.ref} maps ${o.model} to a model the runner does not know`);
        // The runner derives the bound itself from the exact messages.
        const bound = requestBound(MODELS, trusted.id, {
          messages: vj.messages,
          [trusted.completionParam ?? "max_tokens"]: trusted.max,
        });
        if (bound === null) throw new Error(`Cannot bound ${vj.promptId} for ${v.ref}`);
        jobs.push({
          id: "g" + String(jobs.length + 1).padStart(2, "0"),
          variant: v,
          promptId: vj.promptId,
          systemHash: vj.systemHash,
          promptHash: vj.promptHash,
          messagesHash: messagesHash(vj.messages),
          bound,
        });
      }

    console.log(`Model ${o.model}; ${jobs.length} generation(s) planned`);
    for (const v of variants)
      console.log(`  ${v.name} = ${v.ref} ${v.sha.slice(0, 8)} prompt ${v.promptVersion}`);
    for (const j of jobs)
      console.log(`  ${j.id} ${j.variant.name} ${j.promptId} worst-case ${j.bound} neurons`);
    const worst = jobs.reduce((n, j) => n + j.bound, 0);
    console.log(
      `Worst-case total ${worst} neurons; run budget ${o.runBudget}; reserve ${o.reserve}; token ${process.env.CLOUDFLARE_AI_TOKEN ? "set" : "not set"}`,
    );
    if (ledger) {
      const used = ledger.snapshot().attempts.length;
      console.log(
        `Ledger: ${used} of ${PILOT_ATTEMPT_LIMIT} pilot attempts used; ${ledger.remaining()} remaining`,
      );
    }
    if (o.dryRun) return;
    if (ledger.remaining() === 0) throw new Error("Pilot attempt allowance is used up.");

    const accountId = await resolveAccountId();
    const runId = new Date().toISOString().replace(/[:.]/g, "-");
    gate = new DispatchGate({
      ledger,
      models: MODELS,
      runId,
      send: (modelId, options) => runModel(accountId, modelId, options),
    });
    mkdirSync(join(o.out, "html"), { recursive: true });
    mkdirSync(join(o.out, "screens"), { recursive: true });
    const start = await accountNeuronsToday(accountId);
    if (start.value === null)
      throw new Error(
        `Cannot read today's Workers AI usage (status ${start.status}); stopping before any generation.`,
      );
    const seed = randomInt(2 ** 31);
    const blindIds = shuffled(
      jobs.map((_, i) => "s" + String(i + 1).padStart(2, "0")),
      seed,
    );
    const meta = {
      runId,
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + RETENTION_DAYS * 864e5).toISOString(),
      ledger: o.ledger,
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
      blindSeed: seed,
      capacityChecks: [],
    };
    const rows = [];
    // Results are written after every job, so a restart loses nothing.
    const writeReports = () => {
      writeFileSync(join(o.out, "results.json"), JSON.stringify({ meta, rows }, null, 2) + "\n");
      writeFileSync(join(o.out, "results.csv"), toCsv(rows) + "\n");
      writeFileSync(join(o.out, "summary.md"), summaryMarkdown(meta, rows));
    };
    for (const [i, job] of jobs.entries()) {
      if (ledger.remaining() === 0) {
        meta.stoppedReason = `${job.id}: pilot attempt allowance used up`;
        console.log(`STOP before ${job.id}: pilot attempt allowance used up`);
        break;
      }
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
        blindId: blindIds[i],
        variant: job.variant.name,
        ref: job.variant.ref,
        promptVersion: job.variant.promptVersion,
        promptId: job.promptId,
        systemHash: job.systemHash,
        promptHash: job.promptHash,
        model: job.variant.model.id,
        bound: job.bound,
      };
      const t0 = Date.now();
      gate.authorize({
        id: job.id,
        ref: job.variant.ref,
        modelId: job.variant.model.id,
        messagesHash: job.messagesHash,
        bound: job.bound,
      });
      const r = await job.variant.proc.request(
        { type: "generate", promptId: job.promptId },
        job.id,
      );
      const m = r.metrics ?? {};
      const neurons = m.neurons ?? neuronsFromUsage(job.variant.model, m);
      if (r.ok) {
        job.html = r.html;
        writeFileSync(join(o.out, "html", `${row.blindId}.html`), r.html);
        Object.assign(row, {
          status: "ok",
          latencyMs: m.elapsedMs,
          inputTokens: m.inputTokens,
          outputTokens: m.outputTokens,
          neurons,
          htmlChars: r.html.length,
          fonts: fontsIn(r.html),
          photos: r.quality?.curated?.used?.length ?? 0,
          repairs: summarizeRepairs(r.quality),
        });
      } else {
        Object.assign(row, {
          status: "error",
          errorCode: r.code,
          latencyMs: m.elapsedMs ?? Date.now() - t0,
          inputTokens: m.inputTokens ?? null,
          outputTokens: m.outputTokens ?? null,
          neurons,
        });
      }
      // Unknown usage is charged at the worst-case bound.
      meta.runSpent += Number.isFinite(row.neurons) ? row.neurons : job.bound;
      rows.push(row);
      writeReports();
      console.log(
        `${row.id} ${row.variant} ${row.status}${row.errorCode ? " " + row.errorCode : ""} ${row.latencyMs}ms in ${row.inputTokens ?? "?"} out ${row.outputTokens ?? "?"} neurons ${row.neurons ?? "?"}`,
      );
      if (row.errorCode === "provider_limit" || row.errorCode === "model_unavailable") {
        meta.stoppedReason = `${row.id}: ${row.errorCode}`;
        break;
      }
    }
    meta.runSpent = Math.round(meta.runSpent * 100) / 100;

    if (o.render && rows.some((r) => r.status === "ok"))
      await render(jobs, rows, o.out, variants[0].csp);
    writeReports();
    writeFileSync(join(o.out, "index.html"), galleryHtml(rows));
    console.log(`Spent ~${meta.runSpent} neurons. Results in ${o.out}`);
  } finally {
    for (const v of variants) {
      v.proc?.stop();
      try {
        git("worktree", "remove", "--force", v.dir);
      } catch {
        // best effort; `git worktree prune` cleans up leftovers
      }
    }
    if (existsSync(worktreeRoot)) rmSync(worktreeRoot, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
