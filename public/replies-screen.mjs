// The replies to a website's form (docs/V0.6-forms.md), for its owner. Opened
// from Review & publish by publish-studio-host.mjs.
//
// Answers are strangers' text: they are only ever set as text, never as HTML.
import { wasRefused } from "./publish-client.mjs";

const SESSION = new Set(["session_ended", "session_changed"]);
const EMAIL = /^[^\s@<>"?&]+@[^\s@<>"?&]+\.[^\s@<>"?&]+$/;
const two = (n) => String(n).padStart(2, "0");

// A spreadsheet would run a cell that starts like a formula.
const cell = (value) => {
  const text = /^[\s]*[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
// One row per reply, newest first, one column per question.
export function repliesCsv(replies) {
  const columns = [];
  const several = new Set(replies.map((r) => r.form)).size > 1;
  const rows = replies.map(({ at, form, answers }) => {
    const d = new Date(at);
    const row = new Map([
      [
        "Received",
        `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`,
      ],
      ...(several ? [["Form", String(form)]] : []),
    ]);
    for (const [question, answer] of answers) {
      let name = question;
      for (let n = 2; row.has(name); n++) name = `${question} (${n})`;
      row.set(name, answer);
    }
    for (const name of row.keys()) if (!columns.includes(name)) columns.push(name);
    return row;
  });
  // The mark at the start makes Excel read it as UTF-8.
  return (
    "\ufeff" +
    [columns, ...rows.map((row) => columns.map((name) => row.get(name) ?? ""))]
      .map((line) => line.map(cell).join(","))
      .join("\r\n") +
    "\r\n"
  );
}
const read = (reply) => ({ ...reply, answers: JSON.parse(reply.answers) });

let screens = 0;

export function mountRepliesScreen({
  root,
  client,
  projectId,
  title,
  onBack,
  save = download,
  formatDate = (at) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
}) {
  const doc = root.ownerDocument;
  const uid = "lwr" + ++screens;
  let closed = false;
  let ended = false;
  let busy = false;
  let loaded = false;
  let form = null;
  let replies = [];
  let next = null;
  let newest = null; // the newest reply shown; "Delete all" goes no further
  let message = "";

  const h = (tag, props = {}, ...children) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) k in el ? (el[k] = v) : el.setAttribute(k, v);
    el.append(...children);
    return el;
  };
  const button = (text, onclick, primary) =>
    h("button", { type: "button", className: primary ? "lwp-primary" : "", onclick }, text);

  const heading = h("h1", { tabIndex: -1 }, "Form replies");
  const count = h("strong");
  const note = h("p", { role: "status" });
  const keep = h("small");
  const csv = button("Download spreadsheet", exportAll, true);
  const accept = button("", toggle);
  const clear = button("Delete all", removeAll);
  clear.className = "lwp-danger";
  const retry = button("Try again", () => load());
  const list = h("ul", { className: "lwp-replies" });
  const refresh = button("Show new replies", () => load());
  const more = button("Show older replies", () => load(next));

  const dialogTitle = h("h2", { id: uid + "dialog" });
  const dialogText = h("p");
  const dialogActions = h("div", { className: "lwp-line lwp-end" });
  const dialog = h(
    "dialog",
    { className: "lwp-dialog", "aria-labelledby": uid + "dialog" },
    h("div", { className: "lwp-dialog-top" }, dialogTitle),
    h("div", { className: "lwp-dialog-body" }, dialogText),
    dialogActions,
  );
  root.replaceChildren(
    h(
      "section",
      { className: "lwp", "aria-label": "Form replies" },
      h(
        "div",
        { className: "lwp-heading" },
        h(
          "div",
          {},
          heading,
          h(
            "p",
            {},
            (title || "Untitled website") + " · Answers sent through your website’s form.",
          ),
        ),
        button("Back to publish", () => onBack?.()),
      ),
      h(
        "div",
        { className: "lwp-paper lwp-stack" },
        h(
          "div",
          { className: "lwp-line lwp-spread" },
          count,
          h("div", { className: "lwp-line lwp-actions" }, csv, accept, clear, refresh, retry),
        ),
        note,
        keep,
      ),
      list,
      h("div", { className: "lwp-line" }, more),
      dialog,
    ),
  );

  function card(reply) {
    const answers = h("dl");
    for (const [question, answer] of reply.answers)
      answers.append(
        h("dt", {}, question),
        h(
          "dd",
          {},
          EMAIL.test(answer) ? h("a", { href: "mailto:" + answer }, answer) : answer || "—",
        ),
      );
    const when = formatDate(reply.at);
    const remove = button("Delete", () => removeOne(reply));
    remove.className = "lwp-danger";
    remove.setAttribute("aria-label", "Delete the reply from " + when);
    remove.disabled = busy;
    return h(
      "li",
      { className: "lwp-paper" },
      h(
        "div",
        { className: "lwp-line lwp-spread" },
        h(
          "div",
          {},
          h("strong", {}, when),
          ...(reply.fresh ? [h("span", { className: "lwp-new" }, "New")] : []),
        ),
        remove,
      ),
      answers,
    );
  }
  function statusText() {
    if (ended) return "Sign in again to continue.";
    if (message) return message;
    if (!loaded) return busy ? "Checking your replies…" : "";
    if (form?.deleteAt)
      return `This form is offline. Its replies are deleted after ${formatDate(form.deleteAt)}. Download them if you need them.`;
    if (!form?.on) return "This form is offline. Its replies are deleted 30 days after it stopped.";
    if (form.paused) return "Your form stays on the website, but nobody can send it.";
    return form.total ? "" : "When someone sends your form, their answers appear here.";
  }
  function render() {
    if (closed) return;
    const total = form?.total ?? 0;
    const ready = loaded && !ended;
    count.textContent = !ready
      ? ended
        ? ""
        : busy
          ? "Loading…"
          : "Replies unavailable"
      : total
        ? `${total} ${total === 1 ? "reply" : "replies"}`
        : "No replies yet";
    note.textContent = statusText();
    note.hidden = !note.textContent;
    keep.textContent =
      ready && total && form.on
        ? "Replies are deleted after 12 months, or 30 days after your form goes offline."
        : "";
    csv.hidden = !ready || !total;
    clear.hidden = !ready || !total || !newest;
    refresh.hidden = !ready || !total || !!replies.length || !!next || busy;
    accept.hidden = !ready || !form?.on;
    accept.textContent = form?.paused ? "Take replies again" : "Stop taking replies";
    retry.hidden = ended || loaded || busy;
    more.hidden = ended || !next;
    for (const el of [csv, clear, accept, refresh, more]) el.disabled = busy;
    list.replaceChildren(...(ended ? [] : replies.map(card)));
  }
  function lose() {
    ended = true;
    form = null;
    replies = [];
    next = null;
    if (dialog.open) dialog.close();
  }
  // Runs one request at a time. Returns its value, or null after saying why not.
  async function run(work, failed, unconfirmed = failed) {
    if (busy || ended) return null;
    busy = true;
    message = "";
    render();
    const result = await work();
    if (closed) return null;
    busy = false;
    if (result.ok) return result.value;
    if (SESSION.has(result.code)) lose();
    else message = wasRefused(result) ? failed : unconfirmed;
    render();
    return null;
  }

  async function load(before) {
    const value = await run(
      () => client.replies(projectId, before),
      "Your replies couldn’t be loaded. Try again.",
    );
    if (!value) return;
    const at = replies.length;
    replies = before ? [...replies, ...value.replies.map(read)] : value.replies.map(read);
    next = value.next;
    form = value.form;
    if (!before) newest = replies[0]?.cursor ?? null;
    loaded = true;
    render();
    if (before) list.children[at]?.querySelector("button")?.focus({ preventScroll: true });
    // Shown now, so not new next time. "New" stays on screen for this visit.
    else if (replies[0]?.fresh)
      await client.changeReplies(projectId, { action: "seen", through: replies[0].cursor });
  }
  async function change(body, failed) {
    const value = await run(
      () => client.changeReplies(projectId, body),
      failed,
      "We couldn’t confirm this. You can safely try it again.",
    );
    if (value) form = value.form;
    return !!value;
  }
  async function toggle() {
    await change(
      { action: form.paused ? "resume" : "stop" },
      "We couldn’t change this. Try again.",
    );
    render();
  }
  function ask(text, body, yes, act) {
    dialogTitle.textContent = text;
    dialogText.textContent = body;
    const cancel = button("Cancel", () => dialog.close());
    dialogActions.replaceChildren(
      cancel,
      button(
        yes,
        () => {
          dialog.close();
          act();
        },
        true,
      ),
    );
    dialog.showModal();
    cancel.focus();
  }
  function removeOne(reply) {
    ask(
      "Delete this reply?",
      `The reply from ${formatDate(reply.at)} will be deleted. This can’t be undone.`,
      "Delete",
      async () => {
        if (await change({ action: "delete", id: reply.id }, "We couldn’t delete the reply."))
          replies = replies.filter((r) => r !== reply);
        render();
        if (!ended) heading.focus();
      },
    );
  }
  function removeAll() {
    const through = newest;
    ask(
      "Delete all replies?",
      "Every reply here will be deleted, including older ones not shown. This can’t be undone. Download them first if you need them.",
      "Delete all",
      async () => {
        const done = await change({ action: "delete", through }, "We couldn’t delete the replies.");
        // Reads again: a reply may have arrived meanwhile.
        if (done) {
          replies = [];
          next = newest = null;
          await load();
        } else render();
        if (!ended) heading.focus();
      },
    );
  }
  async function exportAll() {
    const all = [];
    const done = await run(async () => {
      let before;
      do {
        const page = await client.replies(projectId, before);
        if (!page.ok || closed) return page;
        all.push(...page.value.replies.map(read));
        before = page.value.next;
      } while (before);
      return { ok: true, value: true };
    }, "The spreadsheet couldn’t be made. Try again.");
    if (!done) return;
    save(doc, repliesCsv(all), (title || "website") + " replies.csv");
    render();
  }

  render();
  const ready = load();
  return {
    ready,
    focus: () => heading.focus(),
    close() {
      closed = true;
      if (dialog.open) dialog.close();
      root.replaceChildren();
    },
  };
}

function download(doc, text, name) {
  const url = URL.createObjectURL(new globalThis.Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = name.replace(/[\\/:*?"<>|]+/g, " ");
  link.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
