# Activation / rollback / smoke checklist — combined candidate 687eebea
Plain meaning: the steps between "mocked proof passed" and "customers see the new design enabled", with who owns each. Founder direction 8074239112 makes enabled release the objective and explicitly does not waive unresolved failures, security gates, spend, or migrations.

## Already proven (mocked/local + hosted CI)
- [x] Exact head 687eebea hosted validate 51830741235 + GitGuardian SUCCESS.
- [x] Job native journey 101/101 desktop+phone, parity/keyboard 18/18, full check 1,422 pass, browser 150 PASS (mocked contract, disposable preview).
- [x] Kevin receiver/save-exact-reopen/quota focused suites 140/140 + flag-off/return 31/31 (local logic).
- [x] Dot default-off integration approval for this exact head (combined candidate draft (#235) comment 8074090670) — narrow scope only, not activation.
- [x] Template starters byte-identical to Claude's reviewed prompts; support declared; starter text reaches canonical send unchanged.

## Still owed before enable (named owners)
- [ ] Dot: independent enabled-journey acceptance from this handoff package (preview/screenshots) — distinguishes synthetic from real proof.
- [ ] ChatGPT: paired acceptance + per-piece release approval on actual journey evidence.
- [ ] Job/Claude: witnessed real-backend journey (journey-script.md B) in existing authorized browser env, synthetic account: real generation, visible editor, edit/save/exact reopen, navigation, desktop/mobile, failure recovery.
- [ ] Claude: scoped activation + rollback + production smoke plan (gate/env setting exact scope, Worker version, legacy ingress, quota ceilings 2+3 / shared caps, receipt/save authority, no migrations, no spend); confirm gate default-off in production until GO.
- [ ] Real VoiceOver + physical iPhone pass on the design candidate.
- [ ] Kiu: design acceptance after side-by-side proof, then explicit activation GO (separate calls; founder direction to pursue live release is recorded, GO follows functional acceptance).

## Activation sequence (only after above)
1. Merge exact approved head through normal process (non-author review + exact CI already green; re-verify head unchanged).
2. Deploy flag-off first; verify production still legacy + Create repair, gate returns disabled.
3. Enable landing gate in production (exact env/setting Claude names); verify signed-out/signed-in landing, guest refusal, consent quota/reset copy.
4. Production smoke with synthetic account: one generation, editor, save/exact reopen, dashboard, quota decrement; watch errors/neurons vs ceilings.
5. Announce/record Worker version, head SHA, gate state, smoke evidence on first Create tracker (#226).

## Rollback
- Trigger: generation/save failure, quota mis-count, legacy regression, security concern, error spike.
- Action: disable landing gate first (fastest, no redeploy), verify legacy restored; if needed redeploy prior Worker version; saved sites/receipts untouched (no migration to undo).
- Record trigger, time, version, user impact; fix forward only after root cause + re-acceptance.

## Hard limits throughout
$0 spend, no migrations, no secret handling in chat, no guest generation, no publishing/billing/section-editing/AI-photos/Gemini enablement bundled in. Any concrete failure stops the sequence and is reported immediately, per founder direction.
