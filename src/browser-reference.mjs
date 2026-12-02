// Browser Rendering fallback for bot-blocked reference sites.
//
// The browser path replaces ONLY the fetch step: the headless browser loads
// the page and returns rendered HTML, then the existing projection and
// measurement pipeline runs unchanged (same HTMLRewriter projection, same
// client-side measurement, same typed observations). It is fallback-only:
// the Worker fetch runs first and the browser is used only for 401/403/429
// responses. No screenshots are taken and no script contents, prose, URLs
// or assets from the page reach the model; the rendered HTML goes through
// the same inspectSnapshot path that strips scripts before counting.
//
// Budget (Cloudflare Workers Free, Browser Run pricing/limits docs,
// 2026-11-20 / 2026-11-28): 10 browser-minutes/day (600 browser-seconds),
// 3 concurrent browsers, 1 new browser every 20 seconds, 60-second idle
// timeout. Billing counts seconds from browser launch to close, and the
// free plan has no overage rate: exceeding the daily limit returns 429
// ("Browser time limit exceeded for today") until the next UTC day.
//
// Per-check estimate: no published per-page timing exists, so the estimate
// is built from the components of one check — browser launch ~1-2 s (cold
// session acquisition), DOMContentLoaded for a typical content page ~2-5 s,
// best-effort network-idle settle capped at 3 s, content serialization
// under 1 s — nominal ~5-8 s. The planning estimate is 10 s per check and
// the hard cap is 15 s per check, so the worst day is bounded well under
// the free tier (see BROWSER_DAILY_CAP_SECONDS).
import { websiteSource, ReferenceError } from "./references.mjs";

// Half the free tier (600 browser-seconds/day). Worst case the pilot allows
// 10 generations/day with at most 3 references each, and only the
// bot-blocked fraction ever reaches the browser: 30 checks x 10 s estimated
// = 300 s, exactly the cap. A check that runs to its 15 s hard cap can
// overshoot the cap by at most 5 s on the final check of the day
// (~305 s worst day), still about half the free tier. The cap is enforced
// in code (see src/ops.mjs readBrowserBudget) and fails closed while the
// migration that records actual seconds is unapplied.
export const BROWSER_FREE_TIER_SECONDS_PER_DAY = 600;
export const BROWSER_DAILY_CAP_SECONDS = 300;
export const BROWSER_ESTIMATED_SECONDS_PER_CHECK = 10;
// Total wall-clock budget for one browser check (launch + load + settle +
// capture). Bounds billed browser seconds per check even if the page or
// the launch hangs; the goto and settle timeouts below sit inside it.
export const BROWSER_CHECK_TIMEOUT_MS = 15000;
export const BROWSER_GOTO_TIMEOUT_MS = 10000;
export const BROWSER_SETTLE_TIMEOUT_MS = 3000;
// A real desktop Chrome user agent for a real headless Chrome. Bot
// mitigation keys on headless/default automation user agents; this string
// describes the browser that is actually running, and no other client
// identity is claimed.
export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

// Default launcher: Cloudflare's Puppeteer fork against the `browser`
// binding. Imported lazily so unit tests and the Worker-fetch path never
// load the library. The binding object comes from env.BROWSER.
export async function launchBrowser(binding) {
  const puppeteer = (await import("@cloudflare/puppeteer")).default;
  return puppeteer.launch(binding);
}

// Load one page in a headless browser and return its rendered HTML.
// `launch` is a zero-argument function returning a Puppeteer browser
// (injectable so tests can pass a fake; production passes
// () => launchBrowser(binding)). The browser is always closed, including
// on timeout or navigation failure: an unclosed session keeps billing
// until the 60-second idle timeout, so close-on-finally is a cost guard,
// not just hygiene. Only the serialized DOM is returned; the caller feeds
// it through the same inspectSnapshot/projection path as Worker HTML.
// Throws on launch failure, navigation failure, check timeout, or a final
// URL that fails public-URL validation (a redirect to a non-public host).
export async function fetchRenderedHtml(url, launch, options = {}) {
  const source = websiteSource(url);
  const gotoTimeoutMs = options.gotoTimeoutMs ?? BROWSER_GOTO_TIMEOUT_MS;
  const settleTimeoutMs = options.settleTimeoutMs ?? BROWSER_SETTLE_TIMEOUT_MS;
  const checkTimeoutMs = options.checkTimeoutMs ?? BROWSER_CHECK_TIMEOUT_MS;
  const started = Date.now();
  let browser = null;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Browser reference check timed out.")),
      checkTimeoutMs,
    );
  });
  try {
    const result = await Promise.race([
      (async () => {
        try {
          browser = await launch();
          const page = await browser.newPage();
          await page.setUserAgent(BROWSER_USER_AGENT);
          // DOMContentLoaded, not networkidle: many pages never go idle
          // (analytics, polling) and an unbounded idle wait would burn
          // browser seconds. Settle is a short best-effort wait afterwards.
          await page.goto(source, { waitUntil: "domcontentloaded", timeout: gotoTimeoutMs });
          try {
            await page.waitForNetworkIdle({ timeout: settleTimeoutMs });
          } catch {
            // Settle is best effort: a page that never idles is still
            // captured once DOMContentLoaded has fired.
          }
          const html = await page.content();
          // The browser follows redirects; re-validate the final URL with
          // the same public-URL rules as the entry URL before trusting it.
          let finalUrl;
          try {
            finalUrl = websiteSource(page.url());
          } catch {
            throw new ReferenceError(
              "Unsafe or unsupported website redirect.",
              422,
              "unsafe_redirect",
            );
          }
          return { html, finalUrl };
        } finally {
          // Always close, even when the outer race already timed out: the
          // inner work may still finish and must not leave a session
          // billing until its idle timeout.
          if (browser) {
            try {
              await browser.close();
            } catch {
              // Close is best effort; the session still idle-times out.
            }
            browser = null;
          }
        }
      })(),
      timeout,
    ]);
    // Actual elapsed seconds, rounded up to whole seconds: conservative
    // against Cloudflare's per-second daily totals, and the recorded value
    // self-calibrates the budget (see src/ops.mjs readBrowserBudget).
    return {
      ...result,
      browserSeconds: Math.max(1, Math.ceil((Date.now() - started) / 1000)),
    };
  } finally {
    clearTimeout(timer);
  }
}
