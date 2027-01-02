# Retention upgrade R1 to R3: implementation and qualification

The one record of this upgrade. It covers a shared allowance for the pushes Rumazi chooses to send (R1), returns on day 7 and day 28 that come with a completed task (R2), and one inactive trial of that allowance (R3). It replaces nothing that exists and supersedes pull request 868, whose selector, tests and migration 4044 are not used.

**Nothing is active.** No production schema, deployment, flag or person was touched. The migrations are [on the CI database](#on-the-ci-database) and nowhere else, the switch is off, and no policy, trial or assignment is seeded.

## Revisions

| | |
| --- | --- |
| Base | `d8df80e3c1f24f57eb0d403cf2258157587cf0d4`, the head of `claude/rumazi-launch-facelift` (pull request 866) |
| Branch | `claude/rumazi-retention-allowance-20270102` |
| Final revision | The head of that branch. The pull request names it |
| Migrations | 4508 and 4509, both new and outside every [approved file list](migration-crosswalk-dec18/jan02-retention-unqualified.json) |

## Status

| | Implemented | Verified here | Not verified |
| --- | --- | --- | --- |
| R1 | Yes, off | Code, and the real router, direct sender and retry worker on PostgreSQL 16.15 and 17.11 | PostgREST in front of the functions, a real push provider, a phone, production |
| R2 | Yes, read only | Code, and the report on PostgreSQL 16.15 and 17.11 with made-up people | The same on hosted data: its run time, and how complete the sources are there |
| R3 | Yes, inactive | Assignment, both arms, both stops, restart, withdrawal and rollback on PostgreSQL | Any result. There is no baseline, sample size or approval |

## R1. One shared allowance

### What was there

Delivery had one owner already, and it stays the owner: `NotificationRouter`, `sendPushWithRetry`, the push retry worker, and `notification_delivery_attempts` as the record. Every producer had its own cap, and no producer saw the others. Three limits looked shared and were not: the Attention Engine counts only recommendation and discovery notices per hour, the trip budget lives in the memory of one process, and the compass daily limit counts a type that nobody sends.

### What was added

- [notificationAllowance.ts](../../artifacts/api-server/src/lib/notificationAllowance.ts) holds the closed list of what is discretionary. A producer's priority is not read. A kind that nobody has classified goes out as before and is logged, and a test fails until it is classified.
- [4508](../../artifacts/api-server/src/migrations/4508_notification_shared_allowance.sql) decides and charges under the lock that the guarded notification insert already takes for the same person.
- The three delivery paths ask it last, directly before the provider. Stamp milestones, which have a sender of their own, do the same.

| Discretionary producer | Its own cap, unchanged |
| --- | --- |
| Compass personal notices (`compass.notice.*`) | 2 a day, 4 hours apart |
| Compass Sense nudges, except the three about a plan or commitment of the person | 3 or 6 a day by setting |
| The same signals in a Compass Live session | 12 a session |
| Trip and event review questions | once a trip; none for events |
| Availability nudge | once a person, trip and day |
| Stamps, milestones, badges | none |
| Digests | once a day and category, in the app only today |

**One unit** is one notification to one person, with all phones, channels and retries. Expo push is the only external channel that works. Email and SMS are stubs. If they are connected, a copy shares the key and so the unit.

| Event | What happens to the unit |
| --- | --- |
| Reserve | Taken before the provider is asked, atomically for the person |
| Accepted | Kept |
| No answer, or an unclear one | Kept, and the push gets no second send |
| Confirmed non-delivery, cancelled, expired | Given back once |
| Server dies after the reservation | Kept until it leaves its window. It is never freed early, because the provider may have been asked |
| Decision cannot be read | The push waits in the existing retry queue and asks again there. Its notice, if it has one, is in the app already |
| Policy change, deployment, off and on again | Nothing is reset. Units count under every later policy |

Windows are elapsed hours on the database clock, so no time zone or calendar day moves them. They are configuration, one to four per policy, and **no number has been chosen**.

The modes are `observe` (records, limits nobody), `all`, and `trial`. Any other configuration holds back discretionary pushes only, with the reason `allowance_misconfigured`. Off means that no call is made.

### Limits of the design

- A push sent while the switch is off is not charged. Run `observe` for at least the longest window before limiting anybody.
- If a server cannot read the switch, the database function decides. If that gives no answer either, a server that saw the switch off in the last five minutes sends as before, and any other lets the push wait.
- Two discretionary pushes have no notice in the app: the review question sent when an event is completed, and the stamp milestone. When the allowance holds one of them back, nothing of it reaches the person.

## R2. Returns with a completed task

[4509](../../artifacts/api-server/src/migrations/4509_retention_task_report.sql) counts, and [retentionTaskReport.ts](../../artifacts/api-server/src/lib/retentionTaskReport.ts) publishes, as the section `retention-tasks/v1` of the existing ranking dashboard: `GET /api/admin/ranking/retention`, administrators only, counts without people. `returning_user_recovery_rate` and every other metric keep their names and meaning.

| Definition | |
| --- | --- |
| Cohort | Everybody assigned in a trial, each from their own assignment. Or `snapshot`: everybody who could be assigned, from one chosen moment, to measure a baseline |
| Windows | D7 `[168 h, 192 h)`, D28 `[672 h, 696 h)`, elapsed UTC |
| Mature | 48 hours after the window ends. A task, or a host's mark at an event, recorded later changes nothing, and a late task is counted as late. Some corrections do change a closed result: see below |
| Denominator | All mature people, including those who opened nothing |
| Qualified return | A completed task and a visit in the same window, once per person and horizon |

| Task | Owner and stable ID | Who did it, and when | Evidence | Taken back by |
| --- | --- | --- | --- | --- |
| Event | `event_attendee_states`, event | The participant's check-in, or the host's confirmation at the event's start | `self_reported`, `confirmed_by_host` | A no-show that the host did not correct, a cancelled or postponed event, a new date |
| Trip meeting point | `plan_checkins` with `plan_attendance_events`, trip | The participant's first successful check-in of that trip | `location_checked` | Another status set by the host, a deleted trip |
| Hidden gem | `hidden_gem_visits`, gem per person | The visitor, `visited_at` | `location_checked` | A suspicious mark, a deleted gem |
| Rent a Buddy | `traveler_confirmed_booking_services`, booking | The traveler's own confirmation | `confirmed_by_traveler` | A status other than completed |

`location_checked` means that a phone was near. It is never called attendance. Saves, joins, RSVPs, plan items marked done, navigation and map views count as no task. Neither does a booking completed by a timeout, a settlement or an administrator.

**A host's confirmation, a push or a job of the server proves no return.** The visit has to come from the person: an action on a recommendation, a card that was on the screen, a page served to them, or a press for a task.

**Missing evidence is not a no.** Every mature person is in exactly one group: `qualified`, `task_without_visit`, `unmeasured`, `attendance_unreported`, `active_without_task` or `no_activity`. The report gives the rate and the lowest and highest value that the open groups allow.

**A closed result can still change** when a host gives a trip check-in another status, a gem visit is marked suspicious, a booking is no longer completed, a no-show mark is taken off on appeal, an event is called off, moved or deleted, a trip is deleted, or an RSVP is withdrawn or changed (it decides whether missing attendance is an open result). The report follows these corrections whenever they are made, and says so.

Known gaps, sent with every report: app openings are not recorded anywhere, so a person who used only parts of the app without recommendations counts as `no_activity`. Deleted records are gone. Roam check-ins are left out, because their receipts have no reader for this purpose.

Three existing routes changed for this, only in what they write to the activity log of the event. `DELETE /events/:id` writes the same `cancelled` entry as the cancel route. Archiving, by its own route or by `PATCH`, now records what the event was before. Without that, an event that was called off and then archived looks the same as one that took place. Events archived earlier count as held unless their log says that they were cancelled or removed, or archived before they began.

### Results with made-up people

[retentionTaskReport.db.test.ts](../../artifacts/api-server/src/test/db/retentionTaskReport.db.test.ts) has 28 cases. They cover the edges of both windows, four time zones, late and corrected records, events archived before and after they took place, one task recorded several times, shared tasks, a host's confirmation without a visit, missing evidence, a day without any visit record, withdrawn and deleted people, people who never opened anything, and an earlier reading date in the middle of a trial. These show that the counting is right. They say nothing about real retention.

With 50,000 assigned people, 60,000 accounts, 3 million recommendation rows and 2,000 events, a local trial report took 1.3 seconds and a snapshot 1.5 seconds. It depends on current table statistics: right after a large import without `ANALYZE`, a report about 3,000 people took 30 seconds. The function carries a limit of 60 seconds, which PostgREST applies to the call.

## R3. One inactive trial

The [protocol](../retention/allowance-trial-protocol.md) is `allowance-trial/v1`. Assignment is per person, random, stored once and protected by a trigger. Control and treatment pass the same point of the sending path and are recorded alike. Assigned, attempted exposure and delivery status are three separate numbers.

Nothing existing could carry it. The Discovery cohort is a feature gate that draws nobody. The Rent a Buddy pilot tables belong to that pilot and have no versions, exposure or stop.

**Stop.** `notification_allowance_trial_stop` or the switch. The database reads both at every decision, so they work at once on all servers. Afterwards treatment gets every push it had before, no exposure is recorded, waiting retries still go out, and assignments stay.

**The comparison is withheld** until enrolment is closed and every participant is mature. It is also withheld when the arms miss the intended share (p < 0.001), when the trial names another metric version, when removals or open results differ between them, or when nothing was measured. If the trial was off for any time before the last window ended, the numbers are marked `exploratory_only`.

**Going back.** The [rollback scripts](../../db/rollback) of 4509 and then 4508 restore the previous schema. 4508 refuses while the switch is on, or when a started trial, a recorded objection or an audit entry would be lost.

## Configuration as installed

| Setting | Value |
| --- | --- |
| `notification_shared_allowance_enabled` | `false`, metadata empty |
| Policies, trials, assignments | none |
| Beta release policy | The switch stays off in every profile (`scripts/src/beta-flag-policy.json`) |
| New environment variables | none |
| Retention of units | 30 days, removed by the existing hourly maintenance |

## Verification

Except for the section on the CI database, everything below ran on one machine on January 2, 2027, with made-up data. Nothing ran against production, a real push provider or a phone.

### Code

| Check | Result |
| --- | --- |
| `pnpm run typecheck`, `typecheck:tests`, `build`, ESLint on the touched files | No errors |
| Every registered unit test of the server | 56,902 of 56,902 pass |
| 60 of the server's `check:*` commands, the census checks among them | Pass |
| Twelve test scripts of the `scripts` package, among them the beta release policy | 552 of 552 pass |
| Migration crosswalk (`node --test`) and release inventory (`unittest`) | 110 of 110 and 17 of 17 pass |

### Database

PostgreSQL 16.15 with the whole migration chain, and 17.11 with the same chain and with the shared history.

| Check | Result |
| --- | --- |
| `notificationAllowance.db.test.ts` and `retentionTaskReport.db.test.ts`, final SQL, both versions | 65 and 28 cases pass |
| Receipts, rollback order, deletion fates, client access, hosted structure, target catalog, final SQL, both versions | 388 of 388 pass |
| `accountDeletionInterruption.db.test.ts`, final SQL, 16.15 | 246 of 246 pass |
| All other database suites, 16.15 | See below |
| Shared-history replay, final SQL, 17.11 | 317 files applied. The verifier stops only on the receipts of 4508 and 4509, as it should: they are in no approved list. [Digests](../../artifacts/api-server/docs/ci-catalog-proof.md) |

The remaining database suites ran once, before the last corrections to the two migrations. Those corrections changed only functions that these two files create. Of 508 suites in the three ordinary shards, 485 passed. 21 need PostgREST and are blocked. One needs a fixed database name and passed in the separate run for such suites: 2,275 tests in 109 files, of which two failed. Both asked for a written reason for the new deletion trigger and for three new columns. The reasons are added, and that suite is the third row above. The last one, `tripDecisions.db.test.ts`, has a case that needs a machine in UTC, as in CI. This machine is in New York, where the case fails on the untouched base too. With `TZ=UTC` all 73 cases pass on the base and here.

The new cases were also run against the earlier version of the SQL that they correct, and fail there.

### On the CI database

On January 2, 2027 the owner approved 4508 and 4509 for `portava-ci`, the database that CI uses. Production was not part of that approval.

| Step | Result |
| --- | --- |
| State before | 1,233 receipts, the newest 4501. Nothing of the two files. No other session at work and no CI run on the database |
| Backup | Every row of the 32 application tables that had any, 2,332 in all. Restored to a local copy and equal there. The PostGIS reference table was only compared. Accounts in `auth` were neither backed up nor changed |
| Both files | Each ran in one transaction. It compared the bytes with the committed file, installed it, tried it as the server and as a stranger, took it back with its own rollback script, found the schema and every row in `public` as before, and only then installed it for good |
| State after | 1,235 receipts with the checksums of the committed files. The switch is off. No policy, trial, assignment, objection or unit. All rows from before are unchanged |

They were applied by hand, as the additions of December 29 and 31 were. The release hold of the ordinary migration runner is unchanged, and no other database may be changed on the strength of this. The two files must stay as they are: a correction is a new migration.

### Reviews

Three reviews by separate Claude agents read the change. Another agent then tried to refute each finding, and every confirmed one is corrected. No person has reviewed it yet. The last one found two ways in which an operator's own steps could get in the way of other people: a list of withdrawals in one transaction could cancel the deletion of an account, and a withdrawal left open could hold up a safety notice. The database now refuses the first and ends the second.

### Not run, and what it needs

| Not run | Needs |
| --- | --- |
| 21 database suites over HTTP, and the new functions behind PostgREST | The PostgREST 16.8 binary (`TRIPS_LOCAL_POSTGREST`, `AUDIENCE_LAB_POSTGREST`) |
| `check:search-path-hazard`, `write-path-hazard`, `media-urls-external-only`, `backfill-0200`, `migration-ledger` | A hosted Supabase project and its key. Five others that need one passed in CI at `d83e2c24e2`: `authorization-contract`, `missing-live-columns`, `rank-events-surfaces`, `write-path-columns`, `media-objects` |
| `check:layover-stored-replay` | An export of stored decisions |
| `check-db-triggers`, `check-engagement-indexes`, `saved-places-truncate-guard` in `scripts` | The database host `helium`. They fail the same way on the base |
| Delivery to phones, receipts from the real provider | Expo credentials and devices |
| Production: schema, flags, run time and completeness of the sources | Access and authorization |

## Before activation

Each of these is missing today. None is a matter of code.

1. **Migrations.** For production, 4508 and 4509 need their own approved order, a backup and an authorized run. Deploying the server first is safe: without the functions it behaves as before.
2. **Numbers.** Windows and limits, after `observe` has run for at least the longest window.
3. **Baseline.** D7 of task-qualified returns, measured with the snapshot on hosted data. From it the smallest useful difference, the number of people, and `target_assigned`.
4. **Approval** of the trial. Its reference is stored with the trial, which cannot start without one.
5. **Legal basis, information and objection.** The code has no consent for product trials. The owner has to confirm the objection record: the person and the date, kept so that nobody who objected is drawn again. An earlier ruling asks that a withdrawn assignment leaves nothing that stands for the person.
6. **Retention period** of assignments and objections after the last reading.
7. **Guardrails.** The acceptable share of open results, complaints and unavailable decisions.
8. **Checks that need other access.** The PostgREST suites, a real provider and phones, and the report's run time on hosted data.

## For the next merge

- The local line `codex/rumazi-joined-357-20270101` is ahead of this base. Expect conflicts in the API test list, `docs/migrations.md`, the census acknowledgements and the release inventory. Its privacy branch adds another `unqualified-inventory.mjs` for 4506 and 4507. Join the two lists.
- Its new producer `buddyDecisionNotice.ts` sends kinds that are on the list here as essential.
- The reference catalog was made with both files. After a merge, make it again.
