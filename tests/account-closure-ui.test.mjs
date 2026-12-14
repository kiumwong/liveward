import test from "node:test";
import assert from "node:assert/strict";
import { mountAccountClosure } from "../public/account-closure.js";

function fixture() {
  function element() {
    return {
      hidden: false,
      value: "",
      handlers: {},
      focused: false,
      events: [],
      dispatchEvent(event) {
        this.events.push(event);
      },
      focus() {
        this.focused = true;
      },
      addEventListener(name, fn) {
        this.handlers[name] = fn;
      },
    };
  }
  const names = ["section", "status", "begin", "confirm", "phrase", "submit", "cancel", "refresh"];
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
      return { status: "closed" };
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
  assert.equal(section.hidden, false);
  assert.equal(phrase.value, "");
  assert.equal(submit.disabled, true);
  assert.equal(begin.hidden, true);
  assert.match(f.fields.status.textContent, /account is closed/);
  assert.equal(f.fields.section.events.length, 1);
  assert.equal(f.fields.section.events[0].type, "liveward:closure-outcome");
  assert.equal(f.fields.section.events[0].detail, "closed");
  assert.equal(f.fields.section.events[0].bubbles, true);
});

test("pending receipt remains visible and cannot resubmit or disappear on sync", async () => {
  const f = fixture();
  f.client.confirm = async () => ({ status: "closed_pending_confirmation" });
  const ui = mountAccountClosure({ ...f.fields, client: f.client, enabled: true });
  f.verified();
  await ui.sync();
  f.fields.phrase.value = "DELETE";
  await f.fields.submit.handlers.click();
  await ui.sync();
  assert.equal(f.fields.section.hidden, false);
  assert.equal(f.fields.submit.disabled, true);
  assert.equal(f.fields.cancel.hidden, true);
  assert.match(f.fields.status.textContent, /confirmation is pending/);
});

test("unknown closure outcome does not claim closure or enable retry", async () => {
  const f = fixture();
  f.client.confirm = async () => ({ status: "unconfirmed" });
  const ui = mountAccountClosure({ ...f.fields, client: f.client, enabled: true });
  f.verified();
  await ui.sync();
  f.fields.phrase.value = "DELETE";
  await f.fields.submit.handlers.click();
  await ui.sync();
  assert.equal(f.fields.begin.hidden, true);
  assert.equal(f.fields.submit.disabled, true);
  assert.match(f.fields.status.textContent, /could not confirm the outcome/);
  assert.equal(f.fields.section.events[0].detail, "uncertain");
});

test("a stale verification response cannot reopen closure controls after submission", async () => {
  const f = fixture();
  const ui = mountAccountClosure({ ...f.fields, client: f.client, enabled: true });
  f.verified();
  await ui.sync();
  let release;
  f.client.status = () => new Promise((resolve) => (release = resolve));
  const pending = ui.sync();
  f.fields.phrase.value = "DELETE";
  await f.fields.submit.handlers.click();
  release({ available: true, status: "verified" });
  await pending;
  assert.equal(f.fields.submit.disabled, true);
  assert.equal(f.fields.begin.hidden, true);
  assert.match(f.fields.status.textContent, /account is closed/);
});

test("known refusal locks mutations until a fresh authoritative status check", async () => {
  const f = fixture();
  let attempts = 0;
  f.client.confirm = async () => {
    attempts++;
    return { status: "not_closed" };
  };
  const ui = mountAccountClosure({ ...f.fields, client: f.client, enabled: true });
  f.verified();
  await ui.sync();
  f.fields.phrase.value = "DELETE";
  await f.fields.submit.handlers.click();
  assert.equal(f.fields.status.focused, true);
  assert.equal(f.fields.refresh.hidden, false);
  assert.equal(f.fields.begin.hidden, true);
  assert.equal(f.fields.cancel.hidden, true);
  assert.equal(f.fields.submit.disabled, true);
  await f.fields.submit.handlers.click();
  await f.fields.begin.handlers.click();
  await f.fields.cancel.handlers.click();
  assert.equal(attempts, 1);
  assert.equal(f.fields.section.events.length, 0);
  await f.fields.refresh.handlers.click();
  assert.equal(f.fields.refresh.hidden, true);
  assert.equal(f.fields.confirm.hidden, false);
  assert.equal(f.fields.phrase.value, "");
  assert.equal(f.fields.submit.disabled, true);
});

test("Studio opens a separate verification tab without allocating an intent", async () => {
  const f = fixture();
  let opened = 0;
  f.client.begin = async () => assert.fail("Studio must not allocate an OAuth intent");
  const ui = mountAccountClosure({
    ...f.fields,
    client: f.client,
    enabled: true,
    openVerification: () => opened++,
  });
  await ui.sync();
  await f.fields.begin.handlers.click();
  assert.equal(opened, 1);
  assert.equal(f.fields.confirm.hidden, true);
  assert.equal(f.fields.refresh.hidden, false);
  f.verified();
  await ui.sync();
  assert.equal(f.fields.confirm.hidden, false);
  ui.suspend();
  assert.equal(f.fields.section.hidden, true);
  assert.equal(f.fields.submit.disabled, true);
});
