// Live progress while a website is written (#245): what the server reports, what
// the page accepts, and that neither can change the result.
import assert from "node:assert/strict";
import test from "node:test";
import { createAccountGenerationHttp } from "../src/account-generation-http.mjs";
import { geminiTesting } from "../src/gemini-testing.mjs";
import { createProgressReporter, liveModelIds, readChatStream } from "../src/live-progress.mjs";
import { createAccountGenerationClient } from "../public/account-generation-client.mjs";
import { createProgress, deriveView, dispatch } from "../public/lw-create-progress.mjs";

const expiresAt = Date.now() + 1e6;
const origin = "https://studio.example";
const account = "10000000-0000-4000-8000-000000000001";
const accountRef = "w1_" + "A".repeat(43);
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const html =
  "<!doctype html><html><head><title>Studio</title></head><body><main><h1>Studio</h1></main></body></html>";
const sections = JSON.stringify({
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: {
        title: 'Secret "kind":"gallery" bakery',
        body: "Bread",
        ctaLabel: "Visit",
        ctaTarget: "contact",
      },
    },
    { id: "menu", kind: "menu", fields: { title: "Menu", body: "Rye and sourdough" } },
    { id: "contact", kind: "contact", fields: { title: "Contact", body: "Come by" } },
  ],
});
const sse = (events, size = 7) => {
  const bytes = new TextEncoder().encode(
    events.map((e) => "data: " + (typeof e === "string" ? e : JSON.stringify(e)) + "\n\n").join(""),
  );
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
      c.close();
    },
  });
};
const pieces = (text, size = 9) =>
  (text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? []).map((content) => ({
    choices: [{ delta: { content }, finish_reason: null }],
  }));
const stop = { choices: [{ delta: {}, finish_reason: "stop" }] };
const usage = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } };

function server({ run, google, liveModels = "", structured = false }) {
  const finished = [];
  const asked = [];
  const handle = createAccountGenerationHttp({
    mode: "test",
    studioOrigin: origin,
    configuredModel: GEMMA,
    structuredGeneration: structured,
    accountBinding: {
      authorize: async () => ({
        status: "authenticated",
        accountId: account,
        accountRef,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
    },
    ledger: {
      reserve: async (c) => ({ ...c, day: "2027-01-02", status: "reserved" }),
      claim: async (c) => ({ ...c, status: "claimed" }),
      finish: async (c) => {
        finished.push(c.terminal);
        return { ...c, status: "settled" };
      },
    },
    provider: {
      run: async (id, options) => {
        asked.push(options);
        return run(options);
      },
    },
    gemini: geminiTesting(
      {
        FOUNDER_ALLOWANCE_ACCOUNT_ID: account,
        GEMINI_API_KEY: "k",
        GEMINI_IN_CREATE: "founder",
        GEMINI_ADDED_MODELS: "gemma-4-31b-it",
      },
      async (_url, init) => {
        asked.push(JSON.parse(init.body));
        return google();
      },
    ),
    liveModels: liveModelIds({ LIVE_PROGRESS_MODELS: liveModels }),
    deliveryDb: {
      withSession: () => ({
        prepare: () => ({
          bind: (session_digest, account_id) => ({
            all: async () => ({
              success: true,
              results: [{ session_digest, account_id, expires_at: Date.now() + 60000 }],
            }),
          }),
        }),
      }),
    },
  });
  const fetchFn = (path, init) =>
    handle(
      new Request(origin + path, {
        method: "POST",
        body: init.body,
        headers: {
          ...init.headers,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          Cookie: "__Host-liveward_session=" + "A".repeat(43),
        },
      }),
    );
  return { finished, asked, fetchFn };
}
const client = (fetchFn) =>
  createAccountGenerationClient({
    fetchFn,
    getIdentity: () => ({
      status: "active",
      epoch: 1,
      accountRef,
      expiresAt,
    }),
    captureEditor: () => 1,
    isEditorCurrent: () => true,
  });
// The page end to end: real server adapter, real client, real screen state.
async function create(options, input = {}) {
  const s = server(options);
  const frames = [];
  let state = dispatch(createProgress(), { type: "SUBMIT", attemptId: "a", at: 0 }).state;
  const result = await client(s.fetchFn).submit(
    { kind: "generate", prompt: "A bakery", ...input },
    {
      onProgress: (frame) => {
        frames.push(frame);
        const r = dispatch(state, { type: "PROGRESS", attemptId: "a", at: 1, ...frame });
        assert.equal(r.accepted, true, JSON.stringify(frame));
        state = r.state;
      },
    },
  );
  return { ...s, frames, result, state };
}
const ordinary = () => ({
  choices: [{ finish_reason: "stop", message: { content: html } }],
  usage: { prompt_tokens: 20, completion_tokens: 10 },
});

test("a section-based page reports each section as it is written, and nothing it says", async () => {
  const r = await create(
    {
      structured: true,
      liveModels: "gemini-3.6-flash",
      google: () =>
        new Response(sse([...pieces(sections), stop, "[DONE]"]), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    },
    { structured: true, model: "gemini-3.6-flash" },
  );
  assert.equal(r.result.status, "completed");
  assert.equal(r.asked[0].stream, true);
  assert.deepEqual(r.frames, [
    { stage: "sent", live: true },
    { stage: "writing" },
    { stage: "writing", section: "hero" },
    { stage: "writing", section: "menu" },
    { stage: "writing", section: "contact" },
    { stage: "checking" },
  ]);
  assert.doesNotMatch(JSON.stringify(r.frames), /Secret|bakery|Bread|gallery/i);
  assert.deepEqual(r.finished, ["completed"]);
});

test("a Workers AI page streams with its usage; other models keep the ordinary call", async () => {
  const live = await create({
    liveModels: GEMMA,
    run: () => sse([...pieces(html), stop, usage, "[DONE]"]),
  });
  assert.equal(live.result.status, "completed");
  assert.deepEqual(live.asked[0].stream_options, { include_usage: true });
  assert.deepEqual(
    live.frames.map((f) => f.stage),
    ["sent", "writing", "checking"],
  );
  const plain = await create({ run: ordinary });
  assert.equal(plain.result.html, live.result.html);
  assert.equal("stream" in plain.asked[0], false);
  assert.deepEqual(plain.frames, [{ stage: "sent", live: false }, { stage: "checking" }]);
});

test("a page that did not ask gets the reply it always got", async () => {
  const s = server({ run: ordinary, liveModels: GEMMA });
  let sent;
  const result = await client((path, init) => {
    sent = init.headers;
    return s.fetchFn(path, init);
  }).submit({ kind: "generate", prompt: "A bakery" });
  assert.equal(result.status, "completed");
  assert.equal("X-Liveward-Progress" in sent, false);
  assert.equal("stream" in s.asked[0], false);
});

test("a stream cut short never becomes a page", async () => {
  const cut = await create({ liveModels: GEMMA, run: () => sse(pieces(html)) });
  assert.equal(cut.result.status, "unknown"); // as a dropped Workers AI call today
  assert.deepEqual(cut.finished, ["unknown"]);
  const doneOnly = await create(
    {
      liveModels: "gemini-3.6-flash",
      google: () =>
        new Response(sse([...pieces(html), "[DONE]"]), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    },
    { model: "gemini-3.6-flash" },
  );
  assert.equal(doneOnly.result.status, "failed_counted");
  assert.equal(
    doneOnly.frames.some((f) => f.stage === "checking"),
    false,
  );
  const google = await create(
    {
      liveModels: "gemini-3.6-flash",
      google: () =>
        new Response(sse([...pieces(html), { error: { code: 503, message: "secret idea" } }]), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    },
    { model: "gemini-3.6-flash" },
  );
  assert.equal(google.result.status, "failed_counted");
  assert.equal(google.result.reason, "ai_busy");
  const long = await create({
    liveModels: GEMMA,
    run: () => sse([...pieces(html), { choices: [{ delta: {}, finish_reason: "length" }] }, usage]),
  });
  assert.equal(long.result.status, "failed_counted");
  assert.equal(
    long.frames.some((f) => f.stage === "checking"),
    false,
  );
});

test("reading a stream: split characters, refusals and size", async () => {
  const text = "Café 🍵";
  const read = await readChatStream(sse([...pieces(text, 20), stop], 1));
  assert.equal(read.choices[0].message.content, text);
  const refused = await readChatStream(
    sse([{ choices: [{ delta: { refusal: "no" }, finish_reason: "stop" }] }]),
  );
  assert.equal(refused.choices[0].message.refusal, "no");
  for (const end of [["[DONE]"], [usage, "[DONE]"], []])
    await assert.rejects(readChatStream(sse([...pieces(html), ...end])), /ended early/);
  for (const end of [[stop], [stop, "[DONE]"]])
    assert.equal(
      (await readChatStream(sse([...pieces(html), ...end]))).choices[0].finish_reason,
      "stop",
    );
  const delta = (d) => ({ choices: [{ delta: d, finish_reason: null }] });
  await assert.rejects(
    readChatStream(sse([delta({ content: "x".repeat(300_000) }), stop], 1_000_000)),
    /too large/, // a whole line in one chunk, not only an unfinished one
  );
  await assert.rejects(
    readChatStream(sse([...Array(11).fill(delta({ refusal: "x".repeat(100_000) })), stop], 65536)),
    /too large/,
  );
  await assert.rejects(
    readChatStream(sse([...pieces("x".repeat(1_100_000), 100_000), stop], 65536)),
    /too large/,
  );
});

test("the reporter repeats itself only every ten seconds, and survives a closed browser", () => {
  let now = 0;
  const frames = [];
  const r = createProgressReporter(
    (f) => frames.push(f),
    ["hero"],
    () => now,
  );
  for (; now < 35_000; now += 100) r.text("word ", true);
  assert.equal(frames.length, 4);
  const gone = createProgressReporter(() => {
    throw Error("closed");
  }, ["hero"]);
  gone.sent(true);
  gone.text("x", false);
});

test("the client refuses progress it does not know, and keeps the strict final reply", async () => {
  const end = JSON.stringify({ type: "result", status: 200, data: { status: "completed", html } });
  const ask = async (lines) => {
    const seen = [];
    const result = await client(
      () =>
        new Response(lines.join("\n") + "\n", {
          headers: { "Content-Type": "application/x-ndjson" },
        }),
    ).submit({ kind: "generate", prompt: "x" }, { onProgress: (f) => seen.push(f) });
    return [result.status, seen.length];
  };
  const frame = (data) => JSON.stringify({ type: "progress", ...data });
  assert.deepEqual(await ask([frame({ stage: "writing" }), end]), ["completed", 1]);
  for (const bad of [
    { stage: "writing", section: "<b>" },
    { stage: "writing", text: "hello" },
    { stage: "done" },
    { stage: "sent" },
  ])
    assert.deepEqual(await ask([frame(bad), end]), ["unknown", 0]);
  assert.deepEqual(await ask([end, frame({ stage: "writing" })]), ["unknown", 0]);
});

test("the screen moves only forward, for its own attempt, and stays truthful when quiet", () => {
  let state = dispatch(createProgress(), { type: "SUBMIT", attemptId: "a", at: 0 }).state;
  const go = (event) => {
    const r = dispatch(state, { attemptId: "a", ...event });
    state = r.state;
    return r;
  };
  const now = () => deriveView(state).steps.find((s) => s.status === "current")?.label;
  assert.equal(now(), "Sending your idea");
  go({ type: "PROGRESS", stage: "sent", live: true, at: 1000 });
  assert.equal(now(), "Waiting for the AI to start writing");
  assert.equal(go({ type: "PROGRESS", attemptId: "b", stage: "writing" }).reason, "stale-attempt");
  go({ type: "PROGRESS", stage: "writing", section: "hero", at: 2000 });
  go({ type: "PROGRESS", stage: "writing", section: "menu", at: 80_000 });
  assert.equal(now(), "Writing your menu");
  go({ type: "TICK", at: 90_000 });
  assert.match(deriveView(state).body, /still writing/);
  go({ type: "TICK", at: 106_000 });
  assert.match(deriveView(state).body, /still waiting/);
  assert.equal(now(), "Waiting for the AI to continue");
  assert.equal(deriveView(state).steps[1].items.at(-1).note, "Started");
  go({ type: "PROGRESS", stage: "checking", at: 107_000 });
  assert.equal(go({ type: "PROGRESS", stage: "writing", at: 108_000 }).accepted, false);
  assert.equal(now(), "Checking the page");

  const failed = (reason, counted) =>
    deriveView(
      dispatch(state, { type: "RESOLVE_FAILED", attemptId: "a", counted, reason }).state,
    ).steps.at(-1)?.label;
  assert.equal(failed("ai_format", true), "The page couldn’t be used");
  assert.equal(failed("unconfirmed", null), undefined);
  assert.equal(failed("charged-unsaved", true), undefined);
  go({ type: "RESOLVE_COMPLETED", draftId: "p" });
  assert.equal(now(), "Opening your editor");
});

test("a failure names only the stage that was reached", () => {
  const last = (...frames) => {
    let state = dispatch(createProgress(), { type: "SUBMIT", attemptId: "a", at: 0 }).state;
    for (const frame of frames)
      state = dispatch(state, { type: "PROGRESS", attemptId: "a", at: 1, ...frame }).state;
    return deriveView(
      dispatch(state, { type: "RESOLVE_FAILED", attemptId: "a", counted: true, reason: "ai_busy" })
        .state,
    ).steps.at(-1).label;
  };
  const live = { stage: "sent", live: true };
  assert.equal(last(live), "The AI didn’t start writing");
  assert.equal(last({ stage: "sent", live: false }), "The AI didn’t return a page");
  assert.equal(last(live, { stage: "writing" }), "The AI stopped before finishing");
  assert.equal(
    last(live, { stage: "writing" }, { stage: "checking" }),
    "The page couldn’t be used",
  );
});

test("one change of stage is spoken once, by the stage line or by the words", () => {
  for (const startsAt of [5_000, 40_000, 120_000])
    for (const live of [true, false]) {
      let state = dispatch(createProgress(), { type: "SUBMIT", attemptId: "a", at: 0 }).state;
      const go = (event) => (state = dispatch(state, { attemptId: "a", ...event }).state);
      go({ type: "PROGRESS", stage: "sent", live, at: 100 });
      for (let at = 5_000; at <= startsAt; at += 5_000) go({ type: "TICK", at });
      for (const stage of live ? ["writing", "checking"] : ["checking"]) {
        const before = deriveView(state);
        go({ type: "PROGRESS", stage, at: startsAt + 1 });
        const after = deriveView(state);
        const spoken =
          Number(after.body !== before.body) +
          Number(after.stageAnnouncement && after.stageAnnouncement !== before.stageAnnouncement);
        assert.equal(spoken, 1, `${stage} at ${startsAt}, live ${live}`);
      }
    }
});

test("a Google model with another kind of call is never asked to stream", async () => {
  const r = await create(
    {
      liveModels: "gemma-4-31b-it",
      google: () =>
        Response.json({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: html }] } }],
        }),
    },
    { model: "gemma-4-31b-it" },
  );
  assert.equal(r.result.status, "completed");
  assert.equal("stream" in r.asked[0], false);
  assert.deepEqual(r.frames, [{ stage: "sent", live: false }, { stage: "checking" }]);
});
