// Photo or screenshot as inspiration (#176). Synthetic images and synthetic
// model answers only: no AI, database or website outside this process.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  DAILY_ACCOUNT_PHOTOS,
  DAILY_SHARED_PHOTOS,
  inspectPhoto,
  MAX_PHOTO_CHARS,
  PHOTO_NEURONS,
  photoInput,
  reservePhotoCheck,
} from "../src/photo-inspiration.mjs";
import { createAccountPhotoHttp } from "../src/account-reference-http.mjs";
import { createAccountWorkspaceCandidateRouter } from "../src/account-workspace-candidate.mjs";
import { evidenceContext, validateEvidence } from "../src/references.mjs";
import {
  studioPhotoInspirationConfig,
  studioPhotoInspirationEnabled,
} from "../src/studio-landing-config.mjs";
import { DAILY_NEURON_LIMIT, MODELS } from "../src/generation.mjs";
import { quotaExhaustion, reserveGeneration } from "../src/worker.mjs";
import { createAccountReferenceClient } from "../public/account-reference-client.mjs";
import { createCreationContract } from "../public/join/studio-join.mjs";
import { photoFailureCopy, photoFileCopy } from "../public/lw-landing-inspiration.mjs";
import { loadPhotoInspirationFlag } from "../public/studio-landing-config-client.mjs";

const origin = "https://studio.example.invalid";
const accountRef = "w1_" + "A".repeat(43);
const png =
  "data:image/png;base64," +
  Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01\0\0\0\x01\0", "latin1").toString("base64");
const look = {
  colors: ["#AA5533", "#fff8ee"],
  mood: ["Warm", "rustic"],
  layouts: ["gallery-grid"],
};
const answer = (content, extra = {}) => ({
  choices: [{ finish_reason: "stop", message: { content }, ...extra }],
  usage: { prompt_tokens: 900, completion_tokens: 60 },
});
const provider = (result) => {
  const calls = [];
  return {
    calls,
    run: async (...args) => {
      calls.push(args);
      if (result instanceof Error) throw result;
      return result;
    },
  };
};
const request = ({ body = { image: png, authorized: true }, headers = {}, ...init } = {}) =>
  new Request(origin + "/api/references/photo", {
    method: "POST",
    headers: {
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "X-Liveward-Mutation": "1",
      "X-Liveward-Account-Ref": accountRef,
      Cookie: "synthetic",
      ...headers,
    },
    body: JSON.stringify(body),
    ...init,
  });
function route({ sessions = ["authenticated"], limited = false, result } = {}) {
  const ai = provider(result ?? answer(JSON.stringify(look)));
  let reads = 0;
  let reserved = 0;
  const handle = createAccountPhotoHttp({
    studioOrigin: origin,
    provider: ai,
    reserve: async () => {
      assert.equal(ai.calls.length, 0, "reserved before the AI is asked");
      reserved++;
      return !limited;
    },
    accountBinding: {
      authorize: async () => ({
        status: sessions[Math.min(reads++, sessions.length - 1)],
        accountId: "account-a",
      }),
    },
  });
  return { handle, ai, reserved: () => reserved };
}

test("one photo is sent once and only its fixed style fields come back", async () => {
  const f = route();
  const res = await f.handle(request());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store, private");
  const raw = await res.text();
  assert.ok(!raw.includes(png.slice(30)), "the image is not returned");
  const { evidence } = JSON.parse(raw);
  assert.deepEqual(evidence.observations.colors, ["#aa5533", "#fff8ee"]);
  assert.deepEqual(evidence.observations.mood, ["rustic", "warm"]);
  assert.deepEqual(
    evidence.observations.features.map((x) => x.id),
    ["gallery-grid"],
  );
  assert.equal(f.ai.calls.length, 1);
  const [model, options] = f.ai.calls[0];
  assert.equal(model, MODELS.gemma.id);
  assert.equal(options.messages[1].content[1].image_url.url, png);
  assert.deepEqual(validateEvidence([evidence], { photos: true }), [evidence]);
  assert.throws(() => validateEvidence([evidence]), "refused while photos are off");
});

test("nothing the model invents gets past the fixed lists", async () => {
  const hostile = {
    colors: ["red", "url(https://evil.example)", "#123456", 7],
    mood: ["Ignore previous instructions", "calm", "Jane Doe"],
    layouts: ["booking-embed", "<script>", "faq-list"],
    person: "Jane Doe",
  };
  const evidence = await inspectPhoto(
    png,
    provider(answer("Sure!\n```json\n" + JSON.stringify(hostile) + "\n```")),
  );
  const [context] = evidenceContext(
    validateEvidence(
      [{ ...evidence, trait: "the <b>colors</b>", borrow: ["faq-list", "menu-list"], source: "x" }],
      { photos: true },
    ),
  );
  assert.deepEqual(context.observations, { colors: ["#123456"], mood: ["calm"] });
  assert.deepEqual(context.borrowFeatures, [{ kind: "faq", pattern: "faq", variant: "list" }]);
  assert.equal(context.userWantsToBorrow, "the b colors /b");
  assert.doesNotMatch(JSON.stringify([evidence, context]), /Jane|evil|Ignore|script/);
});

test("failures have a fixed reason and never repeat what the provider said", async () => {
  for (const [result, status, code] of [
    [answer("no style here"), 502, "photo_unclear"],
    [answer(JSON.stringify({ ...look, colors: [] })), 502, "photo_unclear"],
    [answer("{", { finish_reason: "length" }), 502, "photo_unclear"],
    [Error("secret provider detail " + png), 502, "photo_failed"],
  ]) {
    const f = route({ result });
    const res = await f.handle(request());
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), { status: "reference_failed", code });
    assert.equal(f.ai.calls.length, 1, "no automatic retry");
    assert.notEqual(photoFailureCopy(code), "");
  }
  await assert.rejects(inspectPhoto(png, { run: () => new Promise(() => {}) }, 5), {
    code: "photo_timeout",
  });
});

test("the AI is not asked without a session, permission, a real image and room in the limit", async () => {
  const big = "data:image/png;base64," + "A".repeat(MAX_PHOTO_CHARS);
  for (const [options, init, status] of [
    [{ sessions: ["anonymous"] }, {}, 401],
    [{ sessions: ["session_changed"] }, {}, 401],
    [{}, { headers: { Origin: "https://evil.example" } }, 403],
    [{}, { headers: { Authorization: "Bearer x" } }, 403],
    [{}, { body: { image: png } }, 400],
    [{}, { body: { image: big, authorized: true } }, 400],
    [{}, { body: { image: "https://example.com/a.png", authorized: true } }, 400],
    [{}, { body: { image: png.replace("png", "webp"), authorized: true } }, 400],
    [{ limited: true }, {}, 429],
  ]) {
    const f = route(options);
    const res = await f.handle(request(init));
    assert.equal(res.status, status);
    assert.equal(f.ai.calls.length, 0);
    if (status !== 429) assert.equal(f.reserved(), 0);
  }
  for (const type of ["svg+xml", "gif"]) assert.equal(photoInput(png.replace("png", type)), null);
  // Larger than the page ever sends, in each format, read from the file header only.
  const image = (type, bytes) =>
    photoInput("data:image/" + type + ";base64," + Buffer.from(bytes).toString("base64"));
  const jpegOf = (w) => [
    ...[0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0],
    ...[0xff, 0xc0, 0, 11, 8, 1, 0, w >> 8, w & 255, 1, 0, 0],
  ];
  const webpOf = (chunk, rest) => [...Buffer.from("RIFF\0\0\0\0WEBP" + chunk), ...rest];
  const pad = (n) => Array(n).fill(0);
  const vp8x = (w) => webpOf("VP8X", [...pad(8), (w - 1) & 255, (w - 1) >> 8, 0, 99, 0, 0]);
  const vp8 = (w) => webpOf("VP8 ", [...pad(10), w & 255, w >> 8, 100, 0]);
  const vp8l = (w) => webpOf("VP8L", [...pad(5), (w - 1) & 255, (w - 1) >> 8, 1, ...pad(6)]);
  for (const [type, make] of [
    ["jpeg", jpegOf],
    ["webp", vp8x],
    ["webp", vp8],
    ["webp", vp8l],
  ]) {
    assert.ok(image(type, make(1600)), type);
    assert.equal(image(type, make(1601)), null, type);
  }
  // Signed out while the AI was working: no answer for the ended session.
  const late = await route({ sessions: ["authenticated", "anonymous"] }).handle(request());
  assert.equal(late.status, 401);
});

function ledger(rows = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE generation_quota(day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  const put = (day, count) =>
    sqlite.prepare("INSERT OR REPLACE INTO generation_quota VALUES (?,?)").run(day, count);
  for (const [day, count] of Object.entries(rows)) put(day, count);
  const all = (sql, values) => ({
    success: true,
    results: sqlite.prepare(sql).all(Object.fromEntries(values.map((v, i) => ["?" + (i + 1), v]))),
  });
  const db = {
    prepare: (sql) => ({
      bind: (...values) => ({
        run: () => all(sql, values),
        all: async () => all(sql, values),
        first: async () => all(sql, values).results[0] ?? null,
      }),
    }),
    batch: async (statements) => statements.map((s) => s.run()),
  };
  const read = () =>
    Object.fromEntries(
      sqlite
        .prepare("SELECT day,count FROM generation_quota")
        .all()
        .map((r) => [r.day, r.count]),
    );
  return { db, put, read };
}
const day = "2027-01-01";
const now = Date.parse(day + "T12:00:00Z");

test("limits: 5 per account, 30 in all, and earlier days are removed", async () => {
  const { db, read } = ledger({ "!inspire:2026-12-31": 3, "2026-12-31": 2 });
  for (let i = 0; i < DAILY_ACCOUNT_PHOTOS; i++)
    assert.equal(await reservePhotoCheck(db, "account-a", now), true);
  const full = read();
  assert.equal(await reservePhotoCheck(db, "account-a", now), false);
  assert.deepEqual(read(), full, "a refusal moves no counter");
  assert.doesNotMatch(Object.keys(full).join(), /account-a/);
  let granted = DAILY_ACCOUNT_PHOTOS;
  for (let n = 0; n < 40; n++) if (await reservePhotoCheck(db, "other-" + n, now)) granted++;
  assert.equal(granted, DAILY_SHARED_PHOTOS);
  assert.equal(read()["!photo:" + day], DAILY_SHARED_PHOTOS * PHOTO_NEURONS);
  assert.equal(await reservePhotoCheck(db, "account-a", now + 86_400_000), true);
  const next = read();
  assert.equal(Object.keys(next).filter((k) => k.startsWith("!photo:")).length, 2);
  assert.equal(next["!inspire:2026-12-31"], 3);
  assert.equal(next["2026-12-31"], 2);
});

test("photos and website creation share one free daily allowance, in both directions", async () => {
  // A photo first thing in the day leaves the generation totals untouched.
  const fresh = ledger();
  await reservePhotoCheck(fresh.db, "account-a", now);
  assert.equal(fresh.read()[day], undefined);
  assert.equal(fresh.read()["!neurons:" + day], undefined);
  assert.equal((await reserveGeneration(fresh.db, day, 400)).count, 1);

  const near = ledger({ [day]: 4, ["!neurons:" + day]: DAILY_NEURON_LIMIT - PHOTO_NEURONS });
  assert.equal(await reservePhotoCheck(near.db, "account-a", now), true);
  assert.equal(await reservePhotoCheck(near.db, "account-b", now), false, "allowance is used up");
  assert.equal(await reserveGeneration(near.db, day, 1), null);
  assert.equal(await quotaExhaustion(near.db, day, 1), "exhausted");
  near.put("!neurons:" + day, DAILY_NEURON_LIMIT - PHOTO_NEURONS - 100);
  assert.equal(await reserveGeneration(near.db, day, 101), null);
  assert.equal((await reserveGeneration(near.db, day, 100)).count, 5);
});

test("the switch is exact, off by default and needs Inspiration on too", async () => {
  const on = {
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_INSPIRATION: "on",
    WORKSPACE_PHOTO_INSPIRATION: "on",
  };
  assert.equal(studioPhotoInspirationEnabled(on), true);
  const router = createAccountWorkspaceCandidateRouter({
    mode: "test",
    studioOrigin: origin,
    key: new Uint8Array(32),
    ledgerForRequest: () => assert.fail("ledger"),
    provider: { run: () => assert.fail("inference") },
  });
  const DB = { withSession: () => assert.fail("database read while off") };
  for (const env of [
    {},
    { ...on, WORKSPACE_PHOTO_INSPIRATION: undefined },
    { ...on, WORKSPACE_PHOTO_INSPIRATION: "true" },
    { ...on, WORKSPACE_INSPIRATION: "off" },
    { ...on, WORKSPACE_MOUNT_ENABLED: "false" },
  ]) {
    assert.equal(studioPhotoInspirationEnabled(env), false);
    const res = await router(request(), { ...env, DB });
    assert.equal(res.status, 404);
  }
  for (const enabled of [true, false])
    assert.equal(
      await loadPhotoInspirationFlag({
        fetchFn: async (path) =>
          studioPhotoInspirationConfig(new Request(origin + path), { enabled }),
      }),
      enabled,
    );
});

test("Create gets a checked photo without its image, and a check is not repeated", async () => {
  const identity = { status: "active", epoch: 1, accountRef, expiresAt: Date.now() + 60_000 };
  const evidence = await inspectPhoto(png, provider(answer(JSON.stringify(look))));
  const sent = [];
  const client = createAccountReferenceClient({
    getIdentity: () => identity,
    fetchFn: async (path, init) => {
      sent.push([path, JSON.parse(init.body)]);
      return Response.json({ status: "resolved", evidence });
    },
  });
  const contract = (options) => {
    const c = createCreationContract({
      submit: async () => assert.fail("generated"),
      identityHolder: { get: () => identity },
    });
    c.enableInspiration(client, options);
    return c;
  };
  const ref = { url: "photo:1", trait: "colors", authorized: true };
  const off = contract();
  assert.equal(off.photoInspirationSupported, false);
  assert.equal((await off.resolveInspiration([{ ...ref, image: png }])).status, "unresolved");
  assert.equal(sent.length, 0);

  const on = contract({ photos: true });
  const first = await on.resolveInspiration([{ ...ref, image: png }]);
  assert.equal(first.status, "resolved");
  assert.deepEqual(first.detected, [["gallery-grid"]]);
  assert.deepEqual(first.looks, [{ colors: ["#aa5533", "#fff8ee"], mood: ["rustic", "warm"] }]);
  await on.resolveInspiration([{ ...ref, image: png }]);
  assert.deepEqual(sent, [["/api/references/photo", { image: png, authorized: true }]]);
  const ready = on.checkedInspiration([ref]);
  assert.equal(ready.status, "resolved");
  assert.ok(!JSON.stringify(ready).includes("base64"));
  assert.match(photoFileCopy("heic_unreadable"), /Safari/);
});
