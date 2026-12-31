// Browser client for the publishing requests (#62). No storage, no retries: it
// sends one request and says what is known about it.
//
// `capture()` returns the account being displayed, { accountRef, isCurrent() }.
// Every request carries that account, and a reply that arrives after the
// account changed is dropped.
const REFUSED = Symbol("refused");

export function createPublishClient({
  fetch: send,
  capture,
  timeoutMs = 20000,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  async function call(path, body) {
    const account = capture();
    if (!account) return { ok: false, code: "session_ended" };
    const abort = new globalThis.AbortController();
    const timer = setTimer(() => abort.abort(), timeoutMs);
    try {
      const res = await send(path, {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: abort.signal,
        headers: {
          "X-Liveward-Account-Ref": account.accountRef,
          ...(body !== undefined && {
            "Content-Type": "application/json",
            "X-Liveward-Mutation": "1",
          }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const value = await res.json();
      if (!account.isCurrent()) return { ok: false, code: "session_changed" };
      if (res.ok && value && typeof value === "object") return { ok: true, value };
      // Only a refusal the server named is a refusal. Anything else, such as a
      // gateway error, may have been recorded.
      return res.status < 500 && typeof value?.error === "string"
        ? { ok: false, code: value.error, [REFUSED]: true }
        : { ok: false, code: "outcome_unconfirmed" };
    } catch {
      return { ok: false, code: account.isCurrent() ? "outcome_unconfirmed" : "session_changed" };
    } finally {
      clearTimer(timer);
    }
  }
  const base = (projectId) => "/api/projects/" + encodeURIComponent(projectId) + "/publication";
  return {
    accountRef: () => capture()?.accountRef ?? null,
    status: (projectId) => call(base(projectId)),
    // `form`: the choice to turn this page's form on, { contact }.
    review: (projectId, revisionId, form) =>
      call(base(projectId) + "/review", { revisionId, ...(form && { form }) }),
    replies: (projectId, before) =>
      call(base(projectId) + "/replies" + (before ? "/before/" + encodeURIComponent(before) : "")),
    changeReplies: (projectId, body) => call(base(projectId) + "/replies", body),
    change: (projectId, body) => call(base(projectId), body),
    operation: (projectId, id) => call(base(projectId) + "/operations/" + encodeURIComponent(id)),
  };
}
export const wasRefused = (result) => result[REFUSED] === true;
