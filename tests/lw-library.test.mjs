import assert from "node:assert/strict";
import test from "node:test";
import { instructions, selectedNotes, normalizePicks } from "../public/lw-library.mjs";
import { LIBRARY_FEATURES as ids } from "../public/feature-labels.js";
import {
  createCreationContract,
  createMountedBoundGeneration,
} from "../public/join/studio-join.mjs";
import { createLandingCreateController } from "../public/lw-landing-create.mjs";
import { generationMessages, MODELS } from "../src/generation.mjs";
import {
  inspectSnapshot,
  validateEvidence,
  evidenceContext,
  validateLibraryFeatures,
} from "../src/references.mjs";

test("restored choices are bounded, unique and in catalog order", () => {
  assert.deepEqual(normalizePicks([...ids].reverse()), ids.slice(0, 6));
  assert.deepEqual(normalizePicks(["unknown", ids[0], ids[0], "booking-embed"]), [ids[0]]);
  assert.deepEqual(normalizePicks("bad"), []);
  for (const id of ids) assert.equal(validateLibraryFeatures([id]).length, 1);
});
for (const linked of [false, true]) {
  test(
    "signed-in Create forwards library choices exactly once " +
      (linked ? "with checked evidence" : "without a URL"),
    async () => {
      const sent = [],
        identity = {
          accountRef: "w1_" + "a".repeat(43),
          epoch: 1,
          status: "active",
          expiresAt: Date.now() + 600000,
        };
      const get = () => identity;
      const boxes = { prompt: {}, title: {} };
      const html = "<html><body>Test bakery</body></html>";
      const received = [];
      const mounted = createMountedBoundGeneration({
        getIdentity: get,
        getOwner: get,
        seam: {
          captureCanonicalGeneration: (kind) => ({
            input: { kind, prompt: boxes.prompt.value },
            isCurrent: () => true,
            receive: (value) => {
              received.push(value);
              return true;
            },
          }),
        },
        fetchFn: async (url, options) => {
          sent.push([url, JSON.parse(options.body)]);
          return Response.json({ status: "completed", html });
        },
      });
      const contract = createCreationContract({
        doc: { getElementById: (k) => boxes[k] },
        identityHolder: { get },
        quotaAdapter: {},
        submit: mounted.submit,
        appSeam: { getCurrentProjectId: () => "test", getHtml: () => received.at(-1) },
      });
      const evidence = await inspectSnapshot(
        "https://sample.example/",
        '<body><section class="gallery"><h2>Photo gallery</h2><img><img><img><img></section></body>',
      );
      const refs = linked
        ? [
            {
              url: "https://sample.example/",
              authorized: true,
              trait: "spacing",
              notes: { "gallery-grid": "Use equal columns" },
              borrow: ["gallery-grid", "unknown", "hero-media"],
            },
          ]
        : [];
      const libraryFeatures = ids.slice(0, 6);
      const featureInstructions = instructions(libraryFeatures, { [ids[0]]: "Warm light" }, refs);
      const controller = createLandingCreateController({
        getIdentity: get,
        creationContract: contract,
        onHandoff: (h) => h.html === html && h.alreadyApplied,
        getLandingState: () => ({
          brief: "My bakery",
          featureInstructions,
          libraryFeatures,
          references: refs,
        }),
      });
      assert.equal((await controller.create()).status, "consent_required");
      if (linked) {
        contract.enableInspiration({
          resolve: async () => ({
            status: "resolved",
            evidence,
          }),
        });
        assert.equal((await controller.create({ consent: true })).status, "references_unresolved");
        assert.deepEqual((await controller.resolveInspiration(refs)).detected, [["gallery-grid"]]);
      }
      assert.equal(sent.length, 0);
      const outcome = await controller.create({ consent: true });
      assert.equal(outcome.status, "completed");
      assert.equal(outcome.handoff.brief, "My bakery");
      assert.deepEqual(received, [html]);
      assert.equal(sent.length, 1);
      const [[url, body]] = sent;
      assert.equal(url, "/api/generate");
      assert.equal(body.prompt, "My bakery" + featureInstructions);
      assert.match(body.prompt, /Warm light/);
      assert.deepEqual(body.libraryFeatures, libraryFeatures);
      assert.equal(validateLibraryFeatures(body.libraryFeatures).length, 6);
      const messages = generationMessages(
        body.prompt,
        null,
        MODELS.qwen,
        evidenceContext(validateEvidence(body.references ?? [])),
        validateLibraryFeatures(body.libraryFeatures),
        null,
      );
      assert.match(messages[1].content, /Warm light/);
      if (linked) assert.match(messages[1].content, /Use equal columns/);
      assert.doesNotMatch(messages[1].content, /sample\.example/);
      assert.deepEqual(
        body.references,
        linked
          ? [
              {
                ...evidence,
                trait: "spacing",
                borrow: ["gallery-grid"],
              },
            ]
          : undefined,
      );
    },
  );
}
test("notes use only selected catalog IDs and stay separate across sources", () => {
  const id = "hero-media";
  const picks = [id];
  assert.equal(selectedNotes(picks, { [id]: "x".repeat(220) })[id].length, 200);
  const refs = ["First", "Second"].map((value) => ({
    url: "https://sample.example/",
    borrow: picks,
    notes: { [id]: value },
  }));
  const notes = instructions(picks, { [id]: "Library choice", "menu-table": "Removed" }, refs);
  assert.match(notes, /Website 1 .*First/);
  assert.match(notes, /Website 2 .*Second/);
  assert.match(notes, /Feature Library .*Library choice/);
  assert.doesNotMatch(notes, /Removed|https:/);
  assert.equal(instructions([], {}, []), "");
});
test("overlong combined instructions cannot dispatch", async () => {
  let sent = false;
  const c = createLandingCreateController({
    getLandingState: () => ({ brief: "a".repeat(3999), featureInstructions: "long" }),
    creationContract: {
      submit: () => {
        sent = true;
      },
    },
  });
  assert.equal((await c.create({ consent: true })).status, "invalid_input");
  assert.equal(sent, false);
});

test("one blocked website preserves the other site's choices and retries only the failure", async () => {
  const refs = ["large", "blocked"].map((name) => ({
    url: "https://" + name + ".example/",
    authorized: true,
  }));
  const reads = [];
  const identity = { accountRef: "a", epoch: 1 };
  const contract = createCreationContract({ identityHolder: { get: () => identity } });
  contract.enableInspiration({
    resolve: async (url) => {
      reads.push(url);
      if (url === refs[1].url && reads.length === 2)
        return { status: "failed", code: "access_blocked" };
      return {
        status: "resolved",
        evidence: {
          source: url,
          coverage: "partial",
          observations: { features: [{ id: "hero-media" }] },
        },
      };
    },
  });
  const controller = createLandingCreateController({
    creationContract: contract,
    getLandingState: () => ({ references: refs, brief: "Test" }),
  });
  const mixed = await controller.resolveInspiration(refs);
  assert.equal(mixed.status, "unresolved");
  assert.deepEqual(mixed.detected, [["hero-media"], null]);
  assert.deepEqual(mixed.limits, [{ url: refs[0].url, limit: "partial" }]);
  assert.deepEqual(contract.checkedInspiration(refs).references, []);
  assert.equal((await controller.create({ consent: true })).status, "references_unresolved");
  const retry = await controller.resolveInspiration(refs);
  assert.deepEqual(retry.detected, [["hero-media"], ["hero-media"]]);
  assert.deepEqual(reads, [refs[0].url, refs[1].url, refs[1].url]);
});
test("discard an in-flight analysis if the same account starts another session", async () => {
  let identity = { accountRef: "a", epoch: 1 };
  const contract = createCreationContract({ identityHolder: { get: () => identity } });
  const refs = [{ url: "https://example.org", authorized: true }];
  contract.enableInspiration({
    resolve: async (url) => ({ status: "resolved", evidence: { source: url } }),
  });
  const pending = contract.resolveInspiration(refs);
  identity = { accountRef: "a", epoch: 3 };
  assert.equal((await pending).failures[0].code, "session_changed");
  assert.equal(contract.checkedInspiration(refs).status, "unresolved");
});
