// Live progress while a website is written (#245). Two parts: reading a model's
// reply as it arrives, and the few facts about it that the page may show.
// A progress frame names a stage, and at most the kind of a section from the
// fixed list below. It never carries the idea, the reply or any page text.
const MAX_REPLY_CHARS = 1_048_576;
const MAX_LINE_CHARS = 262_144;
const STILL_WRITING_MS = 10_000;
const MAX_SECTIONS = 12; // the section contract's own limit

// Models whose replies are read as they are written. Every other model still
// reports the stages around its reply. Empty or unset: none.
export const liveModelIds = (env) =>
  new Set(
    String(env?.LIVE_PROGRESS_MODELS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

// Reads a chat completion sent as server-sent events and returns it in the shape
// of an ordinary reply, so every later check is the same. onText gets each piece.
export async function readChatStream(body, onText = () => {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const pieces = [];
  let size = 0;
  let finish = null;
  let refusal = null;
  let usage;
  let ended = false;
  let rest = "";
  const line = (text) => {
    if (text.length > MAX_LINE_CHARS) throw Error("provider response too large");
    if (ended || !text.startsWith("data:")) return;
    const data = text.slice(5).trim();
    if (!data) return;
    if (data === "[DONE]") {
      ended = true;
      return;
    }
    const event = JSON.parse(data);
    // Keep only the status: the provider's words can echo the prompt.
    if (event.error) throw Object.assign(Error("provider stream error"), errorStatus(event.error));
    if (event.usage) usage = event.usage;
    const choice = event.choices?.[0];
    if (choice?.finish_reason) finish = choice.finish_reason;
    const refused = choice?.delta?.refusal;
    if (typeof refused === "string" && refused) {
      size += refused.length;
      if (size > MAX_REPLY_CHARS) throw Error("provider response too large");
      refusal = (refusal ?? "") + refused;
    }
    const piece = choice?.delta?.content;
    if (typeof piece !== "string" || !piece) return;
    size += piece.length;
    if (size > MAX_REPLY_CHARS) throw Error("provider response too large");
    pieces.push(piece);
    onText(piece);
  };
  try {
    while (!ended) {
      const { done, value } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = done ? "" : lines.pop();
      if (rest.length > MAX_LINE_CHARS) throw Error("provider response too large");
      for (const text of lines) line(text);
      if (done) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  // Only the model's own finish reason ends a reply. [DONE] alone, or a cut
  // connection, must never pass for a finished page.
  if (!finish) throw Error("provider stream ended early");
  return {
    choices: [
      {
        finish_reason: finish,
        message: { content: pieces.join(""), ...(refusal ? { refusal } : {}) },
      },
    ],
    ...(usage ? { usage } : {}),
  };
}
const errorStatus = (error) => (Number.isInteger(error?.code) ? { status: error.code } : {});

// Turns what happens during one generation into progress frames. emit may be
// called after the browser has gone; a failed emit never affects the work.
export function createProgressReporter(emit, kinds, clock = Date.now) {
  const sectionStart = new RegExp('(?<!\\\\)"kind"\\s*:\\s*"(' + kinds.join("|") + ')"', "g");
  let writing = false;
  let sections = 0;
  let last = 0;
  let unread = "";
  const send = (frame) => {
    last = clock();
    try {
      emit({ type: "progress", ...frame });
    } catch {
      // Progress is only something to look at.
    }
  };
  return Object.freeze({
    // live: whether this model's reply will be read as it is written.
    sent: (live) => send({ stage: "sent", live }),
    text(piece, structured) {
      if (!writing) {
        writing = true;
        send({ stage: "writing" });
      }
      if (structured) {
        unread += piece;
        sectionStart.lastIndex = 0;
        let read = 0;
        for (let m; (m = sectionStart.exec(unread)); read = sectionStart.lastIndex)
          if (++sections <= MAX_SECTIONS) send({ stage: "writing", section: m[1] });
        // Keep only enough to recognise a section name split across two pieces.
        unread = unread.slice(Math.max(read, unread.length - 64));
      }
      if (clock() - last >= STILL_WRITING_MS) send({ stage: "writing" });
    },
    checking: () => send({ stage: "checking" }),
  });
}
