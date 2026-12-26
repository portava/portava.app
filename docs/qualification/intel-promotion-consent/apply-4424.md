# 4424: reports of consenting people become claims again

**Not applied anywhere.** The owner applies it. No server or app release is needed with it, and it can go before the other waiting migrations: it needs only 2174, 2172 and 3002, which production has.

## What was wrong

A report about a place (`intel_observations`) becomes a claim (`intel_claims`) when its author has consented. The database looked for the author's account id. Since 3002 a report holds a contributor id that changes every week, so nobody was found: no report became a claim, and no error said so. 4424 recognises both.

It also passes over reports without a place. 3002 made them possible, and a claim needs a place: with the consent repaired and this left out, one such report would have stopped every pass.

## Applying it switches promotion on

`intel_claim_projection_crowd` is already on in production, and the server runs a pass every five minutes. The first pass after 4424 takes everything that qualifies at once. There is no further switch.

A claim made this way is not shown to anybody by itself. It only lets the reports be counted. Showing something still needs enough separate contributors (`lib/privacyGate.ts`) and a kind of report that was released for live display in that area (`intel_live_promoted_scopes`). None is released today.

## How many old reports the first pass takes

Read in production on 26 December 2026, totals only: **none**. There was one report in all. It had expired, and no claim existed.

Count again right before applying, because people can report in the meantime: run [first-run-count.sql](first-run-count.sql) in the SQL editor. It changes nothing. `new_claims` is what the first pass will add.

**This is wanted.** A report qualifies only until its own expiry, so nothing outdated comes back:

| Report | Counts for |
| --- | --- |
| Dress code | 21 days |
| Reservation policy | 14 days |
| Cover price | 7 days |
| Everything else | 6 hours at most |

So the first pass reaches back 21 days at most, and only to people whose consent is valid at that moment. If the number is higher than you like, wait: it falls as the reports expire.

## Apply

1. Run [first-run-count.sql](first-run-count.sql) and keep the result.
2. Run the whole file `artifacts/api-server/src/migrations/4424_intel_promotion_contributor_consent.sql` in the SQL editor. It is one transaction. If it stops with `PRECONDITION FAILED` or `POSTCONDITION FAILED`, nothing was changed: send the message back and do not edit the file.
3. Record it in the ledger, in the same way as the others. The checksum is the output of `sha256sum` for the file that was run.

   ```sql
   INSERT INTO public.schema_migration_ledger (filename, checksum, applied_by, notes)
   VALUES ('4424_intel_promotion_contributor_consent.sql', '<sha256 of the file>', 'manual', 'Promotion recognises weekly contributor ids');
   ```

4. After ten minutes, look at the result. `promoted` should be the number from step 1, plus what was reported since.

   ```sql
   SELECT count(*) AS promoted, max(created_at) AS latest FROM public.intel_claims WHERE promotion_source = 'system';
   ```

5. Add the entry to `artifacts/api-server/src/lib/capability/production-applied-migrations.json`.

`portava-ci` gets the file from the CI run after the merge, like every migration.

## If something is wrong

Switch `intel_claim_projection_crowd` off. That stops promotion and the calculation of live states at once. `db/rollback/2026-12-26-4424-intel-promotion-contributor-consent-rollback.sql` puts the old function back, which promotes nothing. Neither removes claims that were made.

## Cost

With 10,000 consenting people and 26 weeks of ids on PostgreSQL 16, a pass over 10,000 waiting reports took 1.2 seconds, and a pass with nothing to do 10 milliseconds. The time grows with people times weeks. A call from the server is cut off after 8 seconds, so look at this again before there are about 50,000 consenting people.
