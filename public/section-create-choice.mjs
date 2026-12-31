// Editable-sections choice on Create (#69 release review, Dec 31).
// Section-based Create is opt-in: an unchecked box, shown only while
// section editing is on, on both Create surfaces (the landing consent dialog
// and the Studio Create row). It explains the simpler layout and the
// Save-first rule before anything is sent. Free-form Create stays the
// default. Each Create reads the choice once and clears it, so every
// section-based Create is an explicit choice.
export const SECTION_CHOICE_IDS = Object.freeze(["lw-sections-choice", "sectionsChoice"]);

const boxes = (doc) =>
  SECTION_CHOICE_IDS.map((id) => doc?.getElementById?.(id)).filter(
    (el) => el && el.type === "checkbox",
  );

// Shows the choice only when section editing is on; never checks it.
export async function mountSectionCreateChoice({ doc, loadFlag } = {}) {
  let on = false;
  try {
    on = (await loadFlag?.()) === true;
  } catch {
    on = false;
  }
  for (const box of boxes(doc)) {
    box.checked = false;
    const wrap = box.closest?.("[data-section-choice]");
    if (wrap) wrap.hidden = !on;
  }
  return on;
}

// True when the person ticked a visible box; clears every box either way.
export function takeSectionCreateChoice(doc) {
  let chosen = false;
  for (const box of boxes(doc)) {
    const wrap = box.closest?.("[data-section-choice]");
    if (box.checked && !(wrap && wrap.hidden)) chosen = true;
    box.checked = false;
  }
  return chosen;
}
