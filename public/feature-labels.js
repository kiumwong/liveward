// Plain-language card titles for the Studio, from the catalog only.
export const FEATURE_LABELS = Object.freeze({
  "hero:media": "Big photo at the top",
  "hero:text": "Headline-led top section",
  "menu:list": "Menu or price list",
  "menu:table": "Menu as a price table",
  "menu:cards": "Menu as photo cards with prices",
  "services:cards": "Services as cards",
  "services:list": "Services list",
  "gallery:grid": "Photo gallery: grid",
  "gallery:masonry": "Photo gallery: mixed-size grid",
  "gallery:carousel": "Photo gallery: slideshow",
  "reviews:quotes": "Customer reviews",
  "reviews:carousel": "Customer reviews slideshow",
  "faq:accordion": "Common questions (FAQ) with expandable answers",
  "faq:list": "Common questions (FAQ)",
  "booking:embed": "Online booking section",
  "booking:link": "Book-now button",
  "hours-map:map": "Map and location",
  "hours-map:hours": "Opening hours",
  "contact-form:form": "Contact form",
  "newsletter:signup": "Newsletter signup",
});
// Feature Library: catalog features a user can pick with no reference site,
// for example when a site blocks Liveward or the user has none in mind.
// Booking is link-only here: Liveward never embeds a provider widget.
export const LIBRARY_FEATURES = Object.freeze(
  Object.keys(FEATURE_LABELS)
    .filter((key) => key !== "booking:embed")
    .map((key) => key.replace(":", "-")),
);
export const MAX_LIBRARY_FEATURES = 6;
// Too-close guard: borrowing most of one site's sections, on top of its
// overall look, risks a copy of that site rather than inspiration. Shared by
// the Studio note and the server so both agree on when it applies.
export function tooClose(borrowed, detected) {
  return borrowed >= 5 || (borrowed >= 3 && borrowed * 4 >= detected * 3);
}
// The only words a photo check may use for an image's mood (#176).
export const PHOTO_MOODS = Object.freeze([
  "airy",
  "bold",
  "calm",
  "classic",
  "cozy",
  "dark",
  "earthy",
  "elegant",
  "fresh",
  "friendly",
  "handmade",
  "minimal",
  "modern",
  "natural",
  "playful",
  "retro",
  "rustic",
  "vibrant",
  "warm",
]);
