// Photo byte-budget seam (issue #165, verified against live main
// 863a0c84 on 2026-12-15; see
// ~/workspace/liveward/issue165-main-integration-verification-dec15-1354et.md).
//
// Local prep only: pure, not wired into any Worker, no network/spend.
// It encodes the exact budget arithmetic already used by the curated
// resolver on main (public/curated-photos.js resolveCuratedPhotos):
//
//   budget = 160000 - html.length - footerReserve - 1000
//
// capped by the contract's page photo ceiling of 110,000 chars, so the
// slice-2 wiring call is:
//
//   budgetChars = curatedPhotoBudgetChars({
//     htmlLength: html.length,
//     footerReserveChars: footerReserve,
//   })
//
// where footerReserve is the credits line for already-used + all
// candidate assets (same definition as main; the caller computes it
// because only the caller knows the candidate set).
//
// Fonts need no reservation here: injectFonts(html, budgetChars)
// (src/fonts/inject.mjs) is called after repair with a 160,000 budget
// and fits-or-skips each family, so photos-first / font-fits-or-skips
// is current behavior. Guaranteeing the heading font instead would be
// a sign-off choice (pass this budget net of the regular-face block);
// this helper deliberately does not make that choice.
//
// Fail closed: any non-finite, negative, or fractional input yields a
// 0 budget (editorial fallback, nothing fetched), never an unbounded
// budget. The caps/safety are contract ceilings, not caller tuning:
// a caller may only tighten them (lower a cap, raise the safety
// reserve), never raise a cap above 160k/110k or shrink safety below
// 1000 — a corrupted config must not manufacture photo budget past
// the document cap (same clamp as the AI adapter's response cap).

export const PHOTO_BUDGET = {
  documentCapChars: 160000,
  pagePhotoCapChars: 110000,
  safetyChars: 1000,
};

export function curatedPhotoBudgetChars({
  htmlLength,
  footerReserveChars,
  documentCapChars = PHOTO_BUDGET.documentCapChars,
  pagePhotoCapChars = PHOTO_BUDGET.pagePhotoCapChars,
  safetyChars = PHOTO_BUDGET.safetyChars,
} = {}) {
  const inputs = [htmlLength, footerReserveChars, documentCapChars, pagePhotoCapChars, safetyChars];
  if (inputs.some((n) => !Number.isSafeInteger(n) || n < 0)) return 0;
  const effectiveDocumentCap = Math.min(documentCapChars, PHOTO_BUDGET.documentCapChars);
  const effectivePagePhotoCap = Math.min(pagePhotoCapChars, PHOTO_BUDGET.pagePhotoCapChars);
  const effectiveSafety = Math.max(safetyChars, PHOTO_BUDGET.safetyChars);
  const remaining = effectiveDocumentCap - htmlLength - footerReserveChars - effectiveSafety;
  return Math.min(effectivePagePhotoCap, Math.max(0, remaining));
}
