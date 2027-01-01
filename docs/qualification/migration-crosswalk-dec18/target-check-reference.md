# Target checks through 4496

The [151-file candidate](dec29-through-4496.md) is under a release hold. Run both read-only checks together when a target review is authorized. The [catalog comparison](verify-target-catalog.sql) covers 3,441 facts across 589 objects. It normalizes the PostgreSQL 17 MAINTAIN privilege for compatibility with PostgreSQL 16. The [receipt check](verify-target.sql) separately verifies the effective service permissions on stamp styles when 4465 is proven, including MAINTAIN on PostgreSQL 17.

On January 1, 2027, both checks were made again from the committed migrations through 4505. The catalog comparison covers 3,520 facts across 609 objects, with the map tiles of 4466 among them. The receipt check knows the [162 files of the local rehearsal](jan01-local-4505.md). Both came out the same on PostgreSQL 16.15 and 17.11. Knowing a file is no approval: 4466 and 4505 are on no approved list. Where the objects of 4466 exist without its receipt, the receipt check stops with `78 of 79 proven, 1 pending` and `not a recognised state`. The catalog comparison looks at the objects and not at the receipts, so it does not notice that.

The synthetic fixtures leave two review items. Check service access to ranking debug samples and whether any samples still identify a viewer. The fixture counts do not describe any hosted database. Keep 4383 withheld.

## Historical example through 4475

The December 28 replay through 4475 matched 2,868 facts across 475 objects on PostgreSQL 16.15 and 17.11. The synthetic merged fixture returned zero stops and two reviews. The second review records one ranking debug sample that still names a viewer. Check both conditions against each target. The file list approval leaves deployment on hold.

## Historical example through 4472

Use this to compare a target after a rollout. It is a local result of December 28, 2026, through 4472, with synthetic data only. **No hosted database was read, and nothing here says that a target was checked.**

| Check | Result on the local replay |
| --- | --- |
| [verify-target.sql](verify-target.sql) | `RESULT \| REVIEW \| 0 stop, 1 review` |
| [verify-target-catalog.sql](verify-target-catalog.sql) | `RESULT \| OK \| 0 differences; 2120 facts of 361 objects compared; portava_local, PostgreSQL 16.15 (Homebrew), as postgres` |
| [discovery-community-catalog.sql](../discovery-community-catalog.sql) | [its whole output](../discovery-community-catalog.local-4462.txt) |

The one `REVIEW` is expected on a complete target. 4054 takes the access to `ranking_debug_samples` away, and [decision D1](README.md#decision-d1-the-four-server-permissions) leaves 4383 out.

## How the database was made

1. `artifacts/api-server/scripts/local-db/up.sh` with `LOCAL_DB_TO=4044` built the baseline and the shared history on a new PostgreSQL 16.15 cluster with pg_cron.
2. `replay.mjs merged` applied the 53 files of PR 827 at `6417cb3cc` and the 247 release files through 4472 with the planner's own functions, in filename order, and recorded each one in the ledger. `CROSSWALK_FIXTURE=off`, so there were no synthetic payouts. 4383 was left out, as D1 says. The migrations are those of commit `84bc42edd4`.
3. The first two checks then ran with `psql -X -v ON_ERROR_STOP=1 -f <file>`.

The line of `verify-target-catalog.sql` comes from a second database, which `up.sh` alone built through 4472. The replay gave the same result, and so did a copy of the schema that `pg_dump` made and `psql` restored, apart from the brackets of `rab_package_retires_offers` that the head of the check names. The Discovery catalog of that second database is still the stored output of December 27, apart from the line with the time.

The [joined qualification](dec28-reconciled.md) reproduced the catalog result on PostgreSQL 17.11 as well, after a backup was restored and the files were applied again. For the present 4467 the list was made again on 16.15, and one digest changed. 4383, which the replay leaves out, changed none of the 347 objects that an earlier list had. A target that still has a viewer of 4365 gets a second review for that row.

`verify-target.sql` is what `make-verifier.mjs` prints from this replay and from the `release`, `shared-ci` and `pr827` orders of December 28 before 4467, of which it reads only the stages that end at 4406 or earlier. The next crosswalk run in CI makes the file again from its own replays and stops if a value differs. `targetCatalogCheck.db.test.ts` shows that a changed body, a changed grant and a rule that should be gone are reported.

**A database that only `up.sh` built stops in `verify-target.sql`**, with `RESULT | STOP | 418 stop, 0 review`. `up.sh` applies the files without recording them, so that check finds 301 pending files and every object that they made. That is not a fault of the migrations. The same happens on a target where somebody ran files by hand and did not record them.

## The whole output of verify-target.sql

```text
INFO | target | crosswalk, PostgreSQL 16.15 (Homebrew), as postgres
OK | transaction is read only | on
OK | ledger is fully visible to this role | 1202 receipts
OK | feature flags are fully visible to this role | 283 flags
INFO | receipts: release 4407-4472 | 46 of 46 proven, 0 pending, applied 2026-12-28 21:01:00.442213+00 to 2026-12-28 21:01:14.31587+00
INFO | receipts: release 4075, 4076, 4318-4406 | 83 of 83 proven, 0 pending, 1 left out, applied 2026-12-28 20:59:53.292478+00 to 2026-12-28 21:00:59.900658+00
INFO | receipts: PR 827 | 53 of 53 proven, 0 pending, applied 2026-12-28 20:59:43.995479+00 to 2026-12-28 21:00:01.978102+00
INFO | receipts: release 4200-4317 | 118 of 118 proven, 0 pending, applied 2026-12-28 21:00:03.340812+00 to 2026-12-28 21:00:36.513579+00
INFO | history | both complete
OK | service_role SELECT on public.discovery_admin_audit_events | not granted; 4053 is proven, 4383 is left out
REVIEW | service_role SELECT on public.ranking_debug_samples | not granted; 4054 is proven, 4383 is left out
OK | service_role SELECT on public.recommendations | not granted; 4059 is proven, 4383 is left out
OK | service_role SELECT on public.discovery_shadow_serves | not granted; 4075 is proven, 4383 is left out
OK | service_role INSERT on public.creator_rule_versions | not granted; 4076 is proven, 4383 is left out
OK | rows: Trail audit rows whose detail 4053 reduces for good | 0
OK | rows: trail_open events that 4055 deletes | 0
OK | rows: undismissed tag and mention notices that 4067 and 4071 re-check | 0
OK | rows: unsent payouts older than 23 hours, which PR 827 code will not send after 4082 | 0
OK | rows: active bookings of one host that overlap, or last no time; 4200 refuses to apply while there are any | 0
OK | rows: public reviews that 4213 hides | 0
OK | rows: booked chargebacks; 4344 compares each with its payment and may change that payment's state | 0
OK | rows: disputed payments recorded before 4344 can hold their evidence | 0
OK | rows: open Roam requests; 4330, 4343 and 4363 may withdraw their consent or delegation | 0
OK | rows: repeated reviewer credits; 4380 refuses to apply while there are any | 0
OK | rows: copies of a stamp that a person may hold only once; 4381 refuses to apply while there are any | 0
OK | rows: refused Roam requests that also have an admission; 4384 refuses to apply while there are any | 0
OK | rows: Trail payments claimed for capture with no outcome on record; 4385 refuses to apply while there are any | 0
OK | rows: debug samples that still name a viewer | 0
OK | rows: tour photos that only PR 827's server removes | 0
OK | rows: tour routes in PR 827's store | 0
OK | rows: pending host-trip requests; a release-only server approves them without the share checks | 0
OK | rows: bookings carrying PR 827 rate, allocation or held-commission terms; a release-only server cannot charge or settle them | 0
OK | rows: disputed payments without evidence | 0
OK | rows: refunds marked requested with no provider reference; check each with the provider before a server starts | 0
OK | rows: unsent payouts that one branch's server reads as possibly sent and the other as never sent | 0
OK | PR 827 feature flag discovery_daily_trend_history_enabled | off
OK | PR 827 feature flag discovery_trail_record_retention_enabled | off
OK | PR 827 feature flag ranking_debug_incident_capture_enabled | off
OK | PR 827 feature flag discovery_trail_open_privacy_approved | off
OK | PR 827 feature flag discovery_place_dwell_privacy_approved | off
OK | PR 827 feature flag discovery_booking_referral_pilot | off
OK | PR 827 feature flag rab_cumulative_booking_allocation | off
OK | PR 827 feature flag discovery_shadow_retention_enabled | off
OK | PR 827 feature flag creator_booking_rate_publication | off
OK | PR 827 feature flag rab_verified_booking_commission | off
OK | PR 827 feature flag discovery_confirmed_tour_use | off
OK | readiness public.postcard_canonical_lifecycle_ready() | true
OK | readiness public.memory_item_source_ready() | true
RESULT | REVIEW | 0 stop, 1 review
```

On a target the database name, the version, the role, the times and the number of receipts and flags differ. The row counts can differ too. Compare the verdict of every line.

## Three lines that are expected beside the earlier design of the reviews

A database can carry an earlier design of the Buddy reviews that no committed file makes. 4472 removes its trigger `rb_set_review_deadline` and keeps one policy, two triggers and the anonymous reviews ([the note on 4472](../../migrations.md)). On such a database `verify-target-catalog.sql` prints exactly these three lines after a correct 4472 and ends with `RESULT | STOP | 3 differences` and exit code 3:

```text
STOP | unexpected policy rb_anonymous_review_read | public.rent_buddy_reviews (row 147, 393): found restrictive for select to anon,authenticated using (((anonymous_public_id IS NULL) OR (reviewer_id = ( SELECT auth.uid() AS uid)))) check ()
STOP | unexpected trigger rb_track_review_rating | public.rent_buddy_reviews (row 147, 393): found CREATE TRIGGER rb_track_review_rating BEFORE INSERT OR UPDATE ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION public.rb_mark_review_rating_deadline() with function d453e8de717895b33eee51583bf6daec7c405f5da7cf3ae0494902a7903a8cdf, enabled
STOP | unexpected trigger rb_update_public_rating | public.rent_buddy_reviews (row 147, 393): found CREATE TRIGGER rb_update_public_rating AFTER INSERT OR DELETE OR UPDATE ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION public.rb_review_rating_changed() with function 5c74932223b9d1f907c08505fbb53f95bc584062bc6f3ebaecd06ba839ab550b, enabled
```

Compare the three lines word for word, digests included. They explain that result and no other one: a fourth line, or one of the three with another text, is a fault. `verify-target.sql` prints no `STOP` for them. If `rb_set_review_deadline` is still there after 4472 is recorded, both checks stop. `targetCatalogCheck.db.test.ts` builds that design on a local database and holds this list to what the check prints.

## The order on a target

1. `verify-target.sql`. Explain every `STOP` first.
2. `verify-target-catalog.sql`. Expect `RESULT | OK`, or [the three lines above](#three-lines-that-are-expected-beside-the-earlier-design-of-the-reviews) where the earlier design of the reviews is. Before the last migrations are applied it stops, and names what is still to come.
3. `discovery-community-catalog.sql`, compared with the stored output by this command from the top of the repository:

   ```bash
   psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/discovery-community-catalog.sql | diff -b docs/qualification/discovery-community-catalog.local-4462.txt -
   ```

   The stored file has no spaces at the end of a line, and `psql` prints them, so a plain `diff` reports lines that are the same. With `-b` only the line with the database name, the server version and the time differs, and sometimes the row of dashes above it, because its length follows the time. Explain every other line.

Keep the three outputs with the project, environment and commit that they belong to.

## Trigger from migration 3982 on the local 160-file proposal

The catalog generator measures the function and trigger in a transaction using the text of 3982. The transaction rolls back. The local chain omits vector. A target with the extension or its media embeddings table must have the enabled trigger and matching function. A target with neither must have neither trigger nor extra trigger fact. Reconcile the migration ledger separately. The local full-migration exercise uses PGlite with the extension.
