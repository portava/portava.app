# A refused group request blocks the group from asking again

The adjacent up.sql and down.sql record the original proposal only. The SQL is unnumbered and has not been applied to any shared database. It was exercised on disposable local copies on December 18.

## Defect

1. Two travelers agree on an outing linked to their Trip stop.
2. The host pauses joining. The booker, or the Trips coordinator, submits the request.
3. Admission answers `joining_closed` and stores that receipt on the review. No party or seat is created, which is correct.
4. The host opens joining again.

The group cannot ask again at that meeting revision. Submitting returns the old receipt. Confirming again returns 409. A fresh proposal returns 404. A traveler booking alone in the host's Shared Moment can simply ask again.

## Cause

`roam_current_trip_review`, from [migration 4330](../../../../artifacts/api-server/src/migrations/4330_roam_trip_replacement_consent.sql), allows one unretired review per stop version, outing, booker and meeting revision. A review with a receipt can never be retired, so a refused one occupies that place permanently. `roam_trip_action` inserts with `ON CONFLICT DO NOTHING`, finds no row under the new id and answers `not_found`.

## Proposed change

[up.sql](up.sql) rebuilds the index so that only an unsubmitted review or an admitted (`pending`) one occupies the place. The refusal receipt stays as recorded. The fresh proposal has a new id and no inherited consent. [down.sql](down.sql) restores the original index. It is expected to fail without changes once a group holds both a refused and a fresh review. That refusal was not exercised.

| [reproduce.txt](reproduce.txt) | Installed index | Proposed index |
| --- | --- | --- |
| X01, booker submits during the pause | fresh proposal 404 | new consent required, then pending and approved for 2 |
| X02, coordinator submits during the pause | fresh proposal 404 | second dispatch submitted, approved for 2 |
| X03, second open review | 404 | 404 |
| X04, group withdraws and proposes the same outing again | 404 | 404 |

The table was read from the recorded replies. The harness prints all four as mismatches both times because its reference model counts a refusal receipt as no request and does not model the one-review rule. Both frozen batches gave identical verdicts with up, down and up applied first.

## Release candidate

Migration 4384 releases the review slot only for joining_closed, party_unavailable, full and waitlist. The distinct waitlisted outcome, unknown receipts and ongoing drafts still hold their slots. The migration stops if a refused review already has an admission. Verify the migration on the target before releasing the client.

Trips retains the receipt, starts a fresh proposal after a confirmed refusal and reuses that new ID after a lost reply. All 50 mounted Roam journey tests passed. A disposable PostgreSQL index fixture passed apply, rollback, reapply, retry and uniqueness checks. Once two reviews share a key, rollback fails atomically and retains the receipts. Pause submissions and reconcile those records before attempting rollback.

## Database verification through 4387

The [earlier hosted job](https://github.com/portava/portava.app/actions/runs/50277212864/job/155074073811) at `5705d5a7f` recorded a pass for the original pause and reopen case in shard 2 before cancellation. The overall job did not pass.

On December 18 the expanded [refusal suite](../../../../artifacts/api-server/src/test/db/roamRefusedReview.db.test.ts) passed all four cases on each disposable PostgreSQL 16.15 replay through 4387. The five histories were release, release-first, PR 827-first, merged and shared CI with proposal G. Each run rolled back its own fixtures.

| Refusal | Initial state | Retry |
| --- | --- | --- |
| joining_closed | Host paused the outing | Host reopened it for the same two people |
| full | One of two seats already approved, waitlist off | Existing traveler withdrew |
| waitlist | One of two seats already approved, waitlist on | Existing traveler withdrew |
| party_unavailable | Two travelers requested one available seat on a one-seat outing | Only the booker applied again |

Each refusal left the booker without a party. A fresh review started with zero consents, rejected premature submission and blocked duplicate proposals both before and after submission. Replaying the old request returned the original receipt. Only the new request reached approval, with exactly the new party size occupying seats. The two capacity tests seeded a competing approved traveler directly and used the admission command for withdrawal. The suite is now required by the local database runner. Hosted verification of the expanded cases, target rollout and independent grading remain open. The frozen scores are unchanged.

## Decision left open

X04 shows that a group that withdraws also cannot ask for the same outing again at that revision. Whether it should is not written down, so the proposal leaves it unchanged.
