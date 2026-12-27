import test from "node:test";
import assert from "node:assert/strict";
import {
  ABUSE_REPORT_SCHEMA,
  MAX_NOTE,
  REPORTS_PER_DAY,
  REPORTS_PER_SITE_PER_DAY,
  REPORT_RECEIVED,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  ROUTINE_PER_DAY,
  ROUTINE_PER_SITE_PER_DAY,
  URGENT_REASONS,
  cleanNote,
  d1AbuseReportStore,
  resolveReport,
  siteIdFrom,
  submitReport,
  validateReport,
} from "../src/abuse-reports.mjs";
import { sqliteD1 } from "./fixtures/d1-sqlite-shim.mjs";

const now = 1800000000000;
const legacy = "0b6f8a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const fresh = "Abcdefghijklmnop_1-Q";
const yes = async () => true;
const setup = () => {
  const db = sqliteD1(ABUSE_REPORT_SCHEMA);
  return { db, store: d1AbuseReportStore(db) };
};

test("site ids come from bare ids or the last path segment of a URL", () => {
  assert.equal(siteIdFrom(legacy), legacy);
  assert.equal(siteIdFrom("https://liveward.example/s/" + legacy), legacy);
  assert.equal(siteIdFrom("https://sites.example/" + fresh + "/"), fresh);
  for (const bad of ["", "short", "javascript:alert(1)", "https://x/%2e%2e", "a".repeat(400), 7])
    assert.equal(siteIdFrom(bad), null, String(bad));
});

test("notes drop control characters and are bounded", () => {
  assert.equal(cleanNote("  hi\u0000 there\n "), "hi there");
  assert.equal(cleanNote(""), null);
  assert.equal(cleanNote(undefined), null);
  assert.equal(cleanNote("x".repeat(MAX_NOTE + 1)), undefined);
  assert.equal(cleanNote(5), undefined);
});

test("validation rejects unknown reasons and malformed bodies", () => {
  assert.equal(validateReport(null).error, "invalid");
  assert.equal(validateReport({ site: legacy, reason: "spam!" }).error, "invalid_reason");
  assert.equal(validateReport({ site: "nope", reason: "other" }).error, "invalid_site");
  assert.equal(validateReport({ site: legacy, reason: "other", note: 1 }).error, "invalid_note");
});

test("a report stores only site, reason, note and time", async () => {
  const { db, store } = setup();
  const out = await submitReport({
    store,
    siteExists: yes,
    body: { site: legacy, reason: "phishing_or_scam", note: "asks for bank login", extra: "x" },
    now,
  });
  assert.deepEqual(out, { ok: true, response: REPORT_RECEIVED, stored: true });
  const rows = db.raw.prepare("SELECT * FROM abuse_reports").all();
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), [
    "created_at",
    "id",
    "note",
    "reason",
    "resolved_at",
    "site_id",
    "state",
  ]);
  assert.equal(rows[0].state, "open");
});

test("per-site limit answers the same and writes nothing more", async () => {
  const { db, store } = setup();
  for (let i = 0; i < REPORTS_PER_SITE_PER_DAY + 3; i++) {
    const out = await submitReport({
      store,
      siteExists: yes,
      body: { site: legacy, reason: "malware" },
      now,
    });
    assert.equal(out.response, REPORT_RECEIVED);
    assert.equal(out.stored, i < REPORTS_PER_SITE_PER_DAY);
  }
  assert.equal(
    db.raw.prepare("SELECT COUNT(*) AS n FROM abuse_reports").get().n,
    REPORTS_PER_SITE_PER_DAY,
  );
  const tomorrow = await submitReport({
    store,
    siteExists: yes,
    body: { site: legacy, reason: "other" },
    now: now + 86400000,
  });
  assert.equal(tomorrow.stored, true);
});

test("daily total holds across sites", async () => {
  const { store } = setup();
  let stored = 0;
  for (let i = 0; i < REPORTS_PER_DAY + 5; i++) {
    const site = "site" + String(i).padStart(14, "0");
    if (
      (await submitReport({ store, siteExists: yes, body: { site, reason: "malware" }, now }))
        .stored
    )
      stored++;
  }
  assert.equal(stored, REPORTS_PER_DAY);
});

test("a flood of routine reports leaves room for urgent ones", async () => {
  const { store } = setup();
  const send = (site, reason) =>
    submitReport({ store, siteExists: yes, body: { site, reason }, now });
  for (let i = 0; i < ROUTINE_PER_SITE_PER_DAY; i++)
    assert.equal((await send(legacy, "other")).stored, true);
  assert.deepEqual(await send(legacy, "copyright"), {
    ok: true,
    response: REPORT_RECEIVED,
    stored: false,
    limited: true,
  });
  for (const reason of URGENT_REASONS) assert.equal((await send(legacy, reason)).stored, true);

  // The shared allowance: fill the routine part from other sites.
  let total = ROUTINE_PER_SITE_PER_DAY + URGENT_REASONS.length;
  for (let i = 0; total < ROUTINE_PER_DAY; i++, total++)
    assert.equal((await send("site" + String(i).padStart(14, "0"), "other")).stored, true);
  assert.equal((await send(fresh, "other")).stored, false);
  assert.equal((await send(fresh, "phishing_or_scam")).stored, true);
});

test("founder queue groups open reports by site and resolves once", async () => {
  const { db, store } = setup();
  await submitReport({ store, siteExists: yes, body: { site: legacy, reason: "malware" }, now });
  await submitReport({
    store,
    siteExists: yes,
    body: { site: legacy, reason: "phishing_or_scam" },
    now: now + 1,
  });
  await submitReport({
    store,
    siteExists: yes,
    body: { site: fresh, reason: "other" },
    now: now + 2,
  });
  const queue = await store.listOpen();
  assert.equal(queue[0].siteId, legacy);
  assert.equal(queue[0].reports, 2);
  assert.deepEqual(queue[0].reasons.sort(), ["malware", "phishing_or_scam"]);
  const id = db.raw.prepare("SELECT id FROM abuse_reports WHERE site_id = ?").get(fresh).id;
  assert.equal(await resolveReport({ store, id, outcome: "dismissed", now }), true);
  assert.equal(await resolveReport({ store, id, outcome: "dismissed", now }), false);
  assert.equal(await resolveReport({ store, id, outcome: "deleted", now }), false);
  assert.equal(await resolveReport({ store, id: "bad", outcome: "dismissed", now }), false);
  assert.equal(await store.resolveSite({ siteId: legacy, outcome: "actioned", now }), 2);
  assert.deepEqual(await store.listOpen(), []);
});

test("unknown sites get the same answer and use no allowance", async () => {
  const { db, store } = setup();
  const out = await submitReport({
    store,
    siteExists: async () => false,
    body: { site: legacy, reason: "other" },
    now,
  });
  assert.deepEqual(out, { ok: true, response: REPORT_RECEIVED, stored: false });
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM abuse_report_counts").get().n, 0);
  await assert.rejects(submitReport({ store, body: { site: legacy, reason: "other" }, now }));
});

test("founder can read each report for a site, with labels for every reason", async () => {
  const { store } = setup();
  await submitReport({
    store,
    siteExists: yes,
    body: { site: legacy, reason: "malware", note: "<b>x</b>" },
    now,
  });
  const [r] = await store.listForSite(legacy);
  assert.match(r.id, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual([r.reason, r.note, r.createdAt], ["malware", "<b>x</b>", now]);
  assert.deepEqual(Object.keys(REPORT_REASON_LABELS), [...REPORT_REASONS]);
});

test("invalid input writes nothing", async () => {
  const store = {
    record: () => assert.fail("write"),
  };
  assert.deepEqual(
    await submitReport({ store, siteExists: yes, body: { site: "x", reason: "other" }, now }),
    {
      ok: false,
      error: "invalid_site",
    },
  );
  await assert.rejects(submitReport({ store, siteExists: yes, body: {}, now: -1 }));
});

test("prune drops old counters and old resolved reports, keeps open ones", async () => {
  const { db, store } = setup();
  await submitReport({ store, siteExists: yes, body: { site: legacy, reason: "other" }, now });
  await submitReport({ store, siteExists: yes, body: { site: fresh, reason: "other" }, now });
  await store.resolveSite({ siteId: fresh, outcome: "dismissed", now });
  await store.prune(now + 200 * 86400000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM abuse_report_counts").get().n, 0);
  const left = db.raw.prepare("SELECT site_id FROM abuse_reports").all();
  assert.deepEqual(
    left.map((r) => r.site_id),
    [legacy],
  );
});

test("admission and insert are one transaction: a failed count leaves no report", async () => {
  const { db } = setup();
  const failing = {
    ...db,
    batch: db.batch,
    prepare(sql) {
      const real = db.prepare(sql);
      if (!sql.includes("SELECT 'all', ?2")) return real;
      return { bind: () => ({ run: async () => Promise.reject(Error("counter write failed")) }) };
    },
  };
  await assert.rejects(
    submitReport({
      store: d1AbuseReportStore(failing),
      siteExists: yes,
      body: { site: legacy, reason: "other" },
      now,
    }),
  );
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM abuse_reports").get().n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM abuse_report_counts").get().n, 0);
});
