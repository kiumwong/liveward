// The publishing requests, schedule, core and static hosting joined, offline:
// the real handlers over SQLite and a fake Cloudflare. Synthetic accounts only.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { googleAccountSchema } from "../../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../../src/auth/public-oauth-callback-store.mjs";
import { publicClosureSchema } from "../../src/auth/public-account-closure.mjs";
import { digestToken } from "../../src/auth/session.mjs";
import { createPageBuilder } from "../../src/public-page.mjs";
import { runDeployerStep, runStudioPublicationStep } from "../../src/publication-schedule.mjs";
import { siteServing } from "../../src/static-sites.mjs";
import { createWorkspaceAccountBinding } from "../../src/workspace/account-binding.mjs";
import { createPublicationHttp } from "../../src/workspace/publication-http.mjs";
import {
  createWorkspacePublisher,
  d1Adapter,
  workspacePublicationSchema,
} from "../../src/workspace/publication.mjs";
import { sectionRevisionSchema } from "./section-revisions-schema.mjs";
import { args, cloud, d1, ORIGIN, world } from "./static-cloud.mjs";
import { workspaceSchema } from "./workspace-d1-schema.mjs";

export const studio = "https://studio.example.invalid";
export const uid = () => crypto.randomUUID();
const migration = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const MINUTE = 60000;
export const badge = (html, plan) =>
  plan === "free" ? html.replace("</body>", "<p>Made with Liveward</p></body>") : html;

// `forms`: working forms on published pages, with their replies database.
export async function publicationApp(t, { forms = false } = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [
    ...googleAccountSchema,
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...workspaceSchema,
    ...sectionRevisionSchema,
    ...workspacePublicationSchema,
  ])
    sql.exec(statement);
  sql.exec(publicClosureSchema[0]);
  const w = world();
  const c = cloud();
  const replies = forms ? new DatabaseSync(":memory:") : null;
  if (forms) {
    replies.exec(migration("form-replies-migrations/0001_form_replies.sql"));
    w.sqlite.exec(migration("public-sites-migrations/0002_public_forms.sql"));
  }
  const inbox = { replies: replies && d1(replies), forms };
  const db = d1(sql);
  db.withSession = () => db;
  const now = Date.now();
  const [a, b] = [uid(), uid()];
  const plans = { [a]: "free", [b]: "pro" };
  for (const [n, owner] of [
    [1, a],
    [2, b],
  ]) {
    const digest = await digestToken(token(n));
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .run(owner, owner);
    sql.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(digest, owner, now + 6e4);
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,'','',?,?,2)")
      .run("state-" + n, "c-" + n, "p-" + n, "b-" + n, now - 1000, now + 1000);
    sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run("state-" + n, digest);
  }
  const project = (owner, html) => {
    const [id, rev] = [uid(), uid()];
    sql
      .prepare("INSERT INTO workspace_projects VALUES (?,?,'Cafe','brief',1,?,NULL,0)")
      .run(id, owner, now);
    revision(id, owner, html, rev);
    return { id, rev };
  };
  const revision = (id, owner, html, rev = uid()) => {
    const content = JSON.stringify({ documentContractVersion: 1, html });
    sql
      .prepare("INSERT INTO workspace_revisions VALUES (?,?,?,NULL,?,?,?)")
      .run(rev, id, owner, "0".repeat(64), content, now);
    return rev;
  };
  const check = (site) => siteServing(w.db, site);
  const accountBinding = await createWorkspaceAccountBinding({
    mode: "test",
    db,
    key: new Uint8Array(32).fill(7),
  });
  const options = {
    mode: "test",
    studioOrigin: studio,
    sitesOrigin: ORIGIN,
    accountBinding,
    bindPublisher: (expectedAccountId) =>
      createWorkspacePublisher({
        db,
        projection: w.db,
        build: createPageBuilder({ planOf: async (owner) => plans[owner], badge, forms }),
        limits: async (owner) => ({ accountSites: plans[owner] === "pro" ? 5 : 1, totalSites: 20 }),
        check,
        ...inbox,
        expectedAccountId,
      }),
  };
  const handle = createPublicationHttp(options);
  const cookie = (n) => "__Host-liveward_session=" + token(n);
  const refs = {};
  for (const n of [1, 2]) refs[n] = (await accountBinding(cookie(n))).accountRef;
  const send = (n, id, path = "", body, { headers = {}, method } = {}) =>
    handle(
      new Request(studio + "/api/projects/" + id + "/publication" + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          Cookie: cookie(n),
          Origin: studio,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Account-Ref": refs[n],
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  let minute = 0;
  const steps = { db: d1Adapter(db), projection: d1Adapter(w.db), check, replies: inbox.replies };
  return {
    sql,
    db,
    publishing: {
      sitesOrigin: ORIGIN,
      projection: w.db,
      build: createPageBuilder({ planOf: async (owner) => plans[owner], badge, forms }),
      limits: async (owner) => ({ accountSites: plans[owner] === "pro" ? 5 : 1, totalSites: 20 }),
      check,
      ...inbox,
    },
    replies,
    handle,
    cookie,
    w,
    a,
    b,
    plans,
    options,
    project,
    revision,
    refs,
    send,
    async call(...input) {
      const res = await send(...input);
      return { code: res.status, ...(await res.json()) };
    },
    // Three minutes of both schedules: every Studio step and every deployer step.
    async tick() {
      const out = [];
      for (let i = 0; i < 3; i++, minute++) {
        out.push(await runStudioPublicationStep(minute * MINUTE, steps));
        out.push(await runDeployerStep(minute * MINUTE, args(w, c)));
      }
      return out;
    },
    visit: async (url) => {
      const res = await c.fetch(url);
      return res.status === 200 ? res.text() : res.status;
    },
  };
}
