# What the two target checks print on a complete local database

Use this to compare a target after a rollout. It is a local result of December 30, 2026, through 4492, with synthetic data only. **No hosted database was read, and nothing here says that a target was checked.**

| Check | Result on the local replay |
| --- | --- |
| [verify-target.sql](verify-target.sql) | `RESULT \| REVIEW \| 0 stop, 1 review` |
| [verify-target-catalog.sql](verify-target-catalog.sql) | `RESULT \| OK \| 0 differences; 3336 facts of 575 objects compared; portava_local, PostgreSQL 16.15 (Homebrew), as postgres` |
| [discovery-community-catalog.sql](../discovery-community-catalog.sql) | [its whole output](../discovery-community-catalog.local-4462.txt) |

The one `REVIEW` is expected on a complete target. 4054 takes the access to `ranking_debug_samples` away, and [decision D1](README.md#decision-d1-the-four-server-permissions) leaves 4383 out.

## How the database was made

1. `artifacts/api-server/scripts/local-db/up.sh` with `LOCAL_DB_TO=4044` built the baseline and the shared history on a new PostgreSQL 16.15 cluster with pg_cron.
2. `replay.mjs merged` applied the 53 files of PR 827 at `6417cb3cc` and the 265 release files through 4492 with the planner's own functions, in filename order, and recorded each one in the ledger. `CROSSWALK_FIXTURE=off`, so there were no synthetic payouts. 4383 was left out, as D1 says. The migrations are those of commit `8ab2d7050b`.
3. The first two checks then ran with `psql -X -v ON_ERROR_STOP=1 -f <file>`.

The line of `verify-target-catalog.sql` comes from a second database, which `up.sh` alone built through 4492. The replay gave the same result, and so did a copy of the schema that `pg_dump` made and `psql` restored, apart from the brackets of the two triggers that the head of the check names: `rab_package_retires_offers` and `telegraph_conversation_snapshot_on_update`. The Discovery catalog of that second database is still the stored output of December 27, apart from the line with the time.

PostgreSQL 17.11 gave the same check, byte for byte, from a database of its own. After the [rehearsal](dec28-reconciled.md) had restored the backup and applied the 147 files again, both versions still had no difference. 4383, which the replay leaves out, changed none of the 347 objects that an earlier list had. A target that still has a viewer of 4365 gets a second review for that row.

`verify-target.sql` is what `make-verifier.mjs` prints from the eight orders of December 30, on both versions. The next crosswalk run in CI makes the file again from its own replays and stops if a value differs. `targetCatalogCheck.db.test.ts` shows that a changed body, a changed grant and a rule that should be gone are reported.

**A database that only `up.sh` built stops in `verify-target.sql`**, with `RESULT | STOP | 488 stop, 0 review`. `up.sh` applies the files without recording them, so that check finds 319 pending files and every object that they made. That is not a fault of the migrations. The same happens on a target where somebody ran files by hand and did not record them.

### One fact more where the extension `vector` is

`3982_media_visual_index.sql` needs that extension. The local PostgreSQL servers do not have it, so `up.sh` leaves 3982 out. It adds one trigger to a table that is compared: `media_visual_index_source_changed` on `public.media_assets`. Until December 30 the check did not know it and would have stopped with `unexpected trigger` on every complete database that has the extension.

Now the check asks whether `vector` is there:

| Target | What it expects |
| --- | --- |
| with the extension | the trigger, enabled, with this function. The `RESULT` line counts 3337 facts |
| without it, as on the local servers | no such trigger. The line counts 3336 facts |

**That one value was not read from a replayed database.** `make-catalog-check.mjs` makes the function and the trigger from the text of 3982, in a transaction that it rolls back, and reads them with the query of the check. PostgreSQL 16.15 and 17.11 gave the same. `mediaVisualGenerationSql.test.ts` runs the whole of 3982 with the real extension in PGlite, which is PostgreSQL 16, and has to find the same value there. `targetCatalogCheck.db.test.ts` tries the trigger missing, changed and switched off, and another trigger beside it. It writes the entry of the extension into the catalog and rolls it back. The whole check has not run on a server that really has the extension.

No other update is in this position. 3982 and 2490 are the only two that a local server refuses, and 2490 runs on 17 without another result. What the other updates make conditional on an extension is only the schema of the operators of an index, and this check compares none of those indexes. If another update cannot be replayed, `make-catalog-check.mjs` stops until its list says what that update adds.

## The whole output of verify-target.sql

```text
INFO | target | crosswalk, PostgreSQL 16.15 (Homebrew), as postgres
OK | transaction is read only | on
OK | ledger is fully visible to this role | 1220 receipts
OK | feature flags are fully visible to this role | 283 flags
INFO | receipts: release 4407-4492 | 64 of 64 proven, 0 pending, applied 2026-12-30 11:55:06.160093+00 to 2026-12-30 11:55:42.147521+00
INFO | receipts: release 4075, 4076, 4318-4406 | 83 of 83 proven, 0 pending, 1 left out, applied 2026-12-30 11:53:18.472547+00 to 2026-12-30 11:55:05.359011+00
INFO | receipts: PR 827 | 53 of 53 proven, 0 pending, applied 2026-12-30 11:53:02.96633+00 to 2026-12-30 11:53:32.968572+00
INFO | receipts: release 4200-4317 | 118 of 118 proven, 0 pending, applied 2026-12-30 11:53:35.345513+00 to 2026-12-30 11:54:24.438498+00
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
2. `verify-target-catalog.sql`. Expect `RESULT | OK`, with 3337 facts [where the extension `vector` is](#one-fact-more-where-the-extension-vector-is) and 3336 elsewhere, or [the three lines above](#three-lines-that-are-expected-beside-the-earlier-design-of-the-reviews) where the earlier design of the reviews is. Before the last migrations are applied it stops, and names what is still to come.
3. `discovery-community-catalog.sql`, compared with the stored output by this command from the top of the repository:

   ```bash
   psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/discovery-community-catalog.sql | diff -b docs/qualification/discovery-community-catalog.local-4462.txt -
   ```

   The stored file has no spaces at the end of a line, and `psql` prints them, so a plain `diff` reports lines that are the same. With `-b` only the line with the database name, the server version and the time differs, and sometimes the row of dashes above it, because its length follows the time. Explain every other line.

Keep the three outputs with the project, environment and commit that they belong to.
