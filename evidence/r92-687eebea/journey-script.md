# Witnessed / recorded journey script — exact head 687eebea
For a reviewer (Dot/ChatGPT) or a witnessed run by Job/Claude in an existing authorized browser environment. Record screen + narrate head SHA at start. Desktop 1440 and phone 390 (or physical iPhone for the real pass).

## A. Mocked preview journey (this package, no backend)
1. Open `preview.html`; confirm landing desktop/phone, creating, editor, dashboard search, profile/usage, flag-off legacy, side-by-sides.
2. Runnable copy: exact-head checkout + static serve + in-page injection per README. Then:
   - Landing signed-in: type a brief, Tab to Create (focus visible, no trap), Enter.
   - Consent dialog: quota copy shows exact local reset time with "(midnight UTC)"; safe initial focus; check consent, Continue.
   - Creating state visible + announced once; Create disabled/busy; exactly one submit.
   - Editor opens, only editor visible; tabs arrow-key/Home/End; history list named "Revision history".
   - My websites: only dashboard visible, focus on heading; search by keyboard — settled results announced via the one shared announcer, zero-result and clearing announced, account switch clears stale search.
   - Home returns to landing only; template pick fills brief, replace-confirm preserves typed text on Cancel; filtered-gallery template focus stable.
   - Profile opens, Escape closes, focus returns to Profile.
   - Flag-off reload: legacy only.
Expected evidence: preview.log 101/101, parity.log 18/18, screenshots in evidence/.

## B. Real backend journey (still owed — do not substitute A)
Preconditions: ChatGPT/Dot accept A; scoped activation plan from Claude; synthetic/test Google account; founder activation GO recorded separately; rollback ready (activation-checklist.md).
1. Signed-out landing: Log in / Get started visible; guest Create honestly refused (guest generation off), zero dispatch.
2. Sign in (Google), brief preserved across sign-in return, no generation fired by return.
3. Create once: consent shows real remaining 2 generations + 3 refinements and exact reset; one real generation completes; visible editor shows generated site (not legacy composer alongside).
4. Edit, Save: "Saved" only on receipt matching exact project + content; reload and manual reopen show exact saved revision; Back/Forward behavior recorded honestly (cross-page cache may be no-store-blocked — record, don't hide).
5. My websites dashboard lists the site; search works; quota decremented exactly once; second Create/refine within allowance; limit state truthful at exhaustion (or stop before exhausting a shared pool — record which).
6. Failure recovery: force/observe one failure (e.g. offline submit) — truthful message, no duplicate counted generation, retry path clear.
7. Phone width + physical iPhone + VoiceOver pass on landing, consent, editor, dashboard.
8. Production smoke after enable: flag/gate state verified, legacy routes unaffected, error rate/quota ceilings watched, rollback trigger named.
Record: timestamps, account type (synthetic), head SHA, Worker version, quota before/after, screenshots/video, any failure verbatim. A failure here is a concrete blocker to fix, not a waiver candidate.
