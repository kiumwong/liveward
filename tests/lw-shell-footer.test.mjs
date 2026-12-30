import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (name) => readFileSync(new URL("../public/" + name, import.meta.url), "utf8");
const html = read("index.html");
const css = read("lw-shell-footer.css");
const js = read("lw-landing.mjs");

test("one shared footer, outside studio main and no fake destinations", () => {
  const footer = html.match(/<footer class="lw-studio-footer"[\s\S]*?<\/footer>/g);
  assert.equal(footer?.length, 1);
  assert.ok(html.indexOf(footer[0]) > html.indexOf("</main>"));
  assert.match(footer[0], /href="\/privacy\.html"/);
  assert.match(footer[0], /href="#homeButton"/);
  for (const id of [
    "create",
    "editor",
    "publish",
    "templates",
    "inspiration",
    "library",
    "websites",
  ]) {
    assert.equal((html.match(new RegExp('id="lw-foot-' + id + '"', "g")) || []).length, 1);
    assert.match(footer[0], new RegExp('id="lw-foot-' + id + '" type="button" disabled'));
  }
  assert.match(css, /data-lw-footer-mounted\] \{\s*display: none/);
  assert.match(css, /data-lw-landing-mounted="true"\][\s\S]*?display: flex/);
  assert.match(css, /min-height: 44px/);
});

test("V8 mounted and fallback hero share typography", () => {
  assert.match(
    css,
    /#landing #landingHeading,\s*html\[data-workspace-mount="on"\] #lw-landing-root .lw-landing-hero h1/,
  );
  assert.match(css, /650 clamp\(32px, 4\.3vw, 56px\)\s*\/\s*1\.1/);
  assert.match(css, /text-wrap: balance/);
  assert.match(css, /margin: 14px auto 0/);
  assert.match(css, /@media \(max-width: 760px\)/);
});

test("hero styling preserves original V8 spacing without depending on rejected #268 compact tokens", () => {
  assert.match(css, /\.lw-landing-eyebrow \{[\s\S]*?margin-bottom: 12px;/);
  assert.match(css, /\.lw-landing-hero h1 \{[\s\S]*?margin: 0;/);
  assert.match(css, /\.lw-landing-hero p \{[\s\S]*?margin: 14px auto 0;/);
  assert.doesNotMatch(css, /--lw-space-/);
  assert.ok(html.indexOf('href="/style.css"') < html.indexOf('href="/lw-shell-footer.css"'));
  assert.doesNotMatch(html, /id="lw-landing-inspire-add"/);
});

test("footer routes mirror real guards and delegate only valid navigation", () => {
  const elements = new Map();
  const calls = [];
  function $(id) {
    if (!elements.has(id))
      elements.set(id, {
        id,
        hidden: false,
        disabled: false,
        setAttribute() {},
        removeAttribute() {},
        classList: { contains: () => false },
        click: () => calls.push(id),
        focus: () => calls.push(id + ":focus"),
      });
    return elements.get(id);
  }
  $("editor").hidden = $("reviewStage").hidden = $("lw-inspiration").hidden = true;
  $("lw-landing-progress").hidden = true;
  $("flowReview").disabled = $("flowCustomize").disabled = true;
  $("lw-landing-my-websites").hidden = true;
  let canHome = true;
  const context = {
    $,
    root: $("root"),
    inspiration: $("lw-inspiration"),
    progressPanel: $("lw-landing-progress"),
    create: $("lw-route-create"),
    explore: $("lw-route-inspiration"),
    editor: $("lw-route-editor"),
    publish: $("lw-route-publish"),
    legacyEditor: $("flowCustomize"),
    legacyReview: $("flowReview"),
    home: () => canHome,
    leavePage: () => calls.push("leave"),
    enterPage: (library) => calls.push("inspiration:" + library),
  };
  // Run the production route state and binding snippets with isolated synthetic controls.
  const routes = js.slice(
    js.indexOf("    const footerRoutes ="),
    js.indexOf("    function home()"),
  );
  const bindings = js.slice(
    js.indexOf("    for (const [id, route] of Object.entries(footerRoutes)) {\n      const button"),
    js.indexOf("    const Observer ="),
  );
  assert.ok(routes.length > 0 && bindings.length > 0);
  vm.createContext(context);
  vm.runInContext(routes + bindings + "globalThis.refresh = updateRoutes;", context);
  context.refresh();
  assert.equal($("lw-foot-editor").disabled, true);
  assert.equal($("lw-foot-publish").disabled, true);
  assert.equal($("lw-foot-websites").disabled, true);
  $("lw-foot-publish").onclick();
  $("lw-foot-websites").onclick();
  assert.deepEqual(calls, []);
  $("lw-foot-create").onclick();
  $("lw-foot-templates").onclick();
  $("lw-foot-library").onclick();
  assert.deepEqual(calls, [
    "lw-route-create",
    "leave",
    "lw-landing-search:focus",
    "inspiration:true",
  ]);
  $("lw-landing-my-websites").hidden = false;
  context.refresh();
  $("lw-foot-websites").onclick();
  assert.equal(calls.at(-1), "lw-landing-my-websites");
  $("lw-landing-progress").hidden = false;
  context.refresh();
  assert.equal($("lw-foot-create").disabled, true);
  assert.equal($("lw-foot-library").disabled, true);
  const count = calls.length;
  $("lw-foot-library").onclick();
  assert.equal(calls.length, count);
  $("lw-landing-progress").hidden = true;
  context.refresh();
  canHome = false;
  $("lw-foot-templates").onclick();
  assert.equal(calls.length, count);
});
