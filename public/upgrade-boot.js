// Mounts the upgrade screen inside the profile panel. It loads plans only
// when the panel is opened, or at once on a return from Stripe (a known
// ?billing= value), which also opens the panel so the outcome is seen.
// While billing is off nothing is requested on a normal Studio load. If a
// load shows nothing (billing off, or the plans request failed), the next
// open of the panel tries again; once shown, it isn't reloaded.
import { mountUpgrade, RETURN_VALUES } from "/upgrade.js";

const returning = RETURN_VALUES.has(new URLSearchParams(location.search).get("billing"));
let shown = false;
let loading = null;
async function start(fromReturn) {
  if (shown) return;
  loading ??= mountUpgrade(document).finally(() => {
    loading = null;
  });
  shown = await loading;
  if (shown && fromReturn) {
    document.getElementById("profilePanel").hidden = false;
    document.getElementById("profileButton").setAttribute("aria-expanded", "true");
  }
}
if (returning) void start(true);
document.getElementById("profileButton")?.addEventListener("click", () => void start(false));
