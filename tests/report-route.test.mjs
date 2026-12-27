import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  ABUSE_REPORT_SCHEMA,
  REPORT_RECEIVED,
  REPORT_REASON_LABELS,
  ROUTINE_PER_SITE_PER_DAY,
} from "../src/abuse-reports.mjs";
import { handleReport, MAX_REPORT_BODY } from "../src/report-route.mjs";
import worker from "../src/worker.mjs";
import { REASONS, THANKS, outcome } from "../public/report.js";
import { sqliteD1 } from "./fixtures/d1-sqlite-shim.mjs";

const ORIGIN = "https://studio.example";
const NOW = 1800000000000;
const SITE = "0b6f8a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const migration = (n) => readFileSync(new URL("../migrations/" + n, import.meta.url), "utf8");

function env(over = {}) {
  const db = sqliteD1([migration("0001_initial.sql"), migration("0011_abuse_reports.sql")]);
  db.raw.prepare("INSERT INTO sites (id, title, html) VALUES (?, 't', '<html></html>')").run(SITE);
  return { REPORTS: "on", STUDIO_ORIGIN: ORIGIN, DB: db, ...over };
}
const post = (body, headers = {}) =>
  new Request(ORIGIN + "/api/report", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const count = (e) => e.DB.raw.prepare("SELECT COUNT(*) AS n FROM abuse_reports").get().n;

test("off by default: 404 and nothing read", async () => {
  const e = env({ REPORTS: undefined });
  const res = await handleReport(post({ site: SITE, reason: "other" }), e, { now: NOW });
  assert.equal(res.status, 404);
  assert.equal(count(e), 0);
  const routed = await worker.fetch(post({ site: SITE, reason: "other" }), e);
  assert.equal(routed.status, 404, "the worker routes /api/report before pilot auth");
  assert.deepEqual(await routed.json(), { error: "not_found" });
});

test("a report for a published site is stored; the answer never differs", async () => {
  const e = env();
  const res = await handleReport(
    post({ site: ORIGIN + "/s/" + SITE, reason: "phishing_or_scam", note: "fake bank" }),
    e,
    { now: NOW },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), REPORT_RECEIVED);
  assert.equal(count(e), 1);
  const unknown = await handleReport(
    post({ site: "1b6f8a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b", reason: "other" }),
    e,
    { now: NOW },
  );
  assert.deepEqual([unknown.status, await unknown.json()], [200, REPORT_RECEIVED]);
  assert.equal(count(e), 1, "unknown sites store nothing");
  const viaWorker = await worker.fetch(post({ site: SITE, reason: "malware" }), e);
  assert.equal(viaWorker.status, 200);
  assert.equal(count(e), 2);
});

test("guard, method, size and validation refusals write nothing", async () => {
  const e = env();
  const cases = [
    [post({ site: SITE, reason: "other" }, { Origin: "https://evil.example" }), 403],
    [post({ site: SITE, reason: "other" }, { "X-Liveward-Mutation": "" }), 403],
    [new Request(ORIGIN + "/api/report"), 405],
    [post("x".repeat(MAX_REPORT_BODY + 1)), 413],
    [post(JSON.stringify({ site: SITE, reason: "other", note: "é".repeat(2100) })), 413],
    [post("{nope"), 400],
    [post({ site: "nope", reason: "other" }), 400],
    [post({ site: SITE, reason: "spam!" }), 400],
  ];
  for (const [req, status] of cases)
    assert.equal((await handleReport(req, e, { now: NOW })).status, status);
  assert.equal(count(e), 0);
});

test("a full allowance is logged as a fixed code; the reporter's answer is the same", async (t) => {
  const e = env();
  const warn = t.mock.method(console, "warn", () => {});
  const send = () =>
    handleReport(post({ site: SITE, reason: "other", note: "private" }), e, { now: NOW });
  for (let i = 0; i < ROUTINE_PER_SITE_PER_DAY; i++) await send();
  assert.equal(warn.mock.callCount(), 0);
  const res = await send();
  assert.deepEqual([res.status, await res.json()], [200, REPORT_RECEIVED]);
  assert.equal(count(e), ROUTINE_PER_SITE_PER_DAY);
  assert.deepEqual(
    warn.mock.calls.map((c) => c.arguments),
    [["Liveward report", "limit_reached"]],
  );
});

test("a store failure is a 503 with a fixed code", async () => {
  const e = env();
  e.DB.raw.exec("DROP TABLE abuse_reports");
  const res = await handleReport(post({ site: SITE, reason: "other" }), e, { now: NOW });
  assert.deepEqual([res.status, await res.json()], [503, { error: "unavailable" }]);
});

test("migration 0011 matches the module schema; page labels match the module", () => {
  const sql = migration("0011_abuse_reports.sql");
  for (const statement of ABUSE_REPORT_SCHEMA)
    assert.ok(sql.includes(statement), statement.slice(0, 40));
  assert.deepEqual(Object.fromEntries(REASONS), { ...REPORT_REASON_LABELS });
  assert.equal(THANKS, REPORT_RECEIVED.message);
});

test("the page shows the founder-approved contact and stays out of search", () => {
  const html = readFileSync(new URL("../public/report.html", import.meta.url), "utf8");
  assert.match(html, /href="mailto:job1000@muse\.ai\?subject=/);
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
});

test("the page explains each reply without revealing anything about the site", () => {
  assert.deepEqual(outcome(200), { done: true, text: THANKS });
  assert.equal(outcome(400, "invalid_site").field, "reportSite");
  assert.equal(outcome(400, "invalid_reason").field, "reportReasons");
  assert.match(outcome(404).text, /isn't open yet/);
  assert.match(outcome(503).text, /try again/);
});
