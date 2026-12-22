# Booking recovery: migration and rollback draft

2026-12-22. Branch `claude/rc-booking-recovery-migration-draft`, from release `e36764455`.
For Codex's review and numbering. Chat 08 reviews independently before anything is integrated.

Nothing here is installed, numbered or registered. No existing migration, rehearsal fixture, registry
or manifest was changed. The proposed SQL sits with the disposable test fixtures, outside the
migration and rollback directories.

## 1. What the forward change is

Two files, applied in this order. Both are Codex's rehearsals, unchanged.

| Order | File (`artifacts/api-server/src/test/db/fixtures/`) | Covers |
| --- | --- | --- |
| 1 | `bookingBuddyReleaseRehearsal.sql` | Buddy reservation released when the coordinator's permission ends, on cancellation, and ten minutes after it became unexecutable; a restored permission revives nothing |
| 2 | `bookingRoamExpiryRehearsal.sql` | queued Roam jobs expire 15 minutes after their original enqueue time; jobs queued at installation are closed for review and their grant withdrawn; a removed permission ends the job; a change of co-hosts ends unsent approvals and makes an admitted party confirm again |

**I add no forward SQL.** I had written the admitted-party rule as a separate file on top of the
rehearsal. While I worked, Codex added the same rule to the rehearsal itself (`ea805f448`); the two
were the same statement. I dropped mine and kept what was not duplicated: the rollback, the edge
tests and the regression tests.

Scope asked for, and where it is:

| Asked | Where |
| --- | --- |
| Legacy approval invalidation | file 2, installation step: every queued job without an enqueue time is closed and its grant withdrawn |
| Coordinator permission revoked and restored | files 1 and 2 |
| Unexecutable Buddy reservation release | file 1 |
| Queued Roam job expiry and grant invalidation | file 2 |
| Material changes need renewed consent | co-hosts: file 2. Price, currency, terms: no SQL needed. Roam stores none; a reviewed Buddy offer cannot change in place (`bookingDecisions.db.test.ts`) |
| Admitted-party reconfirmation | file 2 |
| Repeated changes without deadline extension | file 2, and the installed owner for a moved meeting |
| Reservation release and stale approvals | the installed owner, reached through file 2 |
| Safe recovery of existing records | installation over existing records is tested (section 4). One case is undecided (section 6, D1) |
| Payment capture, refunds, reconciliation | not here. Branch `claude/rc-booking-payment-integration-draft` |

The paired rehearsal (`bookingPairedExpiryRehearsal.sql`) and the capture rehearsal are separate
layers with their own owners. File 2 calls `trail_stop_pair` from the paired rehearsal for a paired
job, so the paired change has to be installed before file 2 wherever paired jobs exist.

## 2. What the rehearsed co-host rule does, and what I tested around it

For parties the rehearsal does what `roam_admission_command` does for a moved meeting (4234):

- the checkpoint moves on, so every approval tied to the earlier one is stale;
- an approved party goes to `reconfirm` and keeps its places until the earlier of now plus the
  outing's `reconfirm_seconds` and `meet_until`;
- a party already confirming again keeps its deadline, whatever follows;
- pending, held and waitlisted parties keep their state; they must accept the change before the host
  can approve them or they can take an offer;
- checked-in, withdrawn and closed parties are not touched.

Confirming again is the installed path: every member approves at the new checkpoint, then the booker
accepts for the party. No owner function is changed, so no function pin moves.

Codex's suite has three tests of the rule. `bookingAdmittedReconfirmEdges.db.test.ts` adds twelve
that do not repeat them: a co-host who joins and leaves again; further changes during
reconfirmation with partial approvals; two changes at once; the deadline passing before everyone
answers; an acceptance at the deadline and one inside it; an acceptance lost, repeated and sent twice
at once; an acceptance racing the booker's withdrawal; a member's withdrawal during reconfirmation;
a party not yet approved; and controls for unchanged co-hosts, other outings and earlier receipts.

## 3. The rollback

`bookingRecoveryRollbackProposal.sql` removes both layers, newest first, in one transaction.

It refuses, and changes nothing, when:

- a layer it removes is not installed;
- a worker holds a job (a live lease);
- a dispatched job has not been reconciled: its request reached the admission owner and the job does
  not know the answer yet.

Before it removes the expiry rules it applies them one last time: every queued standalone Roam job is
closed for review and its grant withdrawn, and every standalone Buddy hold whose ten minutes have
passed is released. A queued job cannot carry its original enqueue time across the rollback, so
leaving it queued would let it run without any limit.

It restores `roam_core_claim` to the text of 4283 with its grants (the test compares body, grants and
settings with the function as it was before the install).

It never restores an approval, a delegation, a job, a reservation or a party, and it has no statement
on a receipt, payment, refund or ledger table. A party that is confirming again at the time stays so,
on the same deadline, and can still finish on the installed owner (tested).

Order and pauses for a deployment:

1. Forward: paired change first where paired jobs exist, then files 1 and 2. No pause is needed: file 2
   closes queued jobs under its own locks. Bookers of closed jobs have to approve again.
2. Rollback: stop the Roam coordinator workers, wait 30 seconds for leases to end, let one worker pass
   reconcile dispatched jobs if the script names any, then run the script. Roll back the application
   first if it shows reconfirmation after a co-host change.
3. Installing again closes whatever was queued in between. An enqueue time is never invented.

## 4. Verification

Local PostgreSQL 17.11 with PostGIS, a disposable cluster. Each suite clones its own database.

| Suite | What | Tests | Result |
| --- | --- | --- | --- |
| `bookingDecisions.db.test.ts` | preservation tests, installed behaviour | 11 | 11 pass |
| `bookingReconfirmRegression.db.test.ts` (new) | installed guarantees after a moved meeting; no proposal loaded | 7 | 7 pass |
| `bookingAdmittedReconfirmEdges.db.test.ts` (new) | depends on file 2 | 12 | 12 pass |
| `bookingRecoveryRollbackProposal.db.test.ts` (new) | before, install over existing records, after, refusals, rollback, after rollback, second install, second rollback | 8 | 8 pass |
| `bookingRoamExpiryRehearsal` (11), `bookingBuddyReleaseRehearsal` (8), `bookingCaptureRehearsal` (5) (Codex, unchanged) | | 24 | 24 pass |

62 tests, 62 pass, none skipped. The four new test files typecheck under `tsconfig.test.json`; the
full test typecheck is left to hosted CI (it runs out of memory on this machine).

Before and after, from the rollback suite:

| | Release as it is | Installed | Rolled back | Installed again |
| --- | --- | --- | --- | --- |
| Co-host joins after a party was admitted | party stays approved, checkpoint unchanged | party confirms again | as the release | party confirms again |
| Job queued 16 minutes ago | dispatched | closed at install, requests nothing | closed by the rollback, needs a new approval | a job queued meanwhile is closed |
| Buddy hold unexecutable for 11 minutes | still excludes the traveller | released when the traveller confirms | released by the rollback | |
| Existing admitted party and its receipts | | unchanged by the install | still confirming again if it was | |

Interrupted operations in that suite: a worker killed after its claim (the rollback refuses while the
lease lives, then closes the job), and a worker killed while its request was with the admission owner
(the rollback refuses until a worker pass reconciles it on its receipt; one request, one party).

Concurrency in the edge and regression suites: two changes of co-hosts at once, two acceptances at
once, an acceptance and a withdrawal at once. Each runs in sessions of its own.

PostgreSQL 16 (hosted CI, `postgis/postgis:16-3.4`), run 51041062371 at `c464b73b8`: all four database
shards pass with no failed or skipped test. The three new suites pass there: the edge tests and the
regression tests in shard 4/4, the rollback suite in shard 1/4. Typecheck and static checks pass.
The run's verdict is a failure because of two jobs that this branch does not touch and that fail the same way on both of my branches: the api-server unit suite has 5 failing tests (they name Safe Return, Telegraph conversation memory and roster files) and the mobile suite has 2 skipped tests where none is allowed. They come with release `e36764455`.

The 16 implementation-dependent tests on `claude/rc-booking-decisions-pending` assert against the
installed code with nothing loaded, so they keep failing by design until the change is installed.
Their Roam and Buddy cases are the ones Codex's rehearsal suites now pass with the fixtures loaded;
the four co-host cases for admitted and unsent parties are in Codex's Roam suite.

## 5. Compatibility findings

1. **The receipt of a co-host removal reports the old checkpoint.** `roam_admission_command` builds
   its answer before the trigger's new checkpoint is visible to it and adds one only for `moved`. A
   client that acts on the returned checkpoint is told to refresh once. Fixing it means changing the
   owner function, which is pinned.
2. **Nobody is told.** A moved meeting writes a `meeting_point` activity for the party and the hosts.
   A change of co-hosts writes nothing, so a party can run out of time without having been asked.
   This needs a topic, wording and the clients. **Decided by the owner on 2026-12-22: this blocks
   release of the reconfirmation rule. An admitted party must have a meaningful chance to answer
   before its time runs out.** Not built yet; who builds it is being agreed with Codex.
3. **A booker whose job is closed for review is not told either.** None of the rehearsals writes a
   notification. Decided by the owner on 2026-12-22; still to be built.
4. **The same link cannot ask again after its reconfirmation ran out** (`review_selection_again`). A
   new booking starts from a new review, which matches the decision.
5. **A blind replay of an acceptance under a new key answers `no_active_change`**, not `approved`. The
   same key returns the first answer. A client has to keep its key across a lost answer.
6. **Each rollback and each install asks bookers of queued jobs to approve again.**

## 6. Decisions still needed

- **D1. Parties admitted before installation whose co-hosts changed before installation.** Nothing is
  recorded that would let the install tell which approvals predate a change, so the rehearsal leaves
  them approved. Asking all of them to confirm again at install would release places of parties who do
  not react within the outing's reconfirmation length.
- **D2. A single member's decline during reconfirmation.** Today the places stay until the running
  deadline and the 600 seconds are not added. Only the booker's withdrawal releases at once. Should a
  member's decline of the changed terms release the whole party at once?
- **D3. Checked-in parties** are not asked again after a change of co-hosts, as after a moved meeting.
- The proposed defaults of 10 and 15 minutes are constants in Codex's rehearsals.

## 7. Not done

- No physical device, live coordinator or push check.
- No registry, census or pin was updated; that is Codex's.
- The exact deadline instant cannot be produced with the database clock. The tests set the deadline to
  the current instant and call afterwards, which exercises "at or after".

## Changes after the independent review

- The rollback is now its own transaction. Fed to plain `psql`, which goes on after an error, a
  refusal used to be followed by the removal of the functions. It now stops everything (tested).
- It waits at most ten seconds for its locks. Under normal traffic it can meet a deadlock or the
  timeout; nothing is changed then, and it is run again.
- Order with the paired layer: the co-host rule calls `trail_stop_pair`, so the paired layer is
  installed before the forward change and removed only after this rollback. The script does not check
  for it.
- The review's PostgreSQL 16 runs (16.15, local): the rollback suite 8 of 8, the edge tests 12 of 12,
  the regression tests 7 of 7.
