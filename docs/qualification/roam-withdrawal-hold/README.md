# Roam: withdrawing, held places and blocks

Migration [4391](../../../artifacts/api-server/src/migrations/4391_roam_withdrawal_hold.sql) puts into effect what the owner decided on 2026-12-18. Asking to join before the start is migration 4388 and is not changed here.

## What changes for people

- **You can always withdraw.** A guest can withdraw approval and a booker can withdraw a request, even when a block, a trip change or a hidden post keeps the outing out of sight. The app lists these on the Roam screens, the Roam calendar, the outing page and the trip page, with a button for each. The list stays on Live Plans and the trip page while Live Plans are switched off. "Check for requests I can withdraw" appears only when that list could not be read.
- **A guest who withdraws is free at once** for other plans at that time. Approving again checks for an overlap first.
- **The places are held briefly, then released.** This applies when someone withdraws from an approved party. If everyone approves again in time, the party keeps its places. It cannot check in while they are held. The release needs no job.
- **Only a request that was really sent ties the guests.** The outing's own command also takes a request that a booker makes by hand, with the id of a review nobody sent. The app never does this. Until now it tied everyone named in that review, with or without their approval. Now:
  - It ties only the booker. The guests are free for other plans and can accept to help host.
  - The host sees it in the queue, with the size the booker typed and the booker's name. The host cannot approve it or offer places, even if everyone had approved: nobody checked the guests' calendars for it. The answer is `party_review_required`.
  - The booker can withdraw it. Otherwise it expires with the outing's decision time. The review itself cannot be sent after that. This was so before.
  - The same holds for a member who asks under the id of a review that somebody else sent. That request is their own, the host can approve it, and it ties nobody else.
- **The booker and the host are told, inside the app only.** Each gets a row in their notification list. No push is sent. Someone who switched off in-app notifications, or the plans category, gets none, and so does someone whose account row is locked at that moment. There is one notice per request while a hold could be running, renewed if the limit changes. A later hold sends a new one. It does not say who withdrew, and it goes away when everyone approves again.
- **A block ends every booking permission that was not used yet, for good.** What it ends depends on who is blocked:

  | Block between | Ends |
  | --- | --- |
  | Two members, or a member and the host or the owner of the shared moment | Everyone's approval of each request that was not sent yet, and the permission given to the coordinator |
  | A member and the coordinator | The permission given to that coordinator. The members' approvals stay, and the booker can still send the request in person |

  Unblocking brings nothing back. Everyone has to approve the same request again, and the booker has to ask the coordinator again. Both are possible as soon as the block is gone. While a block of the first kind stands, nobody can send the request. While one of the second kind stands, the coordinator is refused and the app reports no access to the outing. A request that was already sent, pending or approved, stays as it is. Blocks that stand when 4391 is installed count too.
- **The saved calendar says confirmed only when the whole party has approved.** It also shows a hold, a group whose approval is not complete or no longer counts, and that you are joining with someone else.

## Deploy order

1. **Migration**, after 4390. It locks `profiles`, `blocks` and the Roam tables for outings, parties and reviews. Reads go on, but every write to them waits until it commits. Choose a quiet moment: one open profile edit is enough to stop it. It then gives up after 3 seconds (`55P03`) and leaves nothing behind, so run it again. Record it in `schema_migration_ledger` and refresh the API's schema cache.
2. **Server.** It checks the ledger for 4391 with the exact checksum. Until it finds it, `GET /roam/my-withdrawals` answers 500 `db_error` and sends nothing to the database. It never answers an empty list instead. A result is kept for up to 30 seconds.
3. **App.** Against an older server, which answers 404, the list is empty. An older app with the new server does not know about the hold: it shows a held party as approved and still offers check-in, which the server refuses. There, only the notice tells the booker, so release the app soon after the server.

## Rollback

Roll back the app and the server first. Pause `shared_moments_enabled`, then run the [rollback](../../../db/rollback/2026-12-18-4391-roam-withdrawal-hold-rollback.sql). Run it before any rollback of 4389, 4369, 4368, 4363, 4353, 4348, 4343, 4334, 4332, 4331 or 4330.

With the flag off it can still refuse for two reasons:

- **"A withdrawal hold is still running."** Wait until the hold has passed (600 seconds) and run it again.
- **"A withdrawn guest would be counted again."** The older code would tie that guest to the outing again. Wait until the request closes or expires, or the guest approves again.

Approvals and permissions that ended stay ended, and notices already sent stay sent.

## What was run

On throwaway local PostgreSQL 16 databases that hold every release migration through 4390, and then 4391. All of these passed, with nothing skipped:

| What | Passed |
| --- | --- |
| [Withdrawals, holds, blocks, installing and removing](../../../artifacts/api-server/src/test/db/roamWithdrawalHold.db.test.ts) | 53 of 53 |
| Part of the first row: a block with the coordinator at a random moment of 30 running dispatches | no request was begun once the block was stored |
| [Rollback order and refusals](../../../artifacts/api-server/src/test/db/roamWithdrawalRollback.db.test.ts) | 5 of 5 |
| Booking recovery with Roam, its older grants, and refused reviews | 25, 5 and 4 |
| Booking release, reusable outings | 12 and 1 |
| Mixed Buddy and Roam jobs, confirmed jobs, retired replacements, service evidence | 3, 5, 4 and 14 |
| [Every final check of the changed migrations, with drift probes](../../../artifacts/api-server/src/test/db/postconditionAmendments.db.test.ts) | 119 of 119 |
| [The server route](../../../artifacts/api-server/src/test/roamMyWithdrawalsRoute.test.ts), also with 4391 missing, different or unreadable in the ledger, and after a deadlock | 24 of 24 |

This passed on an earlier version of 4391. It was not repeated after the last checks were added, nor after requests made by hand stopped tying guests. Those changes only read, and take no lock:

| What | Result |
| --- | --- |
| Ten sessions at random for three rounds of 25 scenes: approving, withdrawing, sending, blocking, unblocking and host moves | no request was sent on an approval or a permission from before a block |

These passed on an earlier version of 4391 and were not repeated after blocks began to end approvals:

| What | Passed |
| --- | --- |
| Roam through a local PostgREST and the mounted server routes | 78 scenarios, and 20 for trip replacements |
| Migration rehearsal on filled tables, through 4391, with the flag switched off again | passed |
| App suites for Roam, shared moments and trips | 1,096 in 138 suites |

The final checks of every migration in the tree were also run on that database. Three fail (2148, 2490 and 3362). They depend on the hosted platform's grants and fail the same way without 4391.

## What was not run

- Nothing hosted: no shared database, no hosted CI and no real notification.
- No phone, no simulator and no deployed server.
- The account deletion interruption suite. It only runs on the designated test database. That deleting an account removes its withdrawal record was checked directly, in a transaction that was rolled back.
- No measurement on a database of production size.
- The frozen Roam evaluation was not opened or run.

## Questions for the owner

- **How long should places be held?** Answered on 2026-12-22: 600 seconds, set in one place: `roam_withdrawal_hold_seconds()`. A comment in 4391 still calls it undecided; the file is approved and stays as it is.
- **Is a row in the notification list enough for "the booker and the host are told"?** No push is sent, and people who switched these notifications off get nothing.
- **Should a guest who was removed from the trip also free their places?** They are left as they are.

## Known limits

- A guest who withdraws after check-in is free, but there is no hold and no notice.
- A guest whose outing is still in sight withdraws from the trip panel ("Revoke my consent" or "Leave this party"), not from the outing page.
- Once a hold has lapsed, the same group cannot complete the same outing again from the same trip stop. The booker can send the old request again and gets the earlier answer, "pending", but the places stay released. A guest cannot approve again, and a new review for that stop is refused.
- Withdrawing approval does not wait for other reviews of the same stop. It records the ones it ends in `roam_review_endings`. They stop counting at once. They are marked as ended when they are next used, or when the request closes and nobody has them open at that moment.
- A block is recorded the same way, in `roam_block_endings`. The stored approvals are removed when the review is next opened or used; until then they count for nothing.
- A request made by hand under a review nobody sent can already be approved when 4391 is installed, if everyone had approved. Those people keep their places: the review counts as sent from then on. This needs the size of the request to match the review, and a review that has not ended. Otherwise the places stay with the booker until they withdraw, nobody can check in on them, and the guests are free.
- After a rollback the older code ties the guests of such a request again until it ends. The rollback stops for this only if one of them has withdrawn.
- Order turned around: a booker makes a request by hand under a new id, the host approves it, and the booker then proposes a review under that same id. The request keeps its places and the review reads as approved, although it was never sent. Its guests are not tied, nobody can be checked in on it, and the booker can withdraw. The app never does this.
- A guest who withdraws from a party, asks for an overlapping outing by hand with the old review's id as the key, and then approves the old review again, holds both. Only that person is double booked. With an ordinary key the answer is other_commitment. It was the same before 4391.
- Every withdrawal can still wait for the outing itself, and a booker's withdrawal of the whole request also for the other reviews of that stop. If the database ends a withdrawal because of a deadlock, the server asks once more with the same key. If that fails too, the person sees an error and has to try again.
- A job that replaces a Buddy and an outing together confirms the Buddy first. If the outing's approvals end before its request is sent, the Buddy part may already be confirmed. This was found by reading the code and was not reproduced; 4391 does not change it.
- After the host moves the meeting, a booker can have two open reviews of it for one stop. Approving in the older one then fails with an error; the newer one works. It was the same before 4391, which solves it only when the newer one has already ended.
- The final check of 4391 accepts a hold of 1 second to one day. Another length needs the check changed too.
- A block that was made and removed before installation left no record, so it ends nothing.
- At installation, a guest who was removed from the trip and added back counts as withdrawn.
- A guest who is freed can be sent a last call for another outing. If they approve again before it is delivered, 4390 drops it and does not send a second one. This was found by reading the code and was not reproduced.
- The withdrawal record names the person until they approve again, the review goes, or their account is deleted.
