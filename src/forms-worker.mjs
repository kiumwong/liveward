// The forms service (docs/V0.6-forms.md): receives form replies from published
// sites. Its own Worker on its own address, configured by wrangler.forms.jsonc.
// It reads the public site list, writes only the replies database, and never
// reaches Studio, accounts or drafts.
//
// A published page runs no script, so the spam check can't be on it. The page
// posts here (1), this shows a short check page that carries the answers along,
// and that page posts again with proof that a person is there (2). Nothing is
// stored before the proof is verified.
//
// Logs carry fixed codes only: never an answer, address or visitor.
import { verifyTurnstile } from "./auth/turnstile.mjs";
import { readReply, replyExists, storeReply } from "./form-reply.mjs";
import { FORMS_ORIGIN, SITES_ORIGIN } from "./site-csp.mjs";
import { escapeHtml, fieldsVersion, TRAP } from "./site-forms.mjs";

export const MAX_REPLY_BYTES = 65536;
export const REPLY_DAYS = 365;
const PATH = /^\/f\/([0-9a-f]{32})\/([1-3])\/([0-9a-f]{32})$/;
const REPLY_ID = /^[0-9a-f]{32}$/;
const ACTION = "site-form";
const TURNSTILE = "https://challenges.cloudflare.com";

const STYLE =
  "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f4f0;color:#1f2421;" +
  "font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}main{box-sizing:border-box;width:100%;" +
  "max-width:520px;padding:32px 24px}h1{font-size:28px;line-height:1.2;margin:0 0 12px}p,ul{margin:0 0 16px}" +
  "a{color:#1f2421}";

const hex = (n) =>
  [...crypto.getRandomValues(new Uint8Array(n))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

function page(status, title, body, script = "") {
  const nonce = hex(16);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style nonce="${nonce}">${STYLE}</style></head><body><main><h1>${title}</h1>${body}</main>${script.replaceAll("<script", `<script nonce="${nonce}"`)}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          `default-src 'none'; script-src 'nonce-${nonce}' ${TURNSTILE}; style-src 'nonce-${nonce}'; ` +
          `frame-src ${TURNSTILE}; connect-src ${TURNSTILE}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}

const backTo = (site) =>
  site ? `<p><a href="${SITES_ORIGIN}/${escapeHtml(site)}/">Back to the website</a></p>` : "";
const closed = (status = 404) =>
  page(status, "This form isn’t taking replies", "<p>Your answers were not sent.</p>");
const later = (site, status = 503) =>
  page(
    status,
    "Please try again",
    "<p>Your answers were not sent. Go back and try again in a few minutes.</p>" + backTo(site),
  );
const changed = (site) =>
  page(
    409,
    "This form has changed",
    "<p>Your answers were not sent. Open the current form and fill it in again.</p>" + backTo(site),
  );
const thanks = (site) => page(200, "Thank you", "<p>Your answers were sent.</p>" + backTo(site));

// Returns the text, or null when it is too long or not text.
async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_REPLY_BYTES) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // Not text: refused below.
  }
  await reader.cancel().catch(() => {});
  return null;
}

// Only while the exact page that carries the form is live: unpublishing,
// updating and takedown all stop it with nothing else to do.
const findForm = (db, formId, no) =>
  db
    .prepare(
      `SELECT f.site_id, f.fields FROM public_forms f JOIN public_sites s
        ON s.site_id = f.site_id AND s.epoch = f.epoch AND s.state = 'live'
        WHERE f.form_id = ?1 AND f.form_no = ?2`,
    )
    .bind(formId, no)
    .first();

function checkPage(fields, params, siteKey, id) {
  let hidden = `<input type="hidden" name="reply" value="${id}">`;
  for (const { n } of fields)
    for (const value of params.getAll(n))
      if (value) hidden += `<input type="hidden" name="${n}" value="${escapeHtml(value)}">`;
  return page(
    200,
    "One quick check",
    `<p>We’re making sure you’re a person. This usually takes a moment, and then your answers are sent.</p>` +
      `<form method="post" id="reply">${hidden}<div class="cf-turnstile" data-sitekey="${escapeHtml(siteKey)}"` +
      ` data-action="${ACTION}" data-cdata="${id}" data-callback="lwSend" data-error-callback="lwFail"></div></form>` +
      `<p id="problem" role="alert"></p><noscript><p>Turn on JavaScript to send your answers.</p></noscript>`,
    "<script>let sent=false;" +
      'function lwSend(){if(sent)return;sent=true;document.getElementById("reply").submit()}' +
      'function lwFail(){document.getElementById("problem").textContent="The check didn’t load. Your answers were not sent. Reload this page to try again."}' +
      `</script><script src="${TURNSTILE}/turnstile/v0/api.js" async defer></script>`,
  );
}

const ready = (env) =>
  env?.SITE_FORMS === "on" &&
  typeof env.PUBLIC_SITES?.prepare === "function" &&
  typeof env.FORM_REPLIES?.prepare === "function" &&
  typeof env.VISITOR_LIMIT?.limit === "function" &&
  typeof env.FORM_LIMIT?.limit === "function" &&
  typeof env.TURNSTILE_SECRET_KEY === "string" &&
  typeof env.TURNSTILE_SITE_KEY === "string";

export async function handleForm(request, env, { now = Date.now, fetch: send } = {}) {
  const url = new URL(request.url);
  const match = PATH.exec(url.pathname);
  if (!match || url.search) return closed();
  if (request.method !== "POST") {
    const res = closed(405);
    res.headers.set("Allow", "POST");
    return res;
  }
  if (!ready(env)) return closed(503);
  const [, formId, number, version] = match;
  const no = Number(number);
  const visitor = request.headers.get("CF-Connecting-IP") ?? "unknown";
  for (const [limiter, key] of [
    [env.VISITOR_LIMIT, visitor],
    [env.FORM_LIMIT, formId],
  ])
    if (!(await limiter.limit({ key })).success) return later(null, 429);
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type)) return closed(415);
  const body = await readBody(request);
  if (body === null)
    return page(413, "Your answers are too long", "<p>Go back, shorten them and send again.</p>");
  const form = await findForm(env.PUBLIC_SITES, formId, no);
  if (!form) return closed();
  const site = form.site_id;
  // The owner changed the questions after this guest opened the page.
  if ((await fieldsVersion(form.fields)) !== version) return changed(site);
  const fields = JSON.parse(form.fields);
  const params = new URLSearchParams(body);
  // A bot filled in the field people can't see. Don't tell it.
  if (params.get(TRAP)) return thanks(site);
  const { answers, problems } = readReply(fields, params);
  if (problems)
    return page(
      422,
      "Check your answers",
      `<ul>${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` +
        "<p>Your answers were not sent. Go back to change them.</p>",
    );
  const id = params.get("reply");
  const proof = params.get("cf-turnstile-response");
  if (!REPLY_ID.test(id ?? "") || !proof)
    return checkPage(fields, params, env.TURNSTILE_SITE_KEY, hex(16));
  // Sent twice, for example by a double tap: already stored.
  if (await replyExists(env.FORM_REPLIES, id)) return thanks(site);
  const check = await verifyTurnstile(proof, {
    secret: env.TURNSTILE_SECRET_KEY,
    studioOrigin: FORMS_ORIGIN,
    action: ACTION,
    intent: id,
    now: now(),
    ...(send && { fetch: send }),
  });
  if (check.status === "unavailable") {
    console.error(JSON.stringify({ forms: "check_unavailable" }));
    return later(site);
  }
  if (check.status !== "verified") {
    // The proof works once, so the second of two fast sends is refused.
    if (await replyExists(env.FORM_REPLIES, id)) return thanks(site);
    return checkPage(fields, params, env.TURNSTILE_SITE_KEY, hex(16));
  }
  // The page may have changed or gone while the check ran. The two databases
  // share no transaction, so a change in the instant after this read is missed.
  const current = await findForm(env.PUBLIC_SITES, formId, no);
  if (!current) return closed();
  if (current.fields !== form.fields) return changed(site);
  if (await storeReply(env.FORM_REPLIES, { id, formId, no, answers, now: now() }))
    return thanks(site);
  console.log(JSON.stringify({ forms: "limit_reached" }));
  return later(site);
}

export default {
  async fetch(request, env) {
    try {
      return await handleForm(request, env);
    } catch {
      console.error(JSON.stringify({ forms: "failed" }));
      return later(null);
    }
  },
  // Daily: replies are kept for at most a year, as the form's notice says.
  // It runs with forms off too.
  async scheduled(event, env) {
    if (typeof env?.FORM_REPLIES?.prepare !== "function") return;
    await env.FORM_REPLIES.prepare("DELETE FROM form_replies WHERE received_at < ?1")
      .bind(event.scheduledTime - REPLY_DAYS * 86400000)
      .run();
  },
};
