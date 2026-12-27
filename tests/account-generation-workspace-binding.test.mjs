import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { createAccountGenerationDelivery } from "../src/account-generation-delivery.mjs";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { createWorkspaceAccountBinding } from "../src/workspace/account-binding.mjs";
import { digestToken } from "../src/auth/session.mjs";

const origin = "https://studio.example.invalid";
const account = (n) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const operationId = "20000000-0000-4000-8000-000000000001";
const html =
  "<!doctype html><html><head><title>Studio</title></head><body><main><h1>Private generated output</h1></main></body></html>";
const ddl = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/^--.*$/gm, "")
    .trim()
    .split(/;\s*(?=CREATE (?:TABLE|INDEX|TRIGGER)\b)/i)
    .map((s) => s.trim().replace(/;$/, ""))
    .filter(Boolean);

test("genuine two-runtime D1 public session delivery fence and HTTP settlement", async (t) => {
  const persist = mkdtempSync(join(tmpdir(), "lw-generation-delivery-"));
  const start = (label) =>
    new Miniflare({
      resourcePersistencePath: join(persist, "data"),
      unsafeDevRegistryPath: join(persist, "registry-" + label),
      workers: [
        {
          config: {
            name: "generation-delivery-local",
            compatibilityDate: "2026-03-24",
            env: { DB: { type: "d1", id: "generation-delivery-local" } },
            manifest: {
              mainModule: "m.mjs",
              modules: {
                "m.mjs": {
                  type: "esm",
                  contents: "export default{fetch(){return new Response()}}",
                },
              },
            },
          },
        },
      ],
      cf: false,
    });
  const a = start("a");
  let b;
  t.after(async () => {
    try {
      await Promise.allSettled([a.dispose(), b?.dispose()]);
    } finally {
      rmSync(persist, { recursive: true, force: true });
    }
  });
  const A = await a.getD1Database("DB");
  for (const migration of ["0007_google_auth_test.sql", "0012_public_google_oauth.sql"])
    await A.batch(ddl("../migrations/" + migration).map((s) => A.prepare(s)));
  b = start("b");
  const B = await b.getD1Database("DB");
  const verify = createAccountGenerationDelivery({ db: A });
  const write = (db, sql, ...values) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();

  async function seed(n, { publicLink = true, expiry = Date.now() + 3600000 } = {}) {
    const accountId = account(n);
    const raw = token(n);
    const sessionDigest = await digestToken(raw);
    const now = Date.now();
    await write(
      A,
      "INSERT INTO auth_accounts VALUES (?,?,?,1)",
      accountId,
      "https://accounts.google.com",
      "fixture-" + n,
    );
    await write(
      A,
      "INSERT INTO auth_account_sessions VALUES (?,?,?,0)",
      sessionDigest,
      accountId,
      expiry,
    );
    if (publicLink) {
      await write(
        A,
        "INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)",
        "state-" + n,
        "intent-" + n,
        "token-" + n,
        "browser-" + n,
        "",
        "",
        now,
        now + 60000,
      );
      await write(
        A,
        "INSERT INTO public_oauth_session_links VALUES (?,?)",
        "state-" + n,
        sessionDigest,
      );
    }
    return { accountId, sessionDigest, raw };
  }

  await t.test(
    "current public account authorized; exact owner, provenance, revocation and database clock required",
    async () => {
      const good = await seed(1);
      assert.equal(await verify(good), "authorized");
      assert.equal(await verify({ ...good, accountId: account(2) }), "session_changed");
      await write(
        B,
        "UPDATE auth_account_sessions SET revoked=1 WHERE digest=?",
        good.sessionDigest,
      );
      assert.equal(await verify(good), "session_changed");
      const controlled = await seed(2, { publicLink: false });
      assert.equal(await verify(controlled), "session_changed");
      const expired = await seed(3, { expiry: Date.now() - 60000 });
      assert.equal(
        await createAccountGenerationDelivery({ db: A, clock: () => 1 })(expired),
        "session_changed",
      );
      const removedLink = await seed(4);
      await write(
        B,
        "DELETE FROM public_oauth_session_links WHERE digest=?",
        removedLink.sessionDigest,
      );
      assert.equal(await verify(removedLink), "session_changed");
      const closed = await seed(5);
      await write(B, "INSERT INTO public_account_closure_write VALUES (?)", closed.accountId);
      assert.equal(await verify(closed), "session_changed");
      assert.equal(await createAccountGenerationDelivery({ db: {} })(good), "unknown");
    },
  );

  await t.test(
    "linked session must come from completed Google flow for binding and delivery",
    async () => {
      const binding = await createWorkspaceAccountBinding({
        mode: "test",
        db: A.withSession("first-primary"),
        key: new Uint8Array(32).fill(5),
      });
      const wrongPhase = await seed(20);
      const wrongIssuer = await seed(21);
      await write(B, "UPDATE public_oauth_flows SET phase=3 WHERE state_digest=?", "state-20");
      await write(
        B,
        "UPDATE auth_accounts SET issuer=? WHERE id=?",
        "https://example.invalid",
        wrongIssuer.accountId,
      );
      for (const identity of [wrongPhase, wrongIssuer]) {
        assert.equal(await verify(identity), "session_changed");
        assert.deepEqual(await binding("__Host-liveward_session=" + identity.raw), {
          status: "anonymous",
        });
      }
    },
  );

  async function fixture(identity, stream) {
    let reserveCount = 0;
    let finishCount = 0;
    let dispatchCount = 0;
    let entered;
    let unblock;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const proceed = new Promise((resolve) => {
      unblock = resolve;
    });
    const ledger = {
      async reserve(ctx) {
        reserveCount++;
        assert.equal(ctx.sessionDigest, identity.sessionDigest);
        assert.equal(ctx.accountId, identity.accountId);
        return { ...ctx, accountId: identity.accountId, day: "2026-12-21", status: "reserved" };
      },
      async claim(ctx) {
        return { ...ctx, status: "claimed" };
      },
      async finish(ctx) {
        assert.equal(ctx.terminal, "completed");
        finishCount++;
        return { ...ctx, status: "settled" };
      },
    };
    const provider = {
      async run() {
        dispatchCount++;
        entered();
        await proceed;
        return {
          choices: [{ finish_reason: "stop", message: { content: html } }],
          usage: { prompt_tokens: 200, completion_tokens: 100 },
        };
      },
    };
    const accountBinding = await createWorkspaceAccountBinding({
      mode: "test",
      db: A.withSession("first-primary"),
      key: new Uint8Array(32).fill(5),
    });
    const bound = await accountBinding("__Host-liveward_session=" + identity.raw);
    assert.equal(bound.status, "authenticated");
    const accountRef = bound.accountRef;
    const handle = createAccountGenerationHttp({
      mode: "test",
      studioOrigin: origin,
      ledger,
      provider,
      deliveryDb: A,
      accountBinding,
    });
    const request = new Request(origin + "/api/generate", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Operation": operationId,
        "X-Liveward-Account-Ref": accountRef,
        Cookie: "__Host-liveward_session=" + identity.raw,
        Accept: stream ? "application/x-ndjson" : "application/json",
      },
      body: JSON.stringify({ prompt: "Create a private project" }),
    });
    return {
      request,
      handle,
      started,
      unblock,
      counts: () => [dispatchCount, finishCount],
      reserves: () => reserveCount,
    };
  }

  await t.test(
    "real #204 bindings refuse a different authenticated cookie before reservation for JSON and NDJSON",
    async () => {
      const accountA = await seed(11);
      const accountB = await seed(12);
      for (const stream of [false, true]) {
        const f = await fixture(accountA, stream);
        f.request.headers.set("Cookie", "__Host-liveward_session=" + accountB.raw);
        f.unblock();
        const response = await f.handle(f.request);
        const body = response.headers.get("Content-Type").startsWith("application/x-ndjson")
          ? JSON.parse((await response.text()).trim())
          : { status: response.status, data: await response.json() };
        assert.equal(body.status, 401);
        assert.deepEqual(body.data, { status: "session_changed" });
        assert.equal(f.reserves(), 0);
        assert.deepEqual(f.counts(), [0, 0]);
      }
    },
  );

  await t.test(
    "completed dispatch settles but cannot disclose after public provenance changes",
    async () => {
      const identity = await seed(22);
      const f = await fixture(identity, true);
      const pending = f.handle(f.request);
      await f.started;
      await write(B, "UPDATE public_oauth_flows SET phase=3 WHERE state_digest=?", "state-22");
      f.unblock();
      const response = await pending;
      const body = JSON.parse((await response.text()).trim());
      assert.deepEqual(body, { type: "result", status: 401, data: { status: "session_changed" } });
      assert.deepEqual(f.counts(), [1, 1]);
    },
  );

  for (const [name, n, stream, revoke] of [
    ["JSON successful current account", 6, false, false],
    ["JSON session revoked during inference", 7, false, true],
    ["NDJSON closure during inference", 8, true, true],
  ]) {
    await t.test(name, async () => {
      const identity = await seed(n);
      const f = await fixture(identity, stream);
      const pending = f.handle(f.request);
      await f.started;
      if (revoke) {
        if (stream)
          await write(B, "INSERT INTO public_account_closure_write VALUES (?)", identity.accountId);
        else
          await write(
            B,
            "UPDATE auth_account_sessions SET revoked=1 WHERE digest=?",
            identity.sessionDigest,
          );
      }
      f.unblock();
      const response = await pending;
      const body = stream
        ? JSON.parse((await response.text()).trim())
        : { status: response.status, data: await response.json() };
      assert.equal(body.status, revoke ? 401 : 200);
      if (revoke) assert.deepEqual(body.data, { status: "session_changed" });
      else assert.match(body.data.html, /Private generated output/);
      assert.deepEqual(
        f.counts(),
        [1, 1],
        "revocation must not undo settlement or cause another dispatch",
      );
      assert.doesNotMatch(JSON.stringify(body), /sessionDigest|accountId|fingerprint/);
    });
  }
});

test("malformed or unavailable delivery evidence is unknown, never an authorization", async () => {
  const ctx = { accountId: account(1), sessionDigest: await digestToken(token(1)) };
  const base = { session_digest: ctx.sessionDigest, account_id: ctx.accountId, expires_at: 60000 };
  for (const rows of [
    null,
    { success: false, results: [base] },
    { success: true, results: [base, base] },
    { success: true, results: [{ ...base, account_id: account(2) }] },
    { success: true, results: [{ ...base, session_digest: "incorrect" }] },
  ]) {
    const db = {
      withSession(mode) {
        assert.equal(mode, "first-primary");
        return { prepare: () => ({ bind: () => ({ all: async () => rows }) }) };
      },
    };
    assert.equal(await createAccountGenerationDelivery({ db, clock: () => 1 })(ctx), "unknown");
  }
});
