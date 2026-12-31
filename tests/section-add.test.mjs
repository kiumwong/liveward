// #281 Components / Add section: server-minted section on a structured
// revision. Pure-function coverage; route wiring mirrors applySection.
import assert from "node:assert/strict";
import test from "node:test";
import { addSection, ADDABLE_SECTION_KINDS } from "../src/workspace/section-edit.mjs";
import { revisionHtml } from "../src/workspace/section-edit.mjs";

const base = () => ({
  id: "rev-base",
  sectionContractVersion: 1,
  sections: [
    { id: "header", kind: "header", fields: { title: "Bakery" } },
    { id: "hero", kind: "hero", fields: { title: "Fresh bread", body: "Daily." } },
    { id: "footer", kind: "footer", fields: { title: "Bakery", body: "Open daily." } },
  ],
});

test("addSection inserts before the footer with starter text", () => {
  const result = addSection(base(), "services");
  assert.equal(result.ok, true);
  assert.equal(result.sectionId, "services");
  assert.deepEqual(
    result.revision.sections.map((s) => s.id),
    ["header", "hero", "services", "footer"],
  );
  const added = result.revision.sections[2];
  assert.equal(added.kind, "services");
  assert.ok(added.fields.title.trim());
  assert.ok(added.fields.body.trim());
  assert.match(revisionHtml({ ...result.revision, id: "rev-candidate" }), /Our services/);
});

test("addSection mints unique ids on repeat adds", () => {
  const first = addSection(base(), "about");
  const second = addSection(first.revision, "about");
  assert.equal(second.ok, true);
  assert.equal(second.sectionId, "about-2");
});

test("addSection refuses structural and unknown kinds", () => {
  for (const kind of ["header", "hero", "footer", "nope", "", null, 42]) {
    assert.deepEqual(addSection(base(), kind), { ok: false, code: "invalid_kind" });
  }
  assert.deepEqual([...ADDABLE_SECTION_KINDS], ["services", "menu", "about", "gallery", "contact"]);
});

test("addSection appends when there is no footer and enforces the cap", () => {
  const noFooter = base();
  noFooter.sections = noFooter.sections.slice(0, 2);
  const appended = addSection(noFooter, "contact");
  assert.equal(appended.revision.sections.at(-1).id, "contact");
  const full = base();
  full.sections = Array.from({ length: 32 }, (_, i) => ({
    id: `about-${i + 1}`,
    kind: "about",
    fields: { title: "About", body: "Text." },
  }));
  assert.deepEqual(addSection(full, "about"), { ok: false, code: "section_limit" });
});

import { createSectionApiAdapter } from "../public/section-api-adapter.mjs";

test("adapter previewAdd/applyAdd selects the new section and undo removes it", async () => {
  const sections = [
    { id: "hero", kind: "hero", fields: { title: "Hi", body: "Welcome." } },
    { id: "footer", kind: "footer", fields: { title: "Hi", body: "Bye." } },
  ];
  const withAbout = [
    sections[0],
    { id: "about", kind: "about", fields: { title: "About us", body: "Tell customers." } },
    sections[1],
  ];
  let head = { revisionId: "rev-1", draftVersion: 1, sections };
  const transport = async ({ method, path, body }) => {
    if (method === "GET" && path === "revisions/rev-1")
      return {
        status: 200,
        body: { revisionId: "rev-1", revision: { sections }, html: "<p>1</p>" },
      };
    if (method === "GET" && path === "revisions/rev-2")
      return {
        status: 200,
        body: { revisionId: "rev-2", revision: { sections: withAbout }, html: "<p>2</p>" },
      };
    if (path === "draft/section-add-preview") {
      assert.deepEqual(body, { baseRevisionId: "rev-1", kind: "about" });
      return {
        status: 200,
        body: { revision: { sections: withAbout }, html: "<p>2</p>", sectionId: "about" },
      };
    }
    if (path === "draft/section-add") {
      head = { revisionId: "rev-2", draftVersion: 2, sections: withAbout };
      return {
        status: 200,
        body: {
          operationId: body.operationId,
          revisionId: "rev-2",
          draftVersion: 2,
          sectionId: "about",
        },
      };
    }
    if (path === "draft/undo")
      return {
        status: 200,
        body: { operationId: body.operationId, revisionId: "rev-1", draftVersion: 3 },
      };
    return { status: 404, body: { error: "not_found" } };
  };
  const session = createSectionApiAdapter({
    transport,
    idFactory: () => "00000000-0000-4000-8000-000000000001",
  });
  await session.load("rev-1", { draftVersion: 1 });
  assert.equal(await session.previewAdd("about"), "previewing");
  assert.equal(head.revisionId, "rev-1"); // preview wrote nothing
  session.cancel();
  assert.equal(session.pendingAdd, null); // cancelled add never routes Apply
  assert.equal(await session.previewAdd("about"), "previewing");
  assert.equal(await session.applyAdd(), "applied");
  assert.equal(session.selectedId, "about");
  assert.deepEqual(
    session.base.manifest.sections.map((s) => s.id),
    ["hero", "about", "footer"],
  );
  assert.equal(await session.undo(), "undone");
  assert.deepEqual(
    session.base.manifest.sections.map((s) => s.id),
    ["hero", "footer"],
  );
});
