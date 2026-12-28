// Kevin (Muse) #180 direct visual section selection — local, 2026-12-26.
// Pure selection model over the #69 manifest section list: preview
// tap/click (nearest data-section-id ancestor), list selection, and
// keyboard (arrows/Home/End/Enter/Escape) with roving tabindex.
// Fixture only: NOT wired into Studio/preview, NOT pushed. Selection
// never discards an unsaved preview silently — changing section while
// previewing returns requiresCancel for the caller to confirm first.
export function createSectionSelection({
  sections = [],
  selectedId = null,
  state = "editing",
} = {}) {
  const ids = sections.map((s) => s?.id);
  const enabled =
    state !== "unsupported" &&
    state !== "applying" &&
    ids.length > 0 &&
    ids.every((id) => typeof id === "string" && id) &&
    new Set(ids).size === ids.length;
  let selected = ids.includes(selectedId) ? selectedId : (ids[0] ?? null);
  let focused = selected;
  const result = (changed) => ({ selectedId: selected, focusedId: focused, changed });
  function select(id) {
    if (!enabled || !ids.includes(id)) return { ...result(false), rejected: true };
    if (id === selected) {
      focused = id;
      return result(false);
    }
    if (state === "previewing") return { ...result(false), requiresCancel: true, pendingId: id };
    selected = id;
    focused = id;
    return result(true);
  }
  return {
    get selectedId() {
      return selected;
    },
    get focusedId() {
      return focused;
    },
    get enabled() {
      return enabled;
    },
    // Preview click: caller passes ancestor data-section-id values,
    // nearest first; first known id wins, unknown ids are ignored.
    selectFromPreview(ancestorIds = []) {
      const hit = ancestorIds.find((id) => ids.includes(id));
      return hit ? select(hit) : { ...result(false), rejected: true };
    },
    selectFromList: select,
    key(name) {
      if (!enabled) return { ...result(false), rejected: true };
      const i = Math.max(0, ids.indexOf(focused ?? selected));
      const move = (j) => {
        focused = ids[Math.min(ids.length - 1, Math.max(0, j))];
        return result(false);
      };
      switch (name) {
        case "ArrowDown":
        case "ArrowRight":
          return move(i + 1);
        case "ArrowUp":
        case "ArrowLeft":
          return move(i - 1);
        case "Home":
          return move(0);
        case "End":
          return move(ids.length - 1);
        case "PageDown":
          return move(i + 5);
        case "PageUp":
          return move(i - 5);
        case "Enter":
        case " ":
          return select(focused);
        case "Escape":
          focused = selected;
          return result(false);
        default: {
          // Typeahead: single printable char cycles focus to the next
          // section whose label starts with it (listbox pattern).
          if (typeof name === "string" && name.length === 1 && name.trim()) {
            const start = i + 1;
            for (let k = 0; k < ids.length; k++) {
              const j = (start + k) % ids.length;
              const label = sections[j]?.label ?? sections[j]?.id ?? "";
              if (String(label).toLowerCase().startsWith(name.toLowerCase())) return move(j);
            }
          }
          return { ...result(false), rejected: true };
        }
      }
    },
    // Roving-tabindex listbox rows for the section list UI.
    rows() {
      return sections.map((s) => ({
        id: s?.id,
        label: typeof s?.label === "string" && s.label ? s.label : s?.id,
        selected: s?.id === selected,
        focused: s?.id === focused,
        tabIndex: enabled && s?.id === focused ? 0 : -1,
        ariaSelected: s?.id === selected,
        disabled: !enabled,
      }));
    },
    announcement() {
      if (!enabled) return "";
      const s = sections.find((x) => x?.id === selected);
      return s
        ? `${typeof s.label === "string" && s.label ? s.label : s.id} section selected.`
        : "";
    },
  };
}
