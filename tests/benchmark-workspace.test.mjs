// Tests for restricted-workspace path helpers (finding 3 of ChatGPT's PR
// #34 review): run directories must stay inside the workspace, and finished
// artifacts must be private.
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPathWithinWorkspace,
  assertWorkspaceOutsideRepo,
  ensurePrivateDir,
  tightenArtifacts,
} from "../scripts/benchmark/workspace.mjs";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "liveward-bench-workspace-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("assertPathWithinWorkspace accepts inside paths and the workspace itself", async (t) => {
  const dir = await tempDir(t);
  const inside = join(dir, "run-1", "attempts", "B01.json");
  await mkdir(join(dir, "run-1", "attempts"), { recursive: true });
  await writeFile(inside, "{}");
  assert.equal(await assertPathWithinWorkspace(dir, inside), inside);
  assert.equal(await assertPathWithinWorkspace(dir, dir), dir);
  // A not-yet-existing inside path resolves through its parent.
  assert.equal(
    await assertPathWithinWorkspace(dir, join(dir, "run-2", "ledger", "B02.json")),
    join(dir, "run-2", "ledger", "B02.json"),
  );
});

test("assertPathWithinWorkspace rejects outside paths and symlink escapes", async (t) => {
  const dir = await tempDir(t);
  const outside = await mkdtemp(join(tmpdir(), "liveward-bench-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await assert.rejects(
    () => assertPathWithinWorkspace(dir, join(outside, "evil.json")),
    /outside the benchmark workspace/,
  );
  await assert.rejects(() => assertPathWithinWorkspace(dir, "/etc/passwd"), /outside/);
  // A symlink inside the workspace pointing outside must not escape it.
  const link = join(dir, "escape");
  await symlink(join(outside, "evil.json"), link);
  await assert.rejects(() => assertPathWithinWorkspace(dir, link), /outside/);
  // A symlink to a directory inside the workspace is fine.
  const goodDir = join(dir, "real");
  await mkdir(goodDir);
  await symlink(goodDir, join(dir, "alias"));
  assert.equal(
    await assertPathWithinWorkspace(dir, join(dir, "alias", "file.json")),
    join(goodDir, "file.json"),
  );
});

test("assertWorkspaceOutsideRepo refuses the repository tree", async (t) => {
  const dir = await tempDir(t);
  assert.equal(assertWorkspaceOutsideRepo(dir), dir);
  assert.throws(() => assertWorkspaceOutsideRepo(process.cwd()), /outside the repository/);
  assert.throws(
    () => assertWorkspaceOutsideRepo(join(process.cwd(), "sub")),
    /outside the repository/,
  );
});

test("ensurePrivateDir creates directories at 0o700 and tightens wider ones", async (t) => {
  const dir = await tempDir(t);
  const sub = join(dir, "private");
  await ensurePrivateDir(sub, 0o700);
  assert.equal((await stat(sub)).mode & 0o777, 0o700);
  await chmod(sub, 0o777);
  await ensurePrivateDir(sub, 0o700);
  assert.equal((await stat(sub)).mode & 0o777, 0o700);
});

test("tightenArtifacts sets files 0o600 and directories 0o700, skipping missing paths", async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, "record.json");
  await writeFile(file, "{}");
  await chmod(file, 0o644);
  const sub = join(dir, "work");
  await mkdir(sub);
  await chmod(sub, 0o777);
  const result = await tightenArtifacts([
    { path: file, isDirectory: false },
    { path: sub, isDirectory: true },
    { path: join(dir, "missing.json"), isDirectory: false },
  ]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(sub)).mode & 0o777, 0o700);
  assert.deepEqual(result.failed, []);
  assert.equal(result.tightened.length, 2);
});
