# Decision register

- D001: Liveward is the provisional brand; no domain purchase yet.
- D002: Cloudflare Workers, D1, Workers AI; free-first; no paid upgrade without explicit approval.
- D003: Plain HTML/CSS/JS pilot rather than React initially. Revisit after validation.
- D004: Founder-only mutations; shared secret is temporary. Runtime secret stays encrypted in Cloudflare.
- D005: GitHub PRs and credential-free CI; production main only; preview builds disabled pending isolated resources.
- D006: Native Workers Static Assets on subsequent Wrangler deployment replaces initial embedded asset upload; validate this migration before enabling continuous deployment.
- D007: Existing D1 schema already applied manually; migration uses CREATE IF NOT EXISTS. Never reset production. Review future migrations separately.
- Open: billing read access, model eligibility/quality, browser acceptance, commercial terms, domain and trademark clearance.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

See [V0.2.1 reliability scope](V0.2.1.md): model-specific prompts and caps, complete HTML extraction, structured failures, per-request usage and elapsed time, real inference acceptance protocol.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). Create from authorized website snapshots, public GitHub repository metadata, and local REA summaries; normalize evidence, preserve source identifiers, and ground generation in bounded observations. This release does not crawl arbitrary websites, reuse external code, run REA remotely, or execute customer applications. Next: visual analysis, licensed composition, project persistence and isolated browser evaluation.
