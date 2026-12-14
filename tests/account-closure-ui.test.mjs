import test from "node:test";
import assert from "node:assert/strict";
import { mountAccountClosure } from "../public/account-closure.js";

function fixture() {
  function element() {
    return {
      hidden: false,
      value: "",
      handlers: {},
      addEventListener(name, fn) {
        this.handlers[name] = fn;
      },
    };
  }
  const names = ["section", "status", "begin", "confirm", "phrase", "submit", "cancel"];
  const fields = Object.fromEntries(names.map((name) => [name, element()]));
  let current = "available";
  let confirmations = 0;
  const client = {
    async status() {
      return { available: true, status: current };
    },
    async begin() {},
    async cancel() {
      current = "available";
    },
    async confirm() {
      confirmations++;
      return { status: "deleted" };
    },
  };
  return {
    fields,
    client,
    verified: () => (current = "verified"),
    confirmations: () => confirmations,
  };
}

test("closure UI is hidden without explicit enablement", () => {
  const f = fixture();
  assert.equal(mountAccountClosure({ ...f.fields, client: f.client }), null);
  assert.equal(f.fields.section.hidden, true);
  assert.equal(f.fields.submit.disabled, true);
});

test("closure UI requires authoritative verification and typed confirmation", async () => {
  const f = fixture();
  const ui = mountAccountClosure({ ...f.fields, client: f.client, enabled: true });
  const { section, begin, confirm, phrase, submit } = f.fields;
  await ui.sync();
  assert.equal(section.hidden, false);
  await begin.handlers.click();
  assert.equal(confirm.hidden, true);
  phrase.value = "DELETE";
  await submit.handlers.click();
  assert.equal(f.confirmations(), 0);
  phrase.value = "";
  f.verified();
  await ui.sync();
  assert.equal(confirm.hidden, false);
  assert.equal(submit.disabled, true);
  phrase.value = "delete";
  phrase.handlers.input();
  assert.equal(submit.disabled, true);
  phrase.value = "DELETE";
  phrase.handlers.input();
  assert.equal(submit.disabled, false);
  await submit.handlers.click();
  assert.equal(f.confirmations(), 1);
  assert.equal(section.hidden, true);
  assert.equal(phrase.value, "");
});
