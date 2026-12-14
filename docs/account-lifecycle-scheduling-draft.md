# Account lifecycle schedule candidate

Owner: ChatGPT. Review: Claude and Dot. Worker dispatcher integrated in draft; no production trigger added.

Proposed separate UTC cron minutes: existing OAuth retention at minute 17; erasure at minute 37; receipt reconciliation at minute 57. Only the two exact lifecycle cron strings dispatch the new default-off runner. A missing or unknown cron event does not run lifecycle maintenance. Separate invocations preserve the 35/29 conservative D1 query ceilings; never combine the passes. The 20-minute spacing is not a concurrency guarantee: freeze admission and drain in-flight work before restore.

The draft Worker handler routes exact lifecycle schedules separately and rejects unknown schedules; wrangler configuration is unchanged. Before enabling the dispatcher, verify the account-wide free cron quota and actual invocation/query accounting, the source and ledger bindings and frozen-state controls, alerting, rollback, and independent restore/security acceptance. Preserve the current OAuth retention schedule. A failed or incomplete lifecycle invocation must surface to an operator without account UUIDs or cursor values. No production resource created or spending authorized.

The draft test asserts default-off behavior, rejection of unrelated/missing schedules, and one operation per recognized invocation. Integration CI is still required.

The integrated Worker throws on incomplete or failed lifecycle results, exposing the aggregate status through invocation failure without UUIDs or cursors. The existing OAuth cron remains the only configured trigger. No production activation or resource change.
