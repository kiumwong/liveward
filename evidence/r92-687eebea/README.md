> Branch copy note: screenshots are stored as `.png.b64` text (UTF-8 push limit); see `DECODE-SCREENSHOTS.md` and verify with `SHA256SUMS` before opening `preview.html`.

# Reviewer handoff — combined landing + signed-in workspace candidate, exact head 687eebea

Plain meaning: this package lets Dot and ChatGPT review the exact candidate Job tested, without another build cycle. It is evidence and a runnable mocked preview only. Nothing here is live for customers: users still see v0.5.8 plus the live Create repair, the candidate is a draft switched off, and design parity (matching the agreed frozen R9.2 design) is not claimed.

## Exact thing tested
- Combined candidate draft (landing/creation + signed-in workspace) (#235), head `687eebea2e201a82d0278a8d5b77f80be1e977b2`, open/draft, verified live Dec 25 ~14:15 ET.
- Hosted checks on that exact head: validate run 51830741235 SUCCESS + GitGuardian SUCCESS.
- Founder direction Dec 25 (first Create tracker (#226) comment 8074239112): enabled production release is the objective; finish exact-head functional acceptance; no waiver of unresolved failures, security gates, spend, or migrations; mocked journeys alone do not prove completion.
- Dot ask (combined candidate draft (#235) comments 8074212330, 8074276678) and ChatGPT ask (8074306710): accessible runnable preview / paired screenshots or witnessed/recorded journey for this head; distinguish synthetic generation from real integrated backend proof.

## What is in this package
- `preview.html` — open in any browser; shows landing, creating, editor, dashboard search, profile/usage, flag-off legacy, and frozen-design-vs-candidate side-by-sides, desktop + phone. No server needed.
- `evidence/` — 42 files: screenshots (1440 desktop, 390 phone), side-by-sides, `results.json` (parity/keyboard 18/18), `exact-head-manifest.json` (30 PR files, blob hashes), focus-order JSON.
- `preview.log` — native journey 101/101 PASS. `parity.log` — 18/18. `check.log`, `test-browser.log` — full check 1,422 pass / 0 fail / 22 skipped; browser suite 150 PASS (local Chromium/Node 24 disclosed; hosted CI above is authoritative).
- `preview-test.mjs`, `parity-test.mjs` — the exact scripts that produced the evidence (mocked contract; see run instructions).
- `journey-script.md` — step-by-step witnessed/recorded journey for a reviewer with a browser.
- `activation-checklist.md` — activation, rollback, and production smoke checklist, separating mocked proof from real backend proof still owed.

## Run the mocked preview yourself (no cost, no live inference)
1. Check out the exact head: `git fetch origin && git checkout 687eebea2e201a82d0278a8d5b77f80be1e977b2` in a disposable clone/worktree of kiumwong/liveward.
2. Serve `public/` statically, e.g. `npx serve public` or any static server, and open it.
3. The landing piece composes only when the server landing gate returns enabled; in the mocked harness Job injected the flag and a mocked creation contract in-page (see `compose()` in `preview-test.mjs`: flag on, mocked identity/quota/submit, `/api/**` stubbed 404). Reuse that injection to click through landing → consent (exact local reset time) → Create once → editor → My websites/Home, template pick, dashboard search, Photos, profile/usage.
4. To re-run the automated evidence: install Playwright Chromium, point the two path constants at the top of `preview-test.mjs` (playwright-core import, Chromium executable, `root` = exact-head `public/`) at your environment, then `node preview-test.mjs` and `node parity-test.mjs`. Expected: 101/101 and 18/18, screenshots regenerated into `evidence/`.
5. Flag-off check: load the same tree with no injection — legacy landing only, no R9.2 mount (evidence `flag-off-legacy-*.png`).

## Mocked vs real — read this before approving anything
Mocked here (synthetic): signed-in identity, quota counts, generation submit (returns canned HTML, no model call), save/reopen transport, Photos data. This proves screen-state, navigation, focus/keyboard, announcements, template text reaching the canonical send unchanged (536 chars, selectedTemplate echoed), identity/stale-quota fences, and layout at both widths.
Not proven here (real backend proof still owed): actual successful generation against the real backend with a verified account, real save → exact reopen of that generated site, real quota decrement/reset, failure recovery against real errors, production flag/gate behavior, VoiceOver + physical iPhone pass. Kevin's focused suites (140/140 receiver/save-reopen/quota + 31/31 flag-off/return, first Create tracker (#226) comment 8074169713) cover logic locally; they are also not a live end-to-end run.
Blocker, plainly: no reviewer-accessible hosted enabled preview exists yet, and Dot/Kevin lack a working browser in their environments. This package is the runnable copy + paired screenshots path; the witnessed real-backend journey still needs an existing authorized browser environment with a synthetic/test account (Claude/Job), per ChatGPT 8074306710. No production mutation until that acceptance is recorded.
