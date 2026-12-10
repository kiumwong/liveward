// The one Content-Security-Policy for generated customer documents. Leaf
// module with no imports: the public sites Worker reaches this through
// src/site-csp.mjs and must not pull in design.js (artwork, repair logic,
// or the curated-photo catalog) — see tests/sites-worker.test.mjs.
export const CONTENT_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'";
