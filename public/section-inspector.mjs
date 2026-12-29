// Liveward Editor #69 — direct-selection inspector logic (LOCAL increment).
//
// Pure, DOM-free model for P1-1 in kevin-69-v8-gap-closure-20261228.md:
// select section / text / button / link / photo in the preview, show the
// matching inspector (desktop) or sheet (mobile) with identical semantics,
// keyboard traversal equivalent to pointer selection, focus restored on
// close, and honest unsupported states.
//
// Honesty rules baked in (no fake states):
//  - A field is editable ONLY if the host declares it in node.editableFields
//    AND it is in the catalog for that type. Undeclared capability is shown
//    as unavailable, never as a working control.
//  - validateEdit() never persists and never claims "Saved"; it returns
//    persistence: "none-local-model". Saving is the host's Apply/receipt flow.
//  - Unsupported node types are selectable-for-explanation (so keyboard users
//    can discover them) but expose zero editable fields and explicit copy.
//  - Focus return is a descriptor for the host to apply to the real DOM;
//    this module does not pretend to have moved focus itself.
//
// Switch OFF / draft / not live. No branch, checkout, push, or post.

export const SUPPORTED_TYPES = Object.freeze(["section", "text", "button", "link", "photo"]);

// Host vocabulary aliases seen in the V8 journey ("heading", photo "image").
// The original type is preserved on the node; only the kind is normalised.
const TYPE_ALIASES = Object.freeze({ heading: "text", image: "photo" });

export const FIELD_CATALOG = Object.freeze({
  section: Object.freeze(["label", "background", "spacing", "visibility"]),
  text: Object.freeze(["content", "level", "alignment"]),
  button: Object.freeze(["label", "href", "style"]),
  link: Object.freeze(["label", "href"]),
  photo: Object.freeze(["photo", "alt", "caption"]),
});

const TYPE_LABELS = Object.freeze({
  section: "Section",
  text: "Text",
  button: "Button",
  link: "Link",
  photo: "Photo",
});

// V8 sheet breakpoint from the gap packet P1-2 (<=760px). Presentation only:
// inspector and sheet share the exact same selection/inspector payload.
export const SHEET_BREAKPOINT_PX = 760;

const SELECTION_ORIGINS = new Set(["pointer", "keyboard", "list", "programmatic"]);

function normaliseKind(type) {
  if (typeof type !== "string" || type.trim() === "") return null;
  const t = type.trim().toLowerCase();
  if (SUPPORTED_TYPES.includes(t)) return t;
  return TYPE_ALIASES[t] ?? null;
}

function normaliseNode(raw, index) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError(`nodes[${index}] must be an object`);
  }
  if (typeof raw.id !== "string" || raw.id.trim() === "") {
    throw new TypeError(`nodes[${index}] must have a non-empty string id`);
  }
  if (typeof raw.type !== "string" || raw.type.trim() === "") {
    throw new TypeError(`node "${raw.id}" must have a non-empty string type`);
  }
  const kind = normaliseKind(raw.type);
  const declared = Array.isArray(raw.editableFields)
    ? [...new Set(raw.editableFields.filter((f) => typeof f === "string"))]
    : null; // null = host declared nothing; distinct from "declared none".
  const catalog = kind ? FIELD_CATALOG[kind] : [];
  return Object.freeze({
    id: raw.id,
    type: raw.type,
    kind, // null => unsupported type
    label: typeof raw.label === "string" && raw.label.trim() !== "" ? raw.label : null,
    parentId: typeof raw.parentId === "string" ? raw.parentId : null,
    disabled: raw.disabled === true,
    hidden: raw.hidden === true,
    decorative: raw.decorative === true,
    declaredFields: declared === null ? null : Object.freeze(declared),
    editableFields: Object.freeze(
      declared === null ? [] : declared.filter((f) => catalog.includes(f)),
    ),
    unsupportedFields: Object.freeze(
      declared === null ? [] : declared.filter((f) => !catalog.includes(f)),
    ),
  });
}

function displayLabel(node) {
  return node.label ?? TYPE_LABELS[node.kind] ?? node.type;
}

export function validateHref(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, error: "Enter a link destination." };
  }
  const href = value.trim();
  // Control/space tricks (e.g. "java\tscript:") must not slip past the scheme check.
  // eslint-disable-next-line no-control-regex -- intentional control-character smuggling guard
  if (/[\u0000-\u0020]/.test(href)) {
    return { ok: false, error: "Link destination must not contain spaces or control characters." };
  }
  if (
    href.startsWith("#") ||
    href.startsWith("/") ||
    href.startsWith("./") ||
    href.startsWith("../")
  ) {
    return { ok: true, value: href };
  }
  const scheme = href.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (!scheme) return { ok: true, value: href }; // bare relative path
  if (["https", "http", "mailto", "tel"].includes(scheme[1].toLowerCase())) {
    return { ok: true, value: href };
  }
  return { ok: false, error: `Link destinations starting with "${scheme[1]}:" are not allowed.` };
}

export function createInspectorModel(options = {}) {
  const wrapTraversal = options.wrapTraversal !== false; // default: wrap
  const pageSize =
    Number.isInteger(options.pageSize) && options.pageSize > 0 ? options.pageSize : 5;

  let nodes = [];
  let byId = new Map();
  let selectedId = null;
  let focusId = null; // roving-focus cursor; may differ from selection until activated
  let returnFocusId = null; // host DOM id to restore focus to on close
  let origin = null;
  const listeners = new Set();

  function loadNodes(rawNodes) {
    if (!Array.isArray(rawNodes)) throw new TypeError("nodes must be an array");
    const normalised = rawNodes.map(normaliseNode);
    const seen = new Set();
    for (const node of normalised) {
      if (seen.has(node.id)) throw new TypeError(`duplicate node id "${node.id}"`);
      seen.add(node.id);
    }
    nodes = normalised;
    byId = new Map(normalised.map((n) => [n.id, n]));
  }
  loadNodes(options.nodes ?? []);

  // Traversable = visible and not disabled. Unsupported types stay in the
  // order so they are discoverable and explain themselves (honest state),
  // instead of silently vanishing from keyboard reach.
  const traversable = () => nodes.filter((n) => !n.hidden && !n.disabled);
  const isTraversable = (node) => Boolean(node) && !node.hidden && !node.disabled;

  function emit(event) {
    for (const listener of [...listeners]) listener(Object.freeze({ ...event }));
  }

  function focusReturnDescriptor(reason) {
    if (!returnFocusId) return null; // never invent a focus target
    return Object.freeze({
      targetId: returnFocusId,
      shouldRestore: true,
      verifyInHost: true, // host must confirm the element still exists/is visible
      reason,
    });
  }

  function ancestorsOf(node) {
    const chain = [];
    const guard = new Set([node.id]);
    let cursor = node.parentId ? byId.get(node.parentId) : null;
    while (cursor && !guard.has(cursor.id)) {
      guard.add(cursor.id);
      chain.unshift(cursor);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : null;
    }
    return chain;
  }

  function inspectorFor(node) {
    const supported = node.kind !== null;
    const canEdit = supported && node.editableFields.length > 0;
    let status;
    let message;
    if (!supported) {
      status = "unsupported";
      message = `${displayLabel(node)} (${node.type}) can't be edited here yet. Nothing was changed.`;
    } else if (node.declaredFields === null) {
      status = "no-controls-declared";
      message = `Editing controls for this ${TYPE_LABELS[node.kind].toLowerCase()} aren't available yet. Nothing was changed.`;
    } else if (!canEdit) {
      status = "read-only";
      message = `This ${TYPE_LABELS[node.kind].toLowerCase()} is read-only here. Nothing was changed.`;
    } else {
      status = "editable";
      message = null;
    }
    return Object.freeze({
      nodeId: node.id,
      type: node.type,
      kind: node.kind,
      title: displayLabel(node),
      status,
      canEdit,
      editableFields: node.editableFields,
      unsupportedFields: node.unsupportedFields,
      catalogFields: supported ? FIELD_CATALOG[node.kind] : Object.freeze([]),
      message,
      breadcrumb: Object.freeze(
        ancestorsOf(node).map((a) =>
          Object.freeze({ id: a.id, kind: a.kind, title: displayLabel(a) }),
        ),
      ),
    });
  }

  function snapshot() {
    const selected = selectedId ? byId.get(selectedId) : null;
    return Object.freeze({
      selectedId,
      focusId,
      origin,
      inspector: selected ? inspectorFor(selected) : null,
      returnFocusId,
    });
  }

  function select(id, opts = {}) {
    const node = byId.get(id);
    if (!node) return Object.freeze({ ok: false, reason: "not-found", selectedId });
    if (node.hidden) return Object.freeze({ ok: false, reason: "hidden", selectedId });
    if (node.disabled) return Object.freeze({ ok: false, reason: "disabled", selectedId });
    const nextOrigin = SELECTION_ORIGINS.has(opts.origin) ? opts.origin : "programmatic";
    const changed = selectedId !== id;
    selectedId = id;
    focusId = id;
    origin = nextOrigin;
    // Keep the original return target across re-selection unless the host
    // supplies a new one; clearing requires an explicit null.
    if (Object.prototype.hasOwnProperty.call(opts, "returnFocusId")) {
      returnFocusId =
        typeof opts.returnFocusId === "string" && opts.returnFocusId !== ""
          ? opts.returnFocusId
          : null;
    }
    if (changed) emit({ type: "selection-changed", selectedId, origin });
    return Object.freeze({
      ok: true,
      changed,
      selectedId,
      inspector: inspectorFor(node),
    });
  }

  function close(reason = "close") {
    if (selectedId === null) {
      return Object.freeze({ ok: true, closed: false, focusReturn: null });
    }
    const focusReturn = focusReturnDescriptor(reason);
    selectedId = null;
    origin = null;
    returnFocusId = null;
    // focusId intentionally retained: roving tabindex stays where the user was.
    emit({ type: "closed", reason, focusReturn });
    return Object.freeze({ ok: true, closed: true, focusReturn });
  }

  function moveFocus(delta, { activate = false } = {}) {
    const list = traversable();
    if (list.length === 0) return Object.freeze({ ok: false, reason: "empty", focusId });
    const current = list.findIndex((n) => n.id === focusId);
    let nextIndex;
    if (current === -1) {
      nextIndex = delta >= 0 ? 0 : list.length - 1;
    } else if (wrapTraversal) {
      nextIndex = (((current + delta) % list.length) + list.length) % list.length;
    } else {
      nextIndex = Math.min(list.length - 1, Math.max(0, current + delta));
    }
    focusId = list[nextIndex].id;
    if (activate) select(focusId, { origin: "keyboard" });
    return Object.freeze({ ok: true, focusId, index: nextIndex, total: list.length });
  }

  function focusEdge(edge, { activate = false } = {}) {
    const list = traversable();
    if (list.length === 0) return Object.freeze({ ok: false, reason: "empty", focusId });
    const index = edge === "first" ? 0 : list.length - 1;
    focusId = list[index].id;
    if (activate) select(focusId, { origin: "keyboard" });
    return Object.freeze({ ok: true, focusId, index, total: list.length });
  }

  // Keyboard contract for the selection list / preview overlay. Returns
  // { handled } so the host knows whether to preventDefault. Tab is never
  // trapped: it is the user's way out, and focus return happens on Escape/close.
  function handleKey(key, opts = {}) {
    if (typeof opts.currentFocusId === "string" && isTraversable(byId.get(opts.currentFocusId))) {
      focusId = opts.currentFocusId;
    }
    const activate = opts.activateOnMove === true;
    switch (key) {
      case "ArrowDown":
      case "ArrowRight":
        return Object.freeze({ handled: true, action: "next", ...moveFocus(1, { activate }) });
      case "ArrowUp":
      case "ArrowLeft":
        return Object.freeze({ handled: true, action: "previous", ...moveFocus(-1, { activate }) });
      case "Home":
        return Object.freeze({
          handled: true,
          action: "first",
          ...focusEdge("first", { activate }),
        });
      case "End":
        return Object.freeze({ handled: true, action: "last", ...focusEdge("last", { activate }) });
      case "PageDown":
        return Object.freeze({
          handled: true,
          action: "page-next",
          ...moveFocus(pageSize, { activate }),
        });
      case "PageUp":
        return Object.freeze({
          handled: true,
          action: "page-previous",
          ...moveFocus(-pageSize, { activate }),
        });
      case "Enter":
      case " ": {
        if (!focusId || !isTraversable(byId.get(focusId))) {
          return Object.freeze({
            handled: false,
            action: "activate",
            ok: false,
            reason: "no-focus",
          });
        }
        const result = select(focusId, { origin: "keyboard" });
        return Object.freeze({ handled: true, action: "activate", ...result });
      }
      case "Escape": {
        const result = close("escape");
        return Object.freeze({ handled: result.closed, action: "close", ...result });
      }
      default:
        return Object.freeze({ handled: false, action: null });
    }
  }

  function selectParent(opts = {}) {
    const selected = selectedId ? byId.get(selectedId) : null;
    if (!selected?.parentId) {
      return Object.freeze({ ok: false, reason: "no-parent", selectedId });
    }
    return select(selected.parentId, { origin: opts.origin ?? "keyboard" });
  }

  // Replace the node set (e.g. after reopen/Apply). A selection that no
  // longer exists or is no longer traversable is cleared honestly with a
  // focus-return descriptor — never left pointing at a stale node.
  function setNodes(rawNodes) {
    loadNodes(rawNodes);
    let cleared = null;
    if (selectedId && !isTraversable(byId.get(selectedId))) {
      cleared = Object.freeze({
        reason: byId.has(selectedId) ? "selection-unavailable" : "selection-removed",
        previousSelectedId: selectedId,
        focusReturn: focusReturnDescriptor("selection-removed"),
      });
      selectedId = null;
      origin = null;
      returnFocusId = null;
      emit({ type: "closed", ...cleared });
    }
    if (focusId && !isTraversable(byId.get(focusId))) {
      focusId = traversable()[0]?.id ?? null;
    }
    return Object.freeze({ ok: true, cleared, state: snapshot() });
  }

  function validateEdit(id, field, value) {
    const base = { persistence: "none-local-model", saved: false };
    const node = byId.get(id);
    if (!node)
      return Object.freeze({ ok: false, errors: ["That item no longer exists."], ...base });
    if (node.kind === null) {
      return Object.freeze({
        ok: false,
        errors: [`${displayLabel(node)} (${node.type}) can't be edited here yet.`],
        ...base,
      });
    }
    if (!node.editableFields.includes(field)) {
      return Object.freeze({
        ok: false,
        errors: [
          `"${field}" isn't an editable control for this ${TYPE_LABELS[node.kind].toLowerCase()}.`,
        ],
        ...base,
      });
    }
    const errors = [];
    let normalised = value;
    if (field === "href") {
      const result = validateHref(value);
      if (!result.ok) errors.push(result.error);
      else normalised = result.value;
    } else if (field === "label" || field === "content") {
      if (typeof value !== "string" || value.trim() === "") {
        errors.push(field === "label" ? "Enter a label." : "Enter some text.");
      } else normalised = value.trim();
    } else if (field === "alt") {
      if (typeof value !== "string") errors.push("Describe the photo, or mark it decorative.");
      else if (value.trim() === "" && !node.decorative) {
        errors.push("Describe the photo, or mark it decorative.");
      } else normalised = value.trim();
    } else if (field === "level") {
      if (![1, 2, 3].includes(value)) errors.push("Heading level must be 1, 2, or 3.");
    } else if (field === "alignment") {
      if (!["left", "center", "right"].includes(value)) {
        errors.push("Alignment must be left, center, or right.");
      }
    } else if (field === "visibility") {
      if (!["visible", "hidden"].includes(value))
        errors.push("Visibility must be visible or hidden.");
    }
    // background/spacing/style/photo/caption: host-owned value shapes; this
    // model only checks presence, it does not invent a value grammar.
    else if (value === null || value === undefined || value === "") {
      errors.push(`Choose a value for "${field}".`);
    }
    return Object.freeze({
      ok: errors.length === 0,
      errors: Object.freeze(errors),
      ...(errors.length === 0 ? { value: normalised } : {}),
      ...base,
    });
  }

  function listItems() {
    const list = traversable();
    const rovingId = isTraversable(byId.get(focusId)) ? focusId : (list[0]?.id ?? null);
    return Object.freeze(
      list.map((node) =>
        Object.freeze({
          id: node.id,
          kind: node.kind,
          title: displayLabel(node),
          supported: node.kind !== null,
          selected: node.id === selectedId,
          tabIndex: node.id === rovingId ? 0 : -1,
          aria: Object.freeze({
            role: "option",
            "aria-selected": node.id === selectedId,
            "aria-label":
              node.kind === null
                ? `${displayLabel(node)}, ${node.type}, can't be edited here yet`
                : `${displayLabel(node)}, ${TYPE_LABELS[node.kind].toLowerCase()}`,
          }),
        }),
      ),
    );
  }

  function presentation(viewportWidthPx) {
    const width = Number(viewportWidthPx);
    const surface = Number.isFinite(width) && width <= SHEET_BREAKPOINT_PX ? "sheet" : "inspector";
    const selected = selectedId ? byId.get(selectedId) : null;
    return Object.freeze({
      surface,
      // Identical payload on both surfaces: sheet is not a reduced editor.
      inspector: selected ? inspectorFor(selected) : null,
    });
  }

  return Object.freeze({
    select,
    close,
    handleKey,
    selectParent,
    setNodes,
    validateEdit,
    listItems,
    presentation,
    getState: snapshot,
    getInspector: () => snapshot().inspector,
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
