// Hosted test of the static-sites deploy path on throwaway Cloudflare
// resources (docs/V0.6-static-hosting.md, "Hosted test"). NOT product code:
// never deploy it next to real customer data.
//
// It runs src/static-sites.mjs unchanged except for the target name, which
// build.mjs rewrites to TEST_SITES_SCRIPT. It has no public route. Each cron
// run takes the oldest queued row of `test_steps` and writes back a result
// with timings, statuses and counts only: never the token or upload JWTs.
import {
  auditServing,
  needsReconcile,
  reconcile,
  reconcileLedger,
  releaseStatus,
  LEASE_MS,
} from "../../src/static-sites.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (e) => String(e?.message ?? e).slice(0, 200);

const seenHeaders = (res) =>
  [
    "content-security-policy",
    "x-content-type-options",
    "cache-control",
    "cf-cache-status",
    "age",
    "cf-ray",
  ].map((name) => res.headers.get(name)?.slice(0, 40) ?? null);

const route = (url, method) => {
  const u = new URL(url);
  if (u.hostname !== "api.cloudflare.com") return "site " + u.pathname;
  if (u.pathname.endsWith("/assets-upload-session")) return "session";
  if (u.pathname.endsWith("/assets/upload")) return "upload";
  return method === "PUT" ? "put" : "api";
};

export default {
  async scheduled(event, env) {
    const [step] = (
      await env.DB.prepare(
        "UPDATE test_steps SET status = 'running', started = ?1 WHERE seq = (SELECT MIN(seq) FROM test_steps WHERE status = 'queued') AND NOT EXISTS (SELECT 1 FROM test_steps WHERE status = 'running') RETURNING seq, name, args",
      )
        .bind(Date.now())
        .all()
    ).results;
    if (!step) return;
    let result;
    let status = "done";
    try {
      result = await runStep(step.name, JSON.parse(step.args ?? "{}"), env);
    } catch (error) {
      status = "error";
      result = { error: text(error), code: error?.code };
    }
    await env.DB.prepare(
      "UPDATE test_steps SET status = ?2, result = ?3, finished = ?4 WHERE seq = ?1",
    )
      .bind(step.seq, status, JSON.stringify(result), Date.now())
      .run();
  },
};

async function runStep(name, args, env) {
  const calls = [];
  let queries = 0;
  // Rehearsal only: send both origins to a local fake. Unset when hosted.
  const target = (url) =>
    env.REHEARSE ? env.REHEARSE + "/" + new URL(url).host + new URL(url).pathname : url;
  // The installed workerd predates redirect: "error" (flag fetch_redirect_error).
  const net = async (url, init = {}) => {
    if (env.REHEARSE && init.redirect === "error") init = { ...init, redirect: "manual" };
    const call = { to: route(url, init.method), at: Date.now() };
    calls.push(call);
    try {
      const res = await fetch(target(url), init);
      call.status = res.status;
      call.ms = Date.now() - call.at;
      return res;
    } catch (error) {
      call.error = text(error);
      throw error;
    }
  };
  const DB = {
    prepare(sql) {
      queries++;
      return env.DB.prepare(sql);
    },
  };
  const deps = {
    store: DB,
    projection: DB,
    accountId: env.ACCOUNT_ID,
    token: env.DEPLOY_TOKEN,
    origin: env.ORIGIN,
    fetch: net,
  };
  // Reads the public address until it shows what we expect, or time runs out.
  const poll = async ({ site, status, contains, generation, tries = 25, every = 1000 }) => {
    const from = Date.now();
    const seen = [];
    let matches = 0;
    let first = null;
    for (let i = 0; i < tries; i++) {
      const path = site ? "/" + site + "/" : "/_liveward/generation.json";
      const res = await fetch(target(env.ORIGIN + path), {
        redirect: "manual",
        headers: { "Cache-Control": "no-cache" },
      });
      let value = site ? res.status : ((await res.json().catch(() => null))?.generation ?? null);
      if (contains && !(await res.text()).includes(contains)) value += " other content";
      else if (site && !contains) await res.body?.cancel();
      const ok = value === (site ? status : generation);
      if (ok) first ??= Date.now() - from;
      matches = ok ? matches + 1 : 0;
      if (seen.at(-1)?.value !== value)
        seen.push({ value, ms: Date.now() - from, headers: seenHeaders(res) });
      if (matches >= 5) break;
      await wait(every);
    }
    return { from, first, settled: matches >= 5, seen };
  };
  const report = async (outcome, extra = {}) => ({
    outcome,
    ...extra,
    queries,
    calls,
  });

  if (name === "reconcile") {
    const needed = await needsReconcile(DB, DB);
    const outcome = await reconcile(deps);
    const after = args.poll ? await poll(args.poll) : undefined;
    return report(outcome, { needed, after });
  }
  if (name === "audit") {
    await reconcileLedger(DB);
    const outcome = await auditServing(deps);
    return report(outcome, { release: await releaseStatus(DB) });
  }
  if (name === "poll") return report(await poll(args));
  // The gate: hold a deploy's final PUT past its lease, let a newer
  // generation deploy, then send the held PUT.
  if (name === "late") {
    let held;
    const older = await reconcile({
      ...deps,
      fetch(url, init) {
        if (route(url, init?.method) !== "put") return net(url, init);
        held = { url, init: { ...init, signal: undefined } };
        throw Error("held");
      },
    });
    // The newer change arrives, and the clock passes the older lease.
    await DB.prepare(
      "UPDATE public_sites SET state = 'blocked', html = NULL, epoch = epoch + 1 WHERE site_id = ?1 AND state = 'live'",
    )
      .bind(args.site)
      .run();
    const newer = await reconcile({ ...deps, now: () => Date.now() + LEASE_MS + 1000 });
    if (!held) return report("nothing held", { older, newer });
    const before = await poll({ site: args.site, status: 404, tries: 10 });
    const res = await net(held.url, held.init);
    await res.body?.cancel();
    const revived = await poll({ site: args.site, status: 200, tries: 15 });
    return report("late PUT sent", { older, newer, before, late: res.status, revived });
  }
  throw Error("unknown step");
}
