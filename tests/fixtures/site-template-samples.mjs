// Sample content, one per template, in the exact JSON shape the model writes.
// Hand-written stand-ins for model output, used by tests and screenshots.
// business owner gives in their prompt, never invented proof.
export const SAMPLES = {
  hearth: {
    brand: { name: "Ember & Oak", tagline: "A neighborhood coffee house in Portland" },
    hero: {
      eyebrow: "Coffee house · Southeast Portland",
      title: "Slow coffee, *warm bread,* good neighbors.",
      subtitle:
        "A corner café on Division Street pouring single-origin espresso and baking seasonal pastries every morning.",
      primaryCta: "Find us",
      secondaryCta: "See the menu",
      image: { subject: "coffee croissant", alt: "Coffee and croissant" },
      badge: {
        title: "Winter menu is here",
        body: "Maple oat latte, cardamom buns, smoked ham toast",
      },
      proof: [
        { value: "7 days", label: "Open every morning" },
        { value: "6:30am", label: "First pour" },
        { value: "Local", label: "Roasted in Portland" },
      ],
    },
    sections: [
      {
        kind: "menu",
        nav: "Menu",
        eyebrow: "Seasonal menu",
        title: "What we're pouring this winter",
        intro: "Our menu changes with the seasons. Ask the counter about today's bake.",
        groups: [
          {
            title: "Coffee",
            items: [
              { name: "Espresso", price: "$3.25", desc: "Rotating single origin, pulled short" },
              { name: "Maple oat latte", price: "$5.75", desc: "Vermont maple, house oat milk" },
              {
                name: "Pour-over",
                price: "$4.50",
                desc: "Brewed to order, ten minutes well spent",
              },
              { name: "Drip of the day", price: "$3.00" },
            ],
          },
          {
            title: "From the oven",
            items: [
              { name: "Butter croissant", price: "$4.25", desc: "Laminated over two days" },
              { name: "Cardamom bun", price: "$4.75", desc: "Swedish-style knot, pearl sugar" },
              { name: "Smoked ham toast", price: "$9.50", desc: "Country loaf, gruyère, mustard" },
              { name: "Seasonal galette", price: "$5.25", desc: "Ask what fruit is in today" },
            ],
          },
        ],
      },
      {
        kind: "gallery",
        nav: "Bakery",
        eyebrow: "From the bakery case",
        title: "Baked here, *every morning*",
        intro: "Small batches, so come early for the good stuff.",
        items: [
          {
            subject: "cookie",
            alt: "Homemade cookies",
            title: "Brown butter cookies",
            body: "Sea salt, dark chocolate chunks",
          },
          {
            subject: "cake",
            alt: "Slice of cake",
            title: "Weekend layer cake",
            body: "By the slice, Friday to Sunday",
          },
          {
            subject: "cupcake",
            alt: "Cupcake",
            title: "Strawberry cupcakes",
            body: "With fresh berry buttercream",
          },
        ],
      },
      {
        kind: "about",
        nav: "Story",
        eyebrow: "Our place",
        title: "A living room for the neighborhood",
        paragraphs: [
          "Ember & Oak started with a simple idea: a café where you know the person making your coffee, and they know your order.",
          "We work with a small Portland roaster, bake everything in-house, and keep the big oak table free for anyone who wants to stay a while.",
        ],
        stats: [
          { value: "1", label: "Long oak table, always open" },
          { value: "100%", label: "Baked in-house" },
          { value: "3", label: "Local farm partners" },
          { value: "0", label: "Laptop-only rules" },
        ],
      },
      {
        kind: "schedule",
        nav: "Hours",
        eyebrow: "Hours",
        title: "Come by any morning",
        intro: "The kitchen closes 30 minutes before the café.",
        rows: [
          { label: "Monday to Friday", value: "6:30am – 4:00pm" },
          { label: "Saturday", value: "7:30am – 5:00pm" },
          { label: "Sunday", value: "7:30am – 3:00pm" },
        ],
      },
    ],
    cta: {
      eyebrow: "Visit",
      title: "Pull up a chair at the *oak table.*",
      body: "3410 SE Division Street, Portland. Street parking and a bike rack out front.",
      button: "Get directions",
    },
    contact: {
      address: "3410 SE Division St, Portland, OR",
      hours: "Mon–Fri 6:30–4 · Sat 7:30–5 · Sun 7:30–3",
      phone: "(503) 555-0142",
      email: "hello@emberandoak.example",
    },
  },

  trattoria: {
    brand: { name: "Nonna Lucia's", tagline: "Family-run Italian kitchen since the beginning" },
    hero: {
      eyebrow: "Trattoria · Handmade pasta",
      title: "Pasta rolled by hand, *the way Nonna taught us.*",
      subtitle:
        "A family kitchen serving fresh pasta, slow sauces and long dinners. Reservations by phone, walk-ins welcome at the bar.",
      primaryCta: "Reserve a table",
      secondaryCta: "View the menu",
      image: { subject: "pasta dinner table", alt: "Candlelit table with handmade pasta" },
      proof: [
        { value: "Daily", label: "Pasta made each morning" },
        { value: "Tue–Sun", label: "Dinner from 5pm" },
        { value: "Catering", label: "For 10 to 150 guests" },
      ],
    },
    sections: [
      {
        kind: "menu",
        nav: "Menu",
        eyebrow: "La cena",
        title: "Tonight's *menu*",
        intro: "Everything is made in our kitchen. Ask about gluten-free pasta.",
        groups: [
          {
            title: "Primi",
            items: [
              {
                name: "Tagliatelle al ragù",
                price: "$24",
                desc: "Six-hour beef and pork ragù, parmigiano",
              },
              {
                name: "Cacio e pepe",
                price: "$21",
                desc: "Tonnarelli, pecorino romano, black pepper",
              },
              {
                name: "Ravioli di zucca",
                price: "$23",
                desc: "Roasted squash, brown butter, sage",
              },
              {
                name: "Linguine alle vongole",
                price: "$27",
                desc: "Littleneck clams, garlic, white wine",
              },
              {
                name: "Lasagna della Nonna",
                price: "$25",
                desc: "Seven layers, béchamel, Sunday only",
              },
            ],
          },
        ],
      },
      {
        kind: "features",
        nav: "Catering",
        eyebrow: "Catering",
        title: "Bring the trattoria *to your table*",
        intro: "Family-style trays for parties, offices and celebrations.",
        items: [
          {
            title: "Family trays",
            body: "Pasta, salads and antipasti, ready to serve for ten or more.",
          },
          {
            title: "Private dinners",
            body: "Book the back room for up to 40 guests with a set menu.",
          },
          { title: "Events", body: "Full-service catering for weddings and parties up to 150." },
        ],
      },
      {
        kind: "about",
        nav: "Our story",
        eyebrow: "La famiglia",
        title: "Three generations, *one kitchen*",
        paragraphs: [
          "Lucia taught her grandchildren to roll pasta on a wooden board in her kitchen. We still use the same board, and the same recipes.",
          "Today her family runs the dining room and the stove. The menu is short, the sauces are slow, and every table gets bread from the oven.",
        ],
      },
    ],
    cta: {
      eyebrow: "Prenota",
      title: "Save a seat *at our table.*",
      body: "Call us to reserve. We hold the bar for walk-ins every night.",
      button: "Call (415) 555-0123",
    },
    contact: {
      address: "512 Columbus Ave, San Francisco, CA",
      hours: "Tue–Sun 5pm–10pm",
      phone: "(415) 555-0123",
      email: "ciao@nonnalucias.example",
    },
  },

  bloom: {
    brand: { name: "Wildroot", tagline: "Sustainable, locally grown flowers" },
    hero: {
      eyebrow: "Florist · Weddings & events",
      title: "Flowers grown *close to home.*",
      subtitle:
        "Seasonal arrangements from local farms, with no floral foam and nothing flown in. For weddings, events and Tuesdays.",
      primaryCta: "Plan your flowers",
      secondaryCta: "See our work",
      image: { subject: "flower shop", alt: "Flower shop" },
      image2: { subject: "bouquet", alt: "Bouquet" },
      proof: [
        { value: "Local", label: "Grown within 100 miles" },
        { value: "Foam-free", label: "Compostable mechanics" },
        { value: "Seasonal", label: "What's blooming now" },
      ],
    },
    sections: [
      {
        kind: "gallery",
        nav: "Work",
        eyebrow: "Recent work",
        title: "Arranged with *the season*",
        intro: "Every design starts with what our growers cut that week.",
        items: [
          {
            subject: "shop storefront",
            alt: "Shop storefront",
            title: "The studio",
            body: "Open for walk-ins Thursday to Saturday",
          },
          {
            subject: "bouquet",
            alt: "Pink bouquet",
            title: "Bridal bouquets",
            body: "Garden roses, sweet peas, ranunculus",
          },
          {
            subject: "table flowers",
            alt: "Table arrangement",
            title: "Table design",
            body: "Low, lush centerpieces for long tables",
          },
        ],
      },
      {
        kind: "steps",
        nav: "Weddings",
        eyebrow: "Weddings",
        title: "How we work *together*",
        items: [
          { title: "Consultation", body: "Tell us about your day, your palette and your venue." },
          {
            title: "Seasonal proposal",
            body: "We design around what will be blooming that month.",
          },
          { title: "Install & clear", body: "We set up on the day and compost everything after." },
        ],
      },
      {
        kind: "about",
        nav: "About",
        eyebrow: "Why local",
        title: "Better for the planet, *better looking too*",
        paragraphs: [
          "Most cut flowers travel thousands of miles in cold storage. Ours come from small farms a short drive away, picked days, not weeks, before they reach you.",
          "That means stronger scent, longer vase life and designs that feel like the season they were made in.",
        ],
        stats: [
          { value: "0", label: "Floral foam" },
          { value: "100mi", label: "Farthest grower" },
          { value: "5", label: "Partner farms" },
          { value: "All", label: "Green waste composted" },
        ],
      },
    ],
    cta: {
      eyebrow: "Now booking",
      title: "Let's plan *your flowers.*",
      body: "Tell us your date and venue and we'll send a seasonal proposal within a week.",
      button: "Start your inquiry",
    },
    contact: {
      address: "88 Alder Street, Burlington, VT",
      hours: "Studio Thu–Sat 10–5",
      phone: "(802) 555-0186",
      email: "hello@wildroot.example",
    },
  },

  civic: {
    brand: { name: "Front Range Plumbing", tagline: "Licensed plumbers for the Denver metro" },
    hero: {
      eyebrow: "Licensed · Denver metro · 24/7",
      title: "Burst pipe at 2am? *We pick up.*",
      subtitle:
        "Licensed plumbers on call around the clock, with the price agreed before any work starts. No surprise invoices.",
      primaryCta: "Call (303) 555-0199",
      secondaryCta: "See pricing",
      image: { subject: "plumber at work", alt: "Plumber fixing pipes under a sink" },
      badge: {
        title: "On call right now",
        body: "Emergency line answered 24 hours a day, 7 days a week",
      },
      proof: [
        { value: "24/7", label: "Emergency response" },
        { value: "Upfront", label: "Price before we start" },
        { value: "Licensed", label: "Colorado master plumbers" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Services",
        eyebrow: "Services",
        title: "Everything behind the walls",
        intro: "From a dripping tap to a full repipe, one call covers it.",
        items: [
          {
            title: "Emergency repairs",
            body: "Burst pipes, flooding and no-water calls, any hour of the night.",
          },
          {
            title: "Water heaters",
            body: "Repair and same-week replacement for tank and tankless units.",
          },
          {
            title: "Drains & sewer",
            body: "Clogs cleared, camera inspections and sewer line repair.",
          },
          {
            title: "Fixtures & remodels",
            body: "Toilets, faucets, showers and new kitchen or bath plumbing.",
          },
        ],
      },
      {
        kind: "pricing",
        nav: "Pricing",
        eyebrow: "Upfront pricing",
        title: "You see the price *first*",
        intro: "Every job gets a written quote before work begins. These are our starting rates.",
        tiers: [
          {
            name: "Diagnostic visit",
            price: "$89",
            body: "Credited toward any repair we do.",
            includes: ["Full inspection", "Written quote", "Same-day slots"],
          },
          {
            name: "Emergency call-out",
            price: "$149",
            body: "Nights, weekends and holidays.",
            featured: true,
            includes: ["Answered 24/7", "Dispatch within the hour", "Price agreed on site"],
          },
          {
            name: "Drain clearing",
            price: "$129",
            body: "Most single-line clogs.",
            includes: ["Snake or hydro-jet", "Camera check if needed", "30-day guarantee"],
          },
        ],
      },
      {
        kind: "steps",
        nav: "How it works",
        eyebrow: "How it works",
        title: "Three steps, no surprises",
        items: [
          {
            title: "Call or text",
            body: "Tell us what's going on. A licensed plumber, not a call center, answers.",
          },
          {
            title: "Get a fixed quote",
            body: "We diagnose on site and give you a written price before touching anything.",
          },
          {
            title: "Fixed, then cleaned up",
            body: "We finish the job, test it with you and leave the space tidy.",
          },
        ],
      },
      {
        kind: "faq",
        nav: "FAQ",
        eyebrow: "Questions",
        title: "Good to know",
        items: [
          {
            q: "Which areas do you cover?",
            a: "Denver, Aurora, Lakewood, Littleton, Englewood, Arvada and Westminster.",
          },
          {
            q: "Do you charge extra at night?",
            a: "Emergency call-outs have a flat $149 fee. The repair price is quoted upfront either way.",
          },
          {
            q: "Are you licensed and insured?",
            a: "Yes. Every plumber on our team is a licensed Colorado plumber, and we carry full liability insurance.",
          },
        ],
      },
    ],
    cta: {
      eyebrow: "24/7 emergency line",
      title: "Water where it shouldn't be? *Call now.*",
      body: "(303) 555-0199. Answered day and night, including holidays.",
      button: "Call (303) 555-0199",
    },
    contact: {
      address: "Serving the Denver metro area",
      hours: "Emergency line 24/7 · Office Mon–Fri 8–5",
      phone: "(303) 555-0199",
      email: "service@frontrange.example",
    },
  },

  ledger: {
    brand: { name: "Harbor & Pine", tagline: "Accounting for freelancers and small businesses" },
    hero: {
      eyebrow: "Tax · Bookkeeping · Advisory",
      title: "Clear books, calm tax season, *more time for your work.*",
      subtitle:
        "A boutique accounting firm for freelancers and small businesses. One accountant who knows your numbers, all year round.",
      primaryCta: "Book a free consult",
      secondaryCta: "Our services",
      image: { subject: "desk with documents", alt: "A tidy desk with a notebook and coffee" },
      proof: [
        { value: "Flat fees", label: "Quoted before we start" },
        { value: "One expert", label: "Who knows your file" },
        { value: "Year-round", label: "Not just in April" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Services",
        eyebrow: "Services",
        title: "What we take *off your plate*",
        intro: "Pick one service or hand us the whole thing.",
        items: [
          {
            title: "Tax preparation",
            body: "Federal and state returns for sole proprietors, LLCs and S-corps, with quarterly estimates handled.",
          },
          {
            title: "Monthly bookkeeping",
            body: "Reconciled accounts and a one-page report each month, so you always know where you stand.",
          },
          {
            title: "Payroll",
            body: "Pay yourself and your team correctly, with filings done on time.",
          },
          {
            title: "Advisory",
            body: "Entity choice, pricing, cash flow and the big questions, in plain English.",
          },
        ],
      },
      {
        kind: "pricing",
        nav: "Pricing",
        eyebrow: "Pricing",
        title: "Flat monthly fees",
        intro: "No hourly billing. No surprise invoices.",
        tiers: [
          {
            name: "Freelancer",
            price: "$95/mo",
            body: "For sole proprietors.",
            includes: ["Annual tax return", "Quarterly estimates", "Email support"],
          },
          {
            name: "Small business",
            price: "$295/mo",
            body: "For LLCs and S-corps.",
            featured: true,
            includes: [
              "Monthly bookkeeping",
              "Business and personal returns",
              "Quarterly check-in call",
            ],
          },
          {
            name: "Advisory",
            price: "Custom",
            body: "For growing teams.",
            includes: ["Payroll", "Cash-flow planning", "CFO-level support"],
          },
        ],
      },
      {
        kind: "steps",
        nav: "Process",
        eyebrow: "Getting started",
        title: "Switching to us is *simple*",
        items: [
          {
            title: "Free consult",
            body: "A 30-minute call to understand your business and what you need.",
          },
          {
            title: "Clean-up",
            body: "We bring your books up to date and fix anything that's off.",
          },
          {
            title: "Ongoing care",
            body: "Monthly books, timely filings and a person you can call.",
          },
        ],
      },
    ],
    cta: {
      eyebrow: "Free consultation",
      title: "Let's make next tax season *the easy one.*",
      body: "Book a 30-minute call. No obligation and no sales pitch.",
      button: "Book a free consult",
    },
    contact: {
      address: "200 Harbor Street, Suite 4, Portland, ME",
      hours: "Mon–Fri 9–5",
      phone: "(207) 555-0175",
      email: "hello@harborandpine.example",
    },
  },

  calm: {
    brand: { name: "Still Water Yoga", tagline: "A small, unhurried yoga studio" },
    hero: {
      eyebrow: "Yoga for every body",
      title: "Find your *breath* again.",
      subtitle:
        "Small classes, patient teachers and a quiet room. Beginners are always welcome, and your first week is on us.",
      primaryCta: "Claim your free week",
      secondaryCta: "View schedule",
      image: { subject: "yoga studio", alt: "A calm, light-filled yoga room" },
      proof: [
        { value: "12", label: "Mats per class" },
        { value: "7 days", label: "Free intro week" },
        { value: "All levels", label: "No experience needed" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Classes",
        eyebrow: "Classes",
        title: "Start *where you are*",
        intro: "Four class styles, each taught slowly with options for every body.",
        items: [
          {
            title: "Gentle Foundations",
            body: "Our beginner series. Alignment, breath and confidence in the basics.",
          },
          {
            title: "Slow Flow",
            body: "Linked movement at an easy pace. Warm, steady and grounding.",
          },
          {
            title: "Restore",
            body: "Long, supported holds with bolsters and blankets. Pure rest.",
          },
          {
            title: "Sunday Stretch",
            body: "An hour of mobility work to reset for the week ahead.",
          },
        ],
      },
      {
        kind: "schedule",
        nav: "Schedule",
        eyebrow: "Weekly schedule",
        title: "This week at the studio",
        intro: "Classes are 60 minutes. Arrive ten minutes early for your first visit.",
        rows: [
          { label: "Mon · 7:00am", value: "Slow Flow" },
          { label: "Tue · 6:00pm", value: "Gentle Foundations" },
          { label: "Wed · 12:15pm", value: "Restore" },
          { label: "Thu · 6:00pm", value: "Gentle Foundations" },
          { label: "Sat · 9:00am", value: "Slow Flow" },
          { label: "Sun · 10:00am", value: "Sunday Stretch" },
        ],
      },
      {
        kind: "pricing",
        nav: "Pricing",
        eyebrow: "Pricing",
        title: "Simple, *flexible* passes",
        tiers: [
          {
            name: "Intro week",
            price: "Free",
            body: "Seven days, unlimited classes, for first-time students.",
            featured: true,
            includes: ["Mats and props provided", "Any class on the schedule", "No card required"],
          },
          {
            name: "Drop-in",
            price: "$22",
            body: "One class, whenever you like.",
            includes: ["Valid for any class", "Mat rental included"],
          },
          {
            name: "Monthly",
            price: "$119",
            body: "Unlimited classes, cancel anytime.",
            includes: ["Unlimited classes", "Guest pass each month", "10% off workshops"],
          },
        ],
      },
      {
        kind: "faq",
        nav: "FAQ",
        eyebrow: "First visit",
        title: "New to yoga?",
        items: [
          {
            q: "I've never done yoga. Is that okay?",
            a: "Completely. Gentle Foundations is designed for your first class, and every teacher offers easier options.",
          },
          {
            q: "What should I bring?",
            a: "Comfortable clothes and a water bottle. We have mats, blocks, straps and blankets.",
          },
          {
            q: "How do I book?",
            a: "Call or email the studio and we'll save you a mat. Walk-ins are welcome when space allows.",
          },
        ],
      },
    ],
    cta: {
      eyebrow: "Your first week is free",
      title: "Come and *breathe* with us.",
      body: "Seven days of unlimited classes for new students. Just tell us you're coming.",
      button: "Claim your free week",
    },
    contact: {
      address: "218 Willow Lane, Asheville, NC",
      hours: "Classes daily, see schedule",
      phone: "(828) 555-0110",
      email: "hello@stillwater.example",
    },
  },

  studio: {
    brand: { name: "Mara Quinn", tagline: "Documentary wedding photography, Austin" },
    hero: {
      eyebrow: "Wedding & elopement photographer · Austin, TX",
      title: "Real moments, *not poses.*",
      subtitle:
        "Documentary-style photography for couples who would rather be present than perfectly posed.",
      primaryCta: "Check my availability",
      secondaryCta: "See recent work",
      image: { subject: "wedding couple", alt: "A couple laughing on their wedding day" },
      proof: [
        { value: "Austin", label: "And anywhere you elope" },
        { value: "Full day", label: "Coverage, start to send-off" },
        { value: "6 weeks", label: "Gallery delivery" },
      ],
    },
    sections: [
      {
        kind: "gallery",
        nav: "Work",
        eyebrow: "Selected work",
        title: "Recent stories",
        items: [
          {
            subject: "wedding dance",
            alt: "First dance",
            title: "Hill Country wedding",
            body: "Dripping Springs",
          },
          {
            subject: "elopement",
            alt: "Elopement at sunset",
            title: "Big Bend elopement",
            body: "Two people, one canyon",
          },
          {
            subject: "wedding party",
            alt: "Wedding party",
            title: "Backyard celebration",
            body: "East Austin",
          },
        ],
      },
      {
        kind: "pricing",
        nav: "Collections",
        eyebrow: "Collections",
        title: "Collections",
        intro: "Every collection includes an online gallery and full print rights.",
        tiers: [
          {
            name: "Elopement",
            price: "$2,400",
            body: "Up to four hours, anywhere in Texas.",
            includes: ["One photographer", "300+ edited images", "Location scouting"],
          },
          {
            name: "Full day",
            price: "$4,800",
            body: "Getting ready through the send-off.",
            featured: true,
            includes: ["Two photographers", "700+ edited images", "Engagement session"],
          },
        ],
      },
      {
        kind: "about",
        nav: "About",
        eyebrow: "About",
        title: "I'll be the quiet one *with the camera*",
        paragraphs: [
          "I photograph weddings the way they actually happen: the nervous laugh before the vows, your dad pretending not to cry, the dance floor at 11pm.",
          "You won't spend your day posing. I'll guide you when it helps, and stay out of the way when it doesn't.",
        ],
        stats: [
          { value: "2", label: "Photographers on full days" },
          { value: "6wk", label: "Gallery turnaround" },
          { value: "100%", label: "Print rights included" },
          { value: "TX+", label: "Travel anywhere" },
        ],
      },
    ],
    cta: {
      eyebrow: "Now booking next season",
      title: "Tell me about *your day.*",
      body: "Send your date and venue and I'll reply within two days.",
      button: "Check availability",
    },
    contact: {
      address: "Based in Austin, TX",
      hours: "Replies within 2 days",
      phone: "(512) 555-0164",
      email: "hello@maraquinn.example",
    },
  },

  pulse: {
    brand: { name: "Ironside", tagline: "Personal training and small-group strength" },
    hero: {
      eyebrow: "Personal training · Small groups · Nutrition",
      title: "Get strong. *Stay strong.*",
      subtitle:
        "One-on-one coaching, small-group sessions and simple nutrition plans built around your life, not a fad.",
      primaryCta: "Book a free session",
      secondaryCta: "See programs",
      image: { subject: "strength training", alt: "Athlete lifting a barbell" },
      proof: [
        { value: "1:1", label: "Coaching with a plan" },
        { value: "6 max", label: "Per small group" },
        { value: "Free", label: "First session" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Programs",
        eyebrow: "Programs",
        title: "Pick your *pace*",
        intro: "Every program starts with an assessment and a plan you can follow.",
        items: [
          {
            title: "One-on-one",
            body: "Fully personal coaching, built around your goals and schedule.",
          },
          {
            title: "Small group",
            body: "Up to six people, one coach, real attention on every rep.",
          },
          { title: "Nutrition", body: "Simple, sustainable eating plans. No shakes required." },
        ],
      },
      {
        kind: "pricing",
        nav: "Pricing",
        eyebrow: "Memberships",
        title: "Train on *your terms*",
        tiers: [
          {
            name: "Small group",
            price: "$149/mo",
            body: "Two group sessions a week.",
            includes: ["Max 6 per group", "Progress check-ins", "App programming"],
          },
          {
            name: "Personal",
            price: "$399/mo",
            body: "Two 1:1 sessions a week.",
            featured: true,
            includes: ["Custom program", "Nutrition plan", "Text support"],
          },
          {
            name: "Drop-in",
            price: "$35",
            body: "Try a group class.",
            includes: ["Any group session", "No commitment"],
          },
        ],
      },
      {
        kind: "schedule",
        nav: "Schedule",
        eyebrow: "Group schedule",
        title: "Group sessions",
        rows: [
          { label: "Mon · Wed · Fri", value: "6:00am · 12:00pm · 6:00pm" },
          { label: "Tue · Thu", value: "7:00am · 5:30pm" },
          { label: "Saturday", value: "8:00am · 9:30am" },
        ],
      },
    ],
    cta: {
      eyebrow: "First session free",
      title: "Your first rep is *on us.*",
      body: "Book a free session and we'll build your plan together.",
      button: "Book a free session",
    },
    contact: {
      address: "1450 Industrial Way, Unit B, Boise, ID",
      hours: "Mon–Fri 5:30am–8pm · Sat 7–12",
      phone: "(208) 555-0133",
      email: "train@ironside.example",
    },
  },

  clinic: {
    brand: { name: "Pawsh", tagline: "Gentle dog grooming" },
    hero: {
      eyebrow: "Dog grooming salon",
      title: "Fresh, fluffy and *happy to be here.*",
      subtitle:
        "Calm, gentle grooming for dogs of every size. One dog at a time, no cages, and a treat at the end.",
      primaryCta: "Book a groom",
      secondaryCta: "See packages",
      image: { subject: "groomed dog", alt: "A freshly groomed, happy dog" },
      badge: { title: "New clients", body: "First groom includes a free nail polish or bandana" },
      proof: [
        { value: "Cage-free", label: "One dog at a time" },
        { value: "All sizes", label: "From Chihuahuas to Danes" },
        { value: "Tue–Sat", label: "Open 8am to 5pm" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Services",
        eyebrow: "Services",
        title: "Every groom includes",
        items: [
          { title: "Bath & blow-dry", body: "Gentle shampoo matched to your dog's coat and skin." },
          { title: "Nails & ears", body: "Trimmed, filed and cleaned, carefully and calmly." },
          { title: "Brush-out", body: "Undercoat removed and tangles worked out by hand." },
          { title: "A treat", body: "Locally made and grain-free. Bandana optional." },
        ],
      },
      {
        kind: "pricing",
        nav: "Packages",
        eyebrow: "Packages",
        title: "Groom *packages*",
        intro: "Prices depend on size and coat. We confirm before we start.",
        tiers: [
          {
            name: "Bath & tidy",
            price: "From $45",
            body: "Bath, nails, ears and a neat tidy-up.",
            includes: ["Blow-dry", "Nail trim", "Ear clean"],
          },
          {
            name: "Full groom",
            price: "From $75",
            body: "Everything, plus a full breed-style cut.",
            featured: true,
            includes: ["Breed or custom cut", "De-shed treatment", "Teeth brushing"],
          },
          {
            name: "Puppy intro",
            price: "$35",
            body: "A short, gentle first visit for pups under six months.",
            includes: ["Bath and dry", "Handling practice"],
          },
        ],
      },
      {
        kind: "faq",
        nav: "FAQ",
        eyebrow: "Questions",
        title: "Before you book",
        items: [
          {
            q: "How long does a groom take?",
            a: "Most grooms take two to three hours. We'll text you when your dog is ready.",
          },
          {
            q: "My dog is nervous. Can you help?",
            a: "Yes. We groom one dog at a time, take breaks, and never rush an anxious pup.",
          },
          {
            q: "Do you need vaccination records?",
            a: "Please bring proof of rabies vaccination to the first appointment.",
          },
        ],
      },
    ],
    cta: {
      eyebrow: "Book today",
      title: "Treat them to a *spa day.*",
      body: "Call or text to book. We'll find a time that works for you both.",
      button: "Call (480) 555-0157",
    },
    contact: {
      address: "77 Mesa Drive, Tempe, AZ",
      hours: "Tue–Sat 8am–5pm",
      phone: "(480) 555-0157",
      email: "woof@pawsh.example",
    },
  },

  folio: {
    brand: { name: "The Lantern", tagline: "An independent bookshop" },
    hero: {
      eyebrow: "Independent bookshop · Est. on Main Street",
      title: "A good book is *always* in stock here.",
      subtitle:
        "New and used books, hand-picked by people who read them. Author events every month and a kids' corner that's hard to leave.",
      primaryCta: "Visit the shop",
      secondaryCta: "This month's events",
      image: { subject: "bookshop shelves", alt: "Wooden shelves full of books" },
      badge: {
        title: "Staff pick",
        body: "Ask at the counter for this week's favorite. We'll tell you why.",
      },
      proof: [
        { value: "Monthly", label: "Author readings and signings" },
        { value: "Kids' corner", label: "Story time every Saturday" },
        { value: "Special orders", label: "Most books in two days" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Staff picks",
        eyebrow: "Staff picks",
        title: "What we're *reading*",
        intro: "Handwritten cards, honest opinions.",
        items: [
          {
            title: "For a long weekend",
            body: "Big, absorbing novels you can disappear into. Ask Ruth.",
          },
          {
            title: "For curious minds",
            body: "History, science and ideas, chosen by our nonfiction nerd, Sam.",
          },
          {
            title: "For young readers",
            body: "Picture books to YA, picked by the kids' corner team.",
          },
        ],
      },
      {
        kind: "schedule",
        nav: "Events",
        eyebrow: "Events",
        title: "Coming *up*",
        intro: "All events are free. Seats are first come, first served.",
        rows: [
          { label: "Thu, Jan 8 · 7pm", value: "Author reading and signing" },
          { label: "Sat, Jan 10 · 10am", value: "Saturday story time" },
          { label: "Wed, Jan 21 · 7pm", value: "Book club: winter pick" },
          { label: "Sat, Jan 24 · 2pm", value: "Local poets night" },
        ],
      },
      {
        kind: "about",
        nav: "About",
        eyebrow: "About the shop",
        title: "A room full of *good company*",
        paragraphs: [
          "The Lantern is a small shop with big shelves. Every book here was chosen by someone on our team, and most come with an opinion attached.",
          "Stay as long as you like. The armchairs by the window are for reading, not just for show.",
        ],
        stats: [
          { value: "Free", label: "Monthly author events" },
          { value: "2 days", label: "Special orders" },
          { value: "Sat", label: "Story time at 10am" },
          { value: "4", label: "Armchairs, first come" },
        ],
      },
    ],
    cta: {
      eyebrow: "Visit",
      title: "Come in and *browse a while.*",
      body: "Open every day on Main Street. We'll put the kettle on.",
      button: "Get directions",
    },
    contact: {
      address: "14 Main Street, Northampton, MA",
      hours: "Daily 10am–7pm",
      phone: "(413) 555-0148",
      email: "books@thelantern.example",
    },
  },

  launch: {
    brand: { name: "Tally", tagline: "Invoicing for freelancers" },
    hero: {
      eyebrow: "Invoicing · Payments · Taxes",
      title: "Get paid *without the chase.*",
      subtitle:
        "Send invoices in seconds, take card and bank payments, and set aside tax automatically. Built for freelancers.",
      primaryCta: "Start free",
      secondaryCta: "See how it works",
      proof: [
        { value: "$0", label: "To get started" },
        { value: "2 min", label: "First invoice" },
        { value: "Auto", label: "Tax set-aside" },
      ],
    },
    sections: [
      {
        kind: "features",
        nav: "Features",
        eyebrow: "Features",
        title: "Everything you need *to get paid*",
        intro: "No accounting degree required.",
        items: [
          {
            title: "Invoices in seconds",
            body: "Pick a client, add hours or items, send. Tally remembers the rest.",
          },
          {
            title: "Automatic reminders",
            body: "Polite nudges go out for you, so you never have to chase.",
          },
          {
            title: "Card and bank payments",
            body: "Clients pay online with one click. Money lands in two days.",
          },
          {
            title: "Tax set-aside",
            body: "A share of every payment moves to a tax pot, so April isn't scary.",
          },
        ],
      },
      {
        kind: "steps",
        nav: "How it works",
        eyebrow: "How it works",
        title: "Up and running *in minutes*",
        items: [
          { title: "Connect your bank", body: "Secure setup in a couple of minutes." },
          { title: "Send an invoice", body: "Use a template or start from your last one." },
          { title: "Get paid", body: "Clients pay online. We send the reminders." },
        ],
      },
      {
        kind: "pricing",
        nav: "Pricing",
        eyebrow: "Pricing",
        title: "Simple pricing",
        tiers: [
          {
            name: "Starter",
            price: "Free",
            body: "For your first few clients.",
            includes: ["5 invoices a month", "Card payments", "Reminders"],
          },
          {
            name: "Pro",
            price: "$12/mo",
            body: "For full-time freelancers.",
            featured: true,
            includes: ["Unlimited invoices", "Tax set-aside", "Recurring invoices"],
          },
        ],
      },
      {
        kind: "faq",
        nav: "FAQ",
        eyebrow: "FAQ",
        title: "Questions",
        items: [
          {
            q: "Are there transaction fees?",
            a: "Card payments cost the standard processing fee. Bank transfers are free.",
          },
          {
            q: "Can I cancel anytime?",
            a: "Yes. Downgrade to Starter whenever you like and keep your history.",
          },
          {
            q: "Is my data secure?",
            a: "Bank connections are read-only and encrypted. We never sell your data.",
          },
        ],
      },
    ],
    cta: {
      eyebrow: "Free to start",
      title: "Send your first invoice *today.*",
      body: "No card needed. Set up takes about two minutes.",
      button: "Start free",
    },
    contact: {
      address: "Remote team",
      hours: "Support Mon–Fri",
      phone: "(555) 555-0100",
      email: "hi@tally.example",
    },
  },

  atelier: {
    brand: { name: "Maison Rue", tagline: "Hair salon & color studio" },
    hero: {
      eyebrow: "Hair · Color · Bridal",
      title: "Hair that feels like *you,* only better.",
      subtitle:
        "A calm, light-filled salon for precision cuts, lived-in color and wedding-day styling. Every visit starts with a real conversation.",
      primaryCta: "Book an appointment",
      secondaryCta: "View services",
      image: { subject: "hair salon", alt: "A stylist finishing a blowout" },
      proof: [
        { value: "By appointment", label: "Tue to Sat" },
        { value: "Free", label: "Color consultations" },
        { value: "Bridal", label: "On-site styling" },
      ],
    },
    sections: [
      {
        kind: "pricing",
        nav: "Services",
        eyebrow: "Services",
        title: "Our *menu*",
        intro: "Prices start from the amounts shown and depend on length and stylist.",
        tiers: [
          {
            name: "Cut & finish",
            price: "From $85",
            body: "Consultation, wash, precision cut and blowout.",
            includes: ["Scalp massage", "Styling lesson on request"],
          },
          {
            name: "Lived-in color",
            price: "From $210",
            body: "Balayage, glosses and soft dimension.",
            featured: true,
            includes: ["Free consultation", "Toner and gloss", "Cut and finish"],
          },
          {
            name: "Bridal",
            price: "From $180",
            body: "Trial and wedding-day styling.",
            includes: ["In-salon trial", "On-site on the day"],
          },
        ],
      },
      {
        kind: "features",
        nav: "Approach",
        eyebrow: "Our approach",
        title: "Slow beauty, *done well*",
        items: [
          {
            title: "Consultation first",
            body: "We listen before we cut. Every service starts with a real conversation.",
          },
          { title: "Gentle products", body: "Low-ammonia color and clean, salon-grade care." },
          {
            title: "Time to relax",
            body: "Never double-booked, so your appointment is truly yours.",
          },
        ],
      },
      {
        kind: "about",
        nav: "Studio",
        eyebrow: "The studio",
        title: "A quiet room *on a busy street*",
        paragraphs: [
          "Maison Rue is a four-chair studio with big windows and good coffee. We keep it small on purpose, so every client gets our full attention.",
          "Come for a trim, a transformation or your wedding day. You'll leave looking like yourself, only more so.",
        ],
        image: { subject: "salon interior", alt: "The salon's bright interior" },
      },
    ],
    cta: {
      eyebrow: "Appointments",
      title: "Your chair is *waiting.*",
      body: "Book online or call the studio. New clients welcome.",
      button: "Book an appointment",
    },
    contact: {
      address: "36 Rue Street, Savannah, GA",
      hours: "Tue–Sat 9am–7pm",
      phone: "(912) 555-0129",
      email: "bonjour@maisonrue.example",
    },
  },
};
