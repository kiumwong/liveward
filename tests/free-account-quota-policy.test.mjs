import { test } from "node:test";
import assert from "node:assert/strict";

// Synthetic reference fixture for #76. This deliberately does not import or
// replace the runtime ledger, admit a provider call, or prove D1 isolation.
function fixture() {
  const operations = new Map();
  const caps = { generate: 2, refine: 3 };

  return {
    reserve(account, day, id, kind) {
      const key = `${account}/${id}`;
      const original = operations.get(key);
      if (original) return original.kind === kind ? "original" : "classification_mismatch";
      if (!Object.hasOwn(caps, kind)) return "unsupported_kind";
      const rows = [...operations.values()];
      if (rows.some((row) => row.account === account && row.status !== "terminal"))
        return "account_busy";
      if (
        rows.filter((row) => row.account === account && row.day === day && row.kind === kind)
          .length >= caps[kind]
      )
        return "personal_limit";
      operations.set(key, { account, day, id, kind, status: "reserved" });
      return "reserved";
    },
    settle(account, id, status) {
      const row = operations.get(`${account}/${id}`);
      assert.ok(row);
      assert.notEqual(row.status, "terminal");
      assert.ok(status === "unknown" || status === "terminal");
      row.status = status;
    },
    snapshot() {
      return [...operations.values()].map((row) => ({ ...row }));
    },
  };
}

test("synthetic Free admission: generation and refinement spend only their own UTC bucket", () => {
  const ledger = fixture();
  const day = "2026-01-01";
  for (const id of ["g1", "g2"]) {
    assert.equal(ledger.reserve("account-a", day, id, "generate"), "reserved");
    ledger.settle("account-a", id, "terminal");
  }
  const afterGenerate = ledger.snapshot();
  assert.equal(ledger.reserve("account-a", day, "g3", "generate"), "personal_limit");
  assert.deepEqual(ledger.snapshot(), afterGenerate);
  for (const id of ["r1", "r2", "r3"]) {
    assert.equal(ledger.reserve("account-a", day, id, "refine"), "reserved");
    ledger.settle("account-a", id, "terminal");
  }
  const afterRefine = ledger.snapshot();
  assert.equal(ledger.reserve("account-a", day, "r4", "refine"), "personal_limit");
  assert.deepEqual(ledger.snapshot(), afterRefine);
  assert.deepEqual(
    afterRefine.map((row) => row.kind),
    ["generate", "generate", "refine", "refine", "refine"],
  );
});

test("synthetic Free admission: unresolved work survives midnight and blocks both buckets", () => {
  const ledger = fixture();
  const firstDay = "2026-01-01";
  const nextDay = "2026-01-02";
  assert.equal(ledger.reserve("account-a", firstDay, "g1", "generate"), "reserved");
  const reserved = ledger.snapshot();
  assert.equal(ledger.reserve("account-a", firstDay, "r1", "refine"), "account_busy");
  assert.deepEqual(ledger.snapshot(), reserved);

  ledger.settle("account-a", "g1", "unknown");
  const unknown = ledger.snapshot();
  assert.equal(ledger.reserve("account-a", nextDay, "g1", "generate"), "original");
  assert.equal(ledger.reserve("account-a", nextDay, "g1", "refine"), "classification_mismatch");
  assert.equal(ledger.reserve("account-a", nextDay, "g2", "generate"), "account_busy");
  assert.equal(ledger.reserve("account-a", nextDay, "r1", "refine"), "account_busy");
  assert.deepEqual(ledger.snapshot(), unknown);

  ledger.settle("account-a", "g1", "terminal");
  assert.equal(ledger.reserve("account-a", nextDay, "r1", "refine"), "reserved");
  assert.deepEqual(
    ledger.snapshot().map(({ day, kind }) => [day, kind]),
    [
      [firstDay, "generate"],
      [nextDay, "refine"],
    ],
  );
});
