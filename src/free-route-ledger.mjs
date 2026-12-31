import {
  reserveFreeOperation,
  claimFreeDispatch,
  settleFreeDispatch,
} from "./free-usage-reservation.mjs";

export function makeFreeLedgerForRequest(db, sourceFence, founderAccount = null) {
  let binding,
    ticket,
    claimed = false;
  return {
    async reserve(ctx) {
      if (binding) return { status: "unknown" };
      if (!/^v1:[0-9a-f]{64}$/.test(ctx.fingerprint) || !["generate", "refine"].includes(ctx.kind))
        return { status: "unknown" };
      ticket = {
        sessionDigest: ctx.sessionDigest,
        accountId: ctx.accountId,
        opKey: ctx.operationId,
        receipt: ctx.attemptId,
        kind: ctx.kind === "generate" ? "generation" : "refine",
        fingerprint: ctx.fingerprint.slice(3),
        units: ctx.neurons,
        claimKey: crypto.randomUUID(),
        sourceFence,
      };
      const result = await reserveFreeOperation(db, ticket, founderAccount);
      if (result.status === "not_admitted" && result.reason === "active")
        return { status: "active" };
      if (result.status === "not_admitted" && result.reason)
        return { status: "limit", reason: result.reason };
      if (result.status !== "reserved")
        return {
          status:
            result.status === "original"
              ? "replay"
              : result.status === "conflict"
                ? "conflict"
                : "unknown",
        };
      binding = {
        ...ctx,
        accountId: result.row.account_id,
        day: result.row.day,
      };
      return { ...binding, status: "reserved" };
    },
    async claim(ctx) {
      if (!binding || !Object.keys(binding).every((k) => binding[k] === ctx[k]))
        return { status: "unknown" };
      const result = await claimFreeDispatch(db, ticket);
      if (result.status !== "claimed") return { status: "unknown" };
      claimed = true;
      return { ...binding, status: "claimed" };
    },
    async finish(ctx) {
      if (!claimed || !Object.keys(binding).every((k) => binding[k] === ctx[k]))
        return { status: "unknown" };
      const terminal = ctx.terminal;
      const result = await settleFreeDispatch(
        db,
        ticket,
        terminal === "completed" ? "finished" : terminal,
      );
      return result.status === "settled"
        ? { ...binding, terminal, status: "settled" }
        : { status: "unknown" };
    },
  };
}
