# Buddy decision notices during an upgrade

This is a local proposal. Migration 4485 and its recorded SHA-256 stay unchanged. Neither SQL file here is an ordered migration. Neither issues a release receipt.

## What the server accepts

| Database seen by the initial read | Behavior |
|---|---|
| No 4485 | The existing legacy writes remain available. |
| Original 4485 | New decisions, unchanged retries and ordinary category changes use the atomic function. Editing the note on an unchanged decision or repairing a page status for an unrecorded, dated approval or rejection returns a retryable HTTP 503 before any write. |
| 4485 and [this companion](forward.sql) | Those edits and repairs can proceed atomically. A note keeps the original reviewer and time. Finishing an old approval preserves the evidence needed to recover an undelivered notice. |

The server checks holds, suspensions, rejections, category conflicts and the administrator's observed state first. The upgrade response uses `precondition_unavailable` and `retryable: true`. An administrator can retry the same request after the upgrade. A retry that repeats the note already stored can proceed immediately.

The companion returns `notice_version: 1` **inside** the state echoed to the write. If the function changes between requests, the database rejects the stale state and the server reads it again. If 4485 disappears after an atomic read, the server asks for a fresh request. Falling back mid-request could split the write. The earlier unversioned draft does not advertise this capability.

## Local qualification

Run [rentBuddyAdminDecisions.db.test.ts](../../../artifacts/api-server/src/test/db/rentBuddyAdminDecisions.db.test.ts) through the disposable local database harness. It creates a separate copy for each row above and checks the installed body before testing the routes. It supplies a synthetic 4485 receipt when a test seed has none and rejects a conflicting receipt. The tests include lost replies, repeated decisions, notification and trust counts, waitlists, concurrent restrictions and removal of the function during a request.

Both SQL directions require the matching 4485 receipt and a known function with the expected owner, invoker rights, volatility and search path. They check the resulting body, service execution and absence of client execution. The [reversal](reverse.sql) accepts only this version of the proposal and restores the original 4485 body. The earlier draft must be reversed with its own matching reversal before testing this version on a reused copy.

| Local file | SHA-256 |
|---|---|
| [Forward](forward.sql) | `98288e5c83e655cbc1231dd20ec8ab19eac28bf98d176cdad1b22f2719362774` |
| [Reverse](reverse.sql) | `94986763592c3e57727979abb08ffd01a986ab9a77f55d48d2f9aaac570f04ea` |

## Promotion remains on hold

The ordered catalog still expects original 4485. Promotion needs the migration owner's review of a new ordered migration, its own checksum-bound receipt and reversal, and the corresponding catalog checks. Recheck the installed history and grants on the intended target before scheduling a change. Drain decision writers and outstanding retries before reversing. Restore a compatible server first, undo the companion, verify the original body and grants, then consider the separate rollback for 4485.
