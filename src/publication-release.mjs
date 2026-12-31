// Publishing as Studio releases it (#62): the ports the production router
// passes to the workspace, and Studio's share of the scheduled work.
//
// WORKSPACE_PUBLISHING is the switch:
//   "on"      customers can publish, update and unpublish;
//   "paused"  requests are refused and the screen is hidden, but changes that
//             were already accepted, removals included, still finish;
//   anything else: off, and nothing here runs.
import { publishable } from "./badge.mjs";
import { createPageBuilder } from "./public-page.mjs";
import { runStudioPublicationStep } from "./publication-schedule.mjs";
import { takedown } from "./publication.mjs";
import { SITES_ORIGIN } from "./site-csp.mjs";
import { siteServing } from "./static-sites.mjs";
import { d1Adapter } from "./workspace/publication.mjs";

export { SITES_ORIGIN };
export const PUBLISHING_CRON = "* * * * *";
// Launch capacity. Every account is Free until plans are sold: one live
// website, with the "Made with Liveward" line. The total stays well under
// MAX_STATIC_SITES (static-sites.mjs), which one deploy must be able to upload.
export const LAUNCH_LIMITS = Object.freeze({ accountSites: 1, totalSites: 10 });

// PUBLIC_SITES holds the public pages and the deploy records. It is never the
// Studio database.
export function publishingPorts(env) {
  const projection = env?.PUBLIC_SITES;
  if (typeof projection?.prepare !== "function" || projection === env.DB) return null;
  // Bound only once the forms service exists (docs/V0.6-forms.md). Stored
  // replies stay readable, and are still erased, with forms switched off.
  const replies =
    typeof env.FORM_REPLIES?.prepare === "function" &&
    env.FORM_REPLIES !== env.DB &&
    env.FORM_REPLIES !== projection
      ? env.FORM_REPLIES
      : null;
  const forms = replies !== null && env.SITE_FORMS === "on";
  return {
    sitesOrigin: SITES_ORIGIN,
    projection,
    replies,
    forms,
    // Existing guarded publishing composition owns the feature. No new
    // release flag, binding, route or activation setting.
    build: createPageBuilder({
      planOf: async () => "free",
      badge: publishable,
      savedFavicon: true,
      forms,
    }),
    limits: async () => LAUNCH_LIMITS,
    check: (site) => siteServing(projection, site),
  };
}

// The founder takes a site down by adding its address to PUBLISHING_TAKEDOWNS
// (comma separated) in the Studio Worker's settings. It is permanent: clearing
// the setting doesn't bring the site back. One site per run.
async function runTakedown(db, projection, addresses) {
  if (typeof addresses !== "string") return 0;
  const list = addresses
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length) return 0;
  const row = await db.first(
    `SELECT project_id FROM publications WHERE taken_down = 0
      AND site_id IN (SELECT value FROM json_each(?1)) ORDER BY site_id LIMIT 1`,
    [JSON.stringify(list)],
  );
  if (!row) return 0;
  await takedown(db, projection, { role: "founder" }, row.project_id);
  return 1;
}

// Every minute. Reports counts and codes only, never names or pages.
export async function runPublishingSchedule(event, env, log = console.log) {
  if (env?.WORKSPACE_PUBLISHING !== "on" && env?.WORKSPACE_PUBLISHING !== "paused") return null;
  const ports = publishingPorts(env);
  if (!ports) throw Error("Publishing is on without its site database");
  const db = d1Adapter(env.DB);
  const projection = d1Adapter(ports.projection);
  const takenDown = await runTakedown(db, projection, env.PUBLISHING_TAKEDOWNS);
  const result = {
    takenDown,
    ...(await runStudioPublicationStep(event.scheduledTime, {
      db,
      projection,
      check: ports.check,
      replies: ports.replies,
    })),
  };
  if (takenDown || result.failed?.length || result.unknown)
    log(JSON.stringify({ publishing: result }));
  return result;
}
