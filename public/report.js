// Report page (#117 task 12). Posts to /api/report, which is off (404)
// until REPORTS=on and migration 0011 are approved. Labels mirror
// REPORT_REASON_LABELS in src/abuse-reports.mjs (checked by a test).
export const REASONS = Object.freeze([
  ["illegal", "Illegal content"],
  ["phishing_or_scam", "Phishing or scam"],
  ["malware", "Malware or harmful software"],
  ["harassment_or_hate", "Harassment or hate"],
  ["sexual_content", "Sexual content"],
  ["impersonation", "Impersonation"],
  ["copyright", "Copyright infringement"],
  ["other", "Something else"],
]);
export const THANKS =
  "Thanks for letting us know. A person reviews reports. We can't confirm individual reports or outcomes.";

// What to tell the reporter for a reply status.
export function outcome(status, error) {
  if (status === 200) return { done: true, text: THANKS };
  if (status === 400 && error === "invalid_site")
    return { done: false, text: "Check the website link and try again.", field: "reportSite" };
  if (status === 400 && error === "invalid_reason")
    return { done: false, text: "Choose what's wrong with the site.", field: "reportReasons" };
  if (status === 404)
    return { done: false, text: "Reporting isn't open yet. Please try again later." };
  return { done: false, text: "We couldn't send your report. Please try again." };
}

export function mountReport(
  doc,
  { fetchImpl = fetch, search = doc.defaultView.location.search } = {},
) {
  const $ = (id) => doc.getElementById(id);
  const site = new URLSearchParams(search).get("site");
  if (site && site.length <= 2048) $("reportSite").value = site;
  for (const [value, label] of REASONS) {
    const input = doc.createElement("input");
    input.type = "radio";
    input.name = "reason";
    input.id = "reason-" + value;
    input.value = value;
    const l = doc.createElement("label");
    l.htmlFor = input.id;
    l.className = "choice";
    l.append(input, doc.createTextNode(" " + label));
    $("reportReasons").append(l);
  }
  $("reportForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const reason = $("reportForm").querySelector('input[name="reason"]:checked')?.value;
    const status = $("reportStatus");
    if (!reason) {
      status.textContent = outcome(400, "invalid_reason").text;
      return;
    }
    $("reportSend").disabled = true;
    status.textContent = "Sending…";
    let result;
    try {
      const res = await fetchImpl("/api/report", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Liveward-Mutation": "1" },
        body: JSON.stringify({
          site: $("reportSite").value.trim(),
          reason,
          note: $("reportNote").value,
        }),
      });
      const body = await res.json().catch(() => ({}));
      result = outcome(res.status, body.error);
    } catch {
      result = outcome(0);
    }
    status.textContent = result.text;
    if (result.done) {
      $("reportForm")
        .querySelectorAll("input, textarea, button")
        .forEach((n) => (n.disabled = true));
      return;
    }
    $("reportSend").disabled = false;
    if (result.field) $(result.field).focus?.();
  });
}

if (typeof document !== "undefined") mountReport(document);
