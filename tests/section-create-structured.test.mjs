import { test } from "node:test";
import assert from "node:assert/strict";
import { createMountedBoundGeneration } from "../public/join/studio-join.mjs";
import { asksForForm } from "../public/form-request.mjs";
import {
  clearGeneratedSections,
  generatedSectionsFor,
  rememberGeneratedSections,
} from "../public/section-generated.mjs";

// #69 P0 (Dec 31): with section editing on, Create asks for a section-based
// site and keeps its sections for the first Save. Mocked transport only.
const A = {
  status: "active",
  epoch: 1,
  accountRef: "w1_" + "a".repeat(43),
  expiresAt: Date.now() + 600000,
};
const page = "<!doctype html><html><head></head><body>Corner Cafe</body></html>";
const revision = {
  id: "draft",
  sectionContractVersion: 1,
  sections: [{ id: "hero", kind: "hero", fields: { title: "Corner Cafe", body: "Coffee" } }],
};

function fixture({ structured, reply, libraryFeatures = [], prompt = "A corner cafe" } = {}) {
  const bodies = [];
  const received = [];
  const gen = createMountedBoundGeneration({
    fetchFn: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json(reply ?? { status: "completed", html: page, revision });
    },
    getIdentity: () => A,
    getOwner: () => A,
    structuredGeneration: structured,
    seam: {
      captureCanonicalGeneration: (kind) => ({
        input: { kind, prompt, model: "auto", references: [], libraryFeatures },
        isCurrent: () => true,
        receive: (html) => (received.push(html), true),
      }),
    },
  });
  return { gen, bodies, received };
}

test("signal on: Create sends structured and keeps the sections for its first Save", async () => {
  clearGeneratedSections();
  const f = fixture({ structured: async () => true });
  assert.equal((await f.gen.submit("generate")).status, "ok");
  assert.equal(f.bodies[0].structured, true);
  assert.deepEqual(f.received, [page]);
  assert.deepEqual(generatedSectionsFor(page), {
    sectionContractVersion: 1,
    sections: revision.sections,
  });
  assert.equal(generatedSectionsFor(page + " "), null, "only the exact page bytes");
});

test("signal off, failing or absent: Create is the ordinary HTML request", async () => {
  for (const structured of [async () => false, async () => Promise.reject(Error("x")), undefined]) {
    clearGeneratedSections();
    const f = fixture({ structured, reply: { status: "completed", html: page } });
    assert.equal((await f.gen.submit("generate")).status, "ok");
    assert.equal(Object.hasOwn(f.bodies[0], "structured"), false);
    assert.equal(generatedSectionsFor(page), null);
  }
});

test("form picks keep the HTML request; other picks stay section-based; a structured reply without its revision is refused", async () => {
  clearGeneratedSections();
  // A contact form or newsletter needs a whole page, where a form can be written.
  for (const form of ["contact-form-form", "newsletter-signup"]) {
    const picks = fixture({
      structured: async () => true,
      libraryFeatures: [form],
      reply: { status: "completed", html: page },
    });
    await picks.gen.submit("generate", { libraryFeatures: ["menu-list", form] });
    assert.equal(Object.hasOwn(picks.bodies[0], "structured"), false, form);
  }
  // Inspiration picks that map to sections keep section editing (#69).
  const sectionable = fixture({
    structured: async () => true,
    libraryFeatures: ["menu-list"],
    reply: { status: "completed", html: page, revision },
  });
  await sectionable.gen.submit("generate", { libraryFeatures: ["menu-list", "reviews-quotes"] });
  assert.equal(sectionable.bodies[0].structured, true);
  assert.deepEqual(sectionable.bodies[0].libraryFeatures, ["menu-list", "reviews-quotes"]);
  clearGeneratedSections();
  const bare = fixture({
    structured: async () => true,
    reply: { status: "completed", html: page },
  });
  const r = await bare.gen.submit("generate");
  assert.notEqual(r.status, "ok");
  assert.deepEqual(bare.received, []);
  assert.equal(generatedSectionsFor(page), null);
});

test("the registry keeps a few recent pages and refuses malformed revisions", () => {
  clearGeneratedSections();
  assert.equal(rememberGeneratedSections(page, { sectionContractVersion: 2, sections: [] }), false);
  assert.equal(rememberGeneratedSections("", revision), false);
  for (let i = 0; i < 10; i++) rememberGeneratedSections(page + i, revision);
  assert.equal(generatedSectionsFor(page + 0), null);
  assert.ok(generatedSectionsFor(page + 9));
  const copy = generatedSectionsFor(page + 9);
  copy.sections[0].fields.title = "changed";
  assert.equal(generatedSectionsFor(page + 9).sections[0].fields.title, "Corner Cafe");
});

test("an idea that asks for a form is created as a whole page, which can have one", async () => {
  clearGeneratedSections();
  const f = fixture({
    structured: async () => true,
    prompt: "Our wedding in May, with an RSVP form",
    reply: { status: "completed", html: page },
  });
  assert.equal((await f.gen.submit("generate")).status, "ok");
  assert.equal(Object.hasOwn(f.bodies[0], "structured"), false);
  assert.equal(generatedSectionsFor(page), null);

  for (const idea of [
    "A wedding site where guests can RSVP",
    "Plumber in Queens with a contact form",
    "Dog walker. Let people request a quote.",
    "Yoga studio, newsletter sign-up at the bottom",
    "Clients can book online",
    "婚礼网站，宾客可以报名",
  ])
    assert.equal(asksForForm(idea), true, idea);
  for (const idea of [
    "A corner cafe",
    "A platform for performers, in the form of a magazine",
    "We form a team of two bakers",
    "Florist. No contact form, just our phone number",
    "Bakery without a form",
    "面包店，不需要表单",
    null,
  ])
    assert.equal(asksForForm(idea), false, String(idea));
});
