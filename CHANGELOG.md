# Liveward changelog

This is the private product history. Use the **What changed** and **Known limitations** text as a starting point for approved release notes; the internal evidence links are not customer copy. The [deployment ledger](docs/releases/README.md) records which build served traffic, including rebuilds that did not change the product.

## Unreleased

Development work is tracked in [the roadmap](https://github.com/kiumwong/liveward/issues/84). A draft PR or passing CI does not make a feature live.

## 0.5.1 — documentation update (December 8, 2026)

### What changed

We updated the documentation. This update didn't add website-building features.

### Known limitations

Liveward is an internal preview and isn't open to customers. The generation and publishing limits below still apply.

Internal evidence: [#96](https://github.com/kiumwong/liveward/pull/96) also updated the version reported by the service. The [deployment ledger](docs/releases/README.md#december-9-serving-snapshot-historical) records the serving build and health checks. This historical deployment entry is distinct from the subsequently published [v0.5.1 GitHub Release](https://github.com/kiumwong/liveward/releases/tag/v0.5.1).

## 0.5.0 — internal preview baseline (observed December 8, 2026)

### What changed

- Describe the site you want, ask for changes in plain language, and preview how it looks on a computer or phone.
- Share up to three websites you like for inspiration. Liveward takes design cues; it doesn't copy the sites.
- Publish a snapshot of your site or take it offline.

### Known limitations

- The preview is founder-only. Customer accounts and stable project URLs aren't available. Each publish creates a new link.
- Large reference pages may contribute only some design cues.
- Generation uses a shared daily limit. If other activity uses it up, generation pauses until the next UTC day. An attempt that starts can count even if it doesn't produce a site. See [shared generation limits](docs/CAPABILITIES.md#shared-generation-limits) for the historical limits.

Internal evidence: this is the first documented baseline for the observed 0.5.0 version, not its original launch date or a published release. [#55](https://github.com/kiumwong/liveward/pull/55) improved oversized reference handling; [#89](https://github.com/kiumwong/liveward/pull/89) raised the attempt cap. No inference was run for this record.
