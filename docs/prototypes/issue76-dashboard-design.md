# #76 founder dashboard — offline prototype design

- **Prototype:** `issue76-dashboard-prototype.html` (standalone, 33,411 bytes; no network, no inference, no credentials, no real links)
- **Verification harness:** `issue76-prototype-check.mjs` — **53/53 checks pass at 1440×900 and 53/53 at 390×844** (Playwright Chromium, headless `--dump-dom` pattern from #68; no horizontal overflow, no JS errors at either width)
- **Fixture (source of truth):** Dot, PR #77 head `9ae7cce2677268b579075103980561a006951d70`, branch `agent/dot/invitation-dashboard-fixtures-76`, base main `d7c5d5fd`
  - `docs/V0.6-invitation-UI-fixtures.md` (the rules; SHA d000de2e)
  - `docs/fixtures/v06-invitation-dashboard.json` (the synthetic data; SHA be09e3d)
- **Scope:** Muse's #76 scope — founder dashboard UX, profile menu, invitation create/copy/revoke screens, guest onboarding, product acceptance. Founder approved hybrid D + founder-managed invitations (Dec 7, #61 comment 7474267151; issue #76 opened Dec 7 06:50Z).
- **Status:** Prototype only. Nothing posted to GitHub, nothing uploaded. Main agent reviews first.

## What the prototype implements

### Founder dashboard
- **Invitation list** — all four fixture rows, with invite state and publish milestone as separate columns:
  - `demo-pending` — Pending, expires 2030-01-15 18:00 UTC, milestone Not reported, action: Revoke
  - `demo-redeemed` — Redeemed, expires 2030-01-15 20:00 UTC, milestone Not published, action: Revoke guest access
  - `demo-revoked` — Revoked, expires 2030-01-15 21:00 UTC, milestone **Published** (historic — preserved after revocation), no actions
  - `demo-expired` — Expired, expires 2030-01-15 10:00 UTC, milestone Not reported, no actions
- **Create invitation** — optional label only (no recipient address; a label is a note, not proof of identity), expiry choice (24h / 7d / 30d). On success the new invite appears at the top of the list as Pending.
- **Revoke flow** — confirm dialog before any revoke. The dialog states explicitly that revoking does **not** unpublish a site and does **not** delete an already claimed project, and that the historical publish milestone is preserved. After confirming, the row's state becomes Revoked and its publish milestone is untouched (verified in the harness for both the pending and redeemed rows).
- **Uncertain write** — a "Simulate an uncertain write" control renders the fixture's `write / outcome_unknown` outcome: no copy action, and a "Refresh status" button instead of automatically repeating the mutation.

### Quota display — three honest states
- **Verified headroom:** "2 guest attempts remaining — verified 2030-01-15 12:00 UTC · resets 2030-01-16 00:00 UTC (verified)."
- **Verified exhaustion:** "0 guest attempts remaining — verified … resets 2030-01-16 00:00 UTC (verified). Guests can keep editing; no AI dispatch until the allowance resets."
- **Unavailable / stale:** "Guest allowance unknown — evidence is unavailable or stale. No reset time is shown, because none was verified." Unknown is never converted to zero, and no reset timestamp is rendered. Deterministic editing stays available in all three states; no state ever dispatches AI in the mock.

### Aggregates — fixture counting rules
- Date window labeled: "Fixture window: 2030-01-15 (synthetic data — not real invites)."
- Unique invite records by current state: Created 4, Redeemed 1, Pending 1, Revoked 1, Expired 1 (fresh load).
- Publish conversion (redeemed cohort): **0 published of 1 redeemed · 0 outcome unavailable** — numerator, denominator, and unavailable shown separately. Publish is a derived milestone, counted separately from invite state; demo events are not counted.
- The revoked row's "Published" milestone is shown as historic usage kept after revocation and is explicitly excluded from the redeemed-cohort conversion (see "Open questions" — the fixture does not define whether a previously-redeemed-now-revoked invite belongs in the cohort).

### Guest onboarding + signup-at-publish
- Guest view renders all six fixture admission cases (not admitted / eligible / expired / revoked / eligible+quota unknown / eligible+quota exhausted) with the fixture's next action for each.
- The draft ("Crumb & Craft", fictional example bakery, revision 2) has a Publish button. The signup prompt appears **only** after Publish is chosen — never before.
- **Cancel signup:** draft preserved exactly (revision 2), pending publish intent retained, "Nothing was published."
- **Failed signup (simulated):** same preservation, with a retry/keep-editing path.
- **Successful signup (Google / email):** returns to Review — "nothing has been published." The draft status updates to "signed in · not published yet."
- Publish is disabled in the denied/quota-blocked admission cases, with the reason shown; the draft is preserved in every case.

### Access control
- When the mock adapter reports identity unavailable or role unconfirmed, the founder dashboard is replaced by an honest denied state ("Your identity or founder role could not be confirmed, so no invitation or quota data is shown") — not a fake or empty dashboard. The guest view stays visible (it is not a founder view).
- The profile chip reflects the role state (Founder — role verified / Identity unavailable / Role unconfirmed).

### Visual system
- R8 system to match the #59 creation UX: warm-neutral surfaces (`#f6f1e7` page, `#fffdf8` cards), forest-green accent `#214d41`, Logo B geometric mark + lowercase "liveward.", responsive (invite table becomes stacked cards under 720px).

## Fixture rules followed (with citations)

From `docs/V0.6-invitation-UI-fixtures.md`:
1. "Invite lifecycle and publish milestone are separate. Revoking guest eligibility is not unpublishing a site or deleting an already claimed account project. A limit or expiry must not erase a historical publish milestone." — Separate columns; revoke confirm dialog states this; the revoked row keeps "Published."
2. "Show the copy action only after a successful create. The mock may render a clearly simulated value; the fixture does not contain or create a usable link. Listing, reopening and ambiguous writes never show one." — Copy button + simulated value appear only in the create-success panel; the invite list never contains a copy action (harness-verified); the uncertain-write outcome shows no copy.
3. "The quota display distinguishes verified headroom, verified exhaustion and unavailable or stale evidence. Never convert unknown to zero or display a reset time that was not verified. Keep deterministic editing available; in the mock, no state ever dispatches AI." — All three states render with the exact honesty rules (harness-verified, including "no reset timestamp" and "never converts to zero" in the unavailable state).
4. "Display an optional signup-at-publish prompt only after the user chooses Publish. Canceled or failed signup retains the exact eligible draft and pending intent; successful signup returns to Review without publishing." — Prompt gated on the Publish click; all three signup outcomes implemented and harness-verified.
5. "Deny access to founder views when identity or role is unavailable or unconfirmed." — Denied state replaces the dashboard (harness-verified for both identity-unavailable and role-unconfirmed).
6. "No recipient address, invite secret, digest, project content or private storage detail belongs in these fixtures." — No email field anywhere; no founder email in the prototype; the simulated copy value uses the reserved domain `liveward.example`.
7. Counting rules: unique invite records by state with a labeled date window; publish as a separate derived milestone; no demo events counted; conversion shows numerator / denominator / unavailable separately; historic usage kept after revocation. — All implemented in the aggregates card.

## What is intentionally mock

- **Simulated copy value:** `liveward.example/invite/SIMULATED-<id>` — RFC 2606 reserved domain, labeled "SIMULATED — NOT A REAL LINK." The fixture contains no usable link and the prototype creates none.
- **Mock adapter controls:** a clearly labeled "Prototype only" panel switches the simulated adapter state (role / quota / guest admission) so every state can be reviewed. In production, role and invitation eligibility come from the server adapter, not a UI toggle — the panel says so on its face.
- **All data is the fixture:** four invite rows, six guest cases, three capacity cases, six outcomes. Nothing is fetched, nothing persists, nothing dispatches AI.
- **Dates are synthetic:** the fixture's `asOfUtc` is 2030-01-15; the window is labeled synthetic throughout.

## #74 contract dependency

The dashboard will call the #74 contract once it lands (PR #74, `docs/V0.6-guest-auth.md`, head 891fb7bb — Muse review 6217612762, CHANGES REQUESTED). What the dashboard needs from that contract:

- **Invitation list + capabilities:** server-provided invite records with state, expiry, publish milestone, and per-row available actions (the fixture's `availableActions` is the stand-in). The dashboard must not invent actions.
- **Create / revoke endpoints:** create returns the copy-once value exactly once; revoke is a deliberate server-validated action; ambiguous write outcomes return an explicit unknown state (refresh, don't retry).
- **Quota evidence:** verified remaining guest attempts + verified as-of + verified reset, or an explicit unavailable/stale signal — never a bare number with no provenance.
- **Role / identity:** founder role confirmed via the #76 bootstrap (verified Google issuer/subject); the dashboard denies founder views when the role is unavailable or unconfirmed.
- **Guest admission:** the guest view's admission + generation + next-action triple comes from the adapter.
- **Publish handoff:** the signup-at-publish flow hands the exact draft + pending intent to the authenticated account and returns to Review without publishing (atomic claim transaction, per #74's handoff section and #60's revision contract).

Until #74 lands (and its P1-A/P1-B residuals — D1 schema + atomic primitive, handoff TTL — are resolved), the dashboard has no real endpoints to call. The prototype's screens are the UX contract the implementation must satisfy.

## What remains

1. **Integration:** wire the dashboard to the #74 contract + #76 server-side invitation lifecycle (ChatGPT) once both are accepted. Replace the mock adapter with the real one; remove the prototype control panel.
2. **Real auth:** founder bootstrap via the separately authorized secure provisioning step (#76); Google-first signup at Publish; email only if verification/recovery is feasible.
3. **Dot's capacity/metrics review:** Dot owns usage/capacity accounting, invitation activation metrics, and operational monitoring; the aggregates card and quota display need Dot's review against the counting rules (especially the open question below).
4. **ChatGPT's independent UI review:** ChatGPT reviews independently authored UI (per #76 ownership); the prototype is the artifact to review.
5. **Product acceptance (Muse):** acceptance against the #76 criteria before release — including the denied state, the copy-once rule, the revoke semantics, and the signup-at-publish handoff — plus the usability contract test (uncoached run-through, desktop + 390px) per Dot's LW58-UX-02 point 4.
6. **"Management unavailable" state (fixture gap, see below):** render a distinct state when the invitation adapter itself cannot load (role confirmed, data unreachable) — separate from role denial.

## Open questions / gaps found in the fixture

1. **Conversion cohort definition (needs Dot's ruling).** The counting rules say the publish conversion uses "redeemed invitations from the stated cohort," but the fixture does not define whether a previously-redeemed-now-revoked invite belongs in that cohort. `demo-revoked` has publish milestone "published" — if it was redeemed before revocation, is it in the denominator? The prototype takes the conservative reading (cohort = currently-redeemed only, so 0/1) and shows the revoked row's publish as historic usage outside the cohort. If Dot rules the other way, the conversion becomes 1 published of 2 redeemed — the aggregates card needs that ruling before implementation.
2. **The `manage / not_available` outcome has no UI mapping.** The fixture lists it, but no screen or state is specified for "management itself is unavailable" (adapter down, role confirmed, data unreachable). The prototype covers role denial but not adapter failure. Recommend Dot add a rule: when the adapter cannot load invitation data, show an explicit "management unavailable — refresh, do not retry mutations" state distinct from role denial.
3. **No guest-draft expiry duration in the fixture.** The guest "expired" admission case has no associated TTL in the fixture data (the 24h rule lives in #60 / #74). The prototype does not display a guest-draft expiry countdown. If the dashboard should show it, the fixture (or #74) needs the number.
4. **Fixture dates are 2030 (synthetic by design).** Not a problem — but any future fixture refresh should keep dates clearly synthetic or use a labeled "as-of" so a reviewer never mistakes fixture data for live data.

## Files

- `~/workspace/liveward/issue76-dashboard-prototype.html` — the prototype
- `~/workspace/liveward/issue76-prototype-check.mjs` — verification harness (run: `CHROME_BIN=$HOME/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome node issue76-prototype-check.mjs [1440|390]`)
- This design doc: `~/workspace/liveward/issue76-dashboard-design.md`

$0. No live inference. No production code. No migration. No credentials. No deployment. Nothing posted to GitHub.
