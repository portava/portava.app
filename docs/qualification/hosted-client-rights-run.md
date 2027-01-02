# Hosted run · what a signed-in person may write directly

Five suites ask a hosted Supabase test project whether a person can write past the API. This page says what they need and how to read the result. This branch holds no hosted result for them since migration 4399 changed what they expect.

[clientRightsRehearsal.db.test.ts](../../artifacts/api-server/src/test/db/clientRightsRehearsal.db.test.ts) makes the same calls on a throwaway local database, and shows for each refusal which right would open it. It does not replace this run: it has no real gateway, sign-in or token, and cannot say which migrations a hosted project has.

| Suite in `artifacts/api-server/src/test` | Package script | Cases |
| --- | --- | --- |
| `passportStampSelfVerification` | `test:passport-stamp-verify` | 9 |
| `passportMemorySelfVerification` | `test:passport-memory-verify` | 7 |
| `passportPostcardLocationVerification` | `test:passport-postcard-verify` | 11 |
| `passportPostcardStatusModeration` | `test:passport-postcard-status` | 9 |
| `portavaFeaturedWriteBoundary` | `test:portava-featured-boundary` | 6 |

## The project and its migrations

Use a test project without real people. The suites create and delete accounts, profiles and posts, and sign in with email and password, so that sign-in has to be on. Never use production; the guard below refuses it.

The project needs the baseline and then every migration in apply order up to at least `4399_client_database_access.sql`. The files these cases depend on directly are 2149 to 2152, 2160, 2332 and 4399, but they do not stand alone. [BOOTSTRAP.md](../ci/BOOTSTRAP.md) explains the baseline.

**No migration can be applied from this tree while the release hold is on.** The hold is in `scripts/src/apply-migrations.ts`. It stops every run with a pending file as long as the tree or the ledger holds one of PR 827's files, and this tree does. Beta and a new project are stopped as well. So 4399 cannot be reached by this route until the owner lifts the hold. That is a decision of its own, and it comes before this run; steps 7 and 11 under [Rollback](migration-crosswalk-dec18/README.md#rollback) say how it is done.

An empty project gets its baseline from the [beta workflow](../supabase-beta-runbook.md), which writes to that one project only. Its dry run and its apply step call the same script, so with the hold on both stop with exit 1. Do not point `db:apply-migrations` at an empty project: without a ledger it first applies `2254_schema_migration_ledger.sql`, which records 382 older file names as done without applying them, so neither the baseline nor those files would ever arrive. To build a different project, the owner has to decide how first. Applying migrations is a separate approval, and this page does not give it.

With a baseline and a ledger in place, this lists what is still missing and writes nothing. While the hold is on it prints the list and then ends with `RELEASE HOLD` and exit 1. It reads `SUPABASE_URL`, the two project refs below and `SUPABASE_PROJECT_TOKEN` from the environment, not from a file:

```sh
pnpm --filter @workspace/scripts run db:apply-migrations:dry-run
```

If 4399 is still in that list, stop. The run would then fail in these eight cases, where the older rights are still open. The rehearsal shows the same with those rights put back:

- memories: accept, dismiss, publish or edit, and create
- postcards: edit content (in both suites), and create through the API only
- stamps: edit content, create, and what a visitor without an account may read

A different set of failures means something else.

## Environment variables

| Name | What it is | Read by |
| --- | --- | --- |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` of the test project | guard and suites |
| `CI_SUPABASE_PROJECT_REF` | the ref of the same test project | guard |
| `KNOWN_PROD_PROJECT_REF` | the ref of production, which is refused | guard |
| `SUPABASE_SERVICE_ROLE_KEY` | the service key of the test project | suites |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | the public key of the test project; `SUPABASE_ANON_KEY` is read when it is not set | suites |
| `PORTAVA_FIXTURE_RUN_ID` | optional, a name for this run in the test accounts | suites |

Put them in `artifacts/api-server/.env`, which git ignores and the five package scripts read, and not on the command line. The guard also refuses to run while the Supabase CLI is on the `PATH`, or while `TRIGGER_PSQL_URL`, `ENGAGEMENT_PSQL_URL`, `SUPABASE_DB_URL` or `DB_URL` is set.

## Commands

From the root of the repository, one after the other. Do not run them while the live database workflow uses the same project.

```sh
bash .github/scripts/run-live-suite.sh passport-stamp-verify artifacts/api-server @workspace/api-server test:passport-stamp-verify
bash .github/scripts/run-live-suite.sh passport-memory-verify artifacts/api-server @workspace/api-server test:passport-memory-verify
bash .github/scripts/run-live-suite.sh passport-postcard-verify artifacts/api-server @workspace/api-server test:passport-postcard-verify
bash .github/scripts/run-live-suite.sh passport-postcard-status artifacts/api-server @workspace/api-server test:passport-postcard-status
bash .github/scripts/run-live-suite.sh portava-featured-boundary artifacts/api-server @workspace/api-server test:portava-featured-boundary
```

`.github/workflows/live-db.yml` runs the same five lines against the shared CI project.

## Reading the result

| What you see | What it means |
| --- | --- |
| `verified — 9 test(s) run, 9 passing, 0 failing, 0 skipped, 0 unaccounted.` with the number from the first table, and exit 0 | Passed |
| `SKIPPING — no live credentials` | **Skipped, not passed.** The target was accepted but a key is missing. Nothing was asked |
| `refused this target`, and `exitCode: 2` in the test output | The guard stopped the run before any request. The line above it names the variable |
| `expected a permission error, got success` | The database did not refuse the request. The boundary is open: a real failure |
| An error from `before`, with the cases cancelled | The test accounts or rows could not be made. Nothing was asked |

Use the wrapper, because the suite alone hides a skip. Run directly without the keys, each of the five ends with exit 0 and prints `# tests 0`, `# pass 0`, `# fail 0` and also `# skipped 0`: the whole group is skipped, and its cases are never counted. The wrapper ends that run with an error. So look for the number of passing cases, never for the absence of failures.

Keep the commit, the project ref, the highest applied migration and the five `verified` lines as evidence.
