# Roam held-out request-to-booking journeys, December 18

## 1. Cases already consumed

These were read before the new scenarios were written. They are regression material and are not counted as held-out evidence.

| Source | Consumed journeys |
| --- | --- |
| `roam/exercise_seats.mjs`, `replay_native_seats.py` | Capacity 3, two parties of 2, host and cohost approving at once. Resize 2 to 3. Single waitlist offer taken twice at once. Expired reconfirmation by editing the stored deadline. The 28-step native trace. Block and cohost removal. Public card forwarding. Two-person trip link with lost coordinator reply, worker takeover, grant expiry behind a lock, move before and after check-in, replaced stop. Approval queued past the decision cutoff by editing the row. |
| `roam/exercise_replacements.mjs` | Two successive replacements for the same two travelers on one stop, submit behind an uncommitted withdrawal, end after check-in. |
| `roam/exercise_roster.mjs` | Record-only access, removal and rejoining of one of two travelers, removal during host approval. |
| `roam/exercise_draft_party.mjs` | One of two draft travelers swapped, conflicting Live Plan, stop edits. |
| `roam/exercise_mixed_dispatch.mjs` | Mixed service dispatch, funding and permit changes. |
| `roam/exercise_assistance.mjs`, `exercise_extensions.mjs`, `exercise_discovery*.mjs` | Early backup, last call, inbox delivery, cohost invitations, media, feeds and search. |
| Reported in `seat-allocation.md` and `coordinator-recovery.md` | Pair, hold and last-call for two seats in all six orders, 19 Trips and Roam steps, 4363 operating cases and upgrades. |
| `src/test/roam*.test.ts`, `tripReusableOuting.db.test.ts` | Availability maths, feed ranking, delivery contract, outing copy without seats. |

## 2. Frozen scenarios and expected results

Files are in [`roam/heldout-dec18`](roam/heldout-dec18/scenarios.txt). `scenarios.txt` holds 50 journeys (547 steps). `oracle.py` is a separate reference model written from the prose rules, the retained Roam chapter of the v2 master, the route request schemas and the migration comments. It imports no product or reference code, and no Roam SQL function body was read before the freeze. Earlier harnesses and one earlier lab report were read for the catalogue above, so their authors' descriptions of the rules were known. `expected.json` is its output. `SHA256SUMS` covers all three.

Every step has one expected reply and one expected full state: free places, checkpoint, each party's state and size, requests filed per trip link, and each traveler's calendar. Concurrent steps accept any serial order.

Scoring, fixed before the run:

- **Pass**: one allowed history matches every step.
- **Product defect**: the result breaks a written rule.
- **Oracle error**: the written rule was misread or the expectation went beyond it. The expectation is kept as frozen and scored as an error.
- **Not exercisable**: the harness cannot produce the situation.

Harness mistakes are fixed and listed. They never change the frozen files.
