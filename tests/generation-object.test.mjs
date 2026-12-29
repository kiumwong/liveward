import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as worker from "../src/worker.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const config = JSON.parse(
  read("wrangler.jsonc")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
);

test("the generation object is bound, created once and exported by the Worker", () => {
  assert.deepEqual(config.durable_objects.bindings, [
    { name: "GENERATIONS", class_name: "GenerationObject" },
  ]);
  // Workers Free only has SQLite-backed objects.
  assert.deepEqual(config.migrations, [{ tag: "v1", new_sqlite_classes: ["GenerationObject"] }]);
  assert.equal(typeof worker.GenerationObject, "function");
  assert.ok(config.compatibility_flags.includes("durable_object_io_tasks_prevent_eviction"));
  // A deployment waits longer than a 15-minute hold before replacing its code.
  assert.equal(config.durable_objects.code_update_strategy.mode, "deferred");
  assert.ok(config.durable_objects.code_update_strategy.max_delay > 900);
});

test("workerd can start the Worker: every named export is a function", () => {
  for (const [name, value] of Object.entries(worker))
    if (name !== "default") assert.equal(typeof value, "function", name);
});

test("no route uses the generation object yet and it answers nothing", async () => {
  const files = readdirSync(new URL("../src", import.meta.url), { recursive: true });
  for (const file of files.filter(
    (name) => /\.m?js$/.test(name) && !/generation-object/.test(name),
  ))
    assert.doesNotMatch(read("src/" + file), /GENERATIONS/, file);
  const response = await new worker.GenerationObject({}, {}).fetch(
    new Request("https://generation-object.internal/"),
  );
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "");
});
