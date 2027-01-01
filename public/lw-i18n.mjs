// #275 slices 1-25 (slice 25: re-audit vs main 880dc4e6, +47 live keys
// from #315/#323/#327/#328; #306 autosave + #329 photo inspiration deferred
// switched-off; slice 24: compact globe trigger + copy-drift re-audit
// vs main 19480946, +20 keys, 930 -> 950, 7 en-verbatim keys corrected for
// #296 account settings/sign-out and #310 allowance copy; local, NOT live)
// slice 23: palette/colour editor, +42 keys, 888 -> 930;
// en verbatim join/palette-studio.mjs + join/palette-host.mjs + index.html
// Design panel, main 2f98da80 snapshot; preset names + hex values verbatim,
// Cancel reuses common.cancel, stale editor.design.paletteHint untouched)
// slices 1-19 — Studio localization foundation + real-header mount +
// Create landing body + Inspiration/Feature Library surface + JS-rendered
// library catalog (feature titles/descriptions, category filters) +
// JS-rendered library controls/choices/detected/chips/add-website copy +
// clarify/auth/consent/replace dialogs and shared footer + Create
// progress screen (waiting/slow/very-slow/resumed, every failure reason,
// unknown outcome, cancel/completed states, actions, announcements,
// usage-check notes) and template gallery card chrome (type/note/use
// states/aria/no-match/search announcement; prompts stay English) +
// sign-in page (heading/intro/every status/action) and account panel
// + My websites dashboard chrome (title/status/search/list/V8 card/
// legacy rename-delete/guard+action notes/save badges) +
// saved-version history/restore (canonical rows, preview/restore
// panel, flow/blocked/outcome lines, legacy local history) +
// conflict notes/choices + capacity/export note + check-save lines
// (slice 10; publishing note stays not-available-yet as served) +
// corrupt-draft recovery panel/reasons/status, inspiration-toggle
// unavailable copy + check announcements, dashboard quota note
// composition (frozen copy + presenter announcement/aria), and
// workspace availability/storage status (slice 11) + legacy editor
// status surface: creation hints, reference status, photo-swap status,
// candidate panel, import/artwork/image status (slice 12; download
// button reuses capacity.exportHtml, sample reuses corrupt.loadSample)
// + landing announcements: every announce() call site in
// lw-landing.mjs (template/clarify/account/create/inspiration;
// slice 13, already-covered sites reuse their existing keys) +
// reference/photo row chrome: reference list rows (Primary/Additional,
// read-by/partial/layout/signals suffixes, sampling notes, trait
// placeholder/aria, features-to-borrow legend/note, Remove/Dismiss
// buttons+aria), photo rows (legend, no-photo option, describe-photo
// label/placeholder, use-my-own-photo button/aria, rights label, undo
// button), curated-photo status and quality-report lines (slice 14;
// too-close note reuses library.detectedTooClose, Dismiss text reuses
// clarify.dismiss, slot names reuse legacy.photo.slot.*) +
// generation/refinement activity and metrics lines and health/model
// lines (slice 15; AI model label reuses project.advancedModel,
// model names and server-streamed activity/host failure messages
// stay host data verbatim, publishing activity copy not added) +
// editor tabs/panels chrome (slice 16: editor head draft/live labels,
// Design/Sections/Refine/Photos tabs and panel static copy, preview/
// code/desktop/mobile toolbar and viewport labels; Photos tab/heading
// reuses rows.photo.legend, revision-history heading reuses
// history.title, candidate/import/sample/export reuse slices 10/12,
// palette names, section headings and project titles stay verbatim,
// session project list is dead copy in the public boot and was not
// localized, no switched-OFF section/photo-editor/publishing copy)
// + remaining editor status() lines reachable in the public boot
// (slice 17: undo/redo blocked by uncommitted HTML edits, restored
// draft revision, uncommitted edits discarded, incomplete-HTML
// commit refusal, private-workspace-unavailable status; Sample
// loaded reuses corrupt.status.sampleLoaded, restore-blocked and
// restored-as-draft reuse history.local.*, publishing-unavailable
// status reuses nav.publishUnavailable. Review-stage copy, the
// brief-used box and the 1 Brief/2 Customize/3 Review flow nav were
// checked and are dead/publishing-adjacent in the served public
// boot, so they were not localized — see slice 17 README; no
// switched-OFF section/photo-editor/publishing copy added)
// + workspace create/recover controls and creation outcome notes
// (slice 18: create-box name/idea labels+placeholder, Retry same
// creation, Recover unsaved edits, embedded-image consent label,
// and the seven canonical creation action notes in
// workspace-mount.mjs; the Create website button reuses
// dashboard.create. Favicon #276 added no customer-reachable copy
// — see slice 18 README audit; no switched-OFF copy added)
// (local candidate, not live). Slice 18 en values are verbatim from
// workspace-mount.mjs createBox/consentLabel/recoverBtn/createWebsite
// + readCreationPending note. Slice 17 en values are verbatim from
// app.js undo/redo/discardCode/code-change/projectsButton status()
// call sites. Slice 16 en values are verbatim from
// index.html #editor and app.js updateLabels/mobile/renderPalettes/
// renderSectionsOutline. Slice 15 en values are verbatim from
// app.js activity/startActivity/endActivity/showMetrics/
// createWebsite/refineWebsite/referenceShortfall and the model-default
// + health fetches, and index.html #health/#model/#activityPanel.
// Slice 14 en values are verbatim from
// app.js renderReferences/samplingNote/renderPhotoSwap/render curated
// status, index.html photo fieldset, and design.js repairSummary.
// Slice 13 en values are verbatim from
// lw-landing.mjs announce() call sites. Slice 9 en values are verbatim from
// sign-in.html/sign-in.js, index.html account panel,
// studio-public-auth.js, app.js availability copy, workspace-mount.mjs,
// workspace-dashboard-v8.mjs, dashboard-nav.mjs and
// autosave-controller.mjs saveLabel. Slice 8 en values are verbatim from
// lw-create-progress.mjs deriveView/dispatch/fail copy, lw-landing.mjs
// progress-host + renderGallery copy and lw-landing-data.mjs starter
// notes. Slice 7 en values are verbatim from index.html dialog/footer
// markup, lw-landing.mjs handlers and lw-landing-data.mjs LW_STARTERS
// types. Slice 3/4 en values are verbatim from
// fresh228-dec29/v3-tree/public/index.html (main 54cf7e98),
// lw-landing-create.mjs quota copy, and lw-library.mjs count copy.
// Slice 5 en titles are verbatim from feature-labels.js FEATURE_LABELS,
// descriptions/category names/preview line from lw-library.mjs.
// Slice 6 en values are verbatim from lw-library.mjs, lw-landing.mjs
// (chips + add-website handler) and lw-landing-inspiration.mjs
// (ready/failure copy); {feature}/{source}/{url} are the only
// interpolations and carry a localized title, a hostname, or the
// user's own URL verbatim — never translated user content.
// Locales: en (default/fallback), zh-Hans, zh-Hant. No network, no DB,
// persists ONLY the language preference. User/generated content is never
// translated or mutated by this module.
export const SUPPORTED_LOCALES = ["en", "zh-Hans", "zh-Hant"];
export const LOCALE_LABELS = {
  en: "English",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
};
export const PREF_KEY = "lw-locale-v1";

export const MESSAGES = {
  en: {
    "app.title": "Liveward — Bring your vision to life",
    "nav.create": "Create",
    "nav.inspiration": "Inspiration",
    "nav.editor": "Editor",
    "nav.myWebsites": "My websites",
    "nav.account": "Account",
    "nav.logIn": "Log in",
    "nav.getStarted": "Get started",
    "nav.signOut": "Sign out",
    "nav.language": "Language",
    "nav.publish": "Publish",
    "nav.publishUnavailable": "Publishing isn't available yet.",
    "nav.home": "Liveward home",
    "nav.studio": "Studio",
    "nav.openProfile": "Account settings",
    "nav.profile": "Account settings",
    "hero.eyebrow": "FROM IDEA TO LIVE",
    "hero.heading": "What do you want to bring to life?",
    "brief.label": "Your idea",
    "brief.placeholder":
      "A website for my bakery with a menu, opening hours, and a warm, modern design…",
    "brief.clarify": "Help me clarify my idea",
    "brief.browseLibrary": "Browse Feature Library →",
    "brief.businessName": "Business name",
    "brief.optional": "Optional",
    "create.button": "Create website ↑",
    "create.creating": "Creating your website…",
    "templates.heading": "Start with a template",
    "templates.search": "Search templates",
    "quota.remaining":
      "{count, plural, one {# generation left today} other {# generations left today}}",
    "quota.reset": "Resets {time} (midnight UTC).",
    "status.checking": "Checking…",
    "status.saved": "Saved",
    "status.unsaved": "Unsaved changes",
    "error.generic":
      "Something went wrong. Your work is still here — please try again.",
    "hero.subhead":
      "Describe your idea. We will help you turn it into an application.",
    "create.cardLabel": "Create your website",
    "brief.count": "{count} / 4000 characters",
    "brief.overLimit": " — shorten your idea or notes by {count} characters",
    "brief.addInspiration": "＋ Add inspiration · {count}",
    "brief.optionalParen": "(optional)",
    "create.signInNote":
      "Sign in to create — your idea stays in this tab; signing in keeps it for that return.",
    "project.details": "Project details",
    "project.advanced": "Advanced settings",
    "project.advancedModel": "AI model",
    "project.advancedNote":
      "Model choices appear here when generation is switched on.",
    "templates.count": "{count, plural, one {# template} other {# templates}}",
    "templates.hint":
      "Not sure where to start? Pick a business type, then customize the ready-to-edit prompt.",
    "templates.searchPlaceholder": "Search templates…",
    "templates.note":
      "All 12 templates are editable prompt starters. Original illustrations are design inspiration, not generated websites. Example businesses are fictional.",
    "quota.fallback":
      "Your free allowance is 2 generations and 3 refinements a day. Reset time is shown when you create.",
    "quota.checking": "Checking your remaining allowance…",
    "quota.unavailable":
      "We couldn't check your remaining allowance. Creating will confirm it first.",
    "quota.allowance":
      "Free allowance: {generations} of 2 generations and {refinements} of 3 refinements left today.",
    "quota.resetFallback": "Resets at midnight UTC.",
    "quota.sharedOut":
      "Today's shared allowance is used up. You can create again after the reset; your idea is kept.",
    "quota.exhausted":
      "You can create again after the reset; your idea is kept.",
    "inspiration.intro":
      "Analyze a website or pick layouts from the feature library.",
    "inspiration.sourceLabel": "Inspiration source",
    "inspiration.analyzeTab": "Analyze a website",
    "inspiration.libraryTab": "Feature Library",
    "inspiration.siteTitle": "Get ideas from a website you like",
    "inspiration.siteIntro":
      "Explore the layout and features of a site you like.",
    "inspiration.websiteUrl": "Website URL",
    "inspiration.traitLabel": "What do you want to borrow? (optional)",
    "inspiration.traitPlaceholder": "E.g. menu layout, gallery, typography…",
    "inspiration.rights":
      "I have permission to analyze this public website for design inspiration.",
    "inspiration.addWebsite": "Add website",
    "inspiration.analyzeWebsite": "Analyze website",
    "inspiration.analyzeHint":
      "You can add a website now. Analyzing it needs you to sign in.",
    "inspiration.yours": "Your inspiration",
    "inspiration.use": "Use inspiration",
    "inspiration.selectionsNote":
      "Selections guide one website draft. Your business’s own content stays the source of truth.",
    "inspiration.choiceCount":
      "{count, plural, one {# feature selected} other {# features selected}}",
    "inspiration.noneSelected": "No features selected yet",
    "library.title": "Build with the Feature Library",
    "library.intro":
      "Tap a card to preview its layout. Select up to 6 features, with or without a website URL.",
    "library.search": "Search features",
    "library.searchPlaceholder": "Search features (menu, booking, gallery…)",
    "library.categories": "Categories",
    "library.finePrint":
      "Booking uses your own link or contact details. Contact and newsletter forms are layout only unless connected to a service.",
    "library.noteTitle": "Feature note",
    "library.noteIntro":
      "Tell Liveward what you like about this feature. This is your own instruction, not source content.",
    "library.notePlaceholder": "E.g. Larger photos, fewer columns",
    "library.saveNote": "Save note",
    "library.previewLabel": "Layout preview · Fictional café",
    "library.closePreview": "Close preview",
    "library.back": "Back",
    "library.addFeature": "Add feature",
    "library.removeFeature": "Remove feature",
    "library.sixSelected": "6 of 6 selected",
    "library.found": "{count, plural, one {# feature} other {# features}}",
    "library.selectedCount": "{count} / 6 selected",
    "library.selectedFullSuffix": ". Remove one to add another.",
    "feature.hero-media.title": "Big photo at the top",
    "feature.hero-media.description": "Photo-led first impression",
    "feature.hero-text.title": "Headline-led top section",
    "feature.hero-text.description": "A prominent message with a clear action",
    "feature.menu-list.title": "Menu or price list",
    "feature.menu-list.description":
      "Simple lists with owner-supplied items and prices",
    "feature.menu-table.title": "Menu as a price table",
    "feature.menu-table.description": "Organized items and prices",
    "feature.menu-cards.title": "Menu as photo cards with prices",
    "feature.menu-cards.description": "Photo-led offerings and prices",
    "feature.services-cards.title": "Services as cards",
    "feature.services-cards.description": "Service summaries in cards",
    "feature.services-list.title": "Services list",
    "feature.services-list.description": "An easy-to-scan service list",
    "feature.gallery-grid.title": "Photo gallery: grid",
    "feature.gallery-grid.description": "Even rows of imagery",
    "feature.gallery-masonry.title": "Photo gallery: mixed-size grid",
    "feature.gallery-masonry.description": "Varied photo sizes",
    "feature.gallery-carousel.title": "Photo gallery: slideshow",
    "feature.gallery-carousel.description": "Sequential photo viewing",
    "feature.reviews-quotes.title": "Customer reviews",
    "feature.reviews-quotes.description": "Your real customer reviews",
    "feature.reviews-carousel.title": "Customer reviews slideshow",
    "feature.reviews-carousel.description": "Your real reviews in a slideshow",
    "feature.faq-accordion.title":
      "Common questions (FAQ) with expandable answers",
    "feature.faq-accordion.description": "Expandable questions and answers",
    "feature.faq-list.title": "Common questions (FAQ)",
    "feature.faq-list.description": "Visible questions and answers",
    "feature.booking-embed.title": "Online booking section",
    "feature.booking-embed.description":
      "Original booking layout; use your own booking link",
    "feature.booking-link.title": "Book-now button",
    "feature.booking-link.description":
      "Link to your own booking or contact page",
    "feature.hours-map-map.title": "Map and location",
    "feature.hours-map-map.description": "Your business address and location",
    "feature.hours-map-hours.title": "Opening hours",
    "feature.hours-map-hours.description": "Your own opening hours",
    "feature.contact-form-form.title": "Contact form",
    "feature.contact-form-form.description": "Layout only until connected",
    "feature.newsletter-signup.title": "Newsletter signup",
    "feature.newsletter-signup.description": "Layout only until connected",
    "library.category.all": "All",
    "library.category.content": "Content",
    "library.category.media": "Media",
    "library.category.trust": "Trust",
    "library.category.actions": "Actions",
    "library.previewFullPrefix":
      "Six library features selected. Remove one to add another. ",
    "library.previewSampleSuffix":
      ". Sample content only. Your website will use your own details.",
    "library.descriptionFallback": "Booking layout",
    "library.select": "Select",
    "library.selected": "Selected",
    "library.previewLayout": "Preview layout",
    "library.selectFeature": "Select {feature}",
    "library.addNote": "+ Add note",
    "library.editNote": "Edit note ✓",
    "library.addNoteFor": "Add note for {feature}",
    "library.editNoteFor": "Edit note for {feature}",
    "library.noMatching":
      "No matching features. Try another search or category.",
    "library.choiceEmptyWithSites":
      "Select features to borrow, or keep the website as overall design inspiration.",
    "library.choiceEmptyNoSites":
      "Choose features from analyzed websites or Liveward’s library.",
    "library.removeFrom": "Remove {feature} from {source}",
    "library.removeSummary": "Remove {feature}",
    "library.detectedChoose": "Choose features from this website",
    "library.detectedNone":
      "No specific features found. Try the Feature Library.",
    "library.browseLibrary": "Browse Feature Library",
    "library.detectedTooClose":
      "You've picked a lot of this site, so Liveward will aim for different colors, fonts and section order to keep your site your own. Check the preview.",
    "library.detectedPreview": "{feature} · Preview layout",
    "inspiration.chipWillCheck": "Will be checked before Create",
    "inspiration.chipReady": "Ready",
    "inspiration.chipReadyPartial":
      "Ready. This page is very large, so only part of its structure was read.",
    "inspiration.chipReadyPage":
      "Ready. This page is long, so part of the middle was skipped.",
    "inspiration.chipReadyStyles": "Ready. Only some of its styles were read.",
    "inspiration.chipReadyPageStyles":
      "Ready. Part of this long page and some of its styles were skipped.",
    "inspiration.retry": "Retry",
    "inspiration.retryAria": "Retry checking inspiration website {url}",
    "inspiration.removeWebsiteAria": "Remove inspiration website {url}",
    "inspiration.failure.disabled":
      "Inspiration isn't available yet. Remove this link to create.",
    "inspiration.failure.reference_limit":
      "Today's limit for checking websites is reached. Remove this link to create now, or retry after midnight UTC.",
    "inspiration.failure.not_checked":
      "This link changed after it was checked. Retry or remove it.",
    "inspiration.failure.permission_required":
      "Remove this link and add it again to confirm permission.",
    "inspiration.failure.sign_in_required": "Sign in, then retry.",
    "inspiration.failure.session_changed": "Your sign-in changed. Retry.",
    "inspiration.failure.access_blocked":
      "This website blocks automated readers. Remove it or use another page.",
    "inspiration.failure.rate_limited":
      "This website is limiting readers right now. Retry later or remove it.",
    "inspiration.failure.page_not_found":
      "Page not found. Remove it and check the address.",
    "inspiration.failure.non_html":
      "This link isn't a web page we can read. Remove it or use another page.",
    "inspiration.failure.page_too_large":
      "This page is too large to read. Remove it or use a smaller page.",
    "inspiration.failure.invalid_reference":
      "This address can't be used. Remove it and add a public HTTPS page.",
    "inspiration.failure.unsafe_dns":
      "This address isn't public. Remove it or use another page.",
    "inspiration.failure.dns_not_found":
      "Website not found. Remove it and check the address.",
    "inspiration.failure.dns_no_address":
      "Website not found. Remove it and check the address.",
    "inspiration.failure.redirect_limit":
      "This link redirects too often. Remove it and add the final address.",
    "inspiration.failure.reference_timeout":
      "This website took too long to answer. Retry or remove it.",
    "inspiration.failure.generic":
      "Couldn't check this website. Retry or remove it.",
    "inspiration.addTooMany": "You can add up to three inspiration websites.",
    "inspiration.addConfirmPermission":
      "Confirm permission to use the reference as inspiration.",
    "inspiration.addEnterHttps": "Enter a public HTTPS URL.",
    "inspiration.addAlreadyAdded": "This website is already added.",
    "inspiration.addUrlTooLong": "That URL is too long.",
    "inspiration.addedToBrief": "Inspiration added to your brief.",
    "inspiration.addedSignedIn":
      "Website added to Your inspiration. It hasn't been analyzed yet.",
    "inspiration.addedSignedOut":
      "Website added to Your inspiration, not analyzed yet. Choose Use inspiration to keep it when you sign in.",
    "clarify.title": "Clarify your idea",
    "clarify.intro":
      "Optional: choose a business type and describe what visitors should do. Your brief changes only when you select Add to brief.",
    "clarify.goalLabel": "What should visitors do?",
    "clarify.goalPlaceholder": "Book an appointment, browse a menu…",
    "clarify.dismiss": "Dismiss",
    "clarify.addToBrief": "Add to brief",
    "clarify.tooLong": "Your brief is too long. Shorten it first.",
    "clarify.added": "Clarification added to your editable brief.",
    "starter.restaurants": "Restaurants & cafés",
    "starter.design": "Design & portfolios",
    "starter.localServices": "Local services",
    "starter.beauty": "Beauty & wellness",
    "starter.fitness": "Fitness & studios",
    "starter.retail": "Retail & boutiques",
    "starter.florists": "Florists",
    "starter.professional": "Professional services",
    "starter.realEstate": "Real estate",
    "starter.hotels": "Hotels & hospitality",
    "starter.events": "Events & weddings",
    "starter.education": "Education & tutoring",
    "auth.title": "Save your work",
    "auth.body":
      "Your idea stays in this browser until you sign in. Signing in lets you save and reopen your website.",
    "auth.google": "Continue with Google",
    "auth.notNow": "Not now",
    "auth.signedIn": "Signed in. Your idea is kept — nothing was created.",
    "consent.title": "Before we create your website",
    "consent.body":
      "Creating sends your idea and selected feature notes for generation. Your idea stays on this page if you cancel.",
    "consent.reviewNotes": "Review feature notes",
    "consent.checkLabel":
      "I understand my idea will be sent to create my website.",
    "consent.continue": "Continue",
    "replace.title": "Replace your current idea?",
    "replace.body":
      "This replaces the current brief with the selected template prompt. Your business name and inspiration stay.",
    "replace.useTemplate": "Use template",
    "replace.ideaKept": "Your idea is kept.",
    "footer.tagline": "Design and edit your website in one place.",
    "footer.explore": "Explore",
    "footer.resources": "Resources",
    "footer.createWebsite": "Create a website",
    "footer.templates": "Templates",
    "footer.featureLibrary": "Feature library",
    "footer.privacyLink": "Privacy",
    "footer.backToTop": "Back to top ↑",
    "progress.heading.creating": "Creating your website",
    "progress.heading.checking": "Checking on your website",
    "progress.heading.ready": "Your website draft is ready",
    "progress.heading.handoffFailed":
      "Your draft is ready, but the editor didn't open",
    "progress.heading.unconfirmed": "We couldn't confirm that generation",
    "progress.heading.chargedUnsaved": "Your draft generated but wasn't saved",
    "progress.heading.reloadGenerated":
      "Your website generated, but this page didn't receive it",
    "progress.heading.failed": "That didn't generate",
    "progress.heading.cancelled": "Generation cancelled",
    "progress.body.pending":
      "Creating your website… this can take a little while. Please keep this page open.",
    "progress.body.slow":
      "This is taking a little longer. Please keep this page open.",
    "progress.body.verySlow":
      "We’re still waiting for a result. Please keep this page open.",
    "progress.body.resumed":
      "This page reloaded while your website was being created. We're checking what happened. Your idea is kept — please don't create again yet.",
    "progress.body.cancelled":
      "Your idea is kept — you can create again or edit it.",
    "progress.body.opening": "Opening it in the editor…",
    "progress.body.handoffFailed":
      "Your website generated and counted toward today's allowance, but the editor didn't open. Opening the editor won't use another generation.",
    "progress.failure.limitPersonal":
      "You've used today's free generations. Your idea is kept.",
    "progress.failure.limitShared":
      "Today's shared free allowance is used up. Your idea is kept.",
    "progress.failure.limitUnknown":
      "Today's free generations are used up. Your idea is kept.",
    "progress.failure.signIn":
      "Sign in to create your website. Your idea is kept — it didn’t count against your allowance.",
    "progress.failure.busy":
      "Another creation is already in progress. Please wait for it to finish. Your idea is kept.",
    "progress.failure.chargedUnsaved":
      "Your website generated, but it couldn’t be saved to the editor, and that generation counted against your allowance. Your idea is kept. Trying again uses another generation.",
    "progress.failure.reloadGenerated":
      "This page lost its connection before the result arrived, so we can’t tell from here whether your website was saved. Check My websites before trying again. That generation counted against your allowance. Your idea is kept. Trying again uses another generation.",
    "progress.failure.notSent":
      "Creating your website was interrupted before it started. It didn’t count against your allowance. Your idea is kept.",
    "progress.failure.consent":
      "Please confirm before creating. Your idea is kept — it didn’t count against your allowance.",
    "progress.failure.editBrief":
      "Check your idea and try again. It didn’t count against your allowance.",
    "progress.failure.counted":
      "That didn’t generate, and that generation counted against your allowance. Your idea is kept. Trying again uses another generation.",
    "progress.failure.notCounted":
      "That didn’t generate. It didn’t count against your allowance. Your idea is kept.",
    "progress.failure.unconfirmed":
      "We couldn't confirm whether that generated, and it may still complete. Your idea is kept — please don't create again yet, so you don't use another generation. Check your usage or My websites below: a new draft there means it generated.",
    "progress.action.cancel": "Cancel generation",
    "progress.action.cancelling": "Cancelling…",
    "progress.action.backKeepsGoing": "Back — generation keeps going",
    "progress.action.backToIdea": "Back to your idea",
    "progress.action.signIn": "Sign in",
    "progress.action.waitForReset": "Wait for reset",
    "progress.action.wait": "Wait",
    "progress.action.checkUsage": "Check my usage",
    "progress.action.checkMyWebsites": "Check My websites",
    "progress.action.retryUsesAnother": "Try again — uses another generation",
    "progress.action.createAgainUsesAnother":
      "Create again — uses another generation",
    "progress.action.openEditor": "Open the editor",
    "progress.announce.ready": "Your website draft is ready in the editor.",
    "progress.announce.handoffFailed":
      "Your draft is ready, but the editor didn't open. Opening the editor won't use another generation.",
    "progress.announce.cancelWaiting": "Cancelling… waiting for confirmation.",
    "progress.announce.cancelledNotCounted":
      "Generation cancelled. It didn't count against your allowance. Your idea is kept.",
    "progress.announce.cancelledCounted":
      "Generation cancelled. That generation counted against your allowance. Your idea is kept.",
    "progress.announce.cancelledUnconfirmed":
      "Generation cancelled. We can't confirm whether it counted against your allowance. Your idea is kept.",
    "progress.announce.cancelRefused":
      "That generation couldn't be cancelled, so it's still creating your website.",
    "progress.announce.reconciled":
      "That generation has been checked. You can create again.",
    "progress.announce.unconfirmedBlock":
      "We couldn't confirm whether that generated, and it may still complete. Please don't create again yet, so you don't use another generation.",
    "progress.announce.cantStart":
      "That creation can't start yet. Your idea is kept.",
    "progress.announce.myWebsites": "Your websites. Your idea is kept here.",
    "progress.announce.myWebsitesFailed":
      "Your websites couldn't open. Your idea is kept here.",
    "progress.check.stillUnconfirmed":
      "We still couldn't confirm that generation.",
    "progress.check.checkedJustNow":
      "Checked just now: {quota} That still can't confirm this attempt — check My websites for a new draft before creating again.",
    "progress.check.usageUnavailable":
      "We couldn't check your usage just now, so that generation is still unconfirmed. Check My websites for a new draft before creating again.",
    "progress.check.myWebsitesUnavailable":
      "My websites isn't available here yet, so that generation is still unconfirmed. Please don't create again yet.",
    "templates.useAria": "Use {type} template",
    "templates.selectedEdit": "Selected · edit prompt",
    "templates.selectedNotApplied":
      "Selected prompt · template not applied yet — tap to clear",
    "templates.noMatching": "No matching templates.",
    "templates.clearSearch": "Clear search",
    "templates.shownCount":
      "{count, plural, one {# template shown.} other {# templates shown.}}",
    "templates.clearedAnnouncement":
      "Template selection cleared. Your edited prompt is kept and will be used as written.",
    "templates.selectedAnnouncement":
      "{type} template selected. Edit the ready-to-edit prompt.",
    "templates.promptAddedAnnouncement":
      "{type} starter prompt added. The template selection itself isn't applied by Create yet — clear it before creating, or keep editing the prompt.",
    "templates.notAppliedCreateAnnouncement":
      "That starter template isn't applied by Create yet, so nothing was sent. Tap the selected template to clear it and create from your edited prompt. Your idea is kept.",
    "starterNote.restaurants": "Warm editorial · menu & location",
    "starterNote.design": "Minimal editorial · selected work",
    "starterNote.localServices": "Clean & approachable · service leads",
    "starterNote.beauty": "Soft luxury · treatments & bookings",
    "starterNote.fitness": "Bold modern · classes & schedules",
    "starterNote.retail": "Product-led · curated collections",
    "starterNote.florists": "Botanical · arrangements & inquiries",
    "starterNote.professional": "Confident · expertise & consultations",
    "starterNote.realEstate": "Architectural · listings & inquiries",
    "starterNote.hotels": "Immersive · rooms & local experiences",
    "starterNote.events": "Romantic editorial · events & inquiries",
    "starterNote.education": "Bright & accessible · programs & enrollment",
    "signin.title": "Sign in — Liveward",
    "signin.heading": "Welcome to Liveward",
    "signin.headingBack": "Welcome back",
    "signin.intro":
      "Sign in or create an account to save your work and pick up where you left off.",
    "signin.checking": "Checking account availability…",
    "signin.cancel": "Cancel sign-in",
    "signin.navLabel": "Studio navigation",
    "signin.backToStudio": "Back to Studio",
    "signin.continueInStudio": "Continue in Studio",
    "signin.otherTabHint":
      "If you started in another tab, your unsaved work stays in that tab.",
    "signin.privacySupport": "Privacy and support",
    "signin.status.ready": "Ready to sign in.",
    "signin.status.signedIn":
      "You are signed in. Continue your idea or open a saved website.",
    "signin.status.unavailable": "Public sign-in is not available right now.",
    "signin.status.failed":
      "Google sign-in could not be completed. Cancel the previous attempt before trying again.",
    "signin.status.completeCheck": "Complete the security check to continue.",
    "signin.status.checkComplete":
      "Security check complete. Continue with Google.",
    "signin.status.checkUnavailable":
      "Security check unavailable. Cancel before trying again.",
    "signin.status.checkExpired":
      "Security check expired. Cancel before trying again.",
    "signin.status.couldNotStart":
      "Sign-in could not be started. Cancel before trying again.",
    "signin.status.challengeUnavailable": "Sign-in challenge unavailable.",
    "signin.status.serviceLoad": "Security check service could not load.",
    "signin.status.display": "Security check could not be displayed.",
    "signin.status.cancelBeforeTrying": "Cancel before trying again.",
    "signin.status.cancelled":
      "Sign-in cancelled. Return to Studio or try again.",
    "signin.status.cancelUnconfirmed":
      "Cancellation could not be confirmed. Return to Studio and check your account status.",
    "account.yourAccount": "Google account",
    "account.privacyOpens": "Privacy policy (opens a new tab)",
    "account.deletionOpens": "Request account deletion (opens a new tab)",
    "account.googleOpens": "Continue with Google (opens a new tab)",
    "account.refresh": "Refresh account status",
    "account.workspaceChecking": "Checking private workspace…",
    "account.workspaceUnavailable":
      "Private workspace is temporarily unavailable. Please try again later.",
    "account.workspaceUnavailableSeparate":
      "Private workspace is temporarily unavailable. Sign-in is available separately.",
    "account.state.signedIn":
      "Signed in with Google. Private saving requires an available workspace. Your saved websites stay private unless you publish them.",
    "account.state.anonymous":
      "Sign in or create an account in a separate tab. Your current draft stays here.",
    "account.state.unavailable":
      "Account status unavailable. Refresh to check again.",
    "account.state.signedOut":
      "Signed out. Saved websites remain in your account.",
    "account.state.signOutUnconfirmed":
      "Sign-out could not be confirmed. Refresh account status before retrying.",
    "account.googleVerified": "{email} (Google verified)",
    "account.workspaceRow": "Workspace: {value}",
    "account.languageRow": "Language: {value}",
    "dashboard.yourWebsites": "Your websites",
    "dashboard.subtitle": "Pick up where you left off.",
    "dashboard.create": "Create website",
    "dashboard.checkingAccount": "Checking your account…",
    "dashboard.checkingSaved": "Checking saved website…",
    "dashboard.signedOut": "Signed out — sign in to see your websites",
    "dashboard.choose": "Choose a website to open, or create a new one.",
    "dashboard.chooseReopen": "Choose a website to reopen",
    "dashboard.searchLabel": "Search your websites",
    "dashboard.listLabel": "Your saved websites",
    "dashboard.searchShown": "{shown} of {total} websites shown",
    "dashboard.searchNoMatch": "No websites match your search",
    "dashboard.searchCleared":
      "Search cleared. {shown} of {total} websites shown",
    "dashboard.empty": "No websites yet",
    "dashboard.untitled": "Untitled website",
    "dashboard.privateDraft": "Private draft",
    "dashboard.noSavedDraft": "No saved draft yet",
    "dashboard.openDraft": "Open draft",
    "dashboard.openWebsite": "Open website",
    "dashboard.openAria": "{action}: {name}",
    "dashboard.rename": "Rename",
    "dashboard.delete": "Delete",
    "dashboard.saveName": "Save name",
    "dashboard.confirmDelete": "Confirm delete",
    "dashboard.renameAria": "Rename {name}",
    "dashboard.deleteAria": "Delete {name}",
    "dashboard.confirmDeleteAria": "Confirm delete {name}",
    "dashboard.newNameAria": "New name for {name}",
    "dashboard.listRefreshFailed":
      "Couldn't refresh your websites — any list shown is last-known and unconfirmed. Check your account and try again.",
    "dashboard.listMismatch":
      "A newer saved version exists — this website was updated in another tab. Any list shown is last-known and unconfirmed. Reopen the newer version to continue; unsaved edits here are kept until you explicitly discard them.",
    "dashboard.retryLoading": "Retry loading your websites",
    "dashboard.reopenNewer": "Reopen newer saved version",
    "dashboard.storageUnavailable":
      "Browser storage is unavailable here, so drafts can't be kept on this device. Saving to your account still works while this tab stays open.",
    "dashboard.expirySoon":
      "Your sign-in expires soon — save now so your changes are kept.",
    "dashboard.expired":
      "Your sign-in has expired — sign in again to see your websites.",
    "dashboard.badge.saving": "Saving…",
    "dashboard.badge.conflict": "Save conflict — choose which version to keep",
    "dashboard.badge.offline": "Offline — changes not saved yet",
    "dashboard.badge.error": "Couldn't save — retry",
    "dashboard.badge.quarantined": "Signed out — changes not saved",
    "dashboard.badge.unavailable": "Save unavailable",
    "dashboard.action.renamedTo": 'Renamed to "{name}".',
    "dashboard.action.deleteConfirm":
      "Delete this website? This cannot be undone.",
    "dashboard.action.deleteConfirmUnsaved":
      "Delete this website? It has unsaved changes ({badge}) that will also be discarded on this device. This cannot be undone.",
    "dashboard.action.createNewUnsaved":
      "You have unsaved changes ({badge}). Starting a new website discards them on this device.",
    "dashboard.action.saveInFlightDelete":
      "A save is still in flight. Wait for it to finish before deleting.",
    "dashboard.action.changedElsewhereDelete":
      "This website changed somewhere else. Reload it before deleting, so you don't delete a newer version you haven't seen.",
    "dashboard.action.mayChangedDelete":
      "This website may have changed somewhere else. Reload the list before deleting, so you don't delete a newer version you haven't seen.",
    "dashboard.action.cantOpen": "This website can't be opened right now.",
    "dashboard.action.saveCurrentFirst":
      "Save your current website before opening another",
    "dashboard.action.reopenFailed":
      "This website could not be reopened automatically. Choose it from Your websites.",
    "dashboard.action.unavailableYet": "That action isn't available yet.",
    "dashboard.guard.emptyName": "Enter a name for this website.",
    "dashboard.guard.nameTooLong": "That name is too long (80 characters max).",
    "dashboard.guard.badCharacters":
      "That name has characters that can't be used.",
    "dashboard.guard.unchanged": "That is already the name.",
    "dashboard.guard.remoteNewer":
      "This website changed somewhere else. Reload it first.",
    "dashboard.guard.remoteOverflow":
      "This website may have changed somewhere else. Reload the list first.",
    "dashboard.guard.saveInFlight":
      "A save is still in flight. Wait for it to finish first.",
    "dashboard.guard.notSignedIn": "Signed out — sign in to continue.",
    "dashboard.guard.couldntChange": "That change couldn't be made.",
    "dashboard.guard.noLongerThere":
      "That website is no longer there — it may have been deleted in another tab.",
    "dashboard.guard.changedReloadList":
      "This website changed somewhere else. Reload the list first.",
    "dashboard.guard.couldntRename": "Couldn't rename — try again.",
    "history.button": "History",
    "history.title": "Revision history",
    "history.savedVersion": "Saved version",
    "history.savedVersionCurrent": "Saved version (current)",
    "history.savedVersionNumbered": "Saved version {version}",
    "history.savedVersionNumberedCurrent": "Saved version {version} (current)",
    "history.revision": "Revision {revision}",
    "history.revisionCurrent": "Revision {revision} (current)",
    "history.noEarlier": "No earlier revisions",
    "history.noEarlierYet": "No earlier revisions yet.",
    "history.restoreRevision": "Restore revision {revision}",
    "history.previewVersion": "Preview version",
    "history.previewSavedVersion": "Preview saved version",
    "history.restoreHeading": "Restore saved version",
    "history.restoreAsNewDraft": "Restore as new draft",
    "history.checkRestoreStatus": "Check restore status",
    "history.confirmRestore": "Confirm restore",
    "history.confirmRestoreRevision": "Confirm restore of revision {revision}",
    "history.cancelRestore": "Cancel restore",
    "history.confirmCopy":
      "Restore revision {source}? This creates a new revision; revision {head} stays in history and can be restored back.",
    "history.previewConfirm":
      "Restore this version as a new private draft? Your saved history is kept.",
    "history.phase.loading": "Opening the saved version…",
    "history.phase.applying": "Restoring the saved version…",
    "history.phase.checking": "Checking restore status…",
    "history.note.versionSavedReopen":
      "Version saved. Reopen the website to view it.",
    "history.note.previewUnavailable":
      "Couldn't display this saved version. Your draft is unchanged.",
    "history.flow.unavailable":
      "This saved version is unavailable. Reopen the project and try again.",
    "history.flow.conflict": "A newer version exists. Reopen before restoring.",
    "history.flow.capacity":
      "Your saved-version limit has been reached. The current version is unchanged.",
    "history.flow.unknown":
      "Couldn't confirm the restore. Check its status before trying again.",
    "history.flow.detached":
      "Your account or website changed. Reopen the website to check its saved version.",
    "history.flow.restored": "Version restored as a new private draft.",
    "history.flow.pendingOperation":
      "A saved change is awaiting confirmation. Reopen the website and check its status first.",
    "history.flow.storageUnavailable":
      "Restore is unavailable because this browser could not record the pending change. Your saved version is unchanged.",
    "history.flow.unsupported":
      "This version cannot yet be restored from Studio.",
    "history.blocked.saveFirst":
      "Save your changes before restoring an earlier revision.",
    "history.blocked.alreadyCurrent": "That is already the current revision.",
    "history.blocked.changedSinceLoaded":
      "This website changed since history loaded — reload history first.",
    "history.blocked.cantRestore":
      "That revision can't be restored right now — reload history first.",
    "history.outcome.unknownRetry":
      "Restore outcome unknown — check history before retrying.",
    "history.outcome.didntFinish":
      "Restore didn't finish — this website changed somewhere else. History is reloaded; check before retrying.",
    "history.outcome.unknownCheck": "Restore outcome unknown — check history.",
    "history.outcome.restoredAs":
      "Restored revision {source} as new revision {head}.",
    "history.local.uncommitted":
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before restoring a revision.",
    "history.local.restoredAsDraft":
      "Restored revision {source} as draft revision {draft}.",
    "conflict.noteCanonical":
      "A newer saved version exists. Your edits are kept until you explicitly discard them.",
    "conflict.prompt":
      "This website changed somewhere else while you were editing. Your changes here are not saved yet. Keep yours to save them on top of the newer version, or use the newer version and discard your changes here. Nothing is overwritten until you choose.",
    "conflict.keepMine": "Keep my changes",
    "conflict.useNewerDiscard": "Use the newer version and discard my changes",
    "conflict.decideLater": "Decide later",
    "conflict.reloadNewer": "Reload newer version",
    "conflict.remoteWhileEditing":
      "This website was updated in another tab while you were editing.",
    "conflict.remoteReload":
      "This website was updated in another tab. Reload to see the newer version.",
    "conflict.remoteOther": "One of your websites was updated in another tab.",
    "conflict.reopenedDiscarded":
      "Reopened the newer saved version. Your previous local edits were discarded.",
    "conflict.usingNewerDiscarded":
      "Using the newer version. Your changes here were discarded.",
    "conflict.newerReopenBeforeSaving":
      "A newer version exists — reopen before saving",
    "conflict.newerReviewBeforeSaving":
      "A newer version exists. Review it before saving again.",
    "capacity.note":
      "The storage or version-history limit has been reached. Your latest changes aren't saved online. Any previously saved version is unchanged. Export HTML to keep a copy.",
    "capacity.exportHtml": "Export HTML",
    "workspace.publishNote": "Publishing isn't available yet",
    "save.checkStatus": "Check save status",
    "save.notSavedYet": "Not saved yet",
    "save.savedCopyUnavailable":
      "Saved copy unavailable — your edits are kept here",
    "save.confirmed": "Your save was confirmed.",
    "save.didntReach":
      "That save didn't reach your account. Use Save to try again.",
    "save.cantConfirm":
      "We still can't confirm that save. Check again before saving.",
    "corrupt.heading": "We couldn’t open this draft",
    "corrupt.hint":
      "Your broken draft is kept in memory until you choose — nothing is discarded silently.",
    "corrupt.restoreLastGood": "Restore last good draft",
    "corrupt.loadSample": "Load sample",
    "corrupt.startFresh": "Start fresh",
    "corrupt.message":
      "Problem: {reason} Choose how to recover — the broken draft stays in memory until you choose.",
    "corrupt.reason.empty": "the document is empty",
    "corrupt.reason.overLimit": "the document is over the 160 KB limit",
    "corrupt.reason.notComplete":
      "the document is not a complete HTML document",
    "corrupt.reason.couldNotRender":
      "The draft could not be rendered: {detail}",
    "corrupt.reason.importedInvalid":
      "The imported file is invalid ({reason}).",
    "corrupt.currentDraftUnchanged": "The current draft is unchanged.",
    "corrupt.status.noLastGood":
      "No last good draft is available. Load the sample or start fresh.",
    "corrupt.status.restoredLastGood": "Restored the last good draft.",
    "corrupt.status.sampleLoaded": "Sample loaded.",
    "corrupt.status.startedFresh": "Started fresh with a blank document.",
    "inspiration.toggleUnavailable": "Inspiration isn't available yet",
    "inspiration.toggleUnavailableRemoveSaved":
      "Inspiration isn't available yet · remove {count} saved",
    "inspiration.announce.checking": "Checking your inspiration websites…",
    "inspiration.announce.checkedReady": "Inspiration checked and ready.",
    "inspiration.announce.removed": "Inspiration removed.",
    "inspiration.announce.sessionChanged":
      "Your session changed. Check your websites again before creating.",
    "inspiration.announce.couldntCheckOpen":
      "We couldn't check a website in Inspiration. Open Inspiration to retry or remove it.",
    "inspiration.announce.checkedOpen":
      "Website checked. Open Inspiration to choose what to use.",
    "inspiration.announce.couldntCheckNoAllowance":
      "We couldn't check an inspiration website. Nothing was generated and no allowance was used. Retry it or remove it, then create. Your idea is kept.",
    "inspiration.announce.changedWhileChecking":
      "Your inspiration changed while it was being checked. Choose Create website again when it looks right. Your idea is kept.",
    "quota.dashboard.frozen":
      "2 generations + 3 refinements per day. Resets daily.",
    "quota.dashboard.generationsAvailable":
      "Generations: {used} of 2 used today, {remaining} left.",
    "quota.dashboard.generationsExhausted":
      "Generations: {used} of 2 used today. No generations left today.",
    "quota.dashboard.refinementsAvailable":
      "Refinements: {used} of 3 used today, {remaining} left.",
    "quota.dashboard.refinementsExhausted":
      "Refinements: {used} of 3 used today. No refinements left today.",
    "quota.dashboard.generationsUnknown":
      "Generations: usage unavailable right now.",
    "quota.dashboard.refinementsUnknown":
      "Refinements: usage unavailable right now.",
    "quota.dashboard.sharedFull":
      "Liveward's shared daily capacity is full right now. This is separate from your own generations and refinements.",
    "quota.dashboard.manualStill":
      "You can still edit, save, and reopen your work.",
    "quota.dashboard.generationsUsedAria": "Generations used today",
    "quota.dashboard.refinementsUsedAria": "Refinements used today",
    "quota.dashboard.generationsValueText":
      "{used} of 2 generations used today, {remaining} left",
    "quota.dashboard.refinementsValueText":
      "{used} of 3 refinements used today, {remaining} left",
    "workspace.availability.checking": "Checking private workspace…",
    "workspace.availability.unavailable":
      "Private workspace is temporarily unavailable. Please try again later.",
    "workspace.availability.signInSeparate":
      "Private workspace is temporarily unavailable. Sign-in is available separately.",
    "workspace.storageUnavailable":
      "Browser storage is unavailable here, so drafts can't be kept on this device. Saving to your account still works while this tab stays open.",
    "legacy.creation.initialHint":
      "Describe your project to begin. Inspiration is highly recommended.",
    "legacy.creation.describeFirst": "Describe your project first.",
    "legacy.creation.signInToGenerate":
      "Sign in to generate. Check your account for generation availability.",
    "legacy.creation.pilotTokenHint":
      "Enter the founder pilot token (person icon, top right) to generate or refine.",
    "legacy.creation.readyNoInspiration":
      "Ready to generate. Add inspiration to influence the design and outcome.",
    "legacy.creation.readyWithInspiration":
      "Ready to generate with your selected website inspiration.",
    "legacy.creation.addAnother": "Add another (optional)",
    "legacy.creation.addRecommended": "Add inspiration (recommended)",
    "legacy.creation.referenceCount": "{count} of 3 websites added",
    "legacy.reference.analysisUnavailable":
      "Website analysis is temporarily unavailable.",
    "legacy.reference.upToThree": "You can add up to three websites.",
    "legacy.reference.confirmPermission":
      "Confirm permission to use your selected websites.",
    "legacy.reference.enterLink": "Enter another website link.",
    "legacy.reference.verifying":
      "Verifying public DNS and analyzing website inspiration… If the site blocks a plain request, this can take up to half a minute.",
    "legacy.reference.alreadyAdded":
      "This website is already added. Try a different link.",
    "legacy.reference.measuring":
      "Measuring desktop and mobile reference layouts…",
    "legacy.reference.addedPartial":
      "Website added with partial source evidence. Browser layout was not measured.",
    "legacy.reference.addedLongPage":
      "Website added. It's a long page, so the top and bottom were analyzed and part of the middle was skipped.",
    "legacy.reference.addedStylesSampled":
      "Website added. Some of its styles were sampled, not read in full.",
    "legacy.reference.allThreeAdded": "All three websites added.",
    "legacy.reference.addedEnterAnother":
      "Website added. Enter another link to add more inspiration.",
    "legacy.reference.failureUnchanged":
      "{message} Previously added websites are unchanged.",
    "legacy.reference.removedCanAdd": "Website removed. You can add another.",
    "legacy.reference.failedDismissed": "Failed website dismissed.",
    "legacy.reference.cleared":
      "Inspiration websites and library picks cleared.",
    "legacy.reference.noneYet":
      "No inspiration yet — add a website for more tailored design.",
    "legacy.reference.couldNotAdd": "Could not add {source}: {message}",
    "legacy.photo.blocked":
      "Commit or discard your HTML edits, or settle the AI candidate, before changing photos.",
    "legacy.photo.swap.already_used": "That photo is already on the page.",
    "legacy.photo.swap.does_not_fit":
      "That photo doesn't fit within the page limit of 160,000 characters.",
    "legacy.photo.swap.invalid_image":
      "That image couldn't be used. Choose a JPEG, PNG or WebP.",
    "legacy.photo.swap.not_allowed":
      "That photo isn't available for this site.",
    "legacy.photo.swap.no_photo": "That photo is no longer on the page.",
    "legacy.photo.swap.generic": "That photo change didn't work.",
    "legacy.photo.swapped": "Photo swapped. Review before publishing.",
    "legacy.photo.removed": "Photo removed. Use Undo to bring it back.",
    "legacy.photo.describeFirst":
      "Describe your photo first, so screen readers can announce it.",
    "legacy.photo.confirmRights":
      "Confirm you have the right to use photos you upload.",
    "legacy.photo.ownReplaced":
      "Your photo replaced the {slot}. It stays in this browser while you edit, and AI refinements never receive the image itself (only its description). It's included when you export or publish. Use Undo to switch back.",
    "legacy.photo.undone": "Photo change undone.",
    "legacy.photo.slot.main": "Main photo",
    "legacy.photo.slot.product": "Product photo {n}",
    "legacy.photo.slot.photo": "Photo",
    "legacy.candidate.label": "Candidate — not yet applied.",
    "legacy.candidate.detail":
      "Based on draft revision {revision}. The draft is unchanged until you apply it.",
    "legacy.candidate.apply": "Apply candidate",
    "legacy.candidate.discard": "Discard candidate",
    "legacy.candidate.refine.describeChange":
      "Describe the change you want first.",
    "legacy.candidate.refine.generateFirst":
      "Generate a website first, then refine it.",
    "legacy.candidate.refine.unapplied":
      "You already have an unapplied candidate. Apply it or discard it before refining again.",
    "legacy.candidate.refine.pilotToken":
      "Enter the founder pilot token to refine.",
    "legacy.candidate.refine.switchedProjects":
      "The result arrived after you switched projects, so it was not applied. Your draft and instruction are unchanged.",
    "legacy.candidate.refine.invalid":
      "The refinement was invalid ({reason}). Your draft and instruction are unchanged.",
    "legacy.candidate.refine.failureUnchanged":
      "{message} Your previous draft and instruction are unchanged.",
    "legacy.candidate.ready":
      "Refinement ready to preview. Apply it or discard it.",
    "legacy.candidate.applied":
      "Refinement applied — now draft revision {revision}.",
    "legacy.candidate.discarded":
      "Candidate discarded. Draft revision {revision} is unchanged.",
    "legacy.candidate.error.accountChanged":
      "Your account or editor changed. Discard this candidate and reopen.",
    "legacy.candidate.error.draftChanged":
      "The draft changed since this candidate was created (now revision {revision}). Discard it and refine again.",
    "legacy.import.label": "Import HTML",
    "legacy.import.exceedsPilot": "HTML file exceeds the pilot limit.",
    "legacy.import.imported": "HTML imported.",
    "legacy.import.chooseArtwork": "Choose an artwork first.",
    "legacy.import.artworkInserted":
      "Original artwork inserted near the end of the page. Edit HTML to reposition.",
    "legacy.import.imageEmbedded":
      "Image compressed and embedded locally. Edit HTML to reposition.",
    "legacy.import.completeDocumentFirst": "Complete the HTML document first.",
    "legacy.import.closingBodyTag": "Add a closing body tag first.",
    "legacy.import.imageExceedsLimit":
      "Image would exceed the 160 KB document limit. Remove another asset first.",
    "legacy.import.chooseImageType": "Choose a JPEG, PNG or WebP under 8 MB.",
    "legacy.import.imageTooLarge":
      "That image is too large to process. Choose one under 40 megapixels.",
    "legacy.import.conversionFailed": "Image conversion failed.",
    "landing.announce.newWebsite": "New website. Start with a fresh idea.",
    "landing.announce.inspirationUnavailable":
      "Inspiration websites aren't available yet. Remove any saved ones below, then create. Your idea is kept.",
    "landing.announce.accountSettings": "Account actions. Your idea is kept.",
    "landing.announce.accountSettingsFailed":
      "Account settings couldn't open. Your idea is kept.",
    "landing.announce.accountSettingsUnavailable":
      "Account settings aren't available here yet. Your idea is kept.",
    "landing.announce.myWebsitesUnavailable":
      "Your websites aren't available here yet. Your idea is kept.",
    "landing.announce.couldntCheckThis":
      "We couldn't check this website. Retry or remove it.",
    "landing.announce.accountChanged":
      "Your account changed, so nothing was created. The previous idea was cleared.",
    "landing.announce.accountCheckPending":
      "We couldn't check your account yet, so nothing was sent. Your idea is kept. Create again in a moment.",
    "landing.announce.guestCreationOff":
      "Sign in to create — guest creation is off. Your idea is kept.",
    "landing.announce.finishInspiration":
      "Finish adding your inspiration websites first, or remove them below, then create. Your idea is kept.",
    "landing.announce.shortenIdea":
      "Shorten your idea or feature notes before creating.",
    "landing.announce.ideaChanged":
      "Your idea changed before it was sent, so nothing was created. Create again.",
    "landing.announce.generationNotWired":
      "Generation is not wired in this local slice. Your idea is kept.",
    "landing.announce.didntGenerate":
      "That didn't generate. Your idea is kept.",
    "landing.announce.stagedKept":
      "Staged choices kept in Inspiration. Use inspiration to add them to your idea.",
    "landing.announce.inspirationAddedToIdea":
      "Inspiration added to your idea.",
    "rows.reference.primary": "Primary: {source}",
    "rows.reference.additional": "Additional: {source}",
    "rows.reference.readByBrowser":
      " · Read with Cloudflare's browser (the site blocked a plain request or needed scripts)",
    "rows.reference.partial":
      " · Partial source evidence only — page exceeded the analysis limit",
    "rows.reference.layoutSampled":
      " · Browser layout measured on sampled styles",
    "rows.reference.layoutMeasured": " · Browser layout measured",
    "rows.reference.signalsOnly":
      " · Source signals only — browser layout not measured",
    "rows.reference.signalsReady": " · Source signals ready",
    "rows.reference.samplingFirstPageStyles":
      " · Some source details were sampled — only the first part of the page and some styles were analyzed",
    "rows.reference.samplingFirstPage":
      " · Some source details were sampled — only the first part of the page was analyzed",
    "rows.reference.samplingLongPageStyles":
      " · Some source details were sampled — long page, part of the middle and some styles were skipped",
    "rows.reference.samplingLongPage":
      " · Some source details were sampled — long page, part of the middle was skipped",
    "rows.reference.samplingStylesOnly":
      " · Some source details were sampled — styles only",
    "rows.reference.traitPlaceholder": "What to borrow…",
    "rows.reference.traitAria": "What to borrow from {source}",
    "rows.reference.failedTraitPlaceholder":
      "What to borrow instead (optional)",
    "rows.reference.failedTraitAria": "What to borrow instead from {source}",
    "rows.reference.noneDetected":
      "No specific features were detected on this site. Its overall look will still guide your design.",
    "rows.reference.featuresLegend": "Features to borrow",
    "rows.reference.featuresNote":
      "Detected automatically, so some parts may be missed or mislabelled. Ticks add or reshape sections; your note above guides the look. Ticked features are design requests: check the preview to see how each was built. Forms are layout only until you connect them.",
    "rows.reference.remove": "Remove",
    "rows.reference.removeAria": "Remove inspiration {source}",
    "rows.reference.dismissAria": "Dismiss failed inspiration {source}",
    "rows.photo.legend": "Photos",
    "rows.photo.noPhoto": "No photo",
    "rows.photo.describeLabel": "Describe your photo (for screen readers)",
    "rows.photo.describePlaceholder": "For example: our front counter",
    "rows.photo.useOwn": "Use my own photo",
    "rows.photo.useOwnAria": "Use my own photo for {slot}",
    "rows.photo.rightsLabel":
      "I own or have permission to use photos I upload.",
    "rows.photo.undo": "Undo last photo change",
    "rows.curated.used":
      "Illustrative stock photos: {titles} (CC0, licensed; not this business's actual products or premises).",
    "rows.curated.notIncluded": "Not included: {items}.",
    "rows.quality.counts":
      "{images} image adjustments · {navigation} navigation adjustments · {embeds} unsupported embeds · {styles} resource adjustments",
    "rows.quality.reviewSuffix": " · review remaining unsupported content",
    "rows.quality.none":
      "No common unsupported resources detected. Browser quality still requires review.",
    "rows.quality.stock": "Illustrative stock photos: {titles}.",
    "rows.quality.notIncluded": "Photos not included: {items}.",
    "ops.activity.panelAria": "Live activity",
    "ops.activity.title": "Activity",
    "ops.activity.inProgress": "In progress",
    "ops.activity.complete": "Complete",
    "ops.activity.failed": "Failed",
    "ops.activity.elapsed": "{seconds}s elapsed",
    "ops.activity.logLine": "{seconds}s · {message}",
    "ops.activity.requestSubmitted": "Request submitted.",
    "ops.activity.generatingTitle": "Generating website",
    "ops.activity.refiningTitle": "Refining website",
    "ops.activity.progressAria": "Operation in progress",
    "ops.status.generating": "Generating…",
    "ops.status.refining": "Refining…",
    "ops.status.previewUpdated": "Preview updated. Review your website.",
    "ops.status.candidateReady": "Candidate ready. Apply or discard it.",
    "ops.status.resultAfterSwitch":
      "Result arrived after a project switch; not applied.",
    "ops.status.generatedWith": "Website generated with {model}.",
    "ops.status.reviewBeforePublishing": "Review before publishing.",
    "ops.status.shortfall":
      " Generated with {used} of {total} inspiration website(s) — {listed}.",
    "ops.status.couldNotAnalyze": "{source} could not be analyzed: {message}",
    "ops.status.draftUnchanged": "{message} Your previous draft is unchanged.",
    "ops.metrics.tokens": "{count} tokens",
    "ops.metrics.inputOutput": "Input {input}, output {output}",
    "ops.unknown": "unknown",
    "ops.metrics.neurons": "{count} neurons",
    "ops.metrics.neuronsNotReported": "Neuron usage not reported",
    "ops.metrics.pilotAttempts": "{count} pilot attempts left today (UTC)",
    "ops.health.checking": "Checking service…",
    "ops.health.studioAvailable": "Studio service available",
    "ops.health.studioStatusUnavailable": "Studio service status unavailable",
    "ops.health.cloudUnavailable": "Cloud service unavailable",
    "ops.health.pilotReady": "Pilot ready · v{version}",
    "ops.health.cloudSetupRequired": "Cloud setup required",
    "ops.model.defaultChecking": "Default · Checking configuration",
    "ops.model.defaultLabel": "Default · {label}",
    "ops.model.defaultUnavailable": "Default · Unavailable",
    "editor.panelsAria": "Editor panels",
    "editor.tab.design": "Design",
    "editor.tab.sections": "Sections",
    "editor.tab.refine": "Refine",
    "editor.undo": "Undo",
    "editor.redo": "Redo",
    "editor.savingNote":
      "Private website saving requires a verified account and an available workspace. Publishing isn't available yet.",
    "editor.draft.noDraftYet": "No draft yet",
    "editor.draft.currentPreview": "Current draft preview",
    "editor.draft.samplePreview": "Sample preview — no draft yet",
    "editor.live.notLive": "Not live",
    "editor.design.paletteHint":
      "Palette presets (read-only preview). Theme editing isn't available yet.",
    "editor.design.palettePreviewOnly": "{name} (preview only)",
    "editor.sections.hint":
      "Document outline (read-only). Section editing isn't available yet.",
    "editor.sections.noHeadings": "No headings found in the draft yet.",
    "editor.refine.heading": "Refine this website",
    "editor.refine.label": "Describe a change",
    "editor.refine.placeholder": "Describe a change to the whole website…",
    "editor.refine.unsaved": "Edited — refinement not yet submitted.",
    "editor.refine.button": "Preview refinement",
    "editor.refine.hint":
      "Refinement creates a candidate you preview first. Nothing changes until you apply it. Section-scoped refinement isn't available yet.",
    "editor.photos.addImage": "Add your image (embedded)",
    "editor.photos.artworkLabel": "Free original artwork",
    "editor.photos.artworkMatch": "Match my brief",
    "editor.photos.artwork.botanical": "botanical",
    "editor.photos.artwork.landscape": "landscape",
    "editor.photos.artwork.architecture": "architecture",
    "editor.photos.artwork.abstract": "abstract",
    "editor.photos.artwork.product": "product",
    "editor.photos.artwork.culinary": "culinary",
    "editor.photos.insertArtwork": "Insert illustration",
    "editor.photos.hint":
      "Photos and images you add here stay in this browser while you edit: AI refinements get a placeholder instead, and the image is put back in the result. The photo's description is sent so the AI knows what belongs there. Images you paste into the HTML yourself (for example in CSS) are sent as written. Everything is included when you export or publish. Document limit: 160,000 characters.",
    "editor.toolbar.preview": "Preview",
    "editor.toolbar.desktop": "Desktop",
    "editor.toolbar.mobile": "Mobile",
    "editor.viewport.desktop": "Viewing desktop preview",
    "editor.viewport.mobile": "Viewing mobile preview",
    "editor.preview.title": "Website preview",
    "editor.code.aria": "Website HTML source",
    "editor.code.discard": "Discard uncommitted edits",
    "editor.diagnostics.heading": "Rendering diagnostics",
    "editor.preview.footer":
      "Static website · Embedded images and inline CSS supported · Scripts and external resources disabled.",
    "editor.status.undoBlocked":
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before undoing.",
    "editor.status.redoBlocked":
      "You have uncommitted HTML edits. Click out of the editor to commit them, or discard them, before redoing.",
    "editor.status.restoredDraftRevision":
      "Restored draft revision {revision}.",
    "editor.status.uncommittedDiscarded":
      "Uncommitted edits discarded. The draft is unchanged.",
    "editor.status.htmlIncomplete":
      "The HTML is not a complete document, so the draft is unchanged. Your text is preserved in the editor — fix it, or discard the uncommitted edits.",
    "editor.status.workspaceUnavailable":
      "Private workspace is temporarily unavailable.",
    "workspace.create.name": "Website name",
    "workspace.create.idea": "Website idea",
    "workspace.create.ideaPlaceholder": "Describe your website",
    "workspace.create.retrySame": "Retry same creation",
    "workspace.create.recoverUnsaved": "Recover unsaved edits",
    "workspace.create.imageConsent":
      "Include embedded images in my private saved website",
    "workspace.create.note.priorPending":
      "A prior creation is unconfirmed. Re-enter exactly the original website name and idea, then choose Create to retry the same request.",
    "workspace.create.note.notConfirmed":
      "Creation not confirmed. Retry the same request explicitly or check your websites. No automatic retry.",
    "workspace.create.note.priorUnconfirmed":
      "A prior creation is unconfirmed. Re-enter exactly the original website name and idea.",
    "workspace.create.note.storageBlocked":
      "Creation unavailable because recovery storage is blocked. No new website request was sent.",
    "workspace.create.note.notCreated":
      "Website not created. Check your account and try again.",
    "workspace.create.note.createdGenerate":
      "Website created. Generate when ready.",
    "workspace.create.note.createdOpen":
      "Website created. Open it from your websites.",
    "shell.skipToMain": "Skip to main content",
    "shell.metaDescription":
      "Describe your idea and Liveward helps you create a website draft you can edit and save.",
    "nav.openAccount": "Account settings",
    "workspace.note.unsavedEditsKept":
      "Your unsaved edits are kept. Save or explicitly discard them before opening.",
    "workspace.note.localRecoveryUnavailable":
      "Local recovery unavailable. Save or download before leaving.",
    "workspace.note.saveLimitReached": "Save limit reached — unsaved changes",
    "workspace.note.imageConsentNeeded":
      "To save this draft with embedded images, select \u201cInclude embedded images in my private saved website\u201d.",
    "workspace.note.deviceOnlyLinks":
      "This draft remains on your device. Remove device-only file or blob links, then save again.",
    "workspace.note.backOnlineCheckSave":
      "Back online — check save status before saving again.",
    "history.previewTitle": "Preview saved website",
    "create.signedInNote":
      "Signed in \u2014 your idea stays in this tab; signing in keeps it for that return. Nothing is created until you choose Create website.",
    "brief.countIncludingNotes": " including feature notes",
    "brief.nearlyAtLimit": " \u2014 nearly at the limit",
    // Slice 21: Review & publish screen (publish-screen.mjs + host note).
    "publish.heading": "Review & publish",
    "publish.subhead": "{title} · Preview your draft before publishing.",
    "publish.untitled": "Untitled website",
    "publish.back": "Back to editor",
    "publish.addressHeading": "Website address",
    "publish.nameLabel": "Website name",
    "publish.addressHelp":
      "Use 3 to 63 lowercase letters, numbers and single hyphens. Start and end with a letter or number.",
    "publish.openSite": "Open site ↗",
    "publish.copyLink": "Copy link",
    "publish.panelNote": "Anyone with this link can open your website.",
    "publish.draftHeading": "Draft & export",
    "publish.saveDraft": "Save private draft",
    "publish.preview": "Preview website",
    "publish.exportHtml": "Export HTML",
    "publish.unpublish": "Unpublish",
    "publish.publishWebsite": "Publish website",
    "publish.updateWebsite": "Update website",
    "publish.checkAgain": "Check again",
    "publish.seePlans": "See plans",
    "publish.previewTitle": "Website preview",
    "publish.savedPreview": "Saved version preview",
    "publish.previewThis": "Preview this version",
    "publish.hostSaveFirst":
      "Save this website first. Then you can publish it.",
    "publish.panel.published": "Published",
    "publish.panel.websitePublished": "Website published",
    "publish.panel.websiteUpdated": "Website updated",
    "publish.panel.updating": "Published · Update in progress",
    "publish.status.couldntCheck": "Couldn’t check",
    "publish.status.couldntConfirm": "Couldn’t confirm",
    "publish.status.privateDraft": "Private draft",
    "publish.status.publishing": "Publishing…",
    "publish.status.live": "Live",
    "publish.status.liveUnpublished": "Live · Unpublished changes",
    "publish.status.updating": "Updating…",
    "publish.status.unpublishing": "Unpublishing…",
    "publish.status.unpublished": "Unpublished",
    "publish.status.removed": "Removed by Liveward",
    "publish.saved.unsavedChanges": "You have changes that aren’t saved.",
    "publish.saved.draftSaved": "Your private draft is saved.",
    "publish.saved.nothingSaved": "Nothing is saved yet.",
    "publish.note.signInAgain":
      "Sign in again to continue. Your draft is saved.",
    "publish.note.preparing": "Preparing your saved version…",
    "publish.note.sending": "Sending…",
    "publish.note.lostNotRecorded":
      "Your last request didn’t reach us, so nothing changed. You can send it again.",
    "publish.note.lostUnknown":
      "We couldn’t confirm your last request. We’re checking what happened. It can’t run twice.",
    "publish.note.failedCheck":
      "We couldn’t check this website’s status. Nothing was changed.",
    "publish.note.waitUsual":
      " This usually takes a few minutes. You can leave this page.",
    "publish.note.waitSlow": " This is taking longer than usual.",
    "publish.note.publishing":
      "We’re publishing your website and checking its address.",
    "publish.note.updating":
      "Your website stays online. Visitors may see the previous version until the update is confirmed.",
    "publish.note.removing":
      "Your website may still open until removal is confirmed.",
    "publish.note.unconfirmed":
      "We can’t confirm what visitors see at this address right now. We’ll keep checking.",
    "publish.note.unpublished":
      "Your website is no longer public. Your private draft is still here.",
    "publish.note.takenDownSuffix":
      " You can still edit and export your draft.",
    "publish.note.saveBeforePublishing": "Save your draft before publishing.",
    "publish.note.saveLatest": "Save your latest changes to include them.",
    "publish.note.staysPrivate":
      "Your website stays private until you publish it. Its address can’t be changed later.",
    "publish.limit.none": "Your plan doesn’t include a live website.",
    "publish.limit.noneUpgrade": " Upgrade to publish this one.",
    "publish.limit.some":
      "{count, plural, one {Your plan includes # live website.} other {Your plan includes # live websites.}} Unpublish another website{upgrade} to publish this one. Your draft is saved.",
    "publish.limit.upgradePart": " or upgrade your plan",
    "publish.limit.draftSaved": " Your draft is saved.",
    "publish.msg.invalid_address":
      "That name isn’t available. Try a different one.",
    "publish.msg.address_taken":
      "That name is already taken. Try a different one.",
    "publish.msg.invalid_document":
      "This version can’t be published because the page is incomplete or too large.",
    "publish.msg.unsupported_content":
      "This version has content we can’t publish. Edit it, save, and try again.",
    "publish.msg.review_changed":
      "This page changed since you reviewed it. Please review it again.",
    "publish.msg.stale_version":
      "This website was changed somewhere else. We’ve refreshed this page. Please review it again.",
    "publish.msg.revision_not_found":
      "We couldn’t find that saved version. Save your draft and try again.",
    "publish.msg.not_published": "This website isn’t published.",
    "publish.msg.publishing_full":
      "Publishing is full right now. Your draft is saved.",
    "publish.msg.taken_down":
      "Liveward removed this website, so it can’t be published.",
    "publish.msg.account_closed":
      "This account is closed, so it can’t publish.",
    "publish.msg.genericPreview":
      "We couldn’t prepare your preview. Nothing was changed.",
    "publish.msg.genericChange": "We couldn’t do that. Nothing was changed.",
    "publish.msg.saveFailed":
      "We couldn’t save your draft. Your changes are still in the editor.",
    "publish.ask.publish": "Publish {title}?",
    "publish.ask.update": "Update {title}?",
    "publish.thisWebsite": "this website",
    "publish.body.publish":
      "Your website will be public at {url}. Anyone with the link can open it.",
    "publish.body.update": "Visitors at {url} will see this saved version.",
    "publish.formWarningTitle": "The form on this website won’t work yet.",
    "publish.formWarningBody":
      " Visitors will see it switched off and can’t send you anything. Add another way to reach you, such as an email address or phone number.",
    "publish.cantChangeAddress": "You can’t change this address later.",
    "publish.ask.unpublish": "Unpublish website?",
    "publish.body.unpublish":
      "Your website will stop being public. The private draft will stay available, and this address stays reserved for you.",
    "publish.linkCopied": "Link copied.",
    "publish.copySelected": "Copy the selected address.",
    "footer.privacy": "Privacy policy",
    "common.close": "Close",
    "common.cancel": "Cancel",
    "common.save": "Save",
    "common.tryAgain": "Try again",
    "privacy.title": "Account privacy — Liveward",
    "privacy.heading": "Account privacy",
    "privacy.intro":
      "This notice describes Google sign-in and account information for Liveward.",
    "privacy.receiveHeading": "Information we receive",
    "privacy.receive1":
      "Google provides your account identifier and may provide profile information.",
    "privacy.receive2":
      "Profile information may include your email, name and email verification status.",
    "privacy.receive3":
      "It may also include a profile picture link, Workspace domain and language preference.",
    "privacy.receive4":
      "We use these details to identify your account, display your profile and protect sign-in.",
    "privacy.receive5":
      "We record your first and most recent public sign-in times.",
    "privacy.receive6":
      "We request OpenID, email and profile permissions, not Gmail, contacts or Drive access.",
    "privacy.receive7":
      "We do not use your email for promotional messages in this release.",
    "privacy.securityHeading": "Security and retention",
    "privacy.security1":
      "We use Google for authentication and Cloudflare Turnstile for abuse protection.",
    "privacy.security2":
      "We retain account information while your account is active.",
    "privacy.security3":
      "Security records are retained as needed to manage sessions and prevent abuse.",
    "privacy.security4":
      "Our cleanup targets expired sign-in attempts after 24 hours.",
    "privacy.security5":
      "Expired public sessions are targeted for cleanup after seven days.",
    "privacy.security6":
      "Security and recovery requirements may affect these retention periods.",
    "privacy.requestsHeading": "Account and privacy requests",
    "privacy.requests1":
      "Contact us to request access to or correction of your account information.",
    "privacy.deletionHeading": "Request account deletion",
    "privacy.deletion1":
      'To request deletion of your Liveward account, email the privacy contact with the subject "Liveward account deletion request".',
    "privacy.deletionLink": "Email an account deletion request",
    "privacy.deletion2":
      "Opening this link does not delete your account or send a request automatically. We handle requests manually and may need to verify account ownership.",
    "privacy.deletion3":
      "Self-service account deletion is not available in this release.",
    "privacy.deletion4":
      "Deleted data may temporarily remain in backups. We will explain applicable retention and recovery limits when responding to your request.",
    "privacy.deletion5":
      "Do not send passwords, authentication codes or account access tokens by email.",
    "privacy.returnSignIn": "Return to sign-in",
    "palette.heading": "Colour palette",
    "palette.openSavedHint":
      "To edit colours, save your website with Save above, then open it from My websites. Palette changes preview first, then Apply and save.",
    "palette.gateOnHint":
      "Preview colours freely — previewing saves nothing. Apply colours to save them as a new version of your site.",
    "palette.dirtyApply":
      "Save or discard your section edits first, then apply colours.",
    "palette.token.bg": "Background",
    "palette.token.surface": "Surface",
    "palette.token.ink": "Text",
    "palette.token.muted": "Muted text",
    "palette.token.accent": "Accent",
    "palette.token.accentInk": "Text on accent",
    "palette.token.line": "Lines",
    "palette.action.apply": "Apply colours",
    "palette.action.reset": "Reset",
    "palette.action.undo": "Undo palette change",
    "palette.action.reloadLatest": "Reload latest version",
    "palette.action.checkSave": "Check save status",
    "palette.contrast.bodyBg": "Body text on the page background",
    "palette.contrast.bodySurface": "Body text on section backgrounds",
    "palette.contrast.secondaryBg": "Secondary text on the page background",
    "palette.contrast.buttonAccent": "Button text on the accent colour",
    "palette.contrast.accentBg": "Accent headings/links on the page background",
    "palette.contrast.warning":
      "{label} may be hard to read ({ratio}:1, aim for {min}:1).",
    "palette.preview.warningCount":
      "{count, plural, one {# contrast warning below.} other {# contrast warnings below.}}",
    "palette.msg.loadFailed":
      "Your saved website could not be loaded. Nothing has changed.",
    "palette.msg.unsupported":
      "Colour editing isn't available for this site yet. Your site is unchanged.",
    "palette.msg.saveFirst": "Save your website first, then edit its colours.",
    "palette.msg.mayAlreadySaved":
      "A colour change may already have saved. Check save status before editing.",
    "palette.msg.invalidColour":
      "That colour isn't valid yet. Use a hex colour like #2d463c.",
    "palette.msg.previewing":
      "Previewing colours — your saved site has not changed yet.",
    "palette.msg.previewCancelled":
      "Colour preview cancelled. Your saved site is unchanged.",
    "palette.msg.appliedUnverified":
      "Your colours saved, but the reopened site could not be verified exactly. Reload the latest version to check before editing.",
    "palette.msg.appliedSaved": "Colours applied and saved.",
    "palette.msg.saving": "Saving colours…",
    "palette.msg.conflictNewer":
      "A newer version of your site exists. Reload it, then apply your colours again — nothing was overwritten.",
    "palette.msg.unconfirmed":
      "We couldn't confirm that save. Check save status before editing colours again.",
    "palette.msg.savingUnavailable":
      "Saving is temporarily unavailable. Your site is unchanged — try again shortly.",
    "palette.msg.localOnly":
      "These colours stay on this device only and were not saved.",
    "palette.msg.signInChanged":
      "Your sign-in changed. Sign in again before editing colours.",
    "palette.msg.paletteSaveFailed":
      "That palette could not be saved. Your site is unchanged.",
    "palette.msg.alreadyColours": "These are already your site's colours.",
    "palette.msg.alreadyHasLatest":
      "Your site already has these colours. Latest version loaded.",
    "palette.msg.stillUnconfirmed":
      "Still couldn't confirm that save. Check again before editing colours.",
    "nav.languageCurrent": "Language: {language}",
    "nav.accountActions": "Account actions",
    "account.settings": "Account settings",
    "account.privacyAndData": "Privacy and data",
    "account.manageGoogle":
      "Manage your name and email through Google. Your available credits are shown in Studio.",
    "account.signOutTitle": "Sign out?",
    "account.signOutBody":
      "Unsaved changes may be lost. Saved websites stay in your account. Save any changes before signing out.",
    "account.checkingStatus": "Checking account status…",
    "account.notConfirmed":
      "Account status is not confirmed yet. Try again when the account check finishes.",
    "account.emailRow": "Email: {email}",
    "account.googleNotVerified": "{email} (not verified)",
    "quota.founderAccess":
      "Founder access: No personal generation or refinement limits. {count, plural, one {# shared attempt left today} other {# shared attempts left today}}",
    "quota.generationsLeft":
      "{count, plural, one {# generation left} other {# generations left}}",
    "quota.refinementsLeft":
      "{count, plural, one {# refinement left} other {# refinements left}}",
    "quota.noGenerationsLeft": "No generations left",
    "quota.noRefinementsLeft": "No refinements left",
    "shell.loadingStudio": "Loading Studio…",
    "shell.studioReloadHint": "If Studio doesn't open, reload this page.",
    "shell.reloadStudio": "Reload Studio",
    "shell.needsJavaScript": "Studio needs JavaScript to open.",
    "quota.remainingToday": "Remaining today",
    "workspace.privateWebsiteActions": "Private website actions",
    "editor.sections.addTitle": "Add a section",
    "editor.sections.addKind": "Add {label}",
    "editor.sections.kind.services": "Services",
    "editor.sections.kind.menu": "Menu",
    "editor.sections.kind.about": "About",
    "editor.sections.kind.gallery": "Gallery",
    "editor.sections.kind.contact": "Contact",
    "editor.sections.addHint":
      "Preview first — nothing is saved until you Apply. Undo removes an added section.",
    "editor.sections.addChoose":
      "Choose a section type below. Preview first — nothing is saved until you Apply.",
    "editor.sections.addNeedsSaved":
      "Adding sections works on websites made with Create once they are saved. Save your website first.",
    "editor.sections.addFinishCurrent":
      "Finish or cancel your current change before adding a section.",
    "editor.sections.addInvalidKind": "That section type can't be added.",
    "editor.sections.addPreviewFailed":
      "Preview couldn't load. Nothing was added — try again.",
    "editor.sections.addPreviewIncomplete":
      "Preview came back incomplete. Nothing was added — try again.",
    "editor.sections.addUnknownVersion":
      "We don't know the current draft version, so adding is paused. Reload the site first.",
    "editor.sections.addStartFailed":
      "Adding couldn't start on this device. Your preview is still here.",
    "editor.sections.addSignInCheck":
      "Your sign-in needs checking before adding. Nothing was sent — sign in again, then Apply.",
    "photo.edit": "Edit photo",
    "photo.fold": "Fold",
    "photo.expand": "Expand",
    "editor.photos.chooseArtwork": "Choose artwork",
    "forms.repliesHeading": "Form replies",
    "forms.settings": "Form settings",
    "forms.closeSettings": "Close form settings",
    "forms.readReplies": "Read replies",
    "forms.takingReplies": "Taking replies",
    "forms.offline": "Offline",
    "forms.stopped": "Stopped",
    "forms.notPublished": "Not published",
    "forms.draftHasForm":
      "Your draft has a form. Choose whether to take replies when publishing.",
    "forms.liveOff": "The form on your live website is off.",
    "forms.formOffline": "The form is offline.",
    "forms.staysVisible": "Your form stays visible, but nobody can send it.",
    "forms.staysOnWebsite":
      "Your form stays on the website, but nobody can send it.",
    "forms.noRepliesYet": "No replies yet.",
    "forms.repliesAppearHere":
      "When someone sends your form, answers appear here.",
    "forms.onePerWebsite":
      "One working form per website for now. Other forms stay off.",
    "forms.onlyOneOn":
      "Only one form can be turned on per website. Other forms will be published switched off.",
    "forms.leaveOff": "Leave it off",
    "forms.turnOnIntro":
      "Your website has a form. Turn it on so visitors can send replies when you publish, or leave it off. You read replies here in Liveward, which keeps them for up to 12 months.",
    "forms.contactEmailNote":
      "Anyone who visits can see this email. People use it to ask about their answers or have them deleted. We never fill in your sign-in email for you.",
    "forms.checkingReplies": "Checking your replies…",
    "forms.repliesUnavailable": "Replies unavailable",
    "forms.newReplies": "{count} new",
    "forms.totalReplies":
      "{count, plural, one {# reply in all.} other {# replies in all.}}",
  },
  "zh-Hans": {
    "app.title": "Liveward — 让您的想法变为现实",
    "nav.create": "创建",
    "nav.inspiration": "灵感",
    "nav.editor": "编辑器",
    "nav.myWebsites": "我的网站",
    "nav.account": "账户",
    "nav.logIn": "登录",
    "nav.getStarted": "开始使用",
    "nav.signOut": "退出登录",
    "nav.language": "语言",
    "nav.publish": "发布",
    "nav.publishUnavailable": "发布功能尚未开放。",
    "nav.home": "Liveward 首页",
    "nav.studio": "工作室",
    "nav.openProfile": "账户设置",
    "nav.profile": "账户设置",
    "hero.eyebrow": "从想法到上线",
    "hero.heading": "您想实现什么想法？",
    "brief.label": "您的想法",
    "brief.placeholder":
      "一家面包店的网站，包含菜单、营业时间和温暖现代的设计…",
    "brief.clarify": "帮我理清想法",
    "brief.browseLibrary": "浏览功能库 →",
    "brief.businessName": "商家名称",
    "brief.optional": "选填",
    "create.button": "创建网站 ↑",
    "create.creating": "正在创建您的网站…",
    "templates.heading": "从模板开始",
    "templates.search": "搜索模板",
    "quota.remaining": "今天还剩 {count} 次生成机会",
    "quota.reset": "将于 {time} 重置（UTC 午夜）。",
    "status.checking": "正在检查…",
    "status.saved": "已保存",
    "status.unsaved": "有未保存的更改",
    "error.generic": "出了点问题。您的内容仍在这里 — 请重试。",
    "hero.subhead": "描述您的想法，我们会帮您把它变成一款应用。",
    "create.cardLabel": "创建您的网站",
    "brief.count": "{count} / 4000 个字符",
    "brief.overLimit": " — 请将您的想法或备注缩短 {count} 个字符",
    "brief.addInspiration": "＋ 添加灵感 · {count}",
    "brief.optionalParen": "（选填）",
    "create.signInNote":
      "登录后即可创建 — 您的想法会保留在此标签页中；登录后返回时仍会保留。",
    "project.details": "项目详情",
    "project.advanced": "高级设置",
    "project.advancedModel": "AI 模型",
    "project.advancedNote": "启用生成功能后，这里会显示模型选项。",
    "templates.count": "{count} 个模板",
    "templates.hint":
      "不知道从哪里开始？选择一种商家类型，然后自定义可直接编辑的提示词。",
    "templates.searchPlaceholder": "搜索模板…",
    "templates.note":
      "全部 12 个模板都是可编辑的提示词起点。原创插图仅作设计灵感，并非生成的网站。示例商家均为虚构。",
    "quota.fallback":
      "您的免费额度为每天 2 次生成和 3 次优化。重置时间会在您创建时显示。",
    "quota.checking": "正在检查您的剩余额度…",
    "quota.unavailable": "无法检查您的剩余额度。创建前会先确认。",
    "quota.allowance":
      "免费额度：今天还剩 {generations} / 2 次生成和 {refinements} / 3 次优化。",
    "quota.resetFallback": "于 UTC 午夜重置。",
    "quota.sharedOut":
      "今天的共享额度已用完。重置后您可以再次创建；您的想法会被保留。",
    "quota.exhausted": "重置后您可以再次创建；您的想法会被保留。",
    "inspiration.intro": "分析一个网站，或从功能库中挑选版式。",
    "inspiration.sourceLabel": "灵感来源",
    "inspiration.analyzeTab": "分析网站",
    "inspiration.libraryTab": "功能库",
    "inspiration.siteTitle": "从您喜欢的网站获取灵感",
    "inspiration.siteIntro": "探索您喜欢的网站的版式和功能。",
    "inspiration.websiteUrl": "网站网址",
    "inspiration.traitLabel": "您想借鉴什么？（选填）",
    "inspiration.traitPlaceholder": "例如：菜单版式、画廊、字体排印…",
    "inspiration.rights": "我有权分析这个公开网站，以获取设计灵感。",
    "inspiration.addWebsite": "添加网站",
    "inspiration.analyzeWebsite": "分析网站",
    "inspiration.analyzeHint": "您现在就可以添加网站；分析网站需要先登录。",
    "inspiration.yours": "您的灵感",
    "inspiration.use": "使用灵感",
    "inspiration.selectionsNote":
      "所选内容将指导一份网站草稿。您商家自身的内容仍是事实依据。",
    "inspiration.choiceCount": "已选择 {count} 个功能",
    "inspiration.noneSelected": "尚未选择任何功能",
    "library.title": "用功能库来构建",
    "library.intro":
      "点按卡片可预览其版式。最多选择 6 个功能，可搭配网站网址，也可不搭配。",
    "library.search": "搜索功能",
    "library.searchPlaceholder": "搜索功能（菜单、预订、画廊…）",
    "library.categories": "类别",
    "library.finePrint":
      "预订使用您自己的链接或联系方式。联系表单和订阅表单仅为版式，除非已连接服务。",
    "library.noteTitle": "功能备注",
    "library.noteIntro":
      "告诉 Liveward 您喜欢这个功能的什么。这是您自己的指示，不是来源内容。",
    "library.notePlaceholder": "例如：更大的照片、更少的列",
    "library.saveNote": "保存备注",
    "library.previewLabel": "版式预览 · 虚构咖啡馆",
    "library.closePreview": "关闭预览",
    "library.back": "后退",
    "library.addFeature": "添加功能",
    "library.removeFeature": "移除该功能",
    "library.sixSelected": "已选 6 / 6",
    "library.found": "{count} 个功能",
    "library.selectedCount": "已选 {count} / 6",
    "library.selectedFullSuffix": "。移除一个后可再添加。",
    "feature.hero-media.title": "顶部大图",
    "feature.hero-media.description": "以照片营造第一印象",
    "feature.hero-text.title": "标题主导的顶部区块",
    "feature.hero-text.description": "醒目的信息配清晰的行动按钮",
    "feature.menu-list.title": "菜单或价格表",
    "feature.menu-list.description": "简洁列表，项目和价格由您提供",
    "feature.menu-table.title": "表格形式的菜单价格",
    "feature.menu-table.description": "条理分明的项目和价格",
    "feature.menu-cards.title": "带照片和价格的菜单卡片",
    "feature.menu-cards.description": "以照片呈现的产品和价格",
    "feature.services-cards.title": "卡片形式的服务",
    "feature.services-cards.description": "用卡片概括各项服务",
    "feature.services-list.title": "服务列表",
    "feature.services-list.description": "一目了然的服务列表",
    "feature.gallery-grid.title": "照片画廊：网格",
    "feature.gallery-grid.description": "整齐排列的图片行列",
    "feature.gallery-masonry.title": "照片画廊：大小不一的网格",
    "feature.gallery-masonry.description": "大小各异的照片",
    "feature.gallery-carousel.title": "照片画廊：幻灯片",
    "feature.gallery-carousel.description": "依次浏览照片",
    "feature.reviews-quotes.title": "客户评价",
    "feature.reviews-quotes.description": "您真实的客户评价",
    "feature.reviews-carousel.title": "客户评价幻灯片",
    "feature.reviews-carousel.description": "以幻灯片呈现您的真实评价",
    "feature.faq-accordion.title": "常见问题（FAQ），答案可展开",
    "feature.faq-accordion.description": "可展开的问题与答案",
    "feature.faq-list.title": "常见问题（FAQ）",
    "feature.faq-list.description": "直接可见的问题与答案",
    "feature.booking-embed.title": "在线预订区块",
    "feature.booking-embed.description": "原创预订版式；使用您自己的预订链接",
    "feature.booking-link.title": "立即预订按钮",
    "feature.booking-link.description": "链接到您自己的预订或联系页面",
    "feature.hours-map-map.title": "地图与位置",
    "feature.hours-map-map.description": "您商家的地址和位置",
    "feature.hours-map-hours.title": "营业时间",
    "feature.hours-map-hours.description": "您自己的营业时间",
    "feature.contact-form-form.title": "联系表单",
    "feature.contact-form-form.description": "仅为版式，连接服务后才生效",
    "feature.newsletter-signup.title": "订阅电子报",
    "feature.newsletter-signup.description": "仅为版式，连接服务后才生效",
    "library.category.all": "所有",
    "library.category.content": "内容",
    "library.category.media": "媒体",
    "library.category.trust": "信誉",
    "library.category.actions": "互动操作",
    "library.previewFullPrefix": "已选满 6 个功能。移除一个后可再添加。",
    "library.previewSampleSuffix":
      "。仅为示例内容。您的网站将使用您自己的资料。",
    "library.descriptionFallback": "预订版式",
    "library.select": "选择",
    "library.selected": "已选择",
    "library.previewLayout": "预览版式",
    "library.selectFeature": "选择 {feature}",
    "library.addNote": "+ 添加备注",
    "library.editNote": "编辑备注 ✓",
    "library.addNoteFor": "为「{feature}」添加备注",
    "library.editNoteFor": "编辑「{feature}」的备注",
    "library.noMatching": "没有匹配的功能。请尝试其他搜索词或类别。",
    "library.choiceEmptyWithSites":
      "选择要借鉴的功能，或保留该网站作为整体设计灵感。",
    "library.choiceEmptyNoSites":
      "从已分析的网站或 Liveward 的功能库中选择功能。",
    "library.removeFrom": "从 {source} 中移除 {feature}",
    "library.removeSummary": "将 {feature} 移除",
    "library.detectedChoose": "从这个网站选择功能",
    "library.detectedNone": "未找到具体功能。请尝试功能库。",
    "library.browseLibrary": "浏览功能库",
    "library.detectedTooClose":
      "您已选取该网站的许多部分，因此 Liveward 会采用不同的颜色、字体和区块顺序，让您的网站保持独特。请查看预览。",
    "library.detectedPreview": "{feature} · 预览版式",
    "inspiration.chipWillCheck": "创建前会进行检查",
    "inspiration.chipReady": "已就绪",
    "inspiration.chipReadyPartial":
      "已就绪。此页面非常大，因此只读取了其部分结构。",
    "inspiration.chipReadyPage": "已就绪。此页面很长，因此跳过了中间的一部分。",
    "inspiration.chipReadyStyles": "已就绪。只读取了其部分样式。",
    "inspiration.chipReadyPageStyles":
      "已就绪。此长页面的部分内容和部分样式已被跳过。",
    "inspiration.retry": "重试",
    "inspiration.retryAria": "重试检查灵感网站 {url}",
    "inspiration.removeWebsiteAria": "移除灵感网站 {url}",
    "inspiration.failure.disabled": "灵感功能尚未开放。移除此链接后即可创建。",
    "inspiration.failure.reference_limit":
      "今天检查网站的额度已用完。移除此链接即可立即创建，或在 UTC 午夜后重试。",
    "inspiration.failure.not_checked": "此链接在检查后已更改。请重试或移除。",
    "inspiration.failure.permission_required":
      "请移除此链接并重新添加，以确认权限。",
    "inspiration.failure.sign_in_required": "请登录后重试。",
    "inspiration.failure.session_changed": "您的登录状态已更改。请重试。",
    "inspiration.failure.access_blocked":
      "此网站阻止自动读取。请移除它或使用其他页面。",
    "inspiration.failure.rate_limited":
      "此网站目前正在限制读取。请稍后重试或移除它。",
    "inspiration.failure.page_not_found": "未找到页面。请移除它并检查地址。",
    "inspiration.failure.non_html":
      "此链接不是我们可以读取的网页。请移除它或使用其他页面。",
    "inspiration.failure.page_too_large":
      "此页面过大，无法读取。请移除它或使用较小的页面。",
    "inspiration.failure.invalid_reference":
      "此地址无法使用。请移除它并添加公开的 HTTPS 页面。",
    "inspiration.failure.unsafe_dns":
      "此地址不是公开地址。请移除它或使用其他页面。",
    "inspiration.failure.dns_not_found": "未找到网站。请移除它并检查地址。",
    "inspiration.failure.dns_no_address": "未找到网站。请移除它并检查地址。",
    "inspiration.failure.redirect_limit":
      "此链接重定向次数过多。请移除它并添加最终地址。",
    "inspiration.failure.reference_timeout":
      "此网站响应时间过长。请重试或移除它。",
    "inspiration.failure.generic": "无法检查此网站。请重试或移除它。",
    "inspiration.addTooMany": "您最多可以添加三个灵感网站。",
    "inspiration.addConfirmPermission": "请确认您有权将此参考用作灵感。",
    "inspiration.addEnterHttps": "请输入公开的 HTTPS 网址。",
    "inspiration.addAlreadyAdded": "此网站已添加。",
    "inspiration.addUrlTooLong": "该网址太长。",
    "inspiration.addedToBrief": "灵感已添加到您的想法中。",
    "inspiration.addedSignedIn": "网站已添加到“您的灵感”。尚未对其进行分析。",
    "inspiration.addedSignedOut":
      "网站已添加到“您的灵感”，尚未分析。请选择“使用灵感”，以便登录时保留它。",
    "clarify.title": "澄清您的想法",
    "clarify.intro":
      "选填：选择一种商家类型，并描述访客应该做什么。只有当您选择「添加到想法」时，您的想法才会更改。",
    "clarify.goalLabel": "访客应该做什么？",
    "clarify.goalPlaceholder": "预订服务、浏览菜单…",
    "clarify.dismiss": "暂缓",
    "clarify.addToBrief": "添加到想法",
    "clarify.tooLong": "您的想法太长了。请先缩短。",
    "clarify.added": "说明已添加到您可编辑的想法中。",
    "starter.restaurants": "餐厅与咖啡馆",
    "starter.design": "设计与作品集",
    "starter.localServices": "本地服务",
    "starter.beauty": "美容与健康",
    "starter.fitness": "健身与工作室",
    "starter.retail": "零售与精品店",
    "starter.florists": "鲜花店",
    "starter.professional": "专业服务",
    "starter.realEstate": "房地产",
    "starter.hotels": "酒店与接待服务",
    "starter.events": "活动与婚礼",
    "starter.education": "教育与辅导",
    "auth.title": "保存您的成果",
    "auth.body":
      "在您登录之前，您的想法只会保留在此浏览器中。登录后即可保存并重新打开您的网站。",
    "auth.google": "使用 Google 继续",
    "auth.notNow": "暂不",
    "auth.signedIn": "已登录。您的想法已保留 — 尚未创建任何内容。",
    "consent.title": "在我们创建您的网站之前",
    "consent.body":
      "创建时会将您的想法和所选功能备注发送以生成网站。如果您取消，您的想法仍会保留在此页面上。",
    "consent.reviewNotes": "查看功能备注",
    "consent.checkLabel": "我了解我的想法将被发送以创建我的网站。",
    "consent.continue": "继续",
    "replace.title": "替换您当前的想法？",
    "replace.body":
      "这会用所选模板的提示词替换当前的想法。您的商家名称和灵感会保留。",
    "replace.useTemplate": "使用模板",
    "replace.ideaKept": "您的想法已保留。",
    "footer.tagline": "在一处设计和编辑您的网站。",
    "footer.explore": "浏览探索",
    "footer.resources": "资源",
    "footer.createWebsite": "创建网站",
    "footer.templates": "模板",
    "footer.featureLibrary": "功能库",
    "footer.privacyLink": "隐私",
    "footer.backToTop": "返回顶部 ↑",
    "progress.heading.creating": "正在创建您的网站",
    "progress.heading.checking": "正在确认您的网站状态",
    "progress.heading.ready": "您的网站草稿已准备好",
    "progress.heading.handoffFailed": "您的草稿已准备好，但编辑器未能打开",
    "progress.heading.unconfirmed": "我们无法确认这次生成",
    "progress.heading.chargedUnsaved": "您的草稿已生成，但未能保存",
    "progress.heading.reloadGenerated": "您的网站已生成，但此页面未收到结果",
    "progress.heading.failed": "生成失败",
    "progress.heading.cancelled": "已取消生成",
    "progress.body.pending":
      "正在创建您的网站…这可能需要一点时间。请保持此页面打开。",
    "progress.body.slow": "这比平时花的时间稍长。请保持此页面打开。",
    "progress.body.verySlow": "我们仍在等待结果。请保持此页面打开。",
    "progress.body.resumed":
      "您的网站创建期间，此页面重新加载了。我们正在确认发生了什么。您的想法已被保留 — 请先不要再次创建。",
    "progress.body.cancelled": "您的想法已被保留 — 您可以再次创建或编辑它。",
    "progress.body.opening": "正在编辑器中打开…",
    "progress.body.handoffFailed":
      "您的网站已生成，并已计入今天的额度，但编辑器未能打开。打开编辑器不会再使用一次生成机会。",
    "progress.failure.limitPersonal":
      "您今天的免费生成次数已用完。您的想法已被保留。",
    "progress.failure.limitShared":
      "今天的共享免费额度已用完。您的想法已被保留。",
    "progress.failure.limitUnknown":
      "今天的免费生成次数已用完。您的想法已被保留。",
    "progress.failure.signIn":
      "请登录后创建您的网站。您的想法已被保留 — 这次没有计入您的额度。",
    "progress.failure.busy":
      "另一个创建正在进行中。请等待它完成。您的想法已被保留。",
    "progress.failure.chargedUnsaved":
      "您的网站已生成，但无法保存到编辑器中，且这次生成已计入您的额度。您的想法已被保留。再次尝试会再使用一次生成机会。",
    "progress.failure.reloadGenerated":
      "结果到达前，此页面失去了连接，因此我们无法从这里判断您的网站是否已保存。再次尝试前，请先查看「我的网站」。这次生成已计入您的额度。您的想法已被保留。再次尝试会再使用一次生成机会。",
    "progress.failure.notSent":
      "创建您的网站在开始前被中断。这次没有计入您的额度。您的想法已被保留。",
    "progress.failure.consent":
      "创建前请先确认。您的想法已被保留 — 这次没有计入您的额度。",
    "progress.failure.editBrief":
      "请检查您的想法后重试。这次没有计入您的额度。",
    "progress.failure.counted":
      "未能生成，且这次生成已计入您的额度。您的想法已被保留。再次尝试会再使用一次生成机会。",
    "progress.failure.notCounted":
      "未能生成。这次没有计入您的额度。您的想法已被保留。",
    "progress.failure.unconfirmed":
      "我们无法确认这次是否已生成，它仍可能完成。您的想法已被保留 — 请先不要再次创建，以免再使用一次生成机会。请查看下方您的用量或「我的网站」：那里出现新草稿就表示已生成。",
    "progress.action.cancel": "取消生成",
    "progress.action.cancelling": "取消中…",
    "progress.action.backKeepsGoing": "返回 — 生成会继续进行",
    "progress.action.backToIdea": "返回您的想法",
    "progress.action.signIn": "登录",
    "progress.action.waitForReset": "等待额度重置",
    "progress.action.wait": "请等待",
    "progress.action.checkUsage": "查看用量",
    "progress.action.checkMyWebsites": "查看「我的网站」",
    "progress.action.retryUsesAnother": "重试 — 会再使用一次生成机会",
    "progress.action.createAgainUsesAnother": "再次创建 — 会再使用一次生成机会",
    "progress.action.openEditor": "打开编辑器",
    "progress.announce.ready": "您的网站草稿已在编辑器中准备好。",
    "progress.announce.handoffFailed":
      "您的草稿已准备好，但编辑器未能打开。打开编辑器不会再使用一次生成机会。",
    "progress.announce.cancelWaiting": "正在取消…等待确认。",
    "progress.announce.cancelledNotCounted":
      "生成已取消。这次没有计入您的额度。您的想法已被保留。",
    "progress.announce.cancelledCounted":
      "生成已取消。这次生成已计入您的额度。您的想法已被保留。",
    "progress.announce.cancelledUnconfirmed":
      "生成已取消。我们无法确认它是否已计入您的额度。您的想法已被保留。",
    "progress.announce.cancelRefused":
      "这次生成无法取消，因此仍在创建您的网站。",
    "progress.announce.reconciled": "这次生成已确认。您可以再次创建。",
    "progress.announce.unconfirmedBlock":
      "我们无法确认这次是否已生成，它仍可能完成。请先不要再次创建，以免再使用一次生成机会。",
    "progress.announce.cantStart": "这次创建还无法开始。您的想法已被保留。",
    "progress.announce.myWebsites": "您的网站。您的想法保留在这里。",
    "progress.announce.myWebsitesFailed":
      "「我的网站」无法打开。您的想法保留在这里。",
    "progress.check.stillUnconfirmed": "我们仍无法确认这次生成。",
    "progress.check.checkedJustNow":
      "刚刚已查看：{quota} 这仍无法确认这次尝试 — 再次创建前，请先查看「我的网站」是否有新草稿。",
    "progress.check.usageUnavailable":
      "我们现在无法查看您的用量，因此这次生成仍未确认。再次创建前，请先查看「我的网站」是否有新草稿。",
    "progress.check.myWebsitesUnavailable":
      "这里还无法使用「我的网站」，因此这次生成仍未确认。请先不要再次创建。",
    "templates.useAria": "使用{type}模板",
    "templates.selectedEdit": "已选择 · 编辑提示词",
    "templates.selectedNotApplied": "已选择提示词 · 模板尚未应用 — 点按可清除",
    "templates.noMatching": "没有匹配的模板。",
    "templates.clearSearch": "清除搜索",
    "templates.shownCount": "显示 {count} 个模板。",
    "templates.clearedAnnouncement":
      "模板选择已清除。您编辑后的提示词已被保留，将按原文使用。",
    "templates.selectedAnnouncement":
      "已选择{type}模板。请编辑可直接使用的提示词。",
    "templates.promptAddedAnnouncement":
      "已添加{type}起始提示词。模板选择本身尚未被「创建」应用 — 创建前请清除它，或继续编辑提示词。",
    "templates.notAppliedCreateAnnouncement":
      "该起始模板尚未被「创建」应用，因此没有发送任何内容。点按已选模板可清除它，然后用您编辑后的提示词创建。您的想法已被保留。",
    "starterNote.restaurants": "温暖的编辑风格 · 菜单与位置",
    "starterNote.design": "简约编辑风格 · 精选作品",
    "starterNote.localServices": "简洁亲切 · 服务咨询",
    "starterNote.beauty": "柔和奢华 · 护理与预订",
    "starterNote.fitness": "大胆现代 · 课程与时间表",
    "starterNote.retail": "以产品为主 · 精选系列",
    "starterNote.florists": "植物风格 · 花艺安排与咨询",
    "starterNote.professional": "自信专业 · 专长与咨询",
    "starterNote.realEstate": "建筑风格 · 房源与咨询",
    "starterNote.hotels": "沉浸式 · 客房与本地体验",
    "starterNote.events": "浪漫编辑风格 · 活动与咨询",
    "starterNote.education": "明亮易亲近 · 课程与报名",
    "signin.title": "登录 — Liveward",
    "signin.heading": "欢迎使用 Liveward",
    "signin.headingBack": "欢迎回来",
    "signin.intro": "登录或创建账户，即可保存您的成果并从上次停下的地方继续。",
    "signin.checking": "正在检查账户是否可用…",
    "signin.cancel": "取消登录",
    "signin.navLabel": "Studio 导航",
    "signin.backToStudio": "返回 Studio",
    "signin.continueInStudio": "在 Studio 中继续",
    "signin.otherTabHint":
      "如果您是在另一个标签页中开始的，未保存的成果会保留在该标签页中。",
    "signin.privacySupport": "隐私与支持",
    "signin.status.ready": "可以登录了。",
    "signin.status.signedIn":
      "您已登录。可以继续您的想法，或打开已保存的网站。",
    "signin.status.unavailable": "公开登录目前不可用。",
    "signin.status.failed":
      "Google 登录未能完成。请先取消上一次尝试，再重新尝试。",
    "signin.status.completeCheck": "请完成安全检查以继续。",
    "signin.status.checkComplete": "安全检查已完成。请使用 Google 继续。",
    "signin.status.checkUnavailable": "安全检查不可用。请先取消，再重新尝试。",
    "signin.status.checkExpired": "安全检查已过期。请先取消，再重新尝试。",
    "signin.status.couldNotStart": "登录未能开始。请先取消，再重新尝试。",
    "signin.status.challengeUnavailable": "登录验证不可用。",
    "signin.status.serviceLoad": "安全检查服务未能加载。",
    "signin.status.display": "安全检查未能显示。",
    "signin.status.cancelBeforeTrying": "请先取消，再重新尝试。",
    "signin.status.cancelled": "登录已取消。请返回 Studio 或重新尝试。",
    "signin.status.cancelUnconfirmed":
      "取消未能确认。请返回 Studio 并检查您的账户状态。",
    "account.yourAccount": "Google 账户",
    "account.privacyOpens": "隐私政策（在新标签页中打开）",
    "account.deletionOpens": "申请删除账户（在新标签页中打开）",
    "account.googleOpens": "使用 Google 继续（在新标签页中打开）",
    "account.refresh": "刷新账户状态",
    "account.workspaceChecking": "正在检查私人工作区…",
    "account.workspaceUnavailable": "私人工作区暂时不可用。请稍后再试。",
    "account.workspaceUnavailableSeparate":
      "私人工作区暂时不可用。登录功能可单独使用。",
    "account.state.signedIn":
      "已使用 Google 登录。私人保存需要可用的工作区。除非您发布，否则您保存的网站将保持私密。",
    "account.state.anonymous":
      "请在单独的标签页中登录或创建账户。您当前的草稿会保留在这里。",
    "account.state.unavailable": "账户状态不可用。请刷新以重新检查。",
    "account.state.signedOut": "已退出登录。保存的网站仍保留在您的账户中。",
    "account.state.signOutUnconfirmed":
      "退出登录未能确认。请先刷新账户状态，再重新尝试。",
    "account.googleVerified": "{email}（Google 已验证）",
    "account.workspaceRow": "工作区：{value}",
    "account.languageRow": "语言：{value}",
    "dashboard.yourWebsites": "您的网站",
    "dashboard.subtitle": "从上次停下的地方继续。",
    "dashboard.create": "创建网站",
    "dashboard.checkingAccount": "正在检查您的账户…",
    "dashboard.checkingSaved": "正在检查已保存的网站…",
    "dashboard.signedOut": "已退出登录 — 登录后即可查看您的网站",
    "dashboard.choose": "选择一个网站打开，或创建一个新网站。",
    "dashboard.chooseReopen": "选择一个网站重新打开",
    "dashboard.searchLabel": "搜索您的网站",
    "dashboard.listLabel": "您已保存的网站",
    "dashboard.searchShown": "已显示 {total} 个网站中的 {shown} 个",
    "dashboard.searchNoMatch": "没有与您的搜索匹配的网站",
    "dashboard.searchCleared":
      "搜索已清除。已显示 {total} 个网站中的 {shown} 个",
    "dashboard.empty": "还没有网站",
    "dashboard.untitled": "未命名网站",
    "dashboard.privateDraft": "私有草稿",
    "dashboard.noSavedDraft": "还没有已保存的草稿",
    "dashboard.openDraft": "打开草稿",
    "dashboard.openWebsite": "打开网站",
    "dashboard.openAria": "{action}：{name}",
    "dashboard.rename": "重命名",
    "dashboard.delete": "删除",
    "dashboard.saveName": "保存名称",
    "dashboard.confirmDelete": "确认删除",
    "dashboard.renameAria": "重命名 {name}",
    "dashboard.deleteAria": "删除 {name}",
    "dashboard.confirmDeleteAria": "确认删除 {name}",
    "dashboard.newNameAria": "{name} 的新名称",
    "dashboard.listRefreshFailed":
      "未能刷新您的网站 — 显示的任何列表都是上次已知的，未经确认。请检查您的账户并重试。",
    "dashboard.listMismatch":
      "存在更新的已保存版本 — 此网站已在另一个标签页中更新。显示的任何列表都是上次已知的，未经确认。请重新打开更新的版本以继续；这里未保存的编辑会保留，直到您明确放弃它们。",
    "dashboard.retryLoading": "重新加载您的网站",
    "dashboard.reopenNewer": "重新打开更新的已保存版本",
    "dashboard.storageUnavailable":
      "这里的浏览器存储不可用，因此草稿无法保存在此设备上。只要此标签页保持打开，保存到您的账户仍然可用。",
    "dashboard.expirySoon": "您的登录即将过期 — 请立即保存，以免丢失更改。",
    "dashboard.expired": "您的登录已过期 — 请重新登录以查看您的网站。",
    "dashboard.badge.saving": "正在保存…",
    "dashboard.badge.conflict": "保存冲突 — 请选择要保留的版本",
    "dashboard.badge.offline": "离线 — 更改尚未保存",
    "dashboard.badge.error": "未能保存 — 请重试",
    "dashboard.badge.quarantined": "已退出登录 — 更改未保存",
    "dashboard.badge.unavailable": "保存不可用",
    "dashboard.action.renamedTo": "已重命名为“{name}”。",
    "dashboard.action.deleteConfirm": "要删除此网站吗？此操作无法撤销。",
    "dashboard.action.deleteConfirmUnsaved":
      "要删除此网站吗？它有未保存的更改（{badge}），这些更改也会在此设备上被放弃。此操作无法撤销。",
    "dashboard.action.createNewUnsaved":
      "您有未保存的更改（{badge}）。开始创建新网站会在此设备上放弃这些更改。",
    "dashboard.action.saveInFlightDelete":
      "保存仍在进行中。请等它完成后再删除。",
    "dashboard.action.changedElsewhereDelete":
      "此网站已在其他地方更改。请先重新加载再删除，以免删除您尚未看到的更新版本。",
    "dashboard.action.mayChangedDelete":
      "此网站可能已在其他地方更改。请先重新加载列表再删除，以免删除您尚未看到的更新版本。",
    "dashboard.action.cantOpen": "此网站目前无法打开。",
    "dashboard.action.saveCurrentFirst": "请先保存当前网站，再打开另一个网站",
    "dashboard.action.reopenFailed":
      "此网站未能自动重新打开。请从“您的网站”中选择它。",
    "dashboard.action.unavailableYet": "该操作尚不可用。",
    "dashboard.guard.emptyName": "请为此网站输入名称。",
    "dashboard.guard.nameTooLong": "该名称太长（最多 80 个字符）。",
    "dashboard.guard.badCharacters": "该名称包含无法使用的字符。",
    "dashboard.guard.unchanged": "这已经是当前名称了。",
    "dashboard.guard.remoteNewer": "此网站已在其他地方更改。请先重新加载它。",
    "dashboard.guard.remoteOverflow":
      "此网站可能已在其他地方更改。请先重新加载列表。",
    "dashboard.guard.saveInFlight": "保存仍在进行中。请先等它完成。",
    "dashboard.guard.notSignedIn": "已退出登录 — 请登录以继续。",
    "dashboard.guard.couldntChange": "该更改未能完成。",
    "dashboard.guard.noLongerThere":
      "该网站已不存在 — 它可能已在另一个标签页中被删除。",
    "dashboard.guard.changedReloadList":
      "此网站已在其他地方更改。请先重新加载列表。",
    "dashboard.guard.couldntRename": "未能重命名 — 请重试。",
    "history.button": "历史",
    "history.title": "修订历史",
    "history.savedVersion": "已保存版本",
    "history.savedVersionCurrent": "已保存版本（当前）",
    "history.savedVersionNumbered": "已保存版本 {version}",
    "history.savedVersionNumberedCurrent": "已保存版本 {version}（当前）",
    "history.revision": "修订版 {revision}",
    "history.revisionCurrent": "修订版 {revision}（当前）",
    "history.noEarlier": "没有更早的修订版",
    "history.noEarlierYet": "还没有更早的修订版。",
    "history.restoreRevision": "恢复修订版 {revision}",
    "history.previewVersion": "预览此版本",
    "history.previewSavedVersion": "预览已保存版本",
    "history.restoreHeading": "恢复已保存版本",
    "history.restoreAsNewDraft": "恢复为新草稿",
    "history.checkRestoreStatus": "检查恢复状态",
    "history.confirmRestore": "确认恢复",
    "history.confirmRestoreRevision": "确认恢复修订版 {revision}",
    "history.cancelRestore": "取消恢复",
    "history.confirmCopy":
      "将修订版 {source} 恢复吗？这会创建一个新的修订版；修订版 {head} 仍保留在历史记录中，之后可以恢复回来。",
    "history.previewConfirm":
      "将此版本恢复为新的私有草稿吗？您的已保存历史记录会保留。",
    "history.phase.loading": "正在打开已保存版本…",
    "history.phase.applying": "正在恢复已保存版本…",
    "history.phase.checking": "正在检查恢复状态…",
    "history.note.versionSavedReopen": "版本已保存。请重新打开网站查看。",
    "history.note.previewUnavailable":
      "无法显示此已保存版本。您的草稿未作更改。",
    "history.flow.unavailable": "此已保存版本不可用。请重新打开项目再试。",
    "history.flow.conflict": "存在更新的版本。请先重新打开，再恢复。",
    "history.flow.capacity": "您已达到已保存版本数量上限。当前版本未作更改。",
    "history.flow.unknown": "无法确认恢复结果。请先检查恢复状态，再重试。",
    "history.flow.detached":
      "您的账户或网站已更改。请重新打开网站，检查其已保存版本。",
    "history.flow.restored": "版本已恢复为新的私有草稿。",
    "history.flow.pendingOperation":
      "有一项已保存更改正在等待确认。请先重新打开网站并检查其状态。",
    "history.flow.storageUnavailable":
      "恢复不可用，因为此浏览器无法记录待处理的更改。您的已保存版本未作更改。",
    "history.flow.unsupported": "此版本尚无法从 Studio 恢复。",
    "history.blocked.saveFirst": "请先保存您的更改，再恢复更早的修订版。",
    "history.blocked.alreadyCurrent": "这已经是当前修订版。",
    "history.blocked.changedSinceLoaded":
      "自历史记录加载以来，此网站已更改 — 请先重新加载历史记录。",
    "history.blocked.cantRestore":
      "此修订版现在无法恢复 — 请先重新加载历史记录。",
    "history.outcome.unknownRetry": "恢复结果未知 — 请先检查历史记录，再重试。",
    "history.outcome.didntFinish":
      "恢复未完成 — 此网站已在其他地方更改。历史记录已重新加载；请先检查，再重试。",
    "history.outcome.unknownCheck": "恢复结果未知 — 请检查历史记录。",
    "history.outcome.restoredAs": "已将修订版 {source} 恢复为新修订版 {head}。",
    "history.local.uncommitted":
      "您有未提交的 HTML 编辑。请先点击编辑器外部提交，或放弃这些编辑，再恢复修订版。",
    "history.local.restoredAsDraft":
      "已将修订版 {source} 恢复为草稿修订版 {draft}。",
    "conflict.noteCanonical":
      "存在更新的已保存版本。您的编辑会保留，直到您明确放弃。",
    "conflict.prompt":
      "您编辑期间，此网站已在其他地方更改。您在这里的更改尚未保存。保留您的更改可将其保存到更新版本之上；使用更新版本则会放弃您在这里的更改。在您选择之前，不会覆盖任何内容。",
    "conflict.keepMine": "保留我的更改",
    "conflict.useNewerDiscard": "使用更新版本并放弃我的更改",
    "conflict.decideLater": "稍后决定",
    "conflict.reloadNewer": "重新加载更新版本",
    "conflict.remoteWhileEditing": "此网站在您编辑期间已在另一个标签页中更新。",
    "conflict.remoteReload":
      "此网站已在另一个标签页中更新。请重新加载以查看更新版本。",
    "conflict.remoteOther": "您的一个网站已在另一个标签页中更新。",
    "conflict.reopenedDiscarded":
      "已重新打开更新的已保存版本。您之前的本地编辑已放弃。",
    "conflict.usingNewerDiscarded": "正在使用更新版本。您在这里的更改已放弃。",
    "conflict.newerReopenBeforeSaving": "存在更新版本 — 请先重新打开再保存",
    "conflict.newerReviewBeforeSaving": "存在更新版本。请先查看，再保存。",
    "capacity.note":
      "已达到存储或版本历史记录上限。您的最新更改未保存在线。之前保存的任何版本均未更改。请导出 HTML 以保留副本。",
    "capacity.exportHtml": "导出 HTML",
    "workspace.publishNote": "发布功能尚不可用",
    "save.checkStatus": "检查保存状态",
    "save.notSavedYet": "尚未保存",
    "save.savedCopyUnavailable": "已保存副本不可用 — 您的编辑保留在这里",
    "save.confirmed": "您的保存已确认。",
    "save.didntReach": "该次保存未到达您的账户。请使用“保存”重试。",
    "save.cantConfirm": "我们仍无法确认该次保存。请先再次检查，再保存。",
    "corrupt.heading": "无法打开此草稿",
    "corrupt.hint":
      "您损坏的草稿会保留在内存中，直到您做出选择——不会被悄悄丢弃。",
    "corrupt.restoreLastGood": "恢复上一个完好的草稿",
    "corrupt.loadSample": "加载示例",
    "corrupt.startFresh": "重新开始",
    "corrupt.message":
      "问题：{reason} 请选择如何恢复——损坏的草稿会保留在内存中，直到您做出选择。",
    "corrupt.reason.empty": "该文档为空",
    "corrupt.reason.overLimit": "该文档超过 160 KB 上限",
    "corrupt.reason.notComplete": "该文档不是完整的 HTML 文档",
    "corrupt.reason.couldNotRender": "无法呈现该草稿：{detail}",
    "corrupt.reason.importedInvalid": "导入的文件无效（{reason}）。",
    "corrupt.currentDraftUnchanged": "当前草稿未作更改。",
    "corrupt.status.noLastGood":
      "没有可用的上一个完好草稿。请加载示例或重新开始。",
    "corrupt.status.restoredLastGood": "已恢复上一个完好的草稿。",
    "corrupt.status.sampleLoaded": "示例已加载。",
    "corrupt.status.startedFresh": "已以空白文档重新开始。",
    "inspiration.toggleUnavailable": "灵感功能尚未开放",
    "inspiration.toggleUnavailableRemoveSaved":
      "灵感功能尚未开放 · 移除 {count} 个已保存的链接",
    "inspiration.announce.checking": "正在检查您的灵感网站…",
    "inspiration.announce.checkedReady": "灵感已检查并准备就绪。",
    "inspiration.announce.removed": "灵感已移除。",
    "inspiration.announce.sessionChanged":
      "您的登录状态已更改。创建前请再次检查您的网站。",
    "inspiration.announce.couldntCheckOpen":
      "我们无法检查灵感中的某个网站。请打开灵感功能重试或移除它。",
    "inspiration.announce.checkedOpen":
      "网站已检查。打开灵感功能选择要使用的内容。",
    "inspiration.announce.couldntCheckNoAllowance":
      "我们无法检查某个灵感网站。没有生成任何内容，也未使用额度。请重试或移除它，然后再创建。您的想法会被保留。",
    "inspiration.announce.changedWhileChecking":
      "您的灵感在检查期间发生了更改。准备好后，请再次选择“创建网站”。您的想法会被保留。",
    "quota.dashboard.frozen": "每天 2 次生成 + 3 次优化。每日重置。",
    "quota.dashboard.generationsAvailable":
      "生成：今天已使用 2 次中的 {used} 次，还剩 {remaining} 次。",
    "quota.dashboard.generationsExhausted":
      "生成：今天已使用 2 次中的 {used} 次。今天没有剩余的生成次数。",
    "quota.dashboard.refinementsAvailable":
      "优化：今天已使用 3 次中的 {used} 次，还剩 {remaining} 次。",
    "quota.dashboard.refinementsExhausted":
      "优化：今天已使用 3 次中的 {used} 次。今天没有剩余的优化次数。",
    "quota.dashboard.generationsUnknown": "生成：目前无法获取使用情况。",
    "quota.dashboard.refinementsUnknown": "优化：目前无法获取使用情况。",
    "quota.dashboard.sharedFull":
      "Liveward 今天的共享容量已满。这与您自己的生成和优化次数无关。",
    "quota.dashboard.manualStill": "您仍可以编辑、保存和重新打开您的工作。",
    "quota.dashboard.generationsUsedAria": "今天已使用的生成次数",
    "quota.dashboard.refinementsUsedAria": "今天已使用的优化次数",
    "quota.dashboard.generationsValueText":
      "今天已使用 2 次生成中的 {used} 次，还剩 {remaining} 次",
    "quota.dashboard.refinementsValueText":
      "今天已使用 3 次优化中的 {used} 次，还剩 {remaining} 次",
    "workspace.availability.checking": "正在检查私人工作区…",
    "workspace.availability.unavailable": "私人工作区暂时不可用。请稍后再试。",
    "workspace.availability.signInSeparate":
      "私人工作区暂时不可用。登录功能可单独使用。",
    "workspace.storageUnavailable":
      "此处浏览器存储不可用，因此草稿无法保存在此设备上。在此标签页保持打开期间，保存到您的账户仍然有效。",
    "legacy.creation.initialHint": "先描述您的项目。强烈建议添加灵感网站。",
    "legacy.creation.describeFirst": "请先描述您的项目。",
    "legacy.creation.signInToGenerate":
      "登录后即可生成。请查看您的账户了解生成额度。",
    "legacy.creation.pilotTokenHint":
      "输入创始人试点令牌（右上角人物图标）以生成或优化。",
    "legacy.creation.readyNoInspiration":
      "可以生成了。添加灵感可以影响设计和效果。",
    "legacy.creation.readyWithInspiration": "可以使用您所选的网站灵感生成了。",
    "legacy.creation.addAnother": "再添加一个（可选）",
    "legacy.creation.addRecommended": "添加灵感（推荐）",
    "legacy.creation.referenceCount": "已添加 {count} / 3 个网站",
    "legacy.reference.analysisUnavailable": "网站分析暂时不可用。",
    "legacy.reference.upToThree": "您最多可以添加三个网站。",
    "legacy.reference.confirmPermission": "请确认您有权使用所选网站。",
    "legacy.reference.enterLink": "请输入另一个网站链接。",
    "legacy.reference.verifying":
      "正在验证公开 DNS 并分析网站灵感…如果该网站阻止普通请求，这可能需要长达半分钟。",
    "legacy.reference.alreadyAdded": "此网站已添加。请尝试其他链接。",
    "legacy.reference.measuring": "正在测量桌面和移动端参考布局…",
    "legacy.reference.addedPartial":
      "网站已添加，但只有部分来源证据。未测量浏览器布局。",
    "legacy.reference.addedLongPage":
      "网站已添加。这是一个长页面，因此分析了顶部和底部，并跳过了中间的一部分。",
    "legacy.reference.addedStylesSampled":
      "网站已添加。其部分样式为抽样读取，并非完整读取。",
    "legacy.reference.allThreeAdded": "三个网站均已添加。",
    "legacy.reference.addedEnterAnother":
      "网站已添加。输入另一个链接可添加更多灵感。",
    "legacy.reference.failureUnchanged": "{message} 之前添加的网站保持不变。",
    "legacy.reference.removedCanAdd": "网站已移除。您可以再添加一个。",
    "legacy.reference.failedDismissed": "已忽略添加失败的网站。",
    "legacy.reference.cleared": "灵感网站和素材库选择已清除。",
    "legacy.reference.noneYet": "尚无灵感 — 添加一个网站，获得更贴合的设计。",
    "legacy.reference.couldNotAdd": "无法添加 {source}：{message}",
    "legacy.photo.blocked":
      "更改照片前，请先提交或放弃您的 HTML 编辑，或处理 AI 候选版本。",
    "legacy.photo.swap.already_used": "该照片已在页面上。",
    "legacy.photo.swap.does_not_fit":
      "该照片无法放入 160,000 个字符的页面限制内。",
    "legacy.photo.swap.invalid_image":
      "该图片无法使用。请选择 JPEG、PNG 或 WebP。",
    "legacy.photo.swap.not_allowed": "该照片不适用于此网站。",
    "legacy.photo.swap.no_photo": "该照片已不在页面上。",
    "legacy.photo.swap.generic": "该照片更改未成功。",
    "legacy.photo.swapped": "照片已更换。发布前请先检查。",
    "legacy.photo.removed": "照片已移除。使用“撤销”可将其恢复。",
    "legacy.photo.describeFirst": "请先描述您的照片，以便屏幕阅读器朗读。",
    "legacy.photo.confirmRights": "请确认您有权使用上传的照片。",
    "legacy.photo.ownReplaced":
      "您的照片已替换{slot}。编辑期间它只留在此浏览器中，AI 优化绝不会收到图片本身（只收到其描述）。导出或发布时会包含它。使用“撤销”可换回。",
    "legacy.photo.undone": "照片更改已撤销。",
    "legacy.photo.slot.main": "主照片",
    "legacy.photo.slot.product": "产品照片 {n}",
    "legacy.photo.slot.photo": "照片",
    "legacy.candidate.label": "候选版本 — 尚未应用。",
    "legacy.candidate.detail":
      "基于草稿修订版 {revision}。在您应用之前，草稿保持不变。",
    "legacy.candidate.apply": "应用候选版本",
    "legacy.candidate.discard": "放弃候选版本",
    "legacy.candidate.refine.describeChange": "请先描述您想要的更改。",
    "legacy.candidate.refine.generateFirst": "请先生成一个网站，然后再优化它。",
    "legacy.candidate.refine.unapplied":
      "您已有一个未应用的候选版本。再次优化前，请先应用或放弃它。",
    "legacy.candidate.refine.pilotToken": "输入创始人试点令牌以进行优化。",
    "legacy.candidate.refine.switchedProjects":
      "结果在您切换项目后才到达，因此未应用。您的草稿和指令保持不变。",
    "legacy.candidate.refine.invalid":
      "优化结果无效（{reason}）。您的草稿和指令保持不变。",
    "legacy.candidate.refine.failureUnchanged":
      "{message} 您之前的草稿和指令保持不变。",
    "legacy.candidate.ready": "优化已可预览。请应用或放弃它。",
    "legacy.candidate.applied": "优化已应用 — 现在是草稿修订版 {revision}。",
    "legacy.candidate.discarded":
      "候选版本已放弃。草稿修订版 {revision} 保持不变。",
    "legacy.candidate.error.accountChanged":
      "您的账户或编辑器已更改。请放弃此候选版本并重新打开。",
    "legacy.candidate.error.draftChanged":
      "自创建此候选版本以来草稿已更改（现在是修订版 {revision}）。请放弃它并重新优化。",
    "legacy.import.label": "导入 HTML",
    "legacy.import.exceedsPilot": "HTML 文件超过试点限制。",
    "legacy.import.imported": "HTML 已导入。",
    "legacy.import.chooseArtwork": "请先选择一幅插图。",
    "legacy.import.artworkInserted":
      "原创插图已插入页面末尾附近。编辑 HTML 可调整位置。",
    "legacy.import.imageEmbedded":
      "图片已压缩并嵌入本地。编辑 HTML 可调整位置。",
    "legacy.import.completeDocumentFirst": "请先完成 HTML 文档。",
    "legacy.import.closingBodyTag": "请先添加结束 body 标签。",
    "legacy.import.imageExceedsLimit":
      "图片将超过 160 KB 文档限制。请先移除其他素材。",
    "legacy.import.chooseImageType": "请选择 8 MB 以下的 JPEG、PNG 或 WebP。",
    "legacy.import.imageTooLarge":
      "该图片太大，无法处理。请选择 4000 万像素以下的图片。",
    "legacy.import.conversionFailed": "图片转换失败。",
    "landing.announce.newWebsite": "新网站。从一个新想法开始。",
    "landing.announce.inspirationUnavailable":
      "灵感网站功能尚不可用。请先移除下方已保存的网站，然后再创建。您的想法已被保留。",
    "landing.announce.accountSettings": "账户操作。您的想法已保留。",
    "landing.announce.accountSettingsFailed":
      "账户设置无法打开。您的想法已被保留。",
    "landing.announce.accountSettingsUnavailable":
      "这里尚无法使用账户设置。您的想法已被保留。",
    "landing.announce.myWebsitesUnavailable":
      "这里尚无法使用「我的网站」。您的想法已被保留。",
    "landing.announce.couldntCheckThis":
      "我们无法检查这个网站。请重试或移除它。",
    "landing.announce.accountChanged":
      "您的账户已更改，因此没有创建任何内容。之前的想法已被清除。",
    "landing.announce.accountCheckPending":
      "我们尚无法检查您的账户，因此没有发送任何内容。您的想法已被保留。请稍后再创建。",
    "landing.announce.guestCreationOff":
      "请登录后创建 — 访客创建功能已关闭。您的想法已被保留。",
    "landing.announce.finishInspiration":
      "请先完成添加灵感网站，或先移除下方网站，然后再创建。您的想法已被保留。",
    "landing.announce.shortenIdea": "创建前请缩短您的想法或功能备注。",
    "landing.announce.ideaChanged":
      "您的想法在发送前发生了更改，因此没有创建任何内容。请再次创建。",
    "landing.announce.generationNotWired":
      "此本地版本尚未接入生成。您的想法已被保留。",
    "landing.announce.didntGenerate": "这次没有生成。您的想法已被保留。",
    "landing.announce.stagedKept":
      "已暂存的选择保留在灵感功能中。使用灵感功能将其添加到您的想法中。",
    "landing.announce.inspirationAddedToIdea": "灵感已添加到您的想法中。",
    "rows.reference.primary": "主要网站：{source}",
    "rows.reference.additional": "其他网站：{source}",
    "rows.reference.readByBrowser":
      " · 使用 Cloudflare 浏览器读取（该网站阻止了普通请求或需要脚本）",
    "rows.reference.partial": " · 仅有部分来源证据 — 页面超过了分析上限",
    "rows.reference.layoutSampled": " · 已根据抽样的样式测量浏览器布局",
    "rows.reference.layoutMeasured": " · 已测量浏览器布局",
    "rows.reference.signalsOnly": " · 仅有来源信号 — 未测量浏览器布局",
    "rows.reference.signalsReady": " · 来源信号已就绪",
    "rows.reference.samplingFirstPageStyles":
      " · 部分来源详情为抽样 — 仅分析了页面开头部分和部分样式",
    "rows.reference.samplingFirstPage":
      " · 部分来源详情为抽样 — 仅分析了页面开头部分",
    "rows.reference.samplingLongPageStyles":
      " · 部分来源详情为抽样 — 页面较长，跳过了中间的一部分和部分样式",
    "rows.reference.samplingLongPage":
      " · 部分来源详情为抽样 — 页面较长，跳过了中间的一部分",
    "rows.reference.samplingStylesOnly": " · 部分来源详情为抽样 — 仅抽样了样式",
    "rows.reference.traitPlaceholder": "想借鉴什么…",
    "rows.reference.traitAria": "想从 {source} 借鉴什么",
    "rows.reference.failedTraitPlaceholder": "改为借鉴什么（可选）",
    "rows.reference.failedTraitAria": "改为从 {source} 借鉴什么",
    "rows.reference.noneDetected":
      "未在此网站上检测到具体功能。它的整体外观仍将指导您的设计。",
    "rows.reference.featuresLegend": "可借鉴的功能",
    "rows.reference.featuresNote":
      "这是自动检测的，因此有些部分可能被遗漏或标注错误。勾选会添加或重塑区块；您上方的备注指导整体外观。勾选的功能是设计请求：请查看预览，了解每个功能是如何构建的。表单在您连接之前仅为布局。",
    "rows.reference.remove": "移除网站",
    "rows.reference.removeAria": "移除灵感网站 {source}",
    "rows.reference.dismissAria": "暂缓处理添加失败的灵感网站 {source}",
    "rows.photo.legend": "照片",
    "rows.photo.noPhoto": "不使用照片",
    "rows.photo.describeLabel": "描述您的照片（供屏幕阅读器使用）",
    "rows.photo.describePlaceholder": "例如：我们的前台柜台",
    "rows.photo.useOwn": "使用我自己的照片",
    "rows.photo.useOwnAria": "为{slot}使用我自己的照片",
    "rows.photo.rightsLabel": "我拥有或有权使用我上传的照片。",
    "rows.photo.undo": "撤销上一次照片更改",
    "rows.curated.used":
      "示意库存照片：{titles}（CC0，已获许可；并非该商家的实际产品或场所）。",
    "rows.curated.notIncluded": "未包含：{items}。",
    "rows.quality.counts":
      "{images} 项图片调整 · {navigation} 项导航调整 · {embeds} 个不受支持的嵌入内容 · {styles} 项资源调整",
    "rows.quality.reviewSuffix": " · 请检查其余不受支持的内容",
    "rows.quality.none": "未检测到常见的不受支持资源。浏览器质量仍需检查。",
    "rows.quality.stock": "示意库存照片：{titles}。",
    "rows.quality.notIncluded": "未包含的照片：{items}。",
    "ops.activity.panelAria": "实时活动",
    "ops.activity.title": "活动",
    "ops.activity.inProgress": "进行中",
    "ops.activity.complete": "已完成",
    "ops.activity.failed": "失败",
    "ops.activity.elapsed": "已耗时 {seconds} 秒",
    "ops.activity.logLine": "已过 {seconds} 秒 · {message}",
    "ops.activity.requestSubmitted": "请求已提交。",
    "ops.activity.generatingTitle": "正在生成网站",
    "ops.activity.refiningTitle": "正在优化网站",
    "ops.activity.progressAria": "操作进行中",
    "ops.status.generating": "正在生成…",
    "ops.status.refining": "优化中…",
    "ops.status.previewUpdated": "预览已更新。请检查您的网站。",
    "ops.status.candidateReady": "候选版本已就绪。请应用或放弃它。",
    "ops.status.resultAfterSwitch": "结果在您切换项目后才到达，因此未应用。",
    "ops.status.generatedWith": "网站已使用 {model} 生成。",
    "ops.status.reviewBeforePublishing": "发布前请先检查。",
    "ops.status.shortfall":
      " 已使用 {total} 个灵感网站中的 {used} 个生成 — {listed}。",
    "ops.status.couldNotAnalyze": "无法分析 {source}：{message}",
    "ops.status.draftUnchanged": "{message} 您之前的草稿保持不变。",
    "ops.metrics.tokens": "{count} 个 token",
    "ops.metrics.inputOutput": "输入 {input}，输出 {output}",
    "ops.unknown": "未知",
    "ops.metrics.neurons": "{count} 个神经元",
    "ops.metrics.neuronsNotReported": "未报告神经元用量",
    "ops.metrics.pilotAttempts": "今天还剩 {count} 次试点尝试（UTC）",
    "ops.health.checking": "正在检查服务…",
    "ops.health.studioAvailable": "Studio 服务可用",
    "ops.health.studioStatusUnavailable": "Studio 服务状态不可用",
    "ops.health.cloudUnavailable": "云服务不可用",
    "ops.health.pilotReady": "试点已就绪 · v{version}",
    "ops.health.cloudSetupRequired": "需要云设置",
    "ops.model.defaultChecking": "默认 · 正在检查配置",
    "ops.model.defaultLabel": "默认 · {label}",
    "ops.model.defaultUnavailable": "默认 · 不可用",
    "editor.panelsAria": "编辑器面板",
    "editor.tab.design": "设计",
    "editor.tab.sections": "区块",
    "editor.tab.refine": "优化",
    "editor.undo": "撤销",
    "editor.redo": "重做",
    "editor.savingNote":
      "私有网站保存需要已验证的账户和可用的工作区。发布功能尚未开放。",
    "editor.draft.noDraftYet": "还没有草稿",
    "editor.draft.currentPreview": "当前草稿预览",
    "editor.draft.samplePreview": "示例预览 — 还没有草稿",
    "editor.live.notLive": "尚未上线",
    "editor.design.paletteHint":
      "调色板预设（只读预览）。主题编辑功能尚未开放。",
    "editor.design.palettePreviewOnly": "{name}（仅供预览）",
    "editor.sections.hint": "文档大纲（只读）。区块编辑功能尚未开放。",
    "editor.sections.noHeadings": "草稿中还没有找到标题。",
    "editor.refine.heading": "优化这个网站",
    "editor.refine.label": "描述一项更改",
    "editor.refine.placeholder": "描述对整个网站的更改…",
    "editor.refine.unsaved": "已编辑 — 优化尚未提交。",
    "editor.refine.button": "预览优化",
    "editor.refine.hint":
      "优化会创建一个候选版本供您先预览。在您应用之前，什么都不会改变。针对单个区块的优化功能尚未开放。",
    "editor.photos.addImage": "添加您的图片（嵌入）",
    "editor.photos.artworkLabel": "免费原创插图",
    "editor.photos.artworkMatch": "与我的想法匹配",
    "editor.photos.artwork.botanical": "植物类",
    "editor.photos.artwork.landscape": "风景类",
    "editor.photos.artwork.architecture": "建筑类",
    "editor.photos.artwork.abstract": "抽象类",
    "editor.photos.artwork.product": "产品类",
    "editor.photos.artwork.culinary": "美食类",
    "editor.photos.insertArtwork": "插入插图",
    "editor.photos.hint":
      "您在这里添加的照片和图片在编辑期间会留在此浏览器中：AI 优化时会改用占位符，结果中会把图片放回去。照片的描述会被发送，以便 AI 知道那里应该放什么。您自己粘贴到 HTML 中的图片（例如在 CSS 中）会按原样发送。导出或发布时，一切都会包含在内。文档上限：160,000 个字符。",
    "editor.toolbar.preview": "预览",
    "editor.toolbar.desktop": "桌面版",
    "editor.toolbar.mobile": "手机版",
    "editor.viewport.desktop": "正在查看桌面版预览",
    "editor.viewport.mobile": "正在查看手机版预览",
    "editor.preview.title": "网站预览",
    "editor.code.aria": "网站 HTML 源代码",
    "editor.code.discard": "放弃未提交的编辑",
    "editor.diagnostics.heading": "渲染诊断",
    "editor.preview.footer":
      "静态网站 · 支持嵌入图片和内联 CSS · 脚本和外部资源已禁用。",
    "editor.status.undoBlocked":
      "您有未提交的 HTML 编辑。请先点击编辑器外部提交，或放弃这些编辑，再撤销。",
    "editor.status.redoBlocked":
      "您有未提交的 HTML 编辑。请先点击编辑器外部提交，或放弃这些编辑，再重做。",
    "editor.status.restoredDraftRevision": "已恢复草稿修订版 {revision}。",
    "editor.status.uncommittedDiscarded": "未提交的编辑已放弃。草稿未作更改。",
    "editor.status.htmlIncomplete":
      "HTML 不是完整文档，因此草稿未作更改。您的文字已保留在编辑器中 — 请修正，或放弃未提交的编辑。",
    "editor.status.workspaceUnavailable": "私人工作区暂时不可用。",
    "workspace.create.name": "网站名称",
    "workspace.create.idea": "网站想法",
    "workspace.create.ideaPlaceholder": "描述您的网站",
    "workspace.create.retrySame": "重试同一次创建",
    "workspace.create.recoverUnsaved": "恢复未保存的编辑",
    "workspace.create.imageConsent": "在我私人的已保存网站中包含嵌入图片",
    "workspace.create.note.priorPending":
      "之前的创建尚未确认。请准确重新输入原来的网站名称和想法，然后选择“创建”以重试同一请求。",
    "workspace.create.note.notConfirmed":
      "创建未获确认。请明确重试同一请求，或查看您的网站。不会自动重试。",
    "workspace.create.note.priorUnconfirmed":
      "之前的创建尚未确认。请准确重新输入原来的网站名称和想法。",
    "workspace.create.note.storageBlocked":
      "由于恢复存储被阻止，无法创建。没有发送新的网站请求。",
    "workspace.create.note.notCreated": "网站未创建。请检查您的账户后重试。",
    "workspace.create.note.createdGenerate": "网站已创建。准备好后即可生成。",
    "workspace.create.note.createdOpen": "网站已创建。请从您的网站中打开它。",
    "shell.skipToMain": "跳到主要内容",
    "shell.metaDescription":
      "描述您的想法，Liveward 会帮助您创建一个可以编辑和保存的网站草稿。",
    "nav.openAccount": "账户设置",
    "workspace.note.unsavedEditsKept":
      "您未保存的编辑已保留。打开前，请先保存或明确放弃这些编辑。",
    "workspace.note.localRecoveryUnavailable":
      "本地恢复不可用。离开前请保存或下载。",
    "workspace.note.saveLimitReached": "已达到保存上限 — 有未保存的更改",
    "workspace.note.imageConsentNeeded":
      "要保存包含嵌入图片的此草稿，请选择“在我私人的已保存网站中包含嵌入图片”。",
    "workspace.note.deviceOnlyLinks":
      "此草稿仍保留在您的设备上。请移除仅限本设备的文件或 blob 链接，然后再次保存。",
    "workspace.note.backOnlineCheckSave":
      "已重新联网 — 再次保存前请检查保存状态。",
    "history.previewTitle": "预览已保存的网站",
    "create.signedInNote":
      "已登录 — 您的想法会保留在此标签页中；登录后返回时仍会保留。在您选择“创建网站”之前，不会创建任何内容。",
    "brief.countIncludingNotes": "（包括功能备注）",
    "brief.nearlyAtLimit": " — 快达到上限了",
    // Slice 21: Review & publish screen (publish-screen.mjs + host note).
    "publish.heading": "查看并发布",
    "publish.subhead": "{title} · 发布前先预览您的草稿。",
    "publish.untitled": "未命名网站",
    "publish.back": "返回编辑器",
    "publish.addressHeading": "网站地址",
    "publish.nameLabel": "网站名称",
    "publish.addressHelp":
      "请使用 3 到 63 个小写字母、数字和单个连字符，并以字母或数字开头和结尾。",
    "publish.openSite": "打开网站 ↗",
    "publish.copyLink": "复制链接",
    "publish.panelNote": "任何拿到此链接的人都可以打开您的网站。",
    "publish.draftHeading": "草稿与导出",
    "publish.saveDraft": "保存私人草稿",
    "publish.preview": "预览网站",
    "publish.exportHtml": "导出 HTML",
    "publish.unpublish": "取消发布",
    "publish.publishWebsite": "发布网站",
    "publish.updateWebsite": "更新网站",
    "publish.checkAgain": "再次检查",
    "publish.seePlans": "查看方案",
    "publish.previewTitle": "网站预览",
    "publish.savedPreview": "已保存版本预览",
    "publish.previewThis": "预览此版本",
    "publish.hostSaveFirst": "请先保存此网站，然后即可发布。",
    "publish.panel.published": "已发布",
    "publish.panel.websitePublished": "网站已发布",
    "publish.panel.websiteUpdated": "网站已更新",
    "publish.panel.updating": "已发布 · 更新进行中",
    "publish.status.couldntCheck": "无法检查",
    "publish.status.couldntConfirm": "无法确认",
    "publish.status.privateDraft": "私人草稿",
    "publish.status.publishing": "正在发布…",
    "publish.status.live": "已上线",
    "publish.status.liveUnpublished": "已上线 · 有未发布的更改",
    "publish.status.updating": "正在更新…",
    "publish.status.unpublishing": "正在取消发布…",
    "publish.status.unpublished": "已取消发布",
    "publish.status.removed": "已被 Liveward 移除",
    "publish.saved.unsavedChanges": "您有尚未保存的更改。",
    "publish.saved.draftSaved": "您的私人草稿已保存。",
    "publish.saved.nothingSaved": "尚未保存任何内容。",
    "publish.note.signInAgain": "请重新登录以继续。您的草稿已保存。",
    "publish.note.preparing": "正在准备您已保存的版本…",
    "publish.note.sending": "正在发送…",
    "publish.note.lostNotRecorded":
      "您的上一个请求没有送达我们，因此没有任何更改。您可以再次发送。",
    "publish.note.lostUnknown":
      "我们无法确认您的上一个请求，正在检查发生了什么。它不会执行两次。",
    "publish.note.failedCheck": "我们无法检查此网站的状态。没有任何更改。",
    "publish.note.waitUsual": " 这通常需要几分钟。您可以离开此页面。",
    "publish.note.waitSlow": " 这次比平时花的时间更长。",
    "publish.note.publishing": "我们正在发布您的网站并检查其地址。",
    "publish.note.updating":
      "您的网站会保持在线。在更新确认之前，访客可能会看到之前的版本。",
    "publish.note.removing": "在移除确认之前，您的网站可能仍可打开。",
    "publish.note.unconfirmed":
      "我们目前无法确认访客在此地址看到的内容。我们会继续检查。",
    "publish.note.unpublished": "您的网站已不再公开。您的私人草稿仍在这里。",
    "publish.note.takenDownSuffix": " 您仍可编辑和导出草稿。",
    "publish.note.saveBeforePublishing": "发布前请先保存草稿。",
    "publish.note.saveLatest": "保存最新更改以将其包含在内。",
    "publish.note.staysPrivate":
      "在您发布之前，您的网站会保持私密。其地址之后无法更改。",
    "publish.limit.none": "您的方案不包含已上线的网站。",
    "publish.limit.noneUpgrade": " 升级即可发布此网站。",
    "publish.limit.some":
      "您的方案包含 {count} 个已上线的网站。请取消发布另一个网站{upgrade}，以发布此网站。您的草稿已保存。",
    "publish.limit.upgradePart": "，或升级您的方案",
    "publish.limit.draftSaved": " 您的草稿已保存。",
    "publish.msg.invalid_address": "该名称不可用。请换一个试试。",
    "publish.msg.address_taken": "该名称已被占用。请换一个试试。",
    "publish.msg.invalid_document": "此版本无法发布，因为页面不完整或过大。",
    "publish.msg.unsupported_content":
      "此版本包含我们无法发布的内容。请编辑、保存后重试。",
    "publish.msg.review_changed": "自您查看后，此页面已更改。请再次查看。",
    "publish.msg.stale_version":
      "此网站已在其他地方被更改。我们已刷新此页面。请再次查看。",
    "publish.msg.revision_not_found":
      "我们找不到那个已保存的版本。请保存草稿后重试。",
    "publish.msg.not_published": "此网站尚未发布。",
    "publish.msg.publishing_full": "发布名额目前已满。您的草稿已保存。",
    "publish.msg.taken_down": "Liveward 已移除此网站，因此无法发布。",
    "publish.msg.account_closed": "此账户已关闭，因此无法发布。",
    "publish.msg.genericPreview": "我们无法准备您的预览。没有任何更改。",
    "publish.msg.genericChange": "我们无法完成该操作。没有任何更改。",
    "publish.msg.saveFailed": "我们无法保存您的草稿。您的更改仍在编辑器中。",
    "publish.ask.publish": "发布 {title}？",
    "publish.ask.update": "更新 {title}？",
    "publish.thisWebsite": "此网站",
    "publish.body.publish":
      "您的网站将在 {url} 公开。任何拿到链接的人都可以打开它。",
    "publish.body.update": "{url} 的访客将看到这个已保存的版本。",
    "publish.formWarningTitle": "此网站上的表单尚无法使用。",
    "publish.formWarningBody":
      " 访客会看到它处于关闭状态，无法向您发送任何内容。请添加另一种联系方式，例如电子邮箱或电话号码。",
    "publish.cantChangeAddress": "此地址之后无法更改。",
    "publish.ask.unpublish": "取消发布网站？",
    "publish.body.unpublish":
      "您的网站将不再公开。私人草稿仍可使用，此地址也会继续为您保留。",
    "publish.linkCopied": "链接已复制。",
    "publish.copySelected": "请复制已选中的地址。",
    "footer.privacy": "隐私政策",
    "common.close": "关闭",
    "common.cancel": "取消",
    "common.save": "保存",
    "common.tryAgain": "重试",
    "privacy.title": "账户隐私 — Liveward",
    "privacy.heading": "账户隐私",
    "privacy.intro": "本说明介绍 Liveward 的 Google 登录与账户信息。",
    "privacy.receiveHeading": "我们接收的信息",
    "privacy.receive1": "Google 会提供您的账户标识符，也可能提供个人资料信息。",
    "privacy.receive2":
      "个人资料信息可能包括您的电子邮件、姓名和电子邮件验证状态。",
    "privacy.receive3": "也可能包括头像链接、Workspace 域名和语言偏好。",
    "privacy.receive4":
      "我们使用这些信息来识别您的账户、显示您的个人资料并保护登录安全。",
    "privacy.receive5": "我们会记录您首次和最近一次公开登录的时间。",
    "privacy.receive6":
      "我们请求 OpenID、电子邮件和个人资料权限，不请求 Gmail、联系人或云端硬盘的访问权限。",
    "privacy.receive7": "在此版本中，我们不会使用您的电子邮件发送推广信息。",
    "privacy.securityHeading": "安全与保留",
    "privacy.security1":
      "我们使用 Google 进行身份验证，并使用 Cloudflare Turnstile 防范滥用。",
    "privacy.security2": "在您的账户处于活跃状态期间，我们会保留账户信息。",
    "privacy.security3": "安全记录会根据管理会话和防范滥用的需要予以保留。",
    "privacy.security4": "我们的清理目标是在 24 小时后清除过期的登录尝试。",
    "privacy.security5": "过期的公开会话目标是在七天后清理。",
    "privacy.security6": "安全与恢复要求可能会影响这些保留期限。",
    "privacy.requestsHeading": "账户与隐私请求",
    "privacy.requests1": "如需请求访问或更正您的账户信息，请联系我们。",
    "privacy.deletionHeading": "请求删除账户",
    "privacy.deletion1":
      "如需请求删除您的 Liveward 账户，请发送电子邮件至隐私联系人，主题为“Liveward account deletion request”。",
    "privacy.deletionLink": "发送删除账户的电子邮件请求",
    "privacy.deletion2":
      "打开此链接不会删除您的账户，也不会自动发送请求。我们会手动处理请求，并可能需要验证账户所有权。",
    "privacy.deletion3": "此版本不提供自助删除账户功能。",
    "privacy.deletion4":
      "已删除的数据可能暂时保留在备份中。我们会在回复您的请求时说明适用的保留与恢复限制。",
    "privacy.deletion5": "请勿通过电子邮件发送密码、验证码或账户访问令牌。",
    "privacy.returnSignIn": "返回登录",
    "palette.heading": "颜色调色板",
    "palette.openSavedHint":
      "如需编辑颜色，请先用上方的“保存”保存您的网站，再从“我的网站”打开它。调色板更改会先预览，然后再应用并保存。",
    "palette.gateOnHint":
      "可自由预览颜色 — 预览不会保存任何内容。应用颜色可将其保存为您网站的新版本。",
    "palette.dirtyApply": "请先保存或放弃您的区块编辑，然后再应用颜色。",
    "palette.token.bg": "背景颜色",
    "palette.token.surface": "区块底色",
    "palette.token.ink": "文字颜色",
    "palette.token.muted": "次要文字颜色",
    "palette.token.accent": "强调颜色",
    "palette.token.accentInk": "强调颜色上的文字",
    "palette.token.line": "线条颜色",
    "palette.action.apply": "应用颜色",
    "palette.action.reset": "重置颜色",
    "palette.action.undo": "撤销调色板更改",
    "palette.action.reloadLatest": "重新加载最新版本",
    "palette.action.checkSave": "检查保存状态",
    "palette.contrast.bodyBg": "页面背景上的正文文字",
    "palette.contrast.bodySurface": "区块背景上的正文文字",
    "palette.contrast.secondaryBg": "页面背景上的次要文字",
    "palette.contrast.buttonAccent": "强调颜色上的按钮文字",
    "palette.contrast.accentBg": "页面背景上的强调标题/链接",
    "palette.contrast.warning":
      "{label}可能难以阅读（{ratio}:1，目标为 {min}:1）。",
    "palette.preview.warningCount":
      "下方有 {count, plural, one {# 条对比度警告。} other {# 条对比度警告。}}",
    "palette.msg.loadFailed": "无法加载您已保存的网站。没有任何更改。",
    "palette.msg.unsupported": "此网站暂不支持编辑颜色。您的网站未作更改。",
    "palette.msg.saveFirst": "请先保存您的网站，然后再编辑其颜色。",
    "palette.msg.mayAlreadySaved":
      "颜色更改可能已经保存。编辑前请先检查保存状态。",
    "palette.msg.invalidColour":
      "该颜色尚无效。请使用十六进制颜色，例如 #2d463c。",
    "palette.msg.previewing": "正在预览颜色 — 您已保存的网站尚未更改。",
    "palette.msg.previewCancelled": "颜色预览已取消。您已保存的网站未作更改。",
    "palette.msg.appliedUnverified":
      "您的颜色已保存，但重新打开的网站无法准确验证。编辑前请重新加载最新版本进行检查。",
    "palette.msg.appliedSaved": "颜色已应用并保存。",
    "palette.msg.saving": "正在保存颜色…",
    "palette.msg.conflictNewer":
      "您的网站已有更新的版本。请重新加载它，然后再次应用您的颜色 — 没有任何内容被覆盖。",
    "palette.msg.unconfirmed":
      "我们无法确认那次保存。再次编辑颜色前请先检查保存状态。",
    "palette.msg.savingUnavailable":
      "保存功能暂时不可用。您的网站未作更改 — 请稍后再试。",
    "palette.msg.localOnly": "这些颜色仅保留在此设备上，未被保存。",
    "palette.msg.signInChanged": "您的登录状态已更改。编辑颜色前请重新登录。",
    "palette.msg.paletteSaveFailed": "该调色板无法保存。您的网站未作更改。",
    "palette.msg.alreadyColours": "这些已经是您网站的颜色。",
    "palette.msg.alreadyHasLatest": "您的网站已经有这些颜色。已加载最新版本。",
    "palette.msg.stillUnconfirmed":
      "仍无法确认那次保存。编辑颜色前请再次检查。",
    "nav.languageCurrent": "语言：{language}",
    "nav.accountActions": "账户操作",
    "account.settings": "账户设置",
    "account.privacyAndData": "隐私与数据",
    "account.manageGoogle":
      "通过 Google 管理您的姓名和电子邮箱。您的可用额度会显示在工作室中。",
    "account.signOutTitle": "要退出登录吗？",
    "account.signOutBody":
      "未保存的更改可能会丢失。保存的网站仍保留在您的账户中。退出登录前请先保存所有更改。",
    "account.checkingStatus": "正在检查账户状态…",
    "account.notConfirmed": "账户状态尚未确认。请等账户检查完成后再试。",
    "account.emailRow": "电子邮箱：{email}",
    "account.googleNotVerified": "{email}（未验证）",
    "quota.founderAccess":
      "创始人权限：没有个人生成或优化次数限制。今天还剩 {count} 次共享尝试",
    "quota.generationsLeft": "还剩 {count} 次生成",
    "quota.refinementsLeft": "还剩 {count} 次优化",
    "quota.noGenerationsLeft": "没有剩余的生成次数",
    "quota.noRefinementsLeft": "没有剩余的优化次数",
    "shell.loadingStudio": "正在加载工作室…",
    "shell.studioReloadHint": "如果工作室无法打开，请重新加载此页面。",
    "shell.reloadStudio": "重新加载工作室",
    "shell.needsJavaScript": "工作室需要 JavaScript 才能打开。",
    "quota.remainingToday": "今日剩余",
    "workspace.privateWebsiteActions": "私人网站操作",
    "editor.sections.addTitle": "添加版块",
    "editor.sections.addKind": "添加{label}",
    "editor.sections.kind.services": "服务",
    "editor.sections.kind.menu": "菜单",
    "editor.sections.kind.about": "关于我们",
    "editor.sections.kind.gallery": "图库",
    "editor.sections.kind.contact": "联系方式",
    "editor.sections.addHint":
      "先预览——在您点击“应用”之前不会保存任何内容。撤销可以移除已添加的版块。",
    "editor.sections.addChoose":
      "在下方选择版块类型。先预览——在您点击“应用”之前不会保存任何内容。",
    "editor.sections.addNeedsSaved":
      "添加版块适用于已保存的、用“创建”制作的网站。请先保存您的网站。",
    "editor.sections.addFinishCurrent":
      "请先完成或取消当前更改，然后再添加版块。",
    "editor.sections.addInvalidKind": "无法添加该类型的版块。",
    "editor.sections.addPreviewFailed":
      "预览无法加载。没有添加任何内容——请重试。",
    "editor.sections.addPreviewIncomplete":
      "预览返回的内容不完整。没有添加任何内容——请重试。",
    "editor.sections.addUnknownVersion":
      "我们不知道当前草稿的版本，因此添加已暂停。请先重新加载网站。",
    "editor.sections.addStartFailed":
      "无法在此设备上开始添加。您的预览仍在这里。",
    "editor.sections.addSignInCheck":
      "添加之前需要检查您的登录状态。没有发送任何内容——请重新登录，然后点击“应用”。",
    "photo.edit": "编辑照片",
    "photo.fold": "收起",
    "photo.expand": "展开",
    "editor.photos.chooseArtwork": "选择插图",
    "forms.repliesHeading": "表单回复",
    "forms.settings": "表单设置",
    "forms.closeSettings": "关闭表单设置",
    "forms.readReplies": "查看回复",
    "forms.takingReplies": "正在接收回复",
    "forms.offline": "已离线",
    "forms.stopped": "已停止",
    "forms.notPublished": "尚未发布",
    "forms.draftHasForm": "您的草稿包含一个表单。发布时请选择是否接收回复。",
    "forms.liveOff": "您已上线网站上的表单已关闭。",
    "forms.formOffline": "该表单已离线。",
    "forms.staysVisible": "您的表单仍会显示，但没有人可以提交。",
    "forms.staysOnWebsite": "您的表单仍保留在网站上，但没有人可以提交。",
    "forms.noRepliesYet": "尚无回复。",
    "forms.repliesAppearHere": "当有人提交您的表单时，回复会显示在这里。",
    "forms.onePerWebsite":
      "目前每个网站只能有一个可用的表单。其他表单将保持关闭。",
    "forms.onlyOneOn":
      "每个网站只能开启一个表单。其他表单发布时将处于关闭状态。",
    "forms.leaveOff": "保持关闭",
    "forms.turnOnIntro":
      "您的网站包含一个表单。开启后，访客在您发布网站时即可提交回复；您也可以保持关闭。您可以在 Liveward 中查看回复，回复最多保留 12 个月。",
    "forms.contactEmailNote":
      "任何访客都能看到这个邮箱。人们会用它来询问自己的回复或要求删除回复。我们绝不会为您自动填入登录邮箱。",
    "forms.checkingReplies": "正在检查您的回复…",
    "forms.repliesUnavailable": "回复暂不可用",
    "forms.newReplies": "{count} 条新回复",
    "forms.totalReplies": "共 {count} 条回复。",
  },
  "zh-Hant": {
    "app.title": "Liveward — 讓您的想法變為現實",
    "nav.create": "建立",
    "nav.inspiration": "靈感",
    "nav.editor": "編輯器",
    "nav.myWebsites": "我的網站",
    "nav.account": "帳戶",
    "nav.logIn": "登入",
    "nav.getStarted": "開始使用",
    "nav.signOut": "登出",
    "nav.language": "語言",
    "nav.publish": "發佈",
    "nav.publishUnavailable": "發佈功能尚未開放。",
    "nav.home": "Liveward 首頁",
    "nav.studio": "工作室",
    "nav.openProfile": "帳戶設定",
    "nav.profile": "帳戶設定",
    "hero.eyebrow": "從想法到上線",
    "hero.heading": "您想實現什麼想法？",
    "brief.label": "您的構想",
    "brief.placeholder":
      "一家麵包店的網站，包含菜單、營業時間和溫暖現代的設計…",
    "brief.clarify": "幫我理清想法",
    "brief.browseLibrary": "瀏覽功能庫 →",
    "brief.businessName": "商家名稱",
    "brief.optional": "選填",
    "create.button": "建立網站 ↑",
    "create.creating": "正在建立您的網站…",
    "templates.heading": "從範本開始",
    "templates.search": "搜尋範本",
    "quota.remaining": "今天還剩 {count} 次生成機會",
    "quota.reset": "將於 {time} 重置（UTC 午夜）。",
    "status.checking": "正在檢查…",
    "status.saved": "已儲存",
    "status.unsaved": "有未儲存的變更",
    "error.generic": "出了點問題。您的內容仍在這裡 — 請重試。",
    "hero.subhead": "描述您的構想，我們會幫您把它變成一款應用程式。",
    "create.cardLabel": "建立您的網站",
    "brief.count": "{count} / 4000 個字元",
    "brief.overLimit": " — 請將您的構想或備註縮短 {count} 個字元",
    "brief.addInspiration": "＋ 新增靈感 · {count}",
    "brief.optionalParen": "（選填）",
    "create.signInNote":
      "登入後即可建立 — 您的構想會保留在此分頁中；登入後返回時仍會保留。",
    "project.details": "專案詳情",
    "project.advanced": "進階設定",
    "project.advancedModel": "AI 模型",
    "project.advancedNote": "啟用生成功能後，這裡會顯示模型選項。",
    "templates.count": "{count} 個範本",
    "templates.hint":
      "不知道從哪裡開始？選擇一種商家類型，然後自訂可直接編輯的提示詞。",
    "templates.searchPlaceholder": "搜尋範本…",
    "templates.note":
      "全部 12 個範本都是可編輯的提示詞起點。原創插圖僅作設計靈感，並非生成的網站。範例商家均為虛構。",
    "quota.fallback":
      "您的免費額度為每天 2 次生成和 3 次精修。重置時間會在您建立時顯示。",
    "quota.checking": "正在檢查您的剩餘額度…",
    "quota.unavailable": "無法檢查您的剩餘額度。建立前會先確認。",
    "quota.allowance":
      "免費額度：今天還剩 {generations} / 2 次生成和 {refinements} / 3 次精修。",
    "quota.resetFallback": "於 UTC 午夜重置。",
    "quota.sharedOut":
      "今天的共享額度已用完。重置後您可以再次建立；您的構想會被保留。",
    "quota.exhausted": "重置後您可以再次建立；您的構想會被保留。",
    "inspiration.intro": "分析一個網站，或從功能庫中挑選版式。",
    "inspiration.sourceLabel": "靈感來源",
    "inspiration.analyzeTab": "分析網站",
    "inspiration.libraryTab": "功能庫",
    "inspiration.siteTitle": "從您喜歡的網站獲取靈感",
    "inspiration.siteIntro": "探索您喜歡的網站的版式與功能。",
    "inspiration.websiteUrl": "網站網址",
    "inspiration.traitLabel": "您想借鑑什麼？（選填）",
    "inspiration.traitPlaceholder": "例如：菜單版式、畫廊、字體排印…",
    "inspiration.rights": "我有權分析這個公開網站，以獲取設計靈感。",
    "inspiration.addWebsite": "新增網站",
    "inspiration.analyzeWebsite": "分析網站",
    "inspiration.analyzeHint": "您現在就可以新增網站；分析網站需要先登入。",
    "inspiration.yours": "您的靈感",
    "inspiration.use": "使用靈感",
    "inspiration.selectionsNote":
      "所選內容將指導一份網站草稿。您商家自身的內容仍是事實依據。",
    "inspiration.choiceCount": "已選取 {count} 個功能",
    "inspiration.noneSelected": "尚未選取任何功能",
    "library.title": "用功能庫來建立",
    "library.intro":
      "點按卡片可預覽其版式。最多選取 6 個功能，可搭配網站網址，也可不搭配。",
    "library.search": "搜尋功能",
    "library.searchPlaceholder": "搜尋功能（菜單、預訂、畫廊…）",
    "library.categories": "類別",
    "library.finePrint":
      "預訂使用您自己的連結或聯絡方式。聯絡表單和訂閱表單僅為版式，除非已連接服務。",
    "library.noteTitle": "功能備註",
    "library.noteIntro":
      "告訴 Liveward 您喜歡這個功能的什麼。這是您自己的指示，不是來源內容。",
    "library.notePlaceholder": "例如：更大的照片、更少的欄",
    "library.saveNote": "儲存備註",
    "library.previewLabel": "版式預覽 · 虛構咖啡館",
    "library.closePreview": "關閉預覽",
    "library.back": "返回",
    "library.addFeature": "新增功能",
    "library.removeFeature": "移除功能",
    "library.sixSelected": "已選 6 / 6",
    "library.found": "{count} 個功能",
    "library.selectedCount": "已選 {count} / 6",
    "library.selectedFullSuffix": "。移除一個後可再新增。",
    "feature.hero-media.title": "頂部大相片",
    "feature.hero-media.description": "以相片營造第一印象",
    "feature.hero-text.title": "標題主導的頂部區塊",
    "feature.hero-text.description": "醒目的訊息配清晰的行動按鈕",
    "feature.menu-list.title": "菜單或價目表",
    "feature.menu-list.description": "簡潔清單，項目與價格由您提供",
    "feature.menu-table.title": "表格形式的菜單價目",
    "feature.menu-table.description": "條理分明的項目與價格",
    "feature.menu-cards.title": "附相片與價格的菜單卡片",
    "feature.menu-cards.description": "以相片呈現的產品與價格",
    "feature.services-cards.title": "卡片形式的服務項目",
    "feature.services-cards.description": "用卡片概括各項服務",
    "feature.services-list.title": "服務清單",
    "feature.services-list.description": "一目了然的服務清單",
    "feature.gallery-grid.title": "相片畫廊：格線",
    "feature.gallery-grid.description": "整齊排列的圖片行列",
    "feature.gallery-masonry.title": "相片畫廊：大小不一的格線",
    "feature.gallery-masonry.description": "大小各異的相片",
    "feature.gallery-carousel.title": "相片畫廊：投影片放映",
    "feature.gallery-carousel.description": "依序瀏覽相片",
    "feature.reviews-quotes.title": "顧客評價",
    "feature.reviews-quotes.description": "您真實的顧客評價",
    "feature.reviews-carousel.title": "顧客評價投影片",
    "feature.reviews-carousel.description": "以投影片呈現您的真實評價",
    "feature.faq-accordion.title": "常見問題（FAQ），答案可展開",
    "feature.faq-accordion.description": "可展開的問題與答案",
    "feature.faq-list.title": "常見問題（FAQ）",
    "feature.faq-list.description": "直接可見的問題與答案",
    "feature.booking-embed.title": "線上預訂區塊",
    "feature.booking-embed.description": "原創預訂版式；使用您自己的預訂連結",
    "feature.booking-link.title": "立即預訂按鈕",
    "feature.booking-link.description": "連結到您自己的預訂或聯絡頁面",
    "feature.hours-map-map.title": "地圖與地點",
    "feature.hours-map-map.description": "您商家的地址與地點",
    "feature.hours-map-hours.title": "營業時間",
    "feature.hours-map-hours.description": "您自己的營業時間",
    "feature.contact-form-form.title": "聯絡表單",
    "feature.contact-form-form.description": "僅為版式，連接服務後才生效",
    "feature.newsletter-signup.title": "訂閱電子報",
    "feature.newsletter-signup.description": "僅為版式，連接服務後才生效",
    "library.category.all": "全部",
    "library.category.content": "內容",
    "library.category.media": "媒體",
    "library.category.trust": "信譽",
    "library.category.actions": "互動操作",
    "library.previewFullPrefix": "已選滿 6 個功能。移除一個後可再新增。",
    "library.previewSampleSuffix":
      "。僅為範例內容。您的網站將使用您自己的資料。",
    "library.descriptionFallback": "預訂版式",
    "library.select": "選取",
    "library.selected": "已選取",
    "library.previewLayout": "預覽版式",
    "library.selectFeature": "選取 {feature}",
    "library.addNote": "+ 新增備註",
    "library.editNote": "編輯備註 ✓",
    "library.addNoteFor": "為「{feature}」新增備註",
    "library.editNoteFor": "編輯「{feature}」的備註",
    "library.noMatching": "沒有符合的功能。請嘗試其他搜尋詞或類別。",
    "library.choiceEmptyWithSites":
      "選取要借鑑的功能，或保留該網站作為整體設計靈感。",
    "library.choiceEmptyNoSites":
      "從已分析的網站或 Liveward 的功能庫中選取功能。",
    "library.removeFrom": "從 {source} 中移除 {feature}",
    "library.removeSummary": "將 {feature} 移除",
    "library.detectedChoose": "從這個網站選取功能",
    "library.detectedNone": "未找到具體功能。請嘗試功能庫。",
    "library.browseLibrary": "瀏覽功能庫",
    "library.detectedTooClose":
      "您已選取該網站的許多部分，因此 Liveward 會採用不同的顏色、字體和區塊順序，讓您的網站保持獨特。請查看預覽。",
    "library.detectedPreview": "{feature} · 預覽版式",
    "inspiration.chipWillCheck": "建立前會進行檢查",
    "inspiration.chipReady": "已就緒",
    "inspiration.chipReadyPartial":
      "已就緒。此頁面非常大，因此只讀取了其部分結構。",
    "inspiration.chipReadyPage": "已就緒。此頁面很長，因此略過了中間的一部分。",
    "inspiration.chipReadyStyles": "已就緒。只讀取了其部分樣式。",
    "inspiration.chipReadyPageStyles":
      "已就緒。此長頁面的部分內容和部分樣式已被略過。",
    "inspiration.retry": "重試",
    "inspiration.retryAria": "重試檢查靈感網站 {url}",
    "inspiration.removeWebsiteAria": "移除靈感網站 {url}",
    "inspiration.failure.disabled": "靈感功能尚未開放。移除此連結後即可建立。",
    "inspiration.failure.reference_limit":
      "今天檢查網站的額度已用完。移除此連結即可立即建立，或在 UTC 午夜後重試。",
    "inspiration.failure.not_checked": "此連結在檢查後已變更。請重試或移除。",
    "inspiration.failure.permission_required":
      "請移除此連結並重新新增，以確認權限。",
    "inspiration.failure.sign_in_required": "請登入後重試。",
    "inspiration.failure.session_changed": "您的登入狀態已變更。請重試。",
    "inspiration.failure.access_blocked":
      "此網站阻擋自動讀取。請移除它或使用其他頁面。",
    "inspiration.failure.rate_limited":
      "此網站目前正在限制讀取。請稍後重試或移除它。",
    "inspiration.failure.page_not_found": "未找到頁面。請移除它並檢查地址。",
    "inspiration.failure.non_html":
      "此連結不是我們可以讀取的網頁。請移除它或使用其他頁面。",
    "inspiration.failure.page_too_large":
      "此頁面過大，無法讀取。請移除它或使用較小的頁面。",
    "inspiration.failure.invalid_reference":
      "此地址無法使用。請移除它並新增公開的 HTTPS 頁面。",
    "inspiration.failure.unsafe_dns":
      "此地址不是公開地址。請移除它或使用其他頁面。",
    "inspiration.failure.dns_not_found": "未找到網站。請移除它並檢查地址。",
    "inspiration.failure.dns_no_address": "未找到網站。請移除它並檢查地址。",
    "inspiration.failure.redirect_limit":
      "此連結重新導向次數過多。請移除它並新增最終地址。",
    "inspiration.failure.reference_timeout":
      "此網站回應時間過長。請重試或移除它。",
    "inspiration.failure.generic": "無法檢查此網站。請重試或移除它。",
    "inspiration.addTooMany": "您最多可以新增三個靈感網站。",
    "inspiration.addConfirmPermission": "請確認您有權將此參考用作靈感。",
    "inspiration.addEnterHttps": "請輸入公開的 HTTPS 網址。",
    "inspiration.addAlreadyAdded": "此網站已新增。",
    "inspiration.addUrlTooLong": "該網址太長。",
    "inspiration.addedToBrief": "靈感已新增到您的構想中。",
    "inspiration.addedSignedIn": "網站已新增到「您的靈感」。尚未對其進行分析。",
    "inspiration.addedSignedOut":
      "網站已新增到「您的靈感」，尚未分析。請選擇「使用靈感」，以便登入時保留它。",
    "clarify.title": "釐清您的構想",
    "clarify.intro":
      "選填：選擇一種商家類型，並描述訪客應該做什麼。只有當您選擇「加入構想」時，您的構想才會更改。",
    "clarify.goalLabel": "訪客應該做什麼？",
    "clarify.goalPlaceholder": "預約服務、瀏覽菜單…",
    "clarify.dismiss": "暫緩",
    "clarify.addToBrief": "加入構想",
    "clarify.tooLong": "您的構想太長了。請先縮短。",
    "clarify.added": "說明已加入您可編輯的構想中。",
    "starter.restaurants": "餐廳與咖啡館",
    "starter.design": "設計與作品集",
    "starter.localServices": "在地服務",
    "starter.beauty": "美容與健康",
    "starter.fitness": "健身與工作室",
    "starter.retail": "零售與精品店",
    "starter.florists": "鮮花店",
    "starter.professional": "專業服務",
    "starter.realEstate": "房地產",
    "starter.hotels": "飯店與接待服務",
    "starter.events": "活動與婚禮",
    "starter.education": "教育與輔導",
    "auth.title": "儲存您的成果",
    "auth.body":
      "在您登入之前，您的構想只會保留在此瀏覽器中。登入後即可儲存並重新開啟您的網站。",
    "auth.google": "使用 Google 繼續",
    "auth.notNow": "暫不",
    "auth.signedIn": "已登入。您的構想已保留 — 尚未建立任何內容。",
    "consent.title": "在我們建立您的網站之前",
    "consent.body":
      "建立時會將您的構想和所選功能備註傳送以生成網站。如果您取消，您的構想仍會保留在此頁面上。",
    "consent.reviewNotes": "查看功能備註",
    "consent.checkLabel": "我了解我的構想將被傳送以建立我的網站。",
    "consent.continue": "繼續",
    "replace.title": "取代您目前的構想？",
    "replace.body":
      "這會用所選範本的提示詞取代目前的構想。您的商家名稱和靈感會保留。",
    "replace.useTemplate": "使用範本",
    "replace.ideaKept": "您的構想已保留。",
    "footer.tagline": "在一處設計和編輯您的網站。",
    "footer.explore": "瀏覽探索",
    "footer.resources": "資源",
    "footer.createWebsite": "建立網站",
    "footer.templates": "範本",
    "footer.featureLibrary": "功能庫",
    "footer.privacyLink": "隱私",
    "footer.backToTop": "返回頂部 ↑",
    "progress.heading.creating": "正在建立您的網站",
    "progress.heading.checking": "正在確認您的網站狀態",
    "progress.heading.ready": "您的網站草稿已準備好",
    "progress.heading.handoffFailed": "您的草稿已準備好，但編輯器未能開啟",
    "progress.heading.unconfirmed": "我們無法確認這次生成",
    "progress.heading.chargedUnsaved": "您的草稿已生成，但未能儲存",
    "progress.heading.reloadGenerated": "您的網站已生成，但此頁面未收到結果",
    "progress.heading.failed": "未能生成",
    "progress.heading.cancelled": "生成已取消",
    "progress.body.pending":
      "正在建立您的網站…這可能需要一點時間。請保持此頁面開啟。",
    "progress.body.slow": "這比平常花的時間稍長。請保持此頁面開啟。",
    "progress.body.verySlow": "我們仍在等待結果。請保持此頁面開啟。",
    "progress.body.resumed":
      "您的網站建立期間，此頁面重新載入了。我們正在確認發生了什麼。您的構想已被保留 — 請先不要再次建立。",
    "progress.body.cancelled": "您的構想已被保留 — 您可以再次建立或編輯它。",
    "progress.body.opening": "正在編輯器中開啟…",
    "progress.body.handoffFailed":
      "您的網站已生成，並已計入今天的額度，但編輯器未能開啟。開啟編輯器不會再使用一次生成機會。",
    "progress.failure.limitPersonal":
      "您今天的免費生成次數已用完。您的構想已被保留。",
    "progress.failure.limitShared":
      "今天的共享免費額度已用完。您的構想已被保留。",
    "progress.failure.limitUnknown":
      "今天的免費生成次數已用完。您的構想已被保留。",
    "progress.failure.signIn":
      "請登入後建立您的網站。您的構想已被保留 — 這次沒有計入您的額度。",
    "progress.failure.busy":
      "另一個建立正在進行中。請等待它完成。您的構想已被保留。",
    "progress.failure.chargedUnsaved":
      "您的網站已生成，但無法儲存到編輯器中，且這次生成已計入您的額度。您的構想已被保留。再次嘗試會再使用一次生成機會。",
    "progress.failure.reloadGenerated":
      "結果到達前，此頁面失去了連線，因此我們無法從這裡判斷您的網站是否已儲存。再次嘗試前，請先查看「我的網站」。這次生成已計入您的額度。您的構想已被保留。再次嘗試會再使用一次生成機會。",
    "progress.failure.notSent":
      "建立您的網站，在開始前被中斷。這次沒有計入您的額度。您的構想已被保留。",
    "progress.failure.consent":
      "建立前請先確認。您的構想已被保留 — 這次沒有計入您的額度。",
    "progress.failure.editBrief":
      "請檢查您的構想後重試。這次沒有計入您的額度。",
    "progress.failure.counted":
      "未能生成，且這次生成已計入您的額度。您的構想已被保留。再次嘗試會再使用一次生成機會。",
    "progress.failure.notCounted":
      "未能生成。這次沒有計入您的額度。您的構想已被保留。",
    "progress.failure.unconfirmed":
      "我們無法確認這次是否已生成，它仍可能完成。您的構想已被保留 — 請先不要再次建立，以免再使用一次生成機會。請查看下方您的用量或「我的網站」：那裡出現新草稿就表示已生成。",
    "progress.action.cancel": "取消產生",
    "progress.action.cancelling": "正在取消…",
    "progress.action.backKeepsGoing": "返回 — 生成會繼續進行",
    "progress.action.backToIdea": "返回您的構想",
    "progress.action.signIn": "登入",
    "progress.action.waitForReset": "等待重置",
    "progress.action.wait": "請等待",
    "progress.action.checkUsage": "查看我的用量",
    "progress.action.checkMyWebsites": "查看「我的網站」",
    "progress.action.retryUsesAnother": "重試 — 會再使用一次生成機會",
    "progress.action.createAgainUsesAnother": "再次建立 — 會再使用一次生成機會",
    "progress.action.openEditor": "開啟編輯器",
    "progress.announce.ready": "您的網站草稿已在編輯器中準備好。",
    "progress.announce.handoffFailed":
      "您的草稿已準備好，但編輯器未能開啟。開啟編輯器不會再使用一次生成機會。",
    "progress.announce.cancelWaiting": "正在取消…等待確認。",
    "progress.announce.cancelledNotCounted":
      "生成已取消。這次沒有計入您的額度。您的構想已被保留。",
    "progress.announce.cancelledCounted":
      "生成已取消。這次生成已計入您的額度。您的構想已被保留。",
    "progress.announce.cancelledUnconfirmed":
      "生成已取消。我們無法確認它是否已計入您的額度。您的構想已被保留。",
    "progress.announce.cancelRefused":
      "這次生成無法取消，因此仍在建立您的網站。",
    "progress.announce.reconciled": "這次生成已確認。您可以再次建立。",
    "progress.announce.unconfirmedBlock":
      "我們無法確認這次是否已生成，它仍可能完成。請先不要再次建立，以免再使用一次生成機會。",
    "progress.announce.cantStart": "這次建立還無法開始。您的構想已被保留。",
    "progress.announce.myWebsites": "您的網站。您的構想保留在這裡。",
    "progress.announce.myWebsitesFailed":
      "「我的網站」無法開啟。您的構想保留在這裡。",
    "progress.check.stillUnconfirmed": "我們仍無法確認這次生成。",
    "progress.check.checkedJustNow":
      "剛剛已查看：{quota} 這仍無法確認這次嘗試 — 再次建立前，請先查看「我的網站」是否有新草稿。",
    "progress.check.usageUnavailable":
      "我們現在無法查看您的用量，因此這次生成仍未確認。再次建立前，請先查看「我的網站」是否有新草稿。",
    "progress.check.myWebsitesUnavailable":
      "這裡還無法使用「我的網站」，因此這次生成仍未確認。請先不要再次建立。",
    "templates.useAria": "使用{type}範本",
    "templates.selectedEdit": "已選取 · 編輯提示詞",
    "templates.selectedNotApplied": "已選取提示詞 · 範本尚未套用 — 點按可清除",
    "templates.noMatching": "沒有符合的範本。",
    "templates.clearSearch": "清除搜尋",
    "templates.shownCount": "顯示 {count} 個範本。",
    "templates.clearedAnnouncement":
      "範本選取已清除。您編輯後的提示詞已被保留，將按原文使用。",
    "templates.selectedAnnouncement":
      "已選取{type}範本。請編輯可直接使用的提示詞。",
    "templates.promptAddedAnnouncement":
      "已新增{type}起始提示詞。範本選取本身尚未被「建立」套用 — 建立前請清除它，或繼續編輯提示詞。",
    "templates.notAppliedCreateAnnouncement":
      "該起始範本尚未被「建立」套用，因此沒有傳送任何內容。點按已選範本可清除它，然後用您編輯後的提示詞建立。您的構想已被保留。",
    "starterNote.restaurants": "溫暖的編輯風格 · 菜單與地點",
    "starterNote.design": "簡約編輯風格 · 精選作品",
    "starterNote.localServices": "簡潔親切 · 服務諮詢",
    "starterNote.beauty": "柔和奢華 · 護理與預訂",
    "starterNote.fitness": "大膽現代 · 課程與時間表",
    "starterNote.retail": "以產品為主 · 精選系列",
    "starterNote.florists": "植物風格 · 花藝安排與諮詢",
    "starterNote.professional": "自信專業 · 專長與諮詢",
    "starterNote.realEstate": "建築風格 · 房源與諮詢",
    "starterNote.hotels": "沉浸式 · 客房與在地體驗",
    "starterNote.events": "浪漫編輯風格 · 活動與諮詢",
    "starterNote.education": "明亮易親近 · 課程與報名",
    "signin.title": "登入 — Liveward",
    "signin.heading": "歡迎使用 Liveward",
    "signin.headingBack": "歡迎回來",
    "signin.intro": "登入或建立帳戶，即可儲存您的成果並從上次停下的地方繼續。",
    "signin.checking": "正在檢查帳戶是否可用…",
    "signin.cancel": "取消登入",
    "signin.navLabel": "Studio 導覽",
    "signin.backToStudio": "回到 Studio",
    "signin.continueInStudio": "在 Studio 中繼續",
    "signin.otherTabHint":
      "如果您是在另一個分頁中開始的，未儲存的成果會保留在該分頁中。",
    "signin.privacySupport": "隱私與支援",
    "signin.status.ready": "可以登入了。",
    "signin.status.signedIn":
      "您已登入。可以繼續您的構想，或開啟已儲存的網站。",
    "signin.status.unavailable": "公開登入目前無法使用。",
    "signin.status.failed":
      "Google 登入未能完成。請先取消上一次嘗試，再重新嘗試。",
    "signin.status.completeCheck": "請完成安全檢查以繼續。",
    "signin.status.checkComplete": "安全檢查已完成。請使用 Google 繼續。",
    "signin.status.checkUnavailable":
      "安全檢查無法使用。請先取消，再重新嘗試。",
    "signin.status.checkExpired": "安全檢查已過期。請先取消，再重新嘗試。",
    "signin.status.couldNotStart": "登入未能開始。請先取消，再重新嘗試。",
    "signin.status.challengeUnavailable": "登入驗證無法使用。",
    "signin.status.serviceLoad": "安全檢查服務未能載入。",
    "signin.status.display": "安全檢查未能顯示。",
    "signin.status.cancelBeforeTrying": "請先取消，再重新嘗試。",
    "signin.status.cancelled": "登入已取消。請回到 Studio 或重新嘗試。",
    "signin.status.cancelUnconfirmed":
      "取消未能確認。請回到 Studio 並檢查您的帳戶狀態。",
    "account.yourAccount": "Google 帳戶",
    "account.privacyOpens": "隱私政策（在新分頁中開啟）",
    "account.deletionOpens": "申請刪除帳戶（在新分頁中開啟）",
    "account.googleOpens": "使用 Google 繼續（在新分頁中開啟）",
    "account.refresh": "重新整理帳戶狀態",
    "account.workspaceChecking": "正在檢查私人工作區…",
    "account.workspaceUnavailable": "私人工作區暫時無法使用。請稍後再試。",
    "account.workspaceUnavailableSeparate":
      "私人工作區暫時無法使用。登入功能可單獨使用。",
    "account.state.signedIn":
      "已使用 Google 登入。私人儲存需要可用的工作區。除非您發佈，否則您儲存的網站會保持私密。",
    "account.state.anonymous":
      "請在單獨的分頁中登入或建立帳戶。您目前的草稿會保留在這裡。",
    "account.state.unavailable": "帳戶狀態無法使用。請重新整理以再次檢查。",
    "account.state.signedOut": "已登出。儲存的網站仍保留在您的帳戶中。",
    "account.state.signOutUnconfirmed":
      "登出未能確認。請先重新整理帳戶狀態，再重新嘗試。",
    "account.googleVerified": "{email}（Google 已驗證）",
    "account.workspaceRow": "工作區：{value}",
    "account.languageRow": "語言：{value}",
    "dashboard.yourWebsites": "您的網站",
    "dashboard.subtitle": "從上次停下的地方繼續。",
    "dashboard.create": "建立網站",
    "dashboard.checkingAccount": "正在檢查您的帳戶…",
    "dashboard.checkingSaved": "正在檢查已儲存的網站…",
    "dashboard.signedOut": "已登出 — 登入後即可查看您的網站",
    "dashboard.choose": "選取一個網站開啟，或建立一個新網站。",
    "dashboard.chooseReopen": "選取一個網站重新開啟",
    "dashboard.searchLabel": "搜尋您的網站",
    "dashboard.listLabel": "您已儲存的網站",
    "dashboard.searchShown": "已顯示 {total} 個網站中的 {shown} 個",
    "dashboard.searchNoMatch": "沒有與您的搜尋相符的網站",
    "dashboard.searchCleared":
      "搜尋已清除。已顯示 {total} 個網站中的 {shown} 個",
    "dashboard.empty": "還沒有網站",
    "dashboard.untitled": "未命名網站",
    "dashboard.privateDraft": "私人草稿",
    "dashboard.noSavedDraft": "還沒有已儲存的草稿",
    "dashboard.openDraft": "開啟草稿",
    "dashboard.openWebsite": "開啟網站",
    "dashboard.openAria": "{action} — {name}",
    "dashboard.rename": "重新命名",
    "dashboard.delete": "刪除",
    "dashboard.saveName": "儲存名稱",
    "dashboard.confirmDelete": "確認刪除",
    "dashboard.renameAria": "重新命名 {name}",
    "dashboard.deleteAria": "刪除 {name}",
    "dashboard.confirmDeleteAria": "確認刪除 {name}",
    "dashboard.newNameAria": "{name} 的新名稱",
    "dashboard.listRefreshFailed":
      "未能重新整理您的網站 — 顯示的任何列表都是上次已知的，未經確認。請檢查您的帳戶並重試。",
    "dashboard.listMismatch":
      "存在更新的已儲存版本 — 此網站已在另一個分頁中更新。顯示的任何列表都是上次已知的，未經確認。請重新開啟更新的版本以繼續；這裡未儲存的編輯會保留，直到您明確捨棄它們。",
    "dashboard.retryLoading": "重新載入您的網站",
    "dashboard.reopenNewer": "重新開啟更新的已儲存版本",
    "dashboard.storageUnavailable":
      "這裡的瀏覽器儲存空間無法使用，因此草稿無法保存在此裝置上。只要此分頁保持開啟，儲存到您的帳戶仍然可用。",
    "dashboard.expirySoon": "您的登入即將過期 — 請立即儲存，以免遺失變更。",
    "dashboard.expired": "您的登入已過期 — 請重新登入以查看您的網站。",
    "dashboard.badge.saving": "正在儲存…",
    "dashboard.badge.conflict": "儲存衝突 — 請選取要保留的版本",
    "dashboard.badge.offline": "離線 — 變更尚未儲存",
    "dashboard.badge.error": "未能儲存 — 請重試",
    "dashboard.badge.quarantined": "已登出 — 變更未儲存",
    "dashboard.badge.unavailable": "儲存無法使用",
    "dashboard.action.renamedTo": "已重新命名為「{name}」。",
    "dashboard.action.deleteConfirm": "要刪除此網站嗎？此操作無法復原。",
    "dashboard.action.deleteConfirmUnsaved":
      "要刪除此網站嗎？它有未儲存的變更（{badge}），這些變更也會在此裝置上被捨棄。此操作無法復原。",
    "dashboard.action.createNewUnsaved":
      "您有未儲存的變更（{badge}）。開始建立新網站會在此裝置上捨棄這些變更。",
    "dashboard.action.saveInFlightDelete":
      "儲存仍在進行中。請等它完成後再刪除。",
    "dashboard.action.changedElsewhereDelete":
      "此網站已在其他地方變更。請先重新載入再刪除，以免刪除您尚未看到的更新版本。",
    "dashboard.action.mayChangedDelete":
      "此網站可能已在其他地方變更。請先重新載入列表再刪除，以免刪除您尚未看到的更新版本。",
    "dashboard.action.cantOpen": "此網站目前無法開啟。",
    "dashboard.action.saveCurrentFirst": "請先儲存目前網站，再開啟另一個網站",
    "dashboard.action.reopenFailed":
      "此網站未能自動重新開啟。請從「您的網站」中選取它。",
    "dashboard.action.unavailableYet": "該操作尚無法使用。",
    "dashboard.guard.emptyName": "請為此網站輸入名稱。",
    "dashboard.guard.nameTooLong": "該名稱太長（最多 80 個字元）。",
    "dashboard.guard.badCharacters": "該名稱包含無法使用的字元。",
    "dashboard.guard.unchanged": "這已經是目前名稱了。",
    "dashboard.guard.remoteNewer": "此網站已在其他地方變更。請先重新載入它。",
    "dashboard.guard.remoteOverflow":
      "此網站可能已在其他地方變更。請先重新載入列表。",
    "dashboard.guard.saveInFlight": "儲存仍在進行中。請先等它完成。",
    "dashboard.guard.notSignedIn": "已登出 — 請登入以繼續。",
    "dashboard.guard.couldntChange": "該變更未能完成。",
    "dashboard.guard.noLongerThere":
      "該網站已不存在 — 它可能已在另一個分頁中被刪除。",
    "dashboard.guard.changedReloadList":
      "此網站已在其他地方變更。請先重新載入列表。",
    "dashboard.guard.couldntRename": "未能重新命名 — 請重試。",
    "history.button": "歷史",
    "history.title": "修訂歷史",
    "history.savedVersion": "已儲存版本",
    "history.savedVersionCurrent": "已儲存版本（目前）",
    "history.savedVersionNumbered": "已儲存版本 {version}",
    "history.savedVersionNumberedCurrent": "已儲存版本 {version}（目前）",
    "history.revision": "修訂版 {revision}",
    "history.revisionCurrent": "修訂版 {revision}（目前）",
    "history.noEarlier": "沒有更早的修訂版",
    "history.noEarlierYet": "還沒有更早的修訂版。",
    "history.restoreRevision": "還原修訂版 {revision}",
    "history.previewVersion": "預覽此版本",
    "history.previewSavedVersion": "預覽已儲存版本",
    "history.restoreHeading": "還原已儲存版本",
    "history.restoreAsNewDraft": "還原為新草稿",
    "history.checkRestoreStatus": "檢查還原狀態",
    "history.confirmRestore": "確認還原",
    "history.confirmRestoreRevision": "確認還原修訂版 {revision}",
    "history.cancelRestore": "取消還原",
    "history.confirmCopy":
      "將修訂版 {source} 還原嗎？這會建立一個新的修訂版；修訂版 {head} 仍保留在歷史紀錄中，之後可以還原回來。",
    "history.previewConfirm":
      "將此版本還原為新的私人草稿嗎？您的已儲存歷史紀錄會保留。",
    "history.phase.loading": "正在開啟已儲存版本…",
    "history.phase.applying": "正在還原已儲存版本…",
    "history.phase.checking": "正在檢查還原狀態…",
    "history.note.versionSavedReopen": "版本已儲存。請重新開啟網站查看。",
    "history.note.previewUnavailable":
      "無法顯示此已儲存版本。您的草稿未作變更。",
    "history.flow.unavailable": "此已儲存版本無法使用。請重新開啟專案再試。",
    "history.flow.conflict": "存在更新的版本。請先重新開啟，再還原。",
    "history.flow.capacity": "您已達到已儲存版本數量上限。目前版本未作變更。",
    "history.flow.unknown": "無法確認還原結果。請先檢查還原狀態，再重試。",
    "history.flow.detached":
      "您的帳戶或網站已變更。請重新開啟網站，檢查其已儲存版本。",
    "history.flow.restored": "版本已還原為新的私人草稿。",
    "history.flow.pendingOperation":
      "有一項已儲存變更正在等待確認。請先重新開啟網站並檢查其狀態。",
    "history.flow.storageUnavailable":
      "還原無法使用，因為此瀏覽器無法記錄待處理的變更。您的已儲存版本未作變更。",
    "history.flow.unsupported": "此版本尚無法從 Studio 還原。",
    "history.blocked.saveFirst": "請先儲存您的變更，再還原更早的修訂版。",
    "history.blocked.alreadyCurrent": "這已經是目前的修訂版。",
    "history.blocked.changedSinceLoaded":
      "自歷史紀錄載入以來，此網站已變更 — 請先重新載入歷史紀錄。",
    "history.blocked.cantRestore":
      "此修訂版現在無法還原 — 請先重新載入歷史紀錄。",
    "history.outcome.unknownRetry": "還原結果未知 — 請先檢查歷史紀錄，再重試。",
    "history.outcome.didntFinish":
      "還原未完成 — 此網站已在其他地方變更。歷史紀錄已重新載入；請先檢查，再重試。",
    "history.outcome.unknownCheck": "還原結果未知 — 請檢查歷史紀錄。",
    "history.outcome.restoredAs": "已將修訂版 {source} 還原為新修訂版 {head}。",
    "history.local.uncommitted":
      "您有未提交的 HTML 編輯。請先點按編輯器外部提交，或放棄這些編輯，再還原修訂版。",
    "history.local.restoredAsDraft":
      "已將修訂版 {source} 還原為草稿修訂版 {draft}。",
    "conflict.noteCanonical":
      "存在更新的已儲存版本。您的編輯會保留，直到您明確放棄。",
    "conflict.prompt":
      "您編輯期間，此網站已在其他地方變更。您在這裡的變更尚未儲存。保留您的變更可將其儲存到更新版本之上；使用更新版本則會放棄您在這裡的變更。在您選取之前，不會覆寫任何內容。",
    "conflict.keepMine": "保留我的變更",
    "conflict.useNewerDiscard": "使用更新版本並放棄我的變更",
    "conflict.decideLater": "稍後決定",
    "conflict.reloadNewer": "重新載入更新版本",
    "conflict.remoteWhileEditing": "此網站於您編輯期間已在另一個分頁中更新。",
    "conflict.remoteReload":
      "此網站已在另一個分頁中更新。請重新載入以查看更新版本。",
    "conflict.remoteOther": "您的一個網站已在另一個分頁中更新。",
    "conflict.reopenedDiscarded":
      "已重新開啟更新的已儲存版本。您先前的本機編輯已放棄。",
    "conflict.usingNewerDiscarded": "正在使用更新版本。您在這裡的變更已放棄。",
    "conflict.newerReopenBeforeSaving": "存在更新版本 — 請先重新開啟再儲存",
    "conflict.newerReviewBeforeSaving": "存在更新版本。請先檢視，再儲存。",
    "capacity.note":
      "已達到儲存空間或版本歷史紀錄上限。您的最新變更未儲存在線上。先前儲存的任何版本均未變更。請匯出 HTML 以保留副本。",
    "capacity.exportHtml": "匯出 HTML",
    "workspace.publishNote": "發佈功能尚無法使用",
    "save.checkStatus": "檢查儲存狀態",
    "save.notSavedYet": "尚未儲存",
    "save.savedCopyUnavailable": "已儲存副本無法使用 — 您的編輯保留在這裡",
    "save.confirmed": "您的儲存已確認。",
    "save.didntReach": "該次儲存未送達您的帳戶。請使用「儲存」重試。",
    "save.cantConfirm": "我們仍無法確認該次儲存。請先再次檢查，再儲存。",
    "corrupt.heading": "無法開啟此草稿",
    "corrupt.hint":
      "您損壞的草稿會保留在記憶體中，直到您作出選擇——不會被悄悄捨棄。",
    "corrupt.restoreLastGood": "還原上一個完好的草稿",
    "corrupt.loadSample": "載入範例",
    "corrupt.startFresh": "重新開始",
    "corrupt.message":
      "問題：{reason} 請選擇如何還原——損壞的草稿會保留在記憶體中，直到您作出選擇。",
    "corrupt.reason.empty": "該文件為空",
    "corrupt.reason.overLimit": "該文件超過 160 KB 上限",
    "corrupt.reason.notComplete": "該文件不是完整的 HTML 文件",
    "corrupt.reason.couldNotRender": "無法呈現該草稿：{detail}",
    "corrupt.reason.importedInvalid": "匯入的檔案無效（{reason}）。",
    "corrupt.currentDraftUnchanged": "目前草稿未作變更。",
    "corrupt.status.noLastGood":
      "沒有可用的上一個完好草稿。請載入範例或重新開始。",
    "corrupt.status.restoredLastGood": "已還原上一個完好的草稿。",
    "corrupt.status.sampleLoaded": "範例已載入。",
    "corrupt.status.startedFresh": "已以空白文件重新開始。",
    "inspiration.toggleUnavailable": "靈感功能尚未開放",
    "inspiration.toggleUnavailableRemoveSaved":
      "靈感功能尚未開放 · 移除 {count} 個已儲存的連結",
    "inspiration.announce.checking": "正在檢查您的靈感網站…",
    "inspiration.announce.checkedReady": "靈感已檢查並準備就緒。",
    "inspiration.announce.removed": "靈感已移除。",
    "inspiration.announce.sessionChanged":
      "您的登入狀態已變更。建立前請再次檢查您的網站。",
    "inspiration.announce.couldntCheckOpen":
      "我們無法檢查靈感中的某個網站。請開啟靈感功能重試或移除它。",
    "inspiration.announce.checkedOpen":
      "網站已檢查。開啟靈感功能選擇要使用的內容。",
    "inspiration.announce.couldntCheckNoAllowance":
      "我們無法檢查某個靈感網站。沒有產生任何內容，也未使用額度。請重試或移除它，然後再建立。您的構想會被保留。",
    "inspiration.announce.changedWhileChecking":
      "您的靈感在檢查期間發生了變更。準備好後，請再次選擇「建立網站」。您的構想會被保留。",
    "quota.dashboard.frozen": "每日 2 次生成 + 3 次精修。每日重置。",
    "quota.dashboard.generationsAvailable":
      "生成：今天已使用 2 次中的 {used} 次，還剩 {remaining} 次。",
    "quota.dashboard.generationsExhausted":
      "生成：今天已使用 2 次中的 {used} 次。今天沒有剩餘的生成次數。",
    "quota.dashboard.refinementsAvailable":
      "精修：今天已使用 3 次中的 {used} 次，還剩 {remaining} 次。",
    "quota.dashboard.refinementsExhausted":
      "精修：今天已使用 3 次中的 {used} 次。今天沒有剩餘的精修次數。",
    "quota.dashboard.generationsUnknown": "生成：目前無法取得使用情況。",
    "quota.dashboard.refinementsUnknown": "精修：目前無法取得使用情況。",
    "quota.dashboard.sharedFull":
      "Liveward 今天的共享容量已滿。這與您自己的生成和精修次數無關。",
    "quota.dashboard.manualStill": "您仍可以編輯、儲存和重新開啟您的工作。",
    "quota.dashboard.generationsUsedAria": "今天已使用的生成次數",
    "quota.dashboard.refinementsUsedAria": "今天已使用的精修次數",
    "quota.dashboard.generationsValueText":
      "今天已使用 2 次生成中的 {used} 次，還剩 {remaining} 次",
    "quota.dashboard.refinementsValueText":
      "今天已使用 3 次精修中的 {used} 次，還剩 {remaining} 次",
    "workspace.availability.checking": "正在檢查私人工作區…",
    "workspace.availability.unavailable":
      "私人工作區暫時無法使用。請稍後再試。",
    "workspace.availability.signInSeparate":
      "私人工作區暫時無法使用。登入功能可單獨使用。",
    "workspace.storageUnavailable":
      "此處瀏覽器儲存空間無法使用，因此草稿無法儲存在此裝置上。在此分頁保持開啟期間，儲存到您的帳戶仍然有效。",
    "legacy.creation.initialHint": "先描述您的專案。強烈建議新增靈感網站。",
    "legacy.creation.describeFirst": "請先描述您的專案。",
    "legacy.creation.signInToGenerate":
      "登入後即可生成。請查看您的帳戶了解生成額度。",
    "legacy.creation.pilotTokenHint":
      "輸入創辦人試點權杖（右上角人物圖示）以生成或精修。",
    "legacy.creation.readyNoInspiration":
      "可以生成了。新增靈感可以影響設計和效果。",
    "legacy.creation.readyWithInspiration": "可以使用您所選的網站靈感生成了。",
    "legacy.creation.addAnother": "再新增一個（選填）",
    "legacy.creation.addRecommended": "新增靈感（建議）",
    "legacy.creation.referenceCount": "已新增 {count} / 3 個網站",
    "legacy.reference.analysisUnavailable": "網站分析暫時無法使用。",
    "legacy.reference.upToThree": "您最多可以新增三個網站。",
    "legacy.reference.confirmPermission": "請確認您有權使用所選網站。",
    "legacy.reference.enterLink": "請輸入另一個網站連結。",
    "legacy.reference.verifying":
      "正在驗證公開 DNS 並分析網站靈感…如果該網站阻擋一般請求，這可能需要長達半分鐘。",
    "legacy.reference.alreadyAdded": "此網站已新增。請嘗試其他連結。",
    "legacy.reference.measuring": "正在量測桌面與行動版參考版面…",
    "legacy.reference.addedPartial":
      "網站已新增，但只有部分來源證據。未量測瀏覽器版面。",
    "legacy.reference.addedLongPage":
      "網站已新增。這是一個長頁面，因此分析了頂部和底部，並略過了中間的一部分。",
    "legacy.reference.addedStylesSampled":
      "網站已新增。其部分樣式為抽樣讀取，並非完整讀取。",
    "legacy.reference.allThreeAdded": "三個網站均已新增。",
    "legacy.reference.addedEnterAnother":
      "網站已新增。輸入另一個連結可新增更多靈感。",
    "legacy.reference.failureUnchanged": "{message} 先前新增的網站保持不變。",
    "legacy.reference.removedCanAdd": "網站已移除。您可以再新增一個。",
    "legacy.reference.failedDismissed": "已忽略新增失敗的網站。",
    "legacy.reference.cleared": "靈感網站與素材庫選取已清除。",
    "legacy.reference.noneYet": "尚無靈感 — 新增一個網站，獲得更貼合的設計。",
    "legacy.reference.couldNotAdd": "無法新增 {source}：{message}",
    "legacy.photo.blocked":
      "變更相片前，請先提交或捨棄您的 HTML 編輯，或處理 AI 候選版本。",
    "legacy.photo.swap.already_used": "該相片已在頁面上。",
    "legacy.photo.swap.does_not_fit":
      "該相片無法放入 160,000 個字元的頁面上限內。",
    "legacy.photo.swap.invalid_image":
      "該圖片無法使用。請選擇 JPEG、PNG 或 WebP。",
    "legacy.photo.swap.not_allowed": "該相片不適用於此網站。",
    "legacy.photo.swap.no_photo": "該相片已不在頁面上。",
    "legacy.photo.swap.generic": "該相片變更未成功。",
    "legacy.photo.swapped": "相片已更換。發佈前請先檢查。",
    "legacy.photo.removed": "相片已移除。使用「復原」可將其還原。",
    "legacy.photo.describeFirst": "請先描述您的相片，以便螢幕閱讀器朗讀。",
    "legacy.photo.confirmRights": "請確認您有權使用上傳的相片。",
    "legacy.photo.ownReplaced":
      "您的相片已取代{slot}。編輯期間它只留在此瀏覽器中，AI 精修絕不會收到圖片本身（只收到其描述）。匯出或發佈時會包含它。使用「復原」可換回。",
    "legacy.photo.undone": "相片變更已復原。",
    "legacy.photo.slot.main": "主要相片",
    "legacy.photo.slot.product": "產品相片 {n}",
    "legacy.photo.slot.photo": "相片",
    "legacy.candidate.label": "候選版本 — 尚未套用。",
    "legacy.candidate.detail":
      "基於草稿修訂版 {revision}。在您套用之前，草稿保持不變。",
    "legacy.candidate.apply": "套用候選版本",
    "legacy.candidate.discard": "捨棄候選版本",
    "legacy.candidate.refine.describeChange": "請先描述您想要的變更。",
    "legacy.candidate.refine.generateFirst": "請先生成一個網站，然後再精修它。",
    "legacy.candidate.refine.unapplied":
      "您已有一個未套用的候選版本。再次精修前，請先套用或捨棄它。",
    "legacy.candidate.refine.pilotToken": "輸入創辦人試點權杖以進行精修。",
    "legacy.candidate.refine.switchedProjects":
      "結果在您切換專案後才到達，因此未套用。您的草稿與指令保持不變。",
    "legacy.candidate.refine.invalid":
      "精修結果無效（{reason}）。您的草稿與指令保持不變。",
    "legacy.candidate.refine.failureUnchanged":
      "{message} 您先前的草稿與指令保持不變。",
    "legacy.candidate.ready": "精修已可預覽。請套用或捨棄它。",
    "legacy.candidate.applied": "精修已套用 — 現在是草稿修訂版 {revision}。",
    "legacy.candidate.discarded":
      "候選版本已捨棄。草稿修訂版 {revision} 保持不變。",
    "legacy.candidate.error.accountChanged":
      "您的帳戶或編輯器已變更。請捨棄此候選版本並重新開啟。",
    "legacy.candidate.error.draftChanged":
      "自建立此候選版本以來草稿已變更（現在是修訂版 {revision}）。請捨棄它並重新精修。",
    "legacy.import.label": "匯入 HTML",
    "legacy.import.exceedsPilot": "HTML 檔案超過試點上限。",
    "legacy.import.imported": "HTML 已匯入。",
    "legacy.import.chooseArtwork": "請先選擇一幅插圖。",
    "legacy.import.artworkInserted":
      "原創插圖已插入頁面末尾附近。編輯 HTML 可調整位置。",
    "legacy.import.imageEmbedded":
      "圖片已壓縮並嵌入本機。編輯 HTML 可調整位置。",
    "legacy.import.completeDocumentFirst": "請先完成 HTML 文件。",
    "legacy.import.closingBodyTag": "請先新增結束 body 標籤。",
    "legacy.import.imageExceedsLimit":
      "圖片將超過 160 KB 文件上限。請先移除其他素材。",
    "legacy.import.chooseImageType": "請選擇 8 MB 以下的 JPEG、PNG 或 WebP。",
    "legacy.import.imageTooLarge":
      "該圖片太大，無法處理。請選擇 4000 萬像素以下的圖片。",
    "legacy.import.conversionFailed": "圖片轉換失敗。",
    "landing.announce.newWebsite": "新網站。從一個新構想開始。",
    "landing.announce.inspirationUnavailable":
      "靈感網站功能尚無法使用。請先移除下方已儲存的網站，然後再建立。您的構想已被保留。",
    "landing.announce.accountSettings": "帳戶操作。您的想法已保留。",
    "landing.announce.accountSettingsFailed":
      "帳戶設定無法開啟。您的構想已被保留。",
    "landing.announce.accountSettingsUnavailable":
      "這裡尚無法使用帳戶設定。您的構想已被保留。",
    "landing.announce.myWebsitesUnavailable":
      "這裡尚無法使用「我的網站」。您的構想已被保留。",
    "landing.announce.couldntCheckThis":
      "我們無法檢查這個網站。請重試或移除它。",
    "landing.announce.accountChanged":
      "您的帳戶已變更，因此沒有建立任何內容。先前的構想已被清除。",
    "landing.announce.accountCheckPending":
      "我們尚無法檢查您的帳戶，因此沒有傳送任何內容。您的構想已被保留。請稍後再建立。",
    "landing.announce.guestCreationOff":
      "請登入後建立 — 訪客建立功能已關閉。您的構想已被保留。",
    "landing.announce.finishInspiration":
      "請先完成新增靈感網站，或先移除下方網站，然後再建立。您的構想已被保留。",
    "landing.announce.shortenIdea": "建立前請縮短您的構想或功能備註。",
    "landing.announce.ideaChanged":
      "您的構想在傳送前發生了變更，因此沒有建立任何內容。請再次建立。",
    "landing.announce.generationNotWired":
      "此本機版本尚未接入生成。您的構想已被保留。",
    "landing.announce.didntGenerate": "這次沒有生成。您的構想已被保留。",
    "landing.announce.stagedKept":
      "已暫存的選擇保留在靈感功能中。使用靈感功能將其新增到您的構想中。",
    "landing.announce.inspirationAddedToIdea": "靈感已新增到您的構想中。",
    "rows.reference.primary": "主要網站：{source}",
    "rows.reference.additional": "其他網站：{source}",
    "rows.reference.readByBrowser":
      " · 使用 Cloudflare 瀏覽器讀取（該網站封鎖了一般請求或需要指令碼）",
    "rows.reference.partial": " · 僅有部分來源證據 — 頁面超過了分析上限",
    "rows.reference.layoutSampled": " · 已根據抽樣的樣式測量瀏覽器版面",
    "rows.reference.layoutMeasured": " · 已測量瀏覽器版面",
    "rows.reference.signalsOnly": " · 僅有來源訊號 — 未測量瀏覽器版面",
    "rows.reference.signalsReady": " · 來源訊號已就緒",
    "rows.reference.samplingFirstPageStyles":
      " · 部分來源詳情為抽樣 — 僅分析了頁面開頭部分和部分樣式",
    "rows.reference.samplingFirstPage":
      " · 部分來源詳情為抽樣 — 僅分析了頁面開頭部分",
    "rows.reference.samplingLongPageStyles":
      " · 部分來源詳情為抽樣 — 頁面較長，略過了中間的一部分和部分樣式",
    "rows.reference.samplingLongPage":
      " · 部分來源詳情為抽樣 — 頁面較長，略過了中間的一部分",
    "rows.reference.samplingStylesOnly": " · 部分來源詳情為抽樣 — 僅抽樣了樣式",
    "rows.reference.traitPlaceholder": "想借用什麼…",
    "rows.reference.traitAria": "想從 {source} 借用什麼",
    "rows.reference.failedTraitPlaceholder": "改為借用什麼（可選）",
    "rows.reference.failedTraitAria": "改為從 {source} 借用什麼",
    "rows.reference.noneDetected":
      "未在此網站上偵測到具體功能。它的整體外觀仍將引導您的設計。",
    "rows.reference.featuresLegend": "可借用的功能",
    "rows.reference.featuresNote":
      "這是自動偵測的，因此有些部分可能被遺漏或標註錯誤。勾選會新增或重塑區塊；您上方的備註引導整體外觀。勾選的功能是設計請求：請查看預覽，瞭解每個功能是如何建構的。表單在您連接之前僅為版面。",
    "rows.reference.remove": "移除網站",
    "rows.reference.removeAria": "移除靈感網站 {source}",
    "rows.reference.dismissAria": "暫緩處理新增失敗的靈感網站 {source}",
    "rows.photo.legend": "相片",
    "rows.photo.noPhoto": "不使用相片",
    "rows.photo.describeLabel": "描述您的相片（供螢幕閱讀器使用）",
    "rows.photo.describePlaceholder": "例如：我們的前台櫃檯",
    "rows.photo.useOwn": "使用我自己的相片",
    "rows.photo.useOwnAria": "為{slot}使用我自己的相片",
    "rows.photo.rightsLabel": "我擁有或有權使用我上傳的相片。",
    "rows.photo.undo": "復原上一次相片變更",
    "rows.curated.used":
      "示意圖庫相片：{titles}（CC0，已獲授權；並非該商家的實際產品或場所）。",
    "rows.curated.notIncluded": "未包含項目：{items}。",
    "rows.quality.counts":
      "{images} 項圖片調整 · {navigation} 項導覽調整 · {embeds} 個不受支援的嵌入內容 · {styles} 項資源調整",
    "rows.quality.reviewSuffix": " · 請檢查其餘不受支援的內容",
    "rows.quality.none": "未偵測到常見的不受支援資源。瀏覽器品質仍需檢查。",
    "rows.quality.stock": "示意圖庫相片：{titles}。",
    "rows.quality.notIncluded": "未包含的相片：{items}。",
    "ops.activity.panelAria": "即時活動",
    "ops.activity.title": "活動",
    "ops.activity.inProgress": "進行中",
    "ops.activity.complete": "完成",
    "ops.activity.failed": "失敗",
    "ops.activity.elapsed": "已用時 {seconds} 秒",
    "ops.activity.logLine": "已過 {seconds} 秒 · {message}",
    "ops.activity.requestSubmitted": "請求已提交。",
    "ops.activity.generatingTitle": "正在生成網站",
    "ops.activity.refiningTitle": "正在精修網站",
    "ops.activity.progressAria": "操作進行中",
    "ops.status.generating": "生成中…",
    "ops.status.refining": "精修中…",
    "ops.status.previewUpdated": "預覽已更新。請檢查您的網站。",
    "ops.status.candidateReady": "候選版本已準備好。請套用或捨棄它。",
    "ops.status.resultAfterSwitch": "結果在您切換專案後才到達，因此未套用。",
    "ops.status.generatedWith": "網站已使用 {model} 生成。",
    "ops.status.reviewBeforePublishing": "發佈前請先檢查。",
    "ops.status.shortfall":
      " 已使用 {total} 個靈感網站中的 {used} 個生成 — {listed}。",
    "ops.status.couldNotAnalyze": "無法分析 {source}：{message}",
    "ops.status.draftUnchanged": "{message} 您先前的草稿保持不變。",
    "ops.metrics.tokens": "{count} 個 token",
    "ops.metrics.inputOutput": "輸入 {input}，輸出 {output}",
    "ops.unknown": "不詳",
    "ops.metrics.neurons": "{count} 個神經元",
    "ops.metrics.neuronsNotReported": "未報告神經元用量",
    "ops.metrics.pilotAttempts": "今天還剩 {count} 次試點嘗試（UTC）",
    "ops.health.checking": "正在檢查服務…",
    "ops.health.studioAvailable": "Studio 服務可用",
    "ops.health.studioStatusUnavailable": "Studio 服務狀態無法使用",
    "ops.health.cloudUnavailable": "雲端服務無法使用",
    "ops.health.pilotReady": "試點已準備好 · v{version}",
    "ops.health.cloudSetupRequired": "需要雲端設定",
    "ops.model.defaultChecking": "預設 · 正在檢查設定",
    "ops.model.defaultLabel": "預設 · {label}",
    "ops.model.defaultUnavailable": "預設 · 無法使用",
    "editor.panelsAria": "編輯器面板",
    "editor.tab.design": "設計",
    "editor.tab.sections": "區塊",
    "editor.tab.refine": "精修",
    "editor.undo": "復原",
    "editor.redo": "重作",
    "editor.savingNote":
      "私有網站儲存需要已驗證的帳戶和可用的工作區。發佈功能尚未開放。",
    "editor.draft.noDraftYet": "尚未有草稿",
    "editor.draft.currentPreview": "目前草稿預覽",
    "editor.draft.samplePreview": "範例預覽 — 尚未有草稿",
    "editor.live.notLive": "尚未上線",
    "editor.design.paletteHint":
      "調色盤預設（唯讀預覽）。主題編輯功能尚未開放。",
    "editor.design.palettePreviewOnly": "{name}（僅供預覽）",
    "editor.sections.hint": "文件大綱（唯讀）。區塊編輯功能尚未開放。",
    "editor.sections.noHeadings": "草稿中尚未找到標題。",
    "editor.refine.heading": "精修這個網站",
    "editor.refine.label": "描述一項變更",
    "editor.refine.placeholder": "描述對整個網站的變更…",
    "editor.refine.unsaved": "已編輯 — 精修尚未提交。",
    "editor.refine.button": "預覽精修",
    "editor.refine.hint":
      "精修會建立一個候選版本供您先預覽。在您套用之前，什麼都不會改變。針對單一區塊的精修功能尚未開放。",
    "editor.photos.addImage": "新增您的圖片（嵌入）",
    "editor.photos.artworkLabel": "免費原創插圖",
    "editor.photos.artworkMatch": "與我的構想相符",
    "editor.photos.artwork.botanical": "植物類",
    "editor.photos.artwork.landscape": "風景類",
    "editor.photos.artwork.architecture": "建築類",
    "editor.photos.artwork.abstract": "抽象類",
    "editor.photos.artwork.product": "產品類",
    "editor.photos.artwork.culinary": "美食類",
    "editor.photos.insertArtwork": "插入插圖",
    "editor.photos.hint":
      "您在這裡新增的相片和圖片在編輯期間會留在此瀏覽器中：AI 精修時會改用預留位置，結果中會把圖片放回去。相片的描述會被傳送，以便 AI 知道那裡應該放什麼。您自己貼到 HTML 中的圖片（例如在 CSS 中）會按原樣傳送。匯出或發佈時，一切都會包含在內。文件上限：160,000 個字元。",
    "editor.toolbar.preview": "預覽",
    "editor.toolbar.desktop": "桌機版",
    "editor.toolbar.mobile": "手機版",
    "editor.viewport.desktop": "正在檢視桌機版預覽",
    "editor.viewport.mobile": "正在檢視手機版預覽",
    "editor.preview.title": "網站預覽",
    "editor.code.aria": "網站 HTML 原始碼",
    "editor.code.discard": "放棄未提交的編輯",
    "editor.diagnostics.heading": "呈現診斷",
    "editor.preview.footer":
      "靜態網站 · 支援嵌入圖片和內嵌 CSS · 指令碼和外部資源已停用。",
    "editor.status.undoBlocked":
      "您有未提交的 HTML 編輯。請先點按編輯器外部提交，或放棄這些編輯，再復原。",
    "editor.status.redoBlocked":
      "您有未提交的 HTML 編輯。請先點按編輯器外部提交，或放棄這些編輯，再重作。",
    "editor.status.restoredDraftRevision": "已還原草稿修訂版 {revision}。",
    "editor.status.uncommittedDiscarded": "未提交的編輯已放棄。草稿未作變更。",
    "editor.status.htmlIncomplete":
      "HTML 不是完整文件，因此草稿未作變更。您的文字已保留在編輯器中 — 請修正，或放棄未提交的編輯。",
    "editor.status.workspaceUnavailable": "私人工作區暫時無法使用。",
    "workspace.create.name": "網站名稱",
    "workspace.create.idea": "網站構想",
    "workspace.create.ideaPlaceholder": "描述您的網站",
    "workspace.create.retrySame": "重試同一次建立",
    "workspace.create.recoverUnsaved": "復原未儲存的編輯",
    "workspace.create.imageConsent": "在我私人的已儲存網站中包含嵌入圖片",
    "workspace.create.note.priorPending":
      "先前的建立尚未確認。請準確重新輸入原來的網站名稱和構想，然後選擇「建立」以重試同一請求。",
    "workspace.create.note.notConfirmed":
      "建立未獲確認。請明確重試同一請求，或查看您的網站。不會自動重試。",
    "workspace.create.note.priorUnconfirmed":
      "先前的建立尚未確認。請準確重新輸入原來的網站名稱和構想。",
    "workspace.create.note.storageBlocked":
      "由於復原儲存空間被封鎖，無法建立。沒有傳送新的網站請求。",
    "workspace.create.note.notCreated": "網站未建立。請檢查您的帳戶後重試。",
    "workspace.create.note.createdGenerate": "網站已建立。準備好後即可生成。",
    "workspace.create.note.createdOpen": "網站已建立。請從您的網站中開啟它。",
    "shell.skipToMain": "跳至主要內容",
    "shell.metaDescription":
      "描述您的構想，Liveward 會協助您建立一個可以編輯和儲存的網站草稿。",
    "nav.openAccount": "帳戶設定",
    "workspace.note.unsavedEditsKept":
      "您未儲存的編輯已保留。開啟前，請先儲存或明確捨棄這些編輯。",
    "workspace.note.localRecoveryUnavailable":
      "本機復原無法使用。離開前請儲存或下載。",
    "workspace.note.saveLimitReached": "已達儲存上限 — 有未儲存的變更",
    "workspace.note.imageConsentNeeded":
      "要儲存包含嵌入圖片的此草稿，請選擇「在我私人的已儲存網站中包含嵌入圖片」。",
    "workspace.note.deviceOnlyLinks":
      "此草稿仍保留在您的裝置上。請移除僅限本裝置的檔案或 blob 連結，然後再次儲存。",
    "workspace.note.backOnlineCheckSave":
      "已重新連線 — 再次儲存前請檢查儲存狀態。",
    "history.previewTitle": "預覽已儲存的網站",
    "create.signedInNote":
      "已登入 — 您的構想會保留在此分頁中；登入後返回時仍會保留。在您選擇「建立網站」之前，不會建立任何內容。",
    "brief.countIncludingNotes": "（包括功能備註）",
    "brief.nearlyAtLimit": " — 快達到上限了",
    // Slice 21: Review & publish screen (publish-screen.mjs + host note).
    "publish.heading": "檢視並發佈",
    "publish.subhead": "{title} · 發佈前先預覽您的草稿。",
    "publish.untitled": "未命名網站",
    "publish.back": "返回編輯器",
    "publish.addressHeading": "網站地址",
    "publish.nameLabel": "網站名稱",
    "publish.addressHelp":
      "請使用 3 到 63 個小寫字母、數字和單個連字號，並以字母或數字開頭和結尾。",
    "publish.openSite": "開啟網站 ↗",
    "publish.copyLink": "複製連結",
    "publish.panelNote": "任何取得此連結的人都可以開啟您的網站。",
    "publish.draftHeading": "草稿與匯出",
    "publish.saveDraft": "儲存私人草稿",
    "publish.preview": "預覽網站",
    "publish.exportHtml": "匯出 HTML",
    "publish.unpublish": "取消發佈",
    "publish.publishWebsite": "發佈網站",
    "publish.updateWebsite": "更新網站",
    "publish.checkAgain": "再次檢查",
    "publish.seePlans": "查看方案選項",
    "publish.previewTitle": "網站預覽",
    "publish.savedPreview": "已儲存版本預覽",
    "publish.previewThis": "預覽此版本",
    "publish.hostSaveFirst": "請先儲存此網站，然後即可發佈。",
    "publish.panel.published": "已發佈",
    "publish.panel.websitePublished": "網站已發佈",
    "publish.panel.websiteUpdated": "網站已更新",
    "publish.panel.updating": "已發佈 · 更新進行中",
    "publish.status.couldntCheck": "無法檢查",
    "publish.status.couldntConfirm": "無法確認",
    "publish.status.privateDraft": "私人草稿本",
    "publish.status.publishing": "正在發佈…",
    "publish.status.live": "已上線",
    "publish.status.liveUnpublished": "已上線 · 有未發佈的變更",
    "publish.status.updating": "更新中…",
    "publish.status.unpublishing": "正在取消發佈…",
    "publish.status.unpublished": "已取消發佈",
    "publish.status.removed": "已被 Liveward 下架",
    "publish.saved.unsavedChanges": "您有尚未儲存的變更。",
    "publish.saved.draftSaved": "您的私人草稿已儲存。",
    "publish.saved.nothingSaved": "尚未儲存任何內容。",
    "publish.note.signInAgain": "請重新登入以繼續。您的草稿已儲存。",
    "publish.note.preparing": "正在準備您已儲存的版本…",
    "publish.note.sending": "正在傳送…",
    "publish.note.lostNotRecorded":
      "您的上一個請求沒有送達我們，因此沒有任何變更。您可以再次傳送。",
    "publish.note.lostUnknown":
      "我們無法確認您的上一個請求，正在檢查發生了什麼。它不會執行兩次。",
    "publish.note.failedCheck": "我們無法檢查此網站的狀態。沒有任何變更。",
    "publish.note.waitUsual": " 這通常需要幾分鐘。您可以離開此頁面。",
    "publish.note.waitSlow": " 這次比平常花費的時間更長。",
    "publish.note.publishing": "我們正在發佈您的網站並檢查其地址。",
    "publish.note.updating":
      "您的網站會保持上線。在更新確認之前，訪客可能會看到先前的版本。",
    "publish.note.removing": "在下架確認之前，您的網站可能仍可開啟。",
    "publish.note.unconfirmed":
      "我們目前無法確認訪客在此地址看到的內容。我們會持續檢查。",
    "publish.note.unpublished": "您的網站已不再公開。您的私人草稿仍在這裡。",
    "publish.note.takenDownSuffix": " 您仍可編輯和匯出草稿。",
    "publish.note.saveBeforePublishing": "發佈前請先儲存草稿。",
    "publish.note.saveLatest": "儲存最新變更以將其包含在內。",
    "publish.note.staysPrivate":
      "在您發佈之前，您的網站會保持私人狀態。其地址之後無法變更。",
    "publish.limit.none": "您的方案不包含已上線的網站。",
    "publish.limit.noneUpgrade": " 升級即可發佈此網站。",
    "publish.limit.some":
      "您的方案包含 {count} 個已上線的網站。請取消發佈另一個網站{upgrade}，以發佈此網站。您的草稿已儲存。",
    "publish.limit.upgradePart": "，或升級您的方案",
    "publish.limit.draftSaved": " 您的草稿已儲存。",
    "publish.msg.invalid_address": "該名稱無法使用。請換一個試試。",
    "publish.msg.address_taken": "該名稱已被使用。請換一個試試。",
    "publish.msg.invalid_document": "此版本無法發佈，因為頁面不完整或過大。",
    "publish.msg.unsupported_content":
      "此版本包含我們無法發佈的內容。請編輯、儲存後再試。",
    "publish.msg.review_changed": "自您檢視後，此頁面已變更。請再次檢視。",
    "publish.msg.stale_version":
      "此網站已在其他地方被變更。我們已重新整理此頁面。請再次檢視。",
    "publish.msg.revision_not_found":
      "我們找不到那個已儲存的版本。請儲存草稿後再試。",
    "publish.msg.not_published": "此網站尚未發佈。",
    "publish.msg.publishing_full": "發佈名額目前已滿。您的草稿已儲存。",
    "publish.msg.taken_down": "Liveward 已下架此網站，因此無法發佈。",
    "publish.msg.account_closed": "此帳戶已關閉，因此無法發佈。",
    "publish.msg.genericPreview": "我們無法準備您的預覽。沒有任何變更。",
    "publish.msg.genericChange": "我們無法完成該操作。沒有任何變更。",
    "publish.msg.saveFailed": "我們無法儲存您的草稿。您的變更仍在編輯器中。",
    "publish.ask.publish": "發佈 {title}？",
    "publish.ask.update": "將 {title} 更新？",
    "publish.thisWebsite": "此網站",
    "publish.body.publish":
      "您的網站將在 {url} 公開。任何取得連結的人都可以開啟它。",
    "publish.body.update": "{url} 的訪客將看到這個已儲存的版本。",
    "publish.formWarningTitle": "此網站上的表單尚無法使用。",
    "publish.formWarningBody":
      " 訪客會看到它處於關閉狀態，無法向您傳送任何內容。請新增另一種聯絡方式，例如電子郵件或電話號碼。",
    "publish.cantChangeAddress": "此地址之後無法變更。",
    "publish.ask.unpublish": "取消發佈網站？",
    "publish.body.unpublish":
      "您的網站將不再公開。私人草稿仍可使用，此地址也會繼續為您保留。",
    "publish.linkCopied": "連結已複製。",
    "publish.copySelected": "請複製已選取的地址。",
    "footer.privacy": "隱私政策",
    "common.close": "關閉",
    "common.cancel": "取消",
    "common.save": "儲存",
    "common.tryAgain": "重試",
    "privacy.title": "帳戶私隱 — Liveward",
    "privacy.heading": "帳戶私隱",
    "privacy.intro": "本說明介紹 Liveward 的 Google 登入與帳戶資訊。",
    "privacy.receiveHeading": "我們接收的資訊",
    "privacy.receive1": "Google 會提供您的帳戶識別碼，也可能提供個人資料資訊。",
    "privacy.receive2": "個人資料資訊可能包括您的電郵、姓名和電郵驗證狀態。",
    "privacy.receive3": "也可能包括頭像連結、Workspace 網域和語言偏好。",
    "privacy.receive4":
      "我們使用這些資訊來識別您的帳戶、顯示您的個人資料並保護登入安全。",
    "privacy.receive5": "我們會記錄您首次和最近一次公開登入的時間。",
    "privacy.receive6":
      "我們請求 OpenID、電郵和個人資料權限，不請求 Gmail、聯絡人或雲端硬碟的存取權限。",
    "privacy.receive7": "在此版本中，我們不會使用您的電郵傳送推廣訊息。",
    "privacy.securityHeading": "安全與保留",
    "privacy.security1":
      "我們使用 Google 進行身份驗證，並使用 Cloudflare Turnstile 防範濫用。",
    "privacy.security2": "在您的帳戶處於使用狀態期間，我們會保留帳戶資訊。",
    "privacy.security3": "安全記錄會按管理工作階段和防範濫用的需要予以保留。",
    "privacy.security4": "我們的清理目標是在 24 小時後清除過期的登入嘗試。",
    "privacy.security5": "過期的公開工作階段目標是在七天後清理。",
    "privacy.security6": "安全與復原要求可能會影響這些保留期限。",
    "privacy.requestsHeading": "帳戶與私隱請求",
    "privacy.requests1": "如需請求存取或更正您的帳戶資訊，請聯絡我們。",
    "privacy.deletionHeading": "請求刪除帳戶",
    "privacy.deletion1":
      "如需請求刪除您的 Liveward 帳戶，請傳送電郵至私隱聯絡人，主旨為「Liveward account deletion request」。",
    "privacy.deletionLink": "傳送刪除帳戶的電郵請求",
    "privacy.deletion2":
      "開啟此連結不會刪除您的帳戶，也不會自動傳送請求。我們會人手處理請求，並可能需要驗證帳戶擁有權。",
    "privacy.deletion3": "此版本不提供自助刪除帳戶功能。",
    "privacy.deletion4":
      "已刪除的資料可能暫時保留在備份中。我們會在回覆您的請求時說明適用的保留與復原限制。",
    "privacy.deletion5": "請勿透過電郵傳送密碼、驗證碼或帳戶存取權杖。",
    "privacy.returnSignIn": "返回登入",
    "palette.heading": "顏色調色盤",
    "palette.openSavedHint":
      "如需編輯顏色，請先用上方的「儲存」儲存您的網站，再從「我的網站」開啟它。調色盤變更會先預覽，然後再套用並儲存。",
    "palette.gateOnHint":
      "可自由預覽顏色 — 預覽不會儲存任何內容。套用顏色可將其儲存為您網站的新版本。",
    "palette.dirtyApply": "請先儲存或捨棄您的區塊編輯，然後再套用顏色。",
    "palette.token.bg": "背景顏色",
    "palette.token.surface": "區塊底色",
    "palette.token.ink": "文字顏色",
    "palette.token.muted": "次要文字顏色",
    "palette.token.accent": "強調顏色",
    "palette.token.accentInk": "強調顏色上的文字",
    "palette.token.line": "線條顏色",
    "palette.action.apply": "套用顏色",
    "palette.action.reset": "重設顏色",
    "palette.action.undo": "復原調色盤變更",
    "palette.action.reloadLatest": "重新載入最新版本",
    "palette.action.checkSave": "檢查儲存狀態",
    "palette.contrast.bodyBg": "頁面背景上的內文文字",
    "palette.contrast.bodySurface": "區塊背景上的內文文字",
    "palette.contrast.secondaryBg": "頁面背景上的次要文字",
    "palette.contrast.buttonAccent": "強調顏色上的按鈕文字",
    "palette.contrast.accentBg": "頁面背景上的強調標題/連結",
    "palette.contrast.warning":
      "{label}可能難以閱讀（{ratio}:1，目標為 {min}:1）。",
    "palette.preview.warningCount":
      "下方有 {count, plural, one {# 條對比度警告。} other {# 條對比度警告。}}",
    "palette.msg.loadFailed": "無法載入您已儲存的網站。沒有任何變更。",
    "palette.msg.unsupported": "此網站暫不支援編輯顏色。您的網站未作變更。",
    "palette.msg.saveFirst": "請先儲存您的網站，然後再編輯其顏色。",
    "palette.msg.mayAlreadySaved":
      "顏色變更可能已經儲存。編輯前請先檢查儲存狀態。",
    "palette.msg.invalidColour":
      "該顏色尚無效。請使用十六進位顏色，例如 #2d463c。",
    "palette.msg.previewing": "正在預覽顏色 — 您已儲存的網站尚未變更。",
    "palette.msg.previewCancelled": "顏色預覽已取消。您已儲存的網站未作變更。",
    "palette.msg.appliedUnverified":
      "您的顏色已儲存，但重新開啟的網站無法準確驗證。編輯前請重新載入最新版本進行檢查。",
    "palette.msg.appliedSaved": "顏色已套用並儲存。",
    "palette.msg.saving": "正在儲存顏色…",
    "palette.msg.conflictNewer":
      "您的網站已有更新的版本。請重新載入它，然後再次套用您的顏色 — 沒有任何內容被覆寫。",
    "palette.msg.unconfirmed":
      "我們無法確認那次儲存。再次編輯顏色前請先檢查儲存狀態。",
    "palette.msg.savingUnavailable":
      "儲存功能暫時無法使用。您的網站未作變更 — 請稍後再試。",
    "palette.msg.localOnly": "這些顏色僅保留在此裝置上，未被儲存。",
    "palette.msg.signInChanged": "您的登入狀態已變更。編輯顏色前請重新登入。",
    "palette.msg.paletteSaveFailed": "該調色盤無法儲存。您的網站未作變更。",
    "palette.msg.alreadyColours": "這些已經是您網站的顏色。",
    "palette.msg.alreadyHasLatest": "您的網站已經有這些顏色。已載入最新版本。",
    "palette.msg.stillUnconfirmed":
      "仍無法確認那次儲存。編輯顏色前請再次檢查。",
    "nav.languageCurrent": "語言：{language}",
    "nav.accountActions": "帳戶操作",
    "account.settings": "帳戶設定",
    "account.privacyAndData": "私隱與資料",
    "account.manageGoogle":
      "透過 Google 管理您的姓名和電郵。您的可用額度會顯示在工作室中。",
    "account.signOutTitle": "要登出嗎？",
    "account.signOutBody":
      "未儲存的更改可能會遺失。儲存的網站仍保留在您的帳戶中。登出前請先儲存所有更改。",
    "account.checkingStatus": "正在檢查帳戶狀態…",
    "account.notConfirmed": "帳戶狀態尚未確認。請等帳戶檢查完成後再試。",
    "account.emailRow": "電郵：{email}",
    "account.googleNotVerified": "{email}（未驗證）",
    "quota.founderAccess":
      "創辦人權限：沒有個人生成或優化次數限制。今天還剩 {count} 次共享嘗試",
    "quota.generationsLeft": "還剩 {count} 次生成",
    "quota.refinementsLeft": "還剩 {count} 次優化",
    "quota.noGenerationsLeft": "沒有剩餘的生成次數",
    "quota.noRefinementsLeft": "沒有剩餘的優化次數",
    "shell.loadingStudio": "正在載入工作室…",
    "shell.studioReloadHint": "如果工作室無法開啟，請重新載入此頁面。",
    "shell.reloadStudio": "重新載入工作室",
    "shell.needsJavaScript": "工作室需要 JavaScript 才能開啟。",
    "quota.remainingToday": "今日剩餘",
    "workspace.privateWebsiteActions": "私人網站操作",
    "editor.sections.addTitle": "新增區塊",
    "editor.sections.addKind": "新增{label}",
    "editor.sections.kind.services": "服務",
    "editor.sections.kind.menu": "菜單",
    "editor.sections.kind.about": "關於我們",
    "editor.sections.kind.gallery": "圖庫",
    "editor.sections.kind.contact": "聯絡方式",
    "editor.sections.addHint":
      "先預覽——在您點選「套用」之前不會儲存任何內容。復原可以移除已新增的區塊。",
    "editor.sections.addChoose":
      "在下方選擇區塊類型。先預覽——在您點選「套用」之前不會儲存任何內容。",
    "editor.sections.addNeedsSaved":
      "新增區塊適用於已儲存的、用「建立」製作的網站。請先儲存您的網站。",
    "editor.sections.addFinishCurrent":
      "請先完成或取消目前的變更，然後再新增區塊。",
    "editor.sections.addInvalidKind": "無法新增該類型的區塊。",
    "editor.sections.addPreviewFailed":
      "預覽無法載入。沒有新增任何內容——請重試。",
    "editor.sections.addPreviewIncomplete":
      "預覽傳回的內容不完整。沒有新增任何內容——請重試。",
    "editor.sections.addUnknownVersion":
      "我們不知道目前草稿的版本，因此新增已暫停。請先重新載入網站。",
    "editor.sections.addStartFailed":
      "無法在此裝置上開始新增。您的預覽仍在這裡。",
    "editor.sections.addSignInCheck":
      "新增之前需要檢查您的登入狀態。沒有傳送任何內容——請重新登入，然後點選「套用」。",
    "photo.edit": "編輯照片",
    "photo.fold": "收起面板",
    "photo.expand": "展開",
    "editor.photos.chooseArtwork": "選擇插圖",
    "forms.repliesHeading": "表單回覆",
    "forms.settings": "表單設定",
    "forms.closeSettings": "關閉表單設定",
    "forms.readReplies": "查看回覆",
    "forms.takingReplies": "正在接收回覆",
    "forms.offline": "已離線",
    "forms.stopped": "已停止接收",
    "forms.notPublished": "尚未發佈",
    "forms.draftHasForm": "您的草稿包含一個表單。發佈時請選擇是否接收回覆。",
    "forms.liveOff": "您已上線網站上的表單已關閉。",
    "forms.formOffline": "該表單已離線。",
    "forms.staysVisible": "您的表單仍會顯示，但沒有人可以提交。",
    "forms.staysOnWebsite": "您的表單仍保留在網站上，但沒有人可以提交。",
    "forms.noRepliesYet": "尚無回覆。",
    "forms.repliesAppearHere": "當有人提交您的表單時，回覆會顯示在這裡。",
    "forms.onePerWebsite":
      "目前每個網站只能有一個可用的表單。其他表單將保持關閉。",
    "forms.onlyOneOn":
      "每個網站只能開啟一個表單。其他表單發佈時將處於關閉狀態。",
    "forms.leaveOff": "保持關閉",
    "forms.turnOnIntro":
      "您的網站包含一個表單。開啟後，訪客在您發佈網站時即可提交回覆；您也可以保持關閉。您可以在 Liveward 中查看回覆，回覆最多保留 12 個月。",
    "forms.contactEmailNote":
      "任何訪客都能看到這個電郵。大家會用它來詢問自己的回覆或要求刪除回覆。我們絕不會為您自動填入登入電郵。",
    "forms.checkingReplies": "正在檢查您的回覆…",
    "forms.repliesUnavailable": "回覆暫時無法使用",
    "forms.newReplies": "{count} 則新回覆",
    "forms.totalReplies": "共 {count} 則回覆。",
  },
};

export function normalizeLocale(tag) {
  if (!tag || typeof tag !== "string") return null;
  const t = tag.trim().replace(/_/g, "-").toLowerCase();
  if (t === "en" || t.startsWith("en-")) return "en";
  if (
    t === "zh-hans" ||
    t.startsWith("zh-hans-") ||
    t === "zh-cn" ||
    t === "zh-sg"
  )
    return "zh-Hans";
  if (
    t === "zh-hant" ||
    t.startsWith("zh-hant-") ||
    t === "zh-tw" ||
    t === "zh-hk" ||
    t === "zh-mo"
  )
    return "zh-Hant";
  if (t === "zh") return "zh-Hans"; // bare zh: most common written form; explicit choice always wins
  return null;
}

// Explicit preference > stored preference > browser suggestion > English.
export function resolveLocale({
  explicit = null,
  stored = null,
  browserLanguages = [],
} = {}) {
  return (
    normalizeLocale(explicit) ||
    normalizeLocale(stored) ||
    browserLanguages.map(normalizeLocale).find(Boolean) ||
    "en"
  );
}

const PLURAL_RE = /\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/;
export function translate(locale, key, params = {}) {
  const loc = normalizeLocale(locale) || "en";
  let msg = MESSAGES[loc]?.[key] ?? MESSAGES.en[key];
  if (msg == null) return key; // visible, never blank; missing-key test guards shipping
  msg = msg.replace(PLURAL_RE, (_, name, one, other) => {
    const n = Number(params[name] ?? 0);
    const form = new Intl.PluralRules(loc).select(n) === "one" ? one : other;
    return form.replace(/#/g, new Intl.NumberFormat(loc).format(n));
  });
  // Plain-text interpolation only; callers assign via textContent, so a
  // parameter can never become markup.
  return msg.replace(/\{(\w+)\}/g, (_, name) =>
    name in params ? String(params[name]) : `{${name}}`,
  );
}

export function formatDateTime(locale, date) {
  return new Intl.DateTimeFormat(normalizeLocale(locale) || "en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function missingKeys() {
  const base = Object.keys(MESSAGES.en);
  return Object.fromEntries(
    SUPPORTED_LOCALES.map((l) => [l, base.filter((k) => !(k in MESSAGES[l]))]),
  );
}

// Applies translations to [data-i18n] / [data-i18n-attr="attr:key"] nodes.
// textContent/setAttribute only — user content in inputs is untouched.
export function applyLocale(root, locale) {
  const loc = normalizeLocale(locale) || "en";
  root.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = translate(loc, el.getAttribute("data-i18n"));
  });
  root.querySelectorAll("[data-i18n-attr]").forEach((el) => {
    for (const pair of el.getAttribute("data-i18n-attr").split(";")) {
      const [attr, key] = pair.split(":").map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, translate(loc, key));
    }
  });
  const doc = root.ownerDocument || root;
  if (doc.documentElement) doc.documentElement.lang = loc;
  if (doc.title !== undefined && MESSAGES[loc]["app.title"])
    doc.title = MESSAGES[loc]["app.title"];
  return loc;
}

// Header language selector: native <select> (keyboard/touch/AT for free),
// native-script option labels, 44px target, persists preference only.
export function mountLanguageSelector(
  host,
  { locale, storage, onChange } = {},
) {
  const doc = host.ownerDocument;
  const label = doc.createElement("label");
  label.className = "lw-locale-label";
  const span = doc.createElement("span");
  span.setAttribute("data-i18n", "nav.language");
  const select = doc.createElement("select");
  select.className = "lw-locale-select";
  select.style.minHeight = "44px";
  for (const loc of SUPPORTED_LOCALES) {
    const opt = doc.createElement("option");
    opt.value = loc;
    opt.textContent = LOCALE_LABELS[loc];
    opt.lang = loc;
    select.append(opt);
  }
  select.value = normalizeLocale(locale) || "en";
  select.addEventListener("change", () => {
    const next = normalizeLocale(select.value) || "en";
    try {
      storage?.setItem(PREF_KEY, next);
    } catch {
      /* private mode: session-only */
    }
    onChange?.(next);
  });
  label.append(span, select);
  host.append(label);
  return { select, label };
}
