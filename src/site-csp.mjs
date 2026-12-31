// The Content-Security-Policy for served customer sites (docs/V0.6-hosting.md
// section 7).
import { CONTENT_CSP } from "../public/content-csp.js";

// The forms service (docs/V0.6-forms.md): the only place a public page may
// send a form. Pages still run no script and can reach nothing else.
export const FORMS_ORIGIN = "https://liveward-forms.liveward-studio.workers.dev";

// Where published sites are served (docs/V0.6-static-hosting.md).
export const SITES_ORIGIN = "https://liveward-sites.liveward-studio.workers.dev";

// The Studio Worker's legacy /s/ pages, on Studio's own address: no forms.
export const LEGACY_SITE_CSP = "sandbox; " + CONTENT_CSP + "; frame-ancestors 'none'";
// Published sites: the same, except that a form may be sent to the forms service.
export const SITE_CSP =
  "sandbox allow-forms; " +
  CONTENT_CSP.replace("form-action 'none'", "form-action " + FORMS_ORIGIN) +
  "; frame-ancestors 'none'";
