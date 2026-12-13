// Mounts the upgrade screen inside the profile panel. It loads plans only
// when the panel first opens, or at once on a return from Stripe checkout
// (?billing=), which also opens the panel so the outcome is seen. While
// billing is off nothing is requested on a normal Studio load.
import { mountUpgrade } from "/upgrade.js";

const returning = new URLSearchParams(location.search).has("billing");
let started = false;
async function start() {
  if (started) return;
  started = true;
  const shown = await mountUpgrade(document);
  if (shown && returning) {
    document.getElementById("profilePanel").hidden = false;
    document.getElementById("profileButton").setAttribute("aria-expanded", "true");
  }
}
if (returning) void start();
else document.getElementById("profileButton")?.addEventListener("click", () => void start());
