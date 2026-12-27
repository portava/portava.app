# What the two target checks print on a complete local database

Use this to compare a target after a rollout. It is a local result of December 27, 2026, with synthetic data only. **No hosted database was read, and nothing here says that a target was checked.**

| Check | Result on the local replay |
| --- | --- |
| [verify-target.sql](verify-target.sql) | `RESULT \| REVIEW \| 0 stop, 1 review` |
| [verify-target-catalog.sql](verify-target-catalog.sql) | `RESULT \| OK \| 0 differences; 1700 facts of 280 objects compared; portava_local, PostgreSQL 16.15 (Homebrew), as postgres` |
| [discovery-community-catalog.sql](../discovery-community-catalog.sql) | [its whole output](../discovery-community-catalog.local-4462.txt) |

The one `REVIEW` is expected on a complete target. 4054 takes the access to `ranking_debug_samples` away, and [decision D1](README.md#decision-d1-the-four-server-permissions) leaves 4383 out.

## How the database was made

1. `artifacts/api-server/scripts/local-db/up.sh` with `LOCAL_DB_TO=4044` built the baseline and the shared history on a new PostgreSQL 16.15 cluster with pg_cron.
2. `replay.mjs merged` applied the 53 files of PR 827 at `6417cb3cc` and the 241 release files through 4462 with the planner's own functions, in filename order, and recorded each one in the ledger. `CROSSWALK_FIXTURE=off`, so there were no synthetic payouts. 4383 was left out, as D1 says. The migrations are those of commit `4a54dcdce`.
3. The three checks then ran with `psql -X -v ON_ERROR_STOP=1 -f <file>`.

The line of `verify-target-catalog.sql` comes from a second database, which `up.sh` alone built through 4462. The same database gave the same Discovery catalog.

The list of that check became longer after the replay. It held 399 facts of the 86 objects that the roadmap rows name, and the replay and a copy of the schema on PostgreSQL 17.11 had no difference in them. The other 194 objects are what those use. Neither the replay nor PostgreSQL 17 has been read with the longer list. 4383, which the replay leaves out, changes none of the 280 objects.

`verify-target.sql` also became longer after the replay: it now checks the bodies of `roam_coordinate` and `roam_trip_action` and who may call them. Their expected values come from the migration files and a local database that has all of them, not from a replay. The next crosswalk run in CI makes the file again from its replays and stops if a value differs. `targetCatalogCheck.db.test.ts` shows that a changed body and a changed grant are reported.

**A database that only `up.sh` built stops in `verify-target.sql`**, with `RESULT | STOP | 398 stop, 0 review`. `up.sh` applies the files without recording them, so that check finds 295 pending files and every object that they made. That is not a fault of the migrations. The same happens on a target where somebody ran files by hand and did not record them.

## The whole output of verify-target.sql

```text
INFO | target | crosswalk, PostgreSQL 16.15 (Homebrew), as postgres
OK | transaction is read only | on
OK | ledger is fully visible to this role | 1196 receipts
OK | feature flags are fully visible to this role | 283 flags
INFO | receipts: release 4075, 4076, 4318-4406 | 83 of 83 proven, 0 pending, 1 left out, applied 2026-12-27 15:20:10.165093+00 to 2026-12-27 15:22:10.669076+00
INFO | receipts: release 4407-4462 | 40 of 40 proven, 0 pending, applied 2026-12-27 15:22:11.811623+00 to 2026-12-27 15:22:35.839347+00
INFO | receipts: PR 827 | 53 of 53 proven, 0 pending, applied 2026-12-27 15:19:45.116989+00 to 2026-12-27 15:20:26.611518+00
INFO | receipts: release 4200-4317 | 118 of 118 proven, 0 pending, applied 2026-12-27 15:20:29.286583+00 to 2026-12-27 15:21:18.114967+00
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

## The order on a target

1. `verify-target.sql`. Explain every `STOP` first.
2. `verify-target-catalog.sql`. Expect `RESULT | OK`. Before the last migrations are applied it stops, and names what is still to come.
3. `discovery-community-catalog.sql`, compared with the stored output by this command from the top of the repository:

   ```bash
   psql "$TARGET_URL" -X -v ON_ERROR_STOP=1 -f docs/qualification/discovery-community-catalog.sql | diff -b docs/qualification/discovery-community-catalog.local-4462.txt -
   ```

   The stored file has no spaces at the end of a line, and `psql` prints them, so a plain `diff` reports lines that are the same. With `-b` only the line with the database name, the server version and the time differs, and sometimes the row of dashes above it, because its length follows the time. Explain every other line.

Keep the three outputs with the project, environment and commit that they belong to.
