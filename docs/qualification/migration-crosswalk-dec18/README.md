# Migration crosswalk: PR 827 and PR 832, December 18

Roadmap 36 and 387. The [current replay through 4385](evidence/README.md#payment-fence-at-4385) covers 184 release files. The original comparison below covers the earlier revision.

The original run compares the 53 migrations that exist only in PR 827 (`6417cb3cc`, files 4044 to 4096) with the 183 that exist only in the release branch (`6b60c992b`, files 4075, 4076 and 4200 to 4384). Both trees share the same 902 files through 4043, byte for byte.

Everything ran on disposable PostgreSQL clusters in GitHub Actions with synthetic rows. No shared or production database was read or written. The SQL under `proposals/` is not a migration, claims no number and has been applied to nothing.

## Result

- **The two histories apply together.** All 236 files applied without an error in every order tested, on PostgreSQL 16 and 17.
- **One real schema conflict.** Release 4383 gives the server role back four privileges that PR 827 removes on purpose. Which side wins depends only on whether 4383 runs after the PR 827 files. On shared CI it would, so PR 827's protection would be lost.
- **A merged checkout cannot be applied to a fresh database as it stands.** The planner refuses it, because two pending files share prefix 4075 and two share 4076. `check:migration-prefixes` refuses it too. Shared CI is not affected, since its PR 827 files are already recorded.
- **PR 827's own tests fail on a mixed database.** 5 of its 26 tests fail in both mixed orders and pass on PR 827 alone. Four fail because of 4383. The fifth fails because release allows a host only one active booking at a time.
- **The larger risk is in the server code.** Both sides built payout, refund, dispute, tagging, tour route and Trail visibility rules separately. Three of these are rated high and all three concern money. See [findings.csv](findings.csv).
- **Do not apply the 65 pending files to shared CI yet.** Decisions D1 to D3 below come first.

## What ran

| Order | Files applied | Why it was tested |
| --- | --- | --- |
| `release` | 183 | Clean replay of the candidate. The control. |
| `pr827` | 53 | PR 827 alone. The second reference. |
| `pr827-first` | 53, then 183 | The candidate on top of the other branch's history |
| `shared-ci` | 118 (4200 to 4317), 53, then 65 | The order the CI logs show for the shared CI project |
| `release-first` | 183, then 53 | The other way to apply a merged tree to a fresh target |
| `merged` | All 236 in filename order | What `local-db/up.sh` runs from a merged checkout |

Both branches' own database suites then ran on the clean orders and on the mixed ones. @@SUITES

Each order starts from its own new cluster, and the job stops if the starting points differ. The repository's planner decides what is pending, in which order, and writes each receipt. After every file the job fingerprints tables, columns, constraints, indexes, functions, triggers and whether each is enabled, policies, row security, views, enums and all grants. It records rows and ledger entries separately.

The shared CI order comes from CI logs only: 4200 to 4317 were recorded on December 15, and the 53 PR 827 files on December 16. [Run 49758949763](https://github.com/portava/portava.app/actions/runs/49758949763/job/153291356502) at `6417cb3cc` reported 0 pending and 0 drifted, so the checksums recorded for all 53 files match that commit. Who applied them is not established.

## Exact differences

Counts are catalog facts: one column, one grant or one function definition each.

@@DIFF

The full lists are in [evidence/](evidence/).

### Objects both sides act on

| Table | PR 827 | Release |
| --- | --- | --- |
| `rent_buddy_bookings` | 4072, 4074, 4076, 4079 | 4200, 4202, 4207, 4209, 4214, 4222, 4224, 4271, 4315, 4317 and later triggers |
| `rent_buddy_booking_payments` | 4072, 4076, 4079 | 4204, 4207, 4209, 4211, 4232, 4287, 4317, 4344 |
| `payment_transactions` | 4074 | 4344 |
| `profiles` | 4056, 4058, 4067, 4071, 4085, 4087, 4089 | 4205 |
| `blocks` | 4056 | 4202, 4212, 4352, 4355 |
| `rank_events` | 4055 | 4297, 4355 |

No function, policy, enum, index or constraint is defined by both sides. PR 827 replaces nine older functions and release replaces seven; none is the same. Every trigger from both sides is present and enabled in every mixed order. [shared-tables.csv](evidence/shared-tables.csv) lists the files for each kind of object.

### Tables one side changes and the other only uses

A list of shared objects misses these. A trigger or rule from one branch can refuse, or quietly change, a write from the other branch's server. There are @@INDIRECT such tables, listed in [indirect-tables.csv](evidence/indirect-tables.csv) with the files and writes involved. Each was read in both trees.

`rent_buddy_monthly_payouts` matters most. Each server keeps its own note that a payout may already have been sent, and neither reads the other's:

| | Mark | 23 hours counted from |
| --- | --- | --- |
| PR 827, 4082 | `first_dispatch_attempted_at` | that column, which cannot be changed later |
| Release | `failure_code = 'no_answer_recorded'` | nothing |
| Release with Task 2 (`claude/rc-dispute-receipts`, `01b7a9b72`) | the same `failure_code` | `updated_at` |

The limit exists because the provider forgets a request's key after about a day, and a repeat after that can pay twice. Three things go wrong when the servers alternate on one database:

1. PR 827's claim answers `first` for a payout release already asked for days ago, and starts a new 23 hours.
2. The same claim moves `updated_at`, so Task 2's window starts again too.
3. Release reads a payout PR 827 sent without an answer as never sent. It will send it again at any age.

@@CLOCK Proposal F makes either mark set the other and refuses a late repeat from either server. The [clock checks](payout-clock-check.sql) include a three-day-old planned payout imported with only the release marker. Before the insert trigger, 4082 returned `first`. It now returns `dispatch_window_expired`. The checks also require refusal on a future timestamp, both marks for a new claim, and an unchanged timestamp for a timely retry.

On disposable PostgreSQL 16 through 4385 these checks passed inside rolled-back transactions for release-first, PR 827-first and merged filename order, plus a shared CI copy after the rollback rehearsal. Hosted replay runs them before rollback on each mixed order. No proposal was deployed. An original 4082 backfill equal to creation time remains ambiguous. Reconcile those records before switching servers.

## Order dependencies

1. **4383 against 4053, 4059, 4075 and 4076.** Whichever runs last decides four `service_role` privileges: SELECT on `discovery_admin_audit_events`, `recommendations` and `discovery_shadow_serves`, and INSERT on `creator_rule_versions`. @@ORDER
2. **The two 4075 and 4076 pairs.** Their SQL touches different objects, and the results match in either order. Only the planner and the prefix gate object.
3. **Rules that check rows already there.** 4200 refuses to apply while one host has two overlapping active bookings, which PR 827's server allows. 4380 refuses while reviewer credits are repeated. Both stop cleanly, and the verifier counts the rows first.
4. **Column position in `rent_buddy_bookings`.** It differs by order. It matters only to code that inserts without naming columns.

@@BETWEEN

## Operations that cannot be undone by SQL

| File | Effect |
| --- | --- |
| 4053 | Reduces the detail of existing Trail audit rows to an outcome and clears their request keys |
| 4054 | Removes all direct access to `ranking_debug_samples` and deletes its purge flag |
| 4055 | Deletes every `trail_open` row in `rank_events` |
| 4057 | Deletes the tag consent copy flag |
| 4067, 4071 | Dismiss tag and mention notices that lack consent, including old digests |
| 4077, 4082 | Set expiry times on referral rows, and mark every unsent payout as already attempted |
| 4213 | Hides public reviews that are still in their blind period or not approved, and recalculates host ratings |
| 4223 | Drops the policy that let clients read `rent_buddy_requests` |

@@DATA

All 53 PR 827 files are already recorded on shared CI, so their effects there have happened. On any other target, count the affected rows first. The verifier prints those counts.

`post_media` is a related case. Signed-in clients can insert rows directly in the shared base and in a clean release. PR 827's 4047 removes that, which accounts for the missing INSERT grants Codex recorded in [ci-ledger-dec18.md](../ci-ledger-dec18.md). The server writers I found use the service client. Do not grant it back to satisfy the contract check.

## The findings that matter most

@@FINDINGS

## Decisions needed

| | Decision | Choices |
| --- | --- | --- |
| D1 | Who may read raw expired Discovery rows and Trail audit rows, and publish creator rates alone? | Keep PR 827's limits: merge its bounded readers first, then proposal A. Or keep release's access: proposal B. Today's files do neither completely. |
| D2 | How does a merged tree reach a fresh database? | Apply one history and then the other, which works today with no renaming. Or renumber the release 4075 and 4076, but only after every target's ledger shows they were never applied. |
| D3 | Which payment server is the base, and which payout clock? | The evidence supports release's webhook, refund and dispute code as the base, with PR 827's held commission checks, dispute parsing and dispatch claim carried over. The clock must be one or the other: 4082's column, or Task 2's use of `updated_at`. Who settles a payout past 23 hours with no answer is also open. |
| D4 | May trip crew see a route inside a Trail? | PR 827's SQL and owner decision 9 say no. Release's server says yes. |
| D5 | Which store holds the approved tour route? | `rent_buddy_package_itineraries` (PR 827) or `included_stops` (release studio) |
| D6 | Does referral credit need a recorded view, and does a two-person event chat count as having messaged someone? | Each side answers differently |

I have not chosen any of these.

## Forward-only reconciliation

1. Stop if [verify-target.sql](verify-target.sql) prints STOP for anything other than the known D1 grant conflict.
2. Add the 53 PR 827 files to the release tree under their existing names and bytes. Their receipts then match, and shared CI still has exactly 65 pending files. Keep every existing ledger row.
3. Merge the server code under D3 before any server from either branch runs against a database that holds both histories.
4. Settle D1. The chosen proposal needs a new number, taken from the latest migration inventory, and must sort after the latest release migration.
5. Replay `shared-ci` and the order chosen in D2 again with that file included.

| Proposal | What it does | Tested result |
| --- | --- | --- |
| [A](proposals/a-keep-pr827-boundaries.sql) | Removes the four privileges again, and refuses where PR 827's readers are missing | @@PA |
| [B](proposals/b-restore-release-access.sql) | Restores the fifth privilege 4383 misses, and the purge flag switched off | @@PB |
| [C](proposals/c-withheld-notice-outcome.sql) | Makes 4362 report a notice withheld for consent instead of an empty "created" | @@PC |
| [D](proposals/d-erase-mention-author.sql) | Lets account deletion clear a mention author's id and dismisses the notice | @@PD |
| [E](proposals/e-refuse-held-payout.sql) | Refuses to link a payout to a booking under Finance hold, whichever server runs | @@PE |
| [F](proposals/f-one-payout-clock.sql) | Gives a payout one clock for both servers, and refuses a repeat after 23 hours | @@PF |

A and B are alternatives. Each proposal ran twice in a transaction that was rolled back, followed by every behaviour check. C overlaps [PR 838](https://github.com/portava/portava.app/pull/838), which is qualifying 4362, so coordinate the two. F touches the same marks as Task 2's payout change, so decide it together with D3. Both branches' suites also ran with A, C, D, E and F applied: @@SUITESP

`pg-schema-diff` 1.0.10 ran in plan mode only, from each mixed database to a clean release. @@PGSD Its output would remove PR 827's work. Do not run it.

## Checking a target

```bash
psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/migration-crosswalk-dec18/verify-target.sql
```

It opens one read-only transaction with a 60 second limit, prints no row contents and rolls back. The last line is `RESULT | STOP`, `REVIEW` or `OK`. It has run only on disposable databases. @@VERIFY

**Stop, and apply nothing, when:**

- a receipt's checksum differs, is unproven, or names a file in neither tree
- either history is only partly recorded, or the mix is not one of the orders tested here
- the PR 827 removals are recorded and 4383 is still pending. This is D1, and it is the state of shared CI
- one of the five privileges does not match what the receipts imply
- an expected trigger is missing or disabled, or a replaced function has an unexpected body
- a PR 827 feature flag is on while a release-only server is in use
- a disputed payment has no evidence, or bookings carry PR 827 commission terms
- the role running the check cannot see the ledger

Once a reconciliation file exists, generate the verifier again with `make-verifier.mjs`. The current one would report proposal A's result as a mismatch.

## Rollback

Do not roll back by deleting receipts or dropping the other branch's objects.

1. **Before applying:** take a restorable backup, save the verifier output and the current grants, and stop the payment, notification and deletion workers.
2. **If a file fails:** the planner applies each file and its receipt in one transaction, so that file leaves nothing behind. Stop there. Earlier files stay applied and recorded.
3. **If a fault shows up after applying:** prefer a new forward file. Switching a feature off is safer than removing its tables.
4. **If the data is wrong:** restore the backup. The operations listed above have no SQL reversal.

@@ROLLBACK

## What is not established

- The live state of any shared target. Grants, triggers, function bodies and row counts there must be read with the verifier by someone with access.
- Who applied the 53 files to shared CI, and whether servers from both branches run against one database.
- Behaviour with real data. The rows here are synthetic and few.
- Two shared files could not run here: 3982 needs the `vector` extension and 2970 needs rows the base lacks.
- Merge results for the 233 server and app files both sides changed. Statements about a merge come from reading both versions.
- Mobile screens and devices. Nothing here was tested on a phone.

## Run it again

One command repeats everything: all six orders on PostgreSQL 16 and 17, the target verifier, the proposals, the rollback rehearsal and both branches' database suites.

```bash
gh workflow run migration-crosswalk.yml --repo portava/portava.app --ref <branch>
```

`<branch>` must hold this directory and the final set of migrations. Pushes to the release candidate that change migrations, rollback scripts, this directory or the replay workflow run the six orders and comparisons on PostgreSQL 16 and 17. The full suite matrix requires manual dispatch. New release files enter the replay automatically. If PR 827 moves, change `PR827_SHA` in both workflow files.

A rerun on a changed set is meant to fail the first time, because the committed evidence is the record:

1. Read every `::error::` line. Each is a result that is new or gone, a file nobody recorded, or work that did not run.
2. If the change is right, copy the CSV files and `verify-target.sql` from the `crosswalk-summary-pg16` artifact over the committed ones.
3. Run the command again. It must pass, because the first run tested the old verifier.

The replay rejects an unknown, drifted or unproven receipt for the two input trees. The six controlled changes must produce their specific stop reasons and the original verdict must return after undo. Expected findings about the mixed permissions and payout fixture remain visible.

A suite job fails when a suite file is missing or reports nothing, when a test is skipped, when the runner stops without naming a failure, and on any failure not in [known-suite-failures.csv](known-suite-failures.csv). An entry there that no longer fails is an error too. Nothing in that list is waived. Each entry names the finding or decision that explains it.

Earlier versions of these jobs could pass with failed suites inside. [Run 50263372673](https://github.com/portava/portava.app/actions/runs/50263372673) is an example: two of its green jobs hold five failed tests each.

The [replay workflow](../../../.github/workflows/migration-crosswalk.yml) and the [suites workflow](../../../.github/workflows/migration-crosswalk-suites.yml) use no secrets, and the scripts refuse any database that is not on the same machine.

| File | Purpose |
| --- | --- |
| `replay.mjs`, `run-arm.sh` | Replay one order and record what each file did |
| `catalog.sql`, `fixture.sql`, `scenarios.sql` | Fingerprint, synthetic rows and behaviour checks |
| `compare.mjs`, `plan-merged-tree.mjs` | Three-way comparison, and the planner's answer for a merged tree |
| `run-suites.sh`, `check-suites.mjs`, `compare-suites.mjs` | Run both branches' own database suites on replayed databases, and judge them |
| `make-verifier.mjs`, `verify-target.sql` | Generate the target check. CI fails if the committed copy is stale |
| `rehearse-rollback.mjs` | Run the repository's rollback files on a disposable replay |

@@RUNS
