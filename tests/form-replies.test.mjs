import assert from "node:assert/strict";
import test from "node:test";
import { repliesCsv } from "../public/replies-screen.mjs";
import { storeReply } from "../src/form-reply.mjs";
import { formIdFor, publicForms } from "../src/site-forms.mjs";
import { createFormReplies } from "../src/workspace/form-replies.mjs";
import { d1 } from "./fixtures/static-cloud.mjs";
import { publicationApp, uid } from "./fixtures/publication-app.mjs";

// The owner's side of form replies, through the real Studio requests. Offline.

const PAGE =
  "<html><body><form><label>Name <input required></label><button>Send</button></form></body></html>";
const CONTACT = "ana@example.com";
const hex = (n) => n.toString(16).padStart(32, "0");

async function live(t, form = { contact: CONTACT }) {
  const f = await publicationApp(t, { forms: true });
  const { id, rev } = f.project(f.a, PAGE);
  let epoch = 0;
  const publish = async (choice, revisionId = rev) => {
    const page = await f.call(1, id, "/review", {
      revisionId,
      ...(choice && { form: choice }),
    });
    const out = await f.call(1, id, "", {
      operationId: uid(),
      kind: "publish",
      expectedEpoch: epoch,
      revisionId,
      digest: page.digest,
      ...(epoch === 0 && { address: "ana-and-tom" }),
      ...(choice && { form: choice }),
    });
    epoch++;
    return { page, out };
  };
  const first = await publish(form);
  const formId = await formIdFor(id);
  const add = (n, at, name = "Guest " + n) =>
    storeReply(d1(f.replies), { id: hex(n), formId, no: 1, answers: [["Name", name]], now: at });
  const post = (body, n = 1) => f.call(n, id, "/replies", body);
  return {
    f,
    id,
    rev,
    publish,
    first,
    formId,
    add,
    post,
    list: (p = "") => f.call(1, id, "/replies" + p),
  };
}

test("a form goes live only when the owner turns it on, for that publish", async (t) => {
  const s = await live(t, null);
  assert.equal(s.first.page.forms, 1);
  assert.match(s.first.page.html, /This form isn’t available yet/);
  assert.deepEqual([s.first.out.site.forms, s.first.out.site.form], [true, null]);
  for (const contact of ["", "nope", 7])
    assert.equal(
      (await s.f.call(1, s.id, "/review", { revisionId: s.rev, form: { contact } })).error,
      "invalid_contact",
    );
  for (const form of [null, true, {}, { contact: CONTACT, x: 1 }])
    assert.equal(
      (await s.f.call(1, s.id, "/review", { revisionId: s.rev, form })).error,
      "invalid_request",
    );
  // The digest of the page without a form can't publish the page with one.
  const mixed = await s.f.call(1, s.id, "", {
    operationId: uid(),
    kind: "publish",
    expectedEpoch: 1,
    revisionId: s.rev,
    digest: s.first.page.digest,
    form: { contact: CONTACT },
  });
  assert.equal(mixed.error, "review_changed");
  const { page, out } = await s.publish({ contact: CONTACT });
  assert.equal(publicForms(page.html)[0].contact, CONTACT);
  assert.deepEqual(out.site.form, {
    on: true,
    contact: CONTACT,
    paused: false,
    total: 0,
    fresh: 0,
    deleteAt: null,
  });
  assert.equal((await s.publish(null)).out.site.form, null);
});

test("without the replies database there is no form to turn on and nothing to read", async (t) => {
  const f = await publicationApp(t);
  const { id, rev } = f.project(f.a, PAGE);
  const page = await f.call(1, id, "/review", { revisionId: rev });
  assert.equal(page.forms, 0);
  assert.equal((await f.call(1, id, "/replies")).code, 404);
  const { site } = await f.call(1, id);
  assert.deepEqual([site.forms, site.form], [false, null]);
});

test("the owner reads replies newest first, and new ones stay new until shown", async (t) => {
  const s = await live(t);
  for (let n = 1; n <= 30; n++) await s.add(n, 1000 + Math.floor(n / 2));
  const first = await s.list();
  assert.equal(first.replies.length, 25);
  assert.deepEqual([first.form.total, first.form.fresh], [30, 30]);
  const rest = await s.list("/before/" + first.next);
  assert.equal(rest.next, null);
  const order = [...first.replies, ...rest.replies].map((r) => parseInt(r.id, 16));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => b - a),
  );
  assert.equal(new Set(order).size, 30);
  await s.add(31, 5000);
  const seen = await s.post({ action: "seen", through: first.replies[0].cursor });
  assert.equal(seen.form.fresh, 1, "the one that arrived meanwhile is still new");
  // An older tab can't make read replies new again.
  assert.equal((await s.post({ action: "seen", through: "1-" + hex(1) })).form.fresh, 1);
  assert.equal((await s.f.call(1, s.id)).site.form.fresh, 1);
});

test("the owner stops the form and deletes one or all replies", async (t) => {
  const s = await live(t);
  assert.equal((await s.post({ action: "stop" })).form.paused, true);
  assert.equal(await s.add(1, 1), "none");
  assert.equal((await s.post({ action: "resume" })).form.paused, false);
  for (let n = 1; n <= 4; n++) await s.add(n, n);
  assert.equal((await s.post({ action: "delete", id: hex(2) })).form.total, 3);
  // Only what the owner was shown: number 4 arrived after the page loaded.
  assert.equal((await s.post({ action: "delete", through: "3-" + hex(3) })).form.total, 1);
  assert.equal((await s.list()).replies[0].id, hex(4));
  for (const body of [
    {},
    { action: "delete" },
    { action: "delete", id: "x" },
    { action: "delete", id: hex(4), through: "3-" + hex(3) },
    { action: "seen", through: "now" },
    { action: "stop", id: hex(4) },
    { action: "drop" },
    null,
  ])
    assert.equal((await s.post(body)).code, 400, JSON.stringify(body));
  assert.equal((await s.list("/before/nope")).code, 404);
});

test("a later reply is never covered by what the owner saw, even in the same millisecond", async (t) => {
  const s = await live(t);
  await s.add(9, 5000);
  const [top] = (await s.list()).replies;
  // Same time or a slow clock, and an ID that sorts first.
  await s.add(1, 5000);
  await s.add(2, 4000);
  assert.equal((await s.post({ action: "seen", through: top.cursor })).form.fresh, 2);
  assert.equal((await s.post({ action: "delete", through: top.cursor })).form.total, 2);
  // Seen up to the end, and all deleted: the next one is still new.
  const all = await s.list();
  await s.post({ action: "seen", through: "999999999999999-" + hex(1) });
  await s.post({ action: "delete", through: all.replies[0].cursor });
  await s.add(3, 1);
  const { form, replies } = await s.list();
  assert.deepEqual([form.total, form.fresh, replies[0].fresh], [1, 1, true]);
  assert.ok(replies[0].at < 6000, "a made-up time isn't kept");
});

test("a repeated Delete all spares a later reply, even when nothing was marked seen", async (t) => {
  const s = await live(t);
  await s.add(9, 5000);
  const [top] = (await s.list()).replies;
  // The "seen" request is lost. Delete all works, but its answer is lost too.
  const again = { action: "delete", through: top.cursor };
  assert.equal((await s.post(again)).form.total, 0);
  await s.add(1, 5000);
  await s.add(2, 4000);
  const { form } = await s.post(again);
  assert.deepEqual([form.total, form.fresh], [2, 2]);
});

test("the count and the list come from one moment", async (t) => {
  const s = await live(t);
  const db = d1(s.f.replies);
  const inbox = createFormReplies({
    projection: s.f.w.db,
    // A reply arrives after every read.
    replies: {
      ...db,
      async batch(statements) {
        const out = await db.batch(statements);
        await s.add(7, 7);
        return out;
      },
    },
  });
  const { form, replies } = await inbox.list(s.formId);
  assert.deepEqual([form.total, replies.length], [0, 0]);
  assert.deepEqual((await inbox.list(s.formId)).form.total, 1);
});

test("another account, a signed-out visitor and another site can't reach the replies", async (t) => {
  const s = await live(t);
  await s.add(1, 1);
  assert.equal((await s.f.call(2, s.id, "/replies")).code, 404);
  assert.equal((await s.post({ action: "delete", id: hex(1) }, 2)).code, 404);
  const anonymous = await s.f.send(1, s.id, "/replies", undefined, { headers: { Cookie: "" } });
  assert.equal(anonymous.status, 401);
  const cross = await s.f.send(
    1,
    s.id,
    "/replies",
    { action: "stop" },
    {
      headers: { Origin: "https://evil.example" },
    },
  );
  assert.equal(cross.status, 403);
  // A website of their own doesn't open someone else's replies.
  const own = s.f.project(s.f.b, PAGE);
  await s.f.call(2, own.id, "/replies", { action: "delete", id: hex(1) });
  assert.equal((await s.list()).form.total, 1);
});

test("erasing an account deletes its replies, and a failed deletion is tried again", async (t) => {
  const s = await live(t);
  const { f } = s;
  await s.add(1, 1);
  await storeReply(d1(f.replies), {
    id: hex(9),
    formId: "b".repeat(32),
    no: 1,
    answers: [["Name", "Someone else's"]],
    now: 1,
  });
  await f.tick();
  f.sql.prepare("UPDATE auth_accounts SET active = 0 WHERE id = ?").run(f.a);
  f.sql
    .prepare(
      "INSERT INTO public_account_erasure_queue (account_id,closed_at,eligible_at) VALUES (?,1,1)",
    )
    .run(f.a);
  for (let n = 0; n < 3; n++) await f.tick();
  f.sql.prepare("DELETE FROM workspace_projects WHERE owner = ?").run(f.a);
  f.sql.exec(
    "DELETE FROM public_account_erasure_queue; DELETE FROM public_oauth_session_links WHERE state_digest = 'state-1'",
  );
  f.sql.prepare("DELETE FROM auth_account_sessions WHERE account_id = ?").run(f.a);
  f.sql.prepare("DELETE FROM auth_accounts WHERE id = ?").run(f.a);
  const left = () =>
    f.replies
      .prepare("SELECT id FROM form_replies")
      .all()
      .map((r) => r.id);
  const known = () => f.sql.prepare("SELECT COUNT(*) n FROM publication_ops").get().n;
  f.replies.exec(
    "CREATE TRIGGER down BEFORE DELETE ON form_replies BEGIN SELECT RAISE(ABORT, 'down'); END",
  );
  await assert.rejects(f.tick());
  assert.equal(left().length, 2);
  assert.ok(known() > 0, "the account's websites can still be found");
  f.replies.exec("DROP TRIGGER down");
  for (let n = 0; n < 2; n++) await f.tick();
  assert.deepEqual(left(), [hex(9)]);
  assert.equal(known(), 0);
});

test("the spreadsheet keeps every answer as text", () => {
  const at = new Date(2026, 11, 31, 9, 5).getTime();
  const csv = repliesCsv([
    {
      at,
      form: 1,
      answers: [
        ["Name", '=HYPERLINK("x")'],
        ["Name", "Tom, Jr"],
        ["Note", "a\nb"],
      ],
    },
    {
      at,
      form: 1,
      answers: [
        ["Phone", "+44 1"],
        ["Name", " @x"],
        ["Note", "密 - ok"],
      ],
    },
  ]);
  assert.equal(
    csv,
    "\ufeffReceived,Name,Name (2),Note,Phone\r\n" +
      '2026-12-31 09:05,"\'=HYPERLINK(""x"")","Tom, Jr","a\nb",\r\n' +
      "2026-12-31 09:05,' @x,,密 - ok,'+44 1\r\n",
  );
  assert.match(
    repliesCsv([
      { at, form: 1, answers: [] },
      { at, form: 2, answers: [] },
    ]),
    /Received,Form\r\n/,
  );
});
