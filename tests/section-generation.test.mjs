import assert from "node:assert/strict";
import test from "node:test";
import { renderRevision } from "../src/section-render.mjs";
import {
  SECTION_JSON_INSTRUCTION,
  revisionFromReply,
  revisionProblems,
} from "../src/section-generation.mjs";

const good = {
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Cafe", body: "Coffee", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Espresso" } },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "1 Main St" } },
  ],
};
const reply = (value) => JSON.stringify(value);

test("a valid reply becomes a revision the renderer accepts", () => {
  const revision = revisionFromReply(reply(good), "rev-1");
  assert.equal(revision.id, "rev-1");
  assert.equal(revision.sectionContractVersion, 1);
  assert.deepEqual(
    revision.sections.map((s) => s.id),
    ["hero", "menu", "contact"],
  );
  assert.ok(renderRevision(revision).html.includes('data-section-id="menu"'));
});

test("a single json code fence is accepted; prose around it is not", () => {
  assert.ok(revisionFromReply("```json\n" + reply(good) + "\n```", "r"));
  assert.equal(revisionFromReply("Here you go:\n" + reply(good), "r"), null);
  assert.equal(revisionFromReply(reply(good) + "\nHope this helps", "r"), null);
});

test("malformed, unsafe or out-of-contract replies return null for the HTML fallback", () => {
  const variants = [
    "not json",
    "{",
    reply([]),
    reply({ ...good, theme: {} }),
    reply({ sections: good.sections.slice(0, 2) }),
    reply({ sections: Array(13).fill(good.sections[1]) }),
    reply({ sections: [...good.sections.slice(0, 2), good.sections[1]] }),
    reply({ sections: [{ ...good.sections[0], html: "<b>" }, ...good.sections.slice(1)] }),
    reply({ sections: [{ ...good.sections[0], kind: "pricing" }, ...good.sections.slice(1)] }),
    reply({
      sections: [
        { ...good.sections[0], fields: { ...good.sections[0].fields, title: "<script>" } },
        ...good.sections.slice(1),
      ],
    }),
    reply({
      sections: [
        { ...good.sections[0], fields: { ...good.sections[0].fields, ctaTarget: "nowhere" } },
        ...good.sections.slice(1),
      ],
    }),
    reply({
      sections: [
        { ...good.sections[1], fields: { title: "Menu", ctaLabel: "Go" } },
        ...good.sections,
      ],
    }),
    "x".repeat(64001),
    undefined,
  ];
  for (const text of variants) assert.equal(revisionFromReply(text, "r"), null);
});

test("plain-text web addresses in copy are allowed (rendered escaped, never linked)", () => {
  const withSite = structuredClone(good);
  withSite.sections[2].fields.body = "Visit www.example.com or https://example.com";
  const revision = revisionFromReply(reply(withSite), "r");
  assert.ok(revision);
  assert.doesNotMatch(renderRevision(revision).html, /href="https?:/);
});

test("__proto__ keys in model JSON cannot reach the revision prototype", () => {
  const text = reply(good).replace(
    '"fields":{"title":"Menu"',
    '"fields":{"__proto__":{"x":1},"title":"Menu"',
  );
  assert.equal(revisionFromReply(text, "r"), null);
  assert.equal({}.x, undefined);
});

test("the instruction names every allowed kind and the plain-text rule", () => {
  for (const kind of [
    "header",
    "hero",
    "services",
    "menu",
    "about",
    "gallery",
    "contact",
    "footer",
  ])
    assert.ok(SECTION_JSON_INSTRUCTION.includes(kind));
  assert.match(SECTION_JSON_INSTRUCTION, /no HTML/);
});

test("blank sections, half buttons and self-targeting buttons are refused (LW110 P1-3)", () => {
  const withSection = (i, section) => ({
    sections: good.sections.map((s, j) => (j === i ? section : s)),
  });
  const cases = [
    [withSection(1, { id: "menu", kind: "menu", fields: {} }), "empty_section"],
    [
      withSection(0, { id: "hero", kind: "header", fields: { ctaLabel: "Go", ctaTarget: "menu" } }),
      "empty_section",
    ],
    [
      withSection(0, { id: "hero", kind: "hero", fields: { title: "Cafe", ctaLabel: "Visit" } }),
      "partial_cta",
    ],
    [
      withSection(0, { id: "hero", kind: "hero", fields: { title: "Cafe", ctaTarget: "menu" } }),
      "partial_cta",
    ],
    [
      withSection(0, {
        id: "hero",
        kind: "hero",
        fields: { title: "Cafe", ctaLabel: "Top", ctaTarget: "hero" },
      }),
      "self_cta",
    ],
  ];
  for (const [value, code] of cases) {
    assert.equal(revisionFromReply(reply(value), "rev-x"), null, code);
    const problems = revisionProblems({ sections: value.sections });
    assert.deepEqual(
      problems.map((p) => p.code),
      [code],
      code,
    );
    assert.doesNotMatch(JSON.stringify(problems), /Cafe|Visit|Top|Go"/);
  }
  // Body-only content sections are fine; so is a button-free hero.
  const bodyOnly = withSection(1, { id: "menu", kind: "menu", fields: { body: "Espresso" } });
  assert.ok(revisionFromReply(reply(bodyOnly), "rev-x"));
  assert.deepEqual(revisionProblems(revisionFromReply(reply(good), "rev-x")), []);
  assert.match(SECTION_JSON_INSTRUCTION, /ctaLabel and ctaTarget always come together/);
});
