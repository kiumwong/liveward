// The forms service (docs/V0.6-forms.md): receives form replies from published
// sites. Its own Worker on its own address, configured by wrangler.forms.jsonc.
// It reads the public site list, writes only the replies database, and never
// reaches Studio, accounts or drafts.
//
// A published page runs no script, so the spam check can't be on it. The page
// posts here (1), this shows a short check page that carries the answers along
// encrypted (form-seal.mjs), and that page posts again with proof that a person
// is there (2). Nothing is stored before the proof is verified.
//
// Logs carry fixed codes only: never an answer, address or visitor.
import { verifyTurnstile } from "./auth/turnstile.mjs";
import { expireReplies, findReply, isPaused, readReply, storeReply } from "./form-reply.mjs";
import { openReply, sealReply } from "./form-seal.mjs";
import { FORMS_ORIGIN, SITES_ORIGIN } from "./site-csp.mjs";
import { escapeHtml, fieldsVersion, TRAP } from "./site-forms.mjs";

export const MAX_REPLY_BYTES = 65536;
// The sealed answers also hold the questions, and are longer as text.
const MAX_SEALED_BYTES = 3 * MAX_REPLY_BYTES;
const PATH = /^\/f\/([0-9a-f]{32})\/([1-3])\/([0-9a-f]{32})$/;
const ACTION = "site-form";
const TURNSTILE = "https://challenges.cloudflare.com";

const STYLE =
  "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f4f0;color:#1f2421;" +
  "font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}main{box-sizing:border-box;width:100%;" +
  "max-width:520px;padding:32px 24px}h1{font-size:28px;line-height:1.2;margin:0 0 12px}h2{font-size:19px;margin:24px 0 4px}p,ul{margin:0 0 16px}" +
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
const expired = (site) =>
  page(
    400,
    "Please send your answers again",
    "<p>This page can’t be used any more, and your answers were not sent. Go back to the form and send it again.</p>" +
      backTo(site),
  );
const tooLong = () =>
  page(413, "Your answers are too long", "<p>Go back, shorten them and send again.</p>");
const thanks = (site) => page(200, "Thank you", "<p>Your answers were sent.</p>" + backTo(site));

// Returns { text, size }, or null when it is too long or not text.
async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return { text: "", size: 0 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), size };
      size += value.byteLength;
      if (size > MAX_SEALED_BYTES) break;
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

async function checkPage(env, form, answers, now) {
  const id = hex(16);
  const sealed = await sealReply(env.TURNSTILE_SECRET_KEY, form, { id, answers }, now);
  return page(
    200,
    "One quick check",
    `<p>We’re making sure you’re a person. This usually takes a moment, and then your answers are sent.</p>` +
      `<form method="post" id="reply"><input type="hidden" name="sealed" value="${sealed}">` +
      `<div class="cf-turnstile" data-sitekey="${escapeHtml(env.TURNSTILE_SITE_KEY)}"` +
      ` data-action="${ACTION}" data-cdata="${id}" data-callback="lwSend" data-error-callback="lwFail"></div></form>` +
      `<p id="problem" role="alert"></p><noscript><p>Turn on JavaScript to send your answers.</p></noscript>`,
    "<script>let sent=false;" +
      'function lwSend(){if(sent)return;sent=true;document.getElementById("reply").submit()}' +
      'function lwFail(){document.getElementById("problem").textContent="The check didn’t load. Your answers were not sent. Reload this page to try again."}' +
      `</script><script src="${TURNSTILE}/turnstile/v0/api.js" async defer></script>`,
  );
}

// The guest's answers, before the check: read, sealed and shown nowhere.
async function firstStep(env, { fields, params, binding, formId, site, now }) {
  // A bot filled in the field people can't see. Don't tell it.
  if (params.get(TRAP)) return thanks(site);
  if (await isPaused(env.FORM_REPLIES, formId)) return closed();
  const { answers, problems } = readReply(fields, params);
  if (problems)
    return page(
      422,
      "Check your answers",
      `<ul>${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` +
        "<p>Your answers were not sent. Go back to change them.</p>",
    );
  return checkPage(env, binding, answers, now);
}

// Linked beside every working form. It is served here, not by Studio, so it is
// public only once forms are. Every sentence must match what the code does, and
// the reasons for each part are in docs/V0.6-forms-privacy.md. Change the date
// with the words, and set it on the day forms go live.
const PRIVACY_DATE = "January 1, 2027";
const privacy = () =>
  page(
    200,
    "Form privacy",
    `<p>This notice covers forms on websites made with Liveward. In effect from ${PRIVACY_DATE}.</p>` +
      "<h2>What is collected</h2><p>What you type or choose in the form, such as your name, email address, phone number or message, and the time you sent it.</p>" +
      "<p>We also use your network address for a moment to limit spam. We don’t store it with your answers. Our spam check, Cloudflare Turnstile, looks at your network address and browser details to confirm you’re a person. Cloudflare also uses them to get better at spotting bots. See the " +
      '<a href="https://www.cloudflare.com/turnstile-privacy-policy/">Turnstile Privacy Addendum</a>.</p>' +
      "<h2>Who gets your answers</h2><p>The owner of the website you sent the form from. They decide how to use your answers. Liveward stores the answers for them, and our hosting provider, Cloudflare, processes them for us. We may also have to share them if the law requires it.</p>" +
      "<p>Liveward doesn’t sell your answers or use them for ads.</p>" +
      "<h2>Tracking</h2><p>Liveward doesn’t follow you across other websites, so we do nothing different when your browser sends a “Do Not Track” signal.</p>" +
      "<h2>How long we keep them</h2><p>Up to 12 months. We delete them sooner if the owner does, or 30 days after the form goes offline. Deleted answers can stay in backups for up to 30 more days. The owner may keep their own copy.</p>" +
      "<h2>See, correct or delete your answers</h2><p>Ask the owner. Their contact address is next to the form. To correct an answer, have it deleted and send the form again. If they don’t reply, email us the address of the website, the contact address next to the form and about when you sent it. Don’t send us your answers again. We may need to check that they are yours.</p>" +
      "<h2>What not to send</h2><p>Never send passwords, card or bank details, identity numbers or health details through these forms.</p>" +
      "<h2>Children and teens</h2><p>These forms aren’t for websites aimed at people under 18. If you think a child has sent one, email us and we’ll delete it.</p>" +
      "<h2>Changes</h2><p>We post any change on this page with a new date.</p>" +
      '<h2>Contact Liveward</h2><p>Email <a href="mailto:job1000@muse.ai">job1000@muse.ai</a> with a privacy question, or to report a form.</p>',
  );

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
  if (url.pathname === "/privacy" && request.method === "GET") return privacy();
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
  if (body === null) return tooLong();
  const form = await findForm(env.PUBLIC_SITES, formId, no);
  if (!form) return closed();
  const site = form.site_id;
  // The owner changed the questions after this guest opened the page.
  if ((await fieldsVersion(form.fields)) !== version) return changed(site);
  const fields = JSON.parse(form.fields);
  const params = new URLSearchParams(body.text);
  const binding = `${formId}/${no}/${version}`;
  const sealed = params.get("sealed");
  if (sealed === null) {
    if (body.size > MAX_REPLY_BYTES) return tooLong();
    return firstStep(env, { fields, params, binding, formId, site, now: now() });
  }
  const opened = await openReply(env.TURNSTILE_SECRET_KEY, binding, sealed, now());
  if (!opened) return expired(site);
  const { id, answers } = opened;
  const reply = { id, formId, no, answers };
  const proof = params.get("cf-turnstile-response");
  if (!proof) return checkPage(env, binding, answers, now());
  // Sent twice, for example by a double tap: already stored.
  if ((await findReply(env.FORM_REPLIES, reply)) === "stored") return thanks(site);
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
    if ((await findReply(env.FORM_REPLIES, reply)) === "stored") return thanks(site);
    return checkPage(env, binding, answers, now());
  }
  // The page may have changed or gone while the check ran. The two databases
  // share no transaction, so a change in the instant after this read is missed.
  const current = await findForm(env.PUBLIC_SITES, formId, no);
  if (!current) return closed();
  if (current.fields !== form.fields) return changed(site);
  const outcome = await storeReply(env.FORM_REPLIES, { ...reply, now: now() });
  if (outcome === "stored") return thanks(site);
  if (outcome === "conflict") return expired(site);
  if (await isPaused(env.FORM_REPLIES, formId)) return closed();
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
  // Daily, with forms off too: what the form's notice says about how long
  // replies are kept.
  async scheduled(event, env) {
    if (
      typeof env?.FORM_REPLIES?.prepare === "function" &&
      typeof env.PUBLIC_SITES?.prepare === "function"
    )
      await expireReplies(env.FORM_REPLIES, env.PUBLIC_SITES, event.scheduledTime);
  },
};
