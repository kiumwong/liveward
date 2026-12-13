// Founder-approved, one-off model comparison (Dec 11, 2026): the same
// synthetic prompts through Cloudflare Workers AI (Gemma 4 26B, the app's
// default) and Google Gemini (gemini-3.5-flash-lite, the planned fallback).
// NOT part of CI or npm scripts: it makes live calls and uses free-tier
// quota. Prompts are synthetic; no customer content.
//
// Both providers get exactly what the app sends: generationMessages() with
// the default model, then generateText() for extraction and repair.
//
// Keys come from the environment (or a network secret the proxy adds):
//   CLOUDFLARE_AI_TOKEN  Workers AI Read token
//   GEMINI_API_KEY       Google AI Studio key
// Usage: node scripts/compare-models.mjs <out-dir> [count] [start] [providers]
//   start      1-based first prompt (default 1)
//   providers  "both" (default), "cloudflare" or "gemini". Run Cloudflare
//              prompts a few at a time and check the account's remaining
//              free daily neurons between runs, so the production reserve
//              for the app's 25 daily attempts is never used.
// Results are appended to <out-dir>/results.json, one entry per call.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { MODELS, generationMessages, generateText } from "../src/generation.mjs";
import { FALLBACK_PROVIDERS } from "../src/providers.mjs";

const ACCOUNT = "3ebd6e1ef3ec9a510212708e40c49302";
const out = process.argv[2];
const count = Number(process.argv[3] ?? 10);
const startAt = Number(process.argv[4] ?? 1);
const which = process.argv[5] ?? "both";
if (!["both", "cloudflare", "gemini"].includes(which))
  throw Error("providers: both|cloudflare|gemini");
if (!out) throw Error("Usage: node scripts/compare-models.mjs <out-dir> [count]");

export const PROMPTS = [
  "A neighborhood coffee shop in Portland called Ember & Oak, with a seasonal menu, opening hours and a cozy community vibe.",
  "A family-run Italian restaurant, Nonna Lucia's, offering handmade pasta, catering and online reservations by phone.",
  "A freelance wedding photographer based in Austin who shoots documentary-style weddings and elopements.",
  "A small yoga studio, Still Water Yoga, with beginner classes, a weekly schedule and an intro offer.",
  "A licensed plumber serving the Denver metro area, 24/7 emergency service, upfront pricing.",
  "An independent bookstore with author events, staff picks and a kids' corner.",
  "A dog grooming salon called Pawsh, with service packages, prices and a booking phone number.",
  "A boutique accounting firm helping freelancers and small businesses with taxes and bookkeeping.",
  "A florist specializing in sustainable, locally grown wedding and event flowers.",
  "A personal trainer offering one-on-one coaching, small-group sessions and nutrition plans.",
];

const auth = (value) => (value ? { Authorization: "Bearer " + value } : {});

function cloudflareRunner() {
  return {
    async run(id, options) {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/${id}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...auth(process.env.CLOUDFLARE_AI_TOKEN),
          },
          body: JSON.stringify(options),
          signal: AbortSignal.timeout(180000),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) {
        const e = Error("cloudflare status " + res.status);
        e.status = res.status;
        throw e;
      }
      return data.result;
    },
  };
}

function geminiRunner(provider) {
  return {
    async run(id, options) {
      const res = await fetch(provider.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(process.env.GEMINI_API_KEY) },
        body: JSON.stringify({
          model: provider.model.id,
          messages: options.messages,
          [provider.tokenParam]: provider.model.max,
          stream: false,
          ...provider.requestExtras,
        }),
        signal: AbortSignal.timeout(180000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const e = Error("gemini status " + res.status);
        e.status = res.status;
        throw e;
      }
      return data;
    },
  };
}

async function one(name, runner, model, messages) {
  const start = Date.now();
  try {
    const r = await generateText(runner, model, messages);
    return {
      name,
      ok: true,
      html: r.html,
      metrics: r.metrics,
      repairs: r.quality?.total ?? 0,
      ms: Date.now() - start,
    };
  } catch (e) {
    return {
      name,
      ok: false,
      code: e.code ?? e.message,
      metrics: e.metrics ?? null,
      ms: Date.now() - start,
    };
  }
}

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require(
    require("node:child_process").execSync("npm root -g").toString().trim() + "/playwright",
  ));
}

await mkdir(out, { recursive: true });
const gemini = FALLBACK_PROVIDERS.gemini;
const cf = MODELS.gemma;
// Same messages for both, as in the app's fallback path.
const geminiModel = { ...gemini.model };
const results = JSON.parse(await readFile(join(out, "results.json"), "utf8").catch(() => "[]"));
const browser = await chromium.launch();
for (const [k, prompt] of PROMPTS.slice(startAt - 1, startAt - 1 + count).entries()) {
  const i = startAt - 1 + k;
  const messages = generationMessages(prompt, null, cf);
  const pair = await Promise.all([
    which !== "gemini" ? one("cloudflare-gemma", cloudflareRunner(), cf, messages) : null,
    which !== "cloudflare"
      ? one("gemini-flash-lite", geminiRunner(gemini), geminiModel, messages)
      : null,
  ]).then((list) => list.filter(Boolean));
  for (const r of pair) {
    const base = join(out, String(i + 1).padStart(2, "0") + "-" + r.name);
    if (r.ok) {
      await writeFile(base + ".html", r.html);
      for (const [label, viewport] of [
        ["desktop", { width: 1440, height: 900 }],
        ["mobile", { width: 390, height: 844 }],
      ]) {
        const page = await browser.newPage({ viewport });
        await page.setContent(r.html, { waitUntil: "load" });
        await page.screenshot({ path: base + "-" + label + ".png", fullPage: label === "desktop" });
        await page.close();
      }
    }
    const { html, ...summary } = r;
    results.push({
      prompt: i + 1,
      promptVersion: "app generationMessages @ " + (process.env.PROMPT_VERSION ?? "branch head"),
      at: new Date().toISOString(),
      ...summary,
      bytes: html?.length ?? 0,
    });
    console.log(i + 1, r.name, r.ok ? "ok" : "failed " + r.code, Math.round(r.ms / 1000) + "s");
  }
}
await browser.close();
await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2));
