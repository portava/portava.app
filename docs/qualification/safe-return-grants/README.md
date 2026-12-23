# Safe Return location sharing under concurrent changes

Local review on December 17, 2026 · [Evidence and exact commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-grants-dec17/README.md) · [All schedules](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/safe-return-grants-dec17/checks.csv)

## Two different starts

[Starting a check-in timer](../safe-return-start-receipts.md) uses migrations 4360 and 4361. A location share has a separate identity. This fixture executes the existing 4360 trigger and publisher and installs 4361 without invoking its Trips path. The timer's `session_started` receipt stays independent of the grant's `live_share_started` event.

The [existing mobile picker](../../../travel-buddy-standalone/src/components/safeReturn/ActiveSafeReturnCard.tsx) now binds a contact row to the person selected. An explicit null represents a contact without an app account. The [existing API](../../../artifacts/api-server/src/routes/safeReturn.ts) compares the selection to the server's contact before inserting. It returns a conflict when the person changed. The [client](../../../travel-buddy-standalone/src/services/safeReturn.ts) confirms the session, contact and person on the returned share. A missing or mismatched receipt causes a list refresh without another start. Install the API before relying on this client behavior. Old callers without the review field retain the earlier contract.

**Open at commit time.** The application still performs the session read, contact read, grant insert and event write separately. A change after the last read remains possible. The SQL here is a local proposal only. It is outside the migration chain and no application caller invokes it.

## What the replay exercises

Run from the repository root with PostgreSQL 17 installed locally and the [original proposal](/Users/areyouok/build/rumazi-safe-return-lab/work/proposal/one-open-grant-per-contact.up.sql) available. Each invocation starts a different cluster with its own private Unix socket and no TCP listener, then stops it and removes its temporary directory. The expected current and proposed runs return nonzero and name the failed conditions. The revised experiment must pass.

```sh
lab=/Users/areyouok/build/rumazi-safe-return-lab
sh docs/qualification/safe-return-grants/run.sh current "$lab"
sh docs/qualification/safe-return-grants/run.sh proposed "$lab"
sh docs/qualification/safe-return-grants/run.sh reviewed "$lab"
```

[Replay](replay.mjs) uses independent transactions. The first writer holds its result uncommitted while a third connection checks the second writer's blocking PID or observes its independent completion. The [transport fixture](adapter.mjs) hands PostgreSQL rows to the actual share, stop, expiry and recipient-view services. It substitutes only local storage transport and synthetic display values. The current case enters the writer **after** route review. This isolates what happens between review and commit. No phone, provider, real user, or notification service participates.

| Variant | Observed in each of three runs |
| --- | --- |
| Current writer | 15/30 conditions passed. Concurrent requests created two readable grants. A stale insert could still land after session closure or withdrawal, even though the existing recipient reader withheld the area. |
| Original four-argument proposal | 23/32 passed. The unique index and locks serialized creation. A retry replaced the original, the function could target a reassigned recipient and the function itself recorded no events. Application notice delivery is outside the experiment. |
| [Reviewed fixture](reviewed.up.sql) | 41/41 passed. Lost acknowledgements retained identity. Mismatched terms, stale stops, consent changes and retries after expiry could not silently issue a new grant. Suppressed event writes rolled back the replacement. |

The variants share the same 30 schedules. The proposed versions add catalog and role checks. Nine further checks cover the revised experiment. These are conditions on a candidate contract, including behaviors that still need a product decision. They are not a release percentage.

### Permissions, migration and recovery

The fixture uses 0167, local roles and synthetic grants. It inspects effective execute privileges, unchanged table policies, role reads and denials, exact identities, and receipt order. Under these fixture grants, 0167 permits sender and named recipient to read stored share rows, including stopped rows. A stored row alone does not authorize the approximate area. The app's current recipient projection separately checks active status, expiry, session, relationship and permission. The deployment target's actual grants and direct read paths still require verification.

The fixture requires the existing Safe Return tables, both feature flags and service permissions for locking, reading and writing. It takes a write lock for duplicate cleanup and retains the newest active row by start time then descending ID. Detached contacts are excluded from uniqueness. Existing duplicates are stopped with an event. The [rollback](reviewed.down.sql) removes only the experimental function and indexes. It preserves receipts, history and closed grants. Interrupted installation, interrupted rollback, a populated rollback and reapplication were exercised. Do not apply this script to a shared database.

## Combined rehearsal for the December 22 decision

The required Safe Return replacement suite now tries [a receipt command with an explicit recovery flag](../../../artifacts/api-server/src/test/db/fixtures/safeReturnShareReceiptProposal.sql) over the existing replacement trigger in a disposable clone. It is separate from the historical experiment that takes a previous grant ID. Hosted execution is pending. No numbered migration is included. The server accepts a request ID only alongside an explicit reviewed recipient, including null for off-app contacts. The default mobile build retains the legacy path. Set EXPO_PUBLIC_SAFE_RETURN_SHARE_RECEIPTS=1 only for a qualified target. Both phone entry points then submit a nested reviewedShare that an old server must reject for missing its top-level contact ID. The phone saves the request ID and reviewed terms in device storage before sending and reuses them only on explicit reselection after an uncertain result. A storage failure prevents dispatch. If the storage cannot be read, an earlier request may exist, so the result is told as unconfirmed and not as not started. No background retry runs.

A new request takes the session lock and checks the reviewed recipient, contact permission and both flags before inserting. The trigger handles replacement for new and legacy callers. A retry with matching terms returns the same active grant and expiry. A replay asks for the contact's notice again, because the first attempt may have stopped between the stored share and the notice. The notice has one id for each share and person, and only the attempt that stored it sends the push, so the contact is told once. A changed request, expired grant or intervening replacement cannot extend access. The tests cover concurrent retries, changed terms, two contacts for one person, off-app consent, failed event persistence and rollback across a legacy write.

On explicit recovery the phone sends recoverOnly=true. After checking current permissions the command may return the original receipt but cannot insert a grant. This also covers an interrupted first dispatch, a missing event after retention or a device restart. Every refusal returns 409 with a reason: ended, receipt_missing, request_changed, contact_changed or not_started. After a missing receipt the phone clears the pending ID and asks the sender to check their shares. Starting a new share then requires a separate action, because a missing receipt does not establish that a prior request failed. After ended the earlier share is known to be over, so the same selection starts a new request with a new ID.

The phone keeps its pending requests in one storage slot for each account, for the open session only, with a time and a digest of the reviewed terms. A request older than five hours is not used, because a share lasts four hours at most. Confirming the return, reporting the arrival at the airport on the Safe Return card of a layover, or cancelling the timer on this phone clears the slot for that session. Signing out in the app clears the whole slot of that account. Both deletes are attempted once, and a failure is not reported. A session that ends elsewhere, such as on another phone or by the layover's separate airport check-in, a login that ends without signing out in the app, and a request to delete the account do not clear it. What stays holds no location and no account id of the contact, and is not used for another session or account. It is removed or replaced the next time the same account starts a share on this phone.

The 0167 event table is linked to its session and user by cascading deletes. The start event keeps a digest of the reviewed terms and no account id of the contact, because no foreign key removes an id inside JSON when that account is deleted. Events written by earlier servers still hold recipientUserId. The local deletion graph records no sweeper and classifies the table in the deletion backlog. This is not proof of target retention. Confirm retention with the target owner before rollout. No production cleanup policy changes here.

A keyed start uses the command exclusively. A lost database answer is followed by a question for the receipt, which cannot start a share. An unavailable command or an unreadable result returns 503 and requires a sender check. A fresh receipt returns 201. A replay returns 200 with the original expiry, replayed set to true. recipientNotified is true when the notice is stored, false for a contact without an account, and null when it cannot be established. Roll out callers only after target qualification and retirement of servers that could ignore the request ID.

Drain callers and remove the [receipt command and its index](../../../artifacts/api-server/src/test/db/fixtures/safeReturnShareReceiptRollbackProposal.sql) before removing the replacement trigger. Both rollbacks retain history. Existing duplicates are left for the next replacement or expiry.

## Remaining integration decisions

- The December 22 decision makes a **new** share replace the prior grant for the same contact or person in that session. The separate safeReturnShareReplacementProposal.sql fixture exercises replacement under lock. The historical reviewed fixture predates that decision. Replaying the **same** request should return the original still-valid receipt, with no extension, replacement or second notice. In the fixture a new request reports an open grant without modifying it. An explicit replacement must identify the exact grant reviewed. This exercises both paths without enabling a policy.
- Before rollout, confirm service privileges, feature flag ownership, whether existing duplicates may be retired, and the retention period for grant receipts. A session-scoped request ID in the existing event metadata supplies the fixture's retry record. Its retention must cover the retry window. A delayed stop must always name a grant ID.
- After approval, stage the selected migration and rollback, coordinate the worker and caller rollout, and bind both current and legacy clients. Never fall through to the earlier insert on an ambiguous response. Preserve original receipts, send an owed notice on replay without a second one, verify actual notices and device recovery, and test rollback with pending writes. The Buddy screen now sends the reviewed recipient and rereads sender shares after a lost reply. The opt-in durable request identity still needs hosted and device qualification.
