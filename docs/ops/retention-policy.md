# Retention policy — orphaned storage objects and orphaned rows

**Status: in force from 2026-08-14. Window: 90 days. Window end: 2026-11-12.**

Ruled by the owner, 2026-08-14, as the operator default. This closes two items
that were both explicitly held open pending exactly this number:

- `docs/media/staging-boundary-decisions.md` D5=B — *"quarantine first, sweep
  after a defined window"* — which recorded that *"quarantine needs a window
  length"* and that **one window defined once should cover both populations**.
- `docs/fact-layer-20260810/DECISIONS.md` — *"`content_stamps` reaper — held
  pending an explicit retention window. **[OWNER]**"*

## The rule, in one paragraph

No job in this repository looks for orphaned objects or rows and deletes them.
A job that cleans up after one known upload is something else: a note, a row or
the folder of that upload says that it was never finished. Among these are the
parts of a large chat upload (`lib/messageMediaPartsSweep.ts`) and the copies for
a forwarded message that was given up (`lib/telegraphForwardMediaSweep.ts`), both
always on; abandoned postcard uploads (`services/media/PendingUploadSweep.ts`),
behind a switch; and
[voice recordings that were never sent](#voice-recordings-that-were-never-sent),
switched off.
Orphaned storage objects are **quarantined**, not deleted, and remain restorable
for at least 90 days. Orphaned rows are **snapshotted** and are not deleted at
all. At window end, deletion is a **scheduled decision taken by a person**, made
against evidence that the window produced. For the two populations below it is
never an automatic job, and there is deliberately no code path in this repo that
would make it one.

---

## Populations

Both were **re-measured on 2026-08-14** rather than carried forward. Both had
moved. That is the argument for re-measuring, not a footnote to it.

### A. Storage orphans — 34 objects, 26.8 MB

Objects in `post-media` / `profile-media` that **no column in the discovered
reference set names**. Measured by `pnpm run audit:unreferenced-objects`
(read-only; it walks the bucket and joins outward to every referencing column
discovered from `information_schema` at run time).

| | |
|---|---|
| unreferenced objects | **34** |
| total size | 26.8 MB (25.5 MiB) |
| oldest | 2026-06-20 |
| referenced objects | 26 |

**The packet said 28. It is 34.** Six more since 2026-08-12. The figure is not
static and must be re-derived before any action, which is why the quarantine
tool re-runs the census itself rather than accepting a list.

This count is a **LOWER BOUND**. The census matches generously — an object counts
as referenced if any column value equals, ends with, or contains its key —
because a false "referenced" merely keeps an object alive, while a false
"unreferenced" is what deletes a real user's photo. The asymmetry is the design.

**Nothing in the data distinguishes an abandoned upload from a real photo whose
reference was lost to a bug.** That distinction does not exist, and it is
precisely why the ruled disposition is quarantine-then-sweep rather than sweep.

### B. Orphaned rows — 353 captured, 140,619 censused

Four tables reference `posts` polymorphically (a type column plus a loosely typed
id column) with **no foreign key**, so a post deletion cascades nothing and warns
nothing. Measured by `pnpm run snapshot:orphan-rows`.

| table | type filter | orphans | rows captured? |
|---|---|---:|---|
| `content_stamps` | `entity_type='post'` | **254** | ✅ full rows |
| `compass_recommendation_scores` | `item_type='post'` | **99** | ✅ full rows |
| `trip_plan_items` | `source_type='post'` | **0** | ✅ (none to capture) |
| `rank_events` | `content_type='post'` | 86,476 | censused only |
| `rank_events` | `content_type IS NULL` | 53,790 | censused only |
| | **total** | **140,619** | **353 captured** |

#### The 18.7k figure means something different from what it looks like

The brief for this work described *"the ~18.7k `content_stamps` orphan rows"*.
**`content_stamps` orphans are 254.** The 18,756 in `docs/migrations.md` is the
**four-table total at 2026-08-10 backup time**, and it is dominated by
`rank_events` (18,404 of it). The two numbers describe different things and it
is easy to carry one forward as the other.

The live totals also differ sharply from that backup, because they answer a
different question. The backup counted rows dangling **because of the 21 posts
deleted on 2026-08-10**. The table above counts rows pointing at **any** post id
that does not currently resolve — a superset that includes ordinary lifecycle
deletions across the table's whole history. Neither number is wrong; they are not
comparable, and this file states which one it is reporting.

#### The type column is load-bearing

Counting without filtering on the type column counts every row that legitimately
points at a place, an event, a buddy or a trip:

| table | unfiltered | filtered to `post` |
|---|---:|---:|
| `rank_events` | 192,994 | 86,476 |
| `compass_recommendation_scores` | 10,863 | 99 |

`docs/migrations.md` records this exact mistake being made and corrected once
already — *"a measurement artifact of the query that produced it."* Every query
in `snapshotOrphanRows.ts` states its filter, and the artifact records the full
type distribution alongside each count so a reader can see what was excluded
rather than trust that something was.

#### Why `rank_events` is censused and not captured

`docs/algorithm/rank-events-signal-gaps.md` rules it **deliberately untouched**.
A snapshot exists to make a deletion reversible; there is no deletion to reverse.
Capturing it would put ~140,000 full rows — on the order of a hundred megabytes —
into git to guard against something that is ruled out. It is censused so the
number is on the record and drift stays visible.

**If `rank_events` is ever brought into deletion scope, `captureRows` flips to
`true` in the same change that proposes it — never afterwards.**

---

## The deterministic-restoration precondition

**No deletion of any row in population B may be executed unless a snapshot
artifact exists that can restore it exactly, and that restoration has been
demonstrated — not assumed — on a non-production project first.**

Concretely, all four must hold at the moment of any deletion decision:

1. `docs/ops/artifacts/orphan-rows-snapshot.json` exists and covers the rows in
   question with `rowsCaptured: true`.
2. The snapshot holds **complete rows** (`to_jsonb`), not ids. An id list is not
   a restore source: it cannot recreate a row, and by the time anyone needs it
   the row is gone. `snapshotOrphanRows.ts` refuses to write a partial capture —
   if `count()` and the captured array disagree it exits 1 rather than emit a
   file that looks like a restore source and is not.
3. The snapshot is **re-taken immediately before** the deletion. The one on disk
   is evidence about the day it was written; both populations have already been
   observed moving.
4. A restore has been **performed and verified** on the CI project from that
   artifact.

A population marked `rowsCaptured: false` fails precondition 1 by construction,
which is the mechanism by which `rank_events` cannot be deleted by this process
even if someone forgets that it is out of scope.

## Storage quarantine (D5=B)

Quarantine **moves** an orphan within its bucket to
`_quarantine/<YYYY-MM-DD>/<original-key>` and records the mapping in a manifest.
It does not delete. Restoration is moving the object back to the key the manifest
records, which is why the manifest is the artifact that matters and not the
object listing.

- **TTL ≥ the window.** Quarantined objects are retained at least 90 days from
  the date in their prefix. The date is *in the key*, so an object's eligibility
  is legible from its name and does not depend on a database the sweeper might
  not be able to reach.
- **Eligibility is computed, not asserted.** `quarantine:sweep-check` derives each
  object's age from the date in its own key and reports `ELIGIBLE` or `held`. An
  object under the quarantine prefix with no date stamp is reported as
  not-eligible and flagged, because something other than this tooling put it
  there and that is worth knowing before touching it.
- **ELIGIBLE MEANS "THE WINDOW HAS PASSED", NOT "DELETE IT".** There is no sweeper
  that deletes. No cron entry, no workflow trigger, no `--apply` flag anywhere in
  this tooling. Deletion at window end is a decision taken by a person against the
  agenda below, and making it executable was deliberately left undone.

## Tables created under this window

### `discovery_shadow_serves` — P1 Stage 2, operator ruling D7=A

Created by migration `2092_discovery_shadow_serves.sql`. Holds one row per
shadow-mode discovery serve: what legacy served, what PDE would have served, the
serve point, and both timings. It exists so the two engines can be compared on
the traffic users actually receive.

It is named here because the ruling that created it — D7=A — was made **on the
strength of this window**: the argument for a separate table rather than
`rank_events` was append-only-by-construction *plus 90-day retention cover*. A
retention rule that is assumed rather than written down is not cover.

| | |
|---|---|
| retention | **90 days**, the window in force from 2026-08-14 |
| reaper | **none.** No cron, no TTL, no `DELETE` in any code path |
| mutability | `UPDATE` blocked by trigger. `DELETE` reachable **only** via the `auth.users` cascade |
| client surface | none. No route reads or writes it; `anon` and `authenticated` hold no privilege on it |
| population today | **0 rows.** `DISCOVERY_ENGINE_MODE` resolves to `legacy`, so nothing writes here yet |

The same rule as everything else on this page applies to it: at window end,
deletion is a scheduled decision taken by a person against the evidence the
window produced, and there is deliberately no code path in this repository that
would make it automatic.

**Why `DELETE` is not blocked when `UPDATE` is.** The trigger would otherwise
make account deletion fail — the `ON DELETE CASCADE` from `auth.users` would hit
this table and abort the transaction. An observability table must not be able to
hold a user's deletion request hostage. What D7=A was protecting against is a row
that says something different later than it said when written, and that is fully
blocked.

## At window end — 2026-11-12

This is a **decision**, taken by a person, on this agenda:

1. Re-run both censuses. Do not act on the numbers in this file; they are dated
   evidence, and both populations have already moved once.
2. For storage: has anything in quarantine been missed by a user? A quarantined
   object that a real surface needed produces a visible failure, and 90 days is
   long enough for that to have surfaced. If nothing surfaced, that is evidence —
   it is not proof, and the difference should be stated when the decision is
   recorded.
3. For rows: decide per population, not in aggregate. `content_stamps` (254,
   provenance fully established as backfill artifacts) and `rank_events` (86k+,
   ruled untouched) are not the same question and must not be answered together.
4. Verify the deterministic-restoration precondition **at that moment**, not by
   reference to this document.
5. Record the decision and its evidence next to this file.

**Nothing happens automatically on 2026-11-12.** The date is when a question
becomes answerable, not when an action fires.

## Tools

| command | what it does | database writes? |
|---|---|---|
| `pnpm run audit:unreferenced-objects` | storage orphan census | none |
| `pnpm run snapshot:orphan-rows` | row census + capture → artifact | none (writes one local file) |
| `pnpm run quarantine:plan` | re-runs the census, emits the move list + manifest | none (writes one local file) |
| `pnpm run quarantine:sweep-check` | reports which quarantined objects are past the window | none |

**None of these four can move, delete, or modify anything.** There is no
`--apply` flag on any of them, by design.

That is not caution for its own sake. This repository has exactly two sanctioned
doors to a live project: the **strict** guard (sanctioned CI project only,
refuses production unconditionally) and the **read-only audit** door
(production, reads only, opened by typing
`PORTAVA_PROD_READ_ONLY_AUDIT='read-only-audit-against-production'` — a sentence,
not a flag). Moving 34 real user objects in production is not a reason to invent
a third door.

So the tooling produces the **plan**, and executing it against production is a
separate owner-authorized step taken against that concrete artifact — the same
shape as the 2089 policy apply. The plan is what gets reviewed; the move is
mechanical once approved.

### Current state

**The quarantine has NOT been executed.** `docs/ops/artifacts/storage-quarantine-plan.json`
holds the reviewed plan for the 34 objects; no object has moved. The snapshot
artifact for population B **has** been taken and is committed.

---

## Discovery serve log (`public.recommendations`) — 30-day TESTING retention

**A separate rule from everything above, scoped to one table and to testing.**
The owner decided it on 2026-09-30, when approving migration
`3376_discovery_recommendations_per_request.sql` for the testing database
(Supabase `ajrurzioarfkagpuxfnb`, called "production" elsewhere in this repo)
with `discovery_serve_log_enabled` ON. The record is in
`docs/architecture/census-discovery.md` §120. In the owner's words:

> Implement and schedule cleanup using the appropriate record timestamp. […]
> Deliver logging and cleanup together rather than leaving records to accumulate
> indefinitely or disabling the feature. […] This decision covers recommendation
> logs in testing only. It does not set retention for financial records or other
> data.

It does **not** change the rule in the first half of this page. Orphaned objects
and orphaned rows are still never deleted automatically. This rule automates
deletion for `public.recommendations` rows only, because the owner decided so for
that table.

| | |
|---|---|
| table | `public.recommendations`: one row per served Discovery request, signed-in or anonymous (3376, 3491) |
| retention | **30 days**, a **testing** retention period. It is not a policy for any other data |
| where the value lives | `feature_flags` row `discovery_serve_log_retention_enabled`, `metadata.keep_days = 30`, labelled `"retention_scope": "testing"` (seeded by `3501_discovery_recommendations_retention.sql`). The owner changes the period by changing that number; no deploy is needed |
| clock | `created_at`, which the database assigns. No writer can set or move it. `served_at` is a value the API supplies |
| expired when | `created_at < now() - keep_days`. A row exactly 30 days old is kept |
| reaper | `lib/discoveryServeLogRetentionScheduler.ts`, an API scheduler (pg_cron is not installed there). It runs hourly and calls `purge_expired_discovery_recommendations(1000)` up to 25 times per tick. The purge is SECURITY DEFINER; only `service_role` may execute it |
| health | `GET /api/healthz/schedulers`, job `discoveryServeLogRetention`, and `job_health`. The job reads **failing** (HTTP 503) when a purge errors, when the flag is off or unreadable, or when the answer is malformed |
| what it never touches | `rank_events` (including its `serveId`, outcomes and receipts), `creator_attributions`, `creator_earning_entries` and every other table. No foreign key references `public.recommendations`, and the purge refuses to run if one appears |
| readers past the horizon | `report:discovery-trace-coverage` and `report:discovery-outcomes` mark per-request figures **unobserved** for a window that starts before the horizon. They do not report those figures as short |

**Before a real production launch** this table needs its own retention decision.
3376's "exact retention must be decided with privacy/legal review" still applies
there. The 30 days above was decided for testing and must not be carried over to
production by default.

---

## Voice recordings that were never sent

**Switched off. Only the owner of the app switches it on.**

The app uploads a recording first and then sends the voice message. When the
second step fails, the file stays in `post-media` under `<person>/voice/`, and
nothing names it: an orphan like those in population A.

**Why this one may be deleted by a job, and the others may not.** Nothing in the
data tells an abandoned upload from a photo whose reference was lost by a mistake.
That is the reason for the rule above. For these recordings something does tell
it: the server writes a note *before* it stores the file, and drops the note when
the message is stored. A note that is still there says that the recording may
never have been sent, and then the places that can name it are asked as well. A
recording without a note, such as every older one, is not touched and stays with
the quarantine plan.

| | |
|---|---|
| what it would remove | a noted recording that is two days old by three clocks (database, server, storage), and that nothing names: no message, also no deleted one, no earlier text of a message, no table of reports, appeals or moderation, and no table where the app saves a file of a person (posts, stories, highlights, memories, reviews, profiles, covers, drafts of events and others). The function `voice_upload_unsent` in the proposal has the full list, and says what is not asked. It is asked for each file right before that file is removed |
| a late send | as soon as the table is there, a recording can be sent for one day after its upload. After that the app uploads it again, for the same message. So no voice message can come to name a file that is old enough to be removed. An app from before this does so at the second press of Send at the latest, but not with a recording that it kept after a try whose answer was lost, or that was refused while the voice window was closed: the person has to record that one once more |
| in doubt | whatever cannot be read, dated or removed for certain stays, is tried again, and is a failure at `GET /api/healthz/schedulers`, job `voiceUploadSweep` |
| the note | path, person and time, for the server alone. It goes after the file, so while the switch is off it stays. It is not tied to the account, because the deletion of an account does not find these files |
| switch | `voice_upload_cleanup_enabled`, created OFF. Switched off again, it also stops a pass that is running, except for the one file that is on its way out. It comes with the table in `artifacts/api-server/src/test/db/proposals/voice_upload_notes.sql`, a proposal that has no number and is applied nowhere |
| code | `services/telegraph/voiceUploadNotes.ts`, once an hour through `lib/voiceUploadSweep.ts`, at most 100 files or five minutes at a time |
| the census above | counts a noted recording as referenced, because the note names it. So the quarantine plan never lists one |
| not covered | photos and videos in chats. `docs/BUILD-BACKLOG.md` says what is missing for them |

---

## Crash reports of the app (Sentry)

**Approved by the owner on 2026-12-27: 30 days, app code only. Not yet confirmed
in the Sentry account.**

The 30 days are a setting of the Sentry account. No code in this repository sets,
reads or checks them. Until the owner has looked at the account, treat the period
as unknown.

| | |
|---|---|
| what is sent | crashes and errors of the app's JavaScript, in a release build that has an allowed Sentry address (`travel-buddy-standalone/app/_layout.tsx`). Two handled errors are sent too: a failed profile check at sign-in, and a gem page that did not load |
| what is not | native crashes and native activity (`src/lib/jsOnlySentry.ts`), performance samples, tracing headers, screenshots, message texts, addresses, the account id (`src/lib/crashInputPrivacy.ts`). `nativeCrashPrivacy.component.test.ts` tests this against the installed SDK |
| retention | **30 days**, to be set and checked in the Sentry account by the owner. The period can depend on the Sentry plan |
| to check in the account | the event retention of the project; that IP addresses are not stored; that server-side data scrubbing is on; who has access |
| checked on, by | not yet checked |
| not covered | the API server writes a second copy of a crash to its own log, with the account id (`artifacts/api-server/src/routes/crashReport.ts`). The host of the server decides how long that log is kept. The API server also has its own Sentry set-up, with performance samples. This decision changes neither |
