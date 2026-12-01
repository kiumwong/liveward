# Architecture

GitHub is the source of truth. ChatGPT/Codex propose changes via feature branches and pull requests. GitHub Actions validates code without cloud credentials. Cloudflare Workers Builds is the intended sole production deployer, after approval and configuration.

Current runtime: Worker serves trusted static studio assets, API and sandboxed public HTML. D1 stores published snapshots and atomic UTC daily generation counters. Workers AI uses a configurable model. PILOT_TOKEN is a Cloudflare runtime secret, never a build variable or GitHub secret. The first API-upload deployment embedded UI assets; subsequent Wrangler releases use the source-controlled Worker Static Assets binding. This is an intentional migration, not a byte-for-byte match; verify browser behavior before enabling automated deployment.

Public content is restricted by CSP and sandbox, but shares a hostname with the pilot. Separate public serving origin and tenant isolation are mandatory before onboarding customers. Preview environments must use separate database and secrets; preview builds are disabled until that is implemented.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). Create from authorized website snapshots, public GitHub repository metadata, and local REA summaries; normalize evidence, preserve source identifiers, and ground generation in bounded observations. This release does not crawl arbitrary websites, reuse external code, run REA remotely, or execute customer applications. Next: visual analysis, licensed composition, project persistence and isolated browser evaluation.
