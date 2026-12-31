# scripts/local-db — kernel SQL, executed

A throwaway PostgreSQL that carries the trip domain's real schema, so the
suites under `src/test/db/` run `trip_kernel_execute`, the outbox drain, the
snapshot fold and the RLS policies **as functions**, not as text a test greps.

```
pnpm --filter @workspace/api-server test:db-local     # up.sh, then run-tests.sh
pnpm --filter @workspace/api-server db:local:up       # just the database (writes .env.local-db)
pnpm --filter @workspace/api-server db:local:down     # stop a cluster up.sh booted
```

The mounted Trips test starts PostgREST on a random loopback port. Set
`TRIPS_LOCAL_POSTGREST` to the absolute path of the local PostgREST executable
before running the full suite (CI verifies the Linux v16.8 archive by SHA-256).
The gateway uses the disposable local database and a generated test signing key.
A missing executable fails the database job. With no local database selected,
the general unit run still leaves this test to the dedicated database job.

## Client authorization on PostgreSQL 16 and 17

The local database job discovers [the catalog test](../../src/test/db/authorizationCatalog.db.test.ts)
before suites that rebuild the schema. For a focused run, use the API directory
and point `LOCAL_DB_URL` at a fresh loopback database built by `up.sh`. Repeat on
each major version.

```sh
: "${LOCAL_DB_URL:?Set LOCAL_DB_URL to the disposable database}"
node --import tsx/esm --test src/test/db/authorizationCatalog.db.test.ts
```

The test reads one catalog snapshot and passes the effective client rights and
policies to the existing authorization evaluator. It checks every protected
table even when it grants no rights. The [required predicates](../../src/test/db/authorizationPredicates.json)
record each policy's `[USING, WITH CHECK]` as printed by `pg_get_expr` with
`search_path = pg_catalog`. The PostgreSQL 16 and 17 local crosswalk replays
through 4501 agreed on these expressions. Review changes against the intended
migration on both versions before updating them. The contract itself specifies
the exact optional rules.

Negative controls use a transaction-local temporary table and in-memory copies
of the snapshot. No hosted credentials are needed. The separate live database
job still requires `check:authorization-contract` and fails without a target.

## What `up.sh` builds

1. **`shim.sql`** — the Supabase surface the chain references and nothing more:
   the PostgREST roles, `auth.users`, `auth.uid()/role()/jwt()` reading the
   same GUCs PostgREST sets, PostGIS, pgcrypto in `extensions`. Measured over
   the 498 canonical files; no GoTrue, PostgREST, storage or realtime.
2. **The baseline** — `baseline/20260819_baseline_structure.sql`, production's
   structure on 2026-08-19, no rows. Exactly three PostgreSQL-17-only statement
   shapes fail on 16 (`MAINTAIN`, `transaction_timeout`, the dump's own
   `CREATE SCHEMA public`); any other error aborts.
   The default replay then loads the eight surviving flags in
   [baseline-reference-data.sql](baseline-reference-data.sql), runs the
   flag seeds from 2084 and 2085 and restores the 60 stamp definitions from
   0081, 0082, 0145, 0179 and 0189. These are local reference rows only.
   Migration 2970 checks its required slugs and marks exactly 13 definitions
   as evidence of presence. The place contributor tiers arrive later in 4076.
3. **The canonical chain** from `2093` (the first file whose objects the
   baseline lacks; `2092` is the last one present), each file as `psql` runs
   it, in the applier's order: byte order plus the declared
   `src/migrations/ORDER_OVERRIDES.json` (docs/migrations.md § "Apply-order
   overrides"), resolved by `resolve-order.mjs`, which a parity test holds
   identical to `scripts/src/apply-migrations.ts`; a file the overrides SKIP is
   never run. A stale override aborts the replay. A file may fail **only** if
   `KNOWN_UNREPLAYABLE.json`
   names it with its verbatim error, and a listed file that replays in order
   aborts the run so the list can only shrink. The two listed files are one
   PostgreSQL 17 privilege (must apply on 17 and later), and one extension the CI image lacks (pgvector, 3982) — none an order
   defect (docs/migrations.md § "Apply-order overrides" records the ten that
   were, and how each was resolved); every `trip_*` object, the kernel and the
   projection worker replay cleanly, and `up.sh` refuses to finish unless they
   are all present.

Two modes: `LOCAL_DB_URL` set (CI's `postgis/postgis:16-3.4` service
container) or unset (boot a cluster under `/tmp/portava-local-db`; as root it
runs as an unprivileged helper user because PostgreSQL will not start as root).

## What it proves, and what it does not

- It proves **behaviour**: a command appends one event at the next aggregate
  version and one receipt; a replay by key is a duplicate; the worker applies
  each outbox event once; a snapshot replays to its state and a tampered one
  fails to verify; RLS hides a private trip from a non-member.
- It proves **nothing about drift**. `docs/ci/BOOTSTRAP.md` §1 explains why
  replaying the chain into the CI project would make `check:schema-references`
  compare the files to themselves. This database is never that project's
  target, never audited, and never holds real data.
- It is not production and not the CI project. A migration that replays here
  is *replayable on this baseline*; whether it is applied anywhere is what
  `public.schema_migration_ledger` and the runbook say, not this script.

`run-tests.sh` refuses a vacuous pass: `skipped` must be 0 and `pass` > 0. It runs
`src/test/db/postconditionAmendments.db.test.ts` first, alone, before the rest:
that suite's claims are about the chain end the replay built, not about whatever
an earlier suite committed. The
same files sit in the ordinary `pnpm test` list and skip there without a
database, exactly as `tripKernelLive.test.ts` skips without credentials.

## On your own computer

- Several suites copy the whole database. PostgreSQL refuses that while anything is connected to it, and the
  pg_cron launcher stays connected to the database it is set to. After `up.sh`, set `cron.database_name = 'postgres'`
  and restart the server, as `prepare-ci-template.sh` does in CI. Otherwise they fail with "is being accessed by other users".
- `PORTAVA_TEST_CLUSTER_ID` is the server's `SELECT system_identifier FROM pg_control_system()`.
- Two servers copied from one data directory have the same identifier. Give each its own `PRESSED_SNAPSHOT_ROOT`.
- `postconditionAmendments` alone takes minutes, and each of its statements has a limit of 60 seconds. Do not run
  other work beside it.
- `eventFailedReads.test.ts` builds PostgreSQL inside Node, and its fixtures are valid for a few minutes only. On a slow or busy
  computer its first shadow-database case therefore fails. `TRIPS_RACE_DATABASE_URL` runs it on a real server
  (`run-race-tests.sh`), about twice as fast.
