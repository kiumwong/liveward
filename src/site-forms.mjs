// Working forms on public pages (docs/V0.6-forms.md). Runs while the public
// page is built: a form we can receive is pointed at the forms service, with
// plain field names and a list of its fields. Any other form is left for
// switchOffForms (public-page.mjs).
//
// The field list travels in the page itself, so the page the customer reviews
// and its digest cover it. publication.mjs copies it to public_forms in the
// same batch that makes the page live.
import { scan } from "./badge.mjs";
import { FORMS_ORIGIN } from "./site-csp.mjs";

// The address people can ask about their answers. It is public.
const CONTACT = /^[A-Za-z0-9.!#$%*+/=?^_{|}~-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
export const validContact = (v) => typeof v === "string" && v.length <= 254 && CONTACT.test(v);

// The most any page can have. An account's plan may allow fewer
// (plan-capabilities.mjs).
export const MAX_FORMS = 3;
export const MAX_FIELDS = 20;
const MAX_OPTIONS = 50;
const MAX_LABEL = 200;
const MAX_FIELDS_JSON = 8000;
export const FORM_ID = /^[0-9a-f]{32}$/;
// People never see this field; simple bots fill it in.
export const TRAP = "lw_extra";

const TEXT_TYPES = new Set([
  "text",
  "email",
  "tel",
  "url",
  "search",
  "number",
  "range",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
  "color",
]);
// A form that asks for any of these stays switched off, so a site can't be
// used to collect them. It covers what New York's data breach law calls private
// information, medical details included (docs/V0.6-forms-privacy.md).
const SENSITIVE =
  /pass(?:word|code|port)|\bpin\b|\bcv[vc]\b|(?:credit|debit|bank).?card|card.?n(?:umber|o\b)|\biban\b|sort.?code|(?:routing|account).?number|social.?security|\bssn\b|national.?insurance|\botp\b|one.?time.?(?:code|pass)|seed.?phrase|private.?key|driver\W?s?\W?licen[cs]e|medical|medication|prescription|diagnos[ie]s|symptom|health.?(?:condition|histor|insurance|plan|problem|record)|insurance.?(?:id\b|member|number|policy)|biometric|fingerprint|病历|病歷|病史|症状|症狀|诊断|診斷|医保|醫保|健保|驾照|駕照|驾驶证|駕駛執照|密码|密碼|信用卡|银行卡|銀行卡|身份证|身份證|护照|護照|验证码|驗證碼/i;

const DROPPED = new Set([
  "action",
  "method",
  "target",
  "enctype",
  "accept-charset",
  "novalidate",
  "name",
  "form",
  "formaction",
  "formmethod",
  "formtarget",
  "formenctype",
  "formnovalidate",
]);

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (text) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));?/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
export const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g;
// The first of two equal attributes wins, as in a browser.
function attributes(html, tag) {
  const out = new Map();
  const text = html.slice(tag.start + 1 + tag.name.length, tag.end - 1);
  for (const [, name, a, b, c] of text.matchAll(ATTR)) {
    const key = name.toLowerCase();
    if (!out.has(key)) out.set(key, decode(a ?? b ?? c ?? ""));
  }
  return out;
}
function openTag(name, attrs, set = {}) {
  let out = "<" + name;
  for (const [key, value] of attrs)
    if (!DROPPED.has(key) && !(key in set)) out += ` ${key}="${escapeHtml(value)}"`;
  for (const [key, value] of Object.entries(set)) out += ` ${key}="${escapeHtml(value)}"`;
  return out + ">";
}

const tidy = (text) =>
  decode(text)
    .replace(/\s+/g, " ")
    .replace(/[\s:*]+$/, "")
    .trim()
    .slice(0, MAX_LABEL);
const fromName = (name) => {
  const words = tidy((name ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_.[\]]+/g, " "));
  return words && words[0].toUpperCase() + words.slice(1);
};

// Reads one form (`tags` runs from <form> to </form>). Returns its fields and
// the edits that make it work, or null when it must stay switched off.
function readForm(html, tags) {
  const edits = [];
  const items = []; // every control, in order
  const groups = new Map(); // radio buttons and checkboxes that share a name
  const labelFor = new Map();
  const legends = [];
  let label = null;
  let select = null;
  let skipping = null; // inside text that is not a label
  let submit = false;

  for (let k = 1; k < tags.length; k++) {
    const tag = tags[k];
    const text = html.slice(tags[k - 1].end, tag.start).replace(/<!--[\s\S]*?-->/g, "");
    if (!skipping && !select) {
      if (label) label.text += text + " ";
      const legend = legends.at(-1);
      if (legend?.open) legend.text += text + " ";
    }
    const { name, closing } = tag;
    if (tag.foreign) continue;
    if (closing) {
      if (name === skipping) skipping = null;
      if (name === "label" && label) {
        if (label.id) labelFor.set(label.id, label.text);
        label = null;
      } else if (name === "select") select = null;
      else if (name === "legend" && legends.length) legends.at(-1).open = false;
      else if (name === "fieldset") legends.pop();
      continue;
    }
    if (["style", "script", "title", "noscript", "button"].includes(name)) skipping = name;
    if (name === "label") label = { id: attributes(html, tag).get("for"), text: "" };
    else if (name === "fieldset") legends.push({ text: "", open: false });
    else if (name === "legend" && legends.length) legends.at(-1).open = true;
    else if (name === "button") {
      const attrs = attributes(html, tag);
      const type = (attrs.get("type") ?? "submit").toLowerCase();
      if (type !== "button" && type !== "reset" && !attrs.has("disabled")) submit = true;
      edits.push([tag, openTag("button", attrs)]);
    } else if (name === "option" && select) {
      const attrs = attributes(html, tag);
      const words = tidy(html.slice(tag.end, tags[k + 1]?.start ?? tag.end));
      // An empty value is the "Choose one" line, not an answer.
      if (attrs.get("value") === "" || !words || attrs.has("disabled")) {
        edits.push([tag, openTag("option", attrs, { value: "" })]);
        continue;
      }
      select.options.push(words);
      edits.push([tag, openTag("option", attrs, { value: String(select.options.length) })]);
    } else if (name === "input" || name === "textarea" || name === "select") {
      const attrs = attributes(html, tag);
      let type = name === "input" ? (attrs.get("type") ?? "text").toLowerCase() : name;
      if (name === "textarea") skipping = "textarea";
      if (type === "password" || type === "file") return null;
      if (type === "hidden") {
        edits.push([tag, ""]);
        continue;
      }
      if (["submit", "image", "reset", "button"].includes(type)) {
        if (type === "submit" || type === "image") submit = true;
        edits.push([tag, openTag("input", attrs, type === "image" ? { type: "submit" } : {})]);
        continue;
      }
      const choice = type === "radio" || type === "checkbox";
      if (name === "input" && !choice && !TEXT_TYPES.has(type)) type = "text";
      const item = { tag, attrs, type, label, legend: legends.at(-1), options: [] };
      if (name === "select") select = item;
      if (attrs.has("disabled")) {
        edits.push([tag, openTag(name, attrs)]);
        continue;
      }
      items.push(item);
    }
  }

  const fields = [];
  for (const item of items) {
    const { tag, attrs, type } = item;
    const own = tidy(item.label?.text || labelFor.get(attrs.get("id")) || "");
    const named = attrs.get("name") || "";
    const hints = [named, attrs.get("id"), attrs.get("placeholder"), attrs.get("aria-label")];
    // \b doesn't see the edge of "card_pin", so underscores count as spaces.
    if (
      SENSITIVE.test([own, item.legend?.text, ...hints].join(" ").replace(/_/g, " ")) ||
      /\bcc-|password|one-time-code/i.test(attrs.get("autocomplete") ?? "")
    )
      return null;
    const words =
      own || tidy(attrs.get("aria-label") || attrs.get("placeholder") || "") || fromName(named);
    const required = attrs.has("required");
    if (type === "radio" || type === "checkbox") {
      const key = type + "\n" + named;
      let field = named ? groups.get(key) : undefined;
      if (!field) {
        field = { n: "f" + (fields.length + 1), t: type, l: "", o: [] };
        field.legend = tidy(item.legend?.text ?? "");
        field.named = fromName(named);
        fields.push(field);
        if (named) groups.set(key, field);
      }
      field.o.push(words || "Option " + (field.o.length + 1));
      // One required radio button makes the whole choice required. A required
      // checkbox means that box, as in a browser.
      if (required && type === "radio") field.r = 1;
      if (required && type === "checkbox") (field.q ??= []).push(field.o.length);
      edits.push([tag, openTag("input", attrs, { name: field.n, value: String(field.o.length) })]);
      continue;
    }
    const field = {
      n: "f" + (fields.length + 1),
      t: type,
      l: words || "Field " + (fields.length + 1),
    };
    if (type === "select") {
      field.o = item.options;
      if (!field.o.length) return null;
      if (attrs.has("multiple")) field.m = 1;
    }
    if (required) field.r = 1;
    fields.push(field);
    const max = Number(attrs.get("maxlength")) || Infinity;
    edits.push([
      tag,
      openTag(tag.name, attrs, {
        name: field.n,
        ...(type === "textarea" && { maxlength: String(Math.min(max, 4000)) }),
        ...(["text", "email", "tel", "url", "search"].includes(type) && {
          maxlength: String(Math.min(max, 500)),
        }),
      }),
    ]);
  }
  for (const field of fields) {
    if (field.t !== "radio" && field.t !== "checkbox") continue;
    const lone = field.t === "checkbox" && field.o.length === 1;
    field.l = lone ? field.o[0] : field.legend || field.named || field.o.join(" / ");
    field.l = field.l.slice(0, MAX_LABEL);
    if (lone) {
      field.o = ["Yes"];
      if (field.q) field.r = 1;
      delete field.q;
    }
    delete field.legend;
    delete field.named;
  }
  if (!fields.length || fields.length > MAX_FIELDS) return null;
  if (fields.some((f) => f.o?.length > MAX_OPTIONS)) return null;
  if (JSON.stringify(fields).length > MAX_FIELDS_JSON) return null;
  return { fields, edits, submit };
}

const notice = (contact) =>
  '<p data-liveward-form-note style="grid-column:1/-1;width:100%;margin:12px 0 0;font:inherit;font-size:13px;line-height:1.5">' +
  "Your answers go to the owner of this website. Liveward stores them for up to 12 months. " +
  "Don’t send health, payment or identity details. " +
  `To see or delete your answers, contact ${escapeHtml(contact)}.</p>`;
const TRAP_FIELD =
  '<div aria-hidden="true" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">' +
  `<label>Leave this empty <input name="${TRAP}" tabindex="-1" autocomplete="off"></label></div>`;
const END = "<i data-liveward-form-end></i></div>";
const start = (no) => `<div data-liveward-form-on="${no}"`;

// Step 1, before repair, which refuses every <form>: each form that can work
// becomes a marked <div>. Returns the page and the forms to switch on.
// `contact` is the owner's public address for questions about the answers.
// Only the first `limit` forms that can work are marked; the rest stay off.
export function markForms(html, contact, limit = MAX_FORMS) {
  const none = { html, forms: [] };
  if (!/<form\b/i.test(html)) return none;
  const page = html.replace(
    /\sdata-liveward-f(?:orm|ields)[\w-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/gi,
    "",
  );
  const { tags } = scan(page);
  // A form tag inside a comment or other text, or forms that are nested or not
  // closed, would confuse the next steps: leave them all switched off.
  const seen = tags.filter((t) => t.name === "form");
  if (seen.length !== [...page.matchAll(/<\/?form\b/gi)].length) return none;
  if (seen.length % 2 || seen.some((t, n) => t.closing !== (n % 2 === 1))) return none;
  const forms = [];
  const edits = [];
  for (let k = 0; k < tags.length && forms.length < Math.min(limit, MAX_FORMS); k++) {
    if (tags[k].name !== "form" || tags[k].closing) continue;
    let end = k + 1;
    while (end < tags.length && tags[end].name !== "form") end++;
    if (tags[k].foreign) continue;
    const form = readForm(page, tags.slice(k, end + 1));
    if (form) {
      const no = forms.length + 1;
      forms.push({ no, fields: form.fields });
      const attrs = openTag("div", attributes(page, tags[k])).slice(4);
      edits.push([tags[k], start(no) + attrs], ...form.edits, [
        tags[end],
        (form.submit ? "" : '<button type="submit">Send</button>') +
          TRAP_FIELD +
          notice(contact) +
          END,
      ]);
    }
    k = end;
  }
  if (!forms.length) return none;
  let out = page;
  for (const [tag, text] of edits.sort((a, b) => b[0].start - a[0].start))
    out = out.slice(0, tag.start) + text + out.slice(tag.end);
  return { html: out, forms };
}

const digest = async (text) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash).subarray(0, 16)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};
// Names the exact questions a page asks. It is part of the address a form is
// sent to, so answers to old questions are never read as answers to new ones.
export const fieldsVersion = (json) => digest("liveward-fields\n" + json);

// Step 2, after repair: the marked parts become real forms again. Returns null
// if repair removed or changed a marker.
export async function openForms(html, forms, formId, contact) {
  if (!forms.length) return html;
  if (!validContact(contact)) throw Error("Invalid contact");
  if (!FORM_ID.test(formId)) throw Error("Invalid form ID");
  let page = html;
  for (const { no, fields } of forms) {
    if (page.split(start(no)).length !== 2) return null;
    const json = JSON.stringify(fields);
    const version = await fieldsVersion(json);
    page = page.replace(
      start(no),
      () =>
        `<form data-liveward-form-id="${formId}" data-liveward-form-no="${no}"` +
        ` data-liveward-form-contact="${escapeHtml(contact)}" data-liveward-fields="${escapeHtml(json)}"` +
        ` method="post" action="${FORMS_ORIGIN}/f/${formId}/${no}/${version}" accept-charset="utf-8"`,
    );
  }
  if (page.split(END).length !== forms.length + 1) return null;
  // Added here because repair removes links to other sites.
  return page.replaceAll(
    END,
    `<p data-liveward-form-note style="grid-column:1/-1;margin:4px 0 0;font:inherit;font-size:13px"><a href="${FORMS_ORIGIN}/privacy" style="color:inherit">Form privacy</a></p></form>`,
  );
}

// The forms on a built public page. `<form` reaches one only through
// openForms: repair refuses it everywhere else, comments included.
const OPENED =
  /<form data-liveward-form-id="([0-9a-f]{32})" data-liveward-form-no="([1-9])" data-liveward-form-contact="([^"]*)" data-liveward-fields="([^"]*)"/g;
export const publicForms = (html) =>
  [...html.matchAll(OPENED)].map(([, formId, no, contact, fields]) => ({
    formId,
    no: Number(no),
    contact: decode(contact),
    fields: decode(fields),
  }));

// One stable ID per website. It lets Studio find a website's replies without
// the public database or the replies database naming the website's owner or
// private project.
export const formIdFor = (projectId) => digest("liveward-form\n" + projectId);
