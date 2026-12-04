// Environment record for benchmark comparability (docs/V0.5.1-benchmark.md).
// The record pins the exact commit, Node version, lockfile hash, Chrome
// version, runner image and installed font inventory. Any change invalidates
// cross-run comparability until a new baseline is established.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256Prefix(text, length = 12) {
  return sha256Hex(text).slice(0, length);
}

async function commandOrNull(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 15000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function chromeVersion(chromeBin) {
  if (!chromeBin) return null;
  const out = await commandOrNull(chromeBin, ["--version"]);
  return out || null;
}

async function fontInventory() {
  const out = await commandOrNull("fc-list", [":", "family"]);
  if (out === null) return { available: false, families: [] };
  const families = [
    ...new Set(
      out
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].sort();
  return { available: true, families };
}

async function lockfileHash(repoRoot) {
  try {
    const lock = await readFile(new URL("package-lock.json", `file://${repoRoot}/`), "utf8");
    return sha256Hex(lock);
  } catch {
    return null;
  }
}

async function gitCommit(repoRoot) {
  return commandOrNull("git", ["-C", repoRoot, "rev-parse", "HEAD"]);
}

// Build the environment record. `overrides` lets the operator supply values
// the environment cannot detect (commit SHA, runner image, Chrome binary);
// anything left unknown is recorded as null, never invented.
export async function recordEnvironment({ repoRoot, chromeBin, commit, runnerImage } = {}) {
  const root = repoRoot ?? process.cwd();
  const [detectedCommit, lockHash, fonts] = await Promise.all([
    commit ?? gitCommit(root),
    lockfileHash(root),
    fontInventory(),
  ]);
  return {
    node: process.version,
    commit: detectedCommit ?? null,
    lockfileSha256: lockHash,
    chrome: {
      binary: chromeBin ?? process.env.CHROME_BIN ?? "google-chrome",
      version: await chromeVersion(chromeBin ?? process.env.CHROME_BIN ?? "google-chrome"),
    },
    runnerImage: runnerImage ?? process.env.RUNNER_IMAGE ?? "local",
    platform: `${process.platform}-${process.arch}`,
    fonts,
  };
}

// Compare a fresh environment record against the frozen manifest record.
// Returns the list of changed fields; an empty list means comparable.
export function environmentDiff(frozen, current) {
  const changes = [];
  const compare = (label, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push(label);
  };
  compare("node", frozen?.node, current?.node);
  compare("commit", frozen?.commit, current?.commit);
  compare("lockfileSha256", frozen?.lockfileSha256, current?.lockfileSha256);
  compare("chrome.version", frozen?.chrome?.version, current?.chrome?.version);
  compare("chrome.binary", frozen?.chrome?.binary, current?.chrome?.binary);
  compare("runnerImage", frozen?.runnerImage, current?.runnerImage);
  compare("platform", frozen?.platform, current?.platform);
  compare("fonts", frozen?.fonts, current?.fonts);
  return changes;
}
