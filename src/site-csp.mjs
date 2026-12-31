// The one Content-Security-Policy for served customer sites. Shared by the
// Studio Worker's legacy /s/ route and the separate sites Worker so the two
// origins cannot drift (docs/V0.6-hosting.md section 7).
import { CONTENT_CSP } from "../public/content-csp.js";

// The forms service (docs/V0.6-forms.md): the only place a public page may
// send a form. Pages still run no script and can reach nothing else.
export const FORMS_ORIGIN = "https://liveward-forms.liveward-studio.workers.dev";

// Where published sites are served (docs/V0.6-static-hosting.md).
export const SITES_ORIGIN = "https://liveward-sites.liveward-studio.workers.dev";

export const SITE_CSP = "sandbox; " + CONTENT_CSP + "; frame-ancestors 'none'";
// The same, except that a form may be sent to the forms service. The publisher
// uses it only while its own SITE_FORMS is "on".
export const FORMS_SITE_CSP = SITE_CSP.replace("sandbox;", "sandbox allow-forms;").replace(
  "form-action 'none'",
  "form-action " + FORMS_ORIGIN,
);
