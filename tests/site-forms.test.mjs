import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { publishable } from "../src/badge.mjs";
import { findReply, MAX_REPLIES_PER_DAY, readReply, storeReply } from "../src/form-reply.mjs";
import worker, { handleForm, MAX_REPLY_BYTES } from "../src/forms-worker.mjs";
import { openReply, SEAL_MS, sealReply } from "../src/form-seal.mjs";
import { createPageBuilder } from "../src/public-page.mjs";
import { formsPerWebsite, planLimit } from "../src/plan-capabilities.mjs";
import {
  applyToProjection,
  SCHEMA_PROJECTION,
  SCHEMA_PUBLIC_FORMS,
  validDocument,
} from "../src/publication.mjs";
import { publishingPorts } from "../src/publication-release.mjs";
import { FORMS_ORIGIN, FORMS_SITE_CSP, SITE_CSP } from "../src/site-csp.mjs";
import { fieldsVersion, formIdFor, publicForms } from "../src/site-forms.mjs";
import { validPrivateDocument } from "../src/workspace/document.mjs";
import { d1Adapter } from "../src/workspace/publication.mjs";
import deployer from "../src/sites-deployer.mjs";
import { auditServing, needsReconcile, reconcile } from "../src/static-sites.mjs";
import { args, cloud, d1, world } from "./fixtures/static-cloud.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const PROJECT = "8f6a3a0e-5a0f-4b66-9a43-0d3f0c9a1b11";
const builder = (forms = true) =>
  createPageBuilder({ planOf: async () => "free", badge: publishable, forms });
const CONTACT = "ana+rsvp@example.com";
const publish = (body, form = { contact: CONTACT }) =>
  builder()(`<!doctype html><html><head><title>P</title></head><body>${body}</body></html>`, {
    owner: "a",
    projectId: PROJECT,
    ...(form && { form }),
  });
const RSVP = `<form class="rsvp" action="https://evil.example/x" method="get" target="_top">
  <label for="who">Your name *</label><input id="who" name="full_name" required>
  <label>Email <input type="email" name="email"></label>
  <fieldset><legend>Will you come?</legend>
    <label><input type="radio" name="attend" value="y" required> Yes, of course</label>
    <label><input type="radio" name="attend" value="n"> Sorry, no</label></fieldset>
  <select name="meal" aria-label="Meal"><option value="">Choose</option><option>Fish</option><option value="v">Veg &amp; rice</option></select>
  <label><input type="checkbox" name="bus"> I need the bus</label>
  <input type="hidden" name="secret" value="x">
  <textarea name="songRequest" placeholder="Songs">  </textarea>
  <button name="go" formaction="https://evil.example/y">Send RSVP</button></form>`;

test("a form is published working, with the forms service as its only destination", async () => {
  const page = await publish(RSVP);
  const id = await formIdFor(PROJECT);
  assert.match(id, /^[0-9a-f]{32}$/);
  const version = await fieldsVersion(publicForms(page)[0].fields);
  assert.ok(page.includes(`method="post" action="${FORMS_ORIGIN}/f/${id}/1/${version}"`));
  assert.doesNotMatch(page, /evil\.example|type="hidden"|target=|full_name|name="go"|disabled/);
  assert.match(page, /<\/form>/);
  assert.match(page, /class="rsvp"/);
  assert.match(page, /Liveward stores them for up to 12 months/);
  assert.ok(page.includes(`contact ${CONTACT}.</p>`));
  assert.ok(page.includes(`<a href="${FORMS_ORIGIN}/privacy"`));
  assert.equal(publicForms(page)[0].contact, CONTACT);
  const [form] = publicForms(page);
  assert.deepEqual(JSON.parse(form.fields), [
    { n: "f1", t: "text", l: "Your name", r: 1 },
    { n: "f2", t: "email", l: "Email" },
    { n: "f3", t: "radio", l: "Will you come?", o: ["Yes, of course", "Sorry, no"], r: 1 },
    { n: "f4", t: "select", l: "Meal", o: ["Fish", "Veg & rice"] },
    { n: "f5", t: "checkbox", l: "I need the bus", o: ["Yes"] },
    { n: "f6", t: "textarea", l: "Songs" },
  ]);
  // The two headers differ only in where a form may go.
  assert.ok(FORMS_SITE_CSP.startsWith("sandbox allow-forms; "));
  assert.ok(FORMS_SITE_CSP.includes("; form-action " + FORMS_ORIGIN + ";"));
  assert.equal(
    FORMS_SITE_CSP.replace(" allow-forms", "").replace(FORMS_ORIGIN, "'none'"),
    SITE_CSP,
  );
});

test("a saved page at its size limit can still be published with its form on", async () => {
  const head = '<!doctype html><html lang="en"><head><title>P</title></head><body>' + RSVP + "<p>";
  const tail = "</p></body></html>";
  const saved = head + "x".repeat(160000 - head.length - tail.length) + tail;
  assert.ok(validPrivateDocument({ documentContractVersion: 1, html: saved }));
  for (const form of [undefined, { contact: CONTACT }]) {
    const page = await builder()(saved, { owner: "a", projectId: PROJECT, form });
    assert.ok(page.length > 160000);
    assert.ok(validDocument(page));
    assert.equal(publicForms(page).length, form ? 1 : 0);
  }
});

test("a form Liveward can't receive stays switched off", async () => {
  const off = async (body, form) => {
    const page = await publish(body, form);
    assert.doesNotMatch(page, /<form\b/i, body);
    assert.deepEqual(publicForms(page), []);
    assert.match(page, /This form isn’t available yet/);
  };
  await off(RSVP, null);
  for (const contact of ["", "me", 'a@b.c" x="', "a@b.com<script>"])
    await assert.rejects(publish(RSVP, { contact }), { code: "invalid" });
  for (const field of [
    '<input type="password">',
    '<input type="file">',
    "<label>Card number <input></label>",
    '<input name="card_pin">',
    '<input autocomplete="cc-number">',
    "<label>密码 <input></label>",
    "<label>Driver’s license <input></label>",
    '<input name="medical_history">',
    "<label>Current medications <input></label>",
    "<label>Health insurance <input></label>",
    "<label>病史 <input></label>",
    "<p>No fields</p>",
    "<input name=x>".repeat(21),
  ])
    await off(`<form>${field}<button>Go</button></form>`);
  await off("<form><input name=a>");
  await off("<form><input name=a><form><input name=b></form></form>");
  await off("<!-- <form> --><form><input name=a></form>");
});

test("a plan allows so many forms per website: one for everyone for now", async () => {
  const form = (label) => `<form><label>${label} <input></label><button>Go</button></form>`;
  for (const plan of ["free", "creator", "pro", "other", undefined, "toString"]) {
    assert.equal(formsPerWebsite(plan), 1);
    const build = createPageBuilder({ planOf: async () => plan, badge: (h) => h, forms: true });
    // The one form is the first that can work, and the rest say they are off.
    const html = `<!doctype html><html><head><title>P</title></head><body>${form("Password") + form("Name") + form("Email")}</body></html>`;
    const page = await build(html, { owner: "a", projectId: PROJECT, form: { contact: CONTACT } });
    assert.deepEqual(
      publicForms(page).map((f) => JSON.parse(f.fields)[0].l),
      ["Name"],
    );
    assert.equal(page.match(/This form isn’t available yet/g).length, 2);
    assert.equal(await build.readyForms(html, "a"), 1);
  }
  // How it works once forms are for paid plans only.
  const paid = { plans: ["creator", "pro"], limits: { free: 1, creator: 1, pro: 3 } };
  assert.deepEqual(
    ["free", "creator", "pro", "other"].map((plan) => planLimit(paid, plan)),
    [0, 1, 3, 0],
  );
});

test("saved markup can't pose as another website's form", async () => {
  const other = "f".repeat(32);
  const claim = `data-liveward-form-id="${other}" data-liveward-form-no="1" data-liveward-fields="[]"`;
  const page = await publish(`<form ${claim}><label>Name <input></label></form>`);
  assert.equal(publicForms(page).length, 1);
  assert.doesNotMatch(page, new RegExp(other));
  assert.match(page, /<button type="submit">Send<\/button>/);
  await assert.rejects(publish(`<p title='<form ${claim}'>x</p>`), {
    code: "unsupported_content",
  });
});

test("Studio turns forms on only by its own switch", async () => {
  const context = { owner: "a", projectId: PROJECT, form: { contact: CONTACT } };
  const html = `<!doctype html><html><body>${RSVP}</body></html>`;
  const env = { PUBLIC_SITES: { prepare() {} } };
  const FORM_REPLIES = { prepare() {} };
  // The switch needs the replies database too, and that one is never Studio's.
  for (const more of [
    {},
    { SITE_FORMS: "on" },
    { FORM_REPLIES },
    { SITE_FORMS: "on", FORM_REPLIES, DB: FORM_REPLIES },
  ]) {
    const ports = publishingPorts({ ...env, ...more });
    assert.equal(ports.forms, false);
    await assert.rejects(ports.build(html, context), { code: "invalid" });
    assert.doesNotMatch(await ports.build(html, { ...context, form: undefined }), /<form\b/);
  }
  const ports = publishingPorts({ ...env, SITE_FORMS: "on", FORM_REPLIES });
  assert.match(await ports.build(html, context), /<form\b/);
});

async function service({ limited = false, check = {} } = {}) {
  const sites = new DatabaseSync(":memory:");
  sites.exec(SCHEMA_PROJECTION + read("public-sites-migrations/0002_public_forms.sql"));
  const replies = new DatabaseSync(":memory:");
  replies.exec(read("form-replies-migrations/0001_form_replies.sql"));
  const projection = d1Adapter(d1(sites));
  const page = await publish(RSVP);
  const op = { site_id: "ana-and-tom", epoch: 1, kind: "publish", revision_id: "r1" };
  await applyToProjection(projection, op, page);
  const formId = await formIdFor(PROJECT);
  const address = (html) => new URL(/action="([^"]+)"/.exec(html)[1]).pathname;
  const seen = [];
  const env = {
    SITE_FORMS: "on",
    PUBLIC_SITES: d1(sites),
    FORM_REPLIES: d1(replies),
    VISITOR_LIMIT: { limit: async () => ({ success: !limited }) },
    FORM_LIMIT: { limit: async () => ({ success: true }) },
    TURNSTILE_SECRET_KEY: "secret",
    TURNSTILE_SITE_KEY: "sitekey",
  };
  let intent;
  let sealed;
  const hooks = {};
  const send = async (_url, init) => {
    await hooks.checking?.();
    seen.push(JSON.parse(init.body));
    return Response.json({
      success: true,
      hostname: new URL(FORMS_ORIGIN).hostname,
      action: "site-form",
      cdata: intent,
      challenge_ts: new Date().toISOString(),
      ...check,
    });
  };
  const post = async (fields, { path = address(page), body, headers } = {}) => {
    const params = new URLSearchParams(fields);
    const request = new Request(FORMS_ORIGIN + path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: body ?? params.toString(),
    });
    const res = await handleForm(request, env, { fetch: send });
    const text = await res.text();
    const next = /name="sealed" value="([^"]+)".* data-cdata="([^"]+)"/s.exec(text);
    if (next) [, sealed, intent] = next;
    return { status: res.status, headers: res.headers, text };
  };
  // The check page's own second step, for the answers it carries.
  const send2 = (options) =>
    post({ sealed: sealed ?? "", "cf-turnstile-response": "proof" }, options);
  const reply = async (fields = ANSWERS) => {
    await post(fields);
    return send2();
  };
  const stored = () => replies.prepare("SELECT * FROM form_replies").all();
  return {
    hooks,
    reply,
    send2,
    address,
    env,
    post,
    stored,
    seen,
    projection,
    op,
    page,
    replies,
    formId,
  };
}
const ANSWERS = [
  ["f1", " Ana <b> "],
  ["f3", "1"],
  ["f4", "2"],
  ["f5", "1"],
  ["f6", "One\r\nTwo"],
];
test("a reply is stored only after the check, once, in the form's own words", async () => {
  const s = await service();
  const first = await s.post(ANSWERS);
  assert.equal(first.status, 200);
  assert.match(first.text, /One quick check/);
  // Turnstile's script runs on this page, so the answers on it are sealed.
  assert.doesNotMatch(first.text, /Ana|rice|One\n|name="f1"/);
  assert.match(first.headers.get("Content-Security-Policy"), /script-src 'nonce-[0-9a-f]+' https/);
  assert.equal(s.stored().length, 0);
  assert.equal(s.seen.length, 0);
  const done = await s.send2();
  assert.match(done.text, /Thank you/);
  assert.match(done.text, /\/ana-and-tom\/"/);
  assert.match((await s.send2()).text, /Thank you/);
  const [row, more] = s.stored();
  assert.equal(more, undefined);
  assert.equal(row.form_id, s.formId);
  assert.deepEqual(JSON.parse(row.answers), [
    ["Your name", "Ana <b>"],
    ["Email", ""],
    ["Will you come?", "Yes, of course"],
    ["Meal", "Veg & rice"],
    ["I need the bus", "Yes"],
    ["Songs", "One\nTwo"],
  ]);
});

test("replies that fail a check store nothing", async () => {
  const s = await service();
  const nothing = () => assert.equal(s.stored().length, 0);
  assert.equal((await s.post([["f1", "Ana"]])).status, 422);
  assert.equal((await s.post([...ANSWERS, ["f2", "nope"]])).status, 422);
  assert.equal((await s.post([...ANSWERS, ["f3", "2"]])).status, 422);
  assert.match((await s.post([...ANSWERS, ["lw_extra", "x"]])).text, /Thank you/);
  assert.equal((await s.post([], { body: "f1=" + "x".repeat(MAX_REPLY_BYTES) })).status, 413);
  assert.equal((await s.post(ANSWERS, { headers: { "Content-Type": "text/plain" } })).status, 415);
  assert.equal(
    (await s.post(ANSWERS, { path: `/f/${"0".repeat(32)}/1/${"0".repeat(32)}` })).status,
    404,
  );
  assert.equal((await s.post(ANSWERS, { path: "/" })).status, 404);
  nothing();
  const refused = await service({ check: { success: false, "error-codes": ["timeout"] } });
  assert.match((await refused.reply()).text, /One quick check/);
  assert.equal(refused.stored().length, 0);
  const elsewhere = await service({ check: { hostname: "evil.example" } });
  await elsewhere.reply();
  assert.equal(elsewhere.stored().length, 0);
  const limited = await service({ limited: true });
  assert.equal((await limited.reply()).status, 429);
  assert.equal(limited.stored().length, 0);
  assert.equal(limited.seen.length, 0);
});

test("a form works only while its page is live and forms are on", async () => {
  const s = await service();
  const works = async () => (await s.post(ANSWERS)).status === 200;
  assert.ok(await works());
  // A replay of the same publish changes nothing.
  await applyToProjection(s.projection, s.op, s.page);
  assert.ok(await works());
  await applyToProjection(s.projection, {
    ...s.op,
    epoch: 2,
    kind: "unpublish",
    revision_id: null,
  });
  assert.equal(await works(), false);
  await applyToProjection(s.projection, s.op, s.page);
  assert.equal(await works(), false, "a late older publish doesn't reopen it");
  await applyToProjection(s.projection, { ...s.op, epoch: 3 }, s.page);
  assert.ok(await works());
  await applyToProjection(s.projection, { ...s.op, epoch: 4 }, await publish("<p>No form</p>"));
  assert.equal(await works(), false);
  await applyToProjection(s.projection, { ...s.op, epoch: 5 }, s.page);
  s.env.SITE_FORMS = "off";
  assert.equal((await s.post(ANSWERS)).status, 503);
});

test("answers are never stored under questions the guest didn't see", async () => {
  const s = await service();
  const update = async (html, epoch) => {
    const next = await publish(html);
    await applyToProjection(s.projection, { ...s.op, epoch }, next);
    return next;
  };
  const refused = (res) => {
    assert.equal(res.status, 409);
    assert.match(res.text, /Your answers were not sent\. Open the current form/);
    assert.match(res.text, /\/ana-and-tom\/"/);
    assert.equal(s.stored().length, 0);
  };
  // The guest passes the first step, then the owner swaps two choices.
  assert.equal((await s.post(ANSWERS)).status, 200);
  const swapped = await update(RSVP.replace("Yes, of course", "No, thanks"), 2);
  refused(await s.send2());
  refused(await s.post(ANSWERS));
  assert.equal((await s.post(ANSWERS, { path: s.address(swapped) })).status, 200);
  // The change arrives while the check itself is running.
  await update(RSVP, 3);
  s.hooks.checking = () => update(RSVP.replace("Fish", "Beef"), 4);
  refused(await s.reply());
  await update(RSVP, 5);
  s.hooks.checking = () =>
    applyToProjection(s.projection, { ...s.op, epoch: 6, kind: "unpublish", revision_id: null });
  assert.equal((await s.reply()).status, 404);
  assert.equal(s.stored().length, 0);
  // An update that keeps the same questions doesn't lose the guest's answers.
  await update(RSVP, 7);
  s.hooks.checking = () => update("<h1>New title</h1>" + RSVP, 8);
  assert.match((await s.reply()).text, /Thank you/);
  assert.equal(s.stored().length, 1);
});

test("a form's daily limit holds, and old replies are deleted", async () => {
  const s = await service();
  const now = Date.now();
  const add = s.replies.prepare("INSERT INTO form_replies VALUES (?,?,1,?,'[]')");
  for (let n = 0; n < MAX_REPLIES_PER_DAY; n++) add.run(String(n).padStart(32, "0"), s.formId, now);
  assert.equal((await s.reply()).status, 503);
  assert.equal(s.stored().length, MAX_REPLIES_PER_DAY);
  s.replies.exec("UPDATE form_replies SET received_at = received_at - 86400001");
  assert.equal((await s.reply()).status, 200);
  await worker.scheduled({ scheduledTime: now + 364.5 * 86400000 }, s.env);
  assert.equal(s.stored().length, 1);
});

test("empty forms and long answers are refused; the schema matches its migration", () => {
  const fields = [{ n: "f1", t: "text", l: "Name" }];
  assert.deepEqual(readReply(fields, new URLSearchParams("f1= ")).problems, ["The form is empty."]);
  assert.match(
    readReply(fields, new URLSearchParams({ f1: "x".repeat(501) })).problems[0],
    /too long/,
  );
  assert.equal(
    read("public-sites-migrations/0002_public_forms.sql"),
    SCHEMA_PUBLIC_FORMS.trimStart(),
  );
});

test("live sites keep the strict header until forms are switched on, and get it back after", async () => {
  const w = world();
  const c = cloud();
  w.put(1);
  const audit = (csp) => auditServing({ ...args(w, c), csp });
  assert.equal((await reconcile(args(w, c))).state, "deployed");
  assert.ok(c.state.rules.includes("Policy: " + SITE_CSP + "\n"));
  await audit(SITE_CSP);
  assert.equal(await needsReconcile(w.db, w.db), false, "forms off: nothing to redeploy");
  for (const csp of [FORMS_SITE_CSP, SITE_CSP]) {
    await audit(csp);
    assert.equal(await needsReconcile(w.db, w.db), true);
    assert.equal((await reconcile(args(w, c, { csp }))).state, "deployed");
    assert.ok(c.state.rules.includes("Policy: " + csp + "\n"));
    await audit(csp);
    assert.equal(await needsReconcile(w.db, w.db), false);
  }
});

test("only the publisher's own switch changes the header", async (t) => {
  const sent = async (SITE_FORMS) => {
    const w = world();
    const c = cloud();
    w.put(1);
    t.mock.method(globalThis, "fetch", async (url, init) => {
      const target = String(url).replace(
        "liveward-sites.liveward-studio.",
        "liveward-sites.example.",
      );
      return c.fetch(target, init);
    });
    t.mock.method(console, "log", () => {});
    const { accountId, token } = args(w, c);
    await deployer.scheduled(
      { scheduledTime: 0 },
      {
        PUBLIC_SITES: w.db,
        CLOUDFLARE_ACCOUNT_ID: accountId,
        SITES_DEPLOY_TOKEN: token,
        ...(SITE_FORMS && { SITE_FORMS }),
      },
    );
    return /Content-Security-Policy: (.+)/.exec(c.state.rules)[1];
  };
  assert.equal(await sent(), SITE_CSP);
  assert.equal(await sent("off"), SITE_CSP);
  assert.equal(await sent("on"), FORMS_SITE_CSP);
});

test("a reply counts as sent only when that very reply was stored", async () => {
  const s = await service();
  const db = s.env.FORM_REPLIES;
  const one = { id: "a".repeat(32), formId: s.formId, no: 1, answers: [["Name", "Ana"]], now: 1 };
  assert.equal(await findReply(db, one), "none");
  assert.equal(await storeReply(db, one), "stored");
  assert.equal(await storeReply(db, one), "stored");
  for (const other of [{ formId: "b".repeat(32) }, { no: 2 }, { answers: [["Name", "Tom"]] }])
    assert.equal(await storeReply(db, { ...one, ...other }), "conflict");
  assert.equal(s.stored().length, 1);
});

test("sealed answers open only for their form and questions, for an hour", async () => {
  const reply = { id: "a".repeat(32), answers: [["Name", "Zoë ".repeat(9000)]] };
  const sealed = await sealReply("secret", "form/1/v1", reply, 1000);
  assert.deepEqual(await openReply("secret", "form/1/v1", sealed, 1000), reply);
  const last = sealed.at(-5) === "A" ? "B" : "A";
  for (const [secret, form, text, now] of [
    ["other", "form/1/v1", sealed, 1000],
    ["secret", "form/2/v1", sealed, 1000],
    ["secret", "form/1/v2", sealed, 1000],
    ["secret", "form/1/v1", sealed.slice(0, -5) + last + sealed.slice(-4), 1000],
    ["secret", "form/1/v1", "", 1000],
    ["secret", "form/1/v1", sealed, 1000 + SEAL_MS],
  ])
    assert.equal(await openReply(secret, form, text, now), null);
  const s = await service();
  const res = await s.send2();
  assert.equal(res.status, 400);
  assert.match(res.text, /your answers were not sent/);
  // The longest answers a form takes still fit after sealing.
  const long = "“".repeat(3300);
  assert.match((await s.reply([...ANSWERS.slice(0, -1), ["f6", long]])).text, /Thank you/);
  assert.equal(JSON.parse(s.stored()[0].answers).at(-1)[1], long);
});

test("choices are checked the way the browser checks them", async () => {
  const page = await publish(`<form>
    <label>Days <select name="days" multiple required><option>Fri</option><option>Sat</option></select></label>
    <fieldset><legend>Terms</legend><label><input type="checkbox" name="t" required> I agree</label>
    <label><input type="checkbox" name="t"> Send me news</label></fieldset>
    <label><input type="checkbox" required> I am over 18</label></form>`);
  const fields = JSON.parse(publicForms(page)[0].fields);
  assert.deepEqual(fields, [
    { n: "f1", t: "select", l: "Days", o: ["Fri", "Sat"], m: 1, r: 1 },
    { n: "f2", t: "checkbox", l: "Terms", o: ["I agree", "Send me news"], q: [1] },
    { n: "f3", t: "checkbox", l: "I am over 18", o: ["Yes"], r: 1 },
  ]);
  const read = (query) => readReply(fields, new URLSearchParams(query));
  assert.deepEqual(read("f1=1&f1=2&f2=1&f3=1").answers, [
    ["Days", "Fri, Sat"],
    ["Terms", "I agree"],
    ["I am over 18", "Yes"],
  ]);
  assert.deepEqual(read("f1=1&f2=2&f3=1").problems, ["Tick “I agree” to continue."]);
  assert.equal(read("").problems.length, 3);
});

test("a stopped form takes nothing, not even a reply already being checked", async () => {
  const s = await service();
  const pause = (n) =>
    s.replies.exec(
      `INSERT INTO form_sites (form_id, paused) VALUES ('${s.formId}', ${n}) ON CONFLICT DO UPDATE SET paused = ${n}`,
    );
  pause(1);
  assert.match((await s.post(ANSWERS)).text, /isn’t taking replies/);
  pause(0);
  s.hooks.checking = () => pause(1);
  assert.match((await s.reply()).text, /isn’t taking replies/);
  assert.equal(s.stored().length, 0);
});

test("replies go 30 days after their form went offline, and never while it is live", async () => {
  const s = await service();
  const day = 86400000;
  const start = Date.now();
  const run = (n) => worker.scheduled({ scheduledTime: start + n * day }, s.env);
  const site = () => s.replies.prepare("SELECT * FROM form_sites").get();
  await s.reply();
  await run(40);
  assert.equal(s.stored().length, 1);
  const off = (epoch) =>
    applyToProjection(s.projection, { ...s.op, epoch, kind: "unpublish", revision_id: null });
  await off(2);
  await run(41);
  assert.equal(site().offline_at, start + 41 * day);
  // Back online in time: the count starts again.
  await applyToProjection(s.projection, { ...s.op, epoch: 3 }, s.page);
  await run(60);
  assert.equal(site().offline_at, null);
  await off(4);
  await run(61);
  await run(90);
  assert.equal(s.stored().length, 1);
  await run(91);
  assert.equal(s.stored().length, 0);
  assert.equal(site(), undefined);
  // If the public list can't be read, nothing is deleted.
  await applyToProjection(s.projection, { ...s.op, epoch: 5 }, s.page);
  s.hooks.checking = null;
  await s.reply();
  const broken = {
    ...s.env,
    PUBLIC_SITES: {
      prepare: () => ({
        bind: () => ({
          all: async () => {
            throw Error("down");
          },
        }),
      }),
    },
  };
  await assert.rejects(worker.scheduled({ scheduledTime: start + 200 * day }, broken));
  assert.equal(s.stored().length, 1);
});

test("the privacy page is served beside the forms", async () => {
  const res = await handleForm(new Request(FORMS_ORIGIN + "/privacy"), {});
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Up to 12 months/);
  // What California's law asks a notice to have, and New York's rules on
  // children (docs/V0.6-forms-privacy.md).
  for (const part of [
    /In effect from [A-Z][a-z]+ \d{1,2}, \d{4}/,
    /What is collected/,
    /Who gets your answers/,
    /Do Not Track/,
    /See, correct or delete/,
    /Don’t send us your answers again/,
    /We post any change on this page/,
    /under 18/,
  ])
    assert.match(text, part);
});
