// Explicit historical fixture for legacy generation/editor regression tests.
// Never imported by public/ or serving Worker. The actual public build is
// independently covered by startup tests and joined native acceptance.
export function historicalStudioSource(source) {
  const text = String(source);
  const marker = "const PUBLIC_WORKSPACE_BOOT = true;";
  if (text.split(marker).length !== 2)
    throw Error("Historical fixture requires the exact public build marker");
  return text.replace(marker, "const PUBLIC_WORKSPACE_BOOT = false;");
}

// Old interactive mock-transport browser harnesses intentionally exclude
// account boot modules; production static/native checks load the full graph.
export function historicalStudioMarkup(source) {
  return String(source)
    .replace(' data-studio-first-paint="pending"', "")
    .replace('    <script type="module" src="/workspace-mount.mjs"></script>\n', "")
    .replace('    <script type="module" src="/join/studio-entry.mjs"></script>\n', "");
}
