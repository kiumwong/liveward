// Slice K — production-entry composition for the landing piece
// (Job lane, flag-off). studio-entry.mjs calls this only when the
// server-injected R92 flag is "true"; absent = legacy untouched and
// this module is never imported. One composition: existing joined
// bootstrap result + app seam supply auth/dashboard/profile/editor
// ports; Claude's canonical creation contract (joined.creationContract
// or seam.creationContract) is the ONLY create dispatch. Until Claude
// supplies that contract the controller stays null and Create is
// honestly gated — no second pipeline, no own generation client.
import { createJoinedBootstrap } from "./lw-joined-bootstrap.mjs";
import { createLandingCreateController } from "./lw-landing-create.mjs";
import { mountLanding } from "./lw-landing.mjs";
import { createMyWebsitesReturn } from "./studio-return-intent.mjs";
import {
  rollbackLandingPresentation,
  snapshotLandingPresentation,
} from "./lw-landing-rollback.mjs";

const homeHooks = new WeakMap();

export function composeLandingPiece({
  document: doc = globalThis.document,
  window: win = globalThis.window,
  env = {},
  joined = null,
  seam = null,
  creationContract = null,
  navigate = null,
} = {}) {
  if (env.R92_FE1_ENABLED !== "true") return Object.freeze({ mounted: false, reason: "flag_off" });
  // A prior partial init was rolled back to legacy; do not retry in
  // this page (partial listeners would duplicate). Reload retries.
  if (doc?.getElementById?.("lw-landing-root")?.dataset?.lwLandingFailed === "true")
    return Object.freeze({ mounted: false, reason: "landing_init_failed" });
  const contract = creationContract ?? joined?.creationContract ?? seam?.creationContract ?? null;
  let handle = null;
  const returnIntent = createMyWebsitesReturn({ location: win?.location, history: win?.history });
  const controller =
    contract && typeof contract.submit === "function"
      ? createLandingCreateController({
          creationContract: contract,
          getIdentity: () => {
            try {
              return joined?.identityHolder?.get?.() ?? null;
            } catch {
              return null;
            }
          },
          getLandingState: () =>
            handle?.getState?.() ?? {
              brief: "",
              siteName: "",
              selectedTemplate: -1,
              references: [],
            },
          // Editor receiver (Claude #233): canonical flow already
          // applied the page to the open website — never apply again
          // (that would commit a duplicate revision). Verify the open
          // project is the created one, then focus the editor only.
          onHandoff: (handoff) => {
            const lease = seam?.lease?.();
            if (!lease || (handoff.projectId && lease.projectId !== handoff.projectId))
              return false;
            const editor = doc.getElementById("editorHeading") ?? doc.getElementById("code");
            editor?.scrollIntoView?.({ block: "start" });
            editor?.focus?.();
            return true;
          },
        })
      : null;
  const identity = () => {
    try {
      return joined?.identityHolder?.get?.() ?? null;
    } catch {
      return null;
    }
  };
  const boot = createJoinedBootstrap({
    // The composer persists its brief and navigates once in this tab.
    // Do not also click the legacy account link, which opens another tab.
    mount: (options) => mountLanding({ ...options, navigate }),
    document: doc,
    ports: {
      auth: {
        get signedIn() {
          return identity()?.verified === true;
        },
      },
      controller,
      dashboard: async () => {
        if (!joined?.mount?.refreshProjects) throw Error("dashboard_unavailable");
        // Refresh first: on failure stay on the current stage and let
        // the caller announce honestly — never switch to a stale or
        // empty dashboard. Stage change itself routes through the
        // app.js showStage single owner via the seam (ChatGPT #234);
        // this port never hides/shows stages directly.
        const opened = await returnIntent.routeDashboard({
          refresh: () => joined.mount.refreshProjects(),
          show: () => {
            const title = doc.getElementById("workspaceMountTitle");
            if (!title || seam?.showStage?.("projects") !== true) return false;
            // Keep the single shared allowance above the dashboard in view.
            // Focusing the title must not scroll past the usage panel.
            win?.scrollTo?.(0, 0);
            title.focus?.({ preventScroll: true });
            return true;
          },
        });
        if (!opened) throw Error("dashboard_unavailable");
      },
      profile: async () => {
        const panel = doc.getElementById("profilePanel");
        const btn = doc.getElementById("lw-landing-profile");
        const menu = doc.getElementById("lw-account-menu");
        if (!panel || !btn || !menu) throw Error("profile_unavailable");
        const closeMenu = (returnFocus = false) => {
          menu.hidden = true;
          btn.setAttribute("aria-expanded", String(!panel.hidden));
          if (returnFocus) btn.focus?.();
        };
        const openSettings = () => {
          panel.hidden = false;
          closeMenu();
          doc.getElementById("publicAccountRefresh")?.click?.();
          (doc.getElementById("profileHeading") ?? panel).focus?.();
        };
        doc.getElementById("lw-account-websites").onclick = () => {
          closeMenu(true);
          doc.getElementById("lw-landing-my-websites")?.click?.();
        };
        doc.getElementById("lw-account-settings").onclick = openSettings;
        doc.getElementById("lw-account-signout").onclick = () => {
          openSettings();
          const dialog = doc.getElementById("accountSignOutDialog");
          if (dialog && !dialog.open) {
            doc.getElementById("accountSignOutStatus").textContent = "";
            dialog.showModal();
            doc.getElementById("accountSignOutCancel")?.focus?.();
          }
        };
        menu.onkeydown = (event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          closeMenu(true);
        };
        if (!panel.hidden) {
          doc.getElementById("profileClose")?.click?.();
          return;
        }
        if (!menu.hidden) {
          closeMenu(true);
          return;
        }
        menu.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        doc.getElementById("lw-account-websites")?.focus?.();
      },
      editor: {
        focus: async () => {
          const target =
            doc.getElementById("editorHeading") ?? doc.getElementById("workspaceMountTitle");
          target?.scrollIntoView?.({ block: "start" });
          target?.focus?.();
        },
      },
    },
  });
  // Presentation rollback: mountLanding mutates visibility before
  // wiring completes; a throw must restore legacy/header exactly,
  // never leave a dead partial landing.
  const presentation = snapshotLandingPresentation(doc);
  try {
    handle = boot.install(env);
  } catch {
    rollbackLandingPresentation(doc, presentation);
    return Object.freeze({
      mounted: false,
      handle: null,
      controllerWired: controller !== null,
      reason: "landing_init_failed_rolled_back",
    });
  }
  // A fixed destination is a navigation request only. Let Studio's
  // verified identity and existing dashboard controls own access.
  if (handle?.mounted) {
    // The shared header's Home control remains the explicit route owner.
    // Recomposition replaces the previous hook rather than stacking listeners.
    const previous = homeHooks.get(doc);
    previous?.element.removeEventListener("click", previous.callback, true);
    const element = doc.getElementById("homeButton");
    if (element?.addEventListener && element?.removeEventListener) {
      const callback = () => returnIntent.onHomeChosen();
      element.addEventListener("click", callback, true);
      homeHooks.set(doc, { element, callback });
    } else homeHooks.delete(doc);
  }
  const finishEntry = (note = "Sign in to open My websites. Your idea stays here.") => {
    if (returnIntent.status() !== "pending") return;
    if (identity()?.verified === true) {
      doc.getElementById("lw-landing-my-websites")?.click();
    } else {
      const line = doc.getElementById("lw-landing-minor-note");
      if (line) line.textContent = note;
    }
  };
  // A page show or focus during load can leave a second account check running while this mounts.
  // Wait for its answer instead of showing, and routing, a signed-in person as signed out.
  if (handle?.mounted && !identity() && controller?.settleAccount) {
    void controller
      .settleAccount()
      .then((r) => {
        if (r.status === "ready") handle.setSignedIn(true);
        // Confirmed signed-out return (e.g. Google cancel)
        // discards any held sign-in continuation (#228); an
        // account-changed recheck holds the owner's session
        // draft unshown instead of discarding it (Dot 8262324810).
        else if (r.status === "signed_out") handle.setSignedIn(false);
        else if (r.status === "account_changed") handle.setSignedIn(false, "account_changed");
        finishEntry(
          r.status === "ready" || r.status === "signed_out"
            ? undefined
            : "We couldn't check your account yet. Reload to open My websites. Your idea stays here.",
        );
      })
      .catch(() => {});
  } else if (handle?.mounted) finishEntry();
  return Object.freeze({
    mounted: handle?.mounted === true,
    handle,
    controllerWired: controller !== null,
    reason: controller ? "joined" : "creation_contract_pending_claude",
  });
}
