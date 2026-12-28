// Kevin (Muse) #69 joined-mount fixture backend — local, 2026-12-26.
// Synthetic double of Claude #244 successor ee8ba5b contract as relayed
// (Dot scoped accept). NOT the production API, no real HTTP/D1.
// Aligned 2026-12-26 late run to the verified #244 head 79d4ebb /
// successor ee8ba5b shapes: bare {error:"conflict"} (no current-state
// fields — reload reads GET history), operations lookup
// {status:"recorded"|"not_recorded"} (apply only), distinct
// nothing_to_undo (successor, unpushed), first-Save-only section
// revision (later whole-revision Save = 400 invalid_request).
// emitNothingToUndoCode:false still pins the pre-successor gap.
export const fixtureSections = () => [
  { id: "hero", kind: "hero", fields: { title: "Old heading", subtitle: "Sub" } },
  { id: "contact", kind: "contact", fields: { title: "Contact", body: "Call us" } },
];
export const renderSections = (sections) =>
  sections.map((s) => `<section id="${s.id}"><h2>${s.fields.title}</h2></section>`).join("");

export function createFixtureBackend({ structured = true, emitNothingToUndoCode = true } = {}) {
  const revisions = structured ? [] : [{ id: "rev-legacy", html: "<p>legacy page</p>" }];
  let index = structured ? -1 : 0;
  let draftVersion = structured ? 0 : 1;
  let revSeq = 0;
  const receipts = new Map();
  const applyReceipts = new Map();
  const calls = [];
  const conflict = () => ({ status: 409, body: { error: "conflict" } }); // bare, as #244
  const validate = ({ sectionId, changes }) => {
    const section = revisions[index].sections.find((s) => s.id === sectionId);
    if (!section)
      return {
        status: 400,
        body: { error: "invalid_edit", code: "unknown_section", field: sectionId },
      };
    for (const [field, value] of Object.entries(changes ?? {})) {
      if (field === "heading")
        return { status: 400, body: { error: "invalid_edit", code: "unknown_field", field } };
      if (typeof value !== "string" || !value.trim())
        return { status: 400, body: { error: "invalid_edit", code: "empty_field", field } };
      if (/[<>]/.test(value))
        return { status: 400, body: { error: "invalid_edit", code: "markup_field", field } };
    }
    return null;
  };
  const backend = {
    calls,
    hooks: {},
    get draftVersion() {
      return draftVersion;
    },
    get revisionId() {
      return revisions[index]?.id ?? null;
    },
    get sections() {
      return structuredClone(revisions[index]?.sections ?? []);
    },
    posts: (path) => calls.filter((c) => c.method === "POST" && c.path === path),

    // POST /api/generate {prompt, structured:true} completed body.
    // Plain-HTML path (structured:false) returns html with no revision:
    // the honest fallback, never dressed up as section-editable.
    generateBody() {
      if (!structured) return { status: "completed", html: "<p>legacy page</p>" };
      const sections = fixtureSections();
      return {
        status: "completed",
        html: renderSections(sections),
        revision: { id: "draft", sectionContractVersion: 1, sections },
      };
    },
    // Project read: section revision WITHOUT html (adapter must fetch
    // GET revisions/{r} for exact html before adopting it).
    projectRead() {
      const rev = revisions[index];
      return {
        draftVersion,
        revision: {
          id: rev.id,
          sectionContractVersion: 1,
          sections: structuredClone(rev.sections),
        },
      };
    },
    // Another actor/tab advances the draft (conflict setup).
    externalAdvance(title = "Changed elsewhere") {
      const next = structuredClone(revisions[index].sections);
      next.find((s) => s.id === "hero").fields.title = title;
      revisions.length = index + 1;
      revisions.push({ id: `rev-${++revSeq}`, sections: next });
      index += 1;
      draftVersion += 1;
      return revisions[index].id;
    },
    async transport(call) {
      calls.push(structuredClone(call));
      if (backend.hooks.onCall) {
        const override = await backend.hooks.onCall(call, () => backend.handle(call));
        if (override !== undefined) return override;
      }
      return backend.handle(call);
    },
    handle({ method, path, body }) {
      if (method === "GET" && path.startsWith("revisions/")) {
        const rev = revisions.find((r) => r.id === decodeURIComponent(path.slice(10)));
        if (!rev) return { status: 404, body: { error: "revision_not_found" } };
        if (!structured)
          return {
            status: 200,
            body: {
              projectId: "p1",
              revisionId: rev.id,
              revision: { id: rev.id, document: rev.html },
              html: rev.html,
            },
          };
        return {
          status: 200,
          body: {
            projectId: "p1",
            revisionId: rev.id,
            revision: { sectionContractVersion: 1, sections: structuredClone(rev.sections) },
            html: renderSections(rev.sections),
          },
        }; // no draftVersion (#244)
      }
      if (method === "GET" && path === "history") {
        return {
          status: 200,
          body: {
            projectId: "p1",
            revisionId: revisions[index]?.id ?? null,
            draftVersion,
            revisions: revisions.map((r) => ({ revisionId: r.id, createdAt: 0 })),
          },
        };
      }
      if (method === "GET" && path.startsWith("draft/operations/")) {
        // Apply only on #244: undo/first-save receipts are NOT here.
        const receipt = applyReceipts.get(decodeURIComponent(path.slice(17)));
        return receipt
          ? {
              status: 200,
              body: {
                status: "recorded",
                revisionId: receipt.revisionId,
                draftVersion: receipt.draftVersion,
              },
            }
          : { status: 200, body: { status: "not_recorded" } };
      }
      if (method === "POST" && path === "draft") {
        // first Save
        if (receipts.has(body.operationId))
          return { status: 200, body: receipts.get(body.operationId) };
        if (
          body.baseRevisionId !== null ||
          body.draftVersion !== 0 ||
          !Array.isArray(body.revision?.sections)
        )
          return { status: 400, body: { error: "invalid_request" } }; // first-Save-only (ee8ba5b)
        revisions.push({
          id: `rev-${++revSeq}`,
          sections: structuredClone(body.revision.sections),
        });
        index = revisions.length - 1;
        draftVersion = 1;
        const receipt = {
          operationId: body.operationId,
          revisionId: revisions[index].id,
          draftVersion,
        };
        receipts.set(body.operationId, receipt);
        return { status: 200, body: receipt };
      }
      if (method === "POST" && path === "draft/section-preview") {
        if (!structured) return { status: 409, body: { error: "not_structured" } };
        if (body.baseRevisionId !== revisions[index].id) return conflict();
        const bad = validate(body);
        if (bad) return bad;
        const candidate = structuredClone(revisions[index].sections);
        Object.assign(candidate.find((s) => s.id === body.sectionId).fields, body.changes);
        return {
          status: 200,
          body: { revision: { sections: candidate }, html: renderSections(candidate) },
        };
      }
      if (method === "POST" && path === "draft/section") {
        if (receipts.has(body.operationId))
          return { status: 200, body: receipts.get(body.operationId) };
        if (body.baseRevisionId !== revisions[index].id || body.draftVersion !== draftVersion)
          return conflict();
        const bad = validate(body);
        if (bad) return bad;
        const next = structuredClone(revisions[index].sections);
        Object.assign(next.find((s) => s.id === body.sectionId).fields, body.changes);
        revisions.length = index + 1;
        revisions.push({ id: `rev-${++revSeq}`, sections: next });
        index += 1;
        draftVersion += 1;
        const receipt = {
          operationId: body.operationId,
          revisionId: revisions[index].id,
          draftVersion,
        };
        receipts.set(body.operationId, receipt);
        applyReceipts.set(body.operationId, receipt);
        return { status: 200, body: receipt };
      }
      if (method === "POST" && path === "draft/undo") {
        if (receipts.has(body.operationId))
          return { status: 200, body: receipts.get(body.operationId) };
        if (body.revisionId !== revisions[index].id || body.draftVersion !== draftVersion)
          return conflict();
        if (index === 0)
          return { status: 409, body: emitNothingToUndoCode ? { error: "nothing_to_undo" } : {} };
        index -= 1;
        draftVersion += 1;
        const receipt = {
          operationId: body.operationId,
          revisionId: revisions[index].id,
          draftVersion,
        };
        receipts.set(body.operationId, receipt);
        return { status: 200, body: receipt };
      }
      return { status: 404, body: { error: "unknown_route", path } };
    },
  };
  return backend;
}
