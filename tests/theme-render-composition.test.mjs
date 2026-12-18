// Offline composition regression for #68/#69. No runtime wiring.
import assert from "node:assert/strict";
import test from "node:test";
import { alternateBackground, compileTheme, PRESETS } from "../src/theme.mjs";
import { renderRevision, themeContrast, tryRenderRevision } from "../src/section-render.mjs";

const revision = {
  id: "theme-composition",
  sectionContractVersion: 1,
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: { title: "Example", body: "Hello", ctaLabel: "Visit", ctaTarget: "contact" },
    },
    { id: "contact", kind: "contact", fields: { title: "Contact" } },
  ],
};

const rendererPairs = [
  "text/background",
  "on-primary/primary",
  "on-accent/accent",
  "primary/background",
  "accent/background",
  "text/alt",
  "primary/alt",
  "accent/alt",
];

test("compiler and renderer agree for every role, including tint boundaries", () => {
  const palettes = [...Object.values(PRESETS)];
  for (let i = 0; i < 256; i++) {
    const color = "#" + i.toString(16).padStart(2, "0").repeat(3);
    palettes.push({ ...PRESETS.editorial, primary: color });
  }
  let accepted = 0;
  let rejected = 0;
  for (const palette of palettes) {
    const compiled = compileTheme(palette);
    const actual = themeContrast(compiled.css);
    assert.deepEqual(
      actual.map((c) => c.pair),
      rendererPairs,
    );
    assert.deepEqual(
      actual.map(({ ratio, minimum, passes }) => ({ ratio, minimum, passes })),
      compiled.checks.map(({ ratio, minimum, passes }) => ({ ratio, minimum, passes })),
    );
    const rendered = tryRenderRevision(revision, { themeCss: compiled.css });
    assert.equal(
      rendered.ok,
      compiled.checks.every((c) => c.passes),
    );
    if (rendered.ok) {
      accepted++;
      assert.ok(rendered.html.includes(compiled.css));
      assert.ok(
        rendered.html.includes(
          "--lw-alt: " + alternateBackground(palette.primary, palette.background) + ";",
        ),
      );
    } else {
      rejected++;
      assert.equal(rendered.code, "theme_contrast");
    }
  }
  assert.ok(accepted > 0 && rejected > 0);
});

test("renderer rechecks supplied on-color even if CSS has valid compiler shape", () => {
  const compiled = compileTheme(PRESETS.editorial);
  const valid = renderRevision(revision, { themeCss: compiled.css });
  assert.ok(valid.html.includes("--lw-on-primary: #ffffff"));
  const forged = compiled.css.replace("--lw-on-primary: #ffffff", "--lw-on-primary: #000000");
  assert.notEqual(forged, compiled.css);
  assert.equal(tryRenderRevision(revision, { themeCss: forged }).code, "theme_contrast");
  assert.equal(
    tryRenderRevision(revision, { themeCss: compiled.css + "body{}" }).code,
    "invalid_theme",
  );
});
