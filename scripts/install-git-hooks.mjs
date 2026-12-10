// Points git at the repository's committed hooks (.githooks) so the pre-push
// guard against pushing to main is active in every clone that runs `npm ci`.
// Never fails the install: CI, build images and non-git checkouts are skipped.
import { execFileSync } from "node:child_process";

const run = (args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

if (process.env.CI) {
  process.exit(0);
}

try {
  if (run(["rev-parse", "--is-inside-work-tree"]) !== "true") process.exit(0);
  let current = "";
  try {
    current = run(["config", "--get", "core.hooksPath"]);
  } catch {
    current = "";
  }
  if (current && current !== ".githooks") {
    console.warn(
      `install-git-hooks: core.hooksPath is already "${current}"; leaving it unchanged.`,
    );
    process.exit(0);
  }
  run(["config", "core.hooksPath", ".githooks"]);
} catch {
  // Not a git checkout or git unavailable: nothing to install.
}
