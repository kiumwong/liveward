# Architecture

GitHub is the source of truth. ChatGPT/Codex propose changes via feature branches and pull requests. GitHub Actions validates code without cloud credentials. Cloudflare Workers Builds is the intended sole production deployer, after approval and configuration.

Current runtime: Worker serves trusted static studio assets, API and sandboxed public HTML. D1 stores published snapshots and atomic UTC daily generation counters. Workers AI uses a configurable model. PILOT_TOKEN is a Cloudflare runtime secret, never a build variable or GitHub secret. The first API-upload deployment embedded UI assets; subsequent Wrangler releases use the source-controlled Worker Static Assets binding. This is an intentional migration, not a byte-for-byte match; verify browser behavior before enabling automated deployment.

Public content is restricted by CSP and sandbox, but shares a hostname with the pilot. Separate public serving origin and tenant isolation are mandatory before onboarding customers. Preview environments must use separate database and secrets; preview builds are disabled until that is implemented.

## V0.2 quality sprint

See [V0.2 scope, safeguards and benchmark](V0.2.md). Embedded artwork/raster images, shared preview/publish policy, model allowlist and prompt-guided design standards. No external image network, new storage, paid services or schema migration.

## V0.3 reference intelligence

See [V0.3 scope and acceptance](V0.3.md). User experience: required project summary first, then one required analyzed website inspiration link and up to two optional additional links. Internal GitHub and REA analysis stay behind the scenes. Initial curated public site analysis is bounded and read-only; full website coverage and automated internal research require further isolation and validation.

New creation requires both inputs before AI quota is consumed. The user description takes precedence over inspiration. Existing HTML refinement does not require a new link. Reference records remain client-held and are not authenticated attestations.
