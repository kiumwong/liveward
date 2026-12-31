import assert from "node:assert/strict";
import test from "node:test";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { FORM_BRIEF, generationMessages, MODELS } from "../src/generation.mjs";
import { markForms } from "../src/site-forms.mjs";
import { publicationApp, studio, uid } from "./fixtures/publication-app.mjs";

// Studio asks for a real form only where its owner can turn it on. Mocked model.

// Follows FORM_BRIEF to the letter.
const FORM = `<section id="rsvp"><h2>RSVP</h2><form>
<label>Your name <input type="text" name="name" required></label>
<label for="mail">Email</label><input id="mail" type="email" name="email" required>
<fieldset><legend>Will you come?</legend><label><input type="radio" name="come" required> Yes</label>
<label><input type="radio" name="come"> No</label></fieldset>
<label>Guests <input type="number" name="guests" min="1" max="6"></label>
<label>Message <textarea name="message"></textarea></label>
<button type="submit">Send RSVP</button></form></section>`;
const PAGE = `<!doctype html><html lang="en"><head><title>Ana and Tom</title></head><body>${FORM}</body></html>`;

const system = (...args) => generationMessages("A wedding", null, MODELS.qwen, [], [], ...args)[0];

test("the brief allows a form only when forms can work", () => {
  const photos = { assets: { fetch() {} } };
  for (const options of [null, photos]) {
    const off = system(options).content;
    assert.equal(system(options, false).content, off);
    assert.equal(system(options, "on").content, off, "only an exact true switches it");
    assert.match(off, /no scripts, forms, iframes/);
    assert.match(off, /forms have no backend/);
    assert.ok(!off.includes(FORM_BRIEF));
    const on = system(options, true).content;
    assert.ok(on.includes(FORM_BRIEF));
    assert.match(on, /CSS only: no scripts, iframes, video/);
    assert.doesNotMatch(on, /no scripts, forms|forms have no backend/);
    // Nothing else differs.
    assert.equal(
      on
        .replace("\n\n" + FORM_BRIEF, "")
        .replace("no scripts, iframes", "no scripts, forms, iframes"),
      off.replace(/ Contact and newsletter forms have no backend[^.]*\./, ""),
    );
  }
});

test("a form written the way the brief asks can be turned on", () => {
  const [form] = markForms(PAGE, "ana@example.com").forms;
  assert.deepEqual(
    form.fields.map((f) => [f.l, f.t, f.r ?? 0]),
    [
      ["Your name", "text", 1],
      ["Email", "email", 1],
      ["Will you come?", "radio", 1],
      ["Guests", "number", 0],
      ["Message", "textarea", 0],
    ],
  );
});

test("signed-in Create uses the forms brief only with publishing and forms both on", async (t) => {
  const f = await publicationApp(t, { forms: true });
  const ask = async (publishing, env) => {
    let brief;
    const stage = (status) => async (ctx) => ({ ...ctx, accountId: f.a, status });
    const router = createAccountWorkspaceCandidateRouter({
      mode: "test",
      studioOrigin: studio,
      key: new Uint8Array(32).fill(7),
      ledgerForRequest: () => ({
        reserve: async (ctx) => ({ ...(await stage("reserved")(ctx)), day: "2026-12-31" }),
        claim: stage("claimed"),
        finish: stage("settled"),
      }),
      readQuota() {},
      provider: {
        async run(id, options) {
          brief = options.messages[0].content;
          return {
            choices: [{ finish_reason: "stop", message: { content: PAGE } }],
            usage: { prompt_tokens: 200, completion_tokens: 100 },
          };
        },
      },
      publishing,
    });
    const res = await router(
      new Request(studio + "/api/generate", {
        method: "POST",
        headers: {
          Origin: studio,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Operation": uid(),
          "X-Liveward-Account-Ref": f.refs[1],
          Cookie: f.cookie(1),
        },
        body: JSON.stringify({ prompt: "A wedding site with an RSVP form" }),
      }),
      { DB: f.db, WORKSPACE_MOUNT_ENABLED: "true", ...env },
    );
    assert.ok(brief, JSON.stringify([res.status, await res.clone().text()]));
    const { html } = await res.json();
    return [brief.includes(FORM_BRIEF), /<form>/.test(html ?? "")];
  };
  const on = { WORKSPACE_PUBLISHING: "on" };
  assert.deepEqual(await ask(f.publishing, on), [true, true]);
  assert.equal((await ask({ ...f.publishing, forms: false }, on))[0], false);
  assert.equal((await ask(f.publishing, { WORKSPACE_PUBLISHING: "paused" }))[0], false);
  assert.equal((await ask(null, on))[0], false);
});
