// Slice A landing starter data, extracted verbatim from the existing
// STARTERS table in public/app.js (exact main 87029fcc / tree c6c178c0).
// Prompt wording is the frozen starter set; Claude prompt-match gate
// (#58 8036980645) still pending, so do not declare prompts matched.
export const LW_STARTERS = [
  {
    type: "Restaurants & cafés",
    example: "Crumb & Craft",
    headline: "A café worth visiting",
    note: "Warm editorial · menu & location",
    prompt:
      "Create a warm, premium website for {name}, an independent café and bakery. Palette: cream background, espresso brown text, terracotta accent. Headings in Fraunces. Hero with a Visit us button and a large coffee photo. Sections: signature drinks and pastries as a two-column menu with prices, a bakery photo gallery, our story, opening hours with the address, and a closing visit-us band. Never invent reviews or awards. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Design & portfolios",
    example: "Studio North",
    headline: "A portfolio that stands out",
    note: "Minimal editorial · selected work",
    prompt:
      "Create a sophisticated portfolio for {name}, an independent creative studio. Palette: off-white, near-black and one muted accent. Headings in Syne, set large. Hero with a one-line positioning statement, a View work button and a wide image. Sections: three selected projects with short context, services, a numbered process, about the studio, and a contact band with email and phone. Do not invent clients, results or awards. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Local services",
    example: "Evergreen",
    headline: "A trusted local business",
    note: "Clean & approachable · service leads",
    prompt:
      "Create a trustworthy local-service website for {name}. Palette: white, deep green and a warm yellow accent. Headings in Space Grotesk. Hero with the main service promise, a Request a quote button, three quick facts and a photo. Sections: services grid, service areas, a three-step process, upfront pricing or what affects the price, FAQs, hours and contact. Write for mobile visitors who need answers fast. Do not invent testimonials or ratings. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Beauty & wellness",
    example: "Stillwater",
    headline: "A calm wellness destination",
    note: "Soft luxury · treatments & bookings",
    prompt:
      "Create a serene beauty and wellness website for {name}. Palette: warm ivory, muted rose and deep plum text. Headings in Instrument Serif with one italic accent. Calm centered hero with a Book an appointment button. Sections: treatments with durations and prices, the practitioner, what to expect at a first visit, opening hours and contact. Avoid health claims and invented testimonials. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Fitness & studios",
    example: "Form Studio",
    headline: "A studio that moves people",
    note: "Bold modern · classes & schedules",
    prompt:
      "Create an energetic fitness studio website for {name}. Palette: near-black background, white text and a bright lime accent. Headings in Anton, uppercase. Hero with a Book a free class button and a bold one-line promise. Sections: class types, a weekly schedule table, coaches, membership options, first-visit FAQs and contact. Do not invent results or qualifications. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Retail & boutiques",
    example: "Field & Found",
    headline: "A boutique with personality",
    note: "Product-led · curated collections",
    prompt:
      "Create a refined boutique retail website for {name}. Palette: warm neutrals with a deep olive accent. Headings in DM Serif Display. Seasonal hero with a Visit the shop button. Sections: curated collections, three featured products with short descriptions, the brand story, store hours and location. Treat online checkout as coming soon. Do not invent stock or prices the owner did not give. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Florists",
    example: "Petal House",
    headline: "Flowers for every occasion",
    note: "Botanical · arrangements & inquiries",
    prompt:
      "Create a beautiful floral studio website for {name}. Palette: blush, cream and deep green. Headings in DM Serif Display. Hero with an Order flowers button and a large shop photo. Sections: seasonal arrangements gallery, occasions (weddings, events, everyday), how custom orders work, delivery and pickup, FAQs and contact. Do not invent prices or availability. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Professional services",
    example: "Oak Advisory",
    headline: "Professional services, made clear",
    note: "Confident · expertise & consultations",
    prompt:
      "Create a polished professional-services website for {name}. Palette: ivory, navy and a deep green accent. Headings in Newsreader with one italic accent. Hero stating who we help, with a Book a consultation button. Sections: services as a numbered list, how we work, fees or engagement options, the team, FAQs and a contact band. Do not invent credentials, clients or outcomes. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Real estate",
    example: "Haven Homes",
    headline: "Find a place to call home",
    note: "Architectural · listings & inquiries",
    prompt:
      "Create an elegant real estate website for {name}. Palette: warm stone, charcoal and a brass accent. Headings in Bodoni Moda. Hero naming the area served, with a Book a valuation button and a home photo. Sections: three featured homes marked as examples, neighborhoods, buying and selling services, the agent, and contact. Never invent current listings, prices or sales figures. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Hotels & hospitality",
    example: "Harbor House",
    headline: "A memorable stay",
    note: "Immersive · rooms & local experiences",
    prompt:
      "Create an inviting boutique hotel website for {name}. Palette: sand, white and coastal blue. Headings in Cormorant Garamond with one italic accent. Atmospheric hero with a Check availability button and a large photo. Sections: room types with key details, amenities, things to do nearby, location and check-in information, FAQs and contact. Do not invent reviews, awards or rates. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Events & weddings",
    example: "Gather Studio",
    headline: "Celebrate something special",
    note: "Romantic editorial · events & inquiries",
    prompt:
      "Create a romantic events and wedding planning website for {name}. Palette: champagne, blush and deep plum. Headings in Cormorant Garamond with one italic accent. Emotional hero with a Plan your event button. Sections: planning services, an inspiration gallery, a four-step planning process, about the planner, FAQs and a consultation band. Do not invent past clients or quotes. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
  {
    type: "Education & tutoring",
    example: "Bright Path",
    headline: "Make learning feel achievable",
    note: "Bright & accessible · programs & enrollment",
    prompt:
      "Create a welcoming education and tutoring website for {name}. Palette: white, deep blue and a sunny yellow accent. Headings in Plus Jakarta Sans. Hero with a clear learning promise and a Book a free assessment button. Sections: programs by subject or age, the teaching approach, tutors, how enrollment works, FAQs and contact. Do not invent student results. Use clearly marked placeholders for any prices, hours, address or contact details the owner has not given.",
  },
];

// Accent-insensitive template search (Job #58 8147884842): fold
// diacritics and case on both sides so "cafe" matches "cafés" and
// "café" matches unaccented text. Display strings are unchanged.
export function foldSearchText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
export function starterMatchesSearch(starter, query) {
  const q = foldSearchText(query).trim();
  if (!q) return true;
  return foldSearchText(starter.type + " " + starter.example + " " + starter.note).includes(q);
}
