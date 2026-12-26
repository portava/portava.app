# Reports become claims again

Prepared on 26 December 2026, without a number. **Nothing changes until it is applied.** No server or app code changes with it.

## The fault

`system_promote_admissible_intel_claims` turns people's reports into the claims that live information is built from. It looks for the reporter's consent by comparing the account id with the stored id (`artifacts/api-server/src/migrations/2174_intel_system_claim_promotion.sql:93#ON c.user_id = o.actor_id`). Since 3002 the stored id is a contributor token that changes every 7 days (`artifacts/api-server/src/migrations/3002_intel_contribution_identity.sql:328#NEW.actor_id := public.intel_contributor_token(NEW.actor_id, now());`). The two never meet, nothing fails, and the function answers 0.

The server runs it every 5 minutes behind `intel_claim_projection_crowd` (`artifacts/api-server/src/lib/intelPromotionScheduler.ts:66#system_promote_admissible_intel_claims`) and reads 0 as "nothing to do". Only an admin's approval still makes a claim. Reproduced on the migrated local database. Production was not read; its schema snapshot of 14 November 2026 has the token functions of 3002, and the flag was on in the copy of 24 October 2026.

## What the change does

`artifacts/api-server/src/test/db/proposals/intel_promotion_weekly_ids.sql` replaces that one function.

- **Consent** is looked up by every id a consenting account can be stored under: the account id, and its token of each week that a waiting report can carry. The function still returns only a number.
- **A report without a place is left out.** 3002 allows a report without a place, a claim needs one. With only the first change, one such report would fail the whole run, every 5 minutes. It went unnoticed because no report got that far.
- Moderation, freshness, the aggregate-only type, one live claim for each place, zone and type, the rights and the signature stay as they were.

It refuses to overwrite a function that is neither the one of 2174 nor its own.

## Before it is applied: what the first run does

Applying it promotes nothing by itself. Within about 5 minutes the server promotes what is waiting, at most one claim for each place, zone and type. Only reports that have not expired count. Most kinds last between 15 minutes and 6 hours; `price.cover` lasts 7 days, `access.reservation` 14 and `access.dress` 21.

How many that is in production is not known. `artifacts/api-server/src/test/db/proposals/intel_promotion_weekly_ids.report.sql` counts them by kind. It only reads, names no place and no person, and has to run as the owner of the tables, in the SQL editor.

A claim is not shown to anybody yet. The number of people, the confidence and the freshness decide that afterwards, as before.

## Applying and going back

1. Run the report and decide whether that number may be promoted at once.
2. Apply the change. It locks no table.
3. After 5 to 10 minutes `SELECT count(*) FROM public.intel_claims WHERE promotion_source = 'system'` has grown by about the number in the report. If the report counted some and it has not grown, the server's log has the reason (`intel promotion pass failed`).

`artifacts/api-server/src/test/db/proposals/intel_promotion_weekly_ids.rollback.sql` puts the function of 2174 back. Claims that were made stay. Whoever rolls back 3002 has to roll this back first: the function reads the table that 3002 made.

## Tests

`artifacts/api-server/src/test/db/intelPromotionWeeklyIds.db.test.ts`, on a copy of the whole migrated schema: consent given, withdrawn, switched off and never given; ids of this week and of earlier ones; a report without a place; the other conditions of 2174; more than 5000 people at once; the server's own pass; the report; a second apply and the way back. Thirteen deliberate faults in the SQL each turn at least one test red.

## For the release

- The number has to come after 3002. The suite names the three files at its top; it takes the change back first, so it still shows the fault once the change is a migration.
- `intelSqlFunctionContracts.test.ts` reads the newest definition in `src/migrations`, so it checks this one as soon as it has a number. Rehearsed with 4424: it passes unchanged.
