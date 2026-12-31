import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { publishable } from "../src/badge.mjs";
import { MAX_REPLIES_PER_DAY, readReply } from "../src/form-reply.mjs";
import worker, { handleForm, MAX_REPLY_BYTES } from "../src/forms-worker.mjs";
import { createPageBuilder } from "../src/public-page.mjs";
import { applyToProjection, SCHEMA_PROJECTION, SCHEMA_PUBLIC_FORMS } from "../src/publication.mjs";
import { publishingPorts } from "../src/publication-release.mjs";
import { FORMS_ORIGIN, FORMS_SITE_CSP, SITE_CSP } from "../src/site-csp.mjs";
import { fieldsVersion, formIdFor, publicForms } from "../src/site-forms.mjs";
import { d1Adapter } from "../src/workspace/publication.mjs";
import deployer from "../src/sites-deployer.mjs";
import { auditServing, needsReconcile, reconcile } from "../src/static-sites.mjs";
import { args, cloud, d1, world } from "./fixtures/static-cloud.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const PROJECT = "8f6a3a0e-5a0f-4b66-9a43-0d3f0c9a1b11";
const builder = (forms = true) =>
  createPageBuilder({ planOf: async () => "free", badge: publishable, forms });
const publish = (body, forms) =>
  builder(forms)(`<!doctype html><html><head><title>P</title></head><body>${body}</body></html>`, {
    owner: "a",
    projectId: PROJECT,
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

test("a form Liveward can't receive stays switched off", async () => {
  const off = async (body, forms) => {
    const page = await publish(body, forms);
    assert.doesNotMatch(page, /<form\b/i, body);
    assert.deepEqual(publicForms(page), []);
    assert.match(page, /This form isn’t available yet/);
  };
  await off(RSVP, false);
  for (const field of [
    '<input type="password">',
    '<input type="file">',
    "<label>Card number <input></label>",
    '<input name="card_pin">',
    '<input autocomplete="cc-number">',
    "<label>密码 <input></label>",
    "<p>No fields</p>",
    "<input name=x>".repeat(21),
  ])
    await off(`<form>${field}<button>Go</button></form>`);
  await off("<form><input name=a>");
  await off("<form><input name=a><form><input name=b></form></form>");
  await off("<!-- <form> --><form><input name=a></form>");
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
  const context = { owner: "a", projectId: PROJECT };
  const html = `<!doctype html><html><body>${RSVP}</body></html>`;
  const env = { PUBLIC_SITES: { prepare() {} } };
  assert.doesNotMatch(await publishingPorts(env).build(html, context), /<form\b/);
  assert.match(await publishingPorts({ ...env, SITE_FORMS: "on" }).build(html, context), /<form\b/);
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
    intent = params.get("reply");
    const request = new Request(FORMS_ORIGIN + path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: body ?? params.toString(),
    });
    const res = await handleForm(request, env, { fetch: send });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const stored = () => replies.prepare("SELECT * FROM form_replies").all();
  return { hooks, address, env, post, stored, seen, projection, op, page, replies, formId };
}
const ANSWERS = [
  ["f1", " Ana <b> "],
  ["f3", "1"],
  ["f4", "2"],
  ["f5", "1"],
  ["f6", "One\r\nTwo"],
];
const reply = (id = "a".repeat(32)) => [
  ...ANSWERS,
  ["reply", id],
  ["cf-turnstile-response", "proof"],
];

test("a reply is stored only after the check, once, in the form's own words", async () => {
  const s = await service();
  const first = await s.post(ANSWERS);
  assert.equal(first.status, 200);
  assert.match(first.text, /One quick check/);
  assert.match(first.text, /name="f1" value=" Ana &lt;b&gt; "/);
  assert.match(first.headers.get("Content-Security-Policy"), /script-src 'nonce-[0-9a-f]+' https/);
  assert.equal(s.stored().length, 0);
  assert.equal(s.seen.length, 0);
  const done = await s.post(reply());
  assert.match(done.text, /Thank you/);
  assert.match(done.text, /\/ana-and-tom\/"/);
  assert.match((await s.post(reply())).text, /Thank you/);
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
  assert.match((await s.post([...reply(), ["lw_extra", "x"]])).text, /Thank you/);
  assert.equal((await s.post([], { body: "f1=" + "x".repeat(MAX_REPLY_BYTES) })).status, 413);
  assert.equal((await s.post(ANSWERS, { headers: { "Content-Type": "text/plain" } })).status, 415);
  assert.equal(
    (await s.post(ANSWERS, { path: `/f/${"0".repeat(32)}/1/${"0".repeat(32)}` })).status,
    404,
  );
  assert.equal((await s.post(ANSWERS, { path: "/" })).status, 404);
  nothing();
  const refused = await service({ check: { success: false, "error-codes": ["timeout"] } });
  assert.match((await refused.post(reply())).text, /One quick check/);
  assert.equal(refused.stored().length, 0);
  const elsewhere = await service({ check: { hostname: "evil.example" } });
  await elsewhere.post(reply());
  assert.equal(elsewhere.stored().length, 0);
  const limited = await service({ limited: true });
  assert.equal((await limited.post(reply())).status, 429);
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
  refused(await s.post(reply()));
  refused(await s.post(ANSWERS));
  assert.equal((await s.post(ANSWERS, { path: s.address(swapped) })).status, 200);
  // The change arrives while the check itself is running.
  await update(RSVP, 3);
  s.hooks.checking = () => update(RSVP.replace("Fish", "Beef"), 4);
  refused(await s.post(reply()));
  await update(RSVP, 5);
  s.hooks.checking = () =>
    applyToProjection(s.projection, { ...s.op, epoch: 6, kind: "unpublish", revision_id: null });
  assert.equal((await s.post(reply())).status, 404);
  assert.equal(s.stored().length, 0);
  // An update that keeps the same questions doesn't lose the guest's answers.
  await update(RSVP, 7);
  s.hooks.checking = () => update("<h1>New title</h1>" + RSVP, 8);
  assert.match((await s.post(reply())).text, /Thank you/);
  assert.equal(s.stored().length, 1);
});

test("a form's daily limit holds, and old replies are deleted", async () => {
  const s = await service();
  const now = Date.now();
  const add = s.replies.prepare("INSERT INTO form_replies VALUES (?,?,1,?,'[]')");
  for (let n = 0; n < MAX_REPLIES_PER_DAY; n++) add.run(String(n).padStart(32, "0"), s.formId, now);
  assert.equal((await s.post(reply())).status, 503);
  assert.equal(s.stored().length, MAX_REPLIES_PER_DAY);
  s.replies.exec("UPDATE form_replies SET received_at = received_at - 86400001");
  assert.equal((await s.post(reply())).status, 200);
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
