// #275 slice 24 — compact globe language trigger in the real shared header
// (local candidate, NOT live). Implements ChatGPT placement disposition
// (#275 comment 8266485107, following V8 guidance 8193340460): one 44px
// accessible trigger, globe + current-language label on desktop, globe-only
// at narrow widths, native labels + current selection in the menu, no extra
// header row, no movement/hiding of the primary CTA or Studio steps.
//
// Header shape on current main 19480946 contains BOTH joined controls
// (#lw-landing-login / -get-started / -my-websites / -profile) and legacy
// controls (#projectsButton, #profileButton). This mount adds ONE shared
// trigger immediately before the joined account actions, so it is reachable
// signed-out and verified/signed-in alike; it never duplicates per mode.
//
// Scope guard: tags/translates nodes inside <header> only, sets <html lang>
// + document title via applyLocale, persists ONLY `lw-locale-v1`, makes no
// requests, never reads/writes brief/project/editor state. Language choice
// never requires sign-in.
import {
  LOCALE_LABELS,
  PREF_KEY,
  SUPPORTED_LOCALES,
  applyLocale,
  normalizeLocale,
  resolveLocale,
  translate,
} from "./lw-i18n.mjs";

const HEADER_TEXT = {
  "lw-route-create": "nav.create",
  "lw-route-inspiration": "nav.inspiration",
  "lw-route-editor": "nav.editor",
  "lw-route-publish": "nav.publish",
  "lw-landing-login": "nav.logIn",
  "lw-landing-get-started": "nav.getStarted",
  "lw-landing-my-websites": "nav.myWebsites",
  "lw-account-websites": "nav.myWebsites",
  "lw-account-settings": "account.settings",
  "lw-account-signout": "nav.signOut",
  projectsButton: "dashboard.yourWebsites",
};
const HEADER_ATTRS = {
  homeButton: "aria-label:nav.home",
  "lw-studio-nav": "aria-label:nav.studio",
  // NOTE (drift audit vs 19480946): title still reads "Publishing isn't
  // available yet." in source although publishing is live — stale source
  // copy, flagged for owner cleanup; key kept verbatim until source moves.
  "lw-route-publish": "title:nav.publishUnavailable",
  "lw-landing-profile": "aria-label:account.settings;title:account.settings",
  profileButton: "aria-label:account.settings",
  "lw-account-menu": "aria-label:nav.accountActions",
};

const GLOBE_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<circle cx="12" cy="12" r="9" /><path d="M3 12h18" />' +
  '<path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18" /></svg>';

export function mountLocaleHeader(
  doc,
  { storage, browserLanguages = [], onLocaleChange } = {},
) {
  const header = doc.querySelector("header");
  if (!header) return null;
  const existing = header.querySelector("#lw-locale-host");
  if (existing) return existing.__lwLocaleHandle || null;

  for (const [id, key] of Object.entries(HEADER_TEXT)) {
    doc.getElementById(id)?.setAttribute("data-i18n", key);
  }
  for (const [id, spec] of Object.entries(HEADER_ATTRS)) {
    doc.getElementById(id)?.setAttribute("data-i18n-attr", spec);
  }

  let stored = null;
  try {
    stored = storage?.getItem(PREF_KEY);
  } catch {
    /* private mode: fall through to browser suggestion */
  }
  let locale = resolveLocale({ stored, browserLanguages });

  const host = doc.createElement("span");
  host.id = "lw-locale-host";
  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.id = "lw-locale-trigger";
  trigger.className = "lw-locale-trigger";
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "lw-locale-menu");
  trigger.innerHTML = GLOBE_SVG;
  const currentLabel = doc.createElement("span");
  currentLabel.className = "lw-locale-current";
  trigger.append(currentLabel);

  const menu = doc.createElement("div");
  menu.id = "lw-locale-menu";
  menu.className = "lw-locale-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  const items = SUPPORTED_LOCALES.map((loc) => {
    const item = doc.createElement("button");
    item.type = "button";
    item.className = "lw-locale-item";
    item.setAttribute("role", "menuitemradio");
    item.dataset.locale = loc;
    item.lang = loc;
    item.textContent = LOCALE_LABELS[loc];
    item.addEventListener("click", () => choose(loc));
    menu.append(item);
    return item;
  });
  host.append(trigger, menu);

  // One shared trigger before the joined account actions; falls back to
  // appending when the joined controls are absent (legacy-only header).
  const anchor = doc.getElementById("lw-landing-login");
  if (anchor && anchor.parentNode === header) header.insertBefore(host, anchor);
  else header.append(host);

  const render = () => {
    applyLocale(header, locale);
    currentLabel.textContent = LOCALE_LABELS[locale];
    trigger.setAttribute(
      "aria-label",
      translate(locale, "nav.languageCurrent", {
        language: LOCALE_LABELS[locale],
      }),
    );
    for (const item of items) {
      item.setAttribute(
        "aria-checked",
        item.dataset.locale === locale ? "true" : "false",
      );
    }
  };

  let open = false;
  const setOpen = (next, focusItem = false) => {
    open = next;
    menu.hidden = !open;
    trigger.setAttribute("aria-expanded", open ? "true" : "false");
    if (open && focusItem) {
      (items.find((i) => i.dataset.locale === locale) || items[0]).focus();
    }
  };
  function choose(next) {
    locale = normalizeLocale(next) || "en";
    try {
      storage?.setItem(PREF_KEY, locale);
    } catch {
      /* private mode: session-only */
    }
    setOpen(false);
    render();
    onLocaleChange?.(locale);
    trigger.focus();
  }

  trigger.addEventListener("click", () => setOpen(!open));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true, true);
    } else if (event.key === "Escape" && open) {
      setOpen(false);
    }
  });
  menu.addEventListener("keydown", (event) => {
    const index = items.indexOf(doc.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(index + delta + items.length) % items.length].focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  });
  doc.addEventListener("click", (event) => {
    if (open && !host.contains(event.target)) setOpen(false);
  });

  render();
  onLocaleChange?.(locale);
  const handle = { host, trigger, menu, items, locale: () => locale };
  host.__lwLocaleHandle = handle;
  return handle;
}
