# Story publication receipts (Change A, migration 4410)

22 December 2026. Branch `claude/rc-story-idempotency`, base `1807b80008cf27e63cad8ea8719ccfa30ba4d0fb`.
For Codex: independent review, registries, migration coordination and integration.

Nothing has been applied to a hosted system. The release hold and roadmap line 358 are unchanged.

## What changes

One upload becomes at most one Story per account, whatever is retried, delayed or lost.

| Request | Answer |
|---|---|
| First share | 201 with the new Story |
| The same share again | 201 with the original Story |
| The same share after the Story expired or was deleted | 409 `story_already_shared` |
| A cancelled share arriving late | 409 `story_share_cancelled` |
| The same upload or operation with other content or audience | 409 `story_share_conflict` |
| `POST /api/stories/publication/cancel` | 200 `shared` or `cancelled`. Both are final. |
| Cancel without an answer | 429 or 503. The app keeps its warning. |

- `story_publication_receipts` holds one row per share and outlives the Story. Only the service role can use it.
- `publish_story` and `cancel_story_publication` take turns under one lock per account.
- A trigger on `stories` records direct inserts too, so an older server version is covered during a rollout.
- Older app versions send no `operationId`. Their upload path protects them.
- Sharing the same photo again on purpose works, because it is a new operation and a new upload. File contents are never compared.
- Reposting or recovering an archived Story updates its existing row and is unaffected.
- The receipt never touches capture stamps. A repeated share returns the same Story, so it can hold only one stamp.

## Order

1. Migration 4399, then 4410. 4410 refuses to install while clients can insert Stories directly.
2. The server.
3. The app (Change B).

4410 is outside and after the approved 83-file plan. 4409 stays reserved. The number was unused in the release and in every local branch and worktree on 22 December.

The integrated service client checks the 4410 receipt before publication, cancellation and receipt collection. Missing or unverified receipts cause a retryable 503 on publication and cancellation, including older clients. Account deletion must retain its file collection failure until the receipt can be verified. The isolated rollback fixture exercises a missing RPC without this outer check.

## Rollback

`db/rollback/2026-12-22-4410-story-publication-receipts-rollback.sql` removes the trigger and functions and keeps the receipts, so cancelled shares stay cancelled after a reinstall. Dropping the table later is a separate decision. Roll back the app and server first, or new apps cannot share until 4410 returns.

Stories shared while 4410 is rolled back get receipts when it is installed again.

## Privacy

- Receipts go with the sign-in identity when an account is deleted, through the foreign key. Content-only removal keeps them, so a cancelled share stays cancelled.
- A cancelled share leaves an uploaded file that only the receipt names. Account deletion now collects that file.
- The data export names them as technical records it does not include. They hold the upload name, a fingerprint of the request and the Story ID.

## Integration rehearsal

The isolated integration applies the five entries from the proposal and runs the native suite in CI. Migration 4410 remains outside the held release plan.

- `package.json`: script `test:story-publication-native`.
- `scripts/run-memory-native-tests.mjs`: profile `story-publication`, 19 tests.
- `src/scripts/checkProductionDrift.ts`: `story_publication_receipts` is not in production yet.
- `src/security/authorization-contract.json`: the table and its service-only policy.
- `src/test/fixtures/unappliedSchemaReads.json`: two entries.

Remaining release work includes the following items.

- `src/lib/capability/v2MigrationContracts.ts`, if 4410 belongs there. SHA-256 of the migration: `483aca39c615cfc6bba2f7aaaafa0e78ff75d3c9c53d7593fafee1ff2cdcae3e`.
- The census, migration ledger and production-apply records.

`deletionGraph.snapshot.json` was regenerated here because a table was added. Regenerate it after merging if another branch also changed it.

## Original branch evidence

All on disposable local databases with synthetic accounts.

| Check | Result |
|---|---|
| `storyPublication.native.test.ts`, PostgreSQL 16.15 and 17.11 | 19/19 on each |
| Change B's composer suite against this server and PostgreSQL 16 and 17 | 41/41 on each |
| Install, rollback and reinstall on a full-history PostgreSQL 17 database with 4,020 Stories | Stories unchanged; 3,600 receipts, each held by the oldest Story for its upload; reinstalled schema identical; install about 0.5 s |
| `accountDeletionInterruption.db.test.ts` on that database | 168/168 |
| Deletion, migration, schema, registry, export and Story unit tests, 55 files | all pass except the two registry tests above |

Run the native suite with `PORTAVA_TEST_POSTGRES_BIN=<bin directory> node --import tsx/esm --test src/test/storyPublication.native.test.ts` from `artifacts/api-server`. For the combined run, start Change B's Jest suite through `src/test/helpers/storyPublicationServer.ts`.

Limits of this evidence: PostGIS is installed only for PostgreSQL 17 here, so there was no full-history replay on 16. On 17, migration 4026 ran without its cron lines and 3982 could not run, because `pg_cron` and `pgvector` are missing.
