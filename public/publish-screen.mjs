// Review & publish screen (#62), after the approved Studio V8 Publish page.
// Studio opens it through publish-studio-host.mjs, off by default.
//
// What the page says about the public site comes only from the server's status,
// which is based on a check of the public address. A request that was accepted,
// or whose reply was lost, is never shown as published or unpublished.
import { previewDocument } from "./design.js";
import { wasRefused } from "./publish-client.mjs";

const ADDRESS = /^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const POLL_MS = [3000, 5000, 10000, 15000, 20000];
export const SLOW_MS = 5 * 60 * 1000;
export const STOP_MS = 20 * 60 * 1000;

// A starting point from the website's name; the server decides what is allowed.
export function suggestAddress(title) {
  const name = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return name.length < 3 ? (name ? name + "-site" : "my-website") : name;
}

const ADDRESS_HELP =
  "Use 3 to 63 lowercase letters, numbers and single hyphens. Start and end with a letter or number.";
const CONTACT_HELP = "Enter an email address, such as hello@example.com.";
const CONTACT_USE =
  "Anyone who visits can see this email. People use it to ask about their answers or have them deleted. We never fill in your sign-in email for you.";
const MESSAGES = {
  invalid_contact: CONTACT_HELP,
  invalid_address: "That name isn’t available. Try a different one.",
  address_taken: "That name is already taken. Try a different one.",
  invalid_document: "This version can’t be published because the page is incomplete or too large.",
  unsupported_content: "This version has content we can’t publish. Edit it, save, and try again.",
  review_changed: "This page changed since you reviewed it. Please review it again.",
  stale_version:
    "This website was changed somewhere else. We’ve refreshed this page. Please review it again.",
  revision_not_found: "We couldn’t find that saved version. Save your draft and try again.",
  not_published: "This website isn’t published.",
  publishing_full: "Publishing is full right now. Your draft is saved.",
  taken_down: "Liveward removed this website, so it can’t be published.",
  account_closed: "This account is closed, so it can’t publish.",
};
const limitText = (limit, upgrade) =>
  limit === 0
    ? `Your plan doesn’t include a live website.${upgrade ? " Upgrade to publish this one." : ""} Your draft is saved.`
    : `Your plan includes ${limit} live ${limit === 1 ? "website" : "websites"}. Unpublish another website${upgrade ? " or upgrade your plan" : ""} to publish this one. Your draft is saved.`;
// The Form replies card: [dot, label, text].
function formStatus(form, live) {
  if (!form)
    return live
      ? ["off", "Offline", "The form on your live website is off."]
      : [
          "off",
          "Not published",
          "Your draft has a form. Choose whether to take replies when publishing.",
        ];
  const { on, paused, total, fresh } = form;
  const count =
    (fresh ? `${fresh} new · ` : "") +
    (total ? `${total} ${total === 1 ? "reply" : "replies"} in all.` : "No replies yet.");
  if (!on) return ["off", "Offline", "The form is offline. " + count];
  if (paused)
    return ["off", "Stopped", "Your form stays visible, but nobody can send it. " + count];
  return [
    "on",
    "Taking replies",
    total ? count : count + " When someone sends your form, answers appear here.",
  ];
}
const SESSION = new Set(["session_ended", "session_changed"]);

let screens = 0;

// `client`: createPublishClient(). `getSaved()`: the confirmed saved version,
// { revisionId, unsaved }. `storage` keeps one unanswered request so a reload
// can still find out what happened to it.
export function mountPublishScreen({
  root,
  client,
  projectId,
  title,
  getSaved,
  onBack,
  onSave,
  onExport,
  onReplies, // opens the replies to this website's form
  hasForm = () => false, // whether the open website has a form
  onUpgrade, // only when there is a plan to move to
  onSessionLost = () => {},
  storage = globalThis.sessionStorage,
  clipboard = globalThis.navigator?.clipboard,
  newId = () => globalThis.crypto.randomUUID(),
  now = Date.now,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  const doc = root.ownerDocument;
  const uid = "lwp" + ++screens;
  let closed = false;
  let site = null; // last server status
  let failed = false; // the status could not be read
  let busy = null; // "review" | "send" | "save"
  let lost = null; // { body, recorded } for a request without a known outcome
  let message = "";
  let done = null; // the change this visit made, once confirmed
  let watching = null; // { since, step, timer }
  let address = null; // what the customer typed
  let ended = false;

  const h = (tag, props = {}, ...children) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k in el && k !== "list") el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...children);
    return el;
  };
  const button = (text, onclick, primary) =>
    h("button", { type: "button", className: primary ? "lwp-primary" : "", onclick }, text);

  const heading = h("h1", { tabIndex: -1 }, "Review & publish");
  const panelTitle = h("strong");
  const link = h("a", { target: "_blank", rel: "noopener noreferrer" });
  const open = h(
    "a",
    { className: "lwp-button lwp-primary", target: "_blank", rel: "noopener noreferrer" },
    "Open site ↗",
  );
  const copy = button("Copy link", copyLink);
  const copyStatus = h("small", { role: "status" });
  const manual = h("input", { readOnly: true, hidden: true, "aria-label": "Website address" });
  const panelNote = h("small");
  const panel = h(
    "div",
    { className: "lwp-panel lwp-stack", hidden: true, tabIndex: -1 },
    panelTitle,
    link,
    h("div", { className: "lwp-line" }, open, copy),
    panelNote,
    copyStatus,
    manual,
  );
  const nameInput = h("input", {
    id: uid + "name",
    maxLength: 63,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: false,
    oninput: () => {
      address = nameInput.value.trim().toLowerCase();
      message = "";
      render();
    },
  });
  const addressText = h("p", { id: uid + "address" });
  const status = h("strong");
  const publish = button("Publish website", () => review("publish"), true);
  const unpublish = button("Unpublish", confirmRemoval);
  const note = h("p", { className: "lwp-note", role: "status" });
  const retry = button("Try again", resend);
  const check = button("Check again", () => refresh(true));
  const plans = button("See plans", () => onUpgrade());
  const saved = h("p");
  const save = button("Save private draft", saveDraft);
  const preview = button("Preview website", () => review("preview"));
  const exportHtml = button("Export HTML", () => onExport?.());
  const formState = h("span", { className: "lwp-state" });
  const formText = h("p");
  const readReplies = button("Read replies", () => onReplies(), true);
  const formChoice = button("Form settings", () => review("form"));
  const formCard = h(
    "div",
    { className: "lwp-paper lwp-stack", hidden: true },
    h("div", { className: "lwp-line lwp-spread" }, h("h2", {}, "Form replies"), formState),
    formText,
    h("div", { className: "lwp-line" }, readReplies, formChoice),
    h("small", {}, "One working form per website for now. Other forms stay off."),
  );
  save.hidden = !onSave;
  exportHtml.hidden = !onExport;

  const dialogTitle = h("h2", { id: uid + "dialog" });
  const dialogClose = button("✕", () => dialog.close());
  const dialogBody = h("div", { className: "lwp-dialog-body" });
  const dialogActions = h("div", { className: "lwp-line lwp-end" });
  const dialog = h(
    "dialog",
    { className: "lwp-dialog", "aria-labelledby": uid + "dialog" },
    h("div", { className: "lwp-dialog-top" }, dialogTitle, dialogClose),
    dialogBody,
    dialogActions,
  );
  const frame = h("iframe", { sandbox: "", title: "Website preview" });
  const viewer = h(
    "dialog",
    { className: "lwp-viewer", "aria-labelledby": uid + "viewer" },
    h(
      "div",
      { className: "lwp-line lwp-spread" },
      h(
        "div",
        {},
        h("small", {}, "Saved version preview"),
        h("h2", { id: uid + "viewer" }, title || "Untitled website"),
      ),
      button("Close", () => viewer.close()),
    ),
    frame,
  );
  // Leaves no customer page behind in a closed dialog.
  viewer.addEventListener("close", () => frame.removeAttribute("srcdoc"));

  const screen = h(
    "section",
    { className: "lwp", "aria-label": "Review & publish" },
    h(
      "div",
      { className: "lwp-heading" },
      h(
        "div",
        {},
        heading,
        h("p", {}, (title || "Untitled website") + " · Preview your draft before publishing."),
      ),
      button("Back to editor", () => onBack?.()),
    ),
    h(
      "div",
      { className: "lwp-two" },
      h(
        "div",
        { className: "lwp-paper lwp-stack" },
        panel,
        h("h2", {}, "Website address"),
        h("label", { htmlFor: uid + "name" }, "Website name", nameInput),
        addressText,
        h("div", { className: "lwp-line lwp-spread" }, status, publish, unpublish),
        note,
        h("div", { className: "lwp-line" }, retry, check, plans),
      ),
      h(
        "div",
        { className: "lwp-side" },
        formCard,
        h(
          "div",
          { className: "lwp-paper lwp-stack" },
          h("h2", {}, "Draft & export"),
          saved,
          save,
          preview,
          exportHtml,
        ),
      ),
    ),
    dialog,
    viewer,
  );
  nameInput.setAttribute("aria-describedby", uid + "address");
  root.replaceChildren(screen);

  const key = () => {
    const ref = client.accountRef();
    return ref && "liveward-publish:" + ref + ":" + projectId;
  };
  function remember(body) {
    try {
      const k = key();
      if (k) body ? storage?.setItem(k, JSON.stringify(body)) : storage?.removeItem(k);
    } catch {
      // Without storage a reload shows the server's status, but can't offer a retry.
    }
  }
  function recall() {
    try {
      const body = JSON.parse(storage?.getItem(key()) ?? "null");
      return typeof body?.operationId === "string" && typeof body.kind === "string" ? body : null;
    } catch {
      return null;
    }
  }

  const wasLive = () => site?.lastConfirmed?.state === "live";
  const firstTime = () => site?.epoch === 0;
  // Something is, or may be, public: removal is always offered for it.
  const removable = () =>
    ["publishing", "live", "updating"].includes(site?.status) ||
    (site?.status === "unconfirmed" && (wasLive() || !site.lastConfirmed));
  const full = () =>
    !removable() &&
    !["removing", "unconfirmed"].includes(site?.status) &&
    !!site?.slots &&
    site.slots.used >= site.slots.limit;
  // Long addresses wrap before the website's name, not inside it.
  const breakable = (url) => {
    const at = url.slice(0, -1).lastIndexOf("/") + 1;
    return [url.slice(0, at), h("wbr"), url.slice(at)];
  };
  const nameNow = () => site?.address ?? address ?? suggestAddress(title);

  function statusText() {
    if (failed) return "Couldn’t check";
    if (lost && lost.recorded === undefined) return "Couldn’t confirm";
    return (
      {
        not_published: "Private draft",
        publishing: "Publishing…",
        live: draftIsNewer() ? "Live · Unpublished changes" : "Live",
        updating: "Updating…",
        removing: "Unpublishing…",
        unpublished: "Unpublished",
        unconfirmed: "Couldn’t confirm",
        taken_down: "Removed by Liveward",
      }[site?.status] ?? "Checking…"
    );
  }
  const draftIsNewer = () => {
    const { revisionId } = getSaved();
    return !!revisionId && site?.lastConfirmed?.revisionId !== revisionId;
  };
  function noteText() {
    if (ended) return "Sign in again to continue. Your draft is saved.";
    if (busy === "review") return "Preparing your saved version…";
    if (busy === "send") return "Sending…";
    if (lost)
      return lost.recorded === false
        ? "Your last request didn’t reach us, so nothing changed. You can send it again."
        : "We couldn’t confirm your last request. We’re checking what happened. It can’t run twice.";
    if (message) return message;
    if (failed) return "We couldn’t check this website’s status. Nothing was changed.";
    const slow = watching && now() - watching.since >= SLOW_MS;
    const wait = slow
      ? " This is taking longer than usual."
      : " This usually takes a few minutes. You can leave this page.";
    switch (site?.status) {
      case "publishing":
        return "We’re publishing your website and checking its address." + wait;
      case "updating":
        return (
          "Your website stays online. Visitors may see the previous version until the update is confirmed." +
          wait
        );
      case "removing":
        return "Your website may still open until removal is confirmed." + wait;
      case "unconfirmed":
        return "We can’t confirm what visitors see at this address right now. We’ll keep checking.";
      case "unpublished":
        return "Your website is no longer public. Your private draft is still here.";
      case "taken_down":
        return MESSAGES.taken_down + " You can still edit and export your draft.";
    }
    if (site && full()) return limitText(site.slots.limit, !!onUpgrade);
    if (site && !getSaved().revisionId) return "Save your draft before publishing.";
    if (getSaved().unsaved) return "Save your latest changes to include them.";
    if (site?.status === "not_published")
      return "Your website stays private until you publish it. Its address can’t be changed later.";
    return "";
  }

  function render() {
    if (closed) return;
    const { revisionId, unsaved } = getSaved();
    const fixed = !!site?.address;
    const name = nameNow();
    if (nameInput.value !== name && (fixed || address === null)) nameInput.value = name;
    nameInput.readOnly = fixed;
    const valid = fixed || ADDRESS.test(name);
    nameInput.setAttribute("aria-invalid", String(!valid));
    if (!valid) addressText.textContent = ADDRESS_HELP;
    else if (site)
      addressText.replaceChildren(...breakable(site.url ?? site.addressBase + name + "/"));
    else addressText.textContent = "";

    const showPanel =
      !ended && !failed && (site?.status === "live" || (site?.status === "updating" && wasLive()));
    panel.hidden = !showPanel;
    if (showPanel) {
      panelTitle.textContent =
        site.status === "updating"
          ? "Published · Update in progress"
          : ({ publish: "Website published", update: "Website updated" }[done] ?? "Published");
      link.href = open.href = site.url;
      link.replaceChildren(...breakable(site.url));
      panelNote.textContent = "Anyone with this link can open your website.";
    }
    status.textContent = statusText();
    const quiet = !!busy || ended || failed || !site;
    const settled = ["not_published", "live", "unpublished"].includes(site?.status);
    publish.textContent = site?.status === "live" ? "Update website" : "Publish website";
    publish.hidden = site?.status === "taken_down" || (!!site && !settled);
    publish.disabled =
      quiet ||
      !!lost ||
      !valid ||
      !revisionId ||
      !!unsaved ||
      full() ||
      (site.status === "live" && !draftIsNewer());
    unpublish.hidden = !removable();
    unpublish.disabled = quiet;
    note.textContent = noteText();
    note.hidden = !note.textContent;
    retry.hidden = ended || lost?.recorded !== false;
    retry.disabled = !!busy;
    const stopped = !watching && !!site && !settled && site.status !== "taken_down";
    check.hidden = ended || !(failed || stopped || (lost && lost.recorded !== false));
    check.disabled = !!busy;
    plans.hidden = !onUpgrade || ended || failed || !!lost || !full();
    const form = ended ? null : site?.form;
    // A form can be turned on or off without another change to the page.
    const choosable = !ended && site?.forms === true && settled && hasForm();
    readReplies.hidden = !form || !onReplies;
    formChoice.hidden = !choosable;
    formChoice.disabled = quiet || !!lost || !valid || !revisionId || !!unsaved || full();
    formCard.hidden = readReplies.hidden && formChoice.hidden;
    const [dot, label, text] = formStatus(form, site?.status === "live");
    formState.dataset.state = dot;
    formState.textContent = label;
    formText.textContent = text;
    saved.textContent = unsaved
      ? "You have changes that aren’t saved."
      : revisionId
        ? "Your private draft is saved."
        : "Nothing is saved yet.";
    save.disabled = !!busy || ended || !unsaved;
    preview.disabled = !!busy || ended || !revisionId;
  }

  function lose() {
    ended = true;
    site = null;
    lost = null;
    stopWatching();
    if (dialog.open) dialog.close();
    if (viewer.open) viewer.close();
    render();
    onSessionLost();
  }

  function stopWatching() {
    if (watching?.timer) clearTimer(watching.timer);
    watching = null;
  }
  // Follows an unfinished change, less often as time passes, then stops.
  function watch() {
    const follow =
      (lost && lost.recorded === undefined) ||
      ["publishing", "updating", "removing", "unconfirmed"].includes(site?.status);
    if (!follow || ended || closed) return stopWatching();
    watching ??= { since: now(), step: 0, timer: null };
    if (now() - watching.since >= STOP_MS) return stopWatching();
    if (watching.timer) clearTimer(watching.timer);
    const delay = POLL_MS[Math.min(watching.step++, POLL_MS.length - 1)];
    watching.timer = setTimer(() => {
      watching.timer = null;
      refresh();
    }, delay);
  }

  let reading = null;
  let queued = false;
  async function refresh(again = false) {
    if (again) stopWatching();
    // An explicit refresh during an in-flight read must not be swallowed:
    // that read may predate a session ending, so queue one trailing read.
    if (reading) {
      queued = true;
      return reading;
    }
    reading = (async () => {
      do {
        queued = false;
        await read();
      } while (queued && !closed);
    })().finally(() => {
      reading = null;
      if (queued && !closed) refresh();
    });
    return reading;
  }
  async function read() {
    if (lost && lost.recorded === undefined) {
      const found = await client.operation(projectId, lost.body.operationId);
      if (closed) return;
      if (found.ok) {
        if (found.value.recorded) settleLost();
        else lost = { ...lost, recorded: false };
      } else if (SESSION.has(found.code)) return lose();
    }
    const before = site;
    const result = await client.status(projectId);
    if (closed) return;
    if (!result.ok) {
      if (SESSION.has(result.code)) return lose();
      // Keep showing the last known state while a change is being followed.
      failed = !watching;
    } else {
      failed = false;
      site = result.value.site;
      if (before && before.status !== "live" && site.status === "live" && done) {
        render();
        panel.focus({ preventScroll: true });
        panel.scrollIntoView?.({ block: "nearest" });
      }
    }
    watch();
    render();
  }
  function settleLost() {
    done = lost.body.kind === "unpublish" ? null : lost.body.expectedEpoch ? "update" : "publish";
    lost = null;
    remember(null);
  }

  // `act` returns false to keep the question open. `no` is a second answer and
  // `close` names the ✕. Returns the button that says yes.
  function ask(heading, body, yes, act, { no, close } = {}) {
    dialogTitle.textContent = heading;
    dialogClose.hidden = !close;
    if (close) dialogClose.setAttribute("aria-label", close);
    dialogBody.replaceChildren(...body);
    const cancel = button("Cancel", () => dialog.close());
    const go = button(
      yes,
      () => {
        if (act() !== false) dialog.close();
      },
      true,
    );
    dialogActions.replaceChildren(cancel, ...(no ? [no] : []), go);
    if (!dialog.open) dialog.showModal();
    cancel.focus();
    return go;
  }
  // Shown before the publish question when the page has a form that can work.
  function askForm(revisionId, several) {
    const ready = () => !!contact.value.trim() && contact.checkValidity();
    const allow = () => (turnOn.disabled = !ready() || !agree.checked);
    const contact = h("input", {
      type: "email",
      id: uid + "contact",
      maxLength: 254,
      autocomplete: "email",
      placeholder: "hello@example.com",
      value: site.form?.contact ?? "",
      "aria-describedby": uid + "contact-help",
      oninput: () => {
        contact.removeAttribute("aria-invalid");
        if (help.textContent !== CONTACT_USE) help.textContent = CONTACT_USE;
        allow();
      },
      onchange: () => {
        if (!contact.value || ready()) return;
        contact.setAttribute("aria-invalid", "true");
        help.textContent = CONTACT_HELP;
      },
    });
    const agree = h("input", { type: "checkbox", required: true, onchange: allow });
    const help = h("small", { id: uid + "contact-help", role: "status" }, CONTACT_USE);
    const next = (form) => {
      if (getSaved().revisionId === revisionId) review("publish", form);
      else {
        message = MESSAGES.review_changed;
        render();
      }
    };
    const turnOn = ask(
      "Turn on your form?",
      [
        h(
          "p",
          {},
          "Your website has a form. Turn it on so visitors can send replies when you publish, or leave it off. You read replies here in Liveward, which keeps them for up to 12 months.",
        ),
        h("label", { htmlFor: contact.id }, "Contact email shown next to the form", contact),
        help,
        h(
          "label",
          { className: "lwp-agree" },
          agree,
          h(
            "span",
            {},
            "By turning it on, you agree to use the answers only for what your form says, to follow the privacy laws that apply to you, and not to ask for health, payment or identity details. Forms can’t be used on websites for children or teens under 18.",
          ),
        ),
        ...(several
          ? [
              h(
                "p",
                { className: "lwp-notice" },
                "Only one form can be turned on per website. Other forms will be published switched off.",
              ),
            ]
          : []),
      ],
      "Turn on form",
      () => {
        if (!ready() || !agree.checked) return false;
        next({ contact: contact.value.trim() });
      },
      {
        no: button("Leave it off", () => {
          dialog.close();
          next(null);
        }),
        close: "Close form settings",
      },
    );
    allow();
    contact.focus();
  }
  // What the publish question says about the page's forms.
  function formWarning(html, form, count, several) {
    const settings = () => askForm(getSaved().revisionId, several);
    const off = html.includes("<div data-liveward-form");
    if (form && count)
      return [
        h(
          "p",
          {},
          "Your form will be on. Visitors see " +
            form.contact +
            " next to it." +
            (off
              ? " Another form on this page can’t be turned on, and will show switched off."
              : ""),
        ),
        button("Form settings", settings),
      ];
    if (!off) return [];
    return [
      h(
        "p",
        { className: "lwp-warning" },
        h(
          "strong",
          {},
          count ? "Your form will be off." : "The form on this website won’t work yet.",
        ),
        " Visitors will see it switched off and can’t send you anything. Add another way to reach you, such as an email address or phone number." +
          (site.form?.total ? " The replies you have are deleted after 30 days." : ""),
      ),
      ...(count ? [button("Form settings", settings)] : []),
    ];
  }
  function show(html) {
    frame.setAttribute("srcdoc", previewDocument(html));
    viewer.showModal();
  }

  // Loads the exact page the server would publish, then asks.
  // `choice` is the owner's answer about the page's form: { contact }, or null
  // to leave it off. Until they answer, an update keeps a form that is on.
  async function review(purpose, choice) {
    if (busy) return;
    const { revisionId } = getSaved();
    if (!revisionId) return;
    const opener = doc.activeElement;
    busy = "review";
    message = "";
    render();
    const chosen =
      choice !== undefined ? choice : site?.form?.on ? { contact: site.form.contact } : null;
    const page = await client.review(projectId, revisionId, chosen);
    if (closed) return;
    busy = null;
    if (!page.ok) {
      if (SESSION.has(page.code)) return lose();
      message = MESSAGES[page.code] ?? "We couldn’t prepare your preview. Nothing was changed.";
      return render();
    }
    render();
    opener?.focus?.();
    if (purpose === "preview") return show(page.value.html);
    if (!site) return;
    const forms = page.value.forms ?? 0;
    const several = (page.value.html.match(/<form\b|<div data-liveward-form/gi)?.length ?? 0) > 1;
    if (purpose === "form" && !forms) {
      message =
        "This form can’t be turned on. Forms can’t ask for passwords, files or card details.";
      return render();
    }
    if (forms && choice === undefined && (purpose === "form" || !chosen))
      return askForm(revisionId, several);
    const updating = site.status === "live";
    const body = {
      operationId: newId(),
      kind: "publish",
      expectedEpoch: site.epoch,
      revisionId,
      digest: page.value.digest,
      ...(firstTime() && { address: nameNow() }),
      ...(chosen && { form: chosen }),
    };
    const url = site.url ?? site.addressBase + nameNow() + "/";
    ask(
      (updating ? "Update " : "Publish ") + (title || "this website") + "?",
      [
        h(
          "p",
          {},
          updating
            ? "Visitors at " + url + " will see this saved version."
            : "Your website will be public at " + url + ". Anyone with the link can open it.",
        ),
        ...formWarning(page.value.html, chosen, forms, several),
        ...(firstTime() ? [h("p", {}, "You can’t change this address later.")] : []),
        button("Preview this version", () => show(page.value.html)),
      ],
      updating ? "Update website" : "Publish website",
      () => {
        // The draft moved on while the question was open: ask again.
        if (getSaved().revisionId !== revisionId) {
          message = MESSAGES.review_changed;
          return render();
        }
        done = updating ? "update" : "publish";
        send(body);
      },
    );
  }

  function confirmRemoval() {
    if (busy || !site) return;
    ask(
      "Unpublish website?",
      [
        h(
          "p",
          {},
          "Your website will stop being public. The private draft will stay available, and this address stays reserved for you.",
        ),
        ...(site.form?.total
          ? [
              h(
                "p",
                { className: "lwp-warning" },
                "Your form stops too, and its replies are deleted after 30 days. Download them first if you need them.",
              ),
            ]
          : []),
      ],
      "Unpublish",
      () => {
        done = null;
        send({ operationId: newId(), kind: "unpublish", expectedEpoch: site.epoch });
      },
    );
  }

  async function send(body) {
    if (busy) return;
    busy = "send";
    message = "";
    lost = null;
    copyStatus.textContent = "";
    remember(body);
    render();
    const result = await client.change(projectId, body);
    if (closed) return;
    busy = null;
    if (result.ok) {
      remember(null);
      site = result.value.site;
      failed = false;
    } else if (SESSION.has(result.code)) {
      // Kept for this account's next visit: the change may have been recorded.
      return lose();
    } else if (wasRefused(result)) {
      remember(null);
      done = null;
      message =
        result.code === "site_limit" && site?.slots
          ? limitText(site.slots.limit, !!onUpgrade)
          : (MESSAGES[result.code] ?? "We couldn’t do that. Nothing was changed.");
      const text = message;
      render();
      await refresh();
      message = text;
    } else lost = { body };
    stopWatching();
    watch();
    render();
  }
  // The same operation with the same ID: if the first one did arrive, the
  // server returns it instead of doing it twice.
  function resend() {
    if (busy || !lost) return;
    const { body } = lost;
    done = body.kind === "unpublish" ? null : body.expectedEpoch ? "update" : "publish";
    send(body);
  }

  async function saveDraft() {
    if (busy) return;
    busy = "save";
    render();
    let ok = false;
    try {
      ok = (await onSave()) !== false;
    } catch {
      // Reported below.
    }
    if (closed) return;
    busy = null;
    message = ok ? "" : "We couldn’t save your draft. Your changes are still in the editor.";
    render();
  }
  async function copyLink() {
    const url = site?.url;
    if (!url) return;
    manual.hidden = true;
    try {
      await clipboard.writeText(url);
      copyStatus.textContent = "Link copied.";
    } catch {
      manual.hidden = false;
      manual.value = url;
      manual.focus();
      manual.select();
      copyStatus.textContent = "Copy the selected address.";
    }
  }

  const left = recall();
  if (left) lost = { body: left };
  render();
  const ready = refresh();
  return {
    ready,
    refresh,
    // Call after a save, or when the draft has new changes.
    draftChanged: render,
    focus: () => heading.focus(),
    close() {
      closed = true;
      stopWatching();
      if (dialog.open) dialog.close();
      if (viewer.open) viewer.close();
      root.replaceChildren();
    },
  };
}
