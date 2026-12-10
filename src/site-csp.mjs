// The one Content-Security-Policy for served customer sites. Shared by the
// Studio Worker's legacy /s/ route and the separate sites Worker so the two
// origins cannot drift (docs/V0.6-hosting.md section 7).
import { CONTENT_CSP } from "../public/content-csp.js";

export const SITE_CSP = "sandbox; " + CONTENT_CSP + "; frame-ancestors 'none'";
