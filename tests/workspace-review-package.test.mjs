import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { packageWorkspaceReview } from "../scripts/package-workspace-review.mjs";
import { WORKSPACE_MODULES } from "../src/workspace-production-policy.mjs";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("inactive review package contains only exact local source and public runtime, not deployment configuration", async (t) => {
  const { output, manifest } = await packageWorkspaceReview();
  t.after(() => rm(output, { recursive: true, force: true }));
  assert.equal(manifest.deployable, false);
  assert.equal(manifest.workspaceActivation, "disabled");
  assert.deepEqual((await readdir(output)).sort(), ["public", "review-manifest.json", "src"]);
  assert.deepEqual(
    (await readdir(join(output, "public/workspace-runtime"))).sort(),
    [...WORKSPACE_MODULES, "manifest.json"].sort(),
  );
  const bytes = await readFile(join(output, "public/workspace-runtime/manifest.json"));
  assert.equal(sha(bytes), manifest.proposedAssetDescriptor.manifestSha256);
  assert.equal(JSON.parse(bytes).mode, "production");
  assert.match(
    await readFile(join(output, "src/workspace-production-router.mjs"), "utf8"),
    /RELEASE_WORKSPACE_ASSETS = Object\.freeze\(/,
  );
  for (const [name, proof] of Object.entries(manifest.files)) {
    assert.match(name, /^(public|src)\//);
    const bytes = await readFile(join(output, name));
    assert.equal(bytes.length, proof.bytes, name);
    assert.equal(sha(bytes), proof.sha256, name);
  }
});
