# A refused group request blocks the group from asking again

Proposal only. The SQL is unnumbered and has not been applied to any shared database. It was exercised on disposable local copies on December 18.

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

## Needed with it

- The [Trips panel](../../../../travel-buddy-standalone/src/features/trips/TripRoamPanel.tsx) hides "Propose" whenever any review exists for the same stop, outing and revision. From reading the code, it must ignore reviews with a refused receipt or the traveler still has no button. This was not changed or tested, because it would only lead to a 404 without the SQL.
- A numbered migration, its ledger entries and a database regression test. A test added now would fail on every copy without the SQL.

## Decision left open

X04 shows that a group that withdraws also cannot ask for the same outing again at that revision. Whether it should is not written down, so the proposal leaves it unchanged.
