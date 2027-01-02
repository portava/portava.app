# Rollback scripts moved to `db/rollback/`

No SQL belongs in this directory. `check:frozen-dir` rejects migration-shaped
files here, because every rollback lives in [`db/rollback/`](../../../../db/rollback/).

Comments in applied migrations 4353–4378 still say `scripts/rollback/<file>.sql`.
Those files are checksum-pinned, so their comments stay as written. Translate the
name by its four-digit prefix:

`scripts/rollback/4361_safe_return_reviewed_start.sql` is now
`db/rollback/2026-12-17-4361-safe-return-reviewed-start-rollback.sql`

From the repository root: `ls db/rollback/*-4361-*-rollback.sql`

The scripts were moved without changing a byte. Their drain steps and their
descending order still apply.
