# Roam: withdrawing, held places and blocks

Migration [4391](../../../artifacts/api-server/src/migrations/4391_roam_withdrawal_hold.sql) puts into effect what the owner decided on 2026-12-18. Asking to join before the start is migration 4388 and is not changed here.

## What changes for people

- **You can always withdraw.** A guest can withdraw approval and a booker can withdraw a request, even when a block, a trip change or a hidden post keeps the outing out of sight. The app lists these on the Roam screens, the Roam calendar, the outing page and the trip page, with a button for each. The list stays on Live Plans and the trip page while Live Plans are switched off. "Check for requests I can withdraw" appears only when that list could not be read.
- **A guest who withdraws is free at once** for other plans at that time. Approving again checks for an overlap first.
- **The places are held briefly, then released.** This applies when someone withdraws from an approved party. If everyone approves again in time, the party keeps its places. It cannot check in while they are held. The release needs no job.
- **The booker and the host are told, inside the app only.** Each gets a row in their notification list. No push is sent. Someone who switched off in-app notifications, or the plans category, gets none, and so does someone whose account row is locked at that moment. There is one notice per request while a hold could be running, renewed if the limit changes. A later hold sends a new one. It does not say who withdrew, and it goes away when everyone approves again.
- **A block ends a booking permission that has not been used.** This covers a block between two members, or between a member and the host or the owner of the shared moment. Unblocking does not bring the permission back; the booker has to give it again. While the block stands nobody can send the request, not even the booker. A request already made stays.
- **The saved calendar says confirmed only when the whole party has approved.** It also shows a hold, a group whose approval is not complete or no longer counts, and that you are joining with someone else.

## Deploy order

1. **Migration**, after 4390. It locks `profiles`, `blocks` and the Roam tables for outings, parties and reviews. Reads go on, but every write to them waits until it commits. Choose a quiet moment: one open profile edit is enough to stop it. It then gives up after 3 seconds (`55P03`) and leaves nothing behind, so run it again. Record it in `schema_migration_ledger` and refresh the API's schema cache.
2. **Server.** It checks the ledger for 4391 with the exact checksum. Until it finds it, `GET /roam/my-withdrawals` answers 500 `db_error` and sends nothing to the database. It never answers an empty list instead. A result is kept for up to 30 seconds.
3. **App.** Against an older server, which answers 404, the list is empty. An older app with the new server does not know about the hold: it shows a held party as approved and still offers check-in, which the server refuses. There, only the notice tells the booker, so release the app soon after the server.

## Rollback

Roll back the app and the server first. Pause `shared_moments_enabled`, then run the [rollback](../../../db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql). Run it before any rollback of 4389, 4363, 4348, 4343, 4334 or 4330.

With the flag off it can still refuse for two reasons:

- **"A withdrawal hold is still running."** Wait until the hold has passed (600 seconds) and run it again.
- **"A withdrawn guest would be counted again."** The older code would tie that guest to the outing again. Wait until the request closes or expires, or the guest approves again.

Permissions that ended stay ended, and notices already sent stay sent.

## What was run

On throwaway local PostgreSQL 16 databases that hold every release migration through 4390, and then 4391. All of these passed, with nothing skipped:

| What | Passed |
| --- | --- |
| [Withdrawals, holds, blocks, installing and removing](../../../artifacts/api-server/src/test/db/roamWithdrawalHold.db.test.ts) | 40 of 40 |
| [Rollback order and refusals](../../../artifacts/api-server/src/test/db/roamWithdrawalRollback.db.test.ts) | 5 of 5 |
| Booking recovery with Roam, its older grants, and refused reviews | 25, 5 and 4 |
| Booking release, mixed Trail and Roam jobs, reusable outings | 12, 3 and 1 |
| [Every final check of the changed migrations, with drift probes](../../../artifacts/api-server/src/test/db/postconditionAmendments.db.test.ts) | 104 of 104 |
| Roam through a local PostgREST and the mounted server routes | 78 scenarios, and 20 for trip replacements |
| Migration rehearsal on filled tables, through 4391, with the flag switched off again | passed |
| [The server route](../../../artifacts/api-server/src/test/roamMyWithdrawalsRoute.test.ts), also with 4391 missing, different or unreadable in the ledger | 9 of 9 |
| App suites for Roam, shared moments and trips | 1,096 in 138 suites |

The final checks of every migration in the tree were also run on that database. Three fail (2148, 2490 and 3362). They depend on the hosted platform's grants and fail the same way without 4391.

## What was not run

- Nothing hosted: no shared database, no hosted CI and no real notification.
- No phone, no simulator and no deployed server.
- The account deletion interruption suite. It only runs on the designated test database. That deleting an account removes its withdrawal record was checked directly, in a transaction that was rolled back.
- No measurement on a database of production size.
- The frozen Roam evaluation was not opened or run.

## Questions for the owner

- **How long should places be held?** It is 600 seconds until this is decided, set in one place: `roam_withdrawal_hold_seconds()`.
- **Is a row in the notification list enough for "the booker and the host are told"?** No push is sent, and people who switched these notifications off get nothing.
- **Should a guest who was removed from the trip also free their places?** They are left as they are.
- **Should a block also end the members' approvals?** Today it ends the permission given to the coordinator. After the block is removed, the booker can still send the request in person on the approvals given earlier.

## Known limits

- A guest who withdraws after check-in is free, but there is no hold and no notice.
- A guest whose outing is still in sight withdraws from the trip panel ("Revoke my consent" or "Leave this party"), not from the outing page.
- Once a hold has lapsed, the same group cannot complete the same outing again from the same trip stop. The booker can send the old request again and gets the earlier answer, "pending", but the places stay released. A guest cannot approve again, and a new review for that stop is refused.
- A withdrawal does not wait for other reviews of the same stop. It records the ones it ends in `roam_review_endings`. They stop counting at once and are marked as ended when they are next used, or when the request closes.
- The final check of 4391 accepts a hold of 1 second to one day. Another length needs the check changed too.
- A block that was made and removed before installation left no record, so it ends nothing.
- At installation, a guest who was removed from the trip and added back counts as withdrawn.
- A guest who is freed can be sent a last call for another outing. If they approve again before it is delivered, 4390 drops it and does not send a second one. This was found by reading the code and was not reproduced.
- The withdrawal record names the person until they approve again, the review goes, or their account is deleted.
