// The deployer Worker (#62): copies the public projection to the assets-only
// `liveward-sites` Worker once a minute. It has no route, reads only
// PUBLIC_SITES, and is the only place that holds the hosting token
// (SITES_DEPLOY_TOKEN, limited to `liveward-sites`). Configured by
// wrangler.sites-deployer.jsonc.
import { runDeployerStep } from "./publication-schedule.mjs";
import { FORMS_SITE_CSP, SITE_CSP } from "./site-csp.mjs";
import { SITES_ORIGIN } from "./publication-release.mjs";

export default {
  async scheduled(event, env) {
    // Not set up yet: nothing to do, rather than a failure every minute.
    if (!env.SITES_DEPLOY_TOKEN) return;
    const { step, state, code, generation, audit, ok, overLimit } = await runDeployerStep(
      event.scheduledTime,
      {
        store: env.PUBLIC_SITES,
        projection: env.PUBLIC_SITES,
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        token: env.SITES_DEPLOY_TOKEN,
        origin: SITES_ORIGIN,
        csp: env.SITE_FORMS === "on" ? FORMS_SITE_CSP : SITE_CSP,
        fetch: (url, init) => fetch(url, init),
      },
    );
    if (state === "unchanged" || (ok && !code)) return;
    // Codes and counts only: never an address, a page or the token.
    console.log(JSON.stringify({ deployer: { step, state, code, generation, audit, overLimit } }));
  },
};
