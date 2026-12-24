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
  const contract = creationContract ?? joined?.creationContract ?? seam?.creationContract ?? null;
  let handle = null;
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
    mount: mountLanding,
    document: doc,
    ports: {
      auth: {
        get signedIn() {
          return identity()?.verified === true;
        },
        signIn: async () => {
          const btn =
            doc.getElementById("publicAccountSignIn") ?? doc.getElementById("landingGoogleSignIn");
          if (btn && !btn.hidden) {
            btn.click();
            return { signedIn: identity()?.verified === true };
          }
          (navigate ?? ((url) => win.location.assign(url)))("/sign-in.html");
          return { signedIn: false };
        },
      },
      controller,
      dashboard: async () => {
        if (!joined?.mount?.refreshProjects) throw Error("dashboard_unavailable");
        await joined.mount.refreshProjects();
        const title = doc.getElementById("workspaceMountTitle");
        if (!title) throw Error("dashboard_unavailable");
        // Screen-state owner: dashboard replaces both composers and
        // any editor/review stage, and shows the projects stage
        // itself instead of relying on refreshProjects side effects.
        const root = doc.getElementById("lw-landing-root");
        if (root) root.hidden = true;
        const legacy = doc.getElementById("landing");
        if (legacy) legacy.hidden = true;
        const editor = doc.getElementById("editor");
        if (editor) editor.hidden = true;
        const review = doc.getElementById("reviewStage");
        if (review) review.hidden = true;
        const projects = doc.getElementById("projectsView");
        if (projects) projects.hidden = false;
        title.scrollIntoView?.({ block: "start" });
        title.focus?.();
      },
      profile: async () => {
        const panel = doc.getElementById("profilePanel");
        const btn = doc.getElementById("profileButton");
        if (!panel || !btn) throw Error("profile_unavailable");
        panel.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        (doc.getElementById("profileClose") ?? panel).focus?.();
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
  handle = boot.install(env);
  return Object.freeze({
    mounted: handle?.mounted === true,
    handle,
    controllerWired: controller !== null,
    reason: controller ? "joined" : "creation_contract_pending_claude",
  });
}
