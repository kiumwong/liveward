# Release status and version alignment

Updated December 22, 2026.

## Published and candidate versions

- v0.5.8 is the latest published GitHub release. The published version is not proof of production feature activation.
- v0.5.9 is a release candidate undergoing validation. It is not released or approved for production.
- v0.6.0 remains planned. Features outside the approved v0.5.9 scope must not be advertised as delivered.

## Candidate scope

The v0.5.9 work targets account workspace reliability, authenticated Studio generation and refinement, quota presentation, session isolation and customer-facing error handling. Availability of saved websites, account lifecycle actions and publishing depends on separately verified release and activation decisions.

## Release gates

Require a consolidated candidate, locked dependency installation, formatting, lint, regression and real browser tests, independent security review, accessibility and device acceptance, and explicit release authorization. Verify capacity, migration and rollback readiness where applicable. Do not use historical fixtures as evidence of current customer acceptance.

Version metadata, lockfile, runtime identity, release notes and public documentation must agree on the approved release commit. Keep published tags and historical records intact. Do not bump the production version or enable features solely to align documentation.

## Documentation precedence

Use this status page and the [public roadmap](PUBLIC-ROADMAP.md) for current planning. The [changelog](../CHANGELOG.md) indexes published releases. Earlier product briefs, architecture descriptions, deployment notes and decision records retain historical context; verify their applicability before use.

No production change, migration or additional spending is authorized by this document.
