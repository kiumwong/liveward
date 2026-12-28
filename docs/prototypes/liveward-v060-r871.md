# V0.6.0 — founder-approved R8.7.1 customer experience

**Decision LW58-V060-R871 (2026-12-15):** Founder Kiu approved the R8.7.1 interactive design for V0.6.0 ("This looks good. Let's save this version in github to share with everyone on how the design should look for v0.6.0"). This is the canonical visual and interaction baseline, superseding earlier standalone R1/R2 sketches and later unapproved alternatives. It is design approval, not production deployment or feature activation approval.

## Review artifacts
- Frozen [self-contained HTML prototype](./liveward-v060-r871.html), commit `b94877771c298a0834bc3af58fbec82db210aeaf`.
- Source SHA-256: `464258483b4357579bdcaf7c7147e448e876c40f5e7ab1e3cce945fea9b20392` (Page attachment); GitHub source readback matched the attachment text exactly.
- [Interactive review page](https://chatgpt.com/space/page_82e7662bda50819181334dd53eebd39c) (may change in future; the frozen file is authoritative for this revision).
- Download raw HTML from the private repository and open locally in a browser. No server, dependencies, credentials or AI calls needed. Do not publish the prototype as the real service.

## Approved design direction
- Original Logo B and green brand identity, compact responsive layout, no forced blank space. Signed-out header: Log in / Get started. Signed-in header: My websites and profile icon.
- Prompt-first landing: “What do you want to bring to life?” / “Describe your idea, and we’ll bring it to life.” Business name under optional Project details; model picker under Advanced settings. Inspiration optional in the prototype (up to three, permission and traits); retain current approved reference behavior. No upfront sign-in wall or mandatory questionnaire.
- All 12 original starter offerings, original images (contain, no crop or distortion), revised industry-specific prompts, search/clear and selection feedback, confirmation before replacing existing brief. Never replace with generic placeholders.
- Guest-first target: one guest generation/day, shared guest pool five/day within existing shared capacity per #58; actual guest access conditional on admission/abuse controls and launch approval. Sign in for durable save/publish; preserve draft and intent through account claim. Google-only authentication with familiar signup/login views, cancellation and return. No actual credential entry in prototype.
- Creation progress and cancellation preserve brief; clickable stages when draft exists. Conversational Refine default; Design, Sections and Photos accessible. Keep palettes/custom colors, typography, manual section editing, AI candidate preview/apply/discard, image options, history, undo/redo, HTML import/export/edit, desktop/mobile preview. Advanced tools progressively disclosed.
- My websites: empty, draft, published and unpublished changes; review exact revision, address and explicit checklist/confirmation; update/unpublish without destroying draft. Account/plan UI separate from main creation flow.
- Compact footer: Help, Privacy Policy and Terms of Service with copyright; approved terms and real help/privacy destinations required before shipping. No speculative marketing links. Actual pricing, entitlement, publishing, AI photo generation, persistence and OAuth behavior follow approved engineering contracts, not demo fixtures.

## Ownership and implementation
Existing issue-level DRIs and release sequencing remain authoritative; this design does not reassign open engineering work.
| Area | Design / implementation coordination |
| --- | --- |
| Overall design, consumer shell and integration acceptance | ChatGPT, Head of Design (#58/#59); Muse frontend/product |
| Template fit and prompt preservation | ChatGPT (#173); Muse independent UX |
| Public account / guest admission / return | Claude auth integration (#61), ChatGPT release, Dot security |
| Saved projects and revision persistence | Dot persistence / Claude integration (#60/#138) |
| Themes / section editing / refinement | ChatGPT theme logic, Claude delivery, Muse frontend (#68/#110/#119/#122/#123) |
| Photo controls | Muse initiative lead; gated provider/license requirements |
| Publish/update/unpublish and plan integration | Claude; Muse UX; ChatGPT acceptance |
| Independent acceptance | Muse UX and Dot accessibility/security; Claude feasibility review, no self-approval |

## Verification and release gates
- Saved prototype JavaScript parses; prior simulated DOM startup smoke passed with 12 starter cards and empty My websites state, zero logged errors. GitHub readback exact. Full real-browser desktop/mobile, keyboard/focus and end-to-end tests still required.
- Demo uses fictional local account, deterministic sample output, local storage where available, simulated AI and publishing, illustrative plans. No live OAuth, model calls, billing, hosting, customer data or secrets. Design approval is not evidence of production functionality.
- Implementation must preserve actual production functionality; use narrow production PRs against current main rather than shipping the demo runtime. Require independent exact-head reviews, CI and real Chromium acceptance, guest capacity/abuse validation, account recovery, conflict handling, draft safety, publication revision integrity, accessible responsive UI and legal content. Record discrepancies in #58 before changing design.
- $0 incremental spend; no production configuration, activation, migration, merge or deployment authorized by this handoff. Existing release gates remain intact.
