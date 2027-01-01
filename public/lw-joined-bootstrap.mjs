// Slice J — joined-bootstrap adapter contract (Job lane, flag-off).
// One composition point for the landing piece: Claude creation
// contract, Kevin dashboard/profile/editor receiver, and Job landing
// meet here. Exactly one create dispatch path exists — the adapter
// wraps the single injected controller and refuses a second install
// or a second in-flight create, so no parallel pipeline can form.
// Ports are injected by the real bootstrap; absent ports stay honest
// unavailable states in the landing, never fake success.
export function createJoinedBootstrap({
  mount,
  ports = {},
  document: doc = globalThis.document,
} = {}) {
  if (typeof mount !== "function") throw new TypeError("mount required");
  const { auth = null, controller = null, dashboard = null, profile = null, editor = null } = ports;
  let installed = null;
  let inFlight = null;

  const createController = controller
    ? Object.freeze({
        // Capability/identity ports must survive wrapping, or the
        // composer cannot disclose template support or fence an
        // account change (Kevin #226).
        templateSupported: controller.templateSupported,
        inspirationSupported: controller.inspirationSupported,
        photoInspirationSupported: controller.photoInspirationSupported === true,
        identityKey: controller.identityKey ? () => controller.identityKey() : undefined,
        hold: controller.hold ? () => controller.hold() : undefined,
        attemptRecovery: controller.attemptRecovery ?? null,
        settleAccount: controller.settleAccount
          ? (options) => controller.settleAccount(options)
          : undefined,
        testingModels: controller.testingModels ? () => controller.testingModels() : undefined,
        stopWaiting: controller.stopWaiting ? () => controller.stopWaiting() : undefined,
        quota: controller.quota ? (...a) => controller.quota(...a) : undefined,
        clearQuota: controller.clearQuota ? () => controller.clearQuota() : undefined,
        resolveInspiration: controller.resolveInspiration
          ? (refs, retained) => controller.resolveInspiration(refs, retained)
          : undefined,
        // Single dispatch: concurrent calls share the one in-flight
        // creation instead of dispatching a second generation.
        create(args) {
          if (!inFlight) {
            inFlight = Promise.resolve()
              .then(() => controller.create(args))
              .finally(() => {
                inFlight = null;
              });
          }
          return inFlight;
        },
      })
    : null;

  return Object.freeze({
    install(env = {}) {
      if (installed) return installed; // idempotent: one mount, one wiring
      installed = mount({
        env,
        auth,
        createController,
        onMyWebsites: dashboard ? (state) => dashboard(state) : null,
        onProfile: profile ? () => profile() : null,
        // Create success lands in the editor: receiver focuses its
        // first editable surface; landing must not steal focus back.
        onEditorFocus: editor?.focus ? (result) => editor.focus(result) : null,
      });
      // Landing CSS is scoped to the joined mount-on state; the
      // composition point owns setting it, or the flag-on landing
      // renders unstyled and overflows on phone.
      if (installed?.mounted && doc?.documentElement)
        doc.documentElement.dataset.workspaceMount = "on";
      return installed;
    },
    get installed() {
      // Landing CSS is scoped to the joined mount-on state; the
      // composition point owns setting it, or the flag-on landing
      // renders unstyled and overflows on phone.
      if (installed?.mounted && doc?.documentElement)
        doc.documentElement.dataset.workspaceMount = "on";
      return installed;
    },
  });
}
