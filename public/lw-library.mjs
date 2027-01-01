import {
  LIBRARY_FEATURES as ids,
  MAX_LIBRARY_FEATURES as max,
  FEATURE_LABELS,
  tooClose,
} from "./feature-labels.js";
import { CURATED_PHOTO_DATA } from "./curated-photos-data.js";
const label = (id) => FEATURE_LABELS[id.replace(/-([^-]+)$/, ":$1")];
export function normalizePicksForSource(values) {
  return [...ids, "booking-embed"].filter((id) => values.includes(id));
}
export function normalizePicks(values) {
  return Array.isArray(values) ? ids.filter((id) => values.includes(id)).slice(0, max) : [];
}
// Only the approved static catalog and bundled CC0 imagery enter sample markup.
const photos = CURATED_PHOTO_DATA.filter((p) => p.industry === "dessert-cafe").map((p) => ({
  title: p.title,
  image: "data:image/webp;base64," + p.variants[0].base64,
}));
const groups = [
  ["All", () => true],
  ["Content", (id) => /^(hero|menu|services)/.test(id)],
  ["Media", (id) => id.startsWith("gallery")],
  ["Trust", (id) => /^(reviews|faq)/.test(id)],
  ["Actions", (id) => /^(booking|hours-map|contact-form|newsletter)/.test(id)],
];
const descriptions = {
  "hero-media": "Photo-led first impression",
  "hero-text": "A prominent message with a clear action",
  "menu-list": "Simple lists with owner-supplied items and prices",
  "menu-table": "Organized items and prices",
  "menu-cards": "Photo-led offerings and prices",
  "services-cards": "Service summaries in cards",
  "services-list": "An easy-to-scan service list",
  "gallery-grid": "Even rows of imagery",
  "gallery-masonry": "Varied photo sizes",
  "gallery-carousel": "Sequential photo viewing",
  "reviews-quotes": "Your real customer reviews",
  "reviews-carousel": "Your real reviews in a slideshow",
  "faq-accordion": "Expandable questions and answers",
  "faq-list": "Visible questions and answers",
  "booking-embed": "Original booking layout; use your own booking link",
  "booking-link": "Link to your own booking or contact page",
  "hours-map-map": "Your business address and location",
  "hours-map-hours": "Your own opening hours",
  "contact-form-form": "Layout only until connected",
  "newsletter-signup": "Layout only until connected",
};
function schematic(id, document) {
  const w = document.createElement("div");
  w.className = "wire";
  w.setAttribute("aria-hidden", "true");
  const f = document.createElement("div");
  let content = "";
  if (id === "hero-media") {
    f.className = "wireframe hero";
    content =
      '<div class="textx"><i class="bar"></i><i class="bar light"></i><i class="cta"></i></div><i class="block"></i>';
  } else if (id === "hero-text") {
    f.className = "wireframe text";
    content = '<i class="bar"></i><i class="bar light"></i><i class="cta"></i>';
  } else if (id.includes("cards") || id.startsWith("gallery")) {
    f.className = "wireframe gallery" + (id.includes("masonry") ? " masonry" : "");
    content = '<div class="gridx"><i></i><i></i><i></i><i></i><i></i><i></i></div>';
  } else if (id.startsWith("booking")) {
    f.className = "wireframe booking";
    content = '<i class="bar"></i><i class="bar light"></i><i class="cta"></i>';
  } else if (id.startsWith("reviews")) {
    f.className = "wireframe review";
    content =
      '<div class="block"><i></i><i></i><i></i></div><div class="block"><i></i><i></i><i></i></div>';
  } else if (id.includes("form") || id.includes("signup")) {
    f.className = "wireframe form";
    content = '<b class="bar"></b><i></i><i></i><b class="cta"></b>';
  } else if (id === "hours-map-map") {
    f.className = "wireframe";
    content = '<i class="map"></i><i class="bar light"></i>';
  } else {
    f.className = "wireframe list";
    content =
      '<div class="rowx"><i class="mini"></i><i class="mini"></i></div><div class="rowx"><i class="mini"></i><i class="mini"></i></div><div class="rowx"><i class="mini"></i><i class="mini"></i></div>';
  }
  f.innerHTML = content;
  w.append(f);
  return w;
}

function sampleLayout(id, n = 0) {
  const photo = (i) => '<img alt="' + photos[i].title + '" src="' + photos[i].image + '">';
  const cols = (a) => '<div class="cols">' + a.join("") + "</div>";
  const line = (a, b) => '<div class="line"><b>' + a + "</b><span>" + b + "</span></div>";
  const heading = (x) => "<h3>" + x + "</h3>",
    cta = (x) => '<span class="cta">' + x + "</span>";
  const cardBox = (x) => '<div class="box">' + x + "</div>";
  const menu = [
    ["Butter croissant", "$4"],
    ["Cookie duo", "$5"],
    ["Cake slice", "$7"],
    ["Strawberry cupcake", "$5"],
  ];
  const services = [
    ["Catering", "Breakfast trays for the whole team."],
    ["Custom cakes", "A centerpiece for your celebration."],
  ];
  const questions = [
    ["Do you take preorders?", "Order a day ahead for morning pickup."],
    ["Is there outdoor seating?", "Our patio opens in spring."],
    ["Do you offer oat milk?", "Yes, ask at the counter."],
  ];
  const reviews = [
    "“The warmest welcome and the flakiest pastry.”",
    "“My favorite stop before work.”",
    "“The strawberry cupcakes were a hit.”",
  ];
  const controls = (len) =>
    '<div class="slideControls"><button data-step="-1" aria-label="Previous slide">←</button><span aria-live="polite">' +
    (n + 1) +
    " of " +
    len +
    '</span><button data-step="1" aria-label="Next slide">→</button></div>';
  const review = (i) =>
    cardBox("<h4>" + reviews[i] + "</h4><small>Illustrative quote " + (i + 1) + "</small>");
  switch (id) {
    case "hero-media":
      return photo(0) + "<br>" + heading("A fresh start, every morning.") + cta("Explore our menu");
    case "hero-text":
      return (
        '<div class="center">SUNDAY STUDIO<br><br>' +
        heading("Good mornings start here.") +
        "Small batches. Slow coffee. A seat by the window.<br>" +
        cta("Plan a visit") +
        "</div>"
      );
    case "menu-list":
      return heading("From the bakery") + menu.map((x) => line(...x)).join("");
    case "menu-table":
      return (
        heading("Bakery menu") +
        "<table><tr><th>Item</th><th>Each</th><th>Pair</th></tr>" +
        menu
          .map(
            ([x, y]) =>
              "<tr><td>" + x + "</td><td>" + y + "</td><td>$" + +y.slice(1) * 2 + "</td></tr>",
          )
          .join("") +
        "</table>"
      );
    case "menu-cards":
      return (
        heading("Today’s bakes") +
        cols(menu.map(([x, y], i) => "<div>" + photo(i) + "<b>" + x + "</b><br>" + y + "</div>"))
      );
    case "services-cards":
      return (
        heading("For your gathering") +
        cols(services.map(([x, y], i) => cardBox(photo(i + 1) + "<h4>" + x + "</h4>" + y)))
      );
    case "services-list":
      return heading("How we can help") + services.map(([x, y]) => line(x, y)).join("");
    case "gallery-grid":
      return heading("In the bakery") + cols(photos.map((_, i) => photo(i)));
    case "gallery-masonry":
      return (
        heading("Our kitchen journal") +
        '<div class="cols mosaic">' +
        [0, 1, 3, 2].map(photo).join("") +
        "</div>"
      );
    case "gallery-carousel":
      return heading("A closer look") + photo(n) + controls(4);
    case "reviews-quotes":
      return heading("From our neighbors") + cols([review(0), review(1)]);
    case "reviews-carousel":
      return heading("What people say") + review(n) + controls(3);
    case "faq-accordion":
      return (
        heading("Before you visit") +
        questions
          .map(([x, y]) => "<details><summary>" + x + "</summary><p>" + y + "</p></details>")
          .join("")
      );
    case "faq-list":
      return (
        heading("Common questions") +
        questions.map(([x, y]) => "<b>" + x + "</b><p>" + y + "</p>").join("")
      );
    case "booking-embed":
    case "booking-link":
      return (
        '<div class="center">' +
        heading("Join us for brunch") +
        "Reserve your favorite table for the weekend.<br>" +
        cta("Book a table") +
        "</div>"
      );
    case "hours-map-map":
      return (
        heading("Find us") +
        '<div class="mapBox"><b>● Sunday Studio</b></div><p>12 Sample Lane · Fictional location</p>'
      );
    case "hours-map-hours":
      return (
        heading("Opening hours") +
        line("Mon – Fri", "7 am – 4 pm") +
        line("Sat – Sun", "8 am – 5 pm")
      );
    case "contact-form-form":
      return (
        heading("Get in touch") +
        '<div class="mockfield">Your name</div><div class="mockfield">Email</div><div class="mockfield">Your message<br><br></div>' +
        cta("Send message")
      );
    case "newsletter-signup":
      return (
        heading("Fresh from the oven") +
        'Get seasonal specials in your inbox.<div class="mockfield">Email address</div>' +
        cta("Subscribe")
      );
    default:
      throw Error("Missing layout " + id);
  }
}
// Keep notes keyed by feature within a single source. Only the customer's
// own text and fixed catalog labels can become part of the prompt.
export function selectedNotes(picks, notes) {
  const result = {};
  for (const id of normalizePicksForSource(picks)) {
    const raw = notes?.[id];
    if (typeof raw !== "string") continue;
    const text = raw.slice(0, 200).trim();
    if (text) result[id] = text;
  }
  return result;
}
export function instructions(picks, notes, refs) {
  const lines = [];
  const add = (name, selected, values) => {
    for (const [id, text] of Object.entries(selectedNotes(selected, values))) {
      lines.push(name + " / " + label(id) + ": " + text.replace(/\s+/g, " "));
    }
  };
  add("Feature Library", picks, notes);
  refs.forEach((r, i) =>
    add((r.kind === "photo" ? "Photo " : "Website ") + (i + 1), r.borrow ?? [], r.notes),
  );
  return lines.length ? "\n\nFeature instructions:\n" + lines.join("\n") : "";
}
export function mountLibrary(doc, read, apply, readNotes, sites) {
  const dialog = doc.getElementById("lw-library");
  if (!dialog?.querySelector) return { refresh() {} };
  const sample = doc.getElementById("lw-sample");
  const open = doc.getElementById("lw-library-open");
  const summary = doc.getElementById("lw-library-summary");
  const note = doc.getElementById("lw-note");
  const field = note.querySelector("textarea");
  let draftNotes = {};
  note.querySelector("[data-close]").onclick = () => note.close();
  function noteButton(id, notes, save) {
    const b = button("", () => {
      note.querySelector("label").textContent = label(id);
      field.value = notes[id] ?? "";
      note.querySelector("[data-save]").onclick = () => {
        const next = field.value.trim();
        if (next) notes[id] = next;
        else delete notes[id];
        note.close();
        updateLabel();
        save?.(id);
      };
      note.showModal();
    });
    b.className = "card-note";
    function updateLabel() {
      b.textContent = notes[id] ? "Edit note ✓" : "+ Add note";
      b.setAttribute("aria-label", (notes[id] ? "Edit note for " : "Add note for ") + label(id));
    }
    updateLabel();
    return b;
  }
  const search = dialog.querySelector("input");
  const cards = dialog.querySelector(".cards");
  const status = doc.getElementById("lw-library-count");
  const button = (name, click) => {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = name;
    b.onclick = click;
    return b;
  };
  let draft = new Set(),
    category = "All";
  const page = doc.getElementById("lw-inspiration");
  const applyButtons = doc.querySelectorAll("[data-apply]");
  const plural = (n) => n + (n === 1 ? " feature" : " features");
  function listChoices() {
    const list = doc.getElementById("lw-choices");
    list.replaceChildren();
    let picked = 0;
    function group(name, picks, notes, drop) {
      const title = doc.createElement("h3");
      title.textContent = name;
      list.append(title);
      for (const id of picks) {
        picked++;
        const row = doc.createElement("div");
        row.className = "lw-choice";
        const text = doc.createElement("span");
        text.textContent = label(id);
        if (notes?.[id]) {
          const small = doc.createElement("small");
          small.textContent = notes[id];
          text.append(small);
        }
        const remove = button("×", () => {
          drop(id);
          (list.querySelector("button") ?? page.querySelector('[aria-selected="true"]')).focus();
        });
        remove.setAttribute("aria-label", "Remove " + label(id) + " from " + name);
        row.append(text, remove);
        list.append(row);
      }
    }
    const refs = sites.list();
    for (const site of refs) {
      group(
        site.label ?? new globalThis.URL(site.url).hostname,
        site.borrow ?? [],
        site.notes,
        (id) => sites.unpick(site, id),
      );
    }
    if (draft.size) group("Feature Library", draft, draftNotes, toggle);
    if (!picked) {
      const empty = doc.createElement("div");
      empty.className = "lw-choices-empty";
      empty.textContent = refs.length
        ? "Select features to borrow, or keep the " +
          (refs.every((r) => r.kind === "photo") ? "photo" : "website") +
          " as overall design inspiration."
        : "Choose features from analyzed websites or Liveward’s library.";
      list.append(empty);
    }
    const count = picked ? plural(picked) + " selected" : "No features selected yet";
    for (const id of ["lw-choice-count", "lw-inspiration-bar-count"])
      doc.getElementById(id).textContent = count;
    // Clearing choices that are already in the idea is still something to use.
    const usable = picked || refs.length || read().length || sites.committed();
    for (const b of applyButtons) b.disabled = sites.checking() || !usable;
  }
  function update() {
    listChoices();
    const full = draft.size >= max;
    for (const box of cards.querySelectorAll("input")) {
      box.checked = draft.has(box.value);
      const card = box.closest(".feature");
      const existing = card.querySelector(".card-note");
      if (!box.checked) existing?.remove();
      else if (!existing) card.append(noteButton(box.value, draftNotes, listChoices));
      box.disabled = full && !box.checked;
      box.closest(".feature").classList.toggle("selected", box.checked);
      box.nextElementSibling.textContent = box.checked ? "Selected" : "Select";
    }
    status.textContent =
      draft.size + " / " + max + " selected" + (full ? ". Remove one to add another." : "");
  }
  function toggle(id) {
    if (draft.has(id)) {
      draft.delete(id);
      delete draftNotes[id];
    } else if (draft.size < max) draft.add(id);
    update();
  }
  function preview(id, source = null) {
    const chosen = source ? source.selected : draft.has(id),
      limit = !source && !chosen && draft.size >= max;
    sample.querySelector("h2").textContent = label(id);
    const demo = sample.querySelector(".demo");
    function show(index) {
      demo.innerHTML = sampleLayout(id, index);
      const len = id === "reviews-carousel" ? 3 : 4;
      for (const b of demo.querySelectorAll("[data-step]")) {
        b.onclick = () => {
          const step = b.dataset.step;
          show((index + Number(step) + len) % len);
          demo.querySelector('[data-step="' + step + '"]').focus();
        };
      }
    }
    show(0);
    sample.querySelector(".samplecopy").textContent =
      (limit ? "Six library features selected. Remove one to add another. " : "") +
      (descriptions[id] ?? "Booking layout") +
      ". Sample content only. Your website will use your own details.";
    const pick = sample.querySelector("[data-pick]");
    pick.disabled = limit;
    pick.textContent = chosen ? "Remove feature" : limit ? "6 of 6 selected" : "Add feature";
    pick.onclick = () => {
      if (source) source.change();
      else toggle(id);
      sample.close();
    };
    sample.showModal();
    sample.scrollTop = 0;
  }
  for (const b of sample.querySelectorAll("[data-close]")) b.onclick = () => sample.close();
  function render() {
    const q = search.value.trim().toLowerCase();
    const match = groups.find(([name]) => name === category)[1];
    cards.replaceChildren();
    for (const id of ids) {
      if (!match(id) || !(label(id) + " " + descriptions[id]).toLowerCase().includes(q)) continue;
      const card = doc.createElement("div");
      card.className = "feature";
      const peek = button("", () => preview(id));
      peek.className = "peek";
      peek.setAttribute("aria-haspopup", "dialog");
      const title = doc.createElement("strong");
      title.textContent = label(id);
      const link = doc.createElement("span");
      link.textContent = "Preview layout";
      peek.append(schematic(id, doc), title, link);
      const row = doc.createElement("label");
      row.className = "pick";
      const box = doc.createElement("input");
      box.type = "checkbox";
      box.value = id;
      box.setAttribute("aria-label", "Select " + label(id));
      box.onchange = () => toggle(id);
      row.append(box, doc.createElement("span"));
      card.append(peek, row);
      cards.append(card);
    }
    doc.getElementById("lw-library-found").textContent = plural(cards.childElementCount);
    if (!cards.childElementCount)
      cards.textContent = "No matching features. Try another search or category.";
    for (const b of dialog.querySelectorAll(".filters button")) {
      const active = b.textContent === category;
      b.setAttribute("aria-pressed", String(active));
      b.classList.toggle("active", active);
    }
    update();
  }
  for (const [name] of groups)
    dialog.querySelector(".filters").append(
      button(name, () => {
        category = name;
        render();
      }),
    );
  search.oninput = render;
  const snapshot = (picks, notes) =>
    JSON.stringify([normalizePicks([...picks]), selectedNotes([...picks], notes)]);
  // Staged choices from an earlier visit are picked up where they were left.
  function begin(resume = false) {
    if (!resume) {
      draft = new Set(read());
      draftNotes = selectedNotes(read(), readNotes());
    }
    category = "All";
    search.value = "";
    render();
  }
  return {
    begin,
    changed: () => snapshot(draft, draftNotes) !== snapshot(read(), readNotes()),
    commit() {
      apply(normalizePicks([...draft]), draftNotes);
    },
    showDetected(parent, detected, selected, change, notes, save, source = "website") {
      const group = doc.createElement("fieldset");
      group.className = "lw-detected";
      const title = doc.createElement("legend");
      title.textContent = detected.length
        ? "Choose features from this " + source
        : source === "photo"
          ? "Its colors and mood guide your design. For layouts, try the Feature Library."
          : "No specific features found. Try the Feature Library.";
      group.append(title);
      if (!detected.length) group.append(button("Browse Feature Library", () => open.click()));
      const warning = doc.createElement("p");
      warning.setAttribute("role", "status");
      const warn = () => {
        warning.textContent = tooClose(selected.length, detected.length)
          ? "You've picked a lot of this " +
            (source === "website" ? "site" : source) +
            ", so Liveward will aim for different colors, fonts and section order to keep your site your own. Check the preview."
          : "";
        warning.hidden = !warning.textContent;
      };
      warn();
      group.append(warning);
      for (const id of detected) {
        const item = doc.createElement("div");
        const drawNote = () => {
          item.querySelector(".card-note")?.remove();
          if (selected.includes(id)) {
            item.append(
              noteButton(id, notes, (saved) => {
                save(saved);
                listChoices();
              }),
            );
          } else delete notes[id];
        };
        const b = button("", () =>
          preview(id, {
            selected: selected.includes(id),
            change: () => {
              change(id);
              warn();
              listChoices();
              drawNote();
              b.setAttribute("aria-pressed", String(selected.includes(id)));
              b.textContent = label(id) + (selected.includes(id) ? " ✓" : " · Preview layout");
            },
          }),
        );
        b.textContent = label(id) + (selected.includes(id) ? " ✓" : " · Preview layout");
        b.setAttribute("aria-haspopup", "dialog");
        b.setAttribute("aria-pressed", String(selected.includes(id)));
        item.append(b);
        drawNote();
        group.append(item);
      }
      parent.append(group);
    },
    refresh() {
      const selected = read();
      open.textContent = "Browse Feature Library →";
      if (!page.hidden) listChoices();
      summary.replaceChildren();
      summary.hidden = !selected.length;
      for (const id of selected) {
        const remove = button(label(id) + " ×", () => {
          draft.delete(id);
          delete draftNotes[id];
          apply(
            read().filter((v) => v !== id),
            readNotes(),
          );
          open.focus();
        });
        remove.setAttribute("aria-label", "Remove " + label(id));
        const row = doc.createElement("div");
        row.className = "lw-pick-row";
        row.append(
          remove,
          noteButton(id, readNotes(), () => {
            const values = read();
            if (draft.has(id)) draftNotes[id] = readNotes()[id] ?? "";
            apply(values, readNotes());
            summary.querySelectorAll(".card-note")[values.indexOf(id)]?.focus();
          }),
        );
        summary.append(row);
      }
    },
  };
}
