// The extra AI models the signed-in account may choose (founder testing only).
// Anything unexpected means none: the server decides again at Create.
import { captureBinding, ACCOUNT_REF_HEADER } from "./bound-request.mjs";

export function createTestingModelsClient({ fetchFn, getIdentity, clock = Date.now }) {
  return async function load() {
    const binding = captureBinding(getIdentity(), clock());
    if (!binding) return [];
    try {
      const response = await fetchFn("/api/workspace/models", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json", [ACCOUNT_REF_HEADER]: binding.accountRef },
      });
      if (response.status !== 200) return [];
      const { models } = await response.json();
      const now = captureBinding(getIdentity(), clock());
      if (now?.accountRef !== binding.accountRef || now.epoch !== binding.epoch) return [];
      return models.filter((m) => typeof m?.id === "string" && typeof m.label === "string");
    } catch {
      return [];
    }
  };
}
