import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runUntilPause } from "../src/generation-orchestrator.mjs";

// Single-process disk fixture, not a production concurrency implementation.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "liveward-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "job.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const write = (state) => {
    writeFileSync(path + ".tmp", JSON.stringify(state));
    renameSync(path + ".tmp", path);
  };
  write({
    job: {
      revision: 0,
      state: "active",
      steps: ["plan", "hero", "menu"].map((id) => ({
        id,
        state: "pending",
        maxNeurons: 1000,
      })),
    },
    remaining: 2000,
    attempts: 2,
    artifacts: {},
  });
  const calls = [];
  const makePorts = () => ({
    now: () => 100,
    load: async () => read().job,
    quota: async () => {
      const state = read();
      return {
        verified: true,
        validUntil: 200,
        dailyCeiling: 10000,
        availableNeurons: state.remaining,
        availableAttempts: state.attempts,
      };
    },
    claim: async (jobId, revision, decision) => {
      const state = read();
      const step = state.job.steps.find((s) => s.id === decision.stepId);
      if (
        state.job.revision !== revision ||
        state.job.state !== "active" ||
        step?.state !== "pending" ||
        state.remaining < decision.maxNeurons ||
        state.attempts < 1
      )
        return null;
      state.remaining -= decision.maxNeurons;
      state.attempts--;
      state.job.revision++;
      step.state = "running";
      write(state);
      return { jobId, stepId: step.id, revision: state.job.revision };
    },
    generate: async (ticket) => {
      calls.push(ticket.stepId);
      return "<section>" + ticket.stepId + "</section>";
    },
    validateArtifact: async (ticket, artifact) => {
      return artifact === "<section>" + ticket.stepId + "</section>";
    },
    complete: async (ticket, artifact) => {
      const state = read();
      if (state.job.revision !== ticket.revision) return false;
      const step = state.job.steps.find((s) => s.id === ticket.stepId);
      step.state = "complete";
      step.artifactId = step.id;
      state.artifacts[step.id] = artifact;
      state.job.revision++;
      write(state);
      return true;
    },
    markUncertain: async (ticket) => {
      const state = read();
      if (state.job.revision !== ticket.revision) return;
      state.job.steps.find((s) => s.id === ticket.stepId).state = "uncertain";
      state.job.revision++;
      write(state);
    },
    assemble: async (job) => {
      const state = read();
      const sections = job.steps.map((s) => state.artifacts[s.artifactId]).join("");
      return "<html><body>" + sections + "</body></html>";
    },
    validateWebsite: async (html) => {
      const sections = ["plan", "hero", "menu"].map((id) => "<section>" + id + "</section>");
      return html === "<html><body>" + sections.join("") + "</body></html>";
    },
    saveFinal: async (jobId, revision, output) => {
      const state = read();
      if (state.job.revision !== revision || state.job.state !== "active") return false;
      state.job.finalArtifactId = "final";
      state.job.revision++;
      state.artifacts.final = output;
      write(state);
      return true;
    },
  });
  return { read, write, calls, makePorts };
}

test("disk checkpoints survive quota exhaustion and restart", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await runUntilPause("job", f.makePorts()), {
    status: "paused_quota",
    stepId: "menu",
  });
  assert.deepEqual(f.calls, ["plan", "hero"]);
  const state = f.read();
  assert.equal(state.remaining, 0);
  assert.equal(state.job.steps[0].state, "complete");
  assert.equal(state.job.finalArtifactId, undefined);
  state.remaining = 1000;
  state.attempts = 1;
  f.write(state);
  assert.deepEqual(await runUntilPause("job", f.makePorts()), { status: "ready" });
  assert.deepEqual(f.calls, ["plan", "hero", "menu"]);
  assert.equal(f.read().job.finalArtifactId, "final");
  assert.deepEqual(await runUntilPause("job", f.makePorts()), { status: "ready" });
  assert.deepEqual(f.calls, ["plan", "hero", "menu"]);
});

test("ambiguous provider failure persists reservation and blocks automatic retry", async (t) => {
  const f = fixture(t);
  const ports = f.makePorts();
  ports.generate = async (ticket) => {
    f.calls.push(ticket.stepId);
    throw new Error("ambiguous response");
  };
  assert.equal((await runUntilPause("job", ports)).status, "reconciliation_required");
  assert.equal(f.read().remaining, 1000);
  assert.equal((await runUntilPause("job", f.makePorts())).status, "reconciliation_required");
  assert.deepEqual(f.calls, ["plan"]);
});

test("a rejected atomic claim never dispatches", async (t) => {
  const f = fixture(t);
  const ports = f.makePorts();
  ports.claim = async () => null;
  assert.equal((await runUntilPause("job", ports)).status, "checkpoint_changed");
  assert.deepEqual(f.calls, []);
});
