# Contributing to Liveward

Liveward is an early-stage project. Use public issues for feature suggestions and ordinary bugs; see [SECURITY.md](SECURITY.md) for confidential reports.

Describe expected and actual behavior, relevant version, and a minimal synthetic reproduction. Remove personal information, credentials and sensitive logs from attachments.

For code changes, use a separate branch and a focused pull request. Install locked dependencies with npm ci; run npm run format:check, npm run lint, npm run check and npm run test:browser. Explain tests run and any limitations. Do not use production data or secrets.

Maintainers require review and explicit release approval before merging to main. Use standard free CI only; do not introduce paid services, privileged workflows, or deployment changes without approval.

Public updates should distinguish planned, in development, validated and released functionality. Do not publish private operational details or unresolved security findings.

Public source availability does not grant an open-source license.
