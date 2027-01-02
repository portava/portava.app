# Applied Migrations

> Pending release supplement: [4410 Story receipts](qualification/story-recovery/apply-4410.md) follows 4399 and requires separate approval. Hosted status is unverified.

All migrations have been applied to production Supabase unless noted otherwise.

> **Warning — "applied" claims in this file are not authoritative.** Always verify against the live database (`information_schema.tables` / `information_schema.columns`) before relying on a row here. Example: `0108_rent_buddy_spec_tables.sql` was recorded as applied on 2026-07-05 but was never actually run (it contains invalid `ADD CONSTRAINT IF NOT EXISTS` syntax and would have failed), and the whole `0047`–`0113` rent_buddy chain was found unapplied on 2026-07-16 despite being listed here — the live tables still had a pre-0047 legacy shape. See `0134_rent_buddy_schema_rebuild.sql`.

> **Full audit 2026-07-17:** every migration in `artifacts/api-server/src/migrations/` was mechanically diffed against the live schema (information_schema / pg_proc / pg_policy / pg_constraint via the Management API). ~40 files had missing objects — whole table groups (hidden gems, compass foundation/pipeline/feed-intelligence, post_hides, pulse_geo_tags, safe_return, circle age settings) and dozens of RLS policies — all applied that day. Remaining known-unapplied: `0050_rent_a_buddy.sql` (superseded by the rent_buddy rebuild). `0105_compass_performance_indexes.sql` was rewritten against the live schema and applied 2026-07-17. Note: `information_schema.triggers` does not list `TRUNCATE` triggers — verify those via `pg_trigger`.

> **Contributing reminder:** When you apply a new migration to Supabase, immediately append a row to this table before merging. Include the filename, a plain-English description of every table/column/index/policy created or altered, and the date applied. Skipping this step is the primary cause of log drift.

## Migration directory map

The repo has **three** SQL migration directories. Only one is canonical. Knowing which tree owns each table prevents the class of bug where a column exists in one tree's file but never in the live schema.

| Directory | Status | Audited by |
|-----------|--------|------------|
| `artifacts/api-server/src/migrations/` | **Canonical** — all new migrations go here | `auditMigrationsVsLive.ts` (always) |
| `artifacts/api-server/migrations/` | **Frozen legacy** — frozen 2026-07-17, no new files permitted | Frozen-dir guard in `auditMigrationsVsLive.ts` and `checkFrozenDir.ts`; audited against live with `--include-legacy` flag |
| `migrations/` (repo root) | **Archived historical** — archived 2026-08-08, no new files permitted | Frozen-dir guard in `auditMigrationsVsLive.ts` and `checkFrozenDir.ts`; **not** included in live-schema audit |

### Which tree is the source of truth when they disagree?

The **live schema is always authoritative**. When two trees contain files with the same number that create conflicting columns, whichever column actually exists live wins — the other tree's file is wrong. Known divergences:

- `tags.created_at` — exists live; comes from **root** `0043_tags_hashtags.sql`.  
  The **canonical** `0043_tags_hashtags.sql` created `tags.tagged_at`, which was never applied and does not exist live. `tagged_at` is in the audit allowlist.
- `user_location_state.lat/lng/accuracy_meters/source` — live column names; the canonical `0025_location_system.sql` used `latitude/longitude/accuracy/location_source` (in allowlist).
- `passport_stamps.awarded_at` — live name; canonical file used `earned_at` (in allowlist).
- `hashtags.slug` — live name; canonical file used `normalized_name` (in allowlist).

### Why the root `migrations/` tree is not included in the live-schema audit

The root tree partially overlaps with both the canonical and legacy chains and contains a mix of files that were applied in the very early production schema, files superseded by later migrations, and files that would produce massive false-positive drift if mechanically compared against live. Including it would require a large allowlist expansion and could mask genuine canonical-chain regressions. The correct fix for any drift found in the root tree is to add the affected column to the canonical chain's allowlist (with a comment), not to add a new audit pass over the root tree.

The frozen-dir guard (run in CI via `check:frozen-dir` and at startup of `audit:schema`) ensures no one silently adds new files to the root tree.

## An applied migration file is a historical artifact: do not annotate it

**The rule, learned the expensive way on 2026-09-22.** Once a migration has been
applied anywhere, its bytes are frozen. `apply-migrations` records the SHA-256 of
the file's exact bytes in the ledger, and on every later run it re-hashes the file
on disk and refuses if the two differ:

> the ledger records these files as applied, but their contents on disk no longer
> match the recorded checksum. The SQL that ran and the SQL in this commit are not
> the same text, so the live schema cannot be derived from the tree. Re-applying is
> NOT a safe repair (a migration is not necessarily re-runnable). Reconcile by hand.

**That check does not know what a comment is, and it must not.** The digest is over
bytes. Adding a comment block to an applied file produces exactly the same failure
as rewriting its DDL, because a checksum that tolerated "harmless" edits would be
no checksum at all. The script says so itself: a backfill that used a different
digest looks identical to real drift, so it fails closed on both.

This was learned by breaking it. `2950_input_assistance_telemetry_events.sql`
carried a header reading "⚠ NOT APPLIED ANYWHERE YET", written on a detached HEAD
before the file was applied. It was applied to production on 2026-09-21 at
12:11:18 UTC and to `portava-ci`, and the banner then read as current state to a
later reader — it contributed directly to production being reported as unmigrated.
The correction was written **into the file**, as 32 lines of comment with no SQL
changed. CI went red on the next run: ledger `42072bcd…`, disk `8e8d24ae…`. The
file has since been restored to the exact bytes that ran (verified: it re-hashes
to `42072bcd…`), and the correction lives here instead.

**So when an applied migration's header turns out to be wrong, correct it HERE,
keyed by filename — never in the file.** The ledger stays meaningful and the
correction still reaches the reader, because this is the document a reader
checking "was it applied?" is sent to anyway. Reconciling the other direction —
editing the recorded checksum to match a new file — is not the default: it mutates
a record of what actually ran, in every database that holds one, and should happen
only when the recorded digest is itself known to be wrong.

### Correction: 2950_input_assistance_telemetry_events.sql

The file's header banner is **superseded**. Its "NOT APPLIED ANYWHERE YET" was
true when written and false from 12:11 UTC on 2026-09-21.

2950 is applied to production (`ajrurzioarfkagpuxfnb`) and to `portava-ci`
(`hwokxgbmezheskbzskfr`). Verified by object probe rather than by a ledger row
alone: the table exists and all nine constraints are present in production,
including `iate_event_name_known`, whose CHECK was read back from `pg_constraint`
carrying all fourteen event names in the file's `ARRAY`. `public.schema_migration_ledger`
also carries the row.

The rest of that header stands as written, including its point that before the
apply, every write this lane's code issued against the table failed at PostgREST
and was answered as a **retryable refusal** — never as a successful empty result
(`src/lib/inputAssistance/telemetry.ts`).

### Why that confusion arose, written down so it does not recur

**There are TWO ledgers in this project and their columns are disjoint:**

| Table | Identifies a migration by | Does NOT have |
|---|---|---|
| `public.schema_migration_ledger` | `filename` | `version` |
| `supabase_migrations.schema_migrations` | `version` (serial lives in `name`) | `filename` |

A query written for one and run against the other answers zero and still looks
authoritative.

**The CLI table's `version` is TEXT holding two formats at once** — bare serials
(`'2272'`) and 14-digit timestamps (`'20260921101005'`). Under `en_US.UTF-8`, a
14-digit timestamp sorts **below** the four-digit cutoff — `'20260915123045' <
'2890'` is TRUE — because the THIRD character decides it, `'0'` against `'9'`,
and the remaining ten digits are never read. So `version >= '2890'` excludes
EVERY post-cutover row no matter what is applied, and `MAX(version)` returns a
pre-cutover serial.

*(Corrected 2026-09-22. An earlier form of this paragraph wrote the ordering as
`'289' < '20260915123045' < '2950'`. The first half is FALSE — `'289' >
'20260915123045'`, verified in Postgres — and the error mattered because it
described the trap as timestamps sorting AMONG the serials, when what actually
happens is that they sort beneath the whole band. The conclusion was right for
the wrong reason.)* This is what produced the withdrawn claim that there were
"zero ledger rows at or above 2890".

**Ledger absence is not evidence of non-application.** Probed on the same day,
`2890`, `2900` and `2958` were all live in production with no hand-ledger row;
`2958` had no row in *either* ledger and its column existed. Only an object probe
settles whether a migration ran — and even then it settles that the *objects* are
there, not that every statement in the file executed. Migration `2298` is the
precedent for the inverse: a ledger row whose effects were absent.

## The migration ledger

`public.schema_migration_ledger` (created by
`2254_schema_migration_ledger.sql`) records which migration files have been
applied to a given database. `pnpm run check:migration-ledger`
(`src/scripts/checkMigrationLedger.ts`) diffs `src/migrations/` against it and
fails when the database has not seen what the branch contains.

### Why it exists

On 2026-08-31 five migrations — `2220`, `2223`, `2224`, `2250`, `2252` — were
merged to `main` and never applied to the CI database (`portava-ci`, ref
`hwokxgbmezheskbzskfr`). Nothing in the merge path applies migrations, so
`CI (live DB)` went red **on main itself** and stayed red until an unrelated PR
tripped over it. It surfaced as `check:missing-live-columns` naming individual
columns: true, and several steps removed from the cause. Nobody reads
"`media_assets.canonical_key` is missing" and concludes "main has five migrations
this database has never seen". The ledger makes that sentence sayable, and the
gate says it — naming **files**, in apply order.

### Shape

| Column | Type | Meaning |
|---|---|---|
| `filename` | `text` PRIMARY KEY | e.g. `2224_route_hop_signal.sql` |
| `checksum` | `text NOT NULL` | sha256 of the file's bytes at apply time, or the literal `backfill` |
| `applied_at` | `timestamptz NOT NULL DEFAULT now()` | |
| `applied_by` | `text NOT NULL` | `'ci'` \| `'manual'` \| `'backfill'` (CHECK-constrained) |
| `notes` | `text` | |

Service-role writes only: RLS is enabled with **no policies**, and `anon` /
`authenticated` hold no grants. A ledger a client can write is not a ledger.

### What a backfilled row claims — and what it does not

No ledger had ever existed, and which of the ~380 pre-`2254` files actually ran
cannot be reconstructed. Object inspection is a guess: objects can arrive from a
later file, a hand-run statement, or the baseline dump. A wrong guess in either
direction is worse than an admission — marking an unapplied file "applied" hides
the exact failure this table exists to catch.

So `2254` seeded **every file that was on disk when it ran**, including itself,
as `applied_by = 'backfill'`, and such a row asserts exactly one thing:

> **This filename existed in `src/migrations/` at the moment `2254` ran.** It is
> *not* evidence that the file was ever applied to this database, and nothing
> verified that it was.

Their `checksum` is the literal string `backfill`, not a real hash. Hashing
today's bytes would produce a genuine sha256 of the wrong thing, and a
64-hex-character value in a column called `checksum` reads as "this is what ran".
The gate treats any checksum that is not 64 lowercase hex characters as
**unverifiable** and declines to compare it, rather than reporting ~380 false
mismatches on its first run — and it prints how many it skipped, so the silence
is visible.

**The ledger is authoritative from `2254` forwards, and only forwards.** In
particular the five unapplied migrations listed above are *inside* the backfill
set, because they are on disk; this gate will not catch them.
`check:missing-live-columns` remains the instrument for pre-ledger drift.

### What the gate reports

| Finding | Meaning | Exit |
|---|---|---|
| File on disk, no ledger row | An unapplied migration. The database does not represent this branch. | 1 |
| Ledger row, no file on disk | A renumber, rename or deletion after apply — the database ran something the branch cannot show you. `2220` was renumbered to `2253` on 2026-08-31, so this is not hypothetical. Fix by **updating** the row's filename, not deleting it. | 1 |
| Checksum mismatch | An **applied migration that was edited afterwards**. The database ran the old content; nothing will ever run the difference. Not a pending migration — re-applying an edited file may not be safe. | 1 |
| `schema_migration_ledger` absent | `2254` has not been applied to this database. | 1 |
| Missing credentials / API error | Cannot establish a result. It fails closed; there is no skip path. | 2 |

The gate imports `src/lib/ciSupabaseGuard.mjs` (the **strict** door) as its first
import, so it runs against the sanctioned CI project or exits 2. It deliberately
does *not* take `ciProdReadOnlyAuditGuard.mjs` even though everything it sends is
a `SELECT`: that capability is granted only to files listed in
`READ_ONLY_AUDIT_ENTRY_POINTS` in `scripts/check-guard-coverage.mjs`, and taking
it without adding the entry is the "import nobody notices" that list exists to
prevent. The cost is stated in the script's header: it cannot be pointed at
production.

## Prefix collisions

Migration files are applied in lexicographic order, so two files sharing a
numeric prefix have no defined order relative to each other. `check:migration-prefixes`
fails on any collision.

**Which file is applied is now answerable — see [The migration ledger](#the-migration-ledger).**
Ask `pnpm run check:migration-ledger` first. A `public.schema_migration_ledger`
row with `applied_by` `'ci'` or `'manual'` settles it outright; a row with
`applied_by = 'backfill'` does **not** — those were seeded by migration `2254`
and assert only that the filename existed before the ledger did. For a pre-`2254`
file the ledger has nothing to say, and the older method still applies: check
whether the objects the file creates exist in the live database. **Never renumber
a migration without settling this first** — renaming a file that has already been
applied does not change the database, it only makes the record wrong.

*(Superseded, kept because everything above `2254` still rests on it: verified
2026-08-09, no table matching `%migration%` existed in `public` or
`supabase_migrations`. Nothing recorded what had been applied, and object
inspection was the only available evidence.)*

### `2059` — both files applied; documented, not renumbered

| File | Verified live 2026-08-09 | Logged |
|---|---|---|
| `2059_content_distribution_stats.sql` | **Applied.** `content_distribution_stats` carries the four columns this file adds (`item_id`, `negative_signal_count`, `first_evaluated_at`, `last_updated_at`); the guarded `DO`-block defaults are all present (`content_type` → `'item'`, `content_id` → `gen_random_uuid()`, counters → `0`, `evaluation_complete` → `false`, `created_at`/`updated_at` → `now()`); `content_distribution_stats_item_id_idx` exists as a UNIQUE index; and `increment_distribution_stats(text, text, boolean, integer, double precision)` exists in `pg_proc`. | Yes — row dated 2026-08-01 |
| `2059_stamp_artwork_generation_source_placeholder.sql` | **Applied.** `stamp_artwork_versions_generation_source_check` exists as a *named* constraint whose definition is exactly `generation_source = ANY (ARRAY['ai_generated','admin_upload','placeholder','recomposed'])`. The pre-migration state was an unnamed inline check permitting only the first two values, so both the rename and the two added values are this file's work. | **No — applied but never logged.** Added by this entry. |

Both are applied, so there is no unapplied file to renumber and the collision is
permanent. It is also harmless: the two files touch entirely unrelated objects
(`content_distribution_stats` and its RPC vs. a check constraint on
`stamp_artwork_versions`), neither reads or depends on the other, so their
relative order is immaterial on a fresh replay.

Prefix `2059` is therefore recorded in `src/migrations/SHARED_PREFIXES.json`,
which `src/scripts/checkMigrationPrefixes.ts` reads. That allowlist matches on the **exact
file set**: a third file taking prefix `2059` fails the check like any other
collision (proven, not assumed — see below). It excuses only the pair that was
investigated.

### `2089` — both files applied; documented, not renumbered

Two agents worked `bughunt-20260805` concurrently on 2026-08-14 and both took
prefix `2089` within hours of each other. Neither file could see the other until
both had merged, so this was not a missed check — it was a genuine race that only
becomes visible after the second merge.

| File | Verified live 2026-08-14 | Applied by |
|---|---|---|
| `2089_revoke_post_media_public_read.sql` | **Applied.** `pg_policies` shows `post_media_storage_public_read` ABSENT on `storage.objects`, and `pnpm run audit:post-media-public-read` exits 3 (AFTER state) with anonymous GET 400 / LIST 0 and the signing control still 200. | Unit C, via the Management API |
| `2089_media_assets_ready_requires_dimensions.sql` | **Applied.** `pg_constraint` shows `media_assets_ready_has_dimensions` on `public.media_assets` with `convalidated = false` — exactly what its `NOT VALID` clause produces, and distinguishable from a validated constraint that some other change might have added. | The other agent |

**Both verified applied BEFORE documenting**, because the rule this repo prints
is *"renumber the one that has NOT been applied"*, and documenting instead of
renumbering is only correct when both have been. At the time, with no ledger, the
filename was the only record that a migration ran; renaming an applied one would
make that record wrong. `public.schema_migration_ledger` is that record now, but
only for what happened after `2254`, so for this pre-ledger pair the filename is
still it.

The collision is harmless on replay: the two files touch entirely unrelated
objects — an RLS policy on `storage.objects` versus a `CHECK` constraint on
`public.media_assets` — and neither reads or depends on the other, so their
relative order is immaterial.

Prefix `2089` is recorded in `src/migrations/SHARED_PREFIXES.json`, which
`src/scripts/checkMigrationPrefixes.ts` matches on the exact file set: a
third file taking `2089` fails the check like any other collision.

**The general lesson, since this is the second documented collision:** numeric
prefixes allocated by two writers who cannot see each other's uncommitted work
will collide, and no amount of care by either writer prevents it. The check
catches it after the fact, which is the correct place to catch it — but a repo
with concurrent agents should expect this class of entry to keep accumulating.

### `4075` and `4076`: one file of each pair is PR 827's, and all four keep their names

| PR 827, recorded on shared CI | Release |
|---|---|
| `4075_discovery_shadow_event_retention.sql` | `4075_distribution_stats_classify_enum.sql` |
| `4076_creator_booking_rate_publication.sql` | `4076_place_contributor_stamp_tiers.sql` |

The two histories were written on separate branches, and the files of a pair touch different objects. On
2026-12-19 the owner decided to keep every name (decision D2 in
`docs/qualification/migration-crosswalk-dec18/README.md`). PR 827's files are not in this tree yet.

These are the only numbers the planner may apply twice in one batch. `SHARED_PREFIXES.json` marks them
`apply_together`, and `assertUnambiguousOrder()` in `scripts/src/apply-migrations.ts` accepts exactly these four
names, in filename order. It refuses a third file with either number, also when that file is only on disk or only
in the ledger. `2059` and `2089` are not marked, so the planner would still refuse them if both were pending.

Adding a pair with `apply_together` needs an owner decision, a replay that runs both files in filename order, and
a change to the test that pins the four names (`scripts/src/migration-order-overrides.test.ts`).

### The gate

`check:migration-prefixes` was a registered script that **nothing ran** — it was
not in `run-all-checks.sh`, not in `.replit`, and not in any other workflow. It
had been passing by not running while this real collision sat in the tree. It is
now wired into `run-all-checks.sh`, so it runs under `pnpm run check:all` and the
`api-checks` workflow.

Verified 2026-08-09 against the aggregate command, not the script in isolation:

| Scenario | `pnpm run check:all` |
|---|---|
| Documented `2059` pair only | **exit 0** — `PASSED (252 file(s), 1 documented collision(s))` |
| New duplicate prefix (`0184`) added | **exit 1** — `✘ FAILED: check:migration-prefixes`, names both `0184` files |
| Third file added at documented prefix `2059` | **exit 1** — allowlist does not mask it; names all three files |
| Fixtures removed | **exit 0** |

## What `audit:schema` can and cannot establish about privileges

Recorded here because it was got wrong once, in writing, in two migration headers — and because the wrong version prescribed a fix that would have left the real gap open while looking addressed.

**It DOES model table grants.** `auditMigrationsVsLive.ts:697-719` parses `GRANT <privs> ON <table> TO <role>` out of every migration and checks each claim against `information_schema.role_table_grants` (`isMissing` case `"grant"`, `:782`). Any statement that it "compares objects, not privileges" is false.

**What it performs is a PRESENCE check, and the claim model is ONE-DIRECTIONAL BY CONSTRUCTION.** A migration states what it *grants*. It has no way to state what a role must **not** hold. So:

| | |
|---|---|
| can establish | every grant a migration claimed is present |
| **cannot establish** | that no *other* privilege is held — **excess privilege is unrepresentable, not merely unchecked** |
| `REVOKE`, since 2026-12-27 | ends an older promise: a grant on a table that a later file takes back is not asked for, if the ledger records that file and the `REVOKE` is a plain statement (`lib/withdrawnTableGrants.ts`). A file that `ORDER_OVERRIDES.json` skips promises nothing. The four privileges of owner decision D1 are the one exception to this table: where their files are recorded, holding one fails the audit. Function grants, dropped or renamed objects and a `REVOKE` inside a `DO` block are still not modelled |

That distinction is the whole point. "Unchecked" implies a more thorough `audit:schema` would close it; **"unrepresentable" means no amount of thoroughness will**, because the input language has no sentence for the assertion.

**The case that proved it.** Migration `2092` claimed `service_role.insert` and `service_role.select`. Both were present. `audit:schema` reported nothing and **was correct to**. The live catalog nonetheless read `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE`, because Supabase's default privileges on `public` grant ALL at `CREATE TABLE` and `2092` never revoked from `service_role`. The append-only guarantee D7=A rests on was held up by the UPDATE trigger alone, and nothing in the system could say so.

**Which is why `audit:shadow-append-only` is not redundant with a better `audit:schema`.** It asserts an **exact** privilege set — the only form of the question that answers *"can this table be mutated"*. Presence checks answer a different question, and answer it correctly.

The general lesson, for the next table whose correctness is a privilege claim: **a migration comment asserting a constraint is not a constraint.** Either the catalog is asserted against directly, or the claim is decoration.

## Discovery shadow table — 2092 / 2093 / 2094

All applied. This section is kept because the apply exposed two things worth not re-learning: that the CI project needs its own apply, and that a migration comment asserting a privilege constraint is not a constraint. `audit:schema` reports each one as drift, and that report is **correct** — it is the intended state until an operator applies the file. These are not allowlisted: an allowlist entry asserts *"reviewed and deliberately not applied"*, and these are the opposite.

### `2092` / `2093` / `2094` — ALL APPLIED, both projects, 2026-08-15

Applied in order `2092` → `2093` → `2094`; 2093 and 2094 both alter the table 2092 creates. Operator-applied, each returning `[]`.

| Project | Ref | Applied |
|---|---|---|
| Production | `ajrurzioarfkagpuxfnb` | `2092` (earlier), then `2093`, `2094` |
| Sanctioned CI | `hwokxgbmezheskbzskfr` | `2092`, `2093`, `2094` |

**Both projects were needed, and that is worth remembering.** CI's `schema drift · migrations vs live` job runs against the **sanctioned CI project**, never production — the read-only audit guard refuses production inside CI by design. A production-only apply leaves CI red, and the failure looks identical to "not applied anywhere". Run [31863060712](https://github.com/portava/portava.app/actions/runs/31863060712) is the recorded instance: it reported `missing table discovery_shadow_serves` *after* the production apply.

**Verified 2026-08-15, both projects, exit 0 on both commands:**

```
pnpm run audit:schema                 # 280 files, 4063 claimed objects, no missing objects
pnpm run audit:shadow-append-only     # service_role: INSERT, SELECT only; RLS on; 3/3 triggers
```

Production also verified by the operator directly: 0 rows, 27 columns (2094's cohort pair present), and `service_role` privileges reading **exactly** `[INSERT, SELECT]`. The `2092` grant discrepancy is closed — the file's claim and the live catalog now agree, and the append-only property no longer rests on the trigger alone.

### `2092_discovery_shadow_serves.sql` — applied, with a corrected header

P1 Stage 2, operator ruling **D7=A**. Creates the append-only table holding shadow-mode comparisons: what legacy served vs what PDE would have served, per request.

| | |
|---|---|
| status | **Applied, both projects**, 2026-08-15 |
| correction | ⚠ **The grants it documents did not land.** `service_role` held all seven privileges, not INSERT+SELECT — Supabase default privileges on `public` grant ALL at CREATE TABLE, and 2092 revoked from PUBLIC/anon/authenticated but never from `service_role`. anon and authenticated DID end up holding nothing. Repaired by **2093**; the file header carries a dated correction rather than a rewrite |
| missing | table `discovery_shadow_serves`; function `discovery_shadow_serves_append_only`; indexes `_key_observed_at`, `_serve_point_observed_at`, `_user_id`; policies `service_role_insert_…`, `service_role_read_…`; triggers `discovery_shadow_serves_no_update`, `discovery_shadow_serves_no_update_stmt` |
| effect of applying | **Behaviour-preserving.** It creates an empty table nothing currently reaches — `DISCOVERY_ENGINE_MODE` resolves to `legacy`, so no code path writes here |
| enabling shadow | A **separate, later, deliberate** step. Applying this migration does not enable anything |
| retention | 90-day window, no reaper. See `docs/ops/retention-policy.md` |

**Why it is staged rather than applied ahead of its writer.** The table lands in the same change as the only code that writes to it. Creating it earlier would buy nothing and would leave an empty table in production with no observable purpose; the earlier attempt was reverted for exactly this reason (`c7bd5528f`).

**Verify after applying** — expect `t` on both, then eight rows, then exit 0:

```sql
SELECT to_regclass('public.discovery_shadow_serves') IS NOT NULL AS tbl,
       (SELECT relrowsecurity FROM pg_class
         WHERE oid = to_regclass('public.discovery_shadow_serves')) AS rls;
-- expect: t, t

SELECT 'index'   AS kind, indexname AS name FROM pg_indexes
  WHERE schemaname='public' AND tablename='discovery_shadow_serves'
UNION ALL
SELECT 'policy',  policyname FROM pg_policies
  WHERE schemaname='public' AND tablename='discovery_shadow_serves'
UNION ALL
SELECT 'trigger', tgname FROM pg_trigger
  WHERE tgrelid = to_regclass('public.discovery_shadow_serves') AND NOT tgisinternal
ORDER BY 1, 2;
-- expect: 3 index + 2 policy + 3 trigger (the PK index also appears; the third trigger is 2093's TRUNCATE guard)
```

Confirmed 2026-08-15: `pnpm run audit:schema` → **exit 0** on both projects.

**Verify the append-only property directly**, since it is the entire ground of D7=A. The statement-level trigger exists so this check writes nothing — `WHERE false` matches no row, and a row-level trigger alone would let it succeed silently:

```sql
UPDATE discovery_shadow_serves SET category = 'x' WHERE false;
-- expect: ERROR ... is append-only (operator ruling D7=A): UPDATE is not permitted

TRUNCATE discovery_shadow_serves;
-- expect: ERROR ... is append-only (operator ruling D7=A): TRUNCATE is not permitted
```

Both write nothing. `WHERE false` matches no row, and `TRUNCATE` aborts before it empties anything — the statement-level triggers exist precisely so these checks cost nothing. **A property that can only be verified by writing into production is a property nobody verifies.**

### `2093_discovery_shadow_serves_grants.sql` — applied 2026-08-15

Repairs the privilege set 2092 claimed but did not establish.

| | |
|---|---|
| status | **Applied, both projects**, 2026-08-15. Verified: `service_role` now reads exactly `INSERT, SELECT` |
| what it does | `REVOKE ALL ... FROM service_role` then `GRANT INSERT, SELECT`; re-asserts the PUBLIC/anon/authenticated revokes; adds a `BEFORE TRUNCATE` trigger |
| why the TRUNCATE trigger | TRUNCATE was in the leaked privilege set and it empties the table **without firing either UPDATE trigger and without producing a DELETE**. The grants now remove it; the trigger is there because the grants already drifted once, silently, from schema defaults, on this exact table |
| not changed | `postgres` still holds ALL — it owns the table and can re-grant itself, so revoking buys the appearance of a constraint, not the constraint |
| effect | None. 0 rows, mode is `legacy`. It narrows what a role may do to a table nothing writes to |

### `2094_discovery_shadow_serves_cohort.sql` — applied 2026-08-15

Adds `cohort_reason text` and `cohort_bucket smallint` (both nullable).

| | |
|---|---|
| status | **Applied, both projects**, 2026-08-15. Verified: production column count 25 → 27 |
| why | D6=A rows (internal accounts) and D6=B rows (hashed sample) are **different populations** and must not be pooled. Without this column the only way to tell them apart is to remember what `metadata.cohort` said the day each row was written |
| why now | The table holds 0 rows. Adding it later would create a NULL population that can never be attributed — the exact gap the column closes, introduced by closing it late |
| why nullable | NULL has one meaning: written by a code path predating this column. Zero such rows exist, so NULL should never appear; a `NOT NULL` default would hide it behind a plausible value |

### `2095_discovery_place_photos.sql` — **STAGED, NOT APPLIED**

Creates `discovery_place_photos`: the persisted canonical resolved photo for a
place (`place_key` PK, `source`, `photo_url`, `photo_ref`, `resolved_at`,
`expires_at`, `invalid_at`), one index on `expires_at`, RLS on, no client grants.

| | |
|---|---|
| status | **NOT APPLIED. Staged for the operator**, ruled to be applied immediately after the republish verifies: [`discovery/place-photo-persistence-migration-staging.md`](discovery/place-photo-persistence-migration-staging.md). Four phases — before-state, apply via the **Supabase Management API** (psql is firewalled from this workspace), after-state + schema verification, and **one real end-to-end photo-resolution and persistence proof**. **Do not mark this row applied until phases 3 AND 4 both pass against the live database** — this file's own warning is that "applied" claims here are not authoritative, and a created table proves a migration ran, not that a photo was ever stored |
| why | Discovery re-resolves the FSQ → Google → artwork chain **per card, per viewer**. Nothing is stored, so the same external work is paid again for every reader of the same place. Ruled **enabling infrastructure, not a new product feature**: the chain is already approved behaviour, so storing its winner adds none |
| why a new table | `discovery_places` holds place RECORDS, and the overwhelming majority of OSM places served have no row there. Writing place rows to hang a photo off them would build a place corpus as a side effect — the explicitly forbidden outcome. This table holds a photo and nothing else. `discovery_cache` was also rejected: it is a 2-hour cache keyed by search query, and a photo is neither query-scoped nor 2-hour-lived |
| why `photo_ref` exists | Google's media URL embeds the API key. Persisting the rendered URL would store a credential and produce a dead link on the next rotation — and a dead image renders as "no photo", indistinguishable from never having resolved one. Google rows store the photo resource name; the URL is minted per read |
| effect while unapplied | **None, by design.** Every store call fails and degrades to "no stored photo", which is exactly today's behaviour. The code is merged and inert; applying this is what turns it on |
| undo | `DROP TABLE IF EXISTS public.discovery_place_photos;` — nothing depends on it, and the cost is one re-resolve per place |

**Verify all three at once** — after applying, `pnpm run audit:schema` exits 0 and:

```
pnpm run audit:shadow-append-only     # exit 0; grants, RLS and both UPDATE triggers
```

That second command is new. `audit:schema` **does** model table grants — it checks that each grant a migration *claims* is present. What it cannot do is check the privilege set is **exactly** what was claimed: it does not see excess privilege, apart from the four of owner decision D1. 2092 claimed `service_role.insert` and `service_role.select`, both were present, five more were too, and the audit was correct to report nothing. `audit:shadow-append-only` asserts the exact set instead.

## Automated audit

The full audit is committed as `artifacts/api-server/src/scripts/auditMigrationsVsLive.ts`. Run it on demand from `artifacts/api-server`:

```
pnpm run audit:schema                     # canonical chain (src/migrations/)
pnpm run audit:schema -- --include-legacy # also audit the legacy migrations/ dir
```

It parses every migration file for the objects it claims (tables and every column declared in their `CREATE TABLE` bodies, `ALTER TABLE … ADD COLUMN` columns, functions, indexes, policies, enums/enum values, table-scoped triggers, views) and diffs them against the live schema via the Supabase Management API (requires `SUPABASE_URL` and `SUPABASE_ACCESS_TOKEN`). Exit 0 = clean, 1 = missing objects (listed per file), 2 = env/API error. Run it after applying any migration, and whenever "column/relation does not exist" errors appear in production.

Encoded gotchas: triggers are checked via `pg_trigger` (TRUNCATE triggers are invisible to `information_schema.triggers`); tables match views too (legacy `buddy_*` compat views); `0050` and `0105` are skipped (superseded/drifted); an allowlist (in the script, with per-entry comments) covers columns where the migration files are wrong vs live — renamed (`feature_flags.key`→`flag`, `highlights.user_id`→`owner_id`, `user_location_state.latitude`→`lat`, `passport_stamps.earned_at`→`awarded_at`, …) or dropped (`tags.tagged_at`, `highlights.trip_id`, …); all verified against live 2026-07-17. The legacy `artifacts/api-server/migrations/` chain diverges heavily from live and is only audited with the opt-in flag.

## Conditional DDL blocks — a class `audit:schema` cannot see

`auditMigrationsVsLive.ts` answers one question: *does every object named by the
migration files exist live?* It parses `CREATE TABLE`/`VIEW`/`FUNCTION`/`INDEX`/
`POLICY`/`TYPE`/`TRIGGER` and `ALTER TABLE … ADD COLUMN`. Two things follow, and
both bit us:

1. **`ENABLE ROW LEVEL SECURITY` and `GRANT` are not objects.** There are 269
   `ENABLE ROW LEVEL SECURITY` and 19 `GRANT` statements in `src/migrations/`,
   and the audit models none of them. A table can be missing RLS forever and the
   audit stays green.
2. **The audit does not model conditional execution.** A statement wrapped in
   `IF <precondition> THEN …` that was skipped because the precondition was false
   is indistinguishable, to this tool, from one that ran.

Where the guard tests *the object being created* (`IF NOT EXISTS (SELECT 1 FROM
pg_policies WHERE policyname='x') THEN CREATE POLICY x`) there is no blind spot —
the object is declared and the audit checks it. Roughly 60 such blocks across 19
files are fine and need no attention.

The blind spot is guards that test a **precondition**, i.e. something other than
the statement's own target:

| Shape | Where | Count |
|---|---|---|
| `IF to_regclass('public.X') IS NOT NULL THEN` | `2070_rls_hardening.sql` (12), `2071_feature_flags_deny_anon.sql` (1) | 13 |
| `EXCEPTION WHEN undefined_table/undefined_column THEN NULL` | `2033_rls_hardening.sql` (9), `2054_backfill_stamp_country_from_city.sql` (1) | 10 |
| `IF EXISTS (SELECT … pg_tables/pg_class)` around a seed or view | `0062_notifications_schema.sql`, `0147_buddy_bookings_compat_view.sql` | 2 |
| dynamic column probe → `format()` + `EXECUTE` | `2033_rls_hardening.sql` §9 | 1 |

**A false guard is not a deferral. It is a statement that never ran and will
never retry** — creating the object later does not re-trigger the block, because
nothing re-runs the migration.

Swept against production and portava-ci, 2026-08-10. Exactly one had actually
misfired: `post_event_links`. See below.

### `post_event_links` — RLS, and why it shipped as one change set

`2070_rls_hardening.sql:89-95` enables RLS on `post_event_links` behind
`IF to_regclass('public.post_event_links') IS NOT NULL`. The table did not exist
when 2070 ran, so the block was a no-op — and creating the table on portava-ci
left it with `relrowsecurity = false`, a table with no RLS in a project whose
anon key ships in the mobile app.

Re-running that one idempotent `DO` block fixed it (`relrowsecurity = true`,
verified). It has **no policies**, which is 2070's deliberate deny-all posture
for a server-only table: the service-role client bypasses RLS, every other role
gets zero rows.

**The production change set for `post_event_links` is therefore four objects, not
three: the table, both indexes, and the RLS enable.** Applying the first three
without the fourth reproduces the same gap on production.

## Replay-fidelity breaks — migrations that CANNOT be replayed as written

Distinct from the allowlist above. An allowlist entry says "the file claims an
object that live does not have, and that is explained." An entry here says
something stronger: **the file's own SQL would fail or produce a different
object if it were run against the current schema.** These are the concrete
reason a fresh project must be restored from a production dump rather than
rebuilt by replaying `src/migrations/*.sql` — see `docs/ci/BOOTSTRAP.md` §1.

### `0026_highlights.sql` — references two columns the live table does not have

Verified against production and portava-ci, 2026-08-10. Live `highlight_replies`
is exactly:

```
id, highlight_id, replier_id, thread_id, created_at
```

The file declares and depends on `user_id` and `deleted_at`, neither of which
exists:

| File says | Live reality |
|---|---|
| `CREATE POLICY "users_view_highlight_replies" … USING (deleted_at IS NULL)` | no `deleted_at` column → statement fails |
| `CREATE POLICY "users_delete_own_reply" … USING (auth.uid() = user_id)` | no `user_id`; live policy of that name reads `auth.uid() = replier_id` |
| `CREATE POLICY "users_insert_highlight_reply" … WITH CHECK (auth.uid() = user_id)` | no `user_id` |

So 0026 **was** applied — the table and two of its three policies exist live —
but what was applied differs from what the file now says, and the file has since
drifted from it. Replaying 0026 today errors on the first policy.

**Do not "fix" 0026.** It is an applied migration; rewriting it would make the
record less accurate, not more, and nothing here can distinguish "applied" from
"applied in an earlier form" — `0026` predates the ledger, so its only row is a
`'backfill'` row, which asserts file existence and nothing else (see *Prefix
collisions* and *The migration ledger* for the same reasoning). For files applied
*after* `2254` this exact question is what the ledger's `checksum` column answers:
a mismatch means the file was edited after it ran. The live objects are correct as they stand:
`users_view_highlight_replies` is superseded by `hreplies_select` (2033 creates
it and then drops it again in the same file), and the two surviving policies key
on `replier_id`. Recorded here so the next person to consider a replay knows it
will not work and why.

| Migration | Description | Applied |
|-----------|-------------|---------|
| `20260801_e2ee_devices.sql` | Creates `devices` table (id, user_id→profiles, platform, public_key nullable, key_package_count, device_fingerprint, created_at, last_seen_at); indexes on user_id and (user_id, public_key) WHERE non-null; RLS enabled. Tracks per-install cryptographic identity for E2EE (Phase E-0). Applied via Management API. | 2026-08-01 |
| `20260802_e2ee_key_packages.sql` | Creates `key_packages` table (id, device_id→devices ON DELETE CASCADE, key_package_b64, created_at); index on (device_id, created_at ASC); RLS enabled. Stores one-shot MLS KeyPackages for E2EE group formation (Phase E-1). Applied via Management API. | 2026-08-01 |
| `2035_admin_access_log.sql` | Creates `admin_access_log` table (id, admin_id→auth.users, record_type, record_id, reason nullable, action_taken default 'view', timestamp); CHECK constraints on record_type IN ('profile','event','trip','gps_event','check_in') and action_taken IN ('view','export','expand'); indexes on admin_id and timestamp; RLS enabled. Audits every admin read of private entities. Applied via Management API. | 2026-08-01 |
| `2059_content_distribution_stats.sql` | Table pre-existed live with older schema (content_id, creator_id, unique_viewers, opens, dwell_time_ms, saves, shares, comments, positive_actions, negative_actions, last_impression_at, evaluation_complete). Added missing columns via ALTER TABLE: item_id TEXT, negative_signal_count INTEGER DEFAULT 0, first_evaluated_at TIMESTAMPTZ, last_updated_at TIMESTAMPTZ DEFAULT NOW(). Also creates `increment_distribution_stats` RPC (atomically increments counters and recomputes underexposure_status). Applied via Management API. | 2026-08-01 |
| `2059_stamp_artwork_generation_source_placeholder.sql` | Shares prefix 2059 — see "Prefix collisions" above. Drops the unnamed inline check on `stamp_artwork_versions.generation_source` (which allowed only `ai_generated`, `admin_upload`) and re-adds it as the named constraint `stamp_artwork_versions_generation_source_check` allowing `ai_generated`, `admin_upload`, `placeholder`, `recomposed`. Required by the placeholder-provider detection feature, which writes `generation_source = 'placeholder'`. **Backfilled entry:** applied but never logged; confirmed live 2026-08-09 via `pg_get_constraintdef`, so the original apply date is unknown. | logged 2026-08-09 (applied earlier) |
| `2060_ranking_debug_samples.sql` | Table pre-existed live with older schema (content_id, final_score, score_components, ranking_version, surface, sampled_at). Added missing columns via ALTER TABLE: item_id TEXT, session_id TEXT, components JSONB DEFAULT '{}', explanation_key TEXT. Also creates sampled_at DESC and surface indexes. Applied via Management API. | 2026-08-01 |
| `2061_ranking_config_audit_log.sql` | Creates `ranking_config_audit_log` table (id, config_key, changed_by_user_id→auth.users ON DELETE SET NULL, old_value JSONB, new_value JSONB, changed_at); indexes on (config_key, changed_at DESC) and changed_by_user_id; RLS enabled. Audit trail for PATCH /admin/ranking/config/:key. Applied via Management API. | 2026-08-01 |
| `2062_place_votes.sql` | Creates `place_votes` table (user_id→profiles ON DELETE CASCADE, entity_type CHECK IN ('place','gem'), entity_id TEXT, vote CHECK IN ('worth_it','skip_it'), created_at); PRIMARY KEY (user_id, entity_type, entity_id); index on (entity_type, entity_id); RLS with authenticated own-row policy. Worth-It / Skip-It votes for discovery_places and hidden_gems. Applied via Management API. | 2026-08-01 |
| `0102_safe_return_single_session.sql` | Partial unique index `safe_return_sessions_one_open_per_user` on `safe_return_sessions(user_id) WHERE status IN ('pending','active')`. **Audit 2026-07-17:** was never applied and never documented here — the `safe_return_sessions` table itself was missing live; applied legacy `0040_safe_return.sql` (with `feature_flags.flag` column fix) and then this index via Management API. | 2026-07-17 |
| `0107_compass_analytics_onboarding.sql` | Creates `compass_analytics_events` and adds onboarding columns to `compass_settings`. **Audit 2026-07-17:** was never applied and never documented here; applied via Management API. | 2026-07-17 |
| `0107_portava_featured.sql` | Creates `portava_featured_category` enum, `portava_featured` table (post_id, category, status, approved_by, featured_at, permission timestamps), 4 indexes, and `profiles.featured_count` column. Applied via Management API. Seeded 5 top @Portava posts (status=live) across best_photo/best_adventure/best_hidden_gem/best_restaurant categories so the Discovery carousel is populated for all users. **Verify:** `SELECT COUNT(*) FROM portava_featured WHERE status = 'live';` — should return 5. | 2026-07-28 |
| `0115_max_members_atomic_guard.sql` | Creates `enforce_trip_max_members` trigger function (concurrency-safe cap on trip member inserts). **Audit 2026-07-17:** was never applied and never documented here; applied via Management API. | 2026-07-17 |
| `0116_post_hides.sql` | Creates `post_hides` table (user_id+post_id, RLS, indexes) for per-user feed hiding. **Audit 2026-07-17:** was never applied and never documented here; applied via Management API. | 2026-07-17 |
| `0148_memories_location.sql` | Adds nullable location columns to `memories` for Memory location tagging: `location_city` text, `location_country` text, `location_lat` numeric, `location_lng` numeric, `canonical_location_id` uuid (mirrors the `posts` table shape; `memories.place_id` text already existed). Applied via Supabase Management API. | 2026-07-17 |
| `0147_buddy_bookings_compat_view.sql` | Creates `buddy_bookings` compatibility view over `rent_buddy_bookings` (id, buddy_id, traveler_id, package_id, trip_id, booking_date, start_time, duration_h, group_size, city, category, notes, payment_mode, totals, status, lifecycle timestamps). The rent_buddy rebuild created compat views for every legacy `buddy_*` relation except `buddy_bookings`, which `src/routes/pulse.ts` still queries — this closes that gap. Applied via Supabase Management API. | 2026-07-17 |
| `0140_trips_reminder_retry_count.sql` | Adds `reminder_retry_count INTEGER NOT NULL DEFAULT 0` to `trips`. Tracks how many times the crash-recovery sweep has attempted to re-send a reminder that was claimed but never delivered. Applied via Supabase Management API. | 2026-07-17 |
| `0139_trips_reminder_delivered_at.sql` | Adds `reminder_delivered_at TIMESTAMPTZ` (nullable) to `trips`. Completion marker for the 24h trip-tomorrow reminder; set after the push is sent, used with `reminder_sent_at` to detect crash-between-claim-and-send and re-queue. Applied via Supabase Management API. | 2026-07-17 |
| `0102_universal_stamp_catalog.sql` (supabase/migrations) | Creates five tables: `universal_stamp_catalog` (canonical stamp entries, unique on (canonical_location_key, stamp_type), status pending_artwork/approved/rejected/archived), `stamp_artwork_versions` (AI/admin artwork candidates, FK to catalog, deferred FK back via `fk_catalog_active_version`), `stamp_generation_queue` (AI artwork job queue with locking; one active job per catalog entry via partial unique index), `stamp_admin_audit_log` (append-only admin actions), `stamp_reconciliation_log` (links existing stamps to catalog entries). Adds nullable `catalog_id uuid → universal_stamp_catalog(id)` to both `passport_stamps` and `user_stamps` with indexes. RLS on all five tables: service_role full access; authenticated users can SELECT approved catalog entries and approved artwork versions. Also creates `stamp-artwork` storage bucket (public) with public-read and service-role-write policies. Applied via Supabase Management API; reconciliation script (`artifacts/api-server/src/scripts/reconcileStampCatalog.ts`) run twice (idempotent): 3 catalog entries created, 9/10 user_stamps linked (1 row has no country/city — unresolvable), 3 generation jobs queued. | 2026-07-16 |
| `0120_passport_section_order.sql` | Adds `passport_section_order TEXT[]` (nullable) to `profiles` — owner's preferred passport section order (`identity`, `stamps`, `highlights`, `tabs`, `dossier`); NULL = canonical order. Read/written by GET/PATCH `/api/me/profile`; visitor/public views never read it. | 2026-07-15 |
| `0119_toggle_flag_atomic.sql` | Creates `toggle_feature_flag_with_audit(p_flag, p_new_enabled, p_changed_by_id)` SECURITY DEFINER plpgsql function; performs UPDATE feature_flags + INSERT feature_flag_audit_log in one transaction with row-level locking (FOR UPDATE); raises P0002 if the flag doesn't exist; called by PATCH /admin/feature-flags/:flag so the toggle and audit row are always atomic. | 2026-07-07 |
| `0118_feature_flag_audit_log.sql` | Creates `feature_flag_audit_log` table (`id BIGSERIAL PK`, `flag TEXT → feature_flags(flag) ON DELETE CASCADE`, `changed_by_user_id UUID → auth.users(id) ON DELETE SET NULL`, `old_enabled BOOLEAN`, `new_enabled BOOLEAN`, `changed_at TIMESTAMPTZ DEFAULT NOW()`); indexes on `(flag, changed_at DESC)` and `changed_by_user_id`; RLS enabled with no public policies (service-role only). | 2026-07-06 |
| `0114_add_max_members_to_trips.sql` | Adds nullable `max_members INTEGER` column to `trips`. NULL means no member cap. When set, the invite-link accept handler returns 410 gone before claiming a slot if the accepted-member count has reached the limit. | 2026-07-05 |
| `0010_trip_plan.sql` | Creates `trip_plan_items` table with RLS policies (select/insert/update for trip members/owners) and a partial unique index on `(trip_id, source_type, source_id)` | 2026-06-21 |
| `0011_message_type.sql` | Adds `msg_type` (default `'text'`) and `subtype` columns to `messages`; partial index on `subtype` | 2026-06-21 |
| `0012_daily_briefs.sql` | Creates `daily_briefs` table with per-user/per-day uniqueness constraint and RLS (users read own rows only); service role handles all writes | 2026-06-21 |
| `0013_daily_briefs_cleanup.sql` | `daily_briefs_brief_date_idx` index on `daily_briefs(brief_date)` — keeps the nightly purge DELETE fast as the table grows | 2026-06-21 |
| `0014_profile_about_me.sql` | Adds `spoken_languages`, `default_language`, `travel_styles`, `travel_pace`, `budget_style`, `travel_group_style`, `looking_for`, `comfort_level`, `availability_tags`, `planning_style`, `public_social_links` to `profiles` | 2026-06-22 |
| `0015_blocks.sql` | Creates `blocks` table (blocker_id, blocked_id, unique constraint, RLS) and `is_blocked(a, b)` SECURITY DEFINER helper function | 2026-06-22 |
| `0016_thread_reads.sql` | Adds `last_read_at timestamptz` to `message_thread_members`; index for unread-count queries | 2026-06-22 |
| `0017_job_health.sql` | Creates `job_health` table (primary key: `job text`) to persist background-job last-run timestamps; used by `GET /api/healthz/cleanup` to report `cleanupHealthy` across server restarts | 2026-06-22 |
| `0018_preferred_language.sql` | Adds `preferred_language` (nullable text, BCP-47) to `profiles`; overrides `preferred_message_language` in the translation pipeline when set | 2026-06-22 |
| `0019_proposed_time.sql` | Adds `proposed_time TIME` (nullable) to `meetup_time_options` — stores exact HH:MM per time-poll slot alongside the coarse time_block | 2026-06-22 |
| `0020_notifications_inbox_viewed.sql` | Adds `notifications_inbox_viewed_at timestamptz` to `profiles`; used by `GET /api/me/unread-counts` to compute unread notification badge count | 2026-06-21 |
| `0021_plan_edit_permission.sql` | Adds `plan_edit_permission` column to `trips` (enum: `owner_only \| all_members \| specific_members`, default `all_members`) and creates `plan_editors` join table with RLS; used by plan permission system | 2026-06-22 |
| `0022_availability_nudges.sql` | Creates `availability_nudges` table (sender_id, recipient_id, trip_id, nudge_date, sent_on); UNIQUE(recipient_id,trip_id,sent_on) rate-limits to one nudge per recipient per trip per day; RLS: recipients read own rows | 2026-06-22 |
| `0023_push_tokens.sql` | Adds `expo_push_token TEXT` to `profiles`; stores Expo push token per device so the API server can send push notifications | 2026-06-22 |
| `0024_post_engagement.sql` | Creates `posts_likes` (post_id+user_id unique, RLS) and `posts_comments` (body, soft-delete, RLS) tables; adds `like_count`, `comment_count`, `share_count` integer columns (DEFAULT 0) to `posts` | 2026-06-22 |
| `0025_location_system.sql` | Creates `user_location_state` (per-user GPS/manual-city upsert, unique on user_id, RLS) and `passport_stamps_gps` (GPS-earned stamp events, unique on user+type+country+city, RLS) tables; adds `location_source`, `stamp_city/country/label/unlocked_at` columns to `postcards` if it exists | 2026-06-22 |
| `0026_highlights.sql` | Creates `highlights`, `highlight_views`, `highlight_likes`, `highlight_replies`, `highlight_reports` tables with RLS; visibility enum (public/travelers_nearby/circle_only/trip_only/private); 24h default expiry, soft-delete, view/like/reply/report engagement **Correction 2026-07-17:** RLS policies + owner index were missing live; applied via Management API adapted to the live schema (`highlights.owner_id` not `user_id`, `highlight_replies.replier_id`, no `deleted_at` on replies). | 2026-06-22 |
| `0028_highlights_last_viewed.sql` | Adds `highlights_last_viewed_at timestamptz` to `profiles`; updated by `POST /api/me/highlights/mark-viewed`; used by `GET /api/me/unread-counts` to compute `newHighlights` badge count | 2026-06-26 |
| `0029_discovery_places.sql` | Creates `discovery_places` table (id, city, name, place_type, category, neighborhood, blurb, image_url, submitted_by→profiles, saved_count, tag, note, rating, source, status, verified, created_at); RLS (public read, auth insert/update/delete own); indexes on city, place_type, created_at; used by `GET /api/discovery/community` | 2026-06-26 |
| `0032_location_preferences.sql` | Creates `location_preferences` table (user_id PK→profiles, location_mode enum, sharing_paused, pulse/discovery visibility enums, safe_return_enabled, trusted_circle_share, hotel_blur_enabled, updated_at); RLS (users manage own row) | 2026-06-26 |
| `0033_location_sessions.sql` | Creates `location_sessions` table (id, user_id, session_type enum, started_at, ended_at, resolved_city/country, trip_id, plan_item_id, metadata); RLS (users manage own rows, service-role all) | 2026-06-26 |
| `0034_geo_zones.sql` | Creates `geo_zones` table (id, name, zone_type enum, center_lat/lng, radius_meters, polygon_geojson, country_code, city, created_by→profiles, is_system, metadata); RLS (public read, auth create own, service-role all) | 2026-06-26 |
| `0035_plan_geofences.sql` | Creates `plan_geofences` table (id, trip_id→trips, plan_item_id→trip_plan_items, zone_id→geo_zones, trigger_type enum, notify_members bool, message_template, last_triggered_at); RLS (trip members read/manage) | 2026-06-26 |
| `0036_pulse_geo_tags.sql` | Creates `pulse_geo_tags` table (id, post_id→posts, geo_zone_id→geo_zones, tag_type enum, display_label, confidence_score, source enum, created_at); RLS (public read); used by Pulse location context display **Correction 2026-07-17:** entire table `pulse_geo_tags` (and its enum/index/policy) was missing live despite the applied date; applied via Management API during the full-schema audit. | 2026-06-26 |
| `0037_feature_flags.sql` | Creates `feature_flags` table (flag text PK, enabled bool, description, updated_at); seed rows for location intelligence phases 1–6; service-role manages flags | 2026-06-26 |
| `0039_plan_geofence_full.sql` | Expands `plan_geofences` (public_preview_level, exact_visibility, check_in_required, window start/end, arrival_status_visible, no_show_affects_reliability, location_name, city, neighborhood, venue_name, host_revealed, UNIQUE trip_id); adds `plan_checkins` (per-member attendance status with upsert), `plan_attendance_events` (audit log: suspicious/late/override events), `geofence_admin_settings` (single-row id=1 default/min/max radius config) | 2026-06-26 |
| `0041_trip_crew_location.sql` | Creates `trip_crew_location_preferences` (per-user/per-trip ghost mode + visibility defaults, RLS), `trip_crew_location_sessions` (timed live-share sessions with allowed_member_ids, expires_at, RLS), `trip_crew_location_events` (audit log for ghost mode on/off and live share events, RLS); feature flag seeds for `trip_crew_map_enabled`, `trip_crew_live_share_enabled`, `trip_crew_ghost_mode_enabled` | 2026-06-26 |
| `0042_passport_stamps.sql` | Creates `passport_stamps` (dedup unique index on user/stamp_type/country/city, NO lat/lng stored), `passport_memories` (suggested→active→dismissed lifecycle), `passport_contribution_events` (append-only, no Trust Score modification), `passport_visibility_preferences`; feature flag seeds for passport_stamps/memories/map/contribution | 2026-06-26 |
| `0043_tags_hashtags.sql` | Creates `tags` (per-@mention dedup on source_type+source_id+tagged_user_id), `hashtags` (canonical slug registry with block/trending flags), `hashtag_usage` (dedup per hashtag+source), `user_hashtag_follows`; adds `tag_permission` enum (`anyone\|interacted\|friends_only\|nobody`, default `anyone`) to `profiles`; `increment_hashtag_usage_count(uuid)` SECURITY DEFINER helper | 2026-06-26 |
| `0044_hashtag_reports.sql` | Creates `hashtag_reports` table (hashtag_id, reporter_id, reason enum: spam/misleading/abusive, created_at); RLS: auth users insert own rows, service role reads all; indexes on hashtag_id and reporter_id | 2026-06-26 |
| `0046_tag_suppression.sql` | Adds `suppressed BOOLEAN NOT NULL DEFAULT FALSE` + `suppressed_at TIMESTAMPTZ NULL` to `tags`; partial indexes for active-by-source and suppressed-by-user lookups; used by soft-delete self-tag removal flow | 2026-06-26 |
| `0047_rent_buddy.sql` | Creates all `rent_buddy_*` tables: profiles, applications, availability, packages, addons, saved, waitlist, bookings, booking_extensions, route_stops, route_change_requests, safety_checkins, safety_events, user_limits, emergency_contacts_snapshot, reviews, disputes, policy_flags, admin_actions; seeds `rent_buddy_enabled` feature flag. **Correction 2026-07-16:** despite the applied date, the live DB kept a pre-0047 legacy shape (14-column profiles, `date_from`/`date_to` bookings); actually applied as part of `0134_rent_buddy_schema_rebuild.sql`. | 2026-06-26 (not actually applied — see 0134) |
| `0048_booking_stay_connected.sql` | Adds `stay_connected_traveler BOOLEAN NOT NULL DEFAULT FALSE` and `stay_connected_buddy BOOLEAN NOT NULL DEFAULT FALSE` to `rent_buddy_bookings`; replaces ephemeral in-memory Map so stay-connected opt-ins survive server restarts and work across multiple API instances | 2026-06-26 |
| `0049_delayed_geotag_posts.sql` | Adds `location_privacy_mode` enum, `delayed_post_status` enum, `location_sensitivity_level` enum; new columns to `posts` (`post_status`, `location_privacy_mode`, `original_lat/lng`, `public_lat/lng`, `public_location_label`, `venue_name/id`, `geofence_radius_meters`, `publish_after_exit`, `publish_after_time`, `publish_eligible_at`, `exited_geofence_at`, `published_at`, `geotag_credit_awarded`, `location_sensitivity_level`, `user_gps_lat/lng`); creates `delayed_post_location_events` table (audit log: exit_detected/manually_released/geotag_credit_awarded/privacy_changed/publish_skipped/safe_return_hold/canceled) with RLS | 2026-06-26 |
| `0050_suggestion_seen.sql` | Creates `user_suggestion_seen` table (user_id PK→profiles, seen_ids text[], expires_at, updated_at); RLS enabled (service role only — no user-facing policies); `user_suggestion_seen_expires_idx` on expires_at for fast nightly purge; backs the hybrid L1/L2 suggestion-seen cache so the 7-day freshness window survives server restarts | 2026-06-26 |
| `0051_trip_members_user_role_idx.sql` | `trip_members_user_role_idx` composite index on `trip_members(user_id, role)` — lets Postgres seek directly to a user's trip memberships instead of seq-scanning the full table; hot path for the shared-destination caller query in GET /users/search and GET /users/suggestions | 2026-06-26 |
| `0090_rent_buddy_rollout_tables.sql` | Captures rollout tables previously applied inline. Creates `rent_buddy_city_rollouts` (UUID id PK, city UNIQUE, `rent_buddy_city_status` enum `disabled/waitlist_only/buddy_applications_open/internal_testing/beta_testing/public_mvp/paused/suspended`, RLS with `rb_rollout_public_read` + `rb_rollout_svc` policies); `rent_buddy_beta_access` (user+city UNIQUE, `rb_beta_own_read` + `rb_beta_svc`); `rent_buddy_launch_checklists` (9 QA booleans, UNIQUE city_rollout_id); `rent_buddy_launch_audit_logs` (service-role append-only); `rent_buddy_global_controls` (INT PK=1, `all_bookings_paused`, `applications_paused`, `cash_balance_paused`, `nightlife_paused`, `force_full_in_app`, `force_public_meetup`, `force_delayed_posting`, `updated_by_admin_id`, `rb_global_svc` RLS); forces `rent_buddy_enabled = TRUE` (ON CONFLICT DO UPDATE) and inserts 9 MVP feature flags (ON CONFLICT DO NOTHING); all statements idempotent | applied |
| `0062_notifications_schema.sql` | Creates full push notification pipeline schema: `notifications` (in-app Activity Centre rows), `notification_devices` (Expo push tokens per device, UNIQUE user+token), `notification_preferences` (global per-user delivery toggles), `notification_category_preferences` (per-category overrides), `notification_delivery_attempts` (audit log for every dispatch, service-role only), `push_retry_queue` (transient-failure retry with exponential backoff, service-role only), `activity_events` (raw event log); seeds feature flags `notifications_enabled`, `push_notifications_enabled`, `realtime_activity_enabled`, `safety_notifications_enabled` (all enabled), `notification_digests_enabled` (disabled). RLS on all 7 tables — service role writes, users read own rows. All `user_id` columns reference `public.profiles(id)`. All `CREATE POLICY` statements are idempotent (`DO $$` guards). | 2026-06-28 |
| `0063_push_retry_queue.sql` | Supplemental indexes for `push_retry_queue`: `prq_status_next_retry_idx` (partial, `status='queued'` only — tighter than the 0062 index for worker tick queries) and `prq_user_idx` (per-user lookups). No table redefinition — purely additive. Applied as part of combined 0062+0063 production run. | 2026-06-28 |
| `0043_hidden_gems.sql` | Creates Hidden Gems & Local Guide system: `hidden_gems` (name, category, city, exact/approx coords, sensitivity enum, verification enum, status enum, save/visit/report counts, merged_into self-ref; RLS: public read for active+public gems, owner read/insert/update), `hidden_gem_verifications` (gps_proximity/community/guide/admin methods, unique per gem+user+method; owner read/insert), `hidden_gem_reports` (reason enum, unique per gem+reporter; owner read/insert), `hidden_gem_saves` (gem+user PK; owner CRUD), `hidden_gem_visits` (GPS distance, trust_level, is_suspicious; owner read/insert), `local_guide_profiles` (guide_level 0–5, city_expertise, accuracy_score, status; public read for active guides), `local_guide_contributions` (contribution_type enum, helpful_votes; owner read/insert); indexes on city/category/status/layover_safe; seeds 7 feature flags (`hidden_gems_enabled`, `hidden_gem_verification_enabled`, `local_guides_enabled`, `hidden_gems_compass_enabled`, `hidden_gems_passport_enabled`, `hidden_gems_layover_enabled`, `hidden_gems_pulse_enabled`) **Correction 2026-07-17:** all 7 hidden-gem/local-guide tables were missing live; migration also had a bug (`feature_flags(key,...)` — the column is `flag`), fixed in the file and applied via Management API. | 2026-06-29 |
| `0044_tags_hashtags.sql` | Creates tags/hashtag system (supersedes the inline 0043 reference): `tags` (source_type+source_id+tagged_user_id dedup unique index, tagger/tagged indexes; RLS: own rows only), `hashtags` (canonical slug registry, normalized_name, usage_count, is_blocked/is_hidden_from_trending; public read, service-role write), `hashtag_usage` (dedup per hashtag+source_type+source_id, author_id, city/country; public read, service-role write), `user_hashtag_follows` (user+hashtag PK; own CRUD + service-role all); adds `tag_permission` enum (`anyone\|interacted\|friends_only\|nobody`, default `anyone`) to `profiles`; `increment_hashtag_usage_count(uuid)` SECURITY DEFINER helper; `upsert_hashtag_usage_and_increment(...)` atomic upsert helper that prevents double-counting under concurrent writes **Correction 2026-07-17:** `upsert_hashtag_usage_and_increment` was missing live; applied via Management API (the two `tagged_at` indexes were skipped — live `tags` has no `tagged_at` column). | 2026-06-29 |
| `0045_dob_profiles.sql` | Adds `date_of_birth date` (nullable) and `dob_verified boolean NOT NULL DEFAULT false` to `profiles`; columns are excluded from public SELECT queries so other users never see DOB | 2026-06-29 |
| `0046_meetup_age_limits.sql` | Adds `age_limit_enabled boolean NOT NULL DEFAULT false`, `min_age integer`, `max_age integer` to `meetups`; existing rows default to no age limit with unchanged behaviour **Correction 2026-07-17:** the three age columns were missing live; applied via Management API. | 2026-06-29 |
| `0047_circle_age_settings.sql` | Creates `circle_age_settings` (owner_id PK→profiles, age_limit_enabled, min_age, max_age, updated_at); RLS: owner reads and writes own row only **Correction 2026-07-17:** table `circle_age_settings` was missing live; applied via Management API. | 2026-06-29 |
| `0048_age_audit_log.sql` | Creates `age_limit_audit_log` append-only table (actor_user_id, target_type enum `meetup\|circle\|user`, target_id, action, old/new min/max age, reason, metadata jsonb); service role writes only; actors can read own rows via policy **Correction 2026-07-17:** table `age_limit_audit_log` was missing live; applied via Management API. | 2026-06-29 |
| `0049_discovery_places_age.sql` | Adds `min_age integer` and `max_age integer` (both nullable, 0–120 check) to `discovery_places`; enables server-side age filtering on `GET /api/discovery/community` **Correction 2026-07-17:** `discovery_places.min_age/max_age` were missing live; applied via Management API. | 2026-06-29 |
| `0050_rent_a_buddy.sql` | Creates core Rent a Buddy marketplace tables: `buddy_profiles` (display_name, tagline, bio, languages, city, categories, hourly_rate_usd, status enum, verified, average_rating, review_count, response_time_h, gallery_urls; unique user_id; RLS); plus booking, availability, review, and supporting tables; seeds `rent_buddy_enabled` feature flag **Correction 2026-07-17:** never applied and intentionally NOT applied — superseded by the rent_buddy schema rebuild (`0134_rent_buddy_schema_rebuild.sql`): the legacy `buddy_*` tables live as `rent_buddy_*` tables plus `buddy_*` compatibility views. See `0147_buddy_bookings_compat_view.sql` for the one missing view. | 2026-06-29 |
| `0051_compass_foundation.sql` | Creates Compass AI intelligence foundation: `compass_user_profiles` (per-user snapshot: preferred_cities/languages, budget_style, travel_styles, social_style, safety/visibility preferences, block counts, trust_score/level, active_user_score, trip/booking/48h flags, current_city; service-role writes), `compass_user_preferences` (per-user settings: compass_enabled, intent_mode_override, show_explanations, budget_filter, min_trust_level, exclude_budget_styles; user reads/writes own), `compass_user_context_snapshots` (point-in-time context snapshots for pipeline audits), `compass_intent_modes` (user-defined intent sessions); seeds 9 Compass feature flags **Correction 2026-07-17:** all four compass foundation tables were missing live; applied via Management API. | 2026-06-29 |
| `0052_compass_pipeline_logs.sql` | Creates Compass pipeline audit/log tables: `compass_safety_filter_logs` (items blocked by Safety Filter per viewer, item_type, block_reason; service-role write, viewer reads own), `compass_eligibility_logs` (eligibility decisions per viewer+item+stage), `compass_privacy_guard_logs` (privacy suppression events), `compass_recommendation_scores` (per-user/per-item score snapshots with decay_factor, boost_factor, final_score); indexes on viewer+created_at and item_id for each table **Correction 2026-07-17:** all four pipeline-log tables were missing live; applied via Management API. | 2026-06-29 |
| `0053_compass_feed_intelligence.sql` | Creates Compass Phase 3 Feed Intelligence tables: `compass_active_user_scores` (per-user 24h/7d/30d/90d rolling scores + tier; PK on user_id), `compass_active_user_events` (append-only activity events used in scoring), `compass_active_user_badges` (badge eligibility per user), `compass_city_reputation` (city-scoped reputation per user), `compass_category_reputation` (category-scoped reputation per user), `compass_visibility_boosts` (fair-exposure appearance tracking), `compass_visibility_cooldowns` (cooldown records when appearance cap is hit); all tables with RLS, service-role writes **Correction 2026-07-17:** the feed-intelligence tables were missing live; applied via Management API. | 2026-06-29 |
| `0054_compass_cache.sql` | Creates Compass Phase 4 Cache & Front Load tables: `compass_feed_cache` (cached feed payloads per user with per-type TTLs and expires_at), `compass_preload_queue` (items queued for background preloading), `compass_preload_events` (client navigation events), `compass_cache_invalidations` (audit log for every cache invalidation), `compass_user_navigation_patterns` (aggregated nav patterns for manifest ranking), `compass_content_freshness` (per-item staleness tracking), `compass_media_preload_manifest` (media URLs for client prefetch), `compass_frontload_rules` (configurable tier-assignment rules); indexes on expires_at, user_id, entry_type **Correction 2026-07-17:** missing objects found in full audit; applied via Management API. | 2026-06-29 |
| `0055_compass_ux.sql` | Creates Compass Phase 5 Intelligence UX tables: `compass_feedback_events` (append-only user feedback actions on recommendations), `compass_explanation_reasons` (admin-editable override explanations), `compass_notification_decisions` (audit log for notification send/suppress decisions), `compass_abuse_flags` (patterns detected by CompassAbuseDefenseEngine), `compass_served_recommendations` (per-user recommendation records used by the /why endpoint); all tables with RLS, service-role writes, users read own rows **Correction 2026-07-17:** missing objects found in full audit; applied via Management API. | 2026-06-29 |
| `0056_compass_user_prefs_v2.sql` | Extends `compass_user_preferences` (created in 0051) with Phase 5 feedback-driven personalisation columns: `category_weights jsonb NOT NULL DEFAULT '{}'`, `ignored_item_ids text[] NOT NULL DEFAULT '{}'`, `muted_hashtags text[] NOT NULL DEFAULT '{}'`, `muted_topics text[] NOT NULL DEFAULT '{}'`, `public_meetups_only boolean NOT NULL DEFAULT false`; required by `processFeedback` upserts and notification quiet-hours parsing **Correction 2026-07-17:** missing objects found in full audit; applied via Management API. | 2026-06-29 |
| `0057_reply_to_messages.sql` | Adds `reply_to_id uuid REFERENCES messages(id) ON DELETE SET NULL` to `messages` (partial index on non-null rows); creates `saved_messages` table (user_id+message_id unique PK, saved_at; RLS: users read/insert/delete own rows; index on user_id+saved_at DESC) | 2026-06-29 |
| `0058_trip_flow.sql` | Creates route planning system: `route_style` enum (`nightlife\|scenic\|foodie\|low_walking\|custom`), `route_plan_status` enum (`draft\|active\|completed\|cancelled`); `route_plans` (owner_user_id, trip_id, circle_id, title, start/end_location jsonb, route_style, status, compass_explanation, is_approximated; RLS: owner read/write, trip members read); `route_stops` (route_plan_id, sequence_order, place details, checkpoint_status, ETA/ATA; trip members read, owner write); `route_legs` (stop-to-stop transit metadata: mode, distance_m, duration_s, geometry_geojson; RLS follows route stops) | 2026-06-29 |
| `0059_route_plan_members.sql` | Creates `route_plan_members` (route_plan_id, user_id, joined_at; UNIQUE per plan+user); RLS: own membership read/insert/delete; trip members can see all memberships on a trip-linked plan; index on route_plan_id for fast member lookups | 2026-06-29 |
| `0060_discovery_places_coords.sql` | Adds `lat DOUBLE PRECISION` and `lng DOUBLE PRECISION` (both nullable) to `discovery_places`; partial index `discovery_places_has_coords_idx` on `(city, place_type) WHERE lat IS NOT NULL AND lng IS NOT NULL` for fast map-view queries; enables community-submitted places to appear on DiscoveryMapView alongside OSM results | 2026-06-29 |
| `0061_discovery_place_reports.sql` | Creates `discovery_place_reports` (place_id→discovery_places, reporter_id→profiles, reason, notes; UNIQUE per place+reporter); RLS: auth users insert own reports and read own reports; indexes on place_id (for most-reported aggregation) and reporter_id | 2026-06-29 |
| `0063_interaction_foundation.sql` | Creates 8 Phase 4 User Interaction System tables: `user_interaction_cooldowns` (anti-retaliation gate, UNIQUE user+target+type, RLS users read own), `user_mutes` (global user mutes with mute_types[], UNIQUE muter+muted, RLS users manage own), `user_restrictions` (restrictor hides read-receipts/online status from restricted user, UNIQUE restrictor+restricted, RLS users manage own), `reports` (unified cross-domain report table with target_type/reason_code/severity/status, indexes on reporter/target/status, RLS reporters read own), `user_saves` (private profile bookmark, UNIQUE saver+saved, RLS users manage own), `moderation_actions` (admin/moderator action log, RLS enabled), `user_account_states` (suspended/banned/limited state, UNIQUE user+state, RLS enabled), `user_privacy_settings` (per-user privacy config: profile_visibility, who_can_tag, age_restriction, location_sharing, online_status; UNIQUE user, RLS users manage own). All statements use IF NOT EXISTS; policies use DROP IF EXISTS + CREATE. Required by POST /api/users/:id/mute, POST /api/users/:id/save, POST /api/reports. | 2026-06-30 |
| `0064_tags_approval.sql` | Adds `status text NOT NULL DEFAULT 'approved'` to `tags` table; creates partial index `tags_status_idx` on `tags(status) WHERE status <> 'approved'` for efficient pending/rejected tag lookups. Supports the `approval_required` tag_permission setting added in Phase 4. | 2026-06-30 |
| `0065_events.sql` | Creates full Events system: 4 enum types (`event_state`, `event_rsvp_status`, `event_role_type`, `event_visibility`); 8 tables: `events` (host_id, title, location, dates, cover_url, capacity/age/trust gates, visibility, state, chat/waitlist flags, price, rsvp_options, going_count, waitlist_count, city/country; 6 indexes; RLS), `event_rsvps` (event+user PK, status enum; 2 indexes; RLS), `event_waitlist` (event+user PK, position, offer_expires_at, UNIQUE event+position; 2 indexes; RLS), `event_roles` (event+user PK, role enum; 2 indexes; RLS), `event_attendee_states` (checked_in_at, confirmed_at, no_show_at, confirmed_by, no_show_by; 2 indexes; RLS), `event_join_requests` (status pending/approved/denied, message, reviewed_by/at, UNIQUE event+user; 2 indexes; RLS), `event_updates` (author_id, body, pinned; 1 index; RLS), `event_reviews` (reviewer_id, rating 1–5, body, anonymous, UNIQUE event+reviewer; 2 indexes; RLS). Adds `avg_rating NUMERIC(3,1)` and `review_count INTEGER DEFAULT 0` to `events`. Seeds 4 feature flags: `events_enabled`, `events_waitlist_enabled`, `events_chat_enabled`, `events_trust_gates_enabled` (all enabled). | 2026-06-30 |
| `0065_phase7_safety.sql` | Creates `report_evidence` (id, report_id→reports ON DELETE RESTRICT, evidence_type, content_ref, metadata jsonb, created_at; `idx_report_evidence_report` index; RLS enabled; policy "Reporters can read their own evidence" via reports.reporter_id = auth.uid()); adds `metadata jsonb` column to `feature_flags` (for parameterized emergency flags storing target IDs); seeds 11 emergency kill-switch flags (all `enabled: false`, ON CONFLICT DO NOTHING): `disable_unknown_message_requests`, `disable_new_event_creation`, `disable_rab_bookings`, `disable_tagging`, `disable_location_sharing`, `disable_profile_search`, `disable_media_uploads`, `freeze_city`, `freeze_event`, `freeze_circle`, `freeze_booking`. | 2026-06-30 |
| `0066_post_interaction_layer.sql` | Creates `post_reactions` (post_id+user_id UNIQUE, emoji, CASCADE from posts+auth.users; index on post_id), `comment_likes` (comment_id+user_id UNIQUE, CASCADE from posts_comments+auth.users; index on comment_id), `post_shares` (post_id+user_id+target UNIQUE, CASCADE from posts+auth.users; index on post_id), `post_edits` (edit history: post_id, user_id, old_content, new_content, edited_at; index on post_id). Alters `posts`: adds `comments_setting TEXT NOT NULL DEFAULT 'everyone'` + CHECK constraint (`everyone\|friends\|circle\|trip_crew\|verified\|disabled`), `likes_hidden BOOLEAN NOT NULL DEFAULT FALSE`, `sharing_disabled BOOLEAN NOT NULL DEFAULT FALSE`, `reposting_disabled BOOLEAN NOT NULL DEFAULT FALSE`. Alters `posts_comments`: adds `parent_comment_id UUID` self-referential FK (CASCADE) + partial index `idx_posts_comments_parent` for non-null rows (threaded replies). All statements use IF NOT EXISTS / DROP CONSTRAINT IF EXISTS (idempotent). | 2026-06-30 |
| `0067_memories.sql` | Creates the full Memory System: `memories` (id, owner_id→auth.users, title, caption, visibility enum 6 values, allowed/hidden_user_ids uuid[], trip_id→trips, event_id→events, place_id, starts_at/ends_at, state enum 5 values; RLS: owner all, public read for published+public; indexes on owner, trip, event, state+visibility); `memory_items` (media_url, media_type, caption, position; RLS via memory ownership; index on memory_id+position); `memory_tags` (memory_id+tagged_user_id PK, status enum pending/approved/removed; RLS: owner/tagged read, tagged update own, owner insert/delete); `memory_likes` (memory_id+user_id PK; RLS: own all, public read); `memory_saves` (memory_id+user_id PK; RLS: own all). All tables use IF NOT EXISTS; all policies on separate DROP/CREATE statements. | 2026-06-30 |
| `0068_stories.sql` | Creates Stories + Close Friends system. Enums: `story_state` (active/expired/saved/deleted/removed), `story_visibility` (public/friends_only/close_friends/trip_crew/circle_only/custom). Tables: `stories` (id, owner_id→auth.users, media_url/type, caption, visibility, allowed/hidden_user_ids uuid[], close_friends_only bool, trip_id→trips, event_id, place_id, expires_at=+24h, saved_to_highlight_id, state, hide_viewer_list; RLS: owner all, public read for active+non-expired; indexes on state+expires_at and owner+state+created_at); `story_views` (story_id+viewer_id PK, viewed_at; RLS: owner reads own story's viewers, viewer inserts own; index on story_id+viewed_at); `story_reactions` (story_id+user_id UNIQUE, emoji; RLS: owner/user read, user write); `story_replies` (story_id, user_id, message; RLS: owner+sender read, sender insert); `close_friends` (owner_id+friend_user_id PK; strictly private — owner-only RLS; index on owner_id). Seeds `stories_enabled` feature flag. Applied via Supabase Management API (no SQL file existed on disk; file saved to artifacts/api-server/src/migrations/0068_stories.sql). | 2026-06-30 |
| `0069_collections.sql` | Creates unified Collections & Saves system. Enum: `collection_entity_type` (post/event/trip/memory/highlight/place/profile/hashtag). Tables: `collections` (id, owner_id→auth.users CASCADE, name 1–120 chars, cover_url nullable, position int, is_default bool, UNIQUE partial index on owner_id WHERE is_default=TRUE; owner-only RLS), `collection_items` (id, collection_id→collections CASCADE, entity_type enum, entity_id uuid, saved_at; UNIQUE on collection_id+entity_type+entity_id; owner-only RLS via collections join). Backfills existing `user_saves` (profile saves) into the new tables — `discovery_place_saves` was not present in production and was skipped. Supports 9 API routes: GET/POST/PATCH/DELETE collections, GET collection items, POST/DELETE unified saves, GET save-status, GET saved-hashtags. | 2026-06-30 |
| `0067_reviews.sql` | Creates the cross-domain review system. Enums: `review_entity_type` (trip/rent_buddy_booking), `review_visibility` (public/anonymous), `review_state` (published/hidden/removed). Table: `reviews` (id, reviewer_id→auth.users CASCADE, entity_type, entity_id uuid, rating 1–5 CHECK, body text, tags text[], visibility, state, reported_by uuid[], created_at/updated_at; UNIQUE entity_type+entity_id+reviewer_id for dedup; indexes on entity (type+id), reviewer, created_at DESC). RLS: authors read/insert/update own rows; public read published rows; service role bypasses via service key. Feeds POST /api/reviews, GET /api/trips/:id/reviews, GET /api/users/:id/reviews, DELETE /api/reviews/:id, POST /api/reviews/:id/report routes. **Note:** File was originally committed as `0069_reviews.sql` (conflicting with `0069_collections.sql`); renamed to `0067_reviews.sql` by the 2026-07-03 DB audit to resolve the duplicate migration number. | 2026-06-30 |
| `0070_appeals.sql` | Creates the moderation appeals system. Enums: `appeal_state` (submitted/under_review/approved/denied), `appeal_target_type` (post/memory/highlight/account_warning/trust_score_event/no_show/event/event_membership/trip/trip_membership/review). Table: `appeals` (id, appellant_id→auth.users CASCADE, target_type, target_id uuid, reason text NOT NULL, evidence_url text, state DEFAULT submitted, moderator_id→auth.users nullable, resolution_note text, created_at/updated_at; UNIQUE appellant_id+target_type+target_id for one-active-appeal-per-target enforcement; indexes on appellant, state+created_at, moderator). RLS: appellants read/insert own rows; admin access enforced at application layer via service role client (bypasses RLS). Feeds POST /api/appeals, GET /api/appeals/me, GET /api/appeals (admin), PATCH /api/appeals/:id (admin with resolveAppeal reversal + notification). | 2026-06-30 |
| `0071_protect_default_collection.sql` | Adds a BEFORE DELETE trigger (`enforce_default_collection_no_delete`) on `collections` that raises an integrity constraint violation (SQLSTATE 23000) when any row with `is_default = TRUE` is deleted. Prevents direct-DB deletions (Supabase dashboard, psql, rogue migrations) from silently orphaning all of a user's saved items via the `ON DELETE CASCADE` on `collection_items`. The API DELETE /users/me/collections/:id handler already returns 403 at the application layer; this trigger is the belt-and-suspenders DB-level guard. Trigger fires BEFORE DELETE so the cascade never propagates. Function: `prevent_default_collection_delete()` (SECURITY INVOKER, LANGUAGE plpgsql). | 2026-07-01 |
| `0072_block_collections_truncate.sql` | Adds a BEFORE TRUNCATE statement-level trigger (`block_collections_truncate`) on `collections` that unconditionally raises SQLSTATE 23000. Row-level BEFORE DELETE triggers (0071) are never invoked by `TRUNCATE TABLE` in PostgreSQL, so a plain `TRUNCATE collections` from the Supabase dashboard or psql would bypass the `is_default` guard and cascade-delete every user's saved items via `collection_items ON DELETE CASCADE`. The statement-level trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes should use `DELETE … WHERE` instead, which does fire the per-row guard. Function: `prevent_collections_truncate()` (LANGUAGE plpgsql). | 2026-07-01 |
| `0073_block_collection_items_truncate.sql` | Adds a BEFORE TRUNCATE statement-level trigger (`block_collection_items_truncate`) on `collection_items` that unconditionally raises SQLSTATE 23000. Migrations 0071 and 0072 protect the `collections` table (row-level DELETE guard + statement-level TRUNCATE guard), but `collection_items` had no equivalent protection. An admin running `TRUNCATE collection_items` or `TRUNCATE collection_items CASCADE` from the Supabase dashboard or psql would silently wipe every user's saved items without touching `collections` at all, bypassing both earlier triggers. The statement-level trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes should use `DELETE … WHERE` instead. Function: `prevent_collection_items_truncate()` (LANGUAGE plpgsql). | 2026-07-01 |
| `0074_protect_saved_places.sql` | Creates `saved_places` table (user wishlist for Discovery places: user_id→auth.users CASCADE, place_id→discovery_places CASCADE, saved_at, UNIQUE user+place; owner-only RLS; index on user_id+saved_at DESC) and adds a BEFORE TRUNCATE statement-level trigger (`block_saved_places_truncate`) that unconditionally raises SQLSTATE 23000. A plain `TRUNCATE saved_places` from the Supabase dashboard or psql would silently wipe every user's wishlist in one statement. The trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes must use `DELETE … WHERE` instead. Also extends `scripts/src/verify-db-triggers.mjs` REQUIRED array and `scripts/check-db-triggers.sh` SQL query to include `block_saved_places_truncate` on `saved_places`, so the pre-release db-triggers check catches a dropped trigger before it can ship. | 2026-07-01 |
| `0075_seed_discovery_places.sql` | Seed data: 46 curated `discovery_places` rows across 5 cities — Cebu (10), Manila (8), Bali (10), Bangkok (8), Singapore (10). Each row has name, place_type, category, neighborhood, blurb, image_url (Unsplash), rating, lat, lng, tag, source=`curated`, status=`active`, verified=`true`. Uses `ON CONFLICT (id) DO NOTHING` so it is safe to re-run. Ensures the DB-merge path in `GET /api/discovery/community` surfaces results for these destinations and the Pulse Wall shows place cards when posts are thin. Applied directly via Supabase JS service-role client (table now has 183 total rows). | 2026-07-01 |
| `0076_profile_emergency_contacts.sql` | Creates `profile_emergency_contacts` table (id, user_id→auth.users CASCADE, label, name, phone, email, notify_method enum `in_app\|sms\|email`, sort_order, created_at, updated_at; `pec_user_idx` on user_id; RLS enabled; `pec_own` policy — users read/write own rows; `pec_svc` policy — service role all). Backing store for Settings → Emergency Contacts screen; reusable across Safe Return sessions. Applied via Supabase Management API. | 2026-07-02 |
| `0077_trips_expansion.sql` | Extends `trip_status` enum with `draft` (before `planning`) and `archived` (after `cancelled`). Adds 14 new columns to `trips`: `trip_type` (default `leisure`), `timezone`, `destination_lat/lng DOUBLE PRECISION`, `destination_place_id`, `trip_notes`, and 9 privacy boolean columns: `show_on_profile` (default true), `show_in_discovery` (default false), `allow_friend_suggestions` (true), `allow_trip_crew_invites` (true), `allow_join_requests` (false), `show_exact_dates` (true), `show_destination_city` (true), `delayed_posting_default` (false), `precise_location_visible` (false). All new columns have safe defaults so existing rows are unaffected. | 2026-07-03 |
| `0078_trip_members_expansion.sql` | Extends `member_role` enum with `co_host` (after `owner`) and `viewer` (after `member`). Adds 3 new columns to `trip_members`: `status TEXT NOT NULL DEFAULT 'accepted'` with CHECK constraint (invited/accepted/declined/removed/left), `permissions JSONB` (nullable per-member permission overrides), `joined_at TIMESTAMPTZ`. Backfills existing invited-role rows to `status='invited'` and owner/member rows to `joined_at=created_at`. | 2026-07-03 |
| `0079_trip_sub_tables.sql` | Creates 11 new trip sub-resource tables: `trip_budget` (one-row-per-trip upsert: currency, total_budget, spent, breakdown jsonb; RLS owner-only), `trip_documents` (title, content, document_type enum 6 values, is_private; RLS members read non-private/own, owner sees all), `trip_join_requests` (user_id, status enum 4 values, message, reviewed_by/at; UNIQUE trip+user; RLS requester+owner read, requester insert), `trip_invite_links` (token UNIQUE, created_by, max_uses, use_count, expires_at, revoked_at; RLS owner manages, public reads valid links), `trip_saved_places` (place_id, place_name/type, lat/lng, notes; UNIQUE trip+user+place_id; RLS members read, member insert/own-delete), `trip_notes` (title, content, is_private, author_id; RLS members read non-private/own, owner sees all), `trip_checklists` (title, created_by; RLS members read+insert), `trip_checklist_items` (checklist_id, trip_id, label, is_done, assigned_to, due_date, sort_order; RLS members), `trip_activity_log` (actor_id, event_type, metadata jsonb; append-only; RLS owner+co_host read), `trip_reminders` (user_id, title, remind_at, is_sent; RLS users own rows), `trip_destinations` (city, country, lat/lng, place_id, arrival/departure dates, position; RLS members read, owner manages). All tables use IF NOT EXISTS, enable RLS, and have appropriate indexes. | 2026-07-03 |
| `0080_events_extension.sql` | Extends the Events system: adds `show_exact_location` (bool, default false), `rsvp_closed` (bool, default false), `safety_notes` (text nullable), `tags` (text[], default '{}') columns to `events`. Creates 10 new tables: `event_saves` (user-event PK bookmark table, owner RLS), `event_invites` (UNIQUE event+invitee, status enum pending/accepted/declined/revoked, inviter/invitee read+update RLS), `event_cohosts` (UNIQUE event+user, permissions JSONB, added_by; public read), `event_posts` (event-specific posts with media_urls/pinned; author write), `event_media` (image/video uploads per event; uploader write), `event_reports` (event-type or user-type reports, UNIQUE event+reporter+type, reporter RLS), `event_activity_log` (append-only audit log; host/mod read via subquery RLS), `event_share_links` (token UNIQUE via gen_random_bytes, max_uses/use_count/expires_at; creator manage + public read), `event_reminders` (UNIQUE event+user+remind_at, sent flag; owner RLS), `event_drafts` (host_id, data JSONB, last_saved_at autosave blobs; owner RLS). Adds 5 feature flag seeds: events_invites_enabled, events_cohosts_enabled, events_reports_enabled, events_reminders_enabled, events_share_links_enabled. All statements are idempotent (IF NOT EXISTS / DO $$). | 2026-07-03 |
| `0081_stamp_system_v2.sql` | Applied 2026-07-03. Creates the full Passport Stamps v2 data model: `stamp_definitions` (slug UNIQUE, name, description, stamp_type, category, rarity, is_active, is_repeatable, max_awards_per_user, level_config jsonb, criteria_type, criteria jsonb, visibility_default, source_system, city/country geo-lock, starts_at/ends_at; public read RLS for active rows; admin all), `user_stamps` (user_id→profiles, stamp_definition_id→stamp_definitions, source_type/id, earned_at, city/country, lat/lng PRIVATE, title_override, metadata, visibility, display_on_passport, is_revoked; owner read + public non-revoked-public read + friends-only read via user_friendships; service_role write), `stamp_award_events` (idempotency_key UNIQUE sha of user:def:sourceType:sourceId, status awarded/revoked/restored; owner + admin read; service_role write), `stamp_progress` (user+definition PK, progress_count, progress_target; owner read; service_role write), `stamp_collections` (slug UNIQUE, name, description; public read when is_active), `stamp_collection_items` (collection+definition PK, sort_order; public read), `stamp_campaigns` (slug UNIQUE, stamp_definition_id, starts_at/ends_at; public read when is_active; admin all). Includes 8 indexes. Seeds feature flags `stamp_system_v2_enabled` and `stamp_admin_award_enabled` (both false). Inserts ~40 starter stamp definitions across location/trip/social/safety/rent_buddy/special categories — all with `is_active=false` pending trigger wiring. All CREATE POLICY statements use DROP POLICY IF EXISTS guards (idempotent). Column-level `REVOKE SELECT (lat, lng) ON user_stamps FROM authenticated, anon` enforces DB-level privacy so PostgREST never exposes precise location to non-service callers regardless of row-level policies. | 2026-07-03 |
| `0082_stamp_definitions_v2.sql` | Applied 2026-07-03. Activates and adds the stamp definitions whose triggers were wired in Task #1048. **New rows (12):** `first_trip_created` (trip/common), `first_trip_completed` (trip/common), `solo_traveler` (trip/common), `group_tripper` (trip/uncommon), `weekend_wanderer` (trip/common), `first_postcard` (social/community/common), `safe_return_ready` (safety/safety/common/private), `safe_return_completed` (safety/safety/uncommon/private), `first_buddy_booking` (rent_buddy/common), `first_buddy_hosted` (rent_buddy/common), `hidden_gem_explorer` (special/uncommon), `verified_traveler` (safety/trust/uncommon). **Activated rows (4):** sets `is_active=true` on existing `road_warrior`, `frequent_flyer`, `long_haul`, `international_voyager` definitions (triggers now live). All INSERTs use ON CONFLICT (slug) DO NOTHING; UPDATE uses WHERE is_active = false — fully idempotent. | 2026-07-03 |
| `0094_profile_account_status_and_privacy.sql` | Adds `profiles.account_status TEXT NOT NULL DEFAULT 'active'` (backfills deactivated users from `user_account_states`); creates `profile_privacy_settings` table (user_id PK→auth.users, 18 privacy columns with defaults, RLS: `pps_own` all-ops for owner, `pps_svc` for service role); creates `user_deletion_requests` table (user_id PK→auth.users, requested_at, scheduled_at, status enum pending/cancelled/executed, RLS: `udr_own` SELECT for owner, `udr_svc` all for service role; partial index on pending requests). Required by `GET /api/me/privacy`, `PATCH /api/me/privacy`, `POST /api/me/delete-request`, `POST /api/me/deactivate`, `POST /api/me/reactivate`. Applied 2026-07-03 via Supabase management API; schema verified and all three routes smoke-tested against production (all returned HTTP 200). | 2026-07-03 |
| `20260702_crew_location_flags_reseed.sql` | Re-seeds the three trip crew location feature flags that migration `0041_trip_crew_location.sql` failed to insert. The original migration used `INSERT INTO feature_flags (key, ...)` but the `feature_flags` PK column is named `flag`, so all three rows were silently skipped. This migration inserts `trip_crew_map_enabled` (true), `trip_crew_live_share_enabled` (true), and `trip_crew_ghost_mode_enabled` (true) using `ON CONFLICT (flag) DO NOTHING` so it is safe to re-run. Also fixes the companion bug: the local `isFlagEnabled` in `routes/tripCrewLocation.ts` was using `.eq("key", ...)` instead of the shared `lib/featureFlags.ts` helper (`.eq("flag", ...)`), causing `GET /api/trips/:tripId/crew/map` to always return `featureEnabled: false` regardless of DB state. Fix: removed the local duplicate and imported `isFlagEnabled` from `../lib/featureFlags.js`. | 2026-07-02 |
| `0083_place_category_columns.sql` | Adds `primary_category TEXT NOT NULL DEFAULT 'places'` and `secondary_categories text[] NOT NULL DEFAULT '{}'` to `discovery_places`. Backfills `primary_category` from existing `category`/`place_type` values using the canonical Discovery tab mapping (food/beaches/nightlife/activities/events/places/transport — default `'places'`). Adds `discovery_places_primary_category_idx` on `(primary_category)` and `discovery_places_city_category_idx` on `(city, primary_category)` for fast category-filtered queries. Safe to re-run (IF NOT EXISTS / WHERE primary_category IS NULL guards). Backfill distributed 183 rows: places 67, food 58, nightlife 27, beaches 17, activities 12, events 2. | 2026-07-02 |
| `0084_reviews_place_entity.sql` | Extends `review_entity_type` enum with `'place'` value via idempotent `DO $$` check (`ALTER TYPE ... ADD VALUE` applied in a separate transaction from the policy to satisfy PostgreSQL commit ordering). Creates `"Authors can delete own place reviews"` DELETE policy on `reviews` (`reviewer_id = auth.uid() AND entity_type = 'place'::review_entity_type`). Enables `POST /api/reviews` with `entityType='place'` and place-rating deletes for the Discovery place cards feature. | 2026-07-02 |
| `0085_enable_passport_flags.sql` | Enables four feature flags that were seeded as `false` in earlier migrations: `passport_stamps_enabled` (0037/0042), `passport_memories_enabled` (0037/0042), `stamp_system_v2_enabled` (0081), `stamp_admin_award_enabled` (0081). Uses `ON CONFLICT (flag) DO UPDATE SET enabled = true` — safe to re-run. Without this migration stamps and memories are blocked for all users even though the routes and tables are fully implemented. Apply via Supabase dashboard SQL editor. | 2026-07-03 |
| `0086_discovery_places_osm_id.sql` | Adds `osm_id TEXT` column to `discovery_places` with a partial unique index `discovery_places_osm_id_idx ON discovery_places (osm_id) WHERE osm_id IS NOT NULL`. Sets `DEFAULT ''` on the `city` column so that OSM-sourced rows can be inserted without a destination city (they exist only for `saved_count` tracking and won't appear in city-filtered discovery queries). Enables the wishlist handler to upsert lightweight `source='osm'` rows keyed by Overpass element ID (e.g. `"node/12345678"`) and the `GET /api/discovery` handler to enrich OSM results with real save counts before caching. | 2026-07-03 |

| `0087_profiles_cover_photo_url.sql` | Adds `cover_photo_url TEXT` to `profiles` via `ADD COLUMN IF NOT EXISTS`. Multiple API routes (GET/PATCH /me/profile, passport, admin) SELECT or UPDATE this column; its absence causes PostgREST PGRST204 errors that surfaced as an error banner on the Edit Profile screen and prevented profile saves. Also fixes both PGRST204 fallback guards in the profile route (GET line 200, PATCH line 384) — they previously only checked PostgreSQL code `42703` and never triggered on the PostgREST PGRST204 variant. Safe to re-run. Applied via Supabase Management API. | 2026-07-03 |
| `0088_wishlist_places.sql` | Creates `wishlist_places` table (id, user_id→auth.users CASCADE, place_id text, place_data jsonb, list_id text DEFAULT 'global', saved_at; UNIQUE user+place+list; owner-only RLS; `wishlist_places_user_list_idx` on user_id+list_id+saved_at DESC). Stores full place data as JSONB so any bookmarked place (DB-sourced or OSM-sourced) can be persisted. Separate from `saved_places` (0074) which carries a FK to discovery_places and is reserved for DB-only places. Includes TRUNCATE guard trigger. API server writes via service role key. **Renumbered from 0076:** the original file was created as `0076_wishlist_places.sql` but migration `0076_profile_emergency_contacts.sql` had already been applied to production under that number, causing a conflict. File renamed to 0088 to avoid collision. | 2026-07-03 |
| `0089_decrement_discovery_place_saved_count.sql` | Creates `public.decrement_discovery_place_saved_count(p_id UUID) RETURNS integer` SECURITY DEFINER Postgres function with privilege hardening. Executes `UPDATE discovery_places SET saved_count = GREATEST(0, saved_count - 1) WHERE id = p_id RETURNING saved_count` atomically and returns the new value. Fixes the stale-snapshot race in `trackOsmPlaceUnsave` where two concurrent different-user unsaves both read the same `saved_count` snapshot in Node.js, both compute `snapshot - 1`, and both overwrite the DB with the same value — leaving the count one step too high. Privilege hardening: `SET search_path = public` (prevents search_path injection); `REVOKE ALL FROM PUBLIC, anon, authenticated` (removes the default PUBLIC execute grant that would otherwise allow any PostgREST caller to invoke it directly and tamper with counts); `GRANT EXECUTE TO service_role` (restricts execution to the backend service account only). Called via `svc.rpc('decrement_discovery_place_saved_count', { p_id })` from `artifacts/api-server/src/routes/wishlist.ts`. | 2026-07-03 |
| `0091_activate_stamp_definitions.sql` | Activates the beta-launch subset of the ~40 stamp definitions seeded as `is_active=false` by migration 0081. **Activated (4 rows):** `early_adopter`, `founding_member`, `ambassador`, `beta_tester` — all have `criteria_type='admin_only'`, so no automatic trigger is required; they are awarded exclusively via `POST /api/admin/stamps/award`. These are high-value engagement stamps for the beta period and are safe to enable immediately. **Not activated (kept dormant):** (a) 0081 definitions superseded by cleaner v2 slugs added in 0082 (`first_trip`, `solo_adventurer`, `crew_captain`, `weekend_warrior`, `safe_traveler`, `safety_advocate`, `verified_identity`, `first_session`); (b) automatic definitions whose route-level triggers are not yet wired: location stamps (`city_explorer`, `globe_trotter`, `world_citizen`, `continent_hopper`, `neighborhood_local`, `hidden_gem_hunter`, `night_owl`, `sunrise_chaser`), social count stamps (`first_post`, `storyteller`, `photographer`, `community_connector`, `popular_traveler`, `travel_influencer`), trip-outcome stamps (`trip_planner`, `good_host`), trust-level stamps (`trusted_member`, `city_trusted_member`), rent-a-buddy progression stamps (`buddy_veteran`, `top_rated_buddy`, `nightlife_guide`, `food_guide`), and event stamps (`event_participant`, `event_host`). Uses `WHERE is_active = false` guard — idempotent. | 2026-07-03 |
| `0092_seed_rent_buddy_launch_cities.sql` | Seeds the three initial Philippines launch cities into `rent_buddy_city_rollouts` at `public_mvp` status: Cebu, Manila, Davao City. Without at least one row at `public_mvp` or `beta_testing` status every call to `checkRentBuddyAccess` returns `city_not_available` and Rent a Buddy is invisible to all users even though migration 0090 fully deployed the tables and flags. Uses `ON CONFLICT (city) DO NOTHING` — safe to re-run. Also extends `scripts/src/verify-db-rent-buddy-rollout.mjs` and `scripts/check-db-triggers.sh` to verify at least one live city exists in production as part of the `db-triggers` pre-release check; a release will not pass until this seed is applied. Fixes the incorrect `status = 'live'` example in `docs/production-migration-runbook.md §9.7` (`'live'` is not a valid `rent_buddy_city_status` enum value; correct value is `'public_mvp'`). **Note:** Production table predated the 0090 schema file and lacks the `country` column and `UNIQUE(city)` constraint. Cebu pre-existed at `status='live'` (not recognized by `checkRentBuddyAccess`); updated to `public_mvp`. Manila and Davao City inserted fresh. | 2026-07-04 |

## Stamp award durability (no migration required)

**Implemented 2026-07-03** — No new tables or columns. Pure engine change in `artifacts/api-server/src/services/passport/StampAwardEngine.ts`.

### Problem
`awardTripCompletionStamps` calls `awardStamp` fire-and-forget. Inside `awardStamp`, step 6 inserts a `stamp_award_events` row (idempotency key committed) and step 7 inserts the `user_stamps` row. If the DB drops between steps 6 and 7, the event row exists with `status='awarded'` but no passport row is created. The user's passport stays empty until `recalculate/me` is triggered manually.

### Fix — two layers of defence

**Layer 1 — exponential-backoff retry (step 7).**  
`user_stamps` insert is retried up to 3 times on transient errors (delays: 100 ms, 200 ms). Unique-constraint violations (`23505`) are never retried — they are not transient. This closes the window for the vast majority of transient DB glitches during a live request.

**Layer 2 — self-healing idempotency check (step 3).**  
When the idempotency check at step 3 finds an existing `awarded` event but no corresponding `user_stamps` row, the engine skips steps 4–6 (dedup guards + event insert) and jumps directly to the stamp insert. This means any subsequent call to `awardStamp` with the same `(userId, definitionSlug, sourceType, sourceId)` tuple will automatically heal a partial failure — the passport row is created without needing a manual recalculate. The `recalculateForUser` engine path remains available as a manual repair tool for any rows that slipped through before this fix was deployed.

| `0093_activate_stamp_definitions.sql` | Activates 17 previously-inactive stamp definitions whose route-level triggers are now wired: `first_post`, `storyteller`, `photographer` (post counts in posts.ts); `city_explorer`, `globe_trotter`, `world_citizen` (GPS location milestones in posts.ts); `community_connector`, `popular_traveler`, `travel_influencer` (follow counts in follows.ts); `trip_planner`, `good_host` (trip lifecycle in trips.ts); `buddy_veteran`, `nightlife_guide`, `food_guide`, `top_rated_buddy` (rent-a-buddy in rentABuddy.ts); `event_host`, `event_participant` (event completion in events.ts). All 17 rows confirmed `is_active = true` in production via spot-check. Applied via Supabase JS service-role client (UPDATE … WHERE is_active = false — idempotent). | 2026-07-04 |
| `0094_profile_account_status_and_privacy.sql` | Three items used by live backend routes that had no SQL file committed: **(1)** `profiles.account_status TEXT NOT NULL DEFAULT 'active'` — read by `GET /admin/users` (explicit SELECT column, no guard) and written by `POST /me/deactivate` + `POST /me/reactivate` + `POST /me/delete-request`; backfills deactivated rows from `user_account_states` to stay consistent. **(2)** `profile_privacy_settings` table — 17-column per-user privacy config (profile_visibility, show_* toggles, allow_* toggles, delayed_posting_default, precise_location_visible; user_id PK → auth.users CASCADE; RLS: users manage own row, service role all); used by `GET /me/privacy` (table-missing guard exists) and `PATCH /me/privacy` (no guard — hard-fails if table absent). **(3)** `user_deletion_requests` table — (user_id PK, requested_at, scheduled_at, status pending/cancelled/executed, cancelled_at, executed_at; RLS: users SELECT own, service role all; partial index on status='pending'); used by `POST /me/delete-request` (awaited upsert — hard-fails if table absent). All statements idempotent (ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS). **Also fixed:** `hiddenGems.ts` local `requireAdmin()` was reading `profiles.is_admin` (column never created) instead of `profiles.role`; changed to `.select("role")` with `.role === "admin"` check — matching the pattern used everywhere else in the codebase. | 2026-07-03 |
| `0095_post_category.sql` | Adds nullable `category TEXT` column to `posts` (`ADD COLUMN IF NOT EXISTS` — idempotent). Values match the `PostCategory` enum on the client (e.g. `food`, `nightlife`, `beach`, `adventure`). Required for the category stamp overlay on the post detail screen and for the category picker in the post composer. `POST /api/posts` accepts and persists category; all feed and post-detail routes select and return it. | 2026-07-04 |
| `0097_post_saves.sql` | Creates `post_saves` table (`user_id`, `post_id`, `created_at`; `PRIMARY KEY (user_id, post_id)` enforces uniqueness; index on `post_id`; RLS: users manage own rows via `post_saves_own` policy). Adds `save_count INTEGER NOT NULL DEFAULT 0` to `posts` (maintained by the API server on `POST /api/posts/:id/save` and `DELETE /api/posts/:id/save`). Duplicate-save is always idempotent via `ON CONFLICT DO NOTHING`; unsave of a non-existent row is handled gracefully. Feed and post-detail responses include `savedByMe` and `save_count`. Applied manually to Supabase. | 2026-07-04 |
| `0098_profile_translation_prefs.sql` | Adds four Telegraph translation-preference columns to `profiles` (all `ADD COLUMN IF NOT EXISTS` — idempotent): `preferred_message_language TEXT`, `auto_translate_messages BOOLEAN NOT NULL DEFAULT FALSE`, `show_original_messages BOOLEAN NOT NULL DEFAULT FALSE`, `translation_updated_at TIMESTAMPTZ`. Read/written by `GET /api/me/translation-settings` and `PATCH /api/me/translation-settings` in `messaging.ts`. Note: `preferred_language` (BCP-47 fallback) was added in migration 0018; `tag_permission` was added in migration 0043. Applied manually to Supabase. | 2026-07-04 |
| `0100_backfill_display_name.sql` | One-time data backfill: copies `name → display_name` for every `profiles` row where `display_name IS NULL AND name IS NOT NULL`. Makes historical rows consistent with the dual-write pattern introduced in `PATCH /api/me/profile`. Idempotent — rows that already have `display_name` set are untouched. Verified post-apply: 0 rows remain with `display_name IS NULL AND name IS NOT NULL`. | 2026-07-04 |

## Schema verification notes (2026-07-03)

### Verification query

Run the following in the Supabase dashboard SQL editor to confirm both columns exist in production:

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name   = 'profiles'
  AND column_name  IN ('role', 'cover_photo_url')
ORDER BY column_name;
```

Expected output (2 rows):

| column_name     | data_type         | is_nullable | column_default |
|-----------------|-------------------|-------------|----------------|
| cover_photo_url | text              | YES         | NULL           |
| role            | text              | NO          | 'user'::text   |

If either row is missing, apply the relevant migration below before deploying.

---

### `profiles.role` column

The `profiles` table carries a `role TEXT NOT NULL DEFAULT 'user'` column. This column was part of the initial schema and has no standalone numbered migration file — it is present in the baseline `profiles` table DDL. Verified values: `'user'` (default for all users) and `'admin'`.

**Admin access guard** — `requireAdmin` in `artifacts/api-server/src/routes/admin.ts` reads role exclusively from `profiles.role`:

```ts
const { data, error } = await sc.from("profiles").select("role").eq("id", user.id).maybeSingle();
if (error || !data || (data as any).role !== "admin") {
  res.status(403).json({ error: "forbidden", message: "Admin role required" });
}
```

Role is **not** read from `auth.app_metadata` or `auth.users.raw_app_meta_data`. To grant admin access to a user: `UPDATE profiles SET role = 'admin' WHERE id = '<uuid>';`.

### Migration 0101 (supabase/migrations) — `search_history` table

`supabase/migrations/0101_search_history.sql` creates the `search_history` table used by the global search feature (Phases 11–18, 26).

| Detail | Value |
|--------|-------|
| File | `supabase/migrations/0101_search_history.sql` |
| Table | `search_history` |
| Columns | `id UUID PK`, `user_id UUID→auth.users`, `query TEXT NOT NULL`, `search_type TEXT NOT NULL DEFAULT 'all'`, `searched_at TIMESTAMPTZ DEFAULT now()` |
| Index | `search_history_user_idx ON search_history (user_id, searched_at DESC)` |
| RLS | Enabled; users read/write only their own rows (`auth.uid() = user_id`) |
| Note | The API server enforces a 50-row per-user cap (prunes oldest on POST). Apply before deploying the search intelligence update. |

**Verify:**
```sql
SELECT to_regclass('public.search_history'), indexname
FROM pg_indexes WHERE indexname = 'search_history_user_idx';
```

---

### `profiles.cover_photo_url` column

Added by migration `0087_profiles_cover_photo_url.sql` (`ADD COLUMN IF NOT EXISTS cover_photo_url TEXT`). Used by `GET /api/me/profile`, `PATCH /api/me/profile`, passport loader, and admin media routes. Absence causes PostgREST PGRST204 errors on profile saves — apply 0087 if the Edit Profile screen shows an error banner.

### Migrations 0095, 0097, 0098, 0099 — applied manually 2026-07-04

These migrations were applied directly via the Supabase SQL editor and have no automated runner entry. The SQL source files are committed to `artifacts/api-server/src/migrations/` for reference and future idempotent re-runs.

| Migration | Key SQL | Verify |
|-----------|---------|--------|
| `0095_post_category.sql` | `ALTER TABLE posts ADD COLUMN IF NOT EXISTS category TEXT` | `SELECT column_name FROM information_schema.columns WHERE table_name='posts' AND column_name='category'` |
| `0097_post_saves.sql` | `CREATE TABLE IF NOT EXISTS post_saves (user_id UUID, post_id UUID, PRIMARY KEY (user_id, post_id))` + `ALTER TABLE posts ADD COLUMN IF NOT EXISTS save_count INTEGER NOT NULL DEFAULT 0` | `SELECT to_regclass('public.post_saves')` |
| `0098_profile_translation_prefs.sql` | Four `ADD COLUMN IF NOT EXISTS` on `profiles`: `preferred_message_language TEXT`, `auto_translate_messages BOOLEAN`, `show_original_messages BOOLEAN`, `translation_updated_at TIMESTAMPTZ` | `SELECT column_name FROM information_schema.columns WHERE table_name='profiles' AND column_name='auto_translate_messages'` |
| `0099_missing_indexes.sql` | `CREATE INDEX IF NOT EXISTS posts_author_status_idx ON posts (author_id, post_status)` + `CREATE INDEX IF NOT EXISTS post_saves_post_created_idx ON post_saves (post_id, created_at DESC)` | `SELECT indexname FROM pg_indexes WHERE indexname IN ('posts_author_status_idx','post_saves_post_created_idx')` |
| `0101_feed_save_indexes.sql` | `CREATE INDEX IF NOT EXISTS posts_status_published_at_idx ON posts (post_status, published_at DESC)` + `CREATE INDEX IF NOT EXISTS post_saves_created_at_idx ON post_saves (created_at DESC)` | `SELECT indexname FROM pg_indexes WHERE indexname IN ('posts_status_published_at_idx','post_saves_created_at_idx')` |

All statements are idempotent — safe to re-run.

### Migration 0100 — applied 2026-07-04

`artifacts/api-server/migrations/0100_backfill_display_name.sql` was applied to production on 2026-07-04 via the Supabase Management API. The backfill copied `name → display_name` for every `profiles` row where `display_name IS NULL AND name IS NOT NULL`. Post-apply verification confirmed 0 remaining rows with `display_name IS NULL AND name IS NOT NULL`.

| Effect | Detail |
|--------|--------|
| Rows updated | All `profiles` rows where `display_name IS NULL AND name IS NOT NULL` (at time of apply) |
| Rows unchanged | Rows that already had `display_name` set, or where `name` was also NULL |
| Safe to re-run | Yes — `WHERE display_name IS NULL` makes subsequent runs a no-op |

### Migration 0101 — pending production apply

`artifacts/api-server/src/migrations/0101_feed_save_indexes.sql` adds two indexes to keep the feed and saves queries fast as data grows:

| Index | Table | Columns | Query served |
|-------|-------|---------|--------------|
| `posts_status_published_at_idx` | `posts` | `(post_status, published_at DESC)` | Feed: `WHERE post_status = 'published' ORDER BY published_at DESC LIMIT 20` |
| `post_saves_created_at_idx` | `post_saves` | `(created_at DESC)` | Saves listing: `ORDER BY created_at DESC` |

**Apply:** paste the file contents into the Supabase SQL editor and run. Both `CREATE INDEX IF NOT EXISTS` statements are idempotent.

**Verify:**
```sql
SELECT indexname FROM pg_indexes
WHERE indexname IN ('posts_status_published_at_idx', 'post_saves_created_at_idx');
```

Both index names should appear in the result before marking this migration applied.

**Why these two indexes?**

- `posts_author_status_idx` (0099) covers `(author_id, post_status)` — good for per-author filtered feeds — but the public feed query only filters on `post_status` and sorts by `published_at`. Without `posts_status_published_at_idx`, Postgres cannot use that index and falls back to a sequential scan + sort.
- `post_saves_post_created_idx` (0099) covers `(post_id, created_at DESC)` — efficient for "who saved this post" lookups — but a full saves listing sorted only by `created_at` still requires a seq-scan + sort. `post_saves_created_at_idx` on `(created_at DESC)` lets Postgres walk the index in order and stop at the LIMIT.

| `0103_post_media.sql` | Creates `post_media` table (id UUID PK, post_id→posts CASCADE, user_id→auth.users CASCADE, media_type text CHECK image\|video, storage_bucket/path, public_url, thumbnail_url, thumbnail_storage_path, mime_type, file_size_bytes bigint, duration_seconds float, width/height int, processing_status text CHECK pending\|ready\|failed DEFAULT pending, moderation_status text CHECK pending\|approved\|flagged\|rejected DEFAULT pending, sort_order int DEFAULT 0, created_at/updated_at timestamptz); indexes: `post_media_post_id_idx`, `post_media_user_id_idx`, `post_media_post_status_idx`; RLS enabled; `post_media_owner_write` policy (owner write + parent post ownership check); `post_media_public_select` policy (owner sees all, others see ready+approved+unblocked media on public or trip_only posts); storage bucket policies on `storage.objects` for `post-media` bucket (owner insert/delete, public read); `ALTER TABLE posts ADD COLUMN IF NOT EXISTS primary_media_type TEXT, media_count INTEGER NOT NULL DEFAULT 0, has_video BOOLEAN NOT NULL DEFAULT false`; `ALTER TABLE passport_postcards` same three columns; back-fills `primary_media_type/media_count/has_video` on existing rows of both tables. **RLS fix applied at deploy time**: migration file had `p.visibility = 'followers'` which is not a valid `post_visibility` enum value (production enum: `public\|trip_only\|private`); corrected to remove the friends-only branch before applying. | 2026-07-05 |
| `0104_compass_new_tables.sql` | Creates `compass_feedback` (per-recommendation in-feed feedback actions: not_now/hide/report/etc., RLS owner-only), `compass_recent_context` (persisted context session with 4h TTL, unique per user, RLS owner-only), `compass_settings` (user-level Compass privacy/data-use toggle settings, RLS owner-only); all tables idempotent (IF NOT EXISTS) **Correction 2026-07-17:** `compass_feedback` and `compass_settings` were missing live; applied via Management API. | 2026-07-05 |
| `0105_compass_performance_indexes.sql` | Adds covering indexes for Compass item hydrator queries: `events_compass_city_starts_idx` (city, starts_at, status, visibility), `events_compass_category_idx`, `trips_compass_destination_idx`, `discovery_places_compass_city_idx` + `discovery_places_compass_category_idx`, `places_compass_city_category_idx` (partial, excludes rejected), `profiles_compass_city_idx` (partial, active-only), `profiles_compass_city_role_idx`; all idempotent (IF NOT EXISTS) **Correction 2026-07-17:** original file referenced columns/tables that do not exist live (`events.status` (live: `state`), `trips.destination/starts_at`, `places`, `discovery_places.moderation_status/is_active`, `profiles.is_active`). **Rewritten 2026-07-17** against the real schema — now creates `events_compass_city_starts_idx` (city, starts_at, state, visibility), `events_compass_category_idx` (category, state, visibility, starts_at), `trips_compass_destination_idx` (destination_city, start_date, visibility, status), `discovery_places_compass_city_idx` (city, category, status), `discovery_places_compass_category_idx` (category, status), `profiles_compass_city_idx` (current_city, verification_status); `places` and role/is_active indexes removed. Applied via Management API; verified all six index names in `pg_indexes`. | 2026-07-05, rewritten+applied 2026-07-17 |
| `0106_engagement_indexes.sql` | Adds five composite indexes for cursor-based pagination in `GET /api/engagement/likes`: `idx_posts_likes_post_created` on `posts_likes (post_id, created_at DESC)`, `idx_post_reactions_post_emoji_created` on `post_reactions (post_id, emoji, created_at DESC)`, `idx_comment_likes_comment_created` on `comment_likes (comment_id, created_at DESC)`, `idx_highlight_likes_highlight_created` on `highlight_likes (highlight_id, created_at DESC)`, `idx_memory_likes_memory_created` on `memory_likes (memory_id, created_at DESC)`; all idempotent (IF NOT EXISTS). **Apply:** paste `artifacts/api-server/src/migrations/0106_engagement_indexes.sql` into the Supabase SQL editor and run. **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_posts_likes_post_created','idx_post_reactions_post_emoji_created','idx_comment_likes_comment_created','idx_highlight_likes_highlight_created','idx_memory_likes_memory_created');` — all five names must appear. | 2026-07-05 |
| `0108_circle_schema_tracked.sql` | **Canonical tracking for all Find Your Circle tables** (previously applied to production via non-canonical migrations 0115–0122). Creates seven tables — (1) `circle_visibility_settings` (PK user_id→profiles, global_enabled BOOLEAN DEFAULT false, visibility_mode CHECK status_only\|approximate_area\|venue_checkin\|precise_live, trip_sharing_default TEXT CHECK off\|status_only\|approximate_area\|venue_checkin DEFAULT status_only, event_sharing_default same, is_paused BOOLEAN DEFAULT false, paused_until TIMESTAMPTZ, consent_version TEXT, consented_at TIMESTAMPTZ, updated_at; RLS: owner all + service_role all; seeds find_your_circle_enabled and find_your_circle_disabled feature flags); (2) `circle_context_settings` (id UUID PK, user_id→profiles, context_type CHECK trip\|event, context_id UUID, enabled BOOLEAN DEFAULT true, visibility_mode_override TEXT nullable, paused BOOLEAN DEFAULT false, paused_until TIMESTAMPTZ, UNIQUE user_id+context_type+context_id; index: ccs_context_idx; RLS: owner all + service_role all); (3) `circle_presence` (id UUID PK, user_id→profiles, context_type, context_id, status CHECK active\|arrived\|with_group\|leaving\|safe\|needs_help DEFAULT active, status_label/approximate_label/venue_label TEXT, checked_in BOOLEAN, stale_after_secs INTEGER DEFAULT 1800, last_seen_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, is_stale BOOLEAN, needs_help BOOLEAN, UNIQUE user_id+context_type+context_id; indexes: cp_context_idx + cp_expires_at_idx + cp_last_seen_idx; RLS: owner read own row + owner write + service_role all); (4) `circle_checkins` (immutable log: id, user_id, context_type, context_id, checkin_type CHECK arrived\|with_group\|leaving\|safe\|needs_help, note/venue_label/approximate_label TEXT, created_at; indexes: ccin_user_context_idx + ccin_context_idx; RLS: owner read + owner insert + service_role all); (5) `circle_member_visibility_overrides` (id, user_id→profiles, target_user_id→profiles, context_type, context_id, direction CHECK hide_from_me\|hide_me_from, hidden BOOLEAN DEFAULT true, UNIQUE user_id+target_user_id+context_type+context_id+direction; indexes: cmvo_user_context_idx + cmvo_target_context_idx; RLS: owner all + service_role all); (6) `circle_meeting_points` (id, context_type, context_id, host_user_id→profiles, venue_label/approximate_label/description TEXT, is_active BOOLEAN DEFAULT true; index: cmp_context_active_idx; RLS: service_role all only — membership gate enforced at API layer); (7) `circle_audit_events` (immutable log: id, actor_user_id→profiles nullable, target_user_id→profiles nullable, context_type, context_id, event_type CHECK 11 values, metadata JSONB; indexes: cae_actor_idx + cae_target_idx + cae_context_idx + cae_event_type_idx; RLS: actor\|target read own rows + service_role all). All statements idempotent (IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, DROP POLICY IF EXISTS). **Apply:** paste `artifacts/api-server/src/migrations/0108_circle_schema_tracked.sql` into the Supabase SQL editor and run. This is safe on a database that already has these tables — all statements are guards. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('circle_visibility_settings','circle_context_settings','circle_presence','circle_checkins','circle_member_visibility_overrides','circle_meeting_points','circle_audit_events') ORDER BY table_name;` — all seven names must appear. `SELECT policyname, tablename FROM pg_policies WHERE tablename LIKE 'circle_%' ORDER BY tablename, policyname;` — every table must show at least a service_role policy. | 2026-07-05 |
| `0107_rent_buddy_admin_actions.sql` | Creates `rent_buddy_admin_actions` audit log table. This table was referenced by 20+ INSERT statements in `rentABuddy.ts` and `rentABuddyMarketplace.ts` (admin suspend/approve/feature actions) and declared in `database.types.ts`, but was absent from all prior migrations. Schema: `id UUID PK, admin_id UUID FK→profiles (nullable), target_type TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, notes TEXT, details JSONB, created_at TIMESTAMPTZ`; RLS enabled with service-role-only policy; indexes on `(admin_id, created_at DESC)` and `(target_type, target_id)`. **Apply:** paste `artifacts/api-server/migrations/0107_rent_buddy_admin_actions.sql` into the Supabase SQL editor and run. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name = 'rent_buddy_admin_actions';` — the table name must appear. Also run `SELECT policyname FROM pg_policies WHERE tablename = 'rent_buddy_admin_actions';` — `rb_admin_actions_svc` must appear. | 2026-07-05 |
| `0109_claim_invite_link_slot.sql` | Creates two SECURITY DEFINER functions used by `POST /api/trips/invite-link/:token/accept`: `claim_invite_link_slot(link_id uuid) RETURNS boolean` — increments `use_count` atomically gated on `max_uses`, returns FALSE when the cap is hit; `release_invite_link_slot(link_id uuid)` — decrements `use_count` (floors at 0) as a compensation step when the subsequent `trip_members` INSERT fails. Both functions revoke PUBLIC/anon/authenticated execute rights and grant only to `service_role`. **Apply:** paste `artifacts/api-server/src/migrations/0109_claim_invite_link_slot.sql` into the Supabase SQL editor and run (both `CREATE OR REPLACE FUNCTION` statements are idempotent). Must be applied before 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname IN ('claim_invite_link_slot', 'release_invite_link_slot');` — both names must appear. The pre-release `db-triggers` check confirms these are live before any EAS build. | 2026-07-05 |
| `0110_invite_link_idempotency.sql` | Creates `trip_invite_link_attempts` table (PK `link_id`+`user_id`, `claimed_at`; service-role-only access) and replaces the two-step claim with `claim_invite_link_slot_for_user(link_id, user_id) RETURNS text`. The combined function atomically: inserts the attempt row + increments `use_count` (returns `'claimed'`), or returns `'already_attempted'` if a prior request already claimed a slot that never completed (so the handler can skip re-claiming and retry the INSERT), or returns `'limit_reached'` when `max_uses` is exhausted. Both table and function are SECURITY DEFINER / service-role-only. **Apply:** paste `artifacts/api-server/src/migrations/0110_invite_link_idempotency.sql` into the Supabase SQL editor and run — must be applied after 0109. **Verify:** `SELECT relname FROM pg_class WHERE relname = 'trip_invite_link_attempts' AND relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');` — the table name must appear. Also `SELECT proname FROM pg_proc WHERE proname = 'claim_invite_link_slot_for_user';` — the function name must appear. | 2026-07-05 |
| `0113_cleanup_stale_invite_attempts.sql` | Creates `cleanup_stale_invite_link_attempts() RETURNS TABLE (link_id, user_id, claimed_at, trip_id)` SECURITY DEFINER function. Removes `trip_invite_link_attempts` rows where a matching `trip_members` row already exists for that trip+user — these arise when `clearAttempt()` fails silently after a successful join. Unlike `reconcile_invite_link_slots` (0111), no min-age gate is needed: if the member row exists the attempt row is definitively stale. No use_count adjustment is made (the slot was legitimately used). Concurrent calls are safe (plain DELETE is idempotent per PK). Called by `POST /api/admin/trips/reconcile-invite-slots` alongside `reconcile_invite_link_slots`, adding `staleAttempts` + `stale` fields to the response. **Status: Applied to production** — verified 2026-07-05 via Supabase Management API: `SELECT proname FROM pg_proc WHERE proname = 'cleanup_stale_invite_link_attempts'` returns `[{"proname":"cleanup_stale_invite_link_attempts"}]`. **Apply (if missing):** paste `artifacts/api-server/src/migrations/0113_cleanup_stale_invite_attempts.sql` into the Supabase SQL editor and run — safe to run after 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname = 'cleanup_stale_invite_link_attempts';` — function name must appear. | 2026-07-05 |
| `0111_reconcile_invite_slots.sql` | Creates `reconcile_invite_link_slots(min_age_minutes integer DEFAULT 5) RETURNS TABLE (link_id, user_id, claimed_at, trip_id)` SECURITY DEFINER function. Finds stranded invite-link slots — `trip_invite_link_attempts` rows older than `min_age_minutes` with no corresponding `trip_members` row for that trip+user — and for each: decrements `use_count` (floors at 0) in `trip_invite_links` and deletes the orphaned attempt row. Uses `FOR UPDATE OF ... SKIP LOCKED` so concurrent reconciliation runs never double-fix. Called by `POST /api/admin/trips/reconcile-invite-slots` (admin-only) and by the automated `InviteSlotSweeper` background job (see below). **Status: Applied to production** — verified 2026-07-05 via Supabase Management API: `SELECT proname, pronargs FROM pg_proc WHERE proname = 'reconcile_invite_link_slots'` returns `[{"proname":"reconcile_invite_link_slots","pronargs":1}]`. **Apply (if missing):** paste `artifacts/api-server/src/migrations/0111_reconcile_invite_slots.sql` into the Supabase SQL editor and run — must be applied after 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname = 'reconcile_invite_link_slots';` — function name must appear. The pre-release `db-triggers` check confirms this function is live before any EAS build. | 2026-07-05 |
| `0112_trip_members_invite_link_id.sql` | Adds `invite_link_id UUID REFERENCES trip_invite_links(id) ON DELETE SET NULL` (nullable) to `trip_members`. Enables per-link audit queries ("how many current members joined via link X?"). All pre-existing rows keep `NULL`; new members who join via an invite link have the column set by the `POST /api/trips/invite-link/:token/accept` handler. Also creates partial index `trip_members_invite_link_id_idx` on `(invite_link_id) WHERE invite_link_id IS NOT NULL`. `ON DELETE SET NULL` ensures deleting an invite link does not remove its members. **Apply:** paste `artifacts/api-server/src/migrations/0112_trip_members_invite_link_id.sql` into the Supabase SQL editor and run — must be applied after 0110 (requires `trip_invite_links` table). **Verify:** `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='trip_members' AND column_name='invite_link_id';` — one row must appear with `data_type='uuid'` and `is_nullable='YES'`. Also: `SELECT indexname FROM pg_indexes WHERE tablename='trip_members' AND indexname='trip_members_invite_link_id_idx';` — index name must appear. | 2026-07-05 |

### Invite-link stranded-slot cleanup — InviteSlotSweeper background job

The Postgres function added in migration 0111 (`reconcile_invite_link_slots`) is
called automatically by the `InviteSlotSweeper` background job in
`artifacts/api-server/src/lib/inviteSlotSweeper.ts`.  No additional migration is
required — the cleanup runs entirely in Node.js process space using the existing
service-role client.

**What it does**

On server startup (after a 60-second delay to let the service fully initialise)
and then on every subsequent interval, the sweeper calls:

```sql
SELECT * FROM reconcile_invite_link_slots(min_age_minutes => <TTL_MINUTES>);
```

For each row returned (a stranded attempt with no matching `trip_members` row)
the Postgres function has already:
1. Decremented `use_count` (floored at 0) in `trip_invite_links`.
2. Deleted the orphaned `trip_invite_link_attempts` row.

The sweeper logs the number of recovered slots at `INFO` level when any are
found, and at `DEBUG` level when the run finds nothing.  Failures are logged at
`ERROR` and tracked in `consecutiveFailures` on `getSweeperStatus()`.

**Configuration (env vars in `artifacts/api-server/.env`)**

| Env var | Default | Meaning |
|---|---|---|
| `INVITE_SLOT_SWEEP_TTL_HOURS` | `24` | Attempt rows older than this (with no member row) are cleaned up |
| `INVITE_SLOT_SWEEP_INTERVAL_HOURS` | `1` | How often the sweeper runs |

Lowering `INVITE_SLOT_SWEEP_TTL_HOURS` below the expected maximum request
latency (a few seconds) is unsafe — it would age out in-flight legitimate
requests.  The 24-hour default is deliberately generous.

**Manual trigger**

An on-demand reconcile is also available via:

```
POST /api/admin/trips/reconcile-invite-slots
{ "minAgeMinutes": 5 }   // optional; defaults to 5
```

This is the admin-only HTTP endpoint wired to the same Postgres function.

| `0108_rent_buddy_spec_tables.sql` | Adds three functional tables and four compatibility VIEW aliases. New tables: (1) `buddy_services` — typed service catalog per buddy (category, title, hourly/half-day/full-day rates, min/max hours, group size, approval flag); RLS: public read, owner write, service-role all. (2) `buddy_availability_exceptions` — structured per-date availability overrides with `buddy_exception_type` enum (`blocked`, `time_blocked`, `vacation`, `available_only`); RLS: public read, owner write, service-role all. (3) `buddy_booking_events` — immutable audit log of booking state transitions written by route handlers on accept/decline/start/complete/cancel; fields: `booking_id`, `actor_user_id`, `event`, `from_status`, `to_status`, `metadata JSONB`; RLS: parties to booking can read, service-role all. VIEW aliases: `buddy_booking_checkins → rent_buddy_safety_checkins`, `buddy_change_requests → rent_buddy_route_change_requests`, `buddy_favorites → rent_buddy_saved`, `buddy_booking_requests → rent_buddy_bookings`. **Apply:** paste `artifacts/api-server/migrations/0108_rent_buddy_spec_tables.sql` into the Supabase SQL editor and run. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('buddy_services','buddy_availability_exceptions','buddy_booking_events') ORDER BY table_name;` — all three names must appear. `SELECT table_name FROM information_schema.views WHERE table_name IN ('buddy_booking_checkins','buddy_change_requests','buddy_favorites','buddy_booking_requests');` — all four view names must appear. **Correction 2026-07-16:** this migration was never actually applied — its `ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS` is invalid PostgreSQL syntax and would have failed. A fixed version (guarded DO block) was applied as part of `0134_rent_buddy_schema_rebuild.sql`. | recorded 2026-07-05 but never applied — see 0134 |

| `0115_circle_visibility_settings.sql` | Non-canonical origin file for `circle_visibility_settings`. **Now tracked in canonical** `0108_circle_schema_tracked.sql` — apply that file instead. | tracked in 0108 |
| `0116_circle_context_settings.sql` | Non-canonical origin file for `circle_context_settings`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0117_beta_feature_flags.sql` | Seeds all beta-phase feature-gate and kill-switch flags into `feature_flags` using `ON CONFLICT (flag) DO NOTHING` so re-runs are safe and existing rows are never overwritten. Feature gates (enabled = true): `rent_buddy_enabled`, `safe_return_live_share_enabled`, `find_your_circle_enabled`, `compass_ai_enabled`, `hidden_gems_enabled`, `push_notifications_enabled`. Kill switches (enabled = false): `disable_signups`, `disable_posting`, `disable_messaging`, `disable_rent_buddy_booking` (blocks `POST /api/rent-a-buddy/bookings`), `city_launch_mode`, `invite_only_beta`. Kill-switch enforcement: `disable_posting` → `POST /posts` (posts.ts); `disable_messaging` → `POST /threads/:id/messages` (messaging.ts); `disable_rent_buddy_booking` → `POST /api/rent-a-buddy/bookings` (rentABuddy.ts); `disable_signups` + `invite_only_beta` → `GET /api/auth/signup-status` (auth.ts — mobile app must call this before Supabase Auth sign-up). All gates are fail-open. Ban enforcement: `requireUser` (lib/http.ts) now reads `profiles.account_status` and returns 403 for `banned` or `suspended` accounts; fail-open on DB error. Hide-content audit: `logModerationAction` now resolves the content owner's profile UUID first (falls back to admin UUID) so the FK to `profiles(id)` is always satisfied. Admin lookup: `GET /admin/users` now returns `onboardingStatus` from `compass_analytics`. Full kill-switch audit in `docs/beta-db-audit.md`. **Apply:** paste `artifacts/api-server/src/migrations/0117_beta_feature_flags.sql` into the Supabase SQL editor and run. **Verify:** `SELECT flag, enabled FROM feature_flags WHERE flag IN ('rent_buddy_enabled','disable_signups','disable_posting','disable_messaging','disable_rent_buddy_booking','invite_only_beta') ORDER BY flag;` — all 6 rows must appear. Applied via Supabase Management API; verify query returned all 6 flags (kill switches false, `rent_buddy_enabled` true). | 2026-07-16 |
| `0117_circle_presence.sql` | Non-canonical origin file for `circle_presence`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0118_circle_checkins.sql` | Non-canonical origin file for `circle_checkins`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0119_circle_member_visibility_overrides.sql` | Non-canonical origin file for `circle_member_visibility_overrides`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0120_circle_meeting_points.sql` | Non-canonical origin file for `circle_meeting_points`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0121_circle_audit_events.sql` | Non-canonical origin file for `circle_audit_events`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0123_engagement_user_indexes.sql` | Adds five user-perspective indexes for engagement like/reaction tables — complements the post-perspective indexes from migration 0106. `idx_posts_likes_user_created` on `posts_likes (user_id, created_at DESC)`, `idx_post_reactions_user_created` on `post_reactions (user_id, created_at DESC)`, `idx_comment_likes_user_created` on `comment_likes (user_id, created_at DESC)`, `idx_highlight_likes_user_created` on `highlight_likes (user_id, created_at DESC)`, `idx_memory_likes_user_created` on `memory_likes (user_id, created_at DESC)`. All idempotent (IF NOT EXISTS). Covers the reverse lookup "which posts/comments/highlights/memories has a given user liked?" — used by profile pages and the 'liked by me' feed indicator; without these indexes Postgres must sequentially scan each like table filtered by user_id. **Apply:** applied via the Supabase Management API query endpoint. **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_posts_likes_user_created','idx_post_reactions_user_created','idx_comment_likes_user_created','idx_highlight_likes_user_created','idx_memory_likes_user_created');` — all five names must appear (verified 2026-07-16). | 2026-07-16 |
| `0124_trip_crew_location_sessions_drift.sql` | Fixes schema drift on `trip_crew_location_sessions` that made the 5-minute live-share sweeper fail with PGRST204 in production. Adds `status` (TEXT NOT NULL DEFAULT 'active', CHECK active\|stopped\|expired), `started_at` (TIMESTAMPTZ NOT NULL DEFAULT now()), `stopped_at` (TIMESTAMPTZ), `visibility_level` (TEXT NOT NULL DEFAULT 'neighborhood', CHECK city_only\|neighborhood\|nearby). Backfills status from `ended_at`/`expires_at`, adds `crew_loc_sessions_status_idx (status, expires_at)`, and widens the `trip_crew_location_events.event_type` CHECK to include `live_share_started`, `live_share_stopped`, `live_share_expired`, `access_revoked` (the event names the service actually writes). All idempotent. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='trip_crew_location_sessions';` — status/started_at/stopped_at/visibility_level must appear. | applied 2026-07-16 |
| `0130_rent_buddy_place_coords.sql` | Adds `lat DOUBLE PRECISION` and `lng DOUBLE PRECISION` to `rent_buddy_waitlist`, and to `rent_buddy_requests` when it exists (`ALTER TABLE IF EXISTS` — that table comes from `0048_rent_buddy_marketplace.sql`, whose `CREATE TABLE` now also includes lat/lng). Lets open buddy requests and waitlist entries created from a canonical picked place keep coordinates for proximity-aware matching/notifications. Idempotent. **Verify:** `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('rent_buddy_waitlist','rent_buddy_requests') AND column_name IN ('lat','lng');` | applied 2026-07-16 (as part of the 0134 rebuild — the same lat/lng ALTERs are included in `0134_rent_buddy_schema_rebuild.sql`; verified 4 rows via information_schema) |

### Stale migration file — `artifacts/api-server/migrations/0041_notifications.sql`

This file is **not applied to production** and is superseded by `0062_notifications_schema.sql` (applied 2026-06-28). The 0062 file is the authoritative notification schema: it adds `push_retry_queue`, uses `public.profiles(id)` foreign keys, and has the correct RLS policy names. Do not apply `0041_notifications.sql`.

| `0125_canonical_locations.sql` | Creates `canonical_locations` — the universal location registry backing the app-wide location picker. One row per real-world location; provider variants ("Cebu" / "Cebu City" / Foursquare venue ids) merge via `normalized_name` + kind-class + proximity rules in `src/lib/canonicalLocations.ts`. Columns: `id uuid PK`, `name`, `normalized_name`, `kind`, `country`, `country_code`, `region`, `lat/lng`, `aliases text[]`, `provider_ids jsonb`, timestamps. Indexes on `normalized_name` and `(kind, country_code)`. RLS: public read, service-role write. Server degrades gracefully if missing (resolve returns null canonicalId). **Applied 2026-07-15 via Supabase Management API** (`POST /v1/projects/{ref}/database/query` — note: direct psql and pooler connections are unreachable from this workspace; the Management API with `SUPABASE_ACCESS_TOKEN` is the working path). **Verify:** `SELECT tablename, rowsecurity FROM pg_tables WHERE tablename='canonical_locations';` — one row, rowsecurity true. | applied 2026-07-15 |
| `0126_canonical_locations_unique.sql` | Unique expression index `uq_canonical_locations_identity` on `canonical_locations (normalized_name, kind-class CASE, COALESCE(country_code,''))` — closes the concurrent find-then-insert race that could create two canonical rows for one real place. The resolver catches `23505` and re-matches once. The CASE must stay in sync with `kindClass()` in `src/lib/canonicalLocations.ts`. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname='uq_canonical_locations_identity';` — one row. | applied 2026-07-15 |
| `0124_stamp_definitions_universal_artwork.sql` | Adds nullable `universal_artwork_url text` to `stamp_definitions` — the AI-generated universal stamp artwork image URL rendered by the mobile passport stamp collection. Server code degrades gracefully: stamp routes probe for the column and omit it from selects until this migration is applied, and the `/me/stamps` artwork enrichment is best-effort. **Apply:** paste `artifacts/api-server/src/migrations/0124_stamp_definitions_universal_artwork.sql` into the Supabase SQL editor and run. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='stamp_definitions' AND column_name='universal_artwork_url';` — one row must appear. | applied 2026-07-16 |
| `0127_layover_system.sql` | Recreates the full layover backend that was never applied (original 0044 sat in the stale migrations dir): `airport_profiles` (+`canonical_location_id`), `layover_sessions` (+`canonical_city_id`, `share_city_status`, `return_reminder_at`), `layover_recommendations`, `layover_events` (extended event CHECK list), NEW `layover_plan_stops` (mini-itinerary, owner-only RLS via session join), share partial index, and feature-flag seeds using the correct `flag` column (all 5 airport/layover flags enabled). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name LIKE $$layover| `0127_layover_system.sql` | Recreates the full layover backend that was never applied (original 0044 sat in the stale migrations dir): `airport_profiles` (+`canonical_location_id`), `layover_sessions` (+`canonical_city_id`, `share_city_status`, `return_reminder_at`), `layover_recommendations`, `layover_events` (extended event CHECK list), NEW `layover_plan_stops` (mini-itinerary, owner-only RLS via session join), share partial index, and feature-flag seeds using the correct `flag` column (all 5 airport/layover flags enabled). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'layover%';` — 4 rows incl. `layover_plan_stops`. | applied 2026-07-15 |

| `0128_posts_canonical_location.sql` | Adds nullable `canonical_location_id uuid` (FK → `canonical_locations.id`, ON DELETE SET NULL) + partial index `idx_posts_canonical_location` on `posts` — the universal-registry reference written by the postcard composer's location picker. The postcards create route degrades gracefully (retries without the column on PGRST204) so unmigrated environments keep posting. Root-cause context: POST /api/postcards previously wrote nonexistent `event_id`/`place_id` columns → PGRST204 → every composer post failed with a raw db_error banner; provider place refs now map to `location_place_id`. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='posts' AND column_name='canonical_location_id';` — one row. | applied 2026-07-15 |
| `0129_post_media_stamp_overlay.sql` | Adds nullable `stamp_overlay` jsonb to `post_media` — optional decorative passport-stamp overlay metadata written at upload-complete (stamp definition id, artwork URL pinned server-side at publish, render style, normalized position/scale/rotation/opacity). Overlay is non-destructive (original photo untouched); complete never fails because of overlay problems (ineligible/unavailable stamps are skipped with a warning flag), and feed projections probe for the column so unmigrated environments degrade gracefully. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='post_media' AND column_name='stamp_overlay';` — one row. | applied 2026-07-15 |
| `0130_user_account_states_updated_at.sql` | Adds `updated_at timestamptz NOT NULL DEFAULT now()` to `user_account_states` — POST /api/me/deactivate and /me/reactivate upsert this column but migration 0063 never created it, so every deactivate 500'd (PGRST204). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='user_account_states' AND column_name='updated_at';` — one row. | applied 2026-07-15 |
| `0131_location_mode_check_update.sql` | Widens `location_preferences_location_mode_check` from the legacy set ('precise','city','off') to the API vocabulary ('off','city_only','nearby','live_during_activity','trusted_circle_live') plus legacy values — every PATCH /api/me/location-preferences mode change violated the old CHECK and 500'd. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='location_preferences_location_mode_check';` — must list city_only/nearby/etc. | applied 2026-07-15 |
| `0132_passport_visibility_prefs_columns.sql` | Adds the six columns the visibility-preferences routes actually use (`default_stamp_visibility`, `default_memory_visibility`, `show_city_map`, `show_neighborhoods`, `show_plan_stamps`, `show_safe_return_stamps`) to `passport_visibility_preferences`, which migration 0042 created with only legacy columns (stamps_visible/memories_visible/map_visible) — every PATCH /api/me/passport/visibility-preferences 500'd with PGRST204. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='passport_visibility_preferences' AND column_name IN ('default_stamp_visibility','show_city_map');` — two rows. | applied 2026-07-15 |
| `0133_rent_buddy_availability_alignment.sql` | Fixes buddy vacation/blocked-date persistence end-to-end. (1) Recreates `rent_buddy_availability` in the per-date-slots shape the dashboard routes use (live table kept a pre-0047 legacy shape — `date_from`/`date_to`/`is_blocked` — so 0047's CREATE TABLE IF NOT EXISTS silently no-oped; legacy table verified empty before drop, guarded with a RAISE EXCEPTION otherwise). (2) Creates `buddy_availability_exceptions` (+`buddy_exception_type` enum, RLS, UNIQUE(buddy_id,exception_date), range index) — the table `POST /api/rent-a-buddy/bookings` consults to reject bookings on blocked/vacation dates; carried over from unapplied 0108_rent_buddy_spec_tables.sql minus its invalid `ADD CONSTRAINT IF NOT EXISTS` statement. (3) Adds `available_now`, `available_now_until`, `min_notice_hours`, `buffer_minutes`, `max_bookings_per_day` to `rent_buddy_profiles`, backing the new `PATCH /api/rent-a-buddy/dashboard/availability/settings` route. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_availability' AND column_name='date';` — one row; `SELECT 1 FROM information_schema.tables WHERE table_name='buddy_availability_exceptions';` — one row. | applied 2026-07-15 |
| `0134_rent_buddy_schema_rebuild.sql` | Full rent_buddy schema rebuild fixing the drifted live DB. The live `rent_buddy_*` tables kept a pre-0047 legacy shape (`rent_buddy_profiles` had 14 old columns — no `status`/`admin_status`/`display_name`/`city`/`categories`/`hourly_rate_usd`; `rent_buddy_bookings` used `date_from`/`date_to`), so buddy sign-up, search, and bookings all failed against production. All drifted tables verified empty (a run-time RAISE EXCEPTION guard re-verifies), then dropped with CASCADE and rebuilt from the canonical chain: 0047 → 0048_rollout → 0048_marketplace → 0051 → 0107 → 0108 (with its invalid `ADD CONSTRAINT IF NOT EXISTS` replaced by a guarded DO block) → 0109 → 0110 → 0111 → 0112 → 0113 → 0133. Kept (had data): `rent_buddy_city_rollouts` (+ added missing `country`, `status_changed_at`, `status_changed_by`, `target_launch_date`, `buddy_cap`), `rent_buddy_fee_rules`, `rent_buddy_global_controls` (+ added `updated_by_admin_id`); their RLS policies are dropped/recreated. Trailing route-alignment ALTERs add columns routes select but no prior migration created: `rent_buddy_profiles.completed_count/cancel_count/no_show_count/favorites_count/expo_push_token`, and realign `rent_buddy_admin_actions` to the 0107 shape (nullable `admin_id`, TEXT `target_id`, `details JSONB`). **Applied 2026-07-16 via Supabase Management API, one PART per request (0112 split so `ALTER TYPE ... ADD VALUE` commits before the new value is used).** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_profiles' AND column_name IN ('status','admin_status','display_name','city','categories','hourly_rate_usd','favorites_count');` — 7 rows; `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_bookings' AND column_name IN ('booking_date','start_time','duration_h');` — 3 rows. E2E verified: buddy profile insert, `BUDDY_PUBLIC_COLUMNS` select, and booking insert all succeed via PostgREST. | applied 2026-07-16 |
| `0135_rent_buddy_meetup_base_coords.sql` | Adds nullable `meetup_base_lat`/`meetup_base_lng` (DOUBLE PRECISION, range CHECKs) to `rent_buddy_profiles` — a buddy-chosen, neighbourhood-level meetup-base pin used by `POST /api/rent-a-buddy/search` for per-buddy distance chips (falls back to city-centre geocoding when unset). Set via `PATCH /api/rent-a-buddy/me/profile` (`meetupBaseLat`/`meetupBaseLng`, both-or-neither, null clears). **Note:** the column is in the buddy search select list, so environments missing it fail search entirely (probe added to schemaDriftCheck). **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_profiles' AND column_name LIKE 'meetup_base%';` — two rows. | applied 2026-07-16 |
| `0136_stamp_queue_requeue_cap.sql` | Adds `requeue_count int NOT NULL DEFAULT 0` to `stamp_generation_queue`, extends the status CHECK with terminal `permanently_failed`, and recreates `uix_queue_catalog_active` so permanently_failed rows don't count as "active" (otherwise admin regenerate could never enqueue a new job). Worker auto-requeue (`requeueStaleFailedJobs`) increments `requeue_count` each round and moves jobs at the cap (`STAMP_FAILED_REQUEUE_MAX_ROUNDS`, default 3) to `permanently_failed`; manual admin re-queue resets both `attempts` and `requeue_count` to 0. **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='stamp_generation_queue' AND column_name='requeue_count';` — one row. | applied 2026-07-16 |
| `0138_city_country_geocode_cache.sql` | Creates `city_country_geocode_cache` (city_key TEXT PK — normalised city name, country, country_code with `^[A-Z]{2}# Applied Migrations

All migrations have been applied to production Supabase unless noted otherwise.

> **Warning — "applied" claims in this file are not authoritative.** Always verify against the live database (`information_schema.tables` / `information_schema.columns`) before relying on a row here. Example: `0108_rent_buddy_spec_tables.sql` was recorded as applied on 2026-07-05 but was never actually run (it contains invalid `ADD CONSTRAINT IF NOT EXISTS` syntax and would have failed), and the whole `0047`–`0113` rent_buddy chain was found unapplied on 2026-07-16 despite being listed here — the live tables still had a pre-0047 legacy shape. See `0134_rent_buddy_schema_rebuild.sql`.

> **Contributing reminder:** When you apply a new migration to Supabase, immediately append a row to this table before merging. Include the filename, a plain-English description of every table/column/index/policy created or altered, and the date applied. Skipping this step is the primary cause of log drift.

| Migration | Description | Applied |
|-----------|-------------|---------|
| `0102_universal_stamp_catalog.sql` (supabase/migrations) | Creates five tables: `universal_stamp_catalog` (canonical stamp entries, unique on (canonical_location_key, stamp_type), status pending_artwork/approved/rejected/archived), `stamp_artwork_versions` (AI/admin artwork candidates, FK to catalog, deferred FK back via `fk_catalog_active_version`), `stamp_generation_queue` (AI artwork job queue with locking; one active job per catalog entry via partial unique index), `stamp_admin_audit_log` (append-only admin actions), `stamp_reconciliation_log` (links existing stamps to catalog entries). Adds nullable `catalog_id uuid → universal_stamp_catalog(id)` to both `passport_stamps` and `user_stamps` with indexes. RLS on all five tables: service_role full access; authenticated users can SELECT approved catalog entries and approved artwork versions. Also creates `stamp-artwork` storage bucket (public) with public-read and service-role-write policies. Applied via Supabase Management API; reconciliation script (`artifacts/api-server/src/scripts/reconcileStampCatalog.ts`) run twice (idempotent): 3 catalog entries created, 9/10 user_stamps linked (1 row has no country/city — unresolvable), 3 generation jobs queued. | 2026-07-16 |
| `0120_passport_section_order.sql` | Adds `passport_section_order TEXT[]` (nullable) to `profiles` — owner's preferred passport section order (`identity`, `stamps`, `highlights`, `tabs`, `dossier`); NULL = canonical order. Read/written by GET/PATCH `/api/me/profile`; visitor/public views never read it. | 2026-07-15 |
| `0119_toggle_flag_atomic.sql` | Creates `toggle_feature_flag_with_audit(p_flag, p_new_enabled, p_changed_by_id)` SECURITY DEFINER plpgsql function; performs UPDATE feature_flags + INSERT feature_flag_audit_log in one transaction with row-level locking (FOR UPDATE); raises P0002 if the flag doesn't exist; called by PATCH /admin/feature-flags/:flag so the toggle and audit row are always atomic. | 2026-07-07 |
| `0118_feature_flag_audit_log.sql` | Creates `feature_flag_audit_log` table (`id BIGSERIAL PK`, `flag TEXT → feature_flags(flag) ON DELETE CASCADE`, `changed_by_user_id UUID → auth.users(id) ON DELETE SET NULL`, `old_enabled BOOLEAN`, `new_enabled BOOLEAN`, `changed_at TIMESTAMPTZ DEFAULT NOW()`); indexes on `(flag, changed_at DESC)` and `changed_by_user_id`; RLS enabled with no public policies (service-role only). | 2026-07-06 |
| `0114_add_max_members_to_trips.sql` | Adds nullable `max_members INTEGER` column to `trips`. NULL means no member cap. When set, the invite-link accept handler returns 410 gone before claiming a slot if the accepted-member count has reached the limit. | 2026-07-05 |
| `0010_trip_plan.sql` | Creates `trip_plan_items` table with RLS policies (select/insert/update for trip members/owners) and a partial unique index on `(trip_id, source_type, source_id)` | 2026-06-21 |
| `0011_message_type.sql` | Adds `msg_type` (default `'text'`) and `subtype` columns to `messages`; partial index on `subtype` | 2026-06-21 |
| `0012_daily_briefs.sql` | Creates `daily_briefs` table with per-user/per-day uniqueness constraint and RLS (users read own rows only); service role handles all writes | 2026-06-21 |
| `0013_daily_briefs_cleanup.sql` | `daily_briefs_brief_date_idx` index on `daily_briefs(brief_date)` — keeps the nightly purge DELETE fast as the table grows | 2026-06-21 |
| `0014_profile_about_me.sql` | Adds `spoken_languages`, `default_language`, `travel_styles`, `travel_pace`, `budget_style`, `travel_group_style`, `looking_for`, `comfort_level`, `availability_tags`, `planning_style`, `public_social_links` to `profiles` | 2026-06-22 |
| `0015_blocks.sql` | Creates `blocks` table (blocker_id, blocked_id, unique constraint, RLS) and `is_blocked(a, b)` SECURITY DEFINER helper function | 2026-06-22 |
| `0016_thread_reads.sql` | Adds `last_read_at timestamptz` to `message_thread_members`; index for unread-count queries | 2026-06-22 |
| `0017_job_health.sql` | Creates `job_health` table (primary key: `job text`) to persist background-job last-run timestamps; used by `GET /api/healthz/cleanup` to report `cleanupHealthy` across server restarts | 2026-06-22 |
| `0018_preferred_language.sql` | Adds `preferred_language` (nullable text, BCP-47) to `profiles`; overrides `preferred_message_language` in the translation pipeline when set | 2026-06-22 |
| `0019_proposed_time.sql` | Adds `proposed_time TIME` (nullable) to `meetup_time_options` — stores exact HH:MM per time-poll slot alongside the coarse time_block | 2026-06-22 |
| `0020_notifications_inbox_viewed.sql` | Adds `notifications_inbox_viewed_at timestamptz` to `profiles`; used by `GET /api/me/unread-counts` to compute unread notification badge count | 2026-06-21 |
| `0021_plan_edit_permission.sql` | Adds `plan_edit_permission` column to `trips` (enum: `owner_only \| all_members \| specific_members`, default `all_members`) and creates `plan_editors` join table with RLS; used by plan permission system | 2026-06-22 |
| `0022_availability_nudges.sql` | Creates `availability_nudges` table (sender_id, recipient_id, trip_id, nudge_date, sent_on); UNIQUE(recipient_id,trip_id,sent_on) rate-limits to one nudge per recipient per trip per day; RLS: recipients read own rows | 2026-06-22 |
| `0023_push_tokens.sql` | Adds `expo_push_token TEXT` to `profiles`; stores Expo push token per device so the API server can send push notifications | 2026-06-22 |
| `0024_post_engagement.sql` | Creates `posts_likes` (post_id+user_id unique, RLS) and `posts_comments` (body, soft-delete, RLS) tables; adds `like_count`, `comment_count`, `share_count` integer columns (DEFAULT 0) to `posts` | 2026-06-22 |
| `0025_location_system.sql` | Creates `user_location_state` (per-user GPS/manual-city upsert, unique on user_id, RLS) and `passport_stamps_gps` (GPS-earned stamp events, unique on user+type+country+city, RLS) tables; adds `location_source`, `stamp_city/country/label/unlocked_at` columns to `postcards` if it exists | 2026-06-22 |
| `0026_highlights.sql` | Creates `highlights`, `highlight_views`, `highlight_likes`, `highlight_replies`, `highlight_reports` tables with RLS; visibility enum (public/travelers_nearby/circle_only/trip_only/private); 24h default expiry, soft-delete, view/like/reply/report engagement | 2026-06-22 |
| `0028_highlights_last_viewed.sql` | Adds `highlights_last_viewed_at timestamptz` to `profiles`; updated by `POST /api/me/highlights/mark-viewed`; used by `GET /api/me/unread-counts` to compute `newHighlights` badge count | 2026-06-26 |
| `0029_discovery_places.sql` | Creates `discovery_places` table (id, city, name, place_type, category, neighborhood, blurb, image_url, submitted_by→profiles, saved_count, tag, note, rating, source, status, verified, created_at); RLS (public read, auth insert/update/delete own); indexes on city, place_type, created_at; used by `GET /api/discovery/community` | 2026-06-26 |
| `0032_location_preferences.sql` | Creates `location_preferences` table (user_id PK→profiles, location_mode enum, sharing_paused, pulse/discovery visibility enums, safe_return_enabled, trusted_circle_share, hotel_blur_enabled, updated_at); RLS (users manage own row) | 2026-06-26 |
| `0033_location_sessions.sql` | Creates `location_sessions` table (id, user_id, session_type enum, started_at, ended_at, resolved_city/country, trip_id, plan_item_id, metadata); RLS (users manage own rows, service-role all) | 2026-06-26 |
| `0034_geo_zones.sql` | Creates `geo_zones` table (id, name, zone_type enum, center_lat/lng, radius_meters, polygon_geojson, country_code, city, created_by→profiles, is_system, metadata); RLS (public read, auth create own, service-role all) | 2026-06-26 |
| `0035_plan_geofences.sql` | Creates `plan_geofences` table (id, trip_id→trips, plan_item_id→trip_plan_items, zone_id→geo_zones, trigger_type enum, notify_members bool, message_template, last_triggered_at); RLS (trip members read/manage) | 2026-06-26 |
| `0036_pulse_geo_tags.sql` | Creates `pulse_geo_tags` table (id, post_id→posts, geo_zone_id→geo_zones, tag_type enum, display_label, confidence_score, source enum, created_at); RLS (public read); used by Pulse location context display | 2026-06-26 |
| `0037_feature_flags.sql` | Creates `feature_flags` table (flag text PK, enabled bool, description, updated_at); seed rows for location intelligence phases 1–6; service-role manages flags | 2026-06-26 |
| `0039_plan_geofence_full.sql` | Expands `plan_geofences` (public_preview_level, exact_visibility, check_in_required, window start/end, arrival_status_visible, no_show_affects_reliability, location_name, city, neighborhood, venue_name, host_revealed, UNIQUE trip_id); adds `plan_checkins` (per-member attendance status with upsert), `plan_attendance_events` (audit log: suspicious/late/override events), `geofence_admin_settings` (single-row id=1 default/min/max radius config) | 2026-06-26 |
| `0041_trip_crew_location.sql` | Creates `trip_crew_location_preferences` (per-user/per-trip ghost mode + visibility defaults, RLS), `trip_crew_location_sessions` (timed live-share sessions with allowed_member_ids, expires_at, RLS), `trip_crew_location_events` (audit log for ghost mode on/off and live share events, RLS); feature flag seeds for `trip_crew_map_enabled`, `trip_crew_live_share_enabled`, `trip_crew_ghost_mode_enabled` | 2026-06-26 |
| `0042_passport_stamps.sql` | Creates `passport_stamps` (dedup unique index on user/stamp_type/country/city, NO lat/lng stored), `passport_memories` (suggested→active→dismissed lifecycle), `passport_contribution_events` (append-only, no Trust Score modification), `passport_visibility_preferences`; feature flag seeds for passport_stamps/memories/map/contribution | 2026-06-26 |
| `0043_tags_hashtags.sql` | Creates `tags` (per-@mention dedup on source_type+source_id+tagged_user_id), `hashtags` (canonical slug registry with block/trending flags), `hashtag_usage` (dedup per hashtag+source), `user_hashtag_follows`; adds `tag_permission` enum (`anyone\|interacted\|friends_only\|nobody`, default `anyone`) to `profiles`; `increment_hashtag_usage_count(uuid)` SECURITY DEFINER helper | 2026-06-26 |
| `0044_hashtag_reports.sql` | Creates `hashtag_reports` table (hashtag_id, reporter_id, reason enum: spam/misleading/abusive, created_at); RLS: auth users insert own rows, service role reads all; indexes on hashtag_id and reporter_id | 2026-06-26 |
| `0046_tag_suppression.sql` | Adds `suppressed BOOLEAN NOT NULL DEFAULT FALSE` + `suppressed_at TIMESTAMPTZ NULL` to `tags`; partial indexes for active-by-source and suppressed-by-user lookups; used by soft-delete self-tag removal flow | 2026-06-26 |
| `0047_rent_buddy.sql` | Creates all `rent_buddy_*` tables: profiles, applications, availability, packages, addons, saved, waitlist, bookings, booking_extensions, route_stops, route_change_requests, safety_checkins, safety_events, user_limits, emergency_contacts_snapshot, reviews, disputes, policy_flags, admin_actions; seeds `rent_buddy_enabled` feature flag. **Correction 2026-07-16:** despite the applied date, the live DB kept a pre-0047 legacy shape (14-column profiles, `date_from`/`date_to` bookings); actually applied as part of `0134_rent_buddy_schema_rebuild.sql`. | 2026-06-26 (not actually applied — see 0134) |
| `0048_booking_stay_connected.sql` | Adds `stay_connected_traveler BOOLEAN NOT NULL DEFAULT FALSE` and `stay_connected_buddy BOOLEAN NOT NULL DEFAULT FALSE` to `rent_buddy_bookings`; replaces ephemeral in-memory Map so stay-connected opt-ins survive server restarts and work across multiple API instances | 2026-06-26 |
| `0049_delayed_geotag_posts.sql` | Adds `location_privacy_mode` enum, `delayed_post_status` enum, `location_sensitivity_level` enum; new columns to `posts` (`post_status`, `location_privacy_mode`, `original_lat/lng`, `public_lat/lng`, `public_location_label`, `venue_name/id`, `geofence_radius_meters`, `publish_after_exit`, `publish_after_time`, `publish_eligible_at`, `exited_geofence_at`, `published_at`, `geotag_credit_awarded`, `location_sensitivity_level`, `user_gps_lat/lng`); creates `delayed_post_location_events` table (audit log: exit_detected/manually_released/geotag_credit_awarded/privacy_changed/publish_skipped/safe_return_hold/canceled) with RLS | 2026-06-26 |
| `0050_suggestion_seen.sql` | Creates `user_suggestion_seen` table (user_id PK→profiles, seen_ids text[], expires_at, updated_at); RLS enabled (service role only — no user-facing policies); `user_suggestion_seen_expires_idx` on expires_at for fast nightly purge; backs the hybrid L1/L2 suggestion-seen cache so the 7-day freshness window survives server restarts | 2026-06-26 |
| `0051_trip_members_user_role_idx.sql` | `trip_members_user_role_idx` composite index on `trip_members(user_id, role)` — lets Postgres seek directly to a user's trip memberships instead of seq-scanning the full table; hot path for the shared-destination caller query in GET /users/search and GET /users/suggestions | 2026-06-26 |
| `0090_rent_buddy_rollout_tables.sql` | Captures rollout tables previously applied inline. Creates `rent_buddy_city_rollouts` (UUID id PK, city UNIQUE, `rent_buddy_city_status` enum `disabled/waitlist_only/buddy_applications_open/internal_testing/beta_testing/public_mvp/paused/suspended`, RLS with `rb_rollout_public_read` + `rb_rollout_svc` policies); `rent_buddy_beta_access` (user+city UNIQUE, `rb_beta_own_read` + `rb_beta_svc`); `rent_buddy_launch_checklists` (9 QA booleans, UNIQUE city_rollout_id); `rent_buddy_launch_audit_logs` (service-role append-only); `rent_buddy_global_controls` (INT PK=1, `all_bookings_paused`, `applications_paused`, `cash_balance_paused`, `nightlife_paused`, `force_full_in_app`, `force_public_meetup`, `force_delayed_posting`, `updated_by_admin_id`, `rb_global_svc` RLS); forces `rent_buddy_enabled = TRUE` (ON CONFLICT DO UPDATE) and inserts 9 MVP feature flags (ON CONFLICT DO NOTHING); all statements idempotent | applied |
| `0062_notifications_schema.sql` | Creates full push notification pipeline schema: `notifications` (in-app Activity Centre rows), `notification_devices` (Expo push tokens per device, UNIQUE user+token), `notification_preferences` (global per-user delivery toggles), `notification_category_preferences` (per-category overrides), `notification_delivery_attempts` (audit log for every dispatch, service-role only), `push_retry_queue` (transient-failure retry with exponential backoff, service-role only), `activity_events` (raw event log); seeds feature flags `notifications_enabled`, `push_notifications_enabled`, `realtime_activity_enabled`, `safety_notifications_enabled` (all enabled), `notification_digests_enabled` (disabled). RLS on all 7 tables — service role writes, users read own rows. All `user_id` columns reference `public.profiles(id)`. All `CREATE POLICY` statements are idempotent (`DO $$` guards). | 2026-06-28 |
| `0063_push_retry_queue.sql` | Supplemental indexes for `push_retry_queue`: `prq_status_next_retry_idx` (partial, `status='queued'` only — tighter than the 0062 index for worker tick queries) and `prq_user_idx` (per-user lookups). No table redefinition — purely additive. Applied as part of combined 0062+0063 production run. | 2026-06-28 |
| `0043_hidden_gems.sql` | Creates Hidden Gems & Local Guide system: `hidden_gems` (name, category, city, exact/approx coords, sensitivity enum, verification enum, status enum, save/visit/report counts, merged_into self-ref; RLS: public read for active+public gems, owner read/insert/update), `hidden_gem_verifications` (gps_proximity/community/guide/admin methods, unique per gem+user+method; owner read/insert), `hidden_gem_reports` (reason enum, unique per gem+reporter; owner read/insert), `hidden_gem_saves` (gem+user PK; owner CRUD), `hidden_gem_visits` (GPS distance, trust_level, is_suspicious; owner read/insert), `local_guide_profiles` (guide_level 0–5, city_expertise, accuracy_score, status; public read for active guides), `local_guide_contributions` (contribution_type enum, helpful_votes; owner read/insert); indexes on city/category/status/layover_safe; seeds 7 feature flags (`hidden_gems_enabled`, `hidden_gem_verification_enabled`, `local_guides_enabled`, `hidden_gems_compass_enabled`, `hidden_gems_passport_enabled`, `hidden_gems_layover_enabled`, `hidden_gems_pulse_enabled`) | 2026-06-29 |
| `0044_tags_hashtags.sql` | Creates tags/hashtag system (supersedes the inline 0043 reference): `tags` (source_type+source_id+tagged_user_id dedup unique index, tagger/tagged indexes; RLS: own rows only), `hashtags` (canonical slug registry, normalized_name, usage_count, is_blocked/is_hidden_from_trending; public read, service-role write), `hashtag_usage` (dedup per hashtag+source_type+source_id, author_id, city/country; public read, service-role write), `user_hashtag_follows` (user+hashtag PK; own CRUD + service-role all); adds `tag_permission` enum (`anyone\|interacted\|friends_only\|nobody`, default `anyone`) to `profiles`; `increment_hashtag_usage_count(uuid)` SECURITY DEFINER helper; `upsert_hashtag_usage_and_increment(...)` atomic upsert helper that prevents double-counting under concurrent writes | 2026-06-29 |
| `0045_dob_profiles.sql` | Adds `date_of_birth date` (nullable) and `dob_verified boolean NOT NULL DEFAULT false` to `profiles`; columns are excluded from public SELECT queries so other users never see DOB | 2026-06-29 |
| `0046_meetup_age_limits.sql` | Adds `age_limit_enabled boolean NOT NULL DEFAULT false`, `min_age integer`, `max_age integer` to `meetups`; existing rows default to no age limit with unchanged behaviour | 2026-06-29 |
| `0047_circle_age_settings.sql` | Creates `circle_age_settings` (owner_id PK→profiles, age_limit_enabled, min_age, max_age, updated_at); RLS: owner reads and writes own row only | 2026-06-29 |
| `0048_age_audit_log.sql` | Creates `age_limit_audit_log` append-only table (actor_user_id, target_type enum `meetup\|circle\|user`, target_id, action, old/new min/max age, reason, metadata jsonb); service role writes only; actors can read own rows via policy | 2026-06-29 |
| `0049_discovery_places_age.sql` | Adds `min_age integer` and `max_age integer` (both nullable, 0–120 check) to `discovery_places`; enables server-side age filtering on `GET /api/discovery/community` | 2026-06-29 |
| `0050_rent_a_buddy.sql` | Creates core Rent a Buddy marketplace tables: `buddy_profiles` (display_name, tagline, bio, languages, city, categories, hourly_rate_usd, status enum, verified, average_rating, review_count, response_time_h, gallery_urls; unique user_id; RLS); plus booking, availability, review, and supporting tables; seeds `rent_buddy_enabled` feature flag | 2026-06-29 |
| `0051_compass_foundation.sql` | Creates Compass AI intelligence foundation: `compass_user_profiles` (per-user snapshot: preferred_cities/languages, budget_style, travel_styles, social_style, safety/visibility preferences, block counts, trust_score/level, active_user_score, trip/booking/48h flags, current_city; service-role writes), `compass_user_preferences` (per-user settings: compass_enabled, intent_mode_override, show_explanations, budget_filter, min_trust_level, exclude_budget_styles; user reads/writes own), `compass_user_context_snapshots` (point-in-time context snapshots for pipeline audits), `compass_intent_modes` (user-defined intent sessions); seeds 9 Compass feature flags | 2026-06-29 |
| `0052_compass_pipeline_logs.sql` | Creates Compass pipeline audit/log tables: `compass_safety_filter_logs` (items blocked by Safety Filter per viewer, item_type, block_reason; service-role write, viewer reads own), `compass_eligibility_logs` (eligibility decisions per viewer+item+stage), `compass_privacy_guard_logs` (privacy suppression events), `compass_recommendation_scores` (per-user/per-item score snapshots with decay_factor, boost_factor, final_score); indexes on viewer+created_at and item_id for each table | 2026-06-29 |
| `0053_compass_feed_intelligence.sql` | Creates Compass Phase 3 Feed Intelligence tables: `compass_active_user_scores` (per-user 24h/7d/30d/90d rolling scores + tier; PK on user_id), `compass_active_user_events` (append-only activity events used in scoring), `compass_active_user_badges` (badge eligibility per user), `compass_city_reputation` (city-scoped reputation per user), `compass_category_reputation` (category-scoped reputation per user), `compass_visibility_boosts` (fair-exposure appearance tracking), `compass_visibility_cooldowns` (cooldown records when appearance cap is hit); all tables with RLS, service-role writes | 2026-06-29 |
| `0054_compass_cache.sql` | Creates Compass Phase 4 Cache & Front Load tables: `compass_feed_cache` (cached feed payloads per user with per-type TTLs and expires_at), `compass_preload_queue` (items queued for background preloading), `compass_preload_events` (client navigation events), `compass_cache_invalidations` (audit log for every cache invalidation), `compass_user_navigation_patterns` (aggregated nav patterns for manifest ranking), `compass_content_freshness` (per-item staleness tracking), `compass_media_preload_manifest` (media URLs for client prefetch), `compass_frontload_rules` (configurable tier-assignment rules); indexes on expires_at, user_id, entry_type | 2026-06-29 |
| `0055_compass_ux.sql` | Creates Compass Phase 5 Intelligence UX tables: `compass_feedback_events` (append-only user feedback actions on recommendations), `compass_explanation_reasons` (admin-editable override explanations), `compass_notification_decisions` (audit log for notification send/suppress decisions), `compass_abuse_flags` (patterns detected by CompassAbuseDefenseEngine), `compass_served_recommendations` (per-user recommendation records used by the /why endpoint); all tables with RLS, service-role writes, users read own rows | 2026-06-29 |
| `0056_compass_user_prefs_v2.sql` | Extends `compass_user_preferences` (created in 0051) with Phase 5 feedback-driven personalisation columns: `category_weights jsonb NOT NULL DEFAULT '{}'`, `ignored_item_ids text[] NOT NULL DEFAULT '{}'`, `muted_hashtags text[] NOT NULL DEFAULT '{}'`, `muted_topics text[] NOT NULL DEFAULT '{}'`, `public_meetups_only boolean NOT NULL DEFAULT false`; required by `processFeedback` upserts and notification quiet-hours parsing | 2026-06-29 |
| `0057_reply_to_messages.sql` | Adds `reply_to_id uuid REFERENCES messages(id) ON DELETE SET NULL` to `messages` (partial index on non-null rows); creates `saved_messages` table (user_id+message_id unique PK, saved_at; RLS: users read/insert/delete own rows; index on user_id+saved_at DESC) | 2026-06-29 |
| `0058_trip_flow.sql` | Creates route planning system: `route_style` enum (`nightlife\|scenic\|foodie\|low_walking\|custom`), `route_plan_status` enum (`draft\|active\|completed\|cancelled`); `route_plans` (owner_user_id, trip_id, circle_id, title, start/end_location jsonb, route_style, status, compass_explanation, is_approximated; RLS: owner read/write, trip members read); `route_stops` (route_plan_id, sequence_order, place details, checkpoint_status, ETA/ATA; trip members read, owner write); `route_legs` (stop-to-stop transit metadata: mode, distance_m, duration_s, geometry_geojson; RLS follows route stops) | 2026-06-29 |
| `0059_route_plan_members.sql` | Creates `route_plan_members` (route_plan_id, user_id, joined_at; UNIQUE per plan+user); RLS: own membership read/insert/delete; trip members can see all memberships on a trip-linked plan; index on route_plan_id for fast member lookups | 2026-06-29 |
| `0060_discovery_places_coords.sql` | Adds `lat DOUBLE PRECISION` and `lng DOUBLE PRECISION` (both nullable) to `discovery_places`; partial index `discovery_places_has_coords_idx` on `(city, place_type) WHERE lat IS NOT NULL AND lng IS NOT NULL` for fast map-view queries; enables community-submitted places to appear on DiscoveryMapView alongside OSM results | 2026-06-29 |
| `0061_discovery_place_reports.sql` | Creates `discovery_place_reports` (place_id→discovery_places, reporter_id→profiles, reason, notes; UNIQUE per place+reporter); RLS: auth users insert own reports and read own reports; indexes on place_id (for most-reported aggregation) and reporter_id | 2026-06-29 |
| `0063_interaction_foundation.sql` | Creates 8 Phase 4 User Interaction System tables: `user_interaction_cooldowns` (anti-retaliation gate, UNIQUE user+target+type, RLS users read own), `user_mutes` (global user mutes with mute_types[], UNIQUE muter+muted, RLS users manage own), `user_restrictions` (restrictor hides read-receipts/online status from restricted user, UNIQUE restrictor+restricted, RLS users manage own), `reports` (unified cross-domain report table with target_type/reason_code/severity/status, indexes on reporter/target/status, RLS reporters read own), `user_saves` (private profile bookmark, UNIQUE saver+saved, RLS users manage own), `moderation_actions` (admin/moderator action log, RLS enabled), `user_account_states` (suspended/banned/limited state, UNIQUE user+state, RLS enabled), `user_privacy_settings` (per-user privacy config: profile_visibility, who_can_tag, age_restriction, location_sharing, online_status; UNIQUE user, RLS users manage own). All statements use IF NOT EXISTS; policies use DROP IF EXISTS + CREATE. Required by POST /api/users/:id/mute, POST /api/users/:id/save, POST /api/reports. | 2026-06-30 |
| `0064_tags_approval.sql` | Adds `status text NOT NULL DEFAULT 'approved'` to `tags` table; creates partial index `tags_status_idx` on `tags(status) WHERE status <> 'approved'` for efficient pending/rejected tag lookups. Supports the `approval_required` tag_permission setting added in Phase 4. | 2026-06-30 |
| `0065_events.sql` | Creates full Events system: 4 enum types (`event_state`, `event_rsvp_status`, `event_role_type`, `event_visibility`); 8 tables: `events` (host_id, title, location, dates, cover_url, capacity/age/trust gates, visibility, state, chat/waitlist flags, price, rsvp_options, going_count, waitlist_count, city/country; 6 indexes; RLS), `event_rsvps` (event+user PK, status enum; 2 indexes; RLS), `event_waitlist` (event+user PK, position, offer_expires_at, UNIQUE event+position; 2 indexes; RLS), `event_roles` (event+user PK, role enum; 2 indexes; RLS), `event_attendee_states` (checked_in_at, confirmed_at, no_show_at, confirmed_by, no_show_by; 2 indexes; RLS), `event_join_requests` (status pending/approved/denied, message, reviewed_by/at, UNIQUE event+user; 2 indexes; RLS), `event_updates` (author_id, body, pinned; 1 index; RLS), `event_reviews` (reviewer_id, rating 1–5, body, anonymous, UNIQUE event+reviewer; 2 indexes; RLS). Adds `avg_rating NUMERIC(3,1)` and `review_count INTEGER DEFAULT 0` to `events`. Seeds 4 feature flags: `events_enabled`, `events_waitlist_enabled`, `events_chat_enabled`, `events_trust_gates_enabled` (all enabled). | 2026-06-30 |
| `0065_phase7_safety.sql` | Creates `report_evidence` (id, report_id→reports ON DELETE RESTRICT, evidence_type, content_ref, metadata jsonb, created_at; `idx_report_evidence_report` index; RLS enabled; policy "Reporters can read their own evidence" via reports.reporter_id = auth.uid()); adds `metadata jsonb` column to `feature_flags` (for parameterized emergency flags storing target IDs); seeds 11 emergency kill-switch flags (all `enabled: false`, ON CONFLICT DO NOTHING): `disable_unknown_message_requests`, `disable_new_event_creation`, `disable_rab_bookings`, `disable_tagging`, `disable_location_sharing`, `disable_profile_search`, `disable_media_uploads`, `freeze_city`, `freeze_event`, `freeze_circle`, `freeze_booking`. | 2026-06-30 |
| `0066_post_interaction_layer.sql` | Creates `post_reactions` (post_id+user_id UNIQUE, emoji, CASCADE from posts+auth.users; index on post_id), `comment_likes` (comment_id+user_id UNIQUE, CASCADE from posts_comments+auth.users; index on comment_id), `post_shares` (post_id+user_id+target UNIQUE, CASCADE from posts+auth.users; index on post_id), `post_edits` (edit history: post_id, user_id, old_content, new_content, edited_at; index on post_id). Alters `posts`: adds `comments_setting TEXT NOT NULL DEFAULT 'everyone'` + CHECK constraint (`everyone\|friends\|circle\|trip_crew\|verified\|disabled`), `likes_hidden BOOLEAN NOT NULL DEFAULT FALSE`, `sharing_disabled BOOLEAN NOT NULL DEFAULT FALSE`, `reposting_disabled BOOLEAN NOT NULL DEFAULT FALSE`. Alters `posts_comments`: adds `parent_comment_id UUID` self-referential FK (CASCADE) + partial index `idx_posts_comments_parent` for non-null rows (threaded replies). All statements use IF NOT EXISTS / DROP CONSTRAINT IF EXISTS (idempotent). | 2026-06-30 |
| `0067_memories.sql` | Creates the full Memory System: `memories` (id, owner_id→auth.users, title, caption, visibility enum 6 values, allowed/hidden_user_ids uuid[], trip_id→trips, event_id→events, place_id, starts_at/ends_at, state enum 5 values; RLS: owner all, public read for published+public; indexes on owner, trip, event, state+visibility); `memory_items` (media_url, media_type, caption, position; RLS via memory ownership; index on memory_id+position); `memory_tags` (memory_id+tagged_user_id PK, status enum pending/approved/removed; RLS: owner/tagged read, tagged update own, owner insert/delete); `memory_likes` (memory_id+user_id PK; RLS: own all, public read); `memory_saves` (memory_id+user_id PK; RLS: own all). All tables use IF NOT EXISTS; all policies on separate DROP/CREATE statements. | 2026-06-30 |
| `0068_stories.sql` | Creates Stories + Close Friends system. Enums: `story_state` (active/expired/saved/deleted/removed), `story_visibility` (public/friends_only/close_friends/trip_crew/circle_only/custom). Tables: `stories` (id, owner_id→auth.users, media_url/type, caption, visibility, allowed/hidden_user_ids uuid[], close_friends_only bool, trip_id→trips, event_id, place_id, expires_at=+24h, saved_to_highlight_id, state, hide_viewer_list; RLS: owner all, public read for active+non-expired; indexes on state+expires_at and owner+state+created_at); `story_views` (story_id+viewer_id PK, viewed_at; RLS: owner reads own story's viewers, viewer inserts own; index on story_id+viewed_at); `story_reactions` (story_id+user_id UNIQUE, emoji; RLS: owner/user read, user write); `story_replies` (story_id, user_id, message; RLS: owner+sender read, sender insert); `close_friends` (owner_id+friend_user_id PK; strictly private — owner-only RLS; index on owner_id). Seeds `stories_enabled` feature flag. Applied via Supabase Management API (no SQL file existed on disk; file saved to artifacts/api-server/src/migrations/0068_stories.sql). | 2026-06-30 |
| `0069_collections.sql` | Creates unified Collections & Saves system. Enum: `collection_entity_type` (post/event/trip/memory/highlight/place/profile/hashtag). Tables: `collections` (id, owner_id→auth.users CASCADE, name 1–120 chars, cover_url nullable, position int, is_default bool, UNIQUE partial index on owner_id WHERE is_default=TRUE; owner-only RLS), `collection_items` (id, collection_id→collections CASCADE, entity_type enum, entity_id uuid, saved_at; UNIQUE on collection_id+entity_type+entity_id; owner-only RLS via collections join). Backfills existing `user_saves` (profile saves) into the new tables — `discovery_place_saves` was not present in production and was skipped. Supports 9 API routes: GET/POST/PATCH/DELETE collections, GET collection items, POST/DELETE unified saves, GET save-status, GET saved-hashtags. | 2026-06-30 |
| `0067_reviews.sql` | Creates the cross-domain review system. Enums: `review_entity_type` (trip/rent_buddy_booking), `review_visibility` (public/anonymous), `review_state` (published/hidden/removed). Table: `reviews` (id, reviewer_id→auth.users CASCADE, entity_type, entity_id uuid, rating 1–5 CHECK, body text, tags text[], visibility, state, reported_by uuid[], created_at/updated_at; UNIQUE entity_type+entity_id+reviewer_id for dedup; indexes on entity (type+id), reviewer, created_at DESC). RLS: authors read/insert/update own rows; public read published rows; service role bypasses via service key. Feeds POST /api/reviews, GET /api/trips/:id/reviews, GET /api/users/:id/reviews, DELETE /api/reviews/:id, POST /api/reviews/:id/report routes. **Note:** File was originally committed as `0069_reviews.sql` (conflicting with `0069_collections.sql`); renamed to `0067_reviews.sql` by the 2026-07-03 DB audit to resolve the duplicate migration number. | 2026-06-30 |
| `0070_appeals.sql` | Creates the moderation appeals system. Enums: `appeal_state` (submitted/under_review/approved/denied), `appeal_target_type` (post/memory/highlight/account_warning/trust_score_event/no_show/event/event_membership/trip/trip_membership/review). Table: `appeals` (id, appellant_id→auth.users CASCADE, target_type, target_id uuid, reason text NOT NULL, evidence_url text, state DEFAULT submitted, moderator_id→auth.users nullable, resolution_note text, created_at/updated_at; UNIQUE appellant_id+target_type+target_id for one-active-appeal-per-target enforcement; indexes on appellant, state+created_at, moderator). RLS: appellants read/insert own rows; admin access enforced at application layer via service role client (bypasses RLS). Feeds POST /api/appeals, GET /api/appeals/me, GET /api/appeals (admin), PATCH /api/appeals/:id (admin with resolveAppeal reversal + notification). | 2026-06-30 |
| `0071_protect_default_collection.sql` | Adds a BEFORE DELETE trigger (`enforce_default_collection_no_delete`) on `collections` that raises an integrity constraint violation (SQLSTATE 23000) when any row with `is_default = TRUE` is deleted. Prevents direct-DB deletions (Supabase dashboard, psql, rogue migrations) from silently orphaning all of a user's saved items via the `ON DELETE CASCADE` on `collection_items`. The API DELETE /users/me/collections/:id handler already returns 403 at the application layer; this trigger is the belt-and-suspenders DB-level guard. Trigger fires BEFORE DELETE so the cascade never propagates. Function: `prevent_default_collection_delete()` (SECURITY INVOKER, LANGUAGE plpgsql). | 2026-07-01 |
| `0072_block_collections_truncate.sql` | Adds a BEFORE TRUNCATE statement-level trigger (`block_collections_truncate`) on `collections` that unconditionally raises SQLSTATE 23000. Row-level BEFORE DELETE triggers (0071) are never invoked by `TRUNCATE TABLE` in PostgreSQL, so a plain `TRUNCATE collections` from the Supabase dashboard or psql would bypass the `is_default` guard and cascade-delete every user's saved items via `collection_items ON DELETE CASCADE`. The statement-level trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes should use `DELETE … WHERE` instead, which does fire the per-row guard. Function: `prevent_collections_truncate()` (LANGUAGE plpgsql). | 2026-07-01 |
| `0073_block_collection_items_truncate.sql` | Adds a BEFORE TRUNCATE statement-level trigger (`block_collection_items_truncate`) on `collection_items` that unconditionally raises SQLSTATE 23000. Migrations 0071 and 0072 protect the `collections` table (row-level DELETE guard + statement-level TRUNCATE guard), but `collection_items` had no equivalent protection. An admin running `TRUNCATE collection_items` or `TRUNCATE collection_items CASCADE` from the Supabase dashboard or psql would silently wipe every user's saved items without touching `collections` at all, bypassing both earlier triggers. The statement-level trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes should use `DELETE … WHERE` instead. Function: `prevent_collection_items_truncate()` (LANGUAGE plpgsql). | 2026-07-01 |
| `0074_protect_saved_places.sql` | Creates `saved_places` table (user wishlist for Discovery places: user_id→auth.users CASCADE, place_id→discovery_places CASCADE, saved_at, UNIQUE user+place; owner-only RLS; index on user_id+saved_at DESC) and adds a BEFORE TRUNCATE statement-level trigger (`block_saved_places_truncate`) that unconditionally raises SQLSTATE 23000. A plain `TRUNCATE saved_places` from the Supabase dashboard or psql would silently wipe every user's wishlist in one statement. The trigger is the only PostgreSQL mechanism that intercepts TRUNCATE. Legitimate bulk-deletes must use `DELETE … WHERE` instead. Also extends `scripts/src/verify-db-triggers.mjs` REQUIRED array and `scripts/check-db-triggers.sh` SQL query to include `block_saved_places_truncate` on `saved_places`, so the pre-release db-triggers check catches a dropped trigger before it can ship. | 2026-07-01 |
| `0075_seed_discovery_places.sql` | Seed data: 46 curated `discovery_places` rows across 5 cities — Cebu (10), Manila (8), Bali (10), Bangkok (8), Singapore (10). Each row has name, place_type, category, neighborhood, blurb, image_url (Unsplash), rating, lat, lng, tag, source=`curated`, status=`active`, verified=`true`. Uses `ON CONFLICT (id) DO NOTHING` so it is safe to re-run. Ensures the DB-merge path in `GET /api/discovery/community` surfaces results for these destinations and the Pulse Wall shows place cards when posts are thin. Applied directly via Supabase JS service-role client (table now has 183 total rows). | 2026-07-01 |
| `0076_profile_emergency_contacts.sql` | Creates `profile_emergency_contacts` table (id, user_id→auth.users CASCADE, label, name, phone, email, notify_method enum `in_app\|sms\|email`, sort_order, created_at, updated_at; `pec_user_idx` on user_id; RLS enabled; `pec_own` policy — users read/write own rows; `pec_svc` policy — service role all). Backing store for Settings → Emergency Contacts screen; reusable across Safe Return sessions. Applied via Supabase Management API. | 2026-07-02 |
| `0077_trips_expansion.sql` | Extends `trip_status` enum with `draft` (before `planning`) and `archived` (after `cancelled`). Adds 14 new columns to `trips`: `trip_type` (default `leisure`), `timezone`, `destination_lat/lng DOUBLE PRECISION`, `destination_place_id`, `trip_notes`, and 9 privacy boolean columns: `show_on_profile` (default true), `show_in_discovery` (default false), `allow_friend_suggestions` (true), `allow_trip_crew_invites` (true), `allow_join_requests` (false), `show_exact_dates` (true), `show_destination_city` (true), `delayed_posting_default` (false), `precise_location_visible` (false). All new columns have safe defaults so existing rows are unaffected. | 2026-07-03 |
| `0078_trip_members_expansion.sql` | Extends `member_role` enum with `co_host` (after `owner`) and `viewer` (after `member`). Adds 3 new columns to `trip_members`: `status TEXT NOT NULL DEFAULT 'accepted'` with CHECK constraint (invited/accepted/declined/removed/left), `permissions JSONB` (nullable per-member permission overrides), `joined_at TIMESTAMPTZ`. Backfills existing invited-role rows to `status='invited'` and owner/member rows to `joined_at=created_at`. | 2026-07-03 |
| `0079_trip_sub_tables.sql` | Creates 11 new trip sub-resource tables: `trip_budget` (one-row-per-trip upsert: currency, total_budget, spent, breakdown jsonb; RLS owner-only), `trip_documents` (title, content, document_type enum 6 values, is_private; RLS members read non-private/own, owner sees all), `trip_join_requests` (user_id, status enum 4 values, message, reviewed_by/at; UNIQUE trip+user; RLS requester+owner read, requester insert), `trip_invite_links` (token UNIQUE, created_by, max_uses, use_count, expires_at, revoked_at; RLS owner manages, public reads valid links), `trip_saved_places` (place_id, place_name/type, lat/lng, notes; UNIQUE trip+user+place_id; RLS members read, member insert/own-delete), `trip_notes` (title, content, is_private, author_id; RLS members read non-private/own, owner sees all), `trip_checklists` (title, created_by; RLS members read+insert), `trip_checklist_items` (checklist_id, trip_id, label, is_done, assigned_to, due_date, sort_order; RLS members), `trip_activity_log` (actor_id, event_type, metadata jsonb; append-only; RLS owner+co_host read), `trip_reminders` (user_id, title, remind_at, is_sent; RLS users own rows), `trip_destinations` (city, country, lat/lng, place_id, arrival/departure dates, position; RLS members read, owner manages). All tables use IF NOT EXISTS, enable RLS, and have appropriate indexes. | 2026-07-03 |
| `0080_events_extension.sql` | Extends the Events system: adds `show_exact_location` (bool, default false), `rsvp_closed` (bool, default false), `safety_notes` (text nullable), `tags` (text[], default '{}') columns to `events`. Creates 10 new tables: `event_saves` (user-event PK bookmark table, owner RLS), `event_invites` (UNIQUE event+invitee, status enum pending/accepted/declined/revoked, inviter/invitee read+update RLS), `event_cohosts` (UNIQUE event+user, permissions JSONB, added_by; public read), `event_posts` (event-specific posts with media_urls/pinned; author write), `event_media` (image/video uploads per event; uploader write), `event_reports` (event-type or user-type reports, UNIQUE event+reporter+type, reporter RLS), `event_activity_log` (append-only audit log; host/mod read via subquery RLS), `event_share_links` (token UNIQUE via gen_random_bytes, max_uses/use_count/expires_at; creator manage + public read), `event_reminders` (UNIQUE event+user+remind_at, sent flag; owner RLS), `event_drafts` (host_id, data JSONB, last_saved_at autosave blobs; owner RLS). Adds 5 feature flag seeds: events_invites_enabled, events_cohosts_enabled, events_reports_enabled, events_reminders_enabled, events_share_links_enabled. All statements are idempotent (IF NOT EXISTS / DO $$). | 2026-07-03 |
| `0081_stamp_system_v2.sql` | Applied 2026-07-03. Creates the full Passport Stamps v2 data model: `stamp_definitions` (slug UNIQUE, name, description, stamp_type, category, rarity, is_active, is_repeatable, max_awards_per_user, level_config jsonb, criteria_type, criteria jsonb, visibility_default, source_system, city/country geo-lock, starts_at/ends_at; public read RLS for active rows; admin all), `user_stamps` (user_id→profiles, stamp_definition_id→stamp_definitions, source_type/id, earned_at, city/country, lat/lng PRIVATE, title_override, metadata, visibility, display_on_passport, is_revoked; owner read + public non-revoked-public read + friends-only read via user_friendships; service_role write), `stamp_award_events` (idempotency_key UNIQUE sha of user:def:sourceType:sourceId, status awarded/revoked/restored; owner + admin read; service_role write), `stamp_progress` (user+definition PK, progress_count, progress_target; owner read; service_role write), `stamp_collections` (slug UNIQUE, name, description; public read when is_active), `stamp_collection_items` (collection+definition PK, sort_order; public read), `stamp_campaigns` (slug UNIQUE, stamp_definition_id, starts_at/ends_at; public read when is_active; admin all). Includes 8 indexes. Seeds feature flags `stamp_system_v2_enabled` and `stamp_admin_award_enabled` (both false). Inserts ~40 starter stamp definitions across location/trip/social/safety/rent_buddy/special categories — all with `is_active=false` pending trigger wiring. All CREATE POLICY statements use DROP POLICY IF EXISTS guards (idempotent). Column-level `REVOKE SELECT (lat, lng) ON user_stamps FROM authenticated, anon` enforces DB-level privacy so PostgREST never exposes precise location to non-service callers regardless of row-level policies. | 2026-07-03 |
| `0082_stamp_definitions_v2.sql` | Applied 2026-07-03. Activates and adds the stamp definitions whose triggers were wired in Task #1048. **New rows (12):** `first_trip_created` (trip/common), `first_trip_completed` (trip/common), `solo_traveler` (trip/common), `group_tripper` (trip/uncommon), `weekend_wanderer` (trip/common), `first_postcard` (social/community/common), `safe_return_ready` (safety/safety/common/private), `safe_return_completed` (safety/safety/uncommon/private), `first_buddy_booking` (rent_buddy/common), `first_buddy_hosted` (rent_buddy/common), `hidden_gem_explorer` (special/uncommon), `verified_traveler` (safety/trust/uncommon). **Activated rows (4):** sets `is_active=true` on existing `road_warrior`, `frequent_flyer`, `long_haul`, `international_voyager` definitions (triggers now live). All INSERTs use ON CONFLICT (slug) DO NOTHING; UPDATE uses WHERE is_active = false — fully idempotent. | 2026-07-03 |
| `0094_profile_account_status_and_privacy.sql` | Adds `profiles.account_status TEXT NOT NULL DEFAULT 'active'` (backfills deactivated users from `user_account_states`); creates `profile_privacy_settings` table (user_id PK→auth.users, 18 privacy columns with defaults, RLS: `pps_own` all-ops for owner, `pps_svc` for service role); creates `user_deletion_requests` table (user_id PK→auth.users, requested_at, scheduled_at, status enum pending/cancelled/executed, RLS: `udr_own` SELECT for owner, `udr_svc` all for service role; partial index on pending requests). Required by `GET /api/me/privacy`, `PATCH /api/me/privacy`, `POST /api/me/delete-request`, `POST /api/me/deactivate`, `POST /api/me/reactivate`. Applied 2026-07-03 via Supabase management API; schema verified and all three routes smoke-tested against production (all returned HTTP 200). | 2026-07-03 |
| `20260702_crew_location_flags_reseed.sql` | Re-seeds the three trip crew location feature flags that migration `0041_trip_crew_location.sql` failed to insert. The original migration used `INSERT INTO feature_flags (key, ...)` but the `feature_flags` PK column is named `flag`, so all three rows were silently skipped. This migration inserts `trip_crew_map_enabled` (true), `trip_crew_live_share_enabled` (true), and `trip_crew_ghost_mode_enabled` (true) using `ON CONFLICT (flag) DO NOTHING` so it is safe to re-run. Also fixes the companion bug: the local `isFlagEnabled` in `routes/tripCrewLocation.ts` was using `.eq("key", ...)` instead of the shared `lib/featureFlags.ts` helper (`.eq("flag", ...)`), causing `GET /api/trips/:tripId/crew/map` to always return `featureEnabled: false` regardless of DB state. Fix: removed the local duplicate and imported `isFlagEnabled` from `../lib/featureFlags.js`. | 2026-07-02 |
| `0083_place_category_columns.sql` | Adds `primary_category TEXT NOT NULL DEFAULT 'places'` and `secondary_categories text[] NOT NULL DEFAULT '{}'` to `discovery_places`. Backfills `primary_category` from existing `category`/`place_type` values using the canonical Discovery tab mapping (food/beaches/nightlife/activities/events/places/transport — default `'places'`). Adds `discovery_places_primary_category_idx` on `(primary_category)` and `discovery_places_city_category_idx` on `(city, primary_category)` for fast category-filtered queries. Safe to re-run (IF NOT EXISTS / WHERE primary_category IS NULL guards). Backfill distributed 183 rows: places 67, food 58, nightlife 27, beaches 17, activities 12, events 2. | 2026-07-02 |
| `0084_reviews_place_entity.sql` | Extends `review_entity_type` enum with `'place'` value via idempotent `DO $$` check (`ALTER TYPE ... ADD VALUE` applied in a separate transaction from the policy to satisfy PostgreSQL commit ordering). Creates `"Authors can delete own place reviews"` DELETE policy on `reviews` (`reviewer_id = auth.uid() AND entity_type = 'place'::review_entity_type`). Enables `POST /api/reviews` with `entityType='place'` and place-rating deletes for the Discovery place cards feature. | 2026-07-02 |
| `0085_enable_passport_flags.sql` | Enables four feature flags that were seeded as `false` in earlier migrations: `passport_stamps_enabled` (0037/0042), `passport_memories_enabled` (0037/0042), `stamp_system_v2_enabled` (0081), `stamp_admin_award_enabled` (0081). Uses `ON CONFLICT (flag) DO UPDATE SET enabled = true` — safe to re-run. Without this migration stamps and memories are blocked for all users even though the routes and tables are fully implemented. Apply via Supabase dashboard SQL editor. | 2026-07-03 |
| `0086_discovery_places_osm_id.sql` | Adds `osm_id TEXT` column to `discovery_places` with a partial unique index `discovery_places_osm_id_idx ON discovery_places (osm_id) WHERE osm_id IS NOT NULL`. Sets `DEFAULT ''` on the `city` column so that OSM-sourced rows can be inserted without a destination city (they exist only for `saved_count` tracking and won't appear in city-filtered discovery queries). Enables the wishlist handler to upsert lightweight `source='osm'` rows keyed by Overpass element ID (e.g. `"node/12345678"`) and the `GET /api/discovery` handler to enrich OSM results with real save counts before caching. | 2026-07-03 |

| `0087_profiles_cover_photo_url.sql` | Adds `cover_photo_url TEXT` to `profiles` via `ADD COLUMN IF NOT EXISTS`. Multiple API routes (GET/PATCH /me/profile, passport, admin) SELECT or UPDATE this column; its absence causes PostgREST PGRST204 errors that surfaced as an error banner on the Edit Profile screen and prevented profile saves. Also fixes both PGRST204 fallback guards in the profile route (GET line 200, PATCH line 384) — they previously only checked PostgreSQL code `42703` and never triggered on the PostgREST PGRST204 variant. Safe to re-run. Applied via Supabase Management API. | 2026-07-03 |
| `0088_wishlist_places.sql` | Creates `wishlist_places` table (id, user_id→auth.users CASCADE, place_id text, place_data jsonb, list_id text DEFAULT 'global', saved_at; UNIQUE user+place+list; owner-only RLS; `wishlist_places_user_list_idx` on user_id+list_id+saved_at DESC). Stores full place data as JSONB so any bookmarked place (DB-sourced or OSM-sourced) can be persisted. Separate from `saved_places` (0074) which carries a FK to discovery_places and is reserved for DB-only places. Includes TRUNCATE guard trigger. API server writes via service role key. **Renumbered from 0076:** the original file was created as `0076_wishlist_places.sql` but migration `0076_profile_emergency_contacts.sql` had already been applied to production under that number, causing a conflict. File renamed to 0088 to avoid collision. | 2026-07-03 |
| `0089_decrement_discovery_place_saved_count.sql` | Creates `public.decrement_discovery_place_saved_count(p_id UUID) RETURNS integer` SECURITY DEFINER Postgres function with privilege hardening. Executes `UPDATE discovery_places SET saved_count = GREATEST(0, saved_count - 1) WHERE id = p_id RETURNING saved_count` atomically and returns the new value. Fixes the stale-snapshot race in `trackOsmPlaceUnsave` where two concurrent different-user unsaves both read the same `saved_count` snapshot in Node.js, both compute `snapshot - 1`, and both overwrite the DB with the same value — leaving the count one step too high. Privilege hardening: `SET search_path = public` (prevents search_path injection); `REVOKE ALL FROM PUBLIC, anon, authenticated` (removes the default PUBLIC execute grant that would otherwise allow any PostgREST caller to invoke it directly and tamper with counts); `GRANT EXECUTE TO service_role` (restricts execution to the backend service account only). Called via `svc.rpc('decrement_discovery_place_saved_count', { p_id })` from `artifacts/api-server/src/routes/wishlist.ts`. | 2026-07-03 |
| `0091_activate_stamp_definitions.sql` | Activates the beta-launch subset of the ~40 stamp definitions seeded as `is_active=false` by migration 0081. **Activated (4 rows):** `early_adopter`, `founding_member`, `ambassador`, `beta_tester` — all have `criteria_type='admin_only'`, so no automatic trigger is required; they are awarded exclusively via `POST /api/admin/stamps/award`. These are high-value engagement stamps for the beta period and are safe to enable immediately. **Not activated (kept dormant):** (a) 0081 definitions superseded by cleaner v2 slugs added in 0082 (`first_trip`, `solo_adventurer`, `crew_captain`, `weekend_warrior`, `safe_traveler`, `safety_advocate`, `verified_identity`, `first_session`); (b) automatic definitions whose route-level triggers are not yet wired: location stamps (`city_explorer`, `globe_trotter`, `world_citizen`, `continent_hopper`, `neighborhood_local`, `hidden_gem_hunter`, `night_owl`, `sunrise_chaser`), social count stamps (`first_post`, `storyteller`, `photographer`, `community_connector`, `popular_traveler`, `travel_influencer`), trip-outcome stamps (`trip_planner`, `good_host`), trust-level stamps (`trusted_member`, `city_trusted_member`), rent-a-buddy progression stamps (`buddy_veteran`, `top_rated_buddy`, `nightlife_guide`, `food_guide`), and event stamps (`event_participant`, `event_host`). Uses `WHERE is_active = false` guard — idempotent. | 2026-07-03 |
| `0092_seed_rent_buddy_launch_cities.sql` | Seeds the three initial Philippines launch cities into `rent_buddy_city_rollouts` at `public_mvp` status: Cebu, Manila, Davao City. Without at least one row at `public_mvp` or `beta_testing` status every call to `checkRentBuddyAccess` returns `city_not_available` and Rent a Buddy is invisible to all users even though migration 0090 fully deployed the tables and flags. Uses `ON CONFLICT (city) DO NOTHING` — safe to re-run. Also extends `scripts/src/verify-db-rent-buddy-rollout.mjs` and `scripts/check-db-triggers.sh` to verify at least one live city exists in production as part of the `db-triggers` pre-release check; a release will not pass until this seed is applied. Fixes the incorrect `status = 'live'` example in `docs/production-migration-runbook.md §9.7` (`'live'` is not a valid `rent_buddy_city_status` enum value; correct value is `'public_mvp'`). **Note:** Production table predated the 0090 schema file and lacks the `country` column and `UNIQUE(city)` constraint. Cebu pre-existed at `status='live'` (not recognized by `checkRentBuddyAccess`); updated to `public_mvp`. Manila and Davao City inserted fresh. | 2026-07-04 |

## Stamp award durability (no migration required)

**Implemented 2026-07-03** — No new tables or columns. Pure engine change in `artifacts/api-server/src/services/passport/StampAwardEngine.ts`.

### Problem
`awardTripCompletionStamps` calls `awardStamp` fire-and-forget. Inside `awardStamp`, step 6 inserts a `stamp_award_events` row (idempotency key committed) and step 7 inserts the `user_stamps` row. If the DB drops between steps 6 and 7, the event row exists with `status='awarded'` but no passport row is created. The user's passport stays empty until `recalculate/me` is triggered manually.

### Fix — two layers of defence

**Layer 1 — exponential-backoff retry (step 7).**  
`user_stamps` insert is retried up to 3 times on transient errors (delays: 100 ms, 200 ms). Unique-constraint violations (`23505`) are never retried — they are not transient. This closes the window for the vast majority of transient DB glitches during a live request.

**Layer 2 — self-healing idempotency check (step 3).**  
When the idempotency check at step 3 finds an existing `awarded` event but no corresponding `user_stamps` row, the engine skips steps 4–6 (dedup guards + event insert) and jumps directly to the stamp insert. This means any subsequent call to `awardStamp` with the same `(userId, definitionSlug, sourceType, sourceId)` tuple will automatically heal a partial failure — the passport row is created without needing a manual recalculate. The `recalculateForUser` engine path remains available as a manual repair tool for any rows that slipped through before this fix was deployed.

| `0093_activate_stamp_definitions.sql` | Activates 17 previously-inactive stamp definitions whose route-level triggers are now wired: `first_post`, `storyteller`, `photographer` (post counts in posts.ts); `city_explorer`, `globe_trotter`, `world_citizen` (GPS location milestones in posts.ts); `community_connector`, `popular_traveler`, `travel_influencer` (follow counts in follows.ts); `trip_planner`, `good_host` (trip lifecycle in trips.ts); `buddy_veteran`, `nightlife_guide`, `food_guide`, `top_rated_buddy` (rent-a-buddy in rentABuddy.ts); `event_host`, `event_participant` (event completion in events.ts). All 17 rows confirmed `is_active = true` in production via spot-check. Applied via Supabase JS service-role client (UPDATE … WHERE is_active = false — idempotent). | 2026-07-04 |
| `0094_profile_account_status_and_privacy.sql` | Three items used by live backend routes that had no SQL file committed: **(1)** `profiles.account_status TEXT NOT NULL DEFAULT 'active'` — read by `GET /admin/users` (explicit SELECT column, no guard) and written by `POST /me/deactivate` + `POST /me/reactivate` + `POST /me/delete-request`; backfills deactivated rows from `user_account_states` to stay consistent. **(2)** `profile_privacy_settings` table — 17-column per-user privacy config (profile_visibility, show_* toggles, allow_* toggles, delayed_posting_default, precise_location_visible; user_id PK → auth.users CASCADE; RLS: users manage own row, service role all); used by `GET /me/privacy` (table-missing guard exists) and `PATCH /me/privacy` (no guard — hard-fails if table absent). **(3)** `user_deletion_requests` table — (user_id PK, requested_at, scheduled_at, status pending/cancelled/executed, cancelled_at, executed_at; RLS: users SELECT own, service role all; partial index on status='pending'); used by `POST /me/delete-request` (awaited upsert — hard-fails if table absent). All statements idempotent (ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS). **Also fixed:** `hiddenGems.ts` local `requireAdmin()` was reading `profiles.is_admin` (column never created) instead of `profiles.role`; changed to `.select("role")` with `.role === "admin"` check — matching the pattern used everywhere else in the codebase. | 2026-07-03 |
| `0095_post_category.sql` | Adds nullable `category TEXT` column to `posts` (`ADD COLUMN IF NOT EXISTS` — idempotent). Values match the `PostCategory` enum on the client (e.g. `food`, `nightlife`, `beach`, `adventure`). Required for the category stamp overlay on the post detail screen and for the category picker in the post composer. `POST /api/posts` accepts and persists category; all feed and post-detail routes select and return it. | 2026-07-04 |
| `0097_post_saves.sql` | Creates `post_saves` table (`user_id`, `post_id`, `created_at`; `PRIMARY KEY (user_id, post_id)` enforces uniqueness; index on `post_id`; RLS: users manage own rows via `post_saves_own` policy). Adds `save_count INTEGER NOT NULL DEFAULT 0` to `posts` (maintained by the API server on `POST /api/posts/:id/save` and `DELETE /api/posts/:id/save`). Duplicate-save is always idempotent via `ON CONFLICT DO NOTHING`; unsave of a non-existent row is handled gracefully. Feed and post-detail responses include `savedByMe` and `save_count`. Applied manually to Supabase. | 2026-07-04 |
| `0098_profile_translation_prefs.sql` | Adds four Telegraph translation-preference columns to `profiles` (all `ADD COLUMN IF NOT EXISTS` — idempotent): `preferred_message_language TEXT`, `auto_translate_messages BOOLEAN NOT NULL DEFAULT FALSE`, `show_original_messages BOOLEAN NOT NULL DEFAULT FALSE`, `translation_updated_at TIMESTAMPTZ`. Read/written by `GET /api/me/translation-settings` and `PATCH /api/me/translation-settings` in `messaging.ts`. Note: `preferred_language` (BCP-47 fallback) was added in migration 0018; `tag_permission` was added in migration 0043. Applied manually to Supabase. | 2026-07-04 |
| `0100_backfill_display_name.sql` | One-time data backfill: copies `name → display_name` for every `profiles` row where `display_name IS NULL AND name IS NOT NULL`. Makes historical rows consistent with the dual-write pattern introduced in `PATCH /api/me/profile`. Idempotent — rows that already have `display_name` set are untouched. Verified post-apply: 0 rows remain with `display_name IS NULL AND name IS NOT NULL`. | 2026-07-04 |

## Schema verification notes (2026-07-03)

### Verification query

Run the following in the Supabase dashboard SQL editor to confirm both columns exist in production:

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name   = 'profiles'
  AND column_name  IN ('role', 'cover_photo_url')
ORDER BY column_name;
```

Expected output (2 rows):

| column_name     | data_type         | is_nullable | column_default |
|-----------------|-------------------|-------------|----------------|
| cover_photo_url | text              | YES         | NULL           |
| role            | text              | NO          | 'user'::text   |

If either row is missing, apply the relevant migration below before deploying.

---

### `profiles.role` column

The `profiles` table carries a `role TEXT NOT NULL DEFAULT 'user'` column. This column was part of the initial schema and has no standalone numbered migration file — it is present in the baseline `profiles` table DDL. Verified values: `'user'` (default for all users) and `'admin'`.

**Admin access guard** — `requireAdmin` in `artifacts/api-server/src/routes/admin.ts` reads role exclusively from `profiles.role`:

```ts
const { data, error } = await sc.from("profiles").select("role").eq("id", user.id).maybeSingle();
if (error || !data || (data as any).role !== "admin") {
  res.status(403).json({ error: "forbidden", message: "Admin role required" });
}
```

Role is **not** read from `auth.app_metadata` or `auth.users.raw_app_meta_data`. To grant admin access to a user: `UPDATE profiles SET role = 'admin' WHERE id = '<uuid>';`.

### Migration 0101 (supabase/migrations) — `search_history` table

`supabase/migrations/0101_search_history.sql` creates the `search_history` table used by the global search feature (Phases 11–18, 26).

| Detail | Value |
|--------|-------|
| File | `supabase/migrations/0101_search_history.sql` |
| Table | `search_history` |
| Columns | `id UUID PK`, `user_id UUID→auth.users`, `query TEXT NOT NULL`, `search_type TEXT NOT NULL DEFAULT 'all'`, `searched_at TIMESTAMPTZ DEFAULT now()` |
| Index | `search_history_user_idx ON search_history (user_id, searched_at DESC)` |
| RLS | Enabled; users read/write only their own rows (`auth.uid() = user_id`) |
| Note | The API server enforces a 50-row per-user cap (prunes oldest on POST). Apply before deploying the search intelligence update. |

**Verify:**
```sql
SELECT to_regclass('public.search_history'), indexname
FROM pg_indexes WHERE indexname = 'search_history_user_idx';
```

---

### `profiles.cover_photo_url` column

Added by migration `0087_profiles_cover_photo_url.sql` (`ADD COLUMN IF NOT EXISTS cover_photo_url TEXT`). Used by `GET /api/me/profile`, `PATCH /api/me/profile`, passport loader, and admin media routes. Absence causes PostgREST PGRST204 errors on profile saves — apply 0087 if the Edit Profile screen shows an error banner.

### Migrations 0095, 0097, 0098, 0099 — applied manually 2026-07-04

These migrations were applied directly via the Supabase SQL editor and have no automated runner entry. The SQL source files are committed to `artifacts/api-server/src/migrations/` for reference and future idempotent re-runs.

| Migration | Key SQL | Verify |
|-----------|---------|--------|
| `0095_post_category.sql` | `ALTER TABLE posts ADD COLUMN IF NOT EXISTS category TEXT` | `SELECT column_name FROM information_schema.columns WHERE table_name='posts' AND column_name='category'` |
| `0097_post_saves.sql` | `CREATE TABLE IF NOT EXISTS post_saves (user_id UUID, post_id UUID, PRIMARY KEY (user_id, post_id))` + `ALTER TABLE posts ADD COLUMN IF NOT EXISTS save_count INTEGER NOT NULL DEFAULT 0` | `SELECT to_regclass('public.post_saves')` |
| `0098_profile_translation_prefs.sql` | Four `ADD COLUMN IF NOT EXISTS` on `profiles`: `preferred_message_language TEXT`, `auto_translate_messages BOOLEAN`, `show_original_messages BOOLEAN`, `translation_updated_at TIMESTAMPTZ` | `SELECT column_name FROM information_schema.columns WHERE table_name='profiles' AND column_name='auto_translate_messages'` |
| `0099_missing_indexes.sql` | `CREATE INDEX IF NOT EXISTS posts_author_status_idx ON posts (author_id, post_status)` + `CREATE INDEX IF NOT EXISTS post_saves_post_created_idx ON post_saves (post_id, created_at DESC)` | `SELECT indexname FROM pg_indexes WHERE indexname IN ('posts_author_status_idx','post_saves_post_created_idx')` |
| `0101_feed_save_indexes.sql` | `CREATE INDEX IF NOT EXISTS posts_status_published_at_idx ON posts (post_status, published_at DESC)` + `CREATE INDEX IF NOT EXISTS post_saves_created_at_idx ON post_saves (created_at DESC)` | `SELECT indexname FROM pg_indexes WHERE indexname IN ('posts_status_published_at_idx','post_saves_created_at_idx')` |

All statements are idempotent — safe to re-run.

### Migration 0100 — applied 2026-07-04

`artifacts/api-server/migrations/0100_backfill_display_name.sql` was applied to production on 2026-07-04 via the Supabase Management API. The backfill copied `name → display_name` for every `profiles` row where `display_name IS NULL AND name IS NOT NULL`. Post-apply verification confirmed 0 remaining rows with `display_name IS NULL AND name IS NOT NULL`.

| Effect | Detail |
|--------|--------|
| Rows updated | All `profiles` rows where `display_name IS NULL AND name IS NOT NULL` (at time of apply) |
| Rows unchanged | Rows that already had `display_name` set, or where `name` was also NULL |
| Safe to re-run | Yes — `WHERE display_name IS NULL` makes subsequent runs a no-op |

### Migration 0101 — pending production apply

`artifacts/api-server/src/migrations/0101_feed_save_indexes.sql` adds two indexes to keep the feed and saves queries fast as data grows:

| Index | Table | Columns | Query served |
|-------|-------|---------|--------------|
| `posts_status_published_at_idx` | `posts` | `(post_status, published_at DESC)` | Feed: `WHERE post_status = 'published' ORDER BY published_at DESC LIMIT 20` |
| `post_saves_created_at_idx` | `post_saves` | `(created_at DESC)` | Saves listing: `ORDER BY created_at DESC` |

**Apply:** paste the file contents into the Supabase SQL editor and run. Both `CREATE INDEX IF NOT EXISTS` statements are idempotent.

**Verify:**
```sql
SELECT indexname FROM pg_indexes
WHERE indexname IN ('posts_status_published_at_idx', 'post_saves_created_at_idx');
```

Both index names should appear in the result before marking this migration applied.

**Why these two indexes?**

- `posts_author_status_idx` (0099) covers `(author_id, post_status)` — good for per-author filtered feeds — but the public feed query only filters on `post_status` and sorts by `published_at`. Without `posts_status_published_at_idx`, Postgres cannot use that index and falls back to a sequential scan + sort.
- `post_saves_post_created_idx` (0099) covers `(post_id, created_at DESC)` — efficient for "who saved this post" lookups — but a full saves listing sorted only by `created_at` still requires a seq-scan + sort. `post_saves_created_at_idx` on `(created_at DESC)` lets Postgres walk the index in order and stop at the LIMIT.

| `0103_post_media.sql` | Creates `post_media` table (id UUID PK, post_id→posts CASCADE, user_id→auth.users CASCADE, media_type text CHECK image\|video, storage_bucket/path, public_url, thumbnail_url, thumbnail_storage_path, mime_type, file_size_bytes bigint, duration_seconds float, width/height int, processing_status text CHECK pending\|ready\|failed DEFAULT pending, moderation_status text CHECK pending\|approved\|flagged\|rejected DEFAULT pending, sort_order int DEFAULT 0, created_at/updated_at timestamptz); indexes: `post_media_post_id_idx`, `post_media_user_id_idx`, `post_media_post_status_idx`; RLS enabled; `post_media_owner_write` policy (owner write + parent post ownership check); `post_media_public_select` policy (owner sees all, others see ready+approved+unblocked media on public or trip_only posts); storage bucket policies on `storage.objects` for `post-media` bucket (owner insert/delete, public read); `ALTER TABLE posts ADD COLUMN IF NOT EXISTS primary_media_type TEXT, media_count INTEGER NOT NULL DEFAULT 0, has_video BOOLEAN NOT NULL DEFAULT false`; `ALTER TABLE passport_postcards` same three columns; back-fills `primary_media_type/media_count/has_video` on existing rows of both tables. **RLS fix applied at deploy time**: migration file had `p.visibility = 'followers'` which is not a valid `post_visibility` enum value (production enum: `public\|trip_only\|private`); corrected to remove the friends-only branch before applying. | 2026-07-05 |
| `0104_compass_new_tables.sql` | Creates `compass_feedback` (per-recommendation in-feed feedback actions: not_now/hide/report/etc., RLS owner-only), `compass_recent_context` (persisted context session with 4h TTL, unique per user, RLS owner-only), `compass_settings` (user-level Compass privacy/data-use toggle settings, RLS owner-only); all tables idempotent (IF NOT EXISTS) | 2026-07-05 |
| `0105_compass_performance_indexes.sql` | Adds covering indexes for Compass item hydrator queries: `events_compass_city_starts_idx` (city, starts_at, status, visibility), `events_compass_category_idx`, `trips_compass_destination_idx`, `discovery_places_compass_city_idx` + `discovery_places_compass_category_idx`, `places_compass_city_category_idx` (partial, excludes rejected), `profiles_compass_city_idx` (partial, active-only), `profiles_compass_city_role_idx`; all idempotent (IF NOT EXISTS). Rewritten 2026-07-17 against the live schema (events.state, trips.destination_city/start_date, discovery_places.status, profiles.current_city) and applied — see the corrected entry above. | 2026-07-05, rewritten+applied 2026-07-17 |
| `0106_engagement_indexes.sql` | Adds five composite indexes for cursor-based pagination in `GET /api/engagement/likes`: `idx_posts_likes_post_created` on `posts_likes (post_id, created_at DESC)`, `idx_post_reactions_post_emoji_created` on `post_reactions (post_id, emoji, created_at DESC)`, `idx_comment_likes_comment_created` on `comment_likes (comment_id, created_at DESC)`, `idx_highlight_likes_highlight_created` on `highlight_likes (highlight_id, created_at DESC)`, `idx_memory_likes_memory_created` on `memory_likes (memory_id, created_at DESC)`; all idempotent (IF NOT EXISTS). **Apply:** paste `artifacts/api-server/src/migrations/0106_engagement_indexes.sql` into the Supabase SQL editor and run. **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_posts_likes_post_created','idx_post_reactions_post_emoji_created','idx_comment_likes_comment_created','idx_highlight_likes_highlight_created','idx_memory_likes_memory_created');` — all five names must appear. | 2026-07-05 |
| `0108_circle_schema_tracked.sql` | **Canonical tracking for all Find Your Circle tables** (previously applied to production via non-canonical migrations 0115–0122). Creates seven tables — (1) `circle_visibility_settings` (PK user_id→profiles, global_enabled BOOLEAN DEFAULT false, visibility_mode CHECK status_only\|approximate_area\|venue_checkin\|precise_live, trip_sharing_default TEXT CHECK off\|status_only\|approximate_area\|venue_checkin DEFAULT status_only, event_sharing_default same, is_paused BOOLEAN DEFAULT false, paused_until TIMESTAMPTZ, consent_version TEXT, consented_at TIMESTAMPTZ, updated_at; RLS: owner all + service_role all; seeds find_your_circle_enabled and find_your_circle_disabled feature flags); (2) `circle_context_settings` (id UUID PK, user_id→profiles, context_type CHECK trip\|event, context_id UUID, enabled BOOLEAN DEFAULT true, visibility_mode_override TEXT nullable, paused BOOLEAN DEFAULT false, paused_until TIMESTAMPTZ, UNIQUE user_id+context_type+context_id; index: ccs_context_idx; RLS: owner all + service_role all); (3) `circle_presence` (id UUID PK, user_id→profiles, context_type, context_id, status CHECK active\|arrived\|with_group\|leaving\|safe\|needs_help DEFAULT active, status_label/approximate_label/venue_label TEXT, checked_in BOOLEAN, stale_after_secs INTEGER DEFAULT 1800, last_seen_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, is_stale BOOLEAN, needs_help BOOLEAN, UNIQUE user_id+context_type+context_id; indexes: cp_context_idx + cp_expires_at_idx + cp_last_seen_idx; RLS: owner read own row + owner write + service_role all); (4) `circle_checkins` (immutable log: id, user_id, context_type, context_id, checkin_type CHECK arrived\|with_group\|leaving\|safe\|needs_help, note/venue_label/approximate_label TEXT, created_at; indexes: ccin_user_context_idx + ccin_context_idx; RLS: owner read + owner insert + service_role all); (5) `circle_member_visibility_overrides` (id, user_id→profiles, target_user_id→profiles, context_type, context_id, direction CHECK hide_from_me\|hide_me_from, hidden BOOLEAN DEFAULT true, UNIQUE user_id+target_user_id+context_type+context_id+direction; indexes: cmvo_user_context_idx + cmvo_target_context_idx; RLS: owner all + service_role all); (6) `circle_meeting_points` (id, context_type, context_id, host_user_id→profiles, venue_label/approximate_label/description TEXT, is_active BOOLEAN DEFAULT true; index: cmp_context_active_idx; RLS: service_role all only — membership gate enforced at API layer); (7) `circle_audit_events` (immutable log: id, actor_user_id→profiles nullable, target_user_id→profiles nullable, context_type, context_id, event_type CHECK 11 values, metadata JSONB; indexes: cae_actor_idx + cae_target_idx + cae_context_idx + cae_event_type_idx; RLS: actor\|target read own rows + service_role all). All statements idempotent (IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, DROP POLICY IF EXISTS). **Apply:** paste `artifacts/api-server/src/migrations/0108_circle_schema_tracked.sql` into the Supabase SQL editor and run. This is safe on a database that already has these tables — all statements are guards. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('circle_visibility_settings','circle_context_settings','circle_presence','circle_checkins','circle_member_visibility_overrides','circle_meeting_points','circle_audit_events') ORDER BY table_name;` — all seven names must appear. `SELECT policyname, tablename FROM pg_policies WHERE tablename LIKE 'circle_%' ORDER BY tablename, policyname;` — every table must show at least a service_role policy. | 2026-07-05 |
| `0107_rent_buddy_admin_actions.sql` | Creates `rent_buddy_admin_actions` audit log table. This table was referenced by 20+ INSERT statements in `rentABuddy.ts` and `rentABuddyMarketplace.ts` (admin suspend/approve/feature actions) and declared in `database.types.ts`, but was absent from all prior migrations. Schema: `id UUID PK, admin_id UUID FK→profiles (nullable), target_type TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, notes TEXT, details JSONB, created_at TIMESTAMPTZ`; RLS enabled with service-role-only policy; indexes on `(admin_id, created_at DESC)` and `(target_type, target_id)`. **Apply:** paste `artifacts/api-server/migrations/0107_rent_buddy_admin_actions.sql` into the Supabase SQL editor and run. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name = 'rent_buddy_admin_actions';` — the table name must appear. Also run `SELECT policyname FROM pg_policies WHERE tablename = 'rent_buddy_admin_actions';` — `rb_admin_actions_svc` must appear. | 2026-07-05 |
| `0109_claim_invite_link_slot.sql` | Creates two SECURITY DEFINER functions used by `POST /api/trips/invite-link/:token/accept`: `claim_invite_link_slot(link_id uuid) RETURNS boolean` — increments `use_count` atomically gated on `max_uses`, returns FALSE when the cap is hit; `release_invite_link_slot(link_id uuid)` — decrements `use_count` (floors at 0) as a compensation step when the subsequent `trip_members` INSERT fails. Both functions revoke PUBLIC/anon/authenticated execute rights and grant only to `service_role`. **Apply:** paste `artifacts/api-server/src/migrations/0109_claim_invite_link_slot.sql` into the Supabase SQL editor and run (both `CREATE OR REPLACE FUNCTION` statements are idempotent). Must be applied before 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname IN ('claim_invite_link_slot', 'release_invite_link_slot');` — both names must appear. The pre-release `db-triggers` check confirms these are live before any EAS build. | 2026-07-05 |
| `0110_invite_link_idempotency.sql` | Creates `trip_invite_link_attempts` table (PK `link_id`+`user_id`, `claimed_at`; service-role-only access) and replaces the two-step claim with `claim_invite_link_slot_for_user(link_id, user_id) RETURNS text`. The combined function atomically: inserts the attempt row + increments `use_count` (returns `'claimed'`), or returns `'already_attempted'` if a prior request already claimed a slot that never completed (so the handler can skip re-claiming and retry the INSERT), or returns `'limit_reached'` when `max_uses` is exhausted. Both table and function are SECURITY DEFINER / service-role-only. **Apply:** paste `artifacts/api-server/src/migrations/0110_invite_link_idempotency.sql` into the Supabase SQL editor and run — must be applied after 0109. **Verify:** `SELECT relname FROM pg_class WHERE relname = 'trip_invite_link_attempts' AND relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');` — the table name must appear. Also `SELECT proname FROM pg_proc WHERE proname = 'claim_invite_link_slot_for_user';` — the function name must appear. | 2026-07-05 |
| `0113_cleanup_stale_invite_attempts.sql` | Creates `cleanup_stale_invite_link_attempts() RETURNS TABLE (link_id, user_id, claimed_at, trip_id)` SECURITY DEFINER function. Removes `trip_invite_link_attempts` rows where a matching `trip_members` row already exists for that trip+user — these arise when `clearAttempt()` fails silently after a successful join. Unlike `reconcile_invite_link_slots` (0111), no min-age gate is needed: if the member row exists the attempt row is definitively stale. No use_count adjustment is made (the slot was legitimately used). Concurrent calls are safe (plain DELETE is idempotent per PK). Called by `POST /api/admin/trips/reconcile-invite-slots` alongside `reconcile_invite_link_slots`, adding `staleAttempts` + `stale` fields to the response. **Status: Applied to production** — verified 2026-07-05 via Supabase Management API: `SELECT proname FROM pg_proc WHERE proname = 'cleanup_stale_invite_link_attempts'` returns `[{"proname":"cleanup_stale_invite_link_attempts"}]`. **Apply (if missing):** paste `artifacts/api-server/src/migrations/0113_cleanup_stale_invite_attempts.sql` into the Supabase SQL editor and run — safe to run after 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname = 'cleanup_stale_invite_link_attempts';` — function name must appear. | 2026-07-05 |
| `0111_reconcile_invite_slots.sql` | Creates `reconcile_invite_link_slots(min_age_minutes integer DEFAULT 5) RETURNS TABLE (link_id, user_id, claimed_at, trip_id)` SECURITY DEFINER function. Finds stranded invite-link slots — `trip_invite_link_attempts` rows older than `min_age_minutes` with no corresponding `trip_members` row for that trip+user — and for each: decrements `use_count` (floors at 0) in `trip_invite_links` and deletes the orphaned attempt row. Uses `FOR UPDATE OF ... SKIP LOCKED` so concurrent reconciliation runs never double-fix. Called by `POST /api/admin/trips/reconcile-invite-slots` (admin-only) and by the automated `InviteSlotSweeper` background job (see below). **Status: Applied to production** — verified 2026-07-05 via Supabase Management API: `SELECT proname, pronargs FROM pg_proc WHERE proname = 'reconcile_invite_link_slots'` returns `[{"proname":"reconcile_invite_link_slots","pronargs":1}]`. **Apply (if missing):** paste `artifacts/api-server/src/migrations/0111_reconcile_invite_slots.sql` into the Supabase SQL editor and run — must be applied after 0110. **Verify:** `SELECT proname FROM pg_proc WHERE proname = 'reconcile_invite_link_slots';` — function name must appear. The pre-release `db-triggers` check confirms this function is live before any EAS build. | 2026-07-05 |
| `0112_trip_members_invite_link_id.sql` | Adds `invite_link_id UUID REFERENCES trip_invite_links(id) ON DELETE SET NULL` (nullable) to `trip_members`. Enables per-link audit queries ("how many current members joined via link X?"). All pre-existing rows keep `NULL`; new members who join via an invite link have the column set by the `POST /api/trips/invite-link/:token/accept` handler. Also creates partial index `trip_members_invite_link_id_idx` on `(invite_link_id) WHERE invite_link_id IS NOT NULL`. `ON DELETE SET NULL` ensures deleting an invite link does not remove its members. **Apply:** paste `artifacts/api-server/src/migrations/0112_trip_members_invite_link_id.sql` into the Supabase SQL editor and run — must be applied after 0110 (requires `trip_invite_links` table). **Verify:** `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='trip_members' AND column_name='invite_link_id';` — one row must appear with `data_type='uuid'` and `is_nullable='YES'`. Also: `SELECT indexname FROM pg_indexes WHERE tablename='trip_members' AND indexname='trip_members_invite_link_id_idx';` — index name must appear. | 2026-07-05 |

### Invite-link stranded-slot cleanup — InviteSlotSweeper background job

The Postgres function added in migration 0111 (`reconcile_invite_link_slots`) is
called automatically by the `InviteSlotSweeper` background job in
`artifacts/api-server/src/lib/inviteSlotSweeper.ts`.  No additional migration is
required — the cleanup runs entirely in Node.js process space using the existing
service-role client.

**What it does**

On server startup (after a 60-second delay to let the service fully initialise)
and then on every subsequent interval, the sweeper calls:

```sql
SELECT * FROM reconcile_invite_link_slots(min_age_minutes => <TTL_MINUTES>);
```

For each row returned (a stranded attempt with no matching `trip_members` row)
the Postgres function has already:
1. Decremented `use_count` (floored at 0) in `trip_invite_links`.
2. Deleted the orphaned `trip_invite_link_attempts` row.

The sweeper logs the number of recovered slots at `INFO` level when any are
found, and at `DEBUG` level when the run finds nothing.  Failures are logged at
`ERROR` and tracked in `consecutiveFailures` on `getSweeperStatus()`.

**Configuration (env vars in `artifacts/api-server/.env`)**

| Env var | Default | Meaning |
|---|---|---|
| `INVITE_SLOT_SWEEP_TTL_HOURS` | `24` | Attempt rows older than this (with no member row) are cleaned up |
| `INVITE_SLOT_SWEEP_INTERVAL_HOURS` | `1` | How often the sweeper runs |

Lowering `INVITE_SLOT_SWEEP_TTL_HOURS` below the expected maximum request
latency (a few seconds) is unsafe — it would age out in-flight legitimate
requests.  The 24-hour default is deliberately generous.

**Manual trigger**

An on-demand reconcile is also available via:

```
POST /api/admin/trips/reconcile-invite-slots
{ "minAgeMinutes": 5 }   // optional; defaults to 5
```

This is the admin-only HTTP endpoint wired to the same Postgres function.

| `0108_rent_buddy_spec_tables.sql` | Adds three functional tables and four compatibility VIEW aliases. New tables: (1) `buddy_services` — typed service catalog per buddy (category, title, hourly/half-day/full-day rates, min/max hours, group size, approval flag); RLS: public read, owner write, service-role all. (2) `buddy_availability_exceptions` — structured per-date availability overrides with `buddy_exception_type` enum (`blocked`, `time_blocked`, `vacation`, `available_only`); RLS: public read, owner write, service-role all. (3) `buddy_booking_events` — immutable audit log of booking state transitions written by route handlers on accept/decline/start/complete/cancel; fields: `booking_id`, `actor_user_id`, `event`, `from_status`, `to_status`, `metadata JSONB`; RLS: parties to booking can read, service-role all. VIEW aliases: `buddy_booking_checkins → rent_buddy_safety_checkins`, `buddy_change_requests → rent_buddy_route_change_requests`, `buddy_favorites → rent_buddy_saved`, `buddy_booking_requests → rent_buddy_bookings`. **Apply:** paste `artifacts/api-server/migrations/0108_rent_buddy_spec_tables.sql` into the Supabase SQL editor and run. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('buddy_services','buddy_availability_exceptions','buddy_booking_events') ORDER BY table_name;` — all three names must appear. `SELECT table_name FROM information_schema.views WHERE table_name IN ('buddy_booking_checkins','buddy_change_requests','buddy_favorites','buddy_booking_requests');` — all four view names must appear. **Correction 2026-07-16:** this migration was never actually applied — its `ALTER TABLE ... ADD CONSTRAINT IF NOT EXISTS` is invalid PostgreSQL syntax and would have failed. A fixed version (guarded DO block) was applied as part of `0134_rent_buddy_schema_rebuild.sql`. | recorded 2026-07-05 but never applied — see 0134 |

| `0115_circle_visibility_settings.sql` | Non-canonical origin file for `circle_visibility_settings`. **Now tracked in canonical** `0108_circle_schema_tracked.sql` — apply that file instead. | tracked in 0108 |
| `0116_circle_context_settings.sql` | Non-canonical origin file for `circle_context_settings`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0117_beta_feature_flags.sql` | Seeds all beta-phase feature-gate and kill-switch flags into `feature_flags` using `ON CONFLICT (flag) DO NOTHING` so re-runs are safe and existing rows are never overwritten. Feature gates (enabled = true): `rent_buddy_enabled`, `safe_return_live_share_enabled`, `find_your_circle_enabled`, `compass_ai_enabled`, `hidden_gems_enabled`, `push_notifications_enabled`. Kill switches (enabled = false): `disable_signups`, `disable_posting`, `disable_messaging`, `disable_rent_buddy_booking` (blocks `POST /api/rent-a-buddy/bookings`), `city_launch_mode`, `invite_only_beta`. Kill-switch enforcement: `disable_posting` → `POST /posts` (posts.ts); `disable_messaging` → `POST /threads/:id/messages` (messaging.ts); `disable_rent_buddy_booking` → `POST /api/rent-a-buddy/bookings` (rentABuddy.ts); `disable_signups` + `invite_only_beta` → `GET /api/auth/signup-status` (auth.ts — mobile app must call this before Supabase Auth sign-up). All gates are fail-open. Ban enforcement: `requireUser` (lib/http.ts) now reads `profiles.account_status` and returns 403 for `banned` or `suspended` accounts; fail-open on DB error. Hide-content audit: `logModerationAction` now resolves the content owner's profile UUID first (falls back to admin UUID) so the FK to `profiles(id)` is always satisfied. Admin lookup: `GET /admin/users` now returns `onboardingStatus` from `compass_analytics`. Full kill-switch audit in `docs/beta-db-audit.md`. **Apply:** paste `artifacts/api-server/src/migrations/0117_beta_feature_flags.sql` into the Supabase SQL editor and run. **Verify:** `SELECT flag, enabled FROM feature_flags WHERE flag IN ('rent_buddy_enabled','disable_signups','disable_posting','disable_messaging','disable_rent_buddy_booking','invite_only_beta') ORDER BY flag;` — all 6 rows must appear. Applied via Supabase Management API; verify query returned all 6 flags (kill switches false, `rent_buddy_enabled` true). | 2026-07-16 |
| `0117_circle_presence.sql` | Non-canonical origin file for `circle_presence`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0118_circle_checkins.sql` | Non-canonical origin file for `circle_checkins`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0119_circle_member_visibility_overrides.sql` | Non-canonical origin file for `circle_member_visibility_overrides`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0120_circle_meeting_points.sql` | Non-canonical origin file for `circle_meeting_points`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0121_circle_audit_events.sql` | Non-canonical origin file for `circle_audit_events`. **Now tracked in canonical** `0108_circle_schema_tracked.sql`. | tracked in 0108 |
| `0123_engagement_user_indexes.sql` | Adds five user-perspective indexes for engagement like/reaction tables — complements the post-perspective indexes from migration 0106. `idx_posts_likes_user_created` on `posts_likes (user_id, created_at DESC)`, `idx_post_reactions_user_created` on `post_reactions (user_id, created_at DESC)`, `idx_comment_likes_user_created` on `comment_likes (user_id, created_at DESC)`, `idx_highlight_likes_user_created` on `highlight_likes (user_id, created_at DESC)`, `idx_memory_likes_user_created` on `memory_likes (user_id, created_at DESC)`. All idempotent (IF NOT EXISTS). Covers the reverse lookup "which posts/comments/highlights/memories has a given user liked?" — used by profile pages and the 'liked by me' feed indicator; without these indexes Postgres must sequentially scan each like table filtered by user_id. **Apply:** applied via the Supabase Management API query endpoint. **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_posts_likes_user_created','idx_post_reactions_user_created','idx_comment_likes_user_created','idx_highlight_likes_user_created','idx_memory_likes_user_created');` — all five names must appear (verified 2026-07-16). | 2026-07-16 |
| `0124_trip_crew_location_sessions_drift.sql` | Fixes schema drift on `trip_crew_location_sessions` that made the 5-minute live-share sweeper fail with PGRST204 in production. Adds `status` (TEXT NOT NULL DEFAULT 'active', CHECK active\|stopped\|expired), `started_at` (TIMESTAMPTZ NOT NULL DEFAULT now()), `stopped_at` (TIMESTAMPTZ), `visibility_level` (TEXT NOT NULL DEFAULT 'neighborhood', CHECK city_only\|neighborhood\|nearby). Backfills status from `ended_at`/`expires_at`, adds `crew_loc_sessions_status_idx (status, expires_at)`, and widens the `trip_crew_location_events.event_type` CHECK to include `live_share_started`, `live_share_stopped`, `live_share_expired`, `access_revoked` (the event names the service actually writes). All idempotent. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='trip_crew_location_sessions';` — status/started_at/stopped_at/visibility_level must appear. | applied 2026-07-16 |
| `0130_rent_buddy_place_coords.sql` | Adds `lat DOUBLE PRECISION` and `lng DOUBLE PRECISION` to `rent_buddy_waitlist`, and to `rent_buddy_requests` when it exists (`ALTER TABLE IF EXISTS` — that table comes from `0048_rent_buddy_marketplace.sql`, whose `CREATE TABLE` now also includes lat/lng). Lets open buddy requests and waitlist entries created from a canonical picked place keep coordinates for proximity-aware matching/notifications. Idempotent. **Verify:** `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('rent_buddy_waitlist','rent_buddy_requests') AND column_name IN ('lat','lng');` | applied 2026-07-16 (as part of the 0134 rebuild — the same lat/lng ALTERs are included in `0134_rent_buddy_schema_rebuild.sql`; verified 4 rows via information_schema) |

### Stale migration file — `artifacts/api-server/migrations/0041_notifications.sql`

This file is **not applied to production** and is superseded by `0062_notifications_schema.sql` (applied 2026-06-28). The 0062 file is the authoritative notification schema: it adds `push_retry_queue`, uses `public.profiles(id)` foreign keys, and has the correct RLS policy names. Do not apply `0041_notifications.sql`.

| `0125_canonical_locations.sql` | Creates `canonical_locations` — the universal location registry backing the app-wide location picker. One row per real-world location; provider variants ("Cebu" / "Cebu City" / Foursquare venue ids) merge via `normalized_name` + kind-class + proximity rules in `src/lib/canonicalLocations.ts`. Columns: `id uuid PK`, `name`, `normalized_name`, `kind`, `country`, `country_code`, `region`, `lat/lng`, `aliases text[]`, `provider_ids jsonb`, timestamps. Indexes on `normalized_name` and `(kind, country_code)`. RLS: public read, service-role write. Server degrades gracefully if missing (resolve returns null canonicalId). **Applied 2026-07-15 via Supabase Management API** (`POST /v1/projects/{ref}/database/query` — note: direct psql and pooler connections are unreachable from this workspace; the Management API with `SUPABASE_ACCESS_TOKEN` is the working path). **Verify:** `SELECT tablename, rowsecurity FROM pg_tables WHERE tablename='canonical_locations';` — one row, rowsecurity true. | applied 2026-07-15 |
| `0126_canonical_locations_unique.sql` | Unique expression index `uq_canonical_locations_identity` on `canonical_locations (normalized_name, kind-class CASE, COALESCE(country_code,''))` — closes the concurrent find-then-insert race that could create two canonical rows for one real place. The resolver catches `23505` and re-matches once. The CASE must stay in sync with `kindClass()` in `src/lib/canonicalLocations.ts`. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT indexname FROM pg_indexes WHERE indexname='uq_canonical_locations_identity';` — one row. | applied 2026-07-15 |
| `0124_stamp_definitions_universal_artwork.sql` | Adds nullable `universal_artwork_url text` to `stamp_definitions` — the AI-generated universal stamp artwork image URL rendered by the mobile passport stamp collection. Server code degrades gracefully: stamp routes probe for the column and omit it from selects until this migration is applied, and the `/me/stamps` artwork enrichment is best-effort. **Apply:** paste `artifacts/api-server/src/migrations/0124_stamp_definitions_universal_artwork.sql` into the Supabase SQL editor and run. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='stamp_definitions' AND column_name='universal_artwork_url';` — one row must appear. | applied 2026-07-16 |
| `0127_layover_system.sql` | Recreates the full layover backend that was never applied (original 0044 sat in the stale migrations dir): `airport_profiles` (+`canonical_location_id`), `layover_sessions` (+`canonical_city_id`, `share_city_status`, `return_reminder_at`), `layover_recommendations`, `layover_events` (extended event CHECK list), NEW `layover_plan_stops` (mini-itinerary, owner-only RLS via session join), share partial index, and feature-flag seeds using the correct `flag` column (all 5 airport/layover flags enabled). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name LIKE $$layover| `0127_layover_system.sql` | Recreates the full layover backend that was never applied (original 0044 sat in the stale migrations dir): `airport_profiles` (+`canonical_location_id`), `layover_sessions` (+`canonical_city_id`, `share_city_status`, `return_reminder_at`), `layover_recommendations`, `layover_events` (extended event CHECK list), NEW `layover_plan_stops` (mini-itinerary, owner-only RLS via session join), share partial index, and feature-flag seeds using the correct `flag` column (all 5 airport/layover flags enabled). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'layover%';` — 4 rows incl. `layover_plan_stops`. | applied 2026-07-15 |

| `0128_posts_canonical_location.sql` | Adds nullable `canonical_location_id uuid` (FK → `canonical_locations.id`, ON DELETE SET NULL) + partial index `idx_posts_canonical_location` on `posts` — the universal-registry reference written by the postcard composer's location picker. The postcards create route degrades gracefully (retries without the column on PGRST204) so unmigrated environments keep posting. Root-cause context: POST /api/postcards previously wrote nonexistent `event_id`/`place_id` columns → PGRST204 → every composer post failed with a raw db_error banner; provider place refs now map to `location_place_id`. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='posts' AND column_name='canonical_location_id';` — one row. | applied 2026-07-15 |
| `0129_post_media_stamp_overlay.sql` | Adds nullable `stamp_overlay` jsonb to `post_media` — optional decorative passport-stamp overlay metadata written at upload-complete (stamp definition id, artwork URL pinned server-side at publish, render style, normalized position/scale/rotation/opacity). Overlay is non-destructive (original photo untouched); complete never fails because of overlay problems (ineligible/unavailable stamps are skipped with a warning flag), and feed projections probe for the column so unmigrated environments degrade gracefully. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='post_media' AND column_name='stamp_overlay';` — one row. | applied 2026-07-15 |
| `0130_user_account_states_updated_at.sql` | Adds `updated_at timestamptz NOT NULL DEFAULT now()` to `user_account_states` — POST /api/me/deactivate and /me/reactivate upsert this column but migration 0063 never created it, so every deactivate 500'd (PGRST204). **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='user_account_states' AND column_name='updated_at';` — one row. | applied 2026-07-15 |
| `0131_location_mode_check_update.sql` | Widens `location_preferences_location_mode_check` from the legacy set ('precise','city','off') to the API vocabulary ('off','city_only','nearby','live_during_activity','trusted_circle_live') plus legacy values — every PATCH /api/me/location-preferences mode change violated the old CHECK and 500'd. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='location_preferences_location_mode_check';` — must list city_only/nearby/etc. | applied 2026-07-15 |
| `0132_passport_visibility_prefs_columns.sql` | Adds the six columns the visibility-preferences routes actually use (`default_stamp_visibility`, `default_memory_visibility`, `show_city_map`, `show_neighborhoods`, `show_plan_stamps`, `show_safe_return_stamps`) to `passport_visibility_preferences`, which migration 0042 created with only legacy columns (stamps_visible/memories_visible/map_visible) — every PATCH /api/me/passport/visibility-preferences 500'd with PGRST204. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='passport_visibility_preferences' AND column_name IN ('default_stamp_visibility','show_city_map');` — two rows. | applied 2026-07-15 |
| `0133_rent_buddy_availability_alignment.sql` | Fixes buddy vacation/blocked-date persistence end-to-end. (1) Recreates `rent_buddy_availability` in the per-date-slots shape the dashboard routes use (live table kept a pre-0047 legacy shape — `date_from`/`date_to`/`is_blocked` — so 0047's CREATE TABLE IF NOT EXISTS silently no-oped; legacy table verified empty before drop, guarded with a RAISE EXCEPTION otherwise). (2) Creates `buddy_availability_exceptions` (+`buddy_exception_type` enum, RLS, UNIQUE(buddy_id,exception_date), range index) — the table `POST /api/rent-a-buddy/bookings` consults to reject bookings on blocked/vacation dates; carried over from unapplied 0108_rent_buddy_spec_tables.sql minus its invalid `ADD CONSTRAINT IF NOT EXISTS` statement. (3) Adds `available_now`, `available_now_until`, `min_notice_hours`, `buffer_minutes`, `max_bookings_per_day` to `rent_buddy_profiles`, backing the new `PATCH /api/rent-a-buddy/dashboard/availability/settings` route. **Applied 2026-07-15 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_availability' AND column_name='date';` — one row; `SELECT 1 FROM information_schema.tables WHERE table_name='buddy_availability_exceptions';` — one row. | applied 2026-07-15 |
| `0134_rent_buddy_schema_rebuild.sql` | Full rent_buddy schema rebuild fixing the drifted live DB. The live `rent_buddy_*` tables kept a pre-0047 legacy shape (`rent_buddy_profiles` had 14 old columns — no `status`/`admin_status`/`display_name`/`city`/`categories`/`hourly_rate_usd`; `rent_buddy_bookings` used `date_from`/`date_to`), so buddy sign-up, search, and bookings all failed against production. All drifted tables verified empty (a run-time RAISE EXCEPTION guard re-verifies), then dropped with CASCADE and rebuilt from the canonical chain: 0047 → 0048_rollout → 0048_marketplace → 0051 → 0107 → 0108 (with its invalid `ADD CONSTRAINT IF NOT EXISTS` replaced by a guarded DO block) → 0109 → 0110 → 0111 → 0112 → 0113 → 0133. Kept (had data): `rent_buddy_city_rollouts` (+ added missing `country`, `status_changed_at`, `status_changed_by`, `target_launch_date`, `buddy_cap`), `rent_buddy_fee_rules`, `rent_buddy_global_controls` (+ added `updated_by_admin_id`); their RLS policies are dropped/recreated. Trailing route-alignment ALTERs add columns routes select but no prior migration created: `rent_buddy_profiles.completed_count/cancel_count/no_show_count/favorites_count/expo_push_token`, and realign `rent_buddy_admin_actions` to the 0107 shape (nullable `admin_id`, TEXT `target_id`, `details JSONB`). **Applied 2026-07-16 via Supabase Management API, one PART per request (0112 split so `ALTER TYPE ... ADD VALUE` commits before the new value is used).** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_profiles' AND column_name IN ('status','admin_status','display_name','city','categories','hourly_rate_usd','favorites_count');` — 7 rows; `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_bookings' AND column_name IN ('booking_date','start_time','duration_h');` — 3 rows. E2E verified: buddy profile insert, `BUDDY_PUBLIC_COLUMNS` select, and booking insert all succeed via PostgREST. | applied 2026-07-16 |
| `0135_rent_buddy_meetup_base_coords.sql` | Adds nullable `meetup_base_lat`/`meetup_base_lng` (DOUBLE PRECISION, range CHECKs) to `rent_buddy_profiles` — a buddy-chosen, neighbourhood-level meetup-base pin used by `POST /api/rent-a-buddy/search` for per-buddy distance chips (falls back to city-centre geocoding when unset). Set via `PATCH /api/rent-a-buddy/me/profile` (`meetupBaseLat`/`meetupBaseLng`, both-or-neither, null clears). **Note:** the column is in the buddy search select list, so environments missing it fail search entirely (probe added to schemaDriftCheck). **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='rent_buddy_profiles' AND column_name LIKE 'meetup_base%';` — two rows. | applied 2026-07-16 |
| `0136_stamp_queue_requeue_cap.sql` | Adds `requeue_count int NOT NULL DEFAULT 0` to `stamp_generation_queue`, extends the status CHECK with terminal `permanently_failed`, and recreates `uix_queue_catalog_active` so permanently_failed rows don't count as "active" (otherwise admin regenerate could never enqueue a new job). Worker auto-requeue (`requeueStaleFailedJobs`) increments `requeue_count` each round and moves jobs at the cap (`STAMP_FAILED_REQUEUE_MAX_ROUNDS`, default 3) to `permanently_failed`; manual admin re-queue resets both `attempts` and `requeue_count` to 0. **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='stamp_generation_queue' AND column_name='requeue_count';` — one row. | applied 2026-07-16 |
 CHECK, resolved_at, updated_at). Second-level persistent cache for `countryGeocoder.geocodeCityCountry` so positive city→country forward-geocode results survive server restarts instead of re-hitting Nominatim (1 req/sec fair-use). Only positive results are persisted; negative/failed geocodes stay in the short-TTL in-memory cache so transient failures retry. RLS: service_role only. **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='city_country_geocode_cache';` — five rows. | applied 2026-07-16 |
| `0137_notification_prefs_timezone.sql` | Adds nullable `timezone TEXT` (IANA name, e.g. `Europe/Lisbon`) to `notification_preferences`. Quiet hours (`NotificationPreferenceService.isQuietHour`) are now evaluated in this timezone; NULL/invalid falls back to server-local time (previous behaviour). Set via `PUT /api/me/notification-preferences` (`timezone`, validated as a real IANA zone, nullable to clear). **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='notification_preferences' AND column_name='timezone';` — one row. | applied 2026-07-16 |
| `0138_trips_reminder_sent_at.sql` | Adds nullable `reminder_sent_at timestamptz` to `trips` — persistent dedup for the 24h trip-tomorrow reminder. `tripReminderScheduler` now atomically claims each trip (`UPDATE ... WHERE reminder_sent_at IS NULL RETURNING id`) before pushing, so a server restart inside the 22–26h window can no longer re-send the reminder. **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='trips' AND column_name='reminder_sent_at';` — one row. | applied 2026-07-16 |

### Production verification — settings-save fixes (0130/0131/0132/0108) — 2026-07-16

All four settings-save migrations were verified as applied to the production Supabase database via the Management API (task: apply the three settings-save fixes to production):

- `user_account_states.updated_at` exists (0130)
- `location_preferences_location_mode_check` allows `('off','city_only','nearby','live_during_activity','trusted_circle_live','precise','city')` (0131)
- All six new `passport_visibility_preferences` columns exist (0132)
- `circle_visibility_settings` table exists (0108)

A signed-in smoke check (`artifacts/api-server/scripts/smoke-settings-saves.mjs`, ephemeral Supabase user) confirmed deactivate, reactivate, location-mode, passport visibility-preferences, and circle-consent saves all return 200. No SQL needed re-applying — the earlier Management API applies had already reached this database.
| `0135_rent_buddy_reliability_counter_functions.sql` | Adds two SECURITY DEFINER SQL functions for atomic buddy reliability counter updates: `rb_adjust_buddy_counter(p_buddy_id, p_column, p_delta)` — single-statement `SET col = GREATEST(0, col + delta)` with a column whitelist (`completed_count`, `cancel_count`, `no_show_count`); and `rb_sync_favorites_count(p_buddy_id)` — DB-side recount of `rent_buddy_saved` into `favorites_count`. Execute granted to `service_role` only. Route handlers call these via RPC (see `src/services/rentBuddy/ReliabilityCounters.ts`) so concurrent booking events can't lose increments. **Verify:** `SELECT proname FROM pg_proc WHERE proname IN ('rb_adjust_buddy_counter','rb_sync_favorites_count');` — 2 rows. | applied 2026-07-16 via Supabase Management API (verified 2 rows in pg_proc) |
| `0141_geocode_cache_deleted_at.sql` | Adds nullable `deleted_at timestamptz` to `city_country_geocode_cache` as a soft-delete tombstone. The admin DELETE handler sets this column instead of hard-deleting the row; the background correction sweep queries rows where `deleted_at IS NOT NULL`, evicts matching in-memory entries on all instances, then hard-deletes the tombstoned rows. Also adds partial index `city_country_geocode_cache_deleted_at_idx` on `(deleted_at) WHERE deleted_at IS NOT NULL` so the sweep only scans tombstoned rows. Without this migration the admin DELETE endpoint 500s (unknown column). **Applied 2026-07-16 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='city_country_geocode_cache' AND column_name='deleted_at';` — one row; `SELECT indexname FROM pg_indexes WHERE indexname='city_country_geocode_cache_deleted_at_idx';` — one row. | applied 2026-07-16 |

| 0143 | passport_tab_order | applied 2026-07-16 | ADD COLUMN profiles.passport_tab_order TEXT[] — owner's preferred passport tab order; null = canonical |
| `0142_stamp_queue_cleanup_error.sql` | Adds nullable `cleanup_error TEXT` and `cleanup_error_paths TEXT[]` to `stamp_generation_queue` so orphan-cleanup failures are recorded on the row, not just logs. **Applied 2026-07-17 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='stamp_generation_queue' AND column_name LIKE 'cleanup%';` — two rows. | applied 2026-07-17 |
| `0144_universal_stamp_catalog_country_code_nullable.sql` | Drops NOT NULL from `universal_stamp_catalog.country_code` so country-less catalog entries (modeled as `string | null` in `CatalogEntryForPrompt`) insert cleanly instead of failing in production; existing "XX" sentinel rows unaffected. **Applied 2026-07-17 via Supabase Management API.** **Verify:** `SELECT is_nullable FROM information_schema.columns WHERE table_name='universal_stamp_catalog' AND column_name='country_code';` — `YES`. | applied 2026-07-17 |
| `0145_event_first_stamp_definitions.sql` | Inserts `first_event_joined` and `first_event_hosted` rows into `stamp_definitions` (awarded by event RSVP/publish routes); idempotent via ON CONFLICT (slug) DO NOTHING. **Applied 2026-07-17 via Supabase Management API.** **Verify:** `SELECT slug FROM stamp_definitions WHERE slug IN ('first_event_joined','first_event_hosted');` — two rows. | applied 2026-07-17 |
| `20260726_compass_sense.sql` | Phase 11 Compass Sense: `compass_sense_settings` (per-user presence level passive/aware/active + per-category permission JSONB) and `compass_sense_nudges` (durable nudge log used for dedupe + daily caps), with RLS (own-rows) and user/dedupe indexes. **Applied 2026-07-20 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'compass_sense%';` — two rows. | applied 2026-07-20 |
| `20260728_compass_autopilot.sql` | Phase 13 Trip Autopilot: adds `lock_type` (fixed/flexible/optional, default flexible, CHECK) to `trip_plan_items`; creates `trip_autopilot_settings` (per user per trip permission grants: enabled, allow_move_flexible, allow_move_optional, allow_remove_optional) and `trip_autopilot_proposals` (durable propose-never-execute change proposals: issue_type, severity, reason, before/after `changes` JSONB, dedupe_key, status pending/confirmed/declined/expired) with own-row RLS, trip/user indexes, and a partial unique index on `(trip_id, user_id, dedupe_key) WHERE status='pending'` for dedupe. **Applied 2026-07-21 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='trip_plan_items' AND column_name='lock_type';` plus `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'trip_autopilot%';` — two tables. | applied 2026-07-21 |
| `20260730_compass_intelligence_graph.sql` | Phase 15 Travel Intelligence Graph: creates `compass_graph_nodes` (typed nodes person/place/event/trip/city/time_slice/vibe/behavior/outcome, UNIQUE (node_type,node_key)), `compass_graph_edges` (typed edges keyed by (src,dst,edge_type) with weight/observed_count/first_seen/last_seen), `compass_city_models` (per-city Destination World Model: dow×daypart time_slices, monthly buckets, top categories, sample_size), `compass_city_confidence` (depth_score 0–100, tier deep/moderate/thin, aggregate signals). All four tables service-role-only RLS; privacy guards apply at read time in CompassGraphEngine. **Applied 2026-07-21 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('compass_graph_nodes','compass_graph_edges','compass_city_models','compass_city_confidence');` — 4 rows. | applied 2026-07-21 |
| `20260729_compass_outcome_learning.sql` | Phase 14 Outcome Learning: creates `compass_outcome_events` (full recommendation outcome chain viewed/saved/went/stayed/liked/invited/made_memory/returned, each row tied to `compass_served_recommendations` via `recommendation_id`; `predicted_match` snapshots the delivery-time Compass Match; `stage_value` carries value-delivered points) with UNIQUE (user_id, recommendation_id, stage), user/time + rec indexes, own-row read RLS and service-role write policy. **Applied 2026-07-21 via Supabase Management API.** **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_name='compass_outcome_events';` — 10 columns. | applied 2026-07-21 |
| `0146_append_cleanup_error_paths_fn.sql` | Adds SECURITY DEFINER SQL function `append_stamp_cleanup_error_paths(p_job_id, p_error, p_paths)` — atomic server-side append+dedup into `stamp_generation_queue.cleanup_error_paths`. Used by `persistCleanupError` as a fallback when the read of the existing paths fails (DB read outage) so orphaned-file paths survive a worker restart instead of living only in logs. Execute granted to `service_role` only. **Applied 2026-07-17 via Supabase Management API.** **Verify:** `SELECT proname FROM pg_proc WHERE proname='append_stamp_cleanup_error_paths';` — one row. | applied 2026-07-17 |

### Legacy migrations dir reconciled — 2026-07-17

The pre-`src/` dir `artifacts/api-server/migrations/` was fully classified so `pnpm run audit:schema -- --include-legacy` exits 0 and real drift can no longer hide among superseded noise.

**Superseded (skipped/allowlisted in `auditMigrationsVsLive.ts`):**
- `0041_notifications.sql` → SKIP_FILES (superseded by canonical `0062_notifications_schema.sql`; live has equivalently-named policies, `notification_category_preferences` intentionally has no `id`).
- `0037_feature_flags.sql` policy `ff_select_all` → allowlisted (live `feature_flags_public_read` has the same predicate).
- `0035` policy `pgf_select_member` → allowlisted (dropped by legacy `0038` RLS fix; replaced by `pgf_select_accepted`).

**Applied 2026-07-17 via Supabase Management API** (each file one request; runner emitted explicit `ALTER TABLE ADD COLUMN IF NOT EXISTS` preludes where the live table already existed so `CREATE TABLE IF NOT EXISTS` would have no-opped): `0012_group_chat`, `0013_availability_meetups` (incl. `trip_availability`), `0030_message_reports`, `0031_thread_reports`, `0032_location_preferences` (`user_location_preferences`), `0033_location_sessions` (+10 `location_sessions` cols), `0034_geo_zones` (`place_profiles`, +5 `geo_zones` cols), `0035`/`0038`/`0039` plan-geofence cluster (+`plan_geofences`/`plan_checkins`/`plan_attendance_events`/`geofence_admin_settings` cols, unique `(geofence_id,user_id)` index for the code's upsert), `0036_pulse_geo_tags` (+9 cols), `0041_trip_crew_location` (+prefs/sessions cols), `0042_passport_stamps` (+`passport_stamps`/`passport_memories`/`passport_contribution_events` cols), `0043_trust_engine` (7 trust tables + `trust_restrictions` cols), `0044_hashtag_reports`, `0055_compass_admin` (6 tables), `0062_discovery_place_saves`, `0075_stamp_artwork`, `0114_review_moderation`, `0139_geocode_cache_corrected_at`, `20260621_weather_cache`. All affected drifted tables had 0 rows, so additive reconciliation was safe.

**Live-shape adaptations made while applying (files left untouched as historical record):**
- `feature_flags` seeds: `key` → live column `flag`.
- `0041_trip_crew_location` policy: `allowed_member_ids` is `uuid[]` live, so `auth.uid()::text = ANY(...)` → `auth.uid() = ANY(...)`.
- `0042` index `passport_stamps_user_earned_idx` created on live `awarded_at` (legacy `earned_at` remains allowlisted). Note: `CREATE INDEX IF NOT EXISTS` validates columns even when it skips creation.
- `0013` circle policies: legacy `circle_memberships(owner_id, member_id)` → live `(user_id, other_id)` (membership is symmetric, semantics preserved).
- Canonical-vs-legacy NOT NULL conflicts relaxed on empty tables so legacy-shaped inserts work: `pulse_geo_tags.tag_type`, `plan_checkins.plan_geofence_id`, `plan_attendance_events.plan_geofence_id` → nullable.
- Stale allowlist entry `passport_memories.trip_id` removed (column now exists live).

**Verify:** `cd artifacts/api-server && pnpm run audit:schema -- --include-legacy` — exits 0.

## 2026-07-23 — Trip Brain + Stamp Premium waves (0166–0177)

Applied in Supabase SQL editor by owner on 2026-07-23 (all re-run-safe):

- `0166_feature_flags_reseed` — reseeds all flags through the live `flag` column (ON CONFLICT DO NOTHING).
- `0167_safety_ddl_reconcile` — Safe Return + emergency-contacts DDL reconcile. Historical note: initial cut carried a legacy `key`-column flag INSERT; removed (0166 seeds those flags), fixed file is canonical.
- `0168_discovery_cache` — discovery_cache + discovery_geocode_cache.
- `0169_passport_entry_intelligence` — traveler_passports, trip_traveler_passports, entry_requirements (confidence: curated|provider honesty tiers), flag `passport_entry_intelligence_enabled`.
- `0170_trip_readiness` — trip_readiness_items + `trip_readiness_enabled`.
- `0171_price_baselines` — price_baselines + `budget_intelligence_enabled`.
- `0172_trip_reservations` — trip_reservations + `reservation_import_enabled` + `nl_trip_creation_enabled`.
- `0173_neighborhoods` — neighborhood_areas + trip_area_preferences + `neighborhood_match_enabled`.
- `0174_reference_data` — fx_rates + country_metadata (bulk-loaded 2026-07-23: 29 currencies, 250 countries; entry_requirements bulk-loaded with 39,401 provider-confidence corridors, curated rows preserved).
- `0175_trip_readiness_snapshots` — daily readiness score snapshots (previousScore delta), added by the Replit UI wave.
- `0176_moderation_reports` — canonical DDL for the UI wave's moderation_reports (was ad-hoc only).
- `0177_stamp_premium_foundation` — Stamp Wave 1: destination_identities (+5 launch seeds), catalog identity_key, stamp_definitions premium fields (template_family, edition_size, is_limited, display_priority) + unified 5-tier rarity CHECK (adds 'epic'), stamp_artwork_versions QC/thumbnail/hero/composition columns, flag `stamp_premium_rendering_enabled` (default FALSE — worker keeps legacy path until enabled).
- `0178_stamp_showcase_admire` — Stamp Wave 2: user_stamp_showcase (≤8 curated, ranked; cap enforced in API), stamp_admires (unique per admirer+stamp), flags `stamp_showcase_enabled` + `stamp_admire_enabled` (default FALSE).
- `0179_stamp_criteria_engine` — Stamp Wave 3: activates the dormant stamp_definitions.criteria jsonb via a versioned rule engine. Flag `stamp_criteria_engine_enabled` (default FALSE). Seeds parity criteria onto community_connector/popular_traveler/travel_influencer/road_warrior/frequent_flyer (mirror existing hard-coded thresholds — no behavior change), and adds 4 event-category definitions (foodie_explorer, music_lover, outdoor_adventurer, event_regular) as is_active=FALSE automatic criteria stamps. Engine is additive: gates awards only when a definition has authored criteria AND the flag is on; hard-coded award sites remain authority otherwise.
- `0180_activate_event_category_stamps` — Stamp Wave 3 follow-up: activates foodie_explorer/music_lover/outdoor_adventurer/event_regular (0179 left them inactive). Still gated by stamp_criteria_engine_enabled (evaluateAndAwardCriteria no-ops when off), so the engine flag becomes the single switch. RSVP-going now derives event category context (category+tags keyword match) and evaluates these 4 via the criteria engine.
- `0181_stamp_unified_view` — Stamp legacy unification (read-layer): flag stamp_unified_view_enabled (default FALSE). UnifiedStampService merges v1 passport_stamps (GPS) + v2 user_stamps (achievements) into one deduped read collection (dedup by catalog_id backfilled by reconcile, else stamp_type|country|city; v2 wins ties). GET /stamps/me/unified always available; when flag ON the passport-card stampCount reports the deduped v1+v2 total instead of v1-only. NO schema change, NO data migration, both write paths untouched.
- `0182_country_essentials` — Country essentials (curated travel-readiness reference): plug_types, voltage, frequency, drive_side, emergency (jsonb) per country_essentials table (54 countries seeded), confidence='curated' + source + last_verified_at. Flag country_essentials_enabled (default FALSE). Endpoints GET /countries/:code/essentials + GET /trips/:tripId/essentials (DB-first, in-code curated fallback, honest-null for uncovered countries, confirm-on-arrival disclaimer on every response). Plug/voltage engineering-standardized; emergency numbers curated w/ disclaimer.
- `0183_budget_fx_conversion` — Budget FX: flag budget_fx_conversion_enabled (default FALSE). GET /trips/:tripId/cost-estimate?home=<ISO4217> now attaches a `converted` block (perDay/total bands in home currency) via lib/fx.ts (EUR-pivot over fx_rates, indicative disclaimer, null when rate unavailable — never fabricated). Source-currency estimate unchanged. Daily refresh scheduler (lib/fxRefreshScheduler.ts, env FX_REFRESH_ENABLED=true) re-pulls ECB rates from frankfurter.dev into fx_rates. Mobile: fetchCostEstimateWithFx (additive; fetchCostEstimate unchanged).
- `0184_fsq_places` — FSQ OS Places (Foursquare) provider POI layer: fsq_places (per-city ingested, category accommodation|nightlife|food|culture|shopping|other, provider confidence + dataset_date) + fsq_city_ingests + flag fsq_places_enabled. Ingested by scripts/load-fsq-city.mjs (DuckDB per-city bbox extract from the gated FSQ parquet — NOT whole-world). GET /cities/:cityKey/places?category (flag-gated, FSQ attribution required). Adds hotels + richer nightlife/food/retail beyond OSM. Category map + transform shared lib/fsq/*. **Applied 2026-07-24 via Supabase Management API.** **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_name IN ('fsq_places','fsq_city_ingests');` — 2 rows; `SELECT flag,enabled FROM feature_flags WHERE flag='fsq_places_enabled';` — 1 row with enabled=false. See docs/fsq-ingestion-runbook.md for activation steps.
- `2042_stamp_auto_approve_artwork_flag` — Adds `stamp_auto_approve_artwork` feature flag (default FALSE) to feature_flags. **Applied 2026-07-28 via Supabase Management API.** **Verify:** `SELECT flag, enabled FROM feature_flags WHERE flag = 'stamp_auto_approve_artwork';` — 1 row with enabled=false.
- `2045_posts_canonical_place_id` — Adds `canonical_place_id uuid` (FK → places, ON DELETE SET NULL) to `posts` and `post_media`; creates `place_mismatch_reports` table with pending/resolved lifecycle and unique-pending index (post_id, reporter_id). Enables the backfill worker, wrong-place report flow, and admin resolution routes. **Applied 2026-07-28 via Supabase Management API.** **Verify:** `SELECT column_name, table_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('posts','post_media') AND column_name = 'canonical_place_id';` — 2 rows; `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'place_mismatch_reports';` — 1 row.
- `0195_rls_privacy_baseline` (file named `0195_rls_privacy_baseline.sql`) — SELECT RLS policies for profiles, trips, trip_activity_log, profile_views. **Applied 2026-07-26 via Supabase Management API.** Notes: `profiles_select` and `trips_select` already existed with more comprehensive live policies (`viewer_is_blocked` + friendship check on profiles; `can_see_trip()` function on trips) — those were preserved as-is. `trip_activity_log_select` was replaced: widened from owner/co_host roles only to all accepted members (`status = 'accepted'`). `profile_views_select` was created new (table had RLS enabled but no SELECT policy). **Verify:** `SELECT c.relname, p.polname FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.relname IN ('profiles','trips','trip_activity_log','profile_views') AND p.polname LIKE '%select%' ORDER BY c.relname;` — 4 rows.

## 2026-08-01 — ALLOWLIST burn-down wave (2036–2058 + 20260808–20260813)

All migrations applied via Supabase Management API. Both `check:missing-live-columns` and `check:write-path-columns` pass with a shorter ALLOWLIST after this wave.

- `20260808_header_image_privacy.sql` — Adds `profiles.show_profile_picture_publicly BOOLEAN NOT NULL DEFAULT true`. (`events.show_header_publicly` and `trips.show_header_publicly` were already live from the 20260806 private-buckets migration.) **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name='show_profile_picture_publicly';` — 1 row.
- `20260812_posts_publish_at.sql` — Adds `posts.publish_at TIMESTAMPTZ` + partial index `posts_publish_at_idx`. Supports delayed-posting privacy gate in mediaEligibility.ts. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='posts' AND column_name='publish_at';` — 1 row.
- `20260813_posts_restrictions.sql` — Adds `posts.geo_restriction TEXT`, `posts.age_restriction_enabled BOOLEAN NOT NULL DEFAULT false`, `posts.age_min SMALLINT`, `posts.age_max SMALLINT`. Supports fail-closed media feed eligibility filter. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='posts' AND column_name IN ('geo_restriction','age_restriction_enabled','age_min','age_max');` — 4 rows.
- `2036_events_cover_source.sql` — Adds `events.cover_source TEXT CHECK (cover_source IN ('user_upload','ai_generated'))`. Prevents AI images from overwriting user uploads. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='events' AND column_name='cover_source';` — 1 row.
- `2041_media_ranking_snapshots.sql` — Creates `media_ranking_snapshots` table (composite PK: viewer_id, item_id, session_id) for delivery-time ranking reason snapshots. Powers "Why This?" surface. RLS: viewers read own rows. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name='media_ranking_snapshots';` — 1 row.
- `2047_place_living_cache.sql` — Creates 5 tables: `place_living_cache` (SWR envelope, PK: place_id), `place_best_of` (precomputed collections), `place_top_contributors`, `place_ai_summaries`, `place_cache_invalidation_queue`. **Verify:** `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('place_living_cache','place_best_of','place_top_contributors','place_ai_summaries','place_cache_invalidation_queue');` — 5.
- `2050_place_cache_queue_worker_cols.sql` — Extends `place_cache_invalidation_queue` with `status TEXT NOT NULL DEFAULT 'pending'`, `locked_until TIMESTAMPTZ`, `locked_by TEXT` + pending-status index. Enables pessimistic locking for the place collections worker. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='place_cache_invalidation_queue' AND column_name IN ('status','locked_until','locked_by');` — 3 rows.
- `2051_stamp_milestones.sql` — Creates `stamp_milestones` (PK: user_id, milestone_level; milestone_level IN (100,1000,10000)). Tracks which stamp count milestones each user has crossed; triggers push notification on insert. **Verify:** `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name='stamp_milestones';` — 1 row.
- `2052_content_stamps_memory_type.sql` — Extends `content_stamps_entity_type_check` to include `'memory'` and `'place'` entity types. Required for stamp buttons on memory detail screens. **Verify:** `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='content_stamps_entity_type_check';` — includes 'memory' and 'place'.
- `2053_discovery_places_canonical_location_id.sql` — Adds `discovery_places.canonical_location_id UUID REFERENCES places(id) ON DELETE SET NULL` + partial index. Already applied before this wave. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='discovery_places' AND column_name='canonical_location_id';` — 1 row.
- `2054_backfill_stamp_country_from_city.sql` — One-time backfill: updates `country=NULL` rows in `user_stamps` and `passport_stamps` using a static city→country map (220 cities). Idempotent (WHERE country IS NULL). **Verify:** `SELECT count(*) FROM user_stamps WHERE country IS NULL AND city IS NOT NULL;` — count drops after apply.
- `2055_content_stamps_migrated_from.sql` — Adds `content_stamps.migrated_from TEXT` + backfills rows from posts_likes/media_likes/post_reactions so Compass doesn't double-count migrated engagement signals. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='content_stamps' AND column_name='migrated_from';` — 1 row.
- `2056_places_header_image_generated_id.sql` (new migration file) — Adds `places.header_image_generated_id UUID REFERENCES generated_visuals(id) ON DELETE SET NULL` + partial index. Written by the place-image generation pipeline (src/lib/visuals/service.ts) and admin place-images route. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='places' AND column_name='header_image_generated_id';` — 1 row.
- `2057_hidden_gems_add_a_gem_cols.sql` (new migration file) — Adds `hidden_gems.accessibility TEXT`, `hidden_gems.crowd_level TEXT`, `hidden_gems.source_confirmation TEXT`, `hidden_gems.visibility TEXT NOT NULL DEFAULT 'public'`. Required by the Add-a-Gem submission form (HiddenGemService.ts). **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='hidden_gems' AND column_name IN ('accessibility','crowd_level','source_confirmation','visibility');` — 4 rows.
- `2058_viewer_creator_fatigue_expires_at.sql` (new migration file) — Adds `viewer_creator_fatigue.expires_at TIMESTAMPTZ` + partial index. Required by the admin fatigue-stats dashboard (GET /api/admin/ranking-config/fatigue-stats) which queries `.gt("expires_at", now)` to count active suppressions. **Verify:** `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='viewer_creator_fatigue' AND column_name='expires_at';` — 1 row.

### Tables removed from SKIP_TABLES (now live in both check scripts)

The following tables existed in the live DB before or were created by this wave. Their entries have been removed from `SKIP_TABLES` in both `checkMissingLiveColumns.ts` and `checkWritePathColumns.ts`:

`portava_featured`, `place_image_reports`, `media_stamp_reactions`, `event_agenda_items`, `place_mismatch_reports`, `media_dedup_groups`, `media_dedup_memberships`, `place_coverage_buckets`, `post_bucket_ledger`, `content_stamps`, `media_events` (checkMissingLiveColumns only), `media_ranking_snapshots`, `place_living_cache`, `place_best_of`, `place_top_contributors`, `place_ai_summaries`, `place_cache_invalidation_queue`, `stamp_milestones`.

## 2026-08-10 — Live Pulse surface separation (0199)

- `0199_rank_events_live_pulse_surface.sql` — Widens `rank_events_surface_check` to add `'live_pulse'`, giving Live Pulse (`GET /api/pulse/live`) its own key space so its urgency-ordered serve rows stop stealing outcome attribution from genuine ranked `'pulse'` impressions of the same entity. Strictly additive over 0197's 11 values (none removed), so all existing rows revalidate and no current writer starts failing. DROP + ADD are wrapped in BEGIN/COMMIT because `ADD CONSTRAINT` revalidates every row — without the transaction a failed ADD after a committed DROP would leave `rank_events` with no surface constraint at all. **Pre-apply check:** live `rank_events` held only `pulse` (184,909), `compass` (12,738), `events` (5,200) — all inside the new list. **Applied 2026-08-10 via Supabase Management API.** **Verify:** `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='rank_events_surface_check';` — 12 values, includes `'live_pulse'`.
  - Constraint lineage: 0153 created it inline/unnamed (`pulse`,`discovery`,`events`), 0154 added `compass`, 0197 added search/nearby/story/event/trip/profile/explore, 0199 adds `live_pulse`.
  - Deliberately NOT included: `'living_page'` (written by `routes/rankEvents.ts`) and `'watch_feed'` (written by `routes/mediaFeed.ts`) are also outside the vocabulary and are likely being rejected in production today. Un-blocking them starts persisting currently-dropped signal — a product/data decision with its own corpus implications, so it belongs in its own migration.
  - Note: migrations `0197` and `0198` are not recorded in this file; this entry does not cover them.

## 2026-08-10 — BACKFILL of unrecorded live objects (0200) — **DO NOT APPLY**

- `0200_backfill_unrecorded_live_objects.sql` — **STATUS: BACKFILL, NOT PENDING. There is nothing to apply.** Every object it declares already exists in production and has for a long time. The file exists so a *clean rebuild from the migration chain* reproduces production; running it against current production is a no-op by construction (`CREATE OR REPLACE` with the exact live definition, plus `DROP`/`CREATE` of triggers already identical). Do not treat an "unapplied" status anywhere as work outstanding.
  - **Contents (4 functions + 2 triggers).** Functions, in this order because ordering is load-bearing: `is_accepted_trip_member` **first**, then `can_post_to_trip`, `can_see_post`, `can_see_postcard`. The latter three call the first, and with `check_function_bodies` on (the default) a `LANGUAGE sql` body is validated at `CREATE` time, so the reverse order fails a rebuild outright. Triggers: `trg_posts_updated` on `posts` and `trg_postcards_updated` on `passport_postcards`, both `BEFORE UPDATE ... EXECUTE FUNCTION set_updated_at()`.
  - **Why these.** A sweep of live objects against every `.sql` file in all five migration roots found 15 live triggers and 56 live non-extension functions, of which 2 triggers and 6 functions are created by no migration. `can_see_post`, `can_see_postcard` and `can_post_to_trip` are live RLS predicates confirmed from `pg_policies`; `is_accepted_trip_member` is named in no policy but is called by all three, so a rebuild without it breaks them.
  - **Trigger decision (assessed, not assumed).** Omitting the two `set_updated_at` triggers **is** materially different from production. `posts.updated_at` and `passport_postcards.updated_at` are `NOT NULL DEFAULT now()`, so without the triggers the column is set at INSERT and never advances on UPDATE. Multiple production update paths in `routes/posts.ts` do not set `updated_at` themselves (`post_status` transitions, `geotag_credit_awarded`, `canonical_place_id`, bucket classification, the location-privacy `update(patch)`), and `updated_at` is part of `POST_COLUMNS` so it is serialized to clients. Nothing would error — a rebuilt environment would just quietly report stale timestamps. Backfilled.
  - **Fidelity.** Bodies were read from live via `pg_get_functiondef()` and pasted verbatim, not retyped. `pnpm run check:backfill-0200` (`scripts/verify-backfill-0200.mjs`) re-reads live and asserts each definition appears **byte-for-byte** in the migration, and that the callee precedes its callers. Exit 0 = matches, 2 = could not run (no credentials — never a silent pass), 3 = drift. Verified 2026-08-10: all 4 functions + 2 triggers byte-identical.
  - **`SECURITY DEFINER` / `search_path` reproduced exactly, deliberately not "improved".** All four are `SECURITY DEFINER` and none pins a `search_path`. That is faithful to live. Adding a pinned `search_path` here would make the backfill diverge from production, which defeats its only purpose. Note this is **not** unique to these four — `can_see_trip`, `can_see_location`, `viewer_is_blocked`, `is_blocked`, `in_accepted_circle`, `shares_trip_with` and `auth_uid_is_event_host` are all live `SECURITY DEFINER` with no pinned `search_path`. Pinning them is a real hardening opportunity and a behavioural change to authorization functions; it belongs in its own reviewed migration, applied deliberately.
  - **NOT backfilled, on purpose (auditable inventory).** `increment_counter(text,text,uuid)` — guarded counter bump for `hidden_gems.save_count`/`visit_count`, pins `search_path=public`; skipped because nothing (no policy, view, constraint or function) references it, so a rebuilt schema is structurally complete without it, and its absence fails loudly rather than silently. `purge_old_ranking_debug_samples()` — retention job deleting `ranking_debug_samples` older than 7 days; skipped because nothing depends on it for correctness and its absence costs disk on a debug table rather than changing behaviour. Both remain genuine live-vs-migration drift and are candidates for a future migration; they are excluded on scope, not oversight.
## 2026-08-10 — post_media feed-size variant (0208)

- `0208_post_media_feed_variant.sql` — Adds **`post_media.feed_storage_path`** and **`post_media.feed_url`**, both `text`, both **NULLABLE with no default and no backfill**, each carrying a `COMMENT` stating what NULL means. **Applied 2026-08-10 via Supabase Management API.** **Verify:** `pnpm run check:media-objects` (now reconciles variants too — see below) and `pnpm run check:all`.
  - **The bug.** `PostcardTile.tsx` asked for `?width=500`, and that parameter never reached Storage. `appStorageUrlInfo()` (`lib/mediaUrl.ts:24,30-56`) matches on `url.pathname` only and documents "Query strings are ignored"; `/api/media/sign` runs every URL through it before signing, so the param was stripped before the signed URL existed. Since the buckets went private, the Postcard Wall has been fetching **full 2048px originals** and scaling them on-device.
  - **Fixed with a stored derivative, not by forwarding the param.** Generated at upload time following the proven 400px thumbnail pattern (`lib/mediaProcessing.ts:70,106-113`). A stored object does not depend on Supabase's image-transform feature being enabled, and it makes existence a fact the server can report rather than a guess.
  - **Size: `FEED_DIM = 1500`, justified.** The tile asks for ~500pt; phones in use are 2x or 3x DPR, so the densest common case needs 500 × 3 = **1500** physical px. 1024 (2x only) is visibly soft on every 3x device. 1500²/2048² ≈ 0.54 — roughly **46% fewer pixels**. **Quality deliberately held at 82**, the same value the original uses, so the saving has exactly one axis (dimension) and cannot be confused with a compression regression. The original is kept and remains what detail/fullscreen load.
  - **Derived from the PROCESSED buffer, never the raw upload.** `makeFeedVariant()` takes the already-processed image, so it inherits auto-orient and the full EXIF/GPS strip. Deriving from the raw bytes would have written capture coordinates into a *second* stored object — the exact defect this pipeline exists to remove. Asserted, not assumed: `mediaUploadHardening.test.ts` now checks the variant's own metadata is empty.
  - **⚠️ The write that mattered was in `postcards.ts`, not `posts.ts`.** The in-progress work only touched `POST /posts/media`. `post_media` — the table the Postcard Wall actually reads — is written by `POST /postcards/:id/media/:mediaId/complete`, which is where postcard media really lands. Without that, the columns would have stayed NULL forever and the feature would have been inert. Both paths now build the variant.
  - **NULL is the contract, and existing posts are why.** No backfill ran, so every pre-0208 row is NULL, along with every video and every failed derive. The API returns the URL when it exists and `null` when it does not; the client renders `feed_url ?? url`. The client must **never** append `.feed.jpg` to the original — for every pre-existing post that object does not exist and the request 404s. `?? null` in both projections is load-bearing: `undefined` is dropped by `JSON.stringify`, so the key would vanish rather than read as "no variant". Pinned by `src/test/feedVariantContract.test.ts` (5 tests, including the absent-column case).
  - **Fail-soft at every step.** Variant generation and upload are wrapped so a failure logs a warning and leaves `feed_url` NULL — which is exactly today's behaviour. Rejecting a completed upload because an *optimisation* could not be built would trade a working post for a faster one. The original image processing stays fail-**closed** as before: a corrupt image still rejects completion rather than skipping the GPS strip.
  - **Reads are probed, not hardcoded.** `feedVariantCol()` (`lib/postMediaOverlay.ts`) mirrors the existing `stampOverlayCol()` precedent and appends `feed_url` to the select only when the column exists. This is not ceremony: two of the four feed reads in `routes/posts.ts` wrap their select in a fail-**open** `catch`, so selecting a non-existent column would not error loudly — it would serve every post with an empty media array and look like "those posts have no media". The post-detail read is unwrapped and would 500.
  - **Write path degrades too.** The `complete` handler retries without the feed columns on `PGRST204`, mirroring the 0129 `stamp_overlay` precedent. Ordered **before** the overlay branch because PostgREST reports only the first unknown column, so a row missing both would otherwise loop on the overlay message.
  - **Deletion cleans up the derivative.** `DELETE /postcards/:id/media/:mediaId` now removes `<path>.feed.jpg` alongside the original. Left behind it would be an ORPHAN OBJECT in `check:media-objects`' terms — wasted storage, and content believed deleted that is still fetchable.
  - **`check:media-objects` extended in the same change.** It now (a) reports a row whose `feed_storage_path` object is **missing** as DANGLING — advertising a variant you do not have is the same user-visible broken image as a missing original — and (b) excludes variant objects from the orphan count, which would otherwise have turned a real signal into permanent noise proportional to how well the feature works. Column presence is probed via `information_schema` so the script still runs against a project without 0208.
  - **BACKFILL: wanted, but NOT run and not scheduled here.** Existing rows keep serving originals, which is current behaviour, so nothing regresses without one — the wall just stays slow for historical content. Doing it properly means re-downloading each original, re-deriving, uploading, and writing both columns, with its own rate limiting, resumability and per-row failure accounting. That is its own job, not a line in a schema migration. **Recommended as a follow-up.** → **Built 2026-08-10** as `src/scripts/backfillFeedVariants.ts` (`pnpm run backfill:feed-variants`); see the section below. **Still not run against production.**

## 2026-08-10 — Feed-variant backfill job (`backfill:feed-variants`) — NOT a migration, NOT run

- `artifacts/api-server/src/scripts/backfillFeedVariants.ts` — populates `post_media.feed_url` / `feed_storage_path` for rows predating 0208. **Built and tested; deliberately NOT executed against production, and NOT wired into `check:all`** — it mutates Storage and the database, and a job a gate runs on every build is a job that will eventually run when nobody meant it to.
  - **Dry-run count against live, 2026-08-10: 2 rows.** `post_media` holds **2** rows total — both ready images, both `feed_url IS NULL`, 0 already done. Small because 0206 deleted 14 polluted rows and 0207's cascade removed the rest. The dry run built both variants in memory successfully (`processed: 2, failed: 0`) and wrote nothing.
  - **Dry-run by default.** `--apply` is the only way to write; `parseArgs` is a pure function and the default is pinned by test. Also `--limit` (default 100), `--rate-ms` (default 250, on by default rather than opt-in), `--state`, `--reset`, and a read-only `--audit-exif`.
  - **Idempotent and resumable.** The row filter is `feed_url IS NULL`, so completed rows stop matching and a re-run converges with or without a checkpoint — the checkpoint is an optimisation, not the correctness mechanism. Failed ids are tracked *separately* from done ids so a resume retries them instead of treating them as finished.
  - **Write order is deliberate:** Storage object first, row last. Dying in between leaves an orphaned object that a re-run reclaims; the reverse would leave a row advertising an object that does not exist — the DANGLING state `check:media-objects` exists to catch.
  - **Failure accounting: a partial success is a failure.** Per-row failures are counted, listed (first 20, with the full count stated), and force exit 1. A run that fails 400 of 500 does not exit 0. Missing credentials exit 2, never a silent pass. Pinned by test.
  - **⚠️ EXIF — the variant is clean, the ORIGINAL may not be.** The variant is built with `makeFeedVariant()`, which re-encodes through sharp, so it is EXIF/GPS-clean regardless of what the source carried. That is a property of the re-encode, not of the input. This script reads whatever is in the bucket and **cannot** assume the stored original was ever stripped. `--audit-exif` was run against live to answer it with evidence rather than assumption: **1 of the 2 stored originals still carries EXIF** — `db1bc238…` on post `62252a3d…`, **3060 × 4080**, a 1081-byte block naming `samsung / Galaxy A16 5G`, captured `2026:07:17 20:44:43`. **No GPS IFD (0x8825) is present**, so this is not the severe case, but a 4080px stored original is proof that `processImage()` never touched it — the old cap was 2048, so anything that ran through the pipeline could not be that size. Re-stripping pre-strip originals is a **separate job with its own review**; it is not in scope here and a clean backfill must not be read as evidence that stored originals are clean.
    - Incidentally this is direct corroboration for the 0208/ceiling argument: a real user's phone uploaded a **4080px** long edge, which clears 3840 and fits under 4096.
  - **`components/PostcardTile.tsx` is currently dormant.** It and `PostcardWall` are referenced only by a re-export in `domainCards.tsx` and are not mounted anywhere. The wall users actually see is the local `PostcardTile` in `PostcardsTab.tsx`. Both were updated; only the second changes what ships today.

## 2026-08-10 — Delete the 21 seed_script posts on 92602b6c (0207) — DATA, not schema

- `0207_delete_21_seed_posts_on_92602b6c.sql` — Deletes the **21 UUIDv5 `source='seed_script'` posts** on `92602b6c…` (anroletrading@gmail.com) by **exact post id**, behind a `DO` guard that re-confirms UUIDv5 + `source` + owner per post and aborts the whole delete naming the offender if any one has moved. **Applied 2026-08-10 via Supabase Management API.**
  - **Why deleting the posts and not just clearing `media_urls`.** 0206 removed the 14 polluted `post_media` rows, which was correct and complete *for that table*, but it could not fix the rendering: clients read `posts.media_urls` (`POST_COLUMNS`, `routes/posts.ts:223`), and **7 of the 21 posts had no `post_media` row at all**. Owner approved removing the posts outright over the narrower `UPDATE posts SET media_urls='{}'`.
  - **Verified live, by id, not by predicate** (a predicate would also pass if `source` had been edited rather than the rows removed): all 21 ids absent from `posts`; `posts_likes` 0, `post_saves` 0, `posts_comments` 0, `passport_postcards` 0, `post_reactions` 0 for those ids. Whole-table check: `source='seed_script'` is now **0** across every account, `posts` total 17.
  - **Backed up BEFORE deleting** — `recovery-backups/2026-08-10-seed-post-21-cascade/`: `backup_posts.json` (21 full rows), `backup_cascade_children.json` (**501** rows across 5 tables), `will_orphan_not_deleted.json`, `MANIFEST.md` with the pre-measurement and restore order. The 2026-08-09 artifact is untouched.
  - **Cascade measured before the delete, not inferred after.** 17 FK children of `posts`: 15 `CASCADE`, 2 `SET NULL`, 0 `RESTRICT`. Non-zero: `posts_likes` 252, `post_saves` 122, `posts_comments` 103, `passport_postcards` 21, `post_reactions` 3 = **501**, all in the backup. The previous run of this operation took 7 rows nobody had counted; these were counted first.
  - **⚠️ Silently orphaned — no FK, so nothing cascaded and nothing warned.** `rank_events.item_id` **18,404** (deliberately untouched — `docs/algorithm/rank-events-signal-gaps.md`), `content_stamps.entity_id` 252, `compass_recommendation_scores.item_id` 99, `trip_plan_items.source_id` 1 → **18,756** at backup time. Recorded, not deleted. `reviews` was checked and *cannot* reference posts (its `review_entity_type` enum is trip/rent_buddy_booking/place). `trip_plan_items` row `68c2a847` was already a mis-typed reference (`source_type='place'` with a `source_id` that exists in `posts`); this delete makes it dangle.
  - **CORRECTION — the orphan set is NOT growing. An earlier revision of this entry said it was; that was wrong.** It claimed `content_stamps` rows pointing at the 21 dead ids had gone 252 → **254**, with "two stamps minted after the snapshot". The 254 was a **measurement artifact of the query that produced it**: it counted `WHERE entity_id IN (…)` across *all* entity types, while the backup's 252 counted `entity_type='post'` only. Re-measured with the filter aligned: **252 post rows, unchanged**, plus **2 rows with `entity_type='media'`** that happen to carry a post id. Both `media` rows were created **2026-07-20 and 2026-07-27**, i.e. *before* the 2026-08-10 delete, not after it. Nothing was minted post-delete. **18,756 is a fixed number, not a floor.**
    - **Provenance settles it.** All 252 post orphans carry `migrated_from='posts_likes'` — every one came from the one-off `2049_content_stamps` backfill, none from an organic write. The 2 `media` rows carry `migrated_from='post_reactions'` and resolve to nothing (`in_posts=false`, `in_post_media=false`): they are mis-typed rows from that same backfill, the identical class as the `trip_plan_items` `68c2a847` case already noted above. Rows carrying a `migrated_from` marker stop entirely after 2026-07-28; the newest `content_stamps` row of *any* kind is 2026-08-04, six days before the delete.
    - **And the live path could not have done it anyway.** `POST /api/stamps` routes `entity_type='post'` through `verifyPostStampAccess()` (`routes/contentStamps.ts:53-68`), which selects the post with `.eq("status","active")` and returns `not_found` when it is absent. A stamp on a deleted post is rejected before any insert. The genuine validation gap is elsewhere and is deliberate: the five public/canonical types (`place`, `guide`, `hotel`, `restaurant`, `destination`) skip existence checking with an explicit comment at `contentStamps.ts:728-731`.
    - **Lesson worth keeping:** a count compared against a recorded figure must reproduce that figure's *predicate*, not just its table. Dropping one `WHERE` clause manufactured a trend that did not exist, and "it grew by 2" is exactly the kind of small, plausible number that gets believed without re-derivation.

## 2026-08-10 — Delete seed pollution from two real accounts (0206) — DATA, not schema

- `0206_delete_seed_pollution_on_real_accounts.sql` — Deletes **14 `post_media` rows** and **4 orphaned `content_stamps`**, all by **exact row id**, each re-confirmed live immediately before running. **Applied 2026-08-10 via Supabase Management API.** **Verify:** `pnpm run check:media-objects` — now passes ("every post_media row has its Storage object"); it previously reported 114 dangling. `recovery-backups/` untouched.
  - **⚠️ Account attribution corrected.** The two sets are on **different** accounts, verified not assumed: the 14 `post_media` rows belong to **`92602b6c…` (anroletrading@gmail.com)**, the 4 `content_stamps` to **`5f123260…` (highrollsmoke@gmail.com)**. `post_media` had 16 rows with exactly **one** distinct owner (`92602b6c`) and **zero** rows owned by `5f123260`. The census identifies the owner only by attributes — "UUIDv4, @gmail.com, last signed in 2026-08-07" — and **both** accounts signed in on 2026-08-07, which is how they came to be conflated.
  - **Why no predicate.** `source='seed_script'` is unsafe here: account `92602b6c` holds 21 such posts of which only 14 carried the polluted media. Exact ids only, plus a `DO` guard that re-checks every audited property (date, generated-post uuid version, storage object absent, owner) and `RAISE`s rather than deleting if any row has changed since the audit.
  - **Set (a), 14 `post_media`:** all created 2026-07-17, all on UUIDv5 `seed_script` posts, all with storage object absent, all on active/public posts. The same account's other **2** rows were deliberately left: UUIDv4, `source='api_server'`, objects present — genuine uploads. Result: `post_media` 16 → 2, dangling 14 → **0**.
  - **Set (b), 4 `content_stamps`:** `63dee836`, `f4f764cd`, `131156b1`, `acca9763` — orphans from the earlier seed-post cascade, surviving only because `content_stamps` has no FK to `posts`. All four re-confirmed owned by `5f123260`, `entity_type='post'`, target post absent; all four appear verbatim in `backup_engagement.json`. Result: orphaned post-stamps for that user 4 → **0**, with the 3 genuine stamps (pointing at live `portava_editorial`/`api_server` posts) preserved.
  - **⚠️ SUPERSEDED by 0207 — the broken images ARE gone now.** The paragraph below was accurate when written and is kept as history; the remedy it names as out of scope was subsequently approved and applied as **0207**, which deleted the 21 posts outright. Live now holds **0** `seed_script` posts on `92602b6c`. Read the 0207 section below for the current state.
  - **⚠️ The broken images are NOT gone, and the real count is 21, not 14.** Rendering is driven by `posts.media_urls`, a separate array column serialized to clients via `POST_COLUMNS` (`routes/posts.ts:223`), not by `post_media`. Measured after the delete on `92602b6c`: **21** `media_urls` entries on v5 `seed_script` posts, **all 21 pointing at objects that do not exist**; the single v4 `api_server` entry resolves correctly. The 14 `post_media` rows were only part of it — the other 7 seed_script posts advertise media through `media_urls` with no `post_media` row at all. Fixing the rendering requires `UPDATE posts SET media_urls='{}'` on those 21 posts, which are explicitly out of scope, so it was **not** done. Smallest sufficient fix is that UPDATE; the alternative is deleting the 21 seeded posts outright (the census's original recommendation), which also removes their text.
  - **Now unblocked:** `docs/admin/moderation-coverage.md` says `check:media-objects` is "not wired into `run-all-checks.sh`… wire it once the seeded rows are cleaned up." It passes now, so that wiring is available — not done here, as it is a separate decision about gate composition. **Done 2026-08-10** (after 0207 took dangling to 0): wired as a `run_check` in `scripts/run-all-checks.sh` with nothing suppressed.

## 2026-08-10 — Drop the superseded enforce_is_official_service_role (0205)

- `0205_drop_enforce_is_official_service_role.sql` — `DROP FUNCTION public.enforce_is_official_service_role()`. **Applied 2026-08-10 via Supabase Management API.** **Verify:** `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='enforce_is_official_service_role';` — 0 rows.
  - **Dropped rather than pinned.** It was the last unpinned SECURITY DEFINER function after 0201 and 0204. Pinning it would have hardened something nothing calls; removing it is the better cleanup. Superseded by 2079, whose `enforce_is_official_privileged()` took over `enforce_is_official_trigger` because the old function (a) tested `current_setting('role')` alone and so rejected legitimate direct-postgres administration while claiming only the service role may act, and (b) guarded `FALSE→TRUE` only, letting a badge holder irreversibly clear their own badge.
  - **Confirmed unbound against live immediately before dropping** — not inferred from 2079's prose: 0 triggers, 0 event triggers, 0 other function bodies, 0 RLS policies, 0 column defaults, 0 `pg_depend` entries (`deptype <> 'n'`). Repo side: no `.ts`/`.tsx`/`.js` file calls it; the only references are prose in a test header, 2079's header and 0201's inventory.
  - **Guarded drop.** The migration is not a bare `DROP ... IF EXISTS`. It first runs a `DO` block that re-counts bound triggers and `RAISE`s if any exist, so a drop that races a new binding fails loudly instead of removing a live guard.
  - **Post-drop verification:** function gone (0 rows), and `enforce_is_official_trigger` still present on `public.profiles` executing `enforce_is_official_privileged`, `tgenabled='O'`.
  - **2079's ROLLBACK note corrected in the same change.** It instructed re-pointing the trigger at the now-dropped function, which would fail with "function does not exist". It now says to recreate the function first from `supabase/migrations/0106_profiles_is_official.sql` (lines 14–26), and warns that doing so reintroduces both defects.
  - **Final posture:** live SECURITY DEFINER functions in `public`, excluding PostGIS-owned: **44 pinned, 0 unpinned.**

## 2026-08-10 — Pin search_path on the SECURITY DEFINER functions that WRITE (0204)

- `0204_pin_search_path_writer_functions.sql` — Adds `SET search_path TO 'public', 'pg_catalog'` to **6** SECURITY DEFINER functions that write, via `ALTER FUNCTION`. **Applied 2026-08-10 via Supabase Management API.** **Verify:** `pnpm run check:write-path-hazard` (exit 0), and `pg_proc.proconfig` for the six.
  - **Functions pinned (6):** `add_owner_as_member`, `handle_new_user`, `increment_distribution_stats`, `increment_hashtag_usage_count`, `upsert_hashtag_usage_and_increment`, `purge_old_ranking_debug_samples`.
  - **Counts:** live SECURITY DEFINER (non-extension, excluding 3 PostGIS `st_estimatedextent`) — before: 38 pinned / 7 unpinned; after: **44 pinned / 1 unpinned**. The remaining one is `enforce_is_official_service_role`, dropped by 0205.
  - **Why worse than the read side.** 0201 pinned the authorization predicates, where a shadowed table *misinforms a decision*. These six **write**: a shadowed target puts the row somewhere the caller controls, or deletes from a table that is not the one the author meant, while executing with the definer's rights.
  - **Demonstrated on real write paths.** `scripts/verify-write-path-hazard.mjs` shadows the table each function writes to, sets `search_path` to prefer it, invokes the function, and looks in the shadow. Before 0204, **all five probed writers reported `HAZARD OPEN`**. The sharpest: a genuine `INSERT INTO public.trips` fired `trg_trip_owner_member` and the membership row recording the trip's **owner** landed in the attacker's schema instead of `public.trip_members` — the owner would not be a member of their own trip, with no error raised. After 0204 the identical probe reports `HAZARD CLOSED` for all five.
  - **Same-code red/green.** The script has a `--prove-red` mode that `RESET`s each function's `search_path` **inside the probe's own always-aborted transaction** (DDL is transactional, so the un-pin rolls back with everything else; production is never left unpinned, not even briefly). Run with it: all five `HAZARD OPEN`, exit 3. Run without: all five `HAZARD CLOSED`, exit 0. Re-verified after that production is still pinned. This exists so red and green come from *identical* probe code rather than from a historical run of an earlier version.
  - **Probe coverage, per function.** Five are demonstrated. **`handle_new_user` is not** — and not for the `auth.uid()` reason that limited 0201. It is a trigger function **bound to no trigger at all**: `auth.users` carries zero non-internal triggers, so there is no live write path to demonstrate and manufacturing one against the auth schema is not worth the blast radius. It is pinned on the mechanism the other five demonstrate. Do not read the probe's green run as per-function proof for it. (That it is unbound is itself worth knowing — profile creation is done by the application today. It is pinned rather than dropped because nothing supersedes it and it may be intended to be re-bound; if so, it is already safe.)
  - **Behaviour-neutrality checked per function.** All six reference only public tables (`trip_members`, `profiles`, `content_distribution_stats`, `hashtags`, `hashtag_usage`, `ranking_debug_samples` — each confirmed in `public`) plus `pg_catalog` builtins. Mechanically checked for and none found: calls into the `extensions` schema (`pgcrypto`/`uuid-ossp`/`pg_stat_statements` live there), references to `auth`/`storage`/`vault`/`realtime`/`graphql`, and temp tables. Assigned enums (`member_role`, `underexposure_status_enum`) are in `public`.
  - **Knock-on, caught rather than absorbed.** 0203's verifier asserted `purge_old_ranking_debug_samples` had **no** `proconfig`. Pinning it made that assertion fail (exit 3) — which is precisely why the empty expectation was asserted instead of skipped. The entry was **updated, not deleted**, to `search_path=public, pg_catalog` with `from: 0203+0204`.
  - **Probe robustness note.** The `upsert_hashtag_usage_and_increment` probe initially reported `UNEVALUATED` post-pin: once resolving to `public`, the real table's FKs (`hashtag_id → hashtags`, `author_id → profiles`) rejected synthetic ids that the FK-less shadow had accepted. Fixed by seeding a real `hashtags` row and using a real `profiles` id inside the same aborted transaction, so the probe is evaluable in both states. `UNEVALUATED` is treated as failure, never as a pass.

## 2026-08-10 — BACKFILL of increment_counter and purge_old_ranking_debug_samples (0203) — **DO NOT APPLY**

- `0203_backfill_counter_and_purge_functions.sql` — **STATUS: BACKFILL, NOT PENDING. Nothing to apply.** Both functions already exist live; the file exists so a clean rebuild reproduces production. Same contract and same discipline as 0200. **Verify:** `pnpm run check:backfill-0200` — now covers 6 functions and 2 triggers across both backfill migrations.
  - **Closes the last known migration-vs-live function drift.** These were the two 0200 deliberately inventoried and skipped, on the grounds that neither is a rebuild-correctness dependency (nothing references either, so a rebuilt schema is structurally complete without them). That reasoning still holds — they are captured now for completeness, not because it changed.
  - **⚠️ Known defect reproduced verbatim, on purpose.** `purge_old_ranking_debug_samples()` is `SECURITY DEFINER` with **no pinned `search_path`** and performs a `DELETE`. That is exactly the hazard 0201 closed for the authorization functions: a caller who can create a schema could shadow `ranking_debug_samples` and misdirect the delete while the function runs with the definer's privileges. It is reproduced **unpinned** because a backfill's only contract is "identical to live" — hardening it inside one would make the file diverge from production and defeat its purpose. **The fix belongs in its own `ALTER FUNCTION` migration**, exactly as 0201 did. 0201 already inventoried this function as a recommended follow-up; 0203 does not close it.
  - **`increment_counter` is correct as it stands** and needed no change: it pins `SET search_path TO 'public'`, hard-codes an allow-list of one table (`hidden_gems`) and two columns (`save_count`, `visit_count`) and `RAISE`s otherwise, quotes identifiers with `%I`, and binds the id with `USING`.
  - **Verifier extended.** `scripts/verify-backfill-0200.mjs` now checks both backfills as one corpus and carries a **per-function expected `proconfig`** rather than one global constant — `search_path=public, pg_catalog` for the four 0200 functions, `search_path=public` for `increment_counter`, and deliberately `""` (none) for `purge_old_ranking_debug_samples`. The empty case is asserted, not skipped: a function that silently *gains* a setting is drift in the other direction. Proven non-vacuous by a negative control — flipping the expected value to a wrong one made it exit 3 with `expected proconfig 'search_path=public', live is '(none)'`. The script keeps its filename and `check:backfill-0200` entry point despite covering two migrations; splitting it would duplicate every line.

## 2026-08-10 — Admit living_page and watch_feed as rank_events surfaces (0202)

- `0202_rank_events_living_page_watch_feed_surfaces.sql` — Widens `rank_events_surface_check` from 12 to **14** values, adding `'living_page'` and `'watch_feed'`. **Applied 2026-08-10 via Supabase Management API.** **Verify behaviourally, not by reading the CHECK:** `pnpm run check:rank-events-surfaces` — requires exit 0 with `GATE live_pulse: PERMITTED`, `GATE living_page: PERMITTED` and `GATE watch_feed: PERMITTED`.
  - **Why.** Both values were *already being written by production code and already being rejected*, silently: `living_page` by `routes/rankEvents.ts:66` (fire-and-forget, so the rejection surfaced only in a warn log) and `watch_feed` by `routes/mediaFeed.ts` at six call sites. The gate had been reporting this on every run as a standing FINDING, and the live corpus confirmed it — `rank_events` held only `pulse`/`compass`/`events`. Every Living Page and Watch Feed impression the app ever attempted was dropped. 0199 deliberately deferred this as a product decision; that decision is now taken: recording the signal beats continuing to lose it.
  - **Does not rewrite 0199.** 0199 is applied and released; its history stands. The chain reads 0197 (11 values) → 0199 (+`live_pulse`, 12) → 0202 (+`living_page`, +`watch_feed`, 14). Each step additive, each legible alone.
  - **Pre-apply check:** live `rank_events` held only `pulse` (185,293), `compass` (12,748), `events` (5,200) — all inside the new list, so the revalidating `ADD` could not fail. Wrapped in `BEGIN`/`COMMIT` for the same reason as 0199: a failed `ADD` after a committed `DROP` would leave the table with no surface constraint at all.
  - **Gate and tests updated in the same change.** `REQUIRED_SURFACES` in `checkRankEventsSurfaces.ts` now lists all three surfaces, so the probe attempts a real INSERT per surface and prints one GATE line each; `WRITTEN_SURFACES` gains `watch_feed`. `run_gate` in `scripts/run-all-checks.sh` previously hardcoded `grep -qxF 'GATE live_pulse: PERMITTED'` — it now iterates a `GATE_REQUIRED_SURFACES` array and names exactly which surfaces are missing a verdict, so adding a surface can no longer leave the gate silently checking less than it believes.
  - **Test-model correction.** `livePulseImpressions.test.ts` modelled `living_page`/`watch_feed` as *rejected* — asserting a rejection the database no longer performs is the same class of lie as asserting a permission it does not grant, just inverted. Those two moved from the negative set to the positive set, and the negatives are now near-miss spellings (`pulse_live`, `livingpage`, `watchfeed`, `livepulse`, `Live_Pulse`) that no migration will ever grant. One test that had substituted `'discovery'` for `watch_feed` "to stay inside the vocabulary" now uses the real value, which also updated its `by_surface` expectation (counts unchanged, key only).

## 2026-08-10 — Pin search_path on SECURITY DEFINER authorization functions (0201)

- `0201_pin_search_path_authz_functions.sql` — Adds `SET search_path TO 'public', 'pg_catalog'` to **16** SECURITY DEFINER authorization functions via `ALTER FUNCTION` (no body rewrite, so migration 0200's byte-exact bodies are not reopened). **Applied 2026-08-10 via Supabase Management API.** **Verify:** `SELECT proname, array_to_string(proconfig,',') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND p.proconfig IS NULL;` — 7 rows remain (all non-authorization, inventoried below).
  - **Functions pinned (16):** `is_accepted_trip_member`, `can_post_to_trip`, `can_see_post`, `can_see_postcard`, `can_see_trip`, `can_see_location`, `viewer_is_blocked`, `is_blocked`, `in_accepted_circle`, `shares_trip_with`, `auth_uid_is_event_host`, `auth_uid_has_event_role`, `auth_uid_has_event_rsvp`, `auth_uid_is_event_cohost`, `user_is_event_participant`, `event_is_in_state`.
  - **Counts:** live SECURITY DEFINER (non-extension) = 45. Before: 22 pinned / **23 unpinned**. After: 38 pinned / **7 unpinned**. Note the starting figure was 23, not the 11 originally believed — the extra 12 were found by sweeping live rather than trusting the list, and 5 of them (the event-permission family) were authorization functions guarding more tables than one that was on the original list.
  - **The hazard was demonstrated, not asserted.** `pnpm run check:search-path-hazard` (`scripts/verify-search-path-hazard.mjs`) builds the actual attack: creates a schema, adds a **shadowing table** holding a row that flips the answer, sets `search_path` to prefer it, calls the function, and always aborts so nothing persists. Run against live **before** 0201 it reported `HAZARD OPEN` for all four probed functions — `is_blocked`, `in_accepted_circle`, `can_see_post`, `can_see_trip` — i.e. the functions really did read the caller's table while executing as the definer. `can_see_post` and `can_see_trip` are live RLS predicates, so that is a read-authorization bypass. After 0201 the identical probe reports `HAZARD CLOSED` for all four. A catalog read of `proconfig` would have proven none of this.
  - **Probe coverage, stated honestly.** Only functions with a branch reachable without `auth.uid()` can be probed this way; the Management API has no JWT, so `user_id = auth.uid()` is unsatisfiable regardless of which table the name resolves to and such a probe would be green for the wrong reason. Four functions are genuinely red→green; the other twelve are pinned on the strength of the identical mechanism, not a per-function differential. Do not read a green run as per-function proof for those twelve.
  - **Behaviour-neutrality checked per function, not in bulk.** Every body resolves only against `public` (application tables plus the `member_role` / `event_role_type` / `event_rsvp_status` / `event_state` enums, all confirmed in `public`) and `pg_catalog` builtins. `auth.uid()` is schema-qualified everywhere, so the pin does not touch it. No body uses a temp table or an object in the `extensions` schema (`pgcrypto`, `uuid-ossp`, `pg_stat_statements` live there); PostGIS and unaccent are installed in `public`, so even those would resolve under the pin.
  - **Precedent, not a new pattern:** `enforce_is_official_privileged`, `enforce_profile_role_privileged` and `admin_set_profile_role` already used `SET search_path TO 'public', 'pg_catalog'`.
  - **Effect on `check:backfill-0200` — decided deliberately.** Pinning changes `pg_get_functiondef()` output, so the 0200 verifier began reporting DRIFT on all four of its functions (bodies identical; only the `SET` line differed). **0200 was NOT rewritten.** It is already committed and pushed, and the chain is correct as it stands — a rebuild replays 0200 (bodies) then 0201 (pin) and lands on exactly the live state. Rewriting a released migration to reflect a later one would break chain immutability and make 0200 describe a state that never existed at its point in the sequence. Instead the verifier now strips the `SET search_path` line before comparing, so 0200 is held to what it owns (the bodies), **and** asserts positively that the expected `proconfig` is present live — the coverage is reattributed to 0201, not dropped. `SECURITY DEFINER`, volatility, language, arguments and body text are still compared byte-for-byte.
  - **NOT pinned — the remaining 7, inventoried.** `add_owner_as_member` and `handle_new_user` (both SECURITY DEFINER triggers that **write** — to `trip_members` and `profiles` respectively; a shadowed target would misdirect the write, so these are the **recommended next** to pin), `increment_distribution_stats`, `increment_hashtag_usage_count`, `upsert_hashtag_usage_and_increment`, `purge_old_ranking_debug_samples`, and `enforce_is_official_service_role` (superseded by 2079, bound to no trigger — dead code; dropping it is the better cleanup). Excluded to keep 0201 to a single reviewable claim: authorization predicates resolve against `public`, always.

- **Correction to `2079`'s "DRIFT NOTE" (prose only, nothing applied changed).** 2079 claimed `profiles.is_official`, `enforce_is_official_trigger` and `enforce_is_official_service_role()` "appear in **no migration file**" and called it real drift. That is wrong: `supabase/migrations/0106_profiles_is_official.sql` creates the function (line 14), the trigger (lines 28–30) and `idx_profiles_is_official`. 2079's follow-on "correction" of 2078's `(migration 0106)` citation is wrong for the same reason — 2078 cited the right number in a different directory; two unrelated files share the `0106` prefix across roots. Corrected in the 2079 header and in `artifacts/api-server/docs/migrations.md`. **Lesson worth keeping:** a "tree-wide search" that covers only `artifacts/api-server/src/migrations` manufactures drift that does not exist. There are five migration roots.

## 2026-08-11 — Schema drift reconcile: `post_event_links`, 6 missing indexes, and 2070's RLS enable (hand-applied, no new migration file)

- **Applied 2026-08-11 to production Supabase, project `ajrurzioarfkagpuxfnb`**, by hand in the SQL editor as a single `BEGIN … COMMIT` transaction. **No new migration file was created**, deliberately: this closes the gap between three already-committed migrations and live, so the record of the apply is this entry, per the convention that applying is recorded here rather than by adding a file to `src/migrations/`. The exact SQL is kept as a one-off apply record at `_incoming/prod-drift-apply.sql` with its verification query at `_incoming/prod-drift-verify.sql`; `_incoming/` is gitignored (`.gitignore:87`), so neither is a migration and neither is in version control. **If you need the SQL later, it is in this entry, not in the repo.**
- **Nine objects applied, all `IF NOT EXISTS`.** These are exactly the objects `audit:schema` reported missing for these three files:

| File | Objects applied |
|---|---|
| `20260731_post_event_links.sql` | table `post_event_links`; `idx_post_event_links_post_id`; `idx_post_event_links_event_id` |
| `0186_geo_indexes.sql` | `user_location_state_geo_idx`; `events_geo_idx`; `posts_geo_idx`; `hidden_gems_geo_idx`; `hidden_gems_approx_geo_idx` |
| `2044_hidden_gems_canonical_place_id.sql` | `hidden_gems_canonical_place_idx` |

  All three files are **now applied**. Their `ADD COLUMN IF NOT EXISTS` statements were **deliberately omitted** from the applied block — 0186's six geo columns were verified present live, and `hidden_gems.canonical_place_id` was already live (the audit reported only 2044's index, never its column). Omitting proven no-ops kept the write surface to exactly the missing objects. Consequence worth knowing: a column that had turned out to be absent would have failed its `CREATE INDEX` and rolled the whole transaction back, which is the intended failure mode.
- **2070's RLS enable for `post_event_links` was applied BY HAND in the same transaction** — `ALTER TABLE public.post_event_links ENABLE ROW LEVEL SECURITY`, unconditional, no policies (deny-all; `lib/eventPostsDiscovery.ts` reads the table through the service-role client, which bypasses RLS). **This is the part that would not have happened on its own.** `2070_rls_hardening.sql:89-94` wraps the enable in `IF to_regclass('public.post_event_links') IS NOT NULL`; 2070 had already run at a time when the table did not exist, so that branch no-opped, and a one-shot migration never re-runs. Creating the table without the enable would have left it live with RLS off — readable and writable by anyone holding the anon key the mobile app ships. The create and the enable are in one transaction for exactly that reason.
- **Plain `CREATE INDEX`, not `CONCURRENTLY`.** `CONCURRENTLY` cannot run inside a transaction, and at production row counts (104 / 17 / 6 / 4 across the four indexed tables) atomicity is worth far more than lock duration. This is a deliberate departure from the advice in `0186_geo_indexes.sql:46-49`, which recommends `CONCURRENTLY` and notes the Supabase editor runs statements un-wrapped — correct for large tables, wrong at this scale.
- **Verification, post-`COMMIT`, 2026-08-11, project `ajrurzioarfkagpuxfnb`:**
  - Object-presence query: **ten rows, `present = true` on every one** — the table (`relkind` `r`), all eight indexes (`relkind` `i`), and `post_event_links.relrowsecurity`.
  - **`post_event_links.relrowsecurity = true`.** This is the check that mattered. `false` would have meant the table was live without RLS.
  - `pnpm run audit:schema` — **exit 0**, **4021 claimed objects, no missing objects** (`✔ Live schema contains every object claimed by the migrations.`). Before the apply it exited 1 with 9 missing across the three files above.
  - Re-verify at any time:

        SELECT to_regclass('public.post_event_links') IS NOT NULL AS tbl,
               (SELECT relrowsecurity FROM pg_class
                 WHERE oid = to_regclass('public.post_event_links')) AS rls;
        -- expect: t, t

        SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
          AND indexname IN ('idx_post_event_links_post_id','idx_post_event_links_event_id',
            'user_location_state_geo_idx','events_geo_idx','posts_geo_idx',
            'hidden_gems_geo_idx','hidden_gems_approx_geo_idx','hidden_gems_canonical_place_idx')
          ORDER BY 1;
        -- expect: 8 rows

- **Why `audit:schema` reads 0 and not 1 afterwards.** `auditMigrationsVsLive.ts:743` suppresses an `rls:` claim whose relation is absent ("declared for a table nobody created" is not drift), so `rls:post_event_links` was **not** among the 9 reported — it becomes a reported gap the instant the table exists without RLS. Creating the table promotes that claim from suppressed to live-checked. The count went 9 → 0 *because* the enable was included; it would have gone 9 → 1 had it been omitted. The audit would have caught it, but only after the table had already sat unprotected.
- **Three declared RLS policies were NOT applied and remain deliberately unapplied** — `media_assets_public_select`, `media_attachments_public_select` (`20260811_media_rls.sql`) and `users_view_highlight_replies` (`0026_highlights.sql` / `2033_rls_hardening.sql`). They are allowlisted at `auditMigrationsVsLive.ts:221-236` with the reasoning written out in full there; all three are pure widenings or superseded declarations, and their absence is the restrictive direction. Of the twelve objects the 2026-08-10 production audit found declared-but-absent (`docs/schema-reconciliation-2026-08-08.md` §2), **nine are now applied and three are deliberately not**.
- **Provenance, stated plainly given this file's own header warning.** The apply and the verification were executed by the operator in the Supabase SQL editor and reported back; this session composed the SQL, checked its structure offline, and recorded the outcome. Nothing here was observed by the session that wrote it. The two queries above are the way to re-establish it independently — do that before relying on this row.

---

## 2026-09-15 — The three CI ledger orphans: files restored, and the checksum's meaning pinned down (2311 / 2320 / 2325)

**Nothing was applied to any database by this entry.** It records a repository
repair and a verification, both performed against `portava-ci`
(`hwokxgbmezheskbzskfr`) read-only. Production (`ajrurzioarfkagpuxfnb`) was not
touched and is not described here.

### What was wrong

`public.schema_migration_ledger` on `portava-ci` carried three rows whose
migration FILE existed on no merged branch — `check:migration-ledger` finding
#2, *"ledger rows with no file on disk"*. Each row is a real apply made by hand
on 2026-09-07 to unblock an open PR. **The rows were not deleted**, and deleting
them was never the remedy: a row records an apply that really happened, so
removing it would make the ledger assert that a migration which DID run never
ran — an accurate record of an awkward act replaced by an inaccurate record of
no act. The file was the thing missing, so the file is what was restored.

### The three, and the verification

Files restored from their source branches, then hashed locally with `sha256sum`
and compared against the `checksum` column read back from the live ledger:

| file | sha256 (file on disk) | ledger `checksum` | `applied_by` |
| --- | --- | --- | --- |
| `2311_intel_claim_reviews.sql` | `18e8899b…e3d985` | identical, all 64 hex | `manual` |
| `2320_memory_episode_provenance_spine.sql` | `1d13adee…6ab04e` | identical, all 64 hex | `manual` |
| `2325_telegraph_unsend_before_seen.sql` | `cdb83992…493490` | identical, all 64 hex | `manual` |

All three rows carry `applied_at = 2026-09-07 04:55:22.645066+00`.

### CORRECTION — what that checksum does and does not prove

The commit that restored these files said the matching checksums meant *"these
are the bytes that were applied."* **That is wrong, and the ledger's own `notes`
column says so.** Read back verbatim, each row records a transformation:

- 2311 — *"Body applied is the committed file with SQL comments stripped; every
  DDL statement and postcondition ran verbatim."*
- 2320 — *"Comments stripped and outer BEGIN/COMMIT removed; all DDL and
  postconditions ran verbatim, including the erase_memory_for_user widening to
  5 columns."*
- 2325 — *"Comments stripped and outer BEGIN/COMMIT removed; all DDL and
  postconditions ran verbatim."*

So the `checksum` column is the hash of the **committed file**, not of the text
submitted to the database. The match therefore proves **file identity** — that
the file now on disk is the one the row names, and not a later edit of it, which
would have been finding #3 and a worse problem. That is exactly and only what
finding #2 requires. It proves nothing about transport, and this file's own
header warning is the reason to say so rather than let the stronger reading
stand.

### Installed objects, checked separately — the claim the checksum cannot make

Queried directly from `pg_proc` / `pg_class` / `pg_attribute` on `portava-ci`,
which is a different kind of evidence from either the file hash or the stored
text:

| object | observed |
| --- | --- |
| `public.erase_memory_for_user` | returns **5** columns — `projections_deleted, events_deleted, feedback_deleted, episodes_deleted, evidence_deleted`; `prosecdef = true` |
| `public.telegraph_unsend_message_before_seen` | present, `(p_message_id uuid, p_actor_id uuid, p_thread_id uuid)`, `prosecdef = true` |
| `public.intel_claim_reviews` | present, RLS **enabled**, 9 columns |
| `public.memory_episodes` | present, RLS **enabled**, 22 columns |
| `public.memory_evidence` | present, RLS **enabled**, 11 columns |
| `public.messages.unsent_at` | present, `timestamp with time zone`, nullable |

The five-column return is the load-bearing one: it is 2320's single
non-additive act, and observing it in the catalogue is what turns the notes'
*"including the erase_memory_for_user widening to 5 columns"* from a claim into
a reading.

### What is still NOT established

- **`check:migration-ledger` has not run against this tree.** It executes only
  inside `certify:migrations`, which `live-db.yml` gates on
  `github.ref == 'refs/heads/main'` — so it cannot run on a pull request at all,
  and the restore will be exercised by the gate for the first time when the
  branch merges. Everything above is the evidence available before that.
- **Nothing here says anything about production.** These three are applied to
  `portava-ci` only. `check:production-drift` carries all three as `unapplied`,
  which is the honest classification for a table declared in the tree and absent
  from production.
- **No writer came with any of the three.** Each migration's application code
  stayed on its unmerged branch, so all three objects are inert in this tree.

### Re-establish it independently

    SELECT filename, applied_by, checksum, applied_at, notes
      FROM public.schema_migration_ledger
     WHERE filename IN ('2311_intel_claim_reviews.sql',
                        '2320_memory_episode_provenance_spine.sql',
                        '2325_telegraph_unsend_before_seen.sql')
     ORDER BY filename;
    -- compare each `checksum` against `sha256sum` of the file of the same name
    -- in artifacts/api-server/src/migrations/

    SELECT pg_get_function_result(p.oid)
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erase_memory_for_user';
    -- expect a 5-column TABLE(...), ending episodes_deleted, evidence_deleted

---

## 2026-09-15 — PR #482 merged: 34 of 49 migrations applied to portava-ci, and the one postcondition that stopped the rest

**Project: `portava-ci` (`hwokxgbmezheskbzskfr`). PRODUCTION (`ajrurzioarfkagpuxfnb`)
WAS NOT TOUCHED BY ANY OF THIS** and is not described here.

PR #482 squash-merged to `main` as `1fe72289b`. That is the ref `live-db.yml`
gates its apply and certify steps on, so `db:apply-migrations` ran for the first
time against this branch's 49 pending migrations.

### What applied — 34, each in one transaction with its ledger row

`2745`, `2778`–`2795`, `2800`–`2803`, `2810`–`2813`, `2840`, `2841`, `2850`,
`2851`, `2860`, `2870`, `2880`. Every one reported `applied + recorded (one
transaction)`, which is the shape that makes "applied but unrecorded"
unreachable.

The effect is visible in the audit: `audit:schema` went from **111 missing
objects across 18 files** before the merge to **6 across 3 files** after.

### What stopped it, and why the stop was correct

    apply-migrations STOPPED at 2890_rank_events_behavior_engine_columns.sql (failed).
    Management API 400: POSTCONDITION FAILED (2890): 1 row(s) carry a dwell value
    after a migration that writes none. A dwell measurement was invented.

`2890`'s own postcondition 5 is the data-preservation assertion: *"the file must
not have invented attention data."* It counts rows where `dwell_ms IS NOT NULL OR
dwell_kind IS NOT NULL` and refuses if any exist, because the migration adds the
columns and writes nothing into them.

**The remaining 14 (`2890`–`2970`) were NOT attempted**, deliberately — the
applier stops at the first failure because later migrations routinely depend on
earlier ones and continuing invents a schema state no environment has ever had.

### The offending row, and what it actually was

One row, found by direct query:

| field | value |
| --- | --- |
| `id` | `0606ea7a-c899-4875-b4a5-16fdf3148f7f` |
| `item_id` | **`node/REHEARSAL2`** |
| `dwell_ms` | `0` |
| `dwell_kind` | `idle` |
| `served_at` | `2026-09-14 18:19:50.088597+00` |
| `user_id` | the project's own `@portava` official account |

**A rehearsal probe, not a traveller's data.** Three rehearsal rows exist in
`rank_events` on this project — `node/REHEARSAL` ×2 and `node/REHEARSAL2` — all
written in one batch at the same timestamp against the project's own account.
This is the same class of leftover that `checkMissingLiveColumns.ts`'s allowlist
already records as the root cause of `CI (live DB)` being red on `main`'s own sha
across five consecutive scheduled runs.

Counted before acting, so the scope was known rather than assumed:

    rehearsal_rows           3
    dwell_rows               1
    dwell_rows_not_rehearsal 0      ← no real row carries a dwell value
    total_rows             239

### The remediation, and why this one

    UPDATE public.rank_events
       SET dwell_ms = NULL, dwell_kind = NULL
     WHERE id = '0606ea7a-c899-4875-b4a5-16fdf3148f7f'
       AND item_id = 'node/REHEARSAL2'
       AND (dwell_ms IS NOT NULL OR dwell_kind IS NOT NULL);
    -- RETURNING confirmed: 1 row, both fields now NULL

**One row, addressed by primary key, with the item_id and the non-null condition
both re-asserted in the WHERE clause** so the statement could not widen if the
data had moved under it.

Why clear the fields rather than delete the row: the postcondition's concern is
an *invented attention measurement*, not the row's existence. Removing the
invented datum is exactly the remedy it asks for, and it touches the minimum.
`rank_events` carries no append-only trigger on this project (checked before the
write), so the UPDATE was permitted rather than forced into a DELETE.

`rank_events_dwell_pairing_check` — `dwell_kind IS NULL OR dwell_ms IS NOT NULL`
— is satisfied by both being NULL.

### What is still NOT done, stated rather than implied

- **`2890`–`2970` are still unapplied to portava-ci.** The apply must be re-run.
- **`certify:migrations` has not passed.** It failed at STAGE 1 for the honest
  reason: 15 files on disk had no ledger row, which is a *symptom* of the stop,
  not an independent defect. Its own output says so: *"If
  check:missing-live-columns is red too, the columns it names are a SYMPTOM of
  the files above — apply these, do not chase the column list."*
- **`0172_trip_reservations.sql` is missing one policy**
  (`trip_reservations_owner_delete`) and that is **pre-existing**, unrelated to
  this merge, and untouched by it.
- **Nothing was applied to production, and no flag was enabled anywhere.**

### Re-establish any of this independently

    SELECT count(*) FROM public.rank_events
     WHERE dwell_ms IS NOT NULL OR dwell_kind IS NOT NULL;
    -- expect 0, which is what 2890's postcondition requires

    SELECT filename, applied_by, applied_at FROM public.schema_migration_ledger
     WHERE filename LIKE '28%' OR filename LIKE '29%' ORDER BY filename;


## 2026-09-15 — Rehearsal rows removed, 2893 reconciled, and a claim retracted (2890 → 2970)

### Applied so far, read from the ledger — NOT inferred

Every migration ID below comes from `public.schema_migration_ledger` on
portava-ci and from the applier's own execution log. Nothing here is inferred
from `audit:schema`'s missing-object count, which cannot establish apply order
or completion and which I misread once already (see the retraction below).

| filename | applied_by | applied_at (UTC) |
| --- | --- | --- |
| `2890_rank_events_behavior_engine_columns.sql` | `ci` | 13:16:38 |
| `2891_rank_events_recommendation_id.sql` | `ci` | 13:32:35 |
| `2892_place_momentum.sql` | `ci` | 13:32:36 |

All three carry a real sha256. **That is the complete set in the 2890–2999
range.** The applier's log for run 34972255308 attempt 3 says the same thing in
its own words: `applied before the stop : 2`, `not attempted : 11`.

### TWO RETRACTIONS

**(1) I claimed an empty table proved a migration never ran. It does not.**
The previous version of this section said `stamp_definitions` holding zero rows
was "the proof" that 0081/0082/0145/0179/0189/0198 did not run on portava-ci.
That is wrong, and wrong in the direction that matters: an empty table
establishes **missing current data**, nothing more. Rows can be seeded by a
migration and deleted afterwards by anything at all. The honest statement is
that the seed data is absent NOW, which is enough to justify naming those files
to `--apply-unproven` — their INSERTs are `ON CONFLICT (slug) DO NOTHING`, so
re-running them is safe whether or not they ran before — but it is NOT a finding
about history.

**(2) I read an apply order out of `audit:schema` and it was fiction.**
Seeing "6 missing objects across 3 files" I concluded 2891–2940 had all applied.
The ledger says 2891 and 2892 applied and 2893 stopped the run. `audit:schema`
reports only *claimed objects that are absent*; a file whose objects happen to
exist already looks identical to one that applied. Apply order and completion
come from the ledger and the applier log, and from nowhere else.

### Why the run stopped: 2893, and the state its precondition could not name

    PRECONDITION FAILED (2893): rank_events_surface_check does not permit search,
    so this database is not on the post-2298 fifteen.

The refusal was correct as written and wrong about this database. Live
vocabularies, read at the time:

| environment | `rank_events_surface_check` permits |
| --- | --- |
| portava-ci | the **eight** — `pulse, discovery, events, compass, live_pulse, living_page, watch_feed, wall` |
| production | the pre-2298 **fourteen** — the fifteen minus `wall` |

portava-ci is **already at 2893's finished state**. The precondition asked only
"are you on the fifteen I narrow FROM?", so it could not distinguish a database
already narrowed from one that never had the fifteen — and those need opposite
answers. Production is the second case, where the refusal is right and must keep
firing.

### The fix: three states, decided explicitly

`2893_rank_events_retire_writerless_surfaces.sql` now classifies the live
constraint into exactly three states:

- **(A) the expected old constraint** — the post-2298 fifteen. Narrow it. The
  ordinary path, unchanged.
- **(B) the exact verified target** — the eight, and nothing else. Reconcile:
  re-assert and continue. A migration whose effect is already present is a
  no-op, not an error.
- **(C) anything else** — **refuse**, and say what is actually there rather than
  asserting "apply 2298 first" about a state nobody has characterised.

**Nothing is skipped in state (B).** The `DROP`/`ADD` still runs, the safety veto
still counts live rows, and every postcondition in the file still executes. Only
the verdict on the *starting* state changed. The live constraint was **not**
widened to satisfy the precondition, at any point.

#### A defect found in my own first draft, by rehearsing it

The first version tested (B) as "all eight present AND none of the seven retired
present". That is not the same as "the vocabulary is the eight": a constraint
carrying the eight **plus a label from neither list** satisfies both halves.
Rehearsed against a synthetic ninth label `quasar`, the draft classified it as
**(B) RECONCILE** — exactly the unexpected state that must fail. Both tests are
now exact sorted-array comparisons against the parsed label list, which an
unexpected member cannot pass.

#### Rehearsed against five vocabularies before being committed

| starting vocabulary | branch |
| --- | --- |
| portava-ci live (the eight) | **B — reconcile** |
| post-2298 fifteen | **A — narrow** |
| production pre-2298 fourteen | **C — refused** |
| half-narrowed (eight + `search`) | **C — refused** |
| eight + unknown label `quasar` | **C — refused** |

The comment-stripped precondition block — the form the applier actually
executes, since the ledger's `notes` records that comments and the outer
`BEGIN`/`COMMIT` are removed — was then run whole against portava-ci: it
compiled, took branch (B), and passed the safety veto with **0** rows on all
seven retired surfaces. Both (C) cases were re-run under an exception handler to
confirm they genuinely raise rather than merely being expected to.

2893 is **unapplied on both environments** (`0` ledger rows on each), so editing
its bytes breaks no recorded checksum. No applied migration's bytes were changed.

### Reconciled state vs. executed migration: what the ledger can and cannot carry

2893 will genuinely **execute** on portava-ci — the DDL runs and the
postconditions run — so `applied_by='ci'` with a real checksum is the truthful
row, not a convenience.

Recording *reconciled* as a state distinct from *executed* is *not* available in
`applied_by` today: 2254 pins it with
`schema_migration_ledger_applied_by_check` to exactly `ci | manual | backfill`,
and `apply-migrations.ts` treats anything outside `ci|manual` as **not proof of
an apply**, so a fourth value would make the file retry forever. The distinction
therefore lives where the ledger does support it — the migration's own
`RAISE NOTICE` in the execution log (`2893 RECONCILE:` vs `2893 APPLY:`) and this
document. Widening the vocabulary would need a migration against 2254's CHECK
**and** a matching runner change; that is a reviewed change, proposed rather
than taken unilaterally.

### The rehearsal rows, deleted at source

2890 was cleared one field at a time; the re-run applied it and stopped at 2891
on the **same three rows**, carrying `recommendation_id = 'AAAAAAAAAAAAAAAAAAAAAA'`
— twenty-two `A`s, shaped to pass the format check rather than written by any
writer. With 13 migrations and ~100 postconditions left, clearing one invented
value per CI round-trip was the wrong strategy; the rows were the defect.

    DELETE FROM public.rank_events
     WHERE id IN ('826057e7-cdfc-4d27-a7ca-41bebda1137e',
                  '2768c28e-2e28-4777-b41a-92fab8a5c199',
                  '0606ea7a-c899-4875-b4a5-16fdf3148f7f')
       AND item_id ILIKE '%REHEARSAL%'
     RETURNING id, item_id;
    -- RETURNING confirmed: exactly 3 rows, all three REHEARSAL/REHEARSAL2

Explicit primary keys with the `item_id` guard re-asserted so the statement could
not widen; a full JSON snapshot was captured first. All three belonged to the
project's own `@portava` account, on `surface = 'discovery'`, **portava-ci only**.
**Production was not touched.**

| measure | before | after |
| --- | --- | --- |
| `rank_events` total | 239 | **236** |
| `item_id ILIKE '%REHEARSAL%'` | 3 | **0** |
| `recommendation_id IS NOT NULL` | 2 | **0** |
| `dwell_ms IS NOT NULL` | 0 | **0** |

2893's *"do NOT delete the rows to make the constraint fit"* is a different case:
it protects rows **on a surface being retired**, which are evidence of a missed
writer. These three sat on `discovery`, which 2893 **keeps**.

### Still open

- **`2893`–`2970` unapplied.** They apply only from `refs/heads/main`, so the
  2893 fix must merge before it can run.
- **2970 needs the stamp seeds**, named explicitly to `--apply-unproven`:
  `0081`, `0082`, `0145`, `0179`, `0189`, `0198`. All six are idempotent
  (`CREATE TABLE IF NOT EXISTS`, `INSERT … ON CONFLICT (slug) DO NOTHING`),
  verified by reading them.
- **`0172_trip_reservations.sql`** is missing `trip_reservations_owner_delete` —
  **pre-existing**, unrelated.
- **Nothing applied to production; no flag enabled anywhere.**

### Re-establish any of this independently

    SELECT filename, applied_by, applied_at FROM public.schema_migration_ledger
     WHERE filename >= '2890' AND filename < '2999' ORDER BY filename;

    SELECT pg_get_constraintdef(oid) FROM pg_constraint
     WHERE conrelid = 'public.rank_events'::regclass
       AND conname = 'rank_events_surface_check';

    SELECT count(*) FROM public.rank_events WHERE item_id ILIKE '%REHEARSAL%';
    -- expect 0

---

## 2026-09-15 — PR #504 merged: 2972 applied and CERTIFIED, and the stamp write boundary closed

Run [35028484083](https://github.com/portava/portava.app/actions/runs/35028484083),
`push` on `main` at `0bea333b4`. **No `workflow_dispatch` was used and none was
needed** — see "Why no dispatch" below.

### What applied

One file. Read from `public.schema_migration_ledger`, not from `audit:schema`:

```
2972_stamp_family_write_boundary.sql   applied_by=ci   2026-09-15 22:01:48Z   sha256 619402663c61…
```

`applied_by='ci'` together with a real sha256 is the applier's own definition of
proof. (For contrast, the 388 rows 2254 seeded carry `applied_by='backfill'` and
no comparable checksum; they assert only that the filename existed.)

### certify:migrations — all five stages, quoted from the run

```
certify:migrations PASSED — every stage reached a verdict and every verdict was a pass:
  ✔ 1 ledger
  ✔ 2 schema objects
  ✔ 3 grants and RLS
  ✔ 4 critical postconditions
  ✔ 5 app checks
```

- **1 ledger** — `check:migration-ledger exited 0 — ledger and disk agree.`
- **2 schema objects** — `1 migration(s) in scope (ledger rows tagged
  run=35028484083): 2972_stamp_family_write_boundary.sql`. The scope is exactly
  one file, so this run is **not** the vacuous case where nothing applied and
  certify certifies nothing. `0 declared object(s) present` is correct and
  expected: 2972 declares no objects — it revokes privileges.
- **3 grants and RLS** — passed. **Read the caveat below before quoting this one.**
- **4 critical postconditions** — `2 assertion block(s) re-run against the
  committed database`, i.e. 2972's own precondition and postcondition blocks,
  re-executed after the commit rather than trusted from apply time.
- **5 app checks** — `audit:schema exited 0` (548 files, 6372 claimed objects,
  *"Live schema contains every object claimed by the migrations"*) and
  `check:missing-live-columns PASSED` (551 files, 3779 column declarations).

### CAVEAT — what STAGE 3 does and does not establish here

STAGE 3's verdict sentence is scoped to *"a table these migrations **created**"*.
2972 creates no tables, so on this scope the stage has almost nothing to look at.
**STAGE 3's green is not the evidence that the revoke worked**, and citing it as
such would repeat the very scope illusion that hid this finding for as long as it
was hidden: STAGE 3 only ever saw the problem because a dispatch replayed 0081,
the migration that *created* the seven tables.

What does establish it is STAGE 4 — which re-ran 2972's postcondition against the
committed database, and that block asserts zero remaining client write grants, at
least one surviving client SELECT grant, and at least one surviving service_role
write grant — together with the direct measurement below.

### The live state, measured directly after the apply

```
client write grants remaining (anon/authenticated/public × I/U/D/T × 7 tables) : 0
client SELECT grants kept                                                      : 14
service_role write grants                                                      : 28
tables with RLS enabled                                                        : 7
admin_all policies kept (stamp_definitions, stamp_campaigns)                   : 2
stamp_definitions rows                                                         : 56  (unchanged)
```

### The four access cases, re-verified against the APPLIED state

Not the pre-merge rehearsal — re-run after the apply, in a `DO` block that rolled
itself back, using `SET LOCAL ROLE` and a synthetic `request.jwt.claims`, with one
profile transiently promoted to admin:

```
1 anon INSERT                   : DENIED (42501)
2 ordinary authenticated INSERT : DENIED (42501)
3 AUTHENTICATED ADMIN INSERT    : DENIED (42501)   <- was PERMITTED before 2972
4 service_role INSERT           : PERMITTED
5 admin SELECT (read must live) : PERMITTED
6 ordinary user self-promote to role='admin' : DENIED (42501)
```

The rollback was **verified afterwards, not assumed**: 56 rows, zero probe rows,
zero admin profiles remaining.

Line 3 is the behaviour change, and it is the intended one. Said precisely: an
authenticated administrator **is** a client, and what 2972 removes is their
DIRECT write path. Their capability is untouched, because it runs through the
server's service-role client — line 4 — which is the only path the application
actually uses, and `service_role` carries `rolbypassrls`.

### Why no dispatch

`live-db.yml` already fires on `push: branches: [main]`, and its apply steps are
gated on `github.ref == 'refs/heads/main'`. The merge's own push run therefore
applies and certifies. A `workflow_dispatch` exists only to pass
`apply_unproven`, which nothing here needed — and it would have created a NEWER
run in concurrency group `live-db-refs/heads/main`, which is
`cancel-in-progress: true`, and so could have cancelled the push run **while it
held the database**. That is not hypothetical: on 2026-09-15 at 18:01, push run
`35004922223` was cancelled by dispatch `35004957171` in exactly this way.

### CORRECTIONS to the previous section's "Still open"

Two claims recorded above are now false, and are retracted here rather than
edited in place:

1. *"**`2893`–`2970` unapplied**"* — **false as of 2026-09-15 18:10**. 2970 and
   2971 both carry `applied_by='ci'` with real checksums.
2. *"**2970 needs the stamp seeds**, named explicitly to `--apply-unproven`:
   `0081`, `0082`, `0145`, `0179`, `0189`, `0198`"* — the apply that actually ran
   (run 35004957171) named **four**, not six: `0081`, `0082`, `0145`, `0189`.
   `0179` and `0198` were never replayed.

That second correction also settles a number that was misreported elsewhere:
`stamp_definitions` holds **56** rows, not 63. The missing seven are exactly
0179's four and 0198's three — the two seed files that were not in the
`--apply-unproven` list. The ledger, the document and the row count are
consistent once that is noticed; the 63 was a prediction, and the prediction was
what was wrong.

### Still open

- **Production is untouched.** 2972 has been applied to **portava-ci only**;
  `public.schema_migration_ledger` on `ajrurzioarfkagpuxfnb` holds **no row whose
  filename begins `2972`** (measured 2026-09-22 05:29 UTC).
  *(Corrected 2026-09-22. This bullet previously justified itself with "Zero
  ledger rows at or above 2890 there", which is FALSE — the correct band query,
  `filename ~ '^[0-9]{4}_' AND substring(filename from '^[0-9]{4}')::int >= 2890`,
  answers **20**. The zero is what the CLI ledger's TEXT comparison returns, for
  the collation reason above. The conclusion survives; the evidence for it is now
  the absence of 2972's own row rather than a broken count.)*
- The `authz`-vs-`public` name-keying notes `audit:schema` prints on every run
  (9 function claims resolving in `authz`; `is_accepted_trip_member` existing in
  both) remain as stated — pre-existing, unrelated to this apply.

### Re-establish any of this independently

    SELECT filename, applied_by, applied_at, left(checksum, 12)
      FROM public.schema_migration_ledger WHERE filename >= '2970' ORDER BY filename;

    SELECT grantee, privilege_type, table_name
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND grantee IN ('anon','authenticated','public')
       AND privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
       AND table_name IN ('stamp_definitions','user_stamps','stamp_award_events',
                          'stamp_progress','stamp_collections','stamp_collection_items',
                          'stamp_campaigns');
    -- expect 0 rows

    SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = 'service_role';
    -- expect rolbypassrls = true — this is why the server path is unaffected

---

## 2026-09-21 — PR #511 merged: 2963 and 2964 applied to `portava-ci` and CERTIFIED

Run [35569016879](https://github.com/portava/portava.app/actions/runs/35569016879),
`push` on `main` at the merge commit `fd0b3a6f4`. No `workflow_dispatch`.

**This entry certifies `portava-ci` ONLY.** Production has neither file. That
distinction is load-bearing and is restated under "Production" below, because the
whole point of the counter 2964 creates is a privacy promise, and a reader who
took this as a production certification would believe a promise is being kept
where the table does not exist.

### What applied

Two files, quoted from the applier rather than inferred from `audit:schema`:

```
Applying 2 migration(s), in canonical order:
  · 2963_memory_projector_place_lane_union.sql
  · 2964_map_telemetry_disabled_discards.sql

  → 2963_memory_projector_place_lane_union.sql: applied + recorded (one transaction)
  → 2964_map_telemetry_disabled_discards.sql: applied + recorded (one transaction)

apply-migrations PASSED — 2 migration(s) applied and recorded in
public.schema_migration_ledger, each in one transaction with its ledger row.
```

The step that produced this — *"migrations — apply to the sanctioned CI project"* —
is **skipped on every branch run** and only executes from `main`. That is why both
files sat on the drift ratchet for the life of PR #511 and why merging, not a
session write, was the supported control for applying them.

### certify:migrations — all five stages, quoted from the run

```
certify:migrations PASSED — every stage reached a verdict and every verdict was a pass:
  ✔ 1 ledger
  ✔ 2 schema objects
  ✔ 3 grants and RLS
  ✔ 4 critical postconditions
  ✔ 5 app checks
```

- **1 ledger** — `check:migration-ledger PASSED — project hwokxgbmezheskbzskfr has
  a ledger row for every one of the 579 migration file(s) in src/migrations/.`
  195 files had a recorded sha256 and matched it; 384 carry no comparable
  checksum (2254's backfill rows, which assert only that the filename existed).
- **2 schema objects** — `2 migration(s) in scope (ledger rows tagged
  run=35569016879): 2963…, 2964…`, so this is **not** the vacuous case where
  nothing applied. See the caveat on its object count below.
- **3 grants and RLS** — `RLS is enabled on every table a scoped migration enabled
  it on; no client role holds an ungranted write privilege on a table these
  migrations created.` Unlike the 2972 entry above, this stage is **meaningful
  here**: 2964 genuinely creates a table (`map_telemetry_disabled_discards`) and
  enables RLS on it, so the stage had something in scope to look at.
- **4 critical postconditions** — `3 assertion block(s) re-run against the
  committed database` and `every scoped migration declared at least one
  assertion`. Three is exactly right and worth checking rather than nodding at:
  2963 carries one postcondition block, 2964 carries a precondition block and a
  postcondition block. **So 2964's privacy guards were re-executed against the
  real CI database**, not merely against the throwaway PostgreSQL they were armed
  on: no identity-shaped column, no uuid column, exactly four columns, the
  hour-bucket CHECK present, no client-role rights, no direct `service_role`
  INSERT/UPDATE, exactly one writer overload.
- **5 app checks** — `audit:schema` exited 0 over 575 files / 6529 claimed
  objects (*"Live schema contains every object claimed by the migrations"*), and
  `check:missing-live-columns PASSED` over 579 files / 3873 column declarations.

### CAVEAT — STAGE 2's "2 declared object(s) present"

Two files applied and the stage reports two declared objects, which reads like one
object per file and is **not** what it means. The stage counts objects its own
extractor recognises from the migration text; 2964 alone creates a table, a
function and an index. Do not quote this number as an inventory of what 2964
built. What does establish that inventory is STAGE 5's `audit:schema` — which
resolves every claimed object against the live schema and passed — together with
STAGE 4's re-run of 2964's own postcondition, which asserts the table's exact
shape and grants.

### Also cleared by this run: `main`'s four-day 2481 red

```
⤳ 2481_sensing_sessions_option_a_issuer.sql (skipped: known superseded/drifted)
```

`schema drift` had failed on every scheduled run on `main` since 2026-09-17, on
the same unchanged commit, because two name-keyed auditors read 2481's
**deliberate** non-apply as drift. Both now carry a posture-derived exclusion.
See PR #512 and PR #514 — the second of which exists because #511 and #512 fixed
this independently, merged within half an hour, and git kept both forms, which
silently defeated the conditional.

### Production — APPLIED 2026-09-21, after this entry was first written

| | `portava-ci` | production |
|---|---|---|
| `2963_memory_projector_place_lane_union.sql` | **applied + certified** (PR #511 merge) | **applied** 2026-09-21 07:42 UTC |
| `2964_map_telemetry_disabled_discards.sql` | **applied + certified** (PR #511 merge) | **applied** 2026-09-21 07:43 UTC |

This section first read *"NOT applied, and not pending either"*, and said the
apply was blocked by the session's permission layer. **That was true when it was
written and is no longer true.** The supported control that had been refusing
`execute_sql` against production stopped refusing; the applies then went through
the ordinary Management API path, and nothing was bypassed to make that happen.
The superseded wording is described rather than deleted so the record does not
silently rewrite what it once claimed.

**Verified against production BEFORE applying**, not inherited from the CI run:

- `project_user_memory` was live as `(uuid, boolean)`, **SECURITY INVOKER**,
  `pg_get_functiondef` length **9340**, carrying the episodic / semantic / social
  lanes and **not** the union — i.e. production had exactly the pre-2963 shape
  and exactly the M42 defect that CI had.
- Every table the new body reads was confirmed present first: `wishlist_places`,
  `discovery_place_saves`, `discovery_places` (with `canonical_location_id` and
  `osm_id`), `memory_events`, and `memory_projections` with `source_event_ids`,
  `retention_class` and `sensitivity`.
- For 2964, `map_telemetry_events` and `map_telemetry_drops` both present, which
  is what its own precondition demands, and `purge_expired_map_telemetry()`
  present to be replaced.

**Verified against production AFTER applying**, independently of each file's own
postconditions — those ran inside the apply and would have aborted it, so they
are a gate, not evidence:

- 2963 — **1** overload, definition length **10514** (the same length
  `portava-ci` carries), still SECURITY INVOKER, union present, both save tables
  read.
- 2964 — exactly **4** columns (`bucket_hour`, `batches`, `events`,
  `expires_at`), **no** identity-shaped column and **no** `uuid` column, 2 CHECK
  constraints including the hour-bucket one, RLS **enabled**, `anon` and
  `authenticated` hold **nothing**, `service_role` holds `SELECT` and `DELETE`
  but **not** `INSERT` or `UPDATE` — so the upsert function is still the only
  writer — `service_role` can `EXECUTE` the writer, `authenticated` cannot, and
  the table holds **0** rows.

**Delivery note, stated rather than hidden.** 2964 wraps itself in
`BEGIN;`/`COMMIT;` and the Management API supplies its own transaction, so those
two lines were omitted and every other byte applied unchanged. The
`schema_migration_ledger` checksum recorded for it is of the file on disk, which
is what was applied.

Both rows were then written into `public.schema_migration_ledger` with
`applied_by='manual'` and the files' real SHA-256s — the discipline
`scripts/src/apply-migrations.ts` itself prescribes for a hand-applied migration
(*"and record both in the ledger with `applied_by='manual'`"*). Without that step
the applies would have been invisible to every reader that consults the ledger,
which is the failure mode described two sections below.

### What this certification DOES unlock

`2964`'s three claims come off the pending-apply ALLOWLIST in
`src/scripts/auditMigrationsVsLive.ts` in the same change as this entry, because
that entry's own condition was *"Remove all three once the merge-to-main apply is
certified in docs/migrations.md — NOT when the migration merges."* It is now
certified, so they are removed and the auditor checks those three objects against
the live CI schema on every run.

`map_telemetry_disabled_discards` **now also comes off** `KNOWN_PRODUCTION_GAPS`
in `src/scripts/checkProductionDrift.ts` — but only because its own, *different*
condition was met in full: *"Strike this off in the same change that applies 2964
and refreshes the two production snapshots."* When this section was first
written that condition was **not** satisfied and the entry was deliberately
kept, on the grounds that removing it on the strength of a CI apply would be the
CI-for-production substitution this file exists to prevent. That reasoning was
right then and is what makes the removal legitimate now: 2964 is applied to
production, and both snapshots moved in this same change
(`baseline/20260921_production_tables.txt`,
`snapshots/20260921-production-schema.json`, with
`PRODUCTION_SNAPSHOT` and `PRODUCTION_SNAPSHOT_FILENAME` repointed).

### What the refresh turned up, which nobody was looking for

Capturing production's table list to refresh the baseline produced **seven** new
tables since the 2026-09-17 capture, and only **one** of them was this change.

The other six — `trails`, `content_trails`, `trail_edges`, `trail_follows`,
`trail_health_snapshots`, `trail_reports` — are the **2910 Discovery Trails**
block, applied to production on **2026-09-20 19:56 UTC** by someone other than
this session and **never recorded** in
`src/lib/capability/production-applied-migrations.json`. All six sat on
`KNOWN_PRODUCTION_GAPS` saying *"absent from production only because this branch
is unmerged"*, which had stopped being true four days earlier. Four more applies
from that evening (2996, 2997, 2800, 2840) were unrecorded too.

**Why nothing caught it, which is the part worth keeping.** The staleness
tripwire in `checkFlagSchemaPrerequisites` fires when
`production-applied-migrations.json` is **ahead** of the snapshot watermark. A
record that **lags** reality — an apply that happened and was never written down
— is exactly the case it cannot see. It was found by diffing two table captures,
not by any check. That is a genuine gap in the tripwire; it is written down here
and in the new baseline's header rather than quietly patched, because a
tripwire's blind spot is worth more as a known fact than as a silent one.

All seven missing entries have been added to
`production-applied-migrations.json` from production's own
`schema_migration_ledger` instants, so the record is at least true today. A
`dead_check_vocabularies_2298` object also landed that evening with a
`supabase_migrations` row, no ledger row, and no corresponding file in
`src/migrations/`; it is **deliberately not listed**, because inventing an entry
for something this repository cannot name would be worse than the gap.

### 2963 BROKE THE PROJECTOR IN PRODUCTION, AND 2965 REPAIRED IT

Written at the top of its own section rather than folded into a list, because
this is the most serious thing in this entry and burying it would be the second
mistake.

`2963:171` is `DELETE FROM _canon_saves;` — **unqualified**, against the TEMP
table it creates six lines above. Plain PostgreSQL permits that. `portava-ci`
and production do not: both run `session_preload_libraries = supautils`, whose
`safeupdate` guard raises *"DELETE requires a WHERE clause"* for PostgREST-role
sessions.

The statement sits **mid-body, after** the episodic, semantic and social
inserts. So the failure is not a lost PLACE lane — every call through the API
raised and the entire transaction rolled back, and `project_user_memory`
projected **nothing at all**. That is strictly worse than the M42 defect 2963
was written to remove, where three lanes worked and one was empty.
`lib/memoryProjectionScheduler.ts:81` catches the rejection and only
`logger.warn`s it, so wherever the pass runs unattended it failed **silently**.

**Why the apply and every check around it missed it**, which is the part worth
keeping:

| | why it did not catch the defect |
|---|---|
| the apply | `CREATE OR REPLACE FUNCTION` only **parses** a body; nothing executed it |
| the Management API session | does **not** preload `supautils` — read directly: `session_preload_libraries` is `supautils`, and `safeupdate.enabled` is `null` in that session |
| 2963's own postconditions | inspect `pg_get_functiondef` text; a guard that fires at execution is invisible to them |
| the independent post-apply checks | signature, overload count, lane presence — all true of a body that raises |
| `#511`'s own PR run | `db:apply-migrations` runs from `main` only, so that run exercised a database without 2963 |
| the behavioural proof | run against a local **plain** PostgreSQL, where the guard does not exist |

That last row is this session's own: a proof was run, it passed, and it was not
the proof it appeared to be. It established the SQL logic and nothing about the
environment the function actually runs in. The census row that briefly moved on
it has been moved back, with the reason written into the row.

**The repair is `2965_memory_projector_canon_saves_delete_guard.sql`**, authored
and rehearsed on `portava-ci` by a separate session and applied here **verbatim
rather than reinvented** — a second, parallel fix for one defect is exactly the
failure the rest of this branch documents. It reads the installed definition
with `pg_get_functiondef`, replaces that one statement with
`DELETE FROM _canon_saves WHERE true;` and `EXECUTE`s it, so it corrects what is
actually installed. 2963 could not simply be re-run: it carries a ledger row the
applier skips, and editing it in place would break its recorded sha256.

Applied to production 2026-09-21 and **verified there independently** of the
file's own postconditions: exactly 1 overload, signature still
`(p_user_id uuid, p_enforce_flag boolean)`, SECURITY INVOKER unchanged, **zero**
unqualified `DELETE FROM _canon_saves` remaining, exactly one qualified form,
and the PLACE lane still reading `wishlist_places`. Recorded in
`schema_migration_ledger` with `applied_by='manual'` and the file's real
SHA-256.

**NOT proven here, and not claimed:** that the guard now passes. It cannot be
armed from a Management API session (`LOAD 'safeupdate'` is refused), so
sufficiency is established by the live memory suites on the first `main` run
after 2965 lands — not by anything runnable before it.

### 2965 IS PROVEN SUFFICIENT — measured, not argued

The open question on 2965 was never whether the reasoning was good. It was that
**nothing had executed the qualified body under an armed `safeupdate` guard**,
because the Management API session both applies ran through does not preload
`supautils` — precisely how 2963 got through in the first place.

That is now settled. On **run `35582952474`, job `106283034190`** (`live DB · RLS
+ role/is_official write boundaries`), against a `portava-ci` carrying the
qualified form, through PostgREST, with the guard armed:

| step | result |
|---|---|
| 12 · `test:memory-lifecycle` (derived-memory privacy, retraction, erasure) | **success** |
| 15 · `test:memory-projection-lifecycle` (idempotency, concurrency, negative cases) | **success** |

Those are the nine-plus cases that failed with *"DELETE requires a WHERE clause"*
on every run from #511's merge onward. `WHERE true` is enough.

**And it transfers to production as evidence rather than inference**, because the
two databases are running *the same bytes*:

| | `pg_get_functiondef` md5 | length |
|---|---|---|
| `portava-ci` (hwokxgbmezheskbzskfr) | `d44959054ec4299a97c90eb60c96341b` | 10525 |
| production (ajrurzioarfkagpuxfnb) | `d44959054ec4299a97c90eb60c96341b` | 10525 |

Identical, and production was separately confirmed to run the same
`session_preload_libraries = supautils`. So what the suites exercised on CI is
byte-for-byte what production will execute. That is the strongest statement
available without running fixtures against production, and it is deliberately
the one made here rather than "production is fine".

### A TRAP IN `certify:migrations` THAT 2965 SPRANG, worth the next author's time

Getting to that proof took an extra CI round for a reason nothing warns about,
and it will catch the next surgery migration too.

`certify:migrations` **stage 4 re-runs every `DO` block** of the migrations that
run applied (`stagePostconditions`, `certifyMigrations.ts:815#stagePostconditions`). Its model is
that every `DO` block in a migration is a *postcondition*. A surgery-pattern
migration breaks that model twice over:

- 2965's `$pre$` is a **precondition**, and an explicitly non-idempotent one —
  it raises once the delete is qualified, which is exactly the state stage 4
  re-runs it in. Reproduced verbatim against `portava-ci`:
  *"2965: the installed definition already qualifies the `_canon_saves` delete;
  this migration is not idempotent by design."*
- 2965's `$mig$` contains `EXECUTE`, so `isAssertionOnlyDoBlock` refuses it —
  *"a postcondition block is not read-only; REFUSED rather than run"* — which is
  the right call by that stage, and still counts as a problem.

So `certify` failed on run `35581577283`, and because the schema-drift job
failed, `live DB · RLS` was **skipped** — the memory suites did not run at all.
The apply itself had succeeded. A red certify there meant "this run's migration
has a non-re-runnable block", not "the apply is bad", and the two look identical
from the job list.

**It self-clears**: scope is resolved from ledger rows tagged with
`GITHUB_RUN_ID` (`resolveScope`), so a later run applies nothing, scope is
empty, and stages 2-4 pass. Confirmed on the very next run.

**THIS PARAGRAPH ORIGINALLY SAID "which is why no fix is proposed here", AND
THAT WAS WRONG.** #516 fixed it properly, and measured the problem far past
where this entry stopped looking:

- **32** of 580 migration files carry an assertion-only `DO $pre$` block, and
  **23** of those RAISE on a second apply — 2760, 2784, 2796 and 2965 among
  them. So this was never a quirk of 2965, which is what "it self-clears" let
  me assume.
- Run `35581577283` was simply the **first** to reach stage 4 with such a file
  in scope. An earlier run (`34972255308`) had 16 of them in scope and survived
  only because certify stops at the first failed stage and failed at STAGE 1
  instead.
- The fix keeps `$pre$` blocks out of the re-run, **counts** them in the report
  and names any migration that declares preconditions only — so a file certify
  asserted nothing about is never mistaken for one it certified. 474 assertion
  blocks are still re-run, 32 held back, and all 32 still run inside the
  applier's own transaction where a raise aborts the apply.

Self-clearing made it survivable, not harmless. A latent trap that fires the
first time conditions line up is exactly the shape of defect this file keeps
recording, and "it goes away on its own" is a reason to write it down, not a
reason to leave it armed. The advice below still stands for anyone writing a
migration today, because it costs nothing and does not depend on which certify
version is deployed:

**Make the precondition tolerate the post-state** — return quietly instead of
raising when the work is already done — so the same block is honest run once and
run twice.

### The same defect class, looked for rather than assumed unique

2963 was not searched for in isolation. Every non-extension function in
production's `public` schema was scanned for an **unqualified `DELETE FROM x;`**
— the shape `safeupdate` refuses — with comments stripped first so prose could
not create or hide a match. Two functions carry one:

| function | verdict |
|---|---|
| `project_user_memory` | **fixed** by 2965, above |
| `global_journey_shadow_stop_v1(uuid)` | **reported, deliberately not touched** |

`global_journey_shadow_stop_v1` is `SECURITY DEFINER`, `EXECUTE` to
`service_role` only (`anon` and `authenticated` refused), and carries **three**
unqualified deletes — `journey_shadow_ground_truth`, `journey_observations` and
`journey_segment_revisions`. Its four `UPDATE`s are all properly qualified. By
the same reasoning as 2963, a call through PostgREST would raise
*"DELETE requires a WHERE clause"* and roll back, which would make a **global
stop for the journey-shadow programme** fail — the deletes are the point of a
stop, so this is a safety control that does not work.

**Three reasons it is reported here and not repaired here.** It exists **only in
production** — `portava-ci` has no such function. It appears **nowhere in this
repository**: no file in `src/migrations/`, no TypeScript caller, no mention in
any document, so it is an out-of-band object of the same family as
`dead_check_vocabularies_2298`. And nothing establishes who is supposed to call
it: amending an orphaned safety control whose intended caller is unknown, on the
strength of a pattern match, is how the next unqualified delete gets shipped.

It wants an owner and a deliberate decision, not a drive-by `WHERE true`.

### Still open

- **`global_journey_shadow_stop_v1` is broken in production and unowned.** See
  the section directly above. Whoever owns the journey-shadow programme should
  decide whether it is repaired, replaced or dropped; it is not this lane's to
  guess at.
- **Neither migration's feature is switched on in production.** 2963 changes a
  projector body and is live the moment it is applied; 2964's counter is written
  only on the `map_telemetry_enabled = FALSE` path, so the table exists and holds
  0 rows. Applied is not enabled, and this file keeps those in separate columns.
- **`npm run refresh:production-snapshot` does not exist.**
  `scripts/refresh-production-snapshot.md` tells the operator to run it; there is
  no such script in `package.json`. The refresh in this change was done by
  following that document's SQL by hand. The doc naming a command nobody wired is
  its own small instance of the same class of defect this file keeps finding.
- **`trip_commitment_recurrences` (2797)** remains genuinely unapplied to
  production and stays on the ratchet, with its original reasoning intact.

### Re-establish any of this independently

    -- against portava-ci
    SELECT filename, applied_by, applied_at, left(checksum, 12)
      FROM public.schema_migration_ledger WHERE filename >= '2963' ORDER BY filename;
    -- expect 2963 and 2964, applied_by='ci', each with a real sha256

    SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='map_telemetry_disabled_discards';
    -- expect 4 — bucket_hour, batches, events, expires_at, and nothing else

    SELECT has_table_privilege('service_role','public.map_telemetry_disabled_discards','INSERT');
    -- expect false — the route writes through record_map_telemetry_disabled_discard(integer)

    SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='public' AND p.proname='project_user_memory';
    -- expect 1 — 2963 replaces the (uuid, boolean) signature, it does not overload it

---

## 2976 — THE JOURNEY SHADOW GLOBAL STOP WAS INOPERATIVE IN PRODUCTION

`public.global_journey_shadow_stop_v1(uuid)` is the emergency stop for the
Journey shadow-segmentation programme — a location-tracking research
programme. It is `SECURITY DEFINER`, `EXECUTE` to `service_role` only, and it
**could not run**. Every call through PostgREST raised and rolled back, so
**the stop did nothing at all**: the flags stayed on, the cohorts stayed live,
the sessions stayed open.

This is the second instance of the defect class 2963/2965 established, found by
the sweep recorded there rather than reported by anyone.

### The defect

The installed body carried **three** unqualified deletes, mid-body, **after**
the four correctly-qualified `UPDATE`s that actually stop collection:

    DELETE FROM public.journey_shadow_ground_truth;
    DELETE FROM public.journey_observations;
    DELETE FROM public.journey_segment_revisions;

Production runs `session_preload_libraries = supautils`, whose `safeupdate`
guard raises *"DELETE requires a WHERE clause"* for PostgREST-role sessions.
The first delete raised, and the transaction — including the flag disable, the
stage deactivation and the cohort/issuance revocations — rolled back.

### Why it was absent from this repository — established, not guessed

It was authored in `2127_journey_shadow_controlled_rollout.sql` **SECTION 9**,
on branch `origin/fix/rls-hardening-signin-flake` (commit `46b1f0383`,
2026-08-23; itself a renumber of `2123` from `cf9730823`, 2026-08-21). That
branch **was never merged** — `git merge-base --is-ancestor 46b1f0383 origin/main`
is false — but the migration **was applied to production**. Its intended callers
were authored on the same unmerged branch and are likewise absent from `main`:

| authored on the unmerged branch | purpose |
|---|---|
| `src/routes/adminJourney.ts` | `POST /admin/journey-shadow/stop` |
| `src/services/journey/JourneyShadowRolloutService.ts:187` | `globalJourneyShadowStop()` |
| `src/test/journeyControlledRolloutMigration.test.ts:1639` | the live case that would have caught it |

So the RPC has **no live caller today**. The body installed in production is
byte-identical to the body authored in 2127: **the defect was authored, not
introduced by drift.** The repo already half-knew — `lib/crowdFlowProducer.ts:351`
records *"src/migrations/** — no CREATE TABLE journey_observations"* as a blocker.

The programme is **dormant**. Measured 2026-09-21: every journey table holds
**0 rows**, no `COMPASS_JOURNEY_*` flag is enabled, no open journey session
exists. The repair is preventive — the control is fixed before the programme it
guards is ever switched on.

### The contract: disable **and** erase, and why that was not assumed

Unrestricted deletion was treated as a question, not a given. Four independent
lines of evidence say erasure is intended:

1. The function's own installed `COMMENT` says so verbatim — *"…ends issued
   sessions, deletes all observations, segment revisions, and ground-truth rows."*
2. `revoke_journey_shadow_cohort_v1` is the **per-assignment analogue**, already
   in production, already correctly scoped, and it **does** erase.
3. `purge_journey_observations_on_session_revocation` calls itself an *"Atomic
   erasure boundary (not queue-only)"* and erases synchronously at session end.
4. `lib/d6Classifications.ts` classifies all three deleted tables **ERASE**
   under ruling 3 — `journey_observations` is *"The single clearest erase in the set."*

**Audit evidence is not destroyed, and that was checked rather than asserted.**
The tables the deletion rulings RETAIN or ANONYMIZE are exactly the ones this
function never deletes from: `journey_revocation_jobs`
(`RETAIN_LEGAL_SECURITY` — *"DELETION AUDIT EVIDENCE"*), `journey_retention_health`,
`journey_shadow_qa_reports`, and the cohort-assignment / session-issuance /
stage rows, which are **updated to revoked, not removed**. Ground truth is a
30-day-bounded per-subject QA record, not a ledger.

### The qualification is the real predicate, not `WHERE true`

`WHERE true` — which is what 2965 legitimately used, against a TEMP table
private to its own session — is **wrong here**, and is not used. These are
real, shared, person-level tables. The stop's scope already had a name written
into this very function: its last statement scopes the session end to
`journey_purpose = 'journey_observation_v1'`. The deletes now use the same one.

That is not a tautology. `location_sessions` also holds `live_share`,
`trip_check_in` and `auto` sessions; a row attached to one of those is not this
stop's to erase and now survives it. The predicate selects every row *today*
only because these tables currently hold nothing but programme data — a property
of the data, not of the predicate.

`journey_segment_revisions` takes a **second** clause. It is the one table of
the three with **no foreign key** on `location_session_id` (its only FKs are
`user_id → profiles CASCADE` and `supersedes_id → self`), so a revision could
outlive its session row; the participant clause
(`user_id IN (SELECT user_id FROM journey_shadow_cohort_assignments)`) closes
that hole. The other two are `NOT NULL` with `ON DELETE CASCADE`, so the
session-purpose clause alone is complete for them.

### Atomicity was kept, deliberately

The alternative — let the revocations commit and queue the erasure — was
rejected. A stop that swallows an erasure failure and returns a success payload
tells an admin that personal data is gone when it is not, which is the
silent-partial-success mode this repo keeps removing. Kept atomic, the caller
gets the whole stop or an error it can retry, never a false success. Atomicity
was only unsafe *before* because erasure was guaranteed to raise.

### Shape: top-level replacement, and the certify trap AVOIDED

2965's surgery pattern sprang `certify:migrations` stage 4 twice (see *"A TRAP IN
`certify:migrations` THAT 2965 SPRANG"*). 2976 avoids **both** halves:

— and #516 has since made the reasoning exact, which also corrected what this
section used to claim. Stage 4 does **not** re-run "every `DO` block": it
collects only blocks `isAssertionOnlyDoBlock()` accepts, then holds back the
ones `isPreconditionDoBlock()` recognises. So of 2976's three blocks:

| block | contains | stage 4 |
|---|---|---|
| `$pre$` | assertions only, tagged a precondition | **held back** by #516 |
| `$mig$` | the guarded apply, via `EXECUTE` | **never collected** — not assertion-only |
| `$post$` | assertions only, not a precondition | **re-run**, and it tolerates every state the file can leave |

`$pre$` is nonetheless written to tolerate the post-state as well — it accepts
the pre-image *and* the post-image and returns quietly on the latter, raising
only on an unrecognised body — so it is correct inside the applier's own
transaction on a second apply, rather than relying on #516 to excuse it.

This is asserted, not asserted-about: `journeyShadowGlobalStopDeleteScope.test.ts`
case (7) **imports** `isAssertionOnlyDoBlock` and `isPreconditionDoBlock` from
`src/scripts/lib/migrationSqlBlocks.ts` and classifies 2976's real blocks with
them. An earlier version of that test *replicated* those functions, because they
were unreachable inside `certifyMigrations.ts`; #516 lifted them out precisely so
they could be exercised, so the copy is gone.

Spelling the definition out in full is also the point: **a live object no file
describes is its own defect, and is half of why this happened.** The safety of
replacing rather than patching comes from the `$pre$` **md5 gate** — the body is
replaced only if what is installed is byte-for-byte the body the file was
written against (`05e711b9fb218e42171988c1c56b8d26`, 2891 bytes, captured
verbatim in `artifacts/api-server/src/test/fixtures/global_journey_shadow_stop_v1.preimage.sql`).

### Applied to production 2026-09-21, and verified independently

Recorded in `schema_migration_ledger` with `applied_by='manual'` and the file's
real SHA-256. **That checksum has since been re-recorded**, and deliberately so:
the chain-replayability repair above changed the file, so the sha256 on the row
(`b28ddcb9…`) no longer named any file on `main`. It is now
`3c080a723b9adf06f7c16dacf157837384877a6b5afa0baba9dfd25ca1d67437`, with the
supersession, the old value and the reason appended to the row's own `notes`.

**A ledger row naming a checksum no file has is the exact failure mode this
document keeps cataloguing**, so it was corrected rather than left to rot — and
the correction is a metadata write only. **No DDL was run on production for it.**

**What changed is the migration, not the object**, and that is measured rather
than asserted. Production still reads `md5(pg_get_functiondef)` =
`ff476d8897d0ffac32e439800edc33e9`, length **4218**, `proacl`
`{postgres=X/postgres,service_role=X/postgres}` — identical to what the row
recorded on apply. The *repaired* file, replayed onto a local PostgreSQL 16.13
carrying the captured pre-image, produces **exactly those bytes**, so the new
file text still describes the installed object byte for byte.

**Delivery differences, stated rather than implied:** the Management API supplies
its own transaction, so the file's self-wrapped `BEGIN;`/`COMMIT;` was omitted
from the text sent; the file's long evidence header was abridged in transit; and
the ledger checksum hashes the **file on disk**, not the text the API received.

Verified **independently of the migration's own postconditions**: `0` unqualified
deletes (was 3), `4` `journey_purpose` scope references, `0` tautological `WHERE`
clauses, participant clause present, exactly `1` overload, signature still
`(p_actor uuid)`, `SECURITY DEFINER` with `search_path=''`, ACL
`{postgres=X/postgres,service_role=X/postgres}`, `anon` and `authenticated`
refused `EXECUTE`.

**The stop was NOT invoked on production.** All journey tables remain at 0 rows.

### What was proven, and what was NOT

The reproduction was run on the local disposable PostgreSQL under an **armed**
guard — not on plain PostgreSQL, which is the trap that let 2963 through.

| | result |
|---|---|
| pre-image body, guard armed | raised *"DELETE requires a WHERE clause"*, **whole stop rolled back**: flags still on, cohorts still live, sessions still open |
| repaired body, guard armed | completed; flags 0, stages 0, live assignments 0, live issuances 0, open sessions 0 |
| scoping | exactly the 3 deliberately out-of-scope rows survived; the orphaned segment revision was caught by the participant clause |
| authorization | `anon` and `authenticated` refused at runtime (*permission denied for function*); a non-admin actor refused even via `service_role` |

**And it transfers to production as evidence rather than inference:** the local
database and production now carry the **same bytes** —
`pg_get_functiondef` md5 `ff476d8897d0ffac32e439800edc33e9`, length `4218`, on
both. Production was separately confirmed to run
`session_preload_libraries = supautils`.

**NOT PROVEN, and not claimed.** The local guard is an **effect** proxy, not the
real syntactic one. `supautils`' `safeupdate` refuses a DELETE whose parse tree
carries no qualification — whether or not the table has rows — and it fires on
statements executed *inside* a plpgsql function. Plain PostgreSQL offers no hook
that can see an inner statement's text, and `safeupdate` is **not an installable
extension** (`pg_available_extensions` returns nothing matching). The guard used
instead raises the same message when a single DELETE empties a table that had
rows, in a fixture seeded so that a correctly-scoped delete leaves rows behind.
That establishes the rollback behaviour, the scoping and the authorization; it
does **not** establish that this specific `safeupdate` build accepts this
specific predicate.

**And the Management API proves nothing about the guard** — confirmed by direct
probe on `portava-ci`, not assumed: with `SET safeupdate.enabled = 'true'` an
unqualified `DELETE` **SUCCEEDED**, deleting every row. That is the exact mistake
that cost this project a production outage on 2026-09-21, and no check run there
is presented here as evidence about a guarded session.

**`portava-ci` could not rehearse this at all**: the function does not exist
there (`count(*)` over `pg_proc` is **0**, verified 2026-09-21), so the
sufficiency argument rests on the byte-identity above rather than on a CI suite.

That absence was first written up here as *the design working* — `2976`'s
precondition **refused**, *"global_journey_shadow_stop_v1 is absent … will not
create one from nothing."* **That reading was half right, and the wrong half
was a defect.** See below.

### The refusal on an absent object was ALSO a chain-replayability defect

**The invariant:** every file in the canonical chain must replay cleanly onto a
database built from that chain. A migration that **aborts** the replay is broken
however right it is about production, because it stops every later file running.

2976 failed that, and the failure was not hypothetical — CI caught it:

    ##[error]local-db: 2976_journey_shadow_global_stop_delete_scope.sql failed
             and is not in KNOWN_UNREPLAYABLE.json
    ERROR: 2976: public.global_journey_shadow_stop_v1 is absent.

The object is absent from a chain-built database **by construction**: it was
authored in `2127` SECTION 9 on a branch that never merged, so no file in the
chain creates it. The same abort would have hit `live-db.yml`'s apply to
`portava-ci` after merge, turning `main` red for the same reason.

**The fix is a quiet skip, in all three blocks, from one observation.** Each
block re-derives the same catalog fact itself, so the skip and the assertions
can never disagree about what happened:

| block | on an absent object |
|---|---|
| `$pre$` | `RAISE NOTICE`, `RETURN` |
| `$mig$` | `RAISE NOTICE`, `RETURN` — so nothing is created from nothing, and the `REVOKE`/`GRANT`/`COMMENT` cannot raise either |
| `$post$` | `RAISE NOTICE`, `RETURN` — there is nothing to assert |

**A postcondition that fires on a deliberate no-op is the same class of false
failure as the `certify:migrations` `$pre$` trap** — a guard reporting a
migration that worked as a migration that broke. That is why `$post$` had to
move too, and why it skips on the *same* observation rather than a second one.

**What is deliberately NOT weakened.** *Absent → skip* and *present but
unrecognised → refuse* are different branches and stay different. If the
function exists but its body is neither the recorded pre-image nor the
post-state, `$pre$` still **raises** and still refuses to overwrite a body it has
not read. The md5 gate is untouched; the header's reasoning about not creating
the object from nothing is still true, and is now enforced by the `$mig$` gate in
behaviour rather than by an abort.

### The auditor's claim metadata had to follow the no-op

Making 2976 conditional made its **claim metadata wrong**, and `audit:schema`
(`auditMigrationsVsLive.ts`) caught it against portava-ci:

    ✖ 2976_journey_shadow_global_stop_delete_scope.sql
        missing function global_journey_shadow_stop_v1

The auditor is name-keyed to text: it reads the `CREATE OR REPLACE FUNCTION`
inside the guarded `$mig$` block and records an **unconditional** promise that
the object exists live. After the repair that promise is false on any
chain-built database — 2976 applies, correctly no-ops, and creates nothing.
**The migration was right and the claim was wrong.**

**Neither existing exemption was honest.** `SKIP_FILES` means *"superseded or
known-drifted"* and prints exactly that; 2976 is current, correct and applied.
The `ALLOWLIST` means *"the object does not exist and live deliberately
differs"*, permanently — but the object **does** exist in production, which is
the database whose ACLs are worth guarding. So a third category was added with
an accurate name, `CONDITIONAL_CLAIMS`: *a claim a migration makes only when a
precondition holds in the target database.*

**The condition is deliberately not "is the function there".** That shortcut is
circular — it reduces to *never report this object missing* and would stop the
auditor noticing if someone **dropped the stop on production**. The condition
keys instead on something 2976 never creates and cannot fake: the programme's
own tables, authored by 2127 alongside the function. Measured 2026-09-21:

| database | journey tables | effect |
|---|---|---|
| production | all 9 present | claim **enforced in full** — a dropped stop is drift |
| portava-ci | **0** present | programme never installed; nothing to audit |

`some`, not `every`: the exemption applies only when the programme is wholly
absent, so losing one table does not buy an escape from the audit.

Like 2481's posture skip, **it expires by itself.** If 2127 ever merges and the
tables land on portava-ci, the claim is enforced there again with nobody
remembering this entry. And a **staleness assertion fails the run** if an entry
matches no claim — a dead exemption is how a real gap gets carried for months.
Every non-applying claim is printed, never silently dropped.

The decision lives in `src/scripts/lib/conditionalClaims.ts` rather than inside
the auditor, because that script's first import is the read-only Supabase front
door and exits 2 without credentials — so nothing in it can be imported and
asserted on. `conditionalClaimAudit.test.ts` covers both databases' shapes, and
case (3) pins the part that matters: **programme installed + stop missing must
still fail.**

**Why not `KNOWN_UNREPLAYABLE.json`.** That registry exists and 2976 would have
been accepted into it. It was rejected for two reasons. Its own `_rule` says an
entry is *"a fact about the replay, not permission to ignore the file"* — and
this failure was avoidable, not inherent. And it is read only by
`scripts/local-db/up.sh`: an entry would have silenced the throwaway CI job while
leaving the `portava-ci` apply to abort exactly as before. **It would have hidden
half the defect.**

**Proven on a real PostgreSQL 16.13**, all four branches, and the original
failure reproduced first:

| database state | original 2976 | repaired 2976 |
|---|---|---|
| function **absent** | `ERROR: … is absent` (exit 3) | 3 × `NOTICE`, `COMMIT`, exit 0, function still absent |
| **pre-image** installed (md5 `05e711b9…`, 2891) | — | applies; installed body is **md5 `ff476d88…`, 4218 — byte-identical to production** |
| **post-state** (re-apply) | — | `NOTICE: already applied`, exit 0, bytes unchanged |
| **unrecognised body** | — | `ERROR: … REFUSING rather than overwriting` (exit 3) |

The pre-image fixture reproducing production's exact `pg_get_functiondef` md5 on
a *local* PostgreSQL 16 is itself the check that the capture is faithful.

### Still open

- **The programme's TypeScript never landed.** `routes/adminJourney.ts` and
  `services/journey/JourneyShadowRolloutService.ts` exist only on
  `fix/rls-hardening-signin-flake`. Until one of them is merged, the repaired
  stop has **no caller** — the RPC is reachable only by hand through
  `service_role`. Porting or retiring that branch is an ownership decision, not
  this lane's to take. **2976 deliberately does not retire the function**: the
  contract for retiring it is a verified canonical replacement covering its
  callers, and there is none.

  Bringing the object into the repository made it visible to
  `check:security-definer-oracles`, which had never seen it, and it failed — a
  SECURITY DEFINER function nothing references. **That finding is correct and is
  now ledgered**, not silenced: `src/scripts/SECURITY_DEFINER_ORACLES.json` gains
  a `PENDING-OWNER` entry. The check's standing warning — that Supabase default
  privileges leave `EXECUTE` with `anon` and `authenticated` — **does not hold
  here**, and the entry says so with the measurement: production's `proacl` reads
  exactly `postgres=X/postgres | service_role=X/postgres`, and
  `has_function_privilege` returns `anon` **false**, `authenticated` **false**,
  `service_role` **true** (2026-09-21). So it is not reachable with a user token
  and answers nobody's authorization question. A **`REVOKE` was not** used as the
  fix — the check forbids it, and it was already done anyway.

  One thing that entry records is stronger than its neighbours': a fresh replay
  of the chain does not produce a narrowly-granted function, **it produces no
  function at all** (see the no-op above). Production is the only database that
  has it.

  **The test must not manufacture a caller for it.** That check resolves a
  reference edge from any quoted `"<name>"` token in `src/`, so a test asserting
  *about* this function can accidentally register as something *calling* it —
  the weakest reference kind, and the one the check's own report calls "the one a
  stale test fixture produces". `journeyShadowGlobalStopDeleteScope.test.ts`
  therefore writes that one pattern's quotes as `\x27`, with the reason in a
  comment beside it. Suppressing the finding by accident would have been worse
  than the finding.
- **The rest of 2127 is still out-of-band.** This lane brought ONE object into
  the repository. The other ~30 `journey_*` functions in production, and the nine
  tables, remain described by no file on `main`.

### Re-establish any of this independently

    -- against production
    SELECT md5(pg_get_functiondef(p.oid)), length(pg_get_functiondef(p.oid))
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'global_journey_shadow_stop_v1';
    -- expect ff476d8897d0ffac32e439800edc33e9 / 4218

    SELECT has_function_privilege('anon','public.global_journey_shadow_stop_v1(uuid)','EXECUTE'),
           has_function_privilege('authenticated','public.global_journey_shadow_stop_v1(uuid)','EXECUTE'),
           has_function_privilege('service_role','public.global_journey_shadow_stop_v1(uuid)','EXECUTE');
    -- expect false, false, true

    SELECT filename, applied_by, left(checksum, 12)
      FROM public.schema_migration_ledger
     WHERE filename = '2976_journey_shadow_global_stop_delete_scope.sql';
    -- expect applied_by='manual', checksum 3c080a723b9a (was b28ddcb90521 before the
    --        chain-replayability repair; the row's notes record the supersession)

---

## 2991 APPLIED TO portava-ci, AND WHY A PR CAN NEED THAT AT ALL

`audit:schema` went red on PR 521 with two missing columns:

    ✖ 2991_message_translations_confidence.sql
        missing column message_translations.confidence
        missing column message_translations.provider_version

**The failure was real and the code was fine.** The `schema drift` job runs
`db:apply-migrations:dry-run` — which writes nothing, by design, because a PR
must not mutate the shared CI database as a side effect of being opened — and
then runs `audit:schema`, which measures the *live* schema. So a PR that adds a
migration file fails its own audit until somebody applies it. The dry run says
so in the same log, one step earlier:

    Would apply 2 migration(s), IN THIS ORDER:
        1. 2991_message_translations_confidence.sql   [shape=unwrapped]
        2. 2998_nearby_reachable_flag.sql             [shape=unwrapped]

> **The file quoted above has since been renumbered to
> `2990_nearby_reachable_flag.sql`** (2026-09-23, at the integration of PR 525 /
> PR 524, which brought a `2998_story_retention.sql` onto `main` and made 2998 a
> collision). The transcript is left EXACTLY as the dry run printed it, because
> it is a record of what a tool said on a date, not a description of the tree —
> rewriting a log to match a later rename is how a record stops being evidence.
> The renumbered file's content is byte-identical apart from its own header
> line, it is applied to no database, so no ledger row and no checksum moves,
> and the order shown above is the only thing the rename changes: 2990 now sorts
> BEFORE 2991. That is harmless here and was checked rather than assumed — the
> file inserts one `public.feature_flags` row and reads nothing 2991 creates.

Only 2991 was reported missing: 2998's claimed objects already exist on CI, so
it is pending in the LEDGER sense and satisfied in the OBJECT sense — the exact
distinction the inventory work exists to keep apart, and the reason "pending"
and "missing" are two different counts in that log.

**What was done.** 2991 applied to **portava-ci (`hwokxgbmezheskbzskfr`) only**,
via the Supabase MCP, and ledgered with `applied_by='manual'` and a note that
records the discrepancy between the executed text and the committed file: the
outer `BEGIN`/`COMMIT` were dropped because the MCP call supplies its own
transaction, and the header comment block was not re-sent. The checksum in the
ledger is of the committed file, which is the convention 2966 and 2976 set.
Both the `$pre$` and `$post$` blocks ran inside that transaction and passed, and
the result was re-verified independently afterwards rather than taken from the
migration's own say-so.

**Production was not touched.** `ajrurzioarfkagpuxfnb` does not have these two
columns and does not need them yet: nothing deployed writes a confidence reading,
and `upsertTranslation` retries once without both columns on the undefined-column
refusal, so an unapplied 2991 degrades T242 to "treat every translation as
not-certain" rather than breaking translation. That is the migration's own stated
design, not a concession made here — and it is why T240 and T242 stay `W`.

### Re-establish independently

    -- against portava-ci
    SELECT column_name, is_nullable, column_default
      FROM information_schema.columns
     WHERE table_schema='public' AND table_name='message_translations'
       AND column_name IN ('confidence','provider_version');
    -- expect two rows, both is_nullable='YES', both column_default NULL

    SELECT pg_get_constraintdef(c.oid)
      FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
      JOIN pg_namespace n ON n.oid=t.relnamespace
     WHERE n.nspname='public' AND t.relname='message_translations'
       AND c.conname='message_translations_confidence_check';
    -- expect CHECK (((confidence IS NULL) OR (confidence = ANY (ARRAY['high'::text, 'low'::text]))))

    SELECT filename, applied_by, left(checksum, 12)
      FROM public.schema_migration_ledger
     WHERE filename = '2991_message_translations_confidence.sql';
    -- expect applied_by='manual', checksum 5af2de56c5da

**The postcondition that forbids a DEFAULT is not boilerplate.** The table held
0 rows on CI when this was applied, so nothing was backfilled and nothing could
be invalidated — but the same apply against a populated database leaves every
historical row NULL, which is the one true statement available about a reading
nobody took. A default would have asserted, of every one of those rows, that
somebody measured it.

> **Both sections below were appended independently on 2026-09-23** — this one
> by the branch that applied 2991, the next by PR #526 for 2998. They document
> DIFFERENT migrations to the same database and neither supersedes the other,
> so the merge keeps both rather than choosing. Read together they also close a
> loop: #526's section records that `certify:migrations` failed at STAGE 1 on
> ledger parity, naming `2966` and `2991` as rows whose files are not on `main`.
> Those two files are THIS branch's, and that stage-1 failure clears when it
> merges — which is the same fact this section's own paragraph states from the
> other end.

## `2998_story_retention.sql` — applied to `portava-ci` 2026-09-23; applied to production by hand afterwards (corrected 2026-10-17, see Production)

The owner-archive retention unit: `stories.deleted_at` with the trigger that
freezes it, the `story_purge_queue` ledger, `job_health.last_success_at`, and
three indexes. Merged to `main` as `6f7d51977` (PR #524) and applied by the
push run that followed.

| | `portava-ci` | production |
|---|---|---|
| `2998_story_retention.sql` | **applied** 2026-09-23 00:20:26 UTC | **not applied** |

Ledger row: `applied_by='ci'`, a real 64-character sha256, written inside the
same transaction as the migration.

### Read this before reading "applied" as "certified"

`certify:migrations` **did not certify this apply.** It failed at **STAGE 1
(ledger parity)** and, by its own rule, ran none of the stages after it — so
its stage 4, which re-runs each migration's own postconditions after the
commit, never executed for 2998.

The stage-1 failure is **not about 2998**. It names two ledger rows whose files
are not in `src/migrations/` on `main`:

    • 2966_telegraph_history_bound_close.sql   (applied_by=manual)
    • 2991_message_translations_confidence.sql (applied_by=manual)

    582 file(s) on disk, 584 ledger row(s) on hwokxgbmezheskbzskfr

Both were hand-applied from another branch (PR #521) and clear when it lands.
They have been failing this gate on `main` since before 2998 existed.

### What was established instead, and how

Two independent readings, because "the apply step exited 0" is a claim about a
request rather than about a database:

1. **`audit:schema` passed on `main`**, in the same job, immediately after the
   apply — *"Audited 578 migration files, 6554 claimed objects. ✔ Live schema
   contains every object claimed by the migrations."* This is the check that was
   RED on every #524 PR run, naming 2998's eight missing objects. It is the
   independent auditor, not the applier reporting on itself.

2. **2998's own postcondition block was re-run against `portava-ci`** — the
   thing certify stage 4 would have done — and all nine held: the column, the
   trigger's existence, its coverage of *both* INSERT and UPDATE, the freeze
   function reading `OLD.deleted_at`, the table, `job_health.last_success_at`,
   all 14 queue columns, the absence of any foreign key on the queue, and no
   `state='deleted'` row without a clock.

   A block that raises nothing is indistinguishable from a block that ran
   nothing, so a **negative control** was run through the same path: a variant
   demanding 99 `deleted_at` columns failed loudly with
   `P0001 ... (found 1 columns, demanded 99)`. The silent pass above is
   therefore a pass.

### Production

Not applied, and **not** applied as a side effect of anything here: the
repository's applier refuses the production ref by construction, and
`live-db.yml` gates the apply on `github.ref == 'refs/heads/main'` against the
sanctioned CI project only.

Production state, read 2026-09-23 00:14:40 UTC — `story_purge_queue` absent,
`stories.deleted_at` absent, `job_health.last_success_at` absent; `stories`,
`story_views`, `story_reactions` and `story_replies` all **0 rows**. **Correction (2026-10-17): this is no longer production's state.** 2998 was applied to production by hand afterwards (2026-09-25 per `artifacts/api-server/src/scripts/checkProductionDrift.ts`'s `story_purge_queue` note). Production's `schema_migration_ledger` holds a `manual` row for `2998_story_retention.sql` whose checksum is this file's sha256 (read-only, 2026-10-17), and a read-only catalog check on 2026-10-17 found `stories.deleted_at`, `story_purge_queue` and `job_health.last_success_at` all present. `production-applied-migrations.json` still has no row for it, so the column scan records the three names as a dated observation (`artifacts/api-server/src/test/fixtures/productionCatalogObservations.json`; `docs/ops/production-unapplied-schema-reads-20261017.md`).

Deploying `main` ahead of this apply is safe, and the reason is narrower than
"the job reports a failure" — it is an **order**. `enqueueDueStories` runs
first and its second query names `deleted_at`; PostgREST answers 42703 and the
throw aborts the pass before `purgeExpiredEngagement` is reached, so no viewer,
reaction or reply row is deleted on a database with no purge ledger behind it.
That ordering is now pinned by a test (`storyRetention.test.ts`, "aborts before
deleting any engagement row when deleted_at is not in the database"), which was
mutation-tested by swapping the two calls.

### Rollback

    DROP TRIGGER IF EXISTS stories_freeze_deleted_at_trg ON public.stories;
    DROP FUNCTION IF EXISTS public.stories_freeze_deleted_at();
    DROP INDEX IF EXISTS public.stories_deleted_at_idx;
    DROP TABLE IF EXISTS public.story_purge_queue;
    ALTER TABLE public.stories    DROP COLUMN IF EXISTS deleted_at;
    ALTER TABLE public.job_health DROP COLUMN IF EXISTS last_success_at;
    DELETE FROM public.schema_migration_ledger WHERE filename = '2998_story_retention.sql';

Nothing here destroys user data on either database as they stand. It is written
down because a migration whose reversal has not been written down is not ready
to apply — not because reversal is anticipated.

### Re-establish any of this independently

    SELECT filename, applied_by, applied_at, length(checksum)
      FROM public.schema_migration_ledger
     WHERE filename = '2998_story_retention.sql';
    -- portava-ci: applied_by='ci', 2026-09-23 00:20:26.913608+00, 64

    SELECT to_regclass('public.story_purge_queue'),
           (SELECT count(*) FROM information_schema.columns
             WHERE table_schema='public' AND table_name='story_purge_queue');
    -- portava-ci: story_purge_queue, 14   |   production: NULL, 0

## `3001_highlight_kernel_admits_unhide.sql` — REHEARSED on a throwaway database; applied to `portava-ci` 2026-09-26 (see the batch entry below), NOT to production

Recorded here because a migration that exists and has been executed somewhere
should be findable from this document, and because census-highlights-memories
§Y's staleness entry points at this file for the rehearsal. It is **not** an
application record: there is nothing to record on either database.

**What it is.** A `CREATE OR REPLACE` of `public.highlight_kernel_execute(jsonb)`
that makes the §17 applier admit `UNHIDE_HIGHLIGHT`. The body is 2993's, derived
mechanically from that file rather than retyped, with exactly two edits: the
accepted-type list gains the command name, and a new branch clears
`archived_at`, emits `highlight.hidden`, and recomputes `to_state` as `EXPIRED`
when the Highlight's own expiry has passed and `ACTIVE` otherwise.

**Why a new file rather than an edit to 2993.** 2993 travels on PR #523 with
2992 and 2994 as a byte-identical rehearsed set; editing it would invalidate
that rehearsal and mean re-rehearsing a pull request instead of adding a file.
3001 leaves it untouched.

**Why the number is 3001.** 2100-2999 was full — `main` held prefixes to 2997
and both 2998 and 2999 were claimed by unmerged branches. PR #527 extended
`NEW_NUMERIC_PREFIX_RE` to admit 3000-3999 hours earlier, for unrelated reasons;
3000 is #527's own, and 3001 is the first slot above 2993 that has ever been
legal. The band rule is in
`artifacts/api-server/src/scripts/migrationPrefixRules.ts:58#NEW_NUMERIC_PREFIX_RE`
and is written up in `docs/architecture/10_Database_Architecture.md`.

### The rehearsal

Replayed against a real PostgreSQL 16 carrying the baseline plus the canonical
chain, using `artifacts/api-server/scripts/local-db/up.sh` on an isolated
database — executed, not read:

| probe | result |
| --- | --- |
| `UNHIDE_HIGHLIGHT` on a hidden Highlight | `ok=true`, `archived_at` **cleared** |
| the event it wrote | ONE row, `type='highlight.hidden'`, `command_type='UNHIDE_HIGHLIGHT'` |
| outbox | one row |
| `to_state` on an unexpired Highlight | `ACTIVE` |
| `to_state` on an **expired** Highlight | `EXPIRED` — expiry survives un-hiding |
| the same idempotency key twice | second answers `duplicate=true` |
| `PUBLISH_HIGHLIGHT` (negative control) | still `MEMORY_COMMAND_UNKNOWN_TYPE` |

The rehearsal refused the file twice before accepting it, both times for a
defect in the file rather than in the database, and both are worth carrying
forward:

1. The postconditions created a probe Highlight. `highlights.media_url` is
   `NOT NULL` and `owner_id` references `profiles`, which references
   `auth.users` — a "simple" fixture is a three-table chain. They were rewritten
   in 2993's own idiom, which probes REJECTION paths and the catalog and creates
   no rows at all.
2. A postcondition asserting that `highlight.unhidden` appears nowhere in the
   installed function **failed on its own explanatory comment**, because
   `pg_get_functiondef` returns comments. It now matches the assignment
   (`v_event_type := '…'`) rather than the bare name.

### Rollback

    -- 3001 REPLACES a function; it creates and drops nothing else. The rollback
    -- is to re-run 2993, which restores the previous definition verbatim.
    \i artifacts/api-server/src/migrations/2993_highlight_command_boundary.sql
    DELETE FROM public.schema_migration_ledger
     WHERE filename = '3001_highlight_kernel_admits_unhide.sql';

Nothing here destroys user data: `CREATE OR REPLACE` on a function touches no
row, and the only `UPDATE` in the new branch is the one that clears
`archived_at` for the Highlight a caller named.

### Re-establish this independently

    SELECT filename FROM public.schema_migration_ledger
     WHERE filename IN ('2993_highlight_command_boundary.sql',
                        '3001_highlight_kernel_admits_unhide.sql');
    -- portava-ci: 0 rows   |   production: 0 rows

**SUPERSEDED 2026-09-26 — both are now applied to `portava-ci`; neither to
production.** The statement above was true when written (2026-09-23) and the
re-establish query then returned 0 rows on both databases. It now returns
`2993` and `3001` on `portava-ci` (both `applied_by='manual'`, real sha256) and
still 0 rows on production. The ordering claim stands and was exercised: 2993
went at 06:07:25 UTC and 3001 at 06:11:15 UTC, and 3001's own precondition was
what would have refused the reverse. The full record is the batch entry below.

## 2026-09-26 — nine migrations applied to `portava-ci` under owner decision A; NOT to production

Owner decision, quoted: *"Choose option A for portava-ci only, conditional on
the running node:test suite passing."* The condition was met first —
`api-server · node:test suite` on `8679f5cc9` concluded **success** — and then
the nine were applied in dependency order, one transaction each, stopping at
the first failure. There was no failure.

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `2977_layover_maturity_gate_flag.sql` | **applied** 05:57:19 UTC | not applied |
| `2981_layover_event_ingest_flag.sql` | **applied** 05:59:41 UTC | not applied |
| `2986_layover_sessions_fanout_indexes.sql` | **applied** 06:02:02 UTC | not applied |
| `2990_nearby_reachable_flag.sql` | **applied** 06:03:57 UTC | not applied |
| `2992_layover_decision_record_and_operational_tables.sql` | **applied** 06:05:51 UTC | not applied |
| `2993_highlight_command_boundary.sql` | **applied** 06:07:25 UTC | not applied |
| `2994_memory_relations_and_outbox_consumer.sql` | **applied** 06:08:54 UTC | not applied |
| `2999_trust_profiles_nullable_scores.sql` | **applied** 06:10:00 UTC | not applied |
| `3001_highlight_kernel_admits_unhide.sql` | **applied** 06:11:15 UTC | not applied |

Ledger rows: all nine `applied_by='manual'`, a real 64-character sha256 of the
file bytes, written inside the same transaction as the migration. `notes`
carries `sha=2efbd91ec…`, the tree the files were read from, and
`owner-decision=A-2026-09-26`. The ledger went from 590 rows to 599. The 2481
row (`applied_by='ci'`, 2026-09-09) was not touched; it is deliberate and
load-bearing, as `auditMigrationsVsLive.ts` records.

### How they were applied, and the one way it differs from `db:apply-migrations`

The Management-API token the runner needs is not available from the
environment that did this, so the runner binary did not execute. Everything
the runner *decides* was done by the runner's own exported functions —
`classifyMigration` (all nine classified `unwrapped`, 2999 `bare`; no
refusals), `checksumOf`, and `buildApplyStatement`, which wraps body + ledger
row in one `BEGIN … COMMIT` — and the byte-exact statements those produced were
sent to the same endpoint the runner targets,
`api.supabase.com/v1/projects/<ref>/database/query`, through a different
client. The transport is the only difference. Nothing was hand-edited.

Every one of the nine carries its postconditions **inside** the transaction
(the runner classified no post-COMMIT tail), so the only outcomes possible
were `applied` or a full rollback with no ledger row. `postcondition-failed`
could not occur.

### What was verified after each file, and after all nine

**Per file, read from the catalog immediately after the commit** — not from
the apply reporting on itself: 2977/2981/2990 each one flag row, `false`; 2986
both partial indexes; 2992 five tables, five columns on
`layover_certified_computations`, the immutability function, eight indexes,
three triggers, the gate row `false`; 2993 `highlight_id` on all four kernel
tables, `highlight_kernel_execute`, the owner policy, the audit index, all
four constraints, `memory_id` nullable on `memory_domain_events`, and **zero**
probe audit rows left behind; 2994 `memory_relations` with RLS on, all four
functions, `locked_until`, four indexes, the owner policy, the owner-match
trigger, and zero leased outbox rows; 2999 ten columns nullable **and**
default-less, `public_level` still `NOT NULL`, `trust_profiles` still 0 rows
(the NULL-insert probe rolled itself back); 3001 the installed function has a
`WHEN 'UNHIDE_HIGHLIGHT'` branch.

**Certification, the two halves `certify:migrations` would have run.** Its
STAGE 1 (ledger parity) it cannot pass on this branch for reasons unrelated to
these nine (see the 2998 entry above), so the two stages that matter were run
by hand against `portava-ci`:

* **STAGE 2 equivalent — objects.** Every object `audit:schema` named on
  `8679f5cc9` was queried by name: 6 tables, 10 columns, 15 indexes, 6
  functions, 2 policies, 4 triggers = **43 of 43 present**. (`audit:schema`'s
  "44" counts `highlight_kernel_execute` once for 2993 and once for 3001.)
* **STAGE 4 equivalent — postconditions re-run after commit.** 2992's block
  (catalog-only by design, the largest of the nine) was executed standalone
  and all ten assertions held.
* **Negative control**, because a block that raises nothing is
  indistinguishable from a block that ran nothing: 2999's postcondition 4 was
  copied with its sense inverted (demanding `public_level` be nullable) and
  run the same way. It failed loudly — `P0001: NEGATIVE CONTROL BIT:
  public_level is NOT NULL (true)`. The silent passes above are therefore
  passes.

**Flags after the apply**, read rather than assumed: `layover_maturity_gate_enabled`,
`layover_event_ingest_enabled`, `nearby_reachable_enabled`,
`layover_decision_persistence_enabled`, `memory_kernel_enabled` all `false`;
`trust_engine_enabled` has no row, which `isFlagEnabled` reads as false. Nothing
was enabled. No scope was granted.

### Production

Not applied, and not applied as a side effect. Read 2026-09-26 06:12 UTC:
0 of the nine in the ledger, `layover_time_budgets` and `memory_relations`
absent, `trust_profiles.overall_score` still `NOT NULL`, 0 of the four new
flag rows, ledger total 469.

**2999 and production, stated plainly because the order is load-bearing:** this
branch's `TrustScoreService.computeCategoryScore` returns `null` where `main`
returns `50`. Against production's schema that write raises 23502. It does not
raise today only because `trust_engine_enabled` has no row there. 2999 must
reach production before anything enables that engine.

### Rollback

Each file's own section, in reverse order; every table any of them touches was
at **0 rows** before and after, so none of these destroys data as the database
stands:

    -- 3001: re-run 2993's function body (a second CREATE OR REPLACE)
    -- 2999: for each of the ten columns —
    --   ALTER TABLE public.trust_profiles ALTER COLUMN <col> SET DEFAULT 50.00, ALTER COLUMN <col> SET NOT NULL;
    --   (fails if any NULL has been written by then; that failure is the point)
    -- 2994: DROP TABLE public.memory_relations; DROP FUNCTION memory_outbox_claim/_ack/_fail, memory_relations_owner_matches_source;
    --       ALTER TABLE public.memory_event_outbox DROP COLUMN locked_until;
    -- 2993: its REVERSIBLE BY block, in the order it gives
    -- 2992: UPDATE feature_flags SET enabled=false WHERE flag='layover_decision_persistence_enabled'  (already false)
    --       then DROP TABLE layover_outcomes, layover_checkpoints, layover_return_plans, layover_time_budgets, layover_constraints;
    --       ALTER TABLE layover_certified_computations DROP COLUMN snapshot_id, input_facts, source_refs, rules_applied, ledger_version;
    -- 2986: DROP INDEX IF EXISTS layover_sessions_airport_active_idx, layover_sessions_manual_iata_active_idx;
    -- 2977/2981/2990: DELETE FROM public.feature_flags WHERE flag IN (...)  -- rows this apply created, all false
    -- and for each: DELETE FROM public.schema_migration_ledger WHERE filename = '<file>';

### Re-establish any of this independently

    SELECT filename, applied_by, applied_at, length(checksum)
      FROM public.schema_migration_ledger
     WHERE notes LIKE '%owner-decision=A-2026-09-26%'
     ORDER BY filename;
    -- portava-ci: 9 rows, all manual, 64   |   production: 0 rows

    SELECT to_regclass('public.layover_time_budgets'), to_regclass('public.memory_relations'),
           (SELECT is_nullable FROM information_schema.columns
             WHERE table_schema='public' AND table_name='trust_profiles' AND column_name='overall_score');
    -- portava-ci: layover_time_budgets, memory_relations, YES   |   production: NULL, NULL, NO


## 2026-09-26 — 3311 and 3312 applied to `portava-ci` under owner decision A; NOT to production

The second batch under the same ruling as the nine above (*"option A for
portava-ci only"*), applied after the api-server suites these two files back
were green locally (sensingErasureRecompute 11/11, sensingReducedFeatures
16/16, ingest route 31/31, revocation reach 10/10, intelProjection 21/21).
Both files were written on branch `claude/sensing-completion-20260925` and are
part of PR #528; the blob ids below identify the exact bytes independently of
any later commit.

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3311_intel_snapshot_input_provenance.sql` (blob `519a76b21b…`) | **applied** 09:36:48 UTC | not applied |
| `3312_sensing_anon_contribution_features.sql` (blob `eec1b648a3…`) | **applied** 09:37:49 UTC | not applied |

Ledger rows: both `applied_by='manual'`, checksum = sha256 of the file bytes
(`63fe3ddd23…` and `f5096e928d…`), written inside the same transaction as the
DDL. `notes` carries the blob id, the branch and
`owner-decision=A-2026-09-26`. The ledger went from 599 rows to 601. The 2481
row was not touched.

### How they were applied — runner-identical, different transport

Same method as the nine: the runner's own exported functions from
`scripts/src/apply-migrations.ts` did the deciding. `classifyMigration`
classified both **`bare`** (no top-level transaction control; every
postcondition `DO` block sits inside the body, so it runs INSIDE the
`BEGIN … COMMIT` that `buildApplyStatement` wraps around it — the only
outcomes were `applied` or a full rollback with no ledger row).
`checksumOf` produced the digest and `buildApplyStatement` the statement.
That statement — comments intact this time, unlike the 3002/3003/3310
rehearsal whose ledger notes record the stripping — was sent byte-for-byte
through the Management-API query endpoint. `body === file` was asserted in
the build script before anything was sent.

### Verified from the catalog after each commit, not from the apply reporting on itself

**3311.** Both `intel_state_snapshots.input_observation_ids` and
`intel_state_snapshot_versions.input_observation_ids` read `_uuid`, `NOT
NULL`, default `'{}'::uuid[]`; both GIN indexes present by name; both column
comments present. `sensing_anon_contributions` still has **zero** columns
whose name contains `observation` — the anonymous store stays
provenance-free, which is 3311's own last postcondition and also §20's rule.

**3312.** All fifteen feature columns present and nullable (`int2`, `text`,
`bool` as the file declares); the three CHECKs
`sensing_anon_features_ranges`, `_enums`, `_acoustic_pair` present beside
2315's ten; **0 foreign keys**. The 2315 name checks (no account/device
handle, no lifecycle column) re-ran inside the transaction and held.

**Negative controls, because a block that raises nothing is indistinguishable
from a block that ran nothing.** Five inserts inside `DO` sub-blocks on
`portava-ci`, every one rolled back, row count 0 before and after:

| probe | outcome |
|---|---|
| `motion_energy_centi = 101` | refused: `violates check constraint "sensing_anon_features_ranges"` |
| `density_bucket = 'crowded'` | refused: `violates check constraint "sensing_anon_features_enums"` |
| `acoustic_energy_bucket` set, `acoustic_rhythm` NULL | refused: `violates check constraint "sensing_anon_features_acoustic_pair"` |
| legacy shape (no feature column at all) | **accepted**, then rolled back — a pre-3312 client still inserts |
| the full wire-contract shape (all fifteen) | **accepted**, then rolled back |

**Flags after the apply**, read rather than assumed:
`discovery_candidate_projection_enabled`, `intel_claim_projection_crowd`,
`media_evidence_enabled`, `memory_projection`,
`sensing_presence_context_enabled` all `false`. Neither file seeds or touches
a flag. No scope was granted.

### Production

Not applied, and not applied as a side effect. Neither file is in
production's ledger; `input_observation_ids` and the fifteen feature columns
are absent there. The writer behind 3311 (`lib/intelProjection`) falls back
to writing WITHOUT provenance on the schema-cache error and logs
`intel.projection.provenance_unavailable`; the reach then enumerates at
subject granularity. So deploying this branch's code ahead of 3311 degrades
provenance, it does not break projection. The ingest behind 3312 accepts a
contribution without `features` (every column is nullable), so a client ahead
of the server, or the server ahead of 3312, still inserts. Order for
production: `docs/ops/sensing-cutover-runbook.md`.

### Rollback

    -- 3312: db/rollback/2026-09-26-3312-sensing-anon-contribution-features-rollback.sql
    -- 3311: db/rollback/2026-09-26-3311-intel-snapshot-input-provenance-rollback.sql
    -- and for each: DELETE FROM public.schema_migration_ledger WHERE filename = '<file>';
    -- Every table either touches was at 0 rows on portava-ci before and after.

### Re-establish independently

    SELECT filename, applied_by, applied_at, length(checksum)
      FROM public.schema_migration_ledger
     WHERE filename IN ('3311_intel_snapshot_input_provenance.sql','3312_sensing_anon_contribution_features.sql');
    -- portava-ci: 2 rows, manual, 64   |   production: 0 rows

    SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND column_name='input_observation_ids') AS provenance_cols,
           (SELECT count(*) FROM pg_constraint WHERE conname LIKE 'sensing_anon_features_%') AS feature_checks;
    -- portava-ci: 2, 3   |   production: 0, 0

## 2026-09-26 — 3313, 3314 and 3315 applied to `portava-ci` under owner decision A; NOT to production

The third batch under the same ruling (*"option A for portava-ci only"*). All
three files were written on branch `claude/sensing-completion-20260925`
(PR #528). The blob ids identify the exact bytes independently of any later
commit.

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3313_sensing_publication_flag.sql` (blob `1d5b51f2f5…`) | **applied** 16:50:23 UTC | not applied |
| `3315_sensing_anon_surface_consent.sql` (blob `ace36c056c…`) | **applied** 16:51:14 UTC | not applied |
| `3314_memory_projection_claim_refs.sql` (blob `16563d02db…`) | **applied** 16:52:39 UTC | not applied |

Ledger rows: all `applied_by='manual'`, checksum = sha256 of the file bytes
(`4b6d3a231e…`, `648132eeea…`, `59f7a20c78…`), written inside the same
transaction as the DDL. `notes` carries the blob id, the branch and
`owner-decision=A-2026-09-26`. The ledger went from 601 rows to 604. The 2481
row was not touched (read back: `2481_sensing_sessions_option_a_issuer.sql`,
`ci`, `56c1244782e8…`).

### How they were applied

Same method as the two batches above: `classifyMigration`, `checksumOf` and
`buildApplyStatement` from `scripts/src/apply-migrations.ts` built each
statement, which was sent unchanged through the Management-API query endpoint.

- **3314 and 3315** classified **`bare`**. The statement is the whole file,
  comments intact, wrapped in `BEGIN … COMMIT` with the ledger insert inside;
  `body === file` was asserted before sending.
- **3313** classified **`unwrapped`**: the file carries its own `BEGIN;` and
  `COMMIT;`, so the runner takes the text between them and re-wraps it with the
  ledger insert. The header comments above the file's `BEGIN` are therefore
  not in the statement. Its postcondition `DO` block sits between the file's
  `BEGIN` and `COMMIT`, so it ran inside the wrapping transaction. The ledger
  note for 3313 says exactly this rather than "comments intact".

### Before 3314: the function it replaces was read from both databases

3314 replaces `project_user_memory_with_retraction`, last defined in the tree
by 2195. Replacing a function from a file is only safe if the live body is the
body the file starts from, so it was read first:

- portava-ci's live `prosrc` and production's live `prosrc` are both 2195's
  body (same declarations, flag check, `project_user_memory` +
  `project_inferred_preferences`, same retraction predicate), differing from
  the file only in whitespace. No later migration redefines the function
  (2200, 2963 and 2965 mention it; none replace it).
- After the apply, portava-ci's live `prosrc` md5 is `c12a0ff3cf71a233…`,
  length 1062, which equals the md5 of the text between `$fn$ … $fn$` in the
  3314 file. The deployed body is byte-for-byte the file's.

### Verified from the catalog after each commit

**3313.** `sensing_publication_enabled` present, `enabled = false`. Negative
control: inside a rolled-back sub-block the row was set to `true` and the
file's postcondition re-run; it raised `POSTCONDITION FAILED:
sensing_publication_enabled seeded ON …`. The row read `false` afterwards.

**3315.** `sensing_anon_contributions.surface_permitted` is `boolean`,
`NOT NULL`, default `false`, commented; still **0** foreign keys; 0 rows before
and after. Controls, each rolled back:

| probe | outcome |
|---|---|
| legacy shape, column not named | **accepted**; `surface_permitted` read `false` |
| `surface_permitted = NULL` | refused: `violates not-null constraint` |
| `surface_permitted = true` | **accepted**; read `true` |

**3314.** `memory_projections.claim_refs` is `_uuid`, `NOT NULL`, default
`'{}'::uuid[]`; `memory_projections_claim_refs_gin` present; the function is
executable by `service_role` only (anon and authenticated `false`);
`memory_events` has no `claim_refs`. The 16 existing memory rows all read an
empty `claim_refs`. Controls, all inside one rolled-back block against one
existing CI user:

| probe | outcome |
|---|---|
| a session memory carrying one ref; overlap query on that ref | finds **1** memory |
| the watermark pass (`project_user_memory_with_retraction(u, false)`) over a stale session memory and a stale city memory | session memory stays **active**; city memory **retracted** |
| `claim_refs = NULL` | refused: `violates not-null constraint` |
| `claim_refs = ARRAY['not-a-uuid']` | refused: `is of type uuid[] but expression is of type text[]` |

The watermark pass in that block reported 2 retracted: the probe's city row and
one existing row of that CI user that the projector did not re-affirm. The
second is 2195's pre-existing behaviour, unchanged by 3314. The block rolled
back; afterwards 16 rows, 0 retracted.

### 3313's status, and what green schema checks do not prove

Before this entry, 3313 had been applied **nowhere**, and PR #528's CI was
fully green on `bae9ea2d4`, including the live-DB job that reads portava-ci's
real schema. That is the evidence that the schema checks cannot see a flag
seed. `audit:schema` and `check:write-path-columns` read tables and columns;
3313 creates neither, only a `feature_flags` row. At runtime an absent row and
a `false` row also read the same, because `isFlagEnabled` fails closed. So
neither CI nor behaviour distinguishes "3313 applied" from "3313 never run".

The only proof that a flag-seed migration was applied is reading both:

    SELECT flag, enabled FROM public.feature_flags WHERE flag = 'sensing_publication_enabled';
    SELECT filename, applied_by, checksum FROM public.schema_migration_ledger
     WHERE filename = '3313_sensing_publication_flag.sql';
    -- portava-ci now: (sensing_publication_enabled, false) and (…, manual, 4b6d3a231e…)
    -- production:     0 rows and 0 rows

### Production

Not applied, and not applied as a side effect. None of the three files is in
production's ledger; `sensing_publication_enabled` has no row there;
`memory_projections.claim_refs` and `sensing_anon_contributions.surface_permitted`
are absent. Without 3314, the session memory writer refuses
(`claim_refs_unavailable`) rather than writing a memory without its lineage,
and the reach reports `memoryStore: "column_absent"`. Without 3315, the ingest
omits the column when a session lacks `surface`, which is every session under
today's consent, so it inserts unchanged; the publisher's cohort read filters
on the column and fails closed, publishing nothing. Order for production:
`docs/ops/sensing-cutover-runbook.md`.

### Rollback

    -- 3314: db/rollback/2026-09-26-3314-memory-projection-claim-refs-rollback.sql
    --       (refuses while any subject_type = 'experience_session' row exists)
    -- 3315: db/rollback/2026-09-26-3315-sensing-anon-surface-consent-rollback.sql
    --       (refuses while any row reads surface_permitted = true)
    -- 3313: db/rollback/2026-09-26-3313-sensing-publication-flag-rollback.sql
    -- and for each: DELETE FROM public.schema_migration_ledger WHERE filename = '<file>';

### Re-establish independently

    SELECT filename, applied_by, length(checksum) FROM public.schema_migration_ledger
     WHERE filename ~ '^331[345]_' ORDER BY filename;
    -- portava-ci: 3 rows, manual, 64   |   production: 0 rows

    SELECT (SELECT udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name='memory_projections' AND column_name='claim_refs') AS claim_refs,
           (SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='sensing_anon_contributions' AND column_name='surface_permitted') AS surface_permitted,
           (SELECT enabled FROM public.feature_flags WHERE flag='sensing_publication_enabled') AS publication_flag;
    -- portava-ci: _uuid, boolean, false   |   production: NULL, NULL, NULL

## 2026-09-26 — 3320 and 3321 applied to `portava-ci` under owner decision A; NOT to production

Media lane B's two files (census-media §20), merged on branch
`claude/sensing-completion-20260925` (PR #528). They were applied nowhere when
merged, and the live-DB job's `audit:schema` failed on `4b57e8746` with the
four objects they create missing. Both files' headers assign the portava-ci
apply to the integrator after review. Decision A's condition held: CI's
`node:test` suite concluded success on `4b57e8746`, a tree containing both files.

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3320_media_canonical_contract_constraints.sql` (blob `1e02b85c41…`) | **applied** 18:29:14 UTC | not applied |
| `3321_media_moderation_canonical_state.sql` (blob `5d042d761e…`) | **applied** 18:29:47 UTC | not applied |

Ledger rows: both `applied_by='manual'`, checksum = sha256 of the file bytes
(`e6b57ec1f6…`, `0c95882754…`), written inside the same transaction as the
DDL; `notes` carries the blob id, the branch and `owner-decision=A-2026-09-26`.
The ledger went from 604 rows to 606. The 2481 row was not touched (read back:
`ci`, 2026-09-09).

### Reviewed before applying

3321 changes what new rows hold: the default becomes `processing`, and a
legacy `pending`/`approved`/`flagged` write is stored as
`processing`/`active`/`limited`. Every reader of `media_assets.moderation_status`
was read first, and each already speaks §36:

- the projection's unservable set includes `limited`;
- eligibility's non-distributable set includes it;
- the Quick Media block includes it;
- the moderation service and the presence receipt use the canonical states;
- shareables accept `active`.

The `!== "flagged"` checks in posts, pulse, passport, the feed item and the
post-media resolver read `post_media`, which 3321 does not touch.

One reader does not speak §36. The 20260811 RLS policies
(`media_assets_public_select`, `media_attachments_public_select`) admit an
`authenticated` direct read only when the asset's
`moderation_status = 'approved'`. No client or server path reads these tables
as `authenticated`, because the API uses the service role. So the effect is
that such a read of a public `active` row returns nothing: it fails closed.
Widening the policy is a protection change and is not made here (census-media §23.2).

### How they were applied

As for 3313–3315: `classifyMigration`, `checksumOf` and `buildApplyStatement`
from `scripts/src/apply-migrations.ts` built each statement, and it was sent
unchanged through the Management-API query endpoint. Both files were classified
**`unwrapped`**, so their header comments above `BEGIN` are not in the
statement. The precondition and postcondition `DO` blocks are inside the text
between the file's own `BEGIN` and `COMMIT`, so they ran in the wrapping
transaction. Before sending, the checksum was recomputed with `sha256sum` and
the blob compared with `HEAD`; both matched.

Preconditions read beforehand: `media_assets_moderation_status_canonical_check`
(the §36 superset from 2470) present; 0 rows in `media_assets` and
`media_attachments`; 0 violators of any new CHECK; neither function nor trigger
present.

### Verified from the catalog after each commit

- **CHECKs.** The three have the files' definitions:
  - `media_attachments_entity_type_check`: the nine §6.1 types;
  - `media_attachments_visibility_override_check`: `IS NULL OR` inherit plus the six §33 audiences;
  - `media_assets_visibility_check`: inherit plus the same six.
- **Triggers.** `media_assets_version_bump` (BEFORE UPDATE) and
  `media_assets_canonical_moderation` (BEFORE INSERT OR UPDATE OF
  moderation_status) are both enabled.
- **Functions.** Both have `search_path=""` and are not SECURITY DEFINER.
  `REVOKE ALL … FROM PUBLIC` ran, but the ACL still lists EXECUTE for `anon`
  and `authenticated`, from Supabase's default privileges on `public`. Both
  functions `RETURNS trigger`, and PostgreSQL refuses to call such a function
  outside a trigger, so the grant reaches nothing.
- **Default.** `moderation_status` defaults to `'processing'`.

Controls, all in one block that raised at the end to roll back (afterwards 0
rows in both tables, 0 `ctl/%` paths):

| probe | outcome |
|---|---|
| INSERT `flagged` / `approved` / `pending` | stored `limited` / `active` / `processing` |
| INSERT naming no status | `processing` |
| INSERT `rejected` (already §36) | `rejected`, unchanged |
| UPDATE status to `approved`, then to `flagged` | `active` v2, then `limited` v3 |
| UPDATE sending `version = 99`, then `version = 1` | stored 4, then 5: the version cannot be forged or rewound |
| compare-and-set `WHERE version = 3` on a row at 5 | 0 rows: the lost race is refused |
| `visibility = 'everyone'`; `entity_type = 'bogus'`; `visibility_override = 'friends'` | each refused, SQLSTATE 23514 |
| attachment `post` with NULL override; `observation` with `trip_crew` | admitted |

### Production, read 2026-09-26 (read-only)

Neither file is applied and neither was applied as a side effect: no ledger
row, no trigger, no function, and the default is still `'pending'`.

**Contrary to 3321's own header, its precondition would pass there.**
Production carries `media_assets_moderation_status_canonical_check`, because
2470 was applied on 2026-09-16 (ledger: `manual`, *"under ORDER B, on explicit
owner decision"*). All four canonical columns are present. 3320's
preconditions would also pass: 11 assets, all `pending` and `inherit`, and 0
attachments.

`media_canonical_enabled` reads **FALSE** there, last updated 2026-09-25
15:39 UTC; the tree records no reason. Applying either file to production is
the owner's decision.

The header is not edited. The ledger checksum is the file's bytes, and the
runner reports a changed file as drift (`apply-migrations.ts`, the `drifted`
arm). census-media §23.2 carries the correction.

### Rollback

    -- 3321: db/rollback/2026-09-26-3321-media-moderation-canonical-state-rollback.sql
    -- 3320: db/rollback/2026-09-26-3320-media-canonical-contract-constraints-rollback.sql
    -- in that order, then for each: DELETE FROM public.schema_migration_ledger WHERE filename = '<file>';

### Re-establish independently

    SELECT filename, applied_by, length(checksum) FROM public.schema_migration_ledger
     WHERE filename ~ '^332[01]_' ORDER BY filename;
    -- portava-ci: 2 rows, manual, 64   |   production: 0 rows

    SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.media_assets'::regclass AND NOT tgisinternal ORDER BY 1;
    -- portava-ci: media_assets_canonical_moderation, media_assets_version_bump   |   production: none

## 2026-09-27 — 3350 applied to `portava-ci` under owner decision A; 3352 and 3360 NOT applied; nothing to production

PR #528's `schema drift` job (`audit:schema`) failed on `595d2e582`. Three of wave 8's migrations claim
objects that `portava-ci` did not have:
- 3350: the enum value `post_location_privacy_mode.neighborhood_only`;
- 3352: the column `posts.perspective_vantage`;
- 3360: the function `intel_evidence_rekey_reference`.

The workflow's real apply runs only on `main`, so a PR that adds an object-creating migration stays red
there until it merges or until the file is applied under decision A. That is how 3313–3315 and 3320/3321
were handled.

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3350_media_neighborhood_only_location_mode.sql` (blob `4577ee4015…`) | **applied** 2026-09-27 | not applied |
| `3352_media_perspective_vantage.sql` (blob `421cda2c0c…`) | **not applied** | not applied |
| `3360_intel_evidence_sealed_reference.sql` (blob `3af15d4161…`) | **not applied** | not applied |

**3350, how it was applied.** It was applied by the same method as the batches above:
- `classifyMigration`, `checksumOf` and `buildApplyStatement` from `scripts/src/apply-migrations.ts` built the statement.
- It was sent unchanged through the Management-API query endpoint.
- The file classified `unwrapped +postconditions`. The text between its own `BEGIN` and `COMMIT` ran with the ledger insert in one transaction. Its trailing postcondition `DO` block ran afterwards in its own transaction, as the runner runs it, and passed.

The ledger row reads `applied_by='manual'`, checksum `9d565ca9f3a9…` (sha256 of the file bytes), and its
`notes` carry the blob, the branch and `owner-decision=A-2026-09-26`. The ledger went from 606 rows to 607.

**3350, verified from the catalog.** Before the apply, the pre-flight read held:
- the enum carried six labels;
- `posts` had no `perspective_vantage`;
- `intel_evidence` held 0 rows.

After the apply, the label list ends in `neighborhood_only`, and `media_neighborhood_only_mode_enabled` is present and `false`.

**Why 3352 and 3360 were not applied.** Applying further unmerged migrations to the shared CI database was
stopped by this session's permission policy as a change to a shared resource. It was left for the owner
rather than worked around. Until one of two things happens, `audit:schema` on PR #528 reports those two
files' objects as missing:
- both are applied under decision A;
- the PR merges and the `main` job applies them.

Both were rehearsed on the local PostgreSQL 16 harness only (census-media §36, census-map §45).

**3352 also turns two live column checks red** in `api-server · check:all + live_pulse gate` on the same
head:
- `check:write-path-columns` flags the insert at `routes/posts.ts` that names `posts.perspective_vantage`;
- `check:missing-live-columns` flags the column itself.

In behaviour, nothing is broken. That insert passes `vantageDecision.write`, which is `undefined` unless
`media_perspective_vantage_enabled` is on and a vantage was chosen, and supabase-js drops an undefined key.
So no request names the column while the flag (seeded `false` by 3352 itself) is off. The checks stay red
until 3352 is applied or the PR merges. No allowlist entry was added.

**The 3350 hand-apply goes against this repo's recorded rule, stated here so it is not repeated.** The
`checkMissingLiveColumns.ts` entries for 2745, 2810 and 2813 record the rule. Hand-applying an unmerged
branch's migrations to `portava-ci` is recorded as the root cause of `CI (live DB)` going red on main's own
sha. The workflow comment in `live-db.yml` gives the reason: the database is then ahead of `main` with no
merged commit accounting for it. 3350 was applied before that was read.

What it leaves:
- `portava-ci` carries the `neighborhood_only` label and a `false` flag row that `main` does not declare.
  `main`'s audits check presence of claimed objects only, so this does not turn `main` red.
- On merge, the runner treats 3350 as proven applied, so its bytes must not change before then. A changed
  checksum is reported as a mismatch.
- If the PR does not merge, the owner can run `db/rollback/` for 3350. It removes the flag row and the
  ledger row and leaves the label inert, because PostgreSQL cannot drop an enum value.

## 2026-09-28 — the 40 pending on `portava-ci` (3338 … 3441): REHEARSED on the local harness; NOT applied anywhere

Lane W10-D (census-discovery §83) prepared the owner-authorised `portava-ci` apply. This session holds no `portava-ci` credentials, so **nothing was applied to `portava-ci` or to production.** The procedure, with expected outputs, is `docs/ops/discovery-portava-ci-apply-plan.md`.

- **The set.** `planApply` over a ledger modelled from this file's entries gives the same 40 files, in the same order and with the same shapes, as CI's own dry run against `portava-ci` on `84318d1b2` (run 36392056669).
- **The harness rehearsal**, on a restored pre-3338 baseline with seeded data and flag values, used the applier's own functions with a psql transport:
  - 40 applied, 19 post-`COMMIT` tails verified;
  - every pre-existing row and flag byte-identical, the one documented exception being 3440's `search_key` recompute;
  - a second apply was a no-op;
  - 38 rollback files ran newest first, plus 3440's footer reversal;
  - the re-apply's catalogue is identical to the first apply's;
  - `run-tests.sh` passes 377/377 on a fresh chain.
- **Found, and recorded for the operator:**
  - The eleven media rollbacks 3338–3359 do not delete their ledger row. **Neither does 3350's.** The 2026-09-27 entry above says 3350's rollback removes the ledger row; it does not. Add `DELETE FROM public.schema_migration_ledger WHERE filename = '3350_media_neighborhood_only_location_mode.sql';` to that recovery.
  - After the apply, `certify:migrations` stage 4 fails on 3360, 3362, 3363, 3364, 3365, 3390, 3421 and 3422, and `audit:schema` still reports 3360's function, which 3361 drops by design. None of these is a defect in what is applied. The fixes (F1–F4) are in the apply plan §5.3.

## 2026-09-28 — certification blockers F1–F5 fixed in the pending set; rollbacks now recover correctly; NOT applied anywhere

Lane W10-F (census-discovery §87) fixed what W10-D's rehearsal found. **Nothing was applied to `portava-ci` or to production.** Before any byte changed, the applied state was re-read:
- this file's 2026-09-27 entry: 3350 is applied to `portava-ci`, and 3352 and 3360 are not;
- this file's 2026-09-28 entry: the 40 are applied nowhere;
- production's latest snapshot watermark is `20260922155706`, and nothing of 3338 … 3441 is applied there.

So every migration changed here is unapplied everywhere.

**Changed before the apply, so the ledger will record the new bytes:**
- **F2**, line-neutral: the first guard block of 3362, 3363, 3364, 3365, 3421 and 3422 is tagged `$pre$`.
- **F3**: 3360's `$post$` accepts the rekey function's absence only once 3361 has validated the constraint.
- **F4**: 3390's `$post$` reads the catalogue only. It checks its literal lists and service_role's BEFORE snapshot in the applying transaction.

**`audit:schema` ALLOWLIST:**
- **F1**: `function:intel_evidence_rekey_reference`, which 3361 drops by design.
- **F5**, new: `grant:{posts,passport_postcards,post_media}.{anon,authenticated}.select`. 3362 and 3363 take back 2148/2151/2158's table-level SELECT by design, and the auditor sees only table grants. W10-F found this by running `audit:schema` itself on the harness after the apply.

**Rollbacks** (the corrections this file's 2026-09-28 entry asked for):
- Each of 3338, 3340–3343, 3350, 3351, 3352 and 3355–3359 now deletes its forward file's ledger row. That is twelve files, not eleven, plus 3350, so the 2026-09-27 statement that 3350's rollback "removes the ledger row" is now true.
- The sixteen flag-seed rollbacks (the twelve media ones less 3359, plus 3350, 3366, 3395, 3400 and 3410) delete the flag row only if it carries their forward file's own seed description, compared by md5. A row that existed before the apply is kept. At `debd5ad4f`, 3351's rollback deleted one.

**Rehearsed on the local harness, controlled evidence, with the repository's own tools run unchanged against it** (`docs/ops/discovery-portava-ci-apply-plan.md` §7):
- **At this tree the set is 41:** `3436` landed.
- **`certify:migrations --files <the 40>`:** stage 4 went from **8 failures** to **59 blocks re-run, all passing**.
- **`audit:schema` after the apply:** went from 44 findings to 37. All 37 are in 11 files the pre-apply baseline already reports, because the harness cannot replay those files; none of them is in the set.
- **Every rollback removed its own ledger row.** Data after all rollbacks is identical to the baseline.
- **3415's rollback needs 3441's footer reversal first** (`trails.destination_key`, since §77).

### Re-establish independently

    cd artifacts/api-server
    grep -c 'DO \$pre\$' src/migrations/336[2-5]_*.sql src/migrations/342[12]_*.sql   # 1 each
    grep -c 'schema_migration_ledger' ../../db/rollback/2026-09-2?-33[3-5][0-9]-*-rollback.sql   # >= 2 each

## 2026-10-04 — Correction: `2160_portava_featured_write_boundary.sql` is SUPERSEDED by 2332 (recorded here, not in the file)

**Do not apply 2160, and never after `2332_money_grant_boundary.sql`.** 2160 ends with `anon` and
`authenticated` holding SELECT on `public.portava_featured`. 2332 ends with them holding nothing. Applied
in prefix order the result is 2332's. Applied the other way round, which only a hand-apply can do, 2160
re-grants the SELECT 2332 revoked, and 2160's own postcondition still reports PASSED, because
`anon=SELECT` is the state it was written to demand.

This warning was first written into 2160's header by PR #566 (`1a87c51d0`). The integration of #566
restored 2160 to its previous bytes (sha256 `4b14124d77ed…`) and moved the warning here and into
`3504_client_table_privilege_boundary.sql`'s header, for the reason "An applied migration file is a
historical artifact: do not annotate it" gives above: once a file has been applied anywhere its bytes are
frozen, and a correction is written in this document, keyed by filename.

What #566 measured, read-only, on 2026-10-03, and what follows from it:

- Both databases carry a ledger row for 2160 with `applied_by='backfill'` and the literal `backfill` in
  place of a checksum. The applier therefore never runs the file on either database, and no checksum
  pins its bytes today. That is why #566's edit did not turn `db:apply-migrations:dry-run` red.
- It is still an applied file. 3504's header records that on `portava-ci` `portava_featured` had
  already been reduced to SELECT by 2160 before 2332 took the rest. A `backfill` row can also be upgraded
  to a real checksum later (`--apply-unproven`), and from that moment an annotated file and the bytes
  that ran would differ.
- On the testing database (`ajrurzioarfkagpuxfnb`) the object state says neither 2160 nor 2332 has run
  (`anon=arwd`). The remedy there is 2332 alone.

### Re-establish independently

    sha256sum artifacts/api-server/src/migrations/2160_portava_featured_write_boundary.sql   # 4b14124d77ed…
    git diff --stat f71cfb85f -- artifacts/api-server/src/migrations/2160_portava_featured_write_boundary.sql   # empty

## 2026-10-04 — the seven of the migration integration (3501, 3504, 3505, 3513, 3520, 3560, 3561): REHEARSED on a local PostgreSQL 16; applied NOWHERE

Six pull requests that each added migrations (#549, #566, #561, #565, #577, #571) were integrated on
`claude/integration-migrations-20261004` in prefix order. **Nothing in this entry was applied to `portava-ci`
or to the testing database.** The set, in the order the applier plans it over a ledger that holds every file
`main` carries at `f71cfb85f`:

| # | file | sha256 (first 12) | shape | changes vs its PR head |
|---|---|---|---|---|
| 1 | `3501_discovery_recommendations_retention.sql` | `587b5668bf60` | unwrapped +postconditions | none |
| 2 | `3504_client_table_privilege_boundary.sql` | `065abcb32a7f` | unwrapped | header wording; `$pre$` tag; `$post$` block re-runnable after COMMIT |
| 3 | `3505_scheduler_watermarks.sql` | `0c7fc3f6d074` | bare | REVOKE/GRANT and a `$post$` block added |
| 4 | `3513_layover_crowd_reports_flag.sql` | `323e900c3661` | unwrapped | none |
| 5 | `3520_user_stamps_client_column_grants.sql` | `812b65e3fe67` | unwrapped +postconditions | none |
| 6 | `3560_creator_fatigue_increment_rpc.sql` | `d99a6ada4e93` | unwrapped | none |
| 7 | `3561_compass_search_signal_log.sql` | `bfb1d54b7eba` | unwrapped | none |

**3504 and 3505 are not the bytes on #566 and #561.** If either PR-head file was ever hand-applied to a
database, that database's ledger checksum will not match this tree and `db:apply-migrations:dry-run` will say
so (exit 1, "the ledger records these files as applied, but their contents on disk no longer match"). Both
PRs state that nothing was applied by hand.

### Why a PR that adds one of these is red on `schema drift`, and what it will read

`live-db.yml` applies only on `refs/heads/main`; on a pull request it plans, applies nothing, and then
`audit:schema` reads `portava-ci`. So the objects these files create are reported missing until the branch
merges or the files are applied under decision A (the 2991 and 3350 entries above record both routes). Run
against a local database carrying `main`'s chain and not the seven, `audit:schema` names exactly these, and
no other object the set is responsible for:

    ✖ 3501_discovery_recommendations_retention.sql
        missing function discovery_recommendations_retention_cutoff
        missing function purge_expired_discovery_recommendations
        missing index recommendations_created_at
    ✖ 3505_scheduler_watermarks.sql
        missing table scheduler_watermarks
    ✖ 3560_creator_fatigue_increment_rpc.sql
        missing function increment_creator_fatigue_batch
    ✖ 3561_compass_search_signal_log.sql
        missing table compass_search_signal_log
        missing function upsert_compass_search_signal
        missing function purge_compass_search_signal_log
        missing index compass_search_signal_log_last_nudge_at_idx
        missing policy "cssl_deny_client_roles" on compass_search_signal_log

Ten objects in four files. 3504, 3513 and 3520 create no object the auditor models (a REVOKE, a flag row,
a column-level GRANT), which is why #566 and #565 were green on this job before the merge.

### Two certification failures found before the merge, and fixed in the files

`certify:migrations` runs only on `main`, after the apply, so neither of these could be seen on any PR. Both
were found by running the repository's own `certify:migrations --files <the seven>` against the local
database after applying the set there (the method of `docs/ops/discovery-portava-ci-apply-plan.md` §7.3).

- **3505, stage 3.** The file created `public.scheduler_watermarks`, enabled RLS and named no role, so the
  default ACL left `anon` and `authenticated` every privilege on it: *"role 'anon' holds INSERT on
  public.scheduler_watermarks, and no migration in scope grants it"*, eight lines of it. The file now revokes
  PUBLIC, `anon` and `authenticated` by name, grants `service_role` SELECT, INSERT, UPDATE and DELETE, and
  asserts that in a `$post$` block. It also gained the rollback file it did not have.
- **3504, stage 4.** Its precondition and postcondition both read `_p3504_targets`, a temp table that is
  `ON COMMIT DROP`, and neither was tagged `$pre$`, so both re-runs failed with *"relation "_p3504_targets"
  does not exist"*. This is F4 of the apply plan's §5.3 (3390). The precondition is now `$pre$`; the
  postcondition is `$post$`, carries the 53 names as a literal for the re-run, and in the applying
  transaction raises if that literal and the temp table name different tables.

After both: stages 1–4 pass (8 assertion blocks re-run after commit, 5 `$pre$` blocks held back). Stage 5's
`audit:schema` reports 37 objects in 11 files on the local database, all of them present in the reading
taken before the apply and all from files that database cannot replay (the entries of
`scripts/local-db/KNOWN_UNREPLAYABLE.json`, and three policies the baseline structure lacks). None is in the
set, and the set adds none: no earlier file claims a grant that 3504 or 3520 takes back, so the `ALLOWLIST`
needs no entry for them. `check:missing-live-columns`, `check:write-path-columns` and
`check:authorization-contract` print the same findings before and after the apply.

### The rest of the rehearsal

- **Apply.** 7 applied in the order above, each in one transaction with its ledger row; 3501's and 3520's
  post-`COMMIT` tails verified.
- **Idempotence.** The applier's second run: *"NOTHING TO DO — 308 proven row(s), 0 pending"*. Each file run
  a second time as plain SQL: six re-ran and left the catalogue and the flags unchanged. **3520 refuses a
  second run** by its own `$pre$` (*"anon and authenticated do not both hold a plain table-level SELECT"*),
  as 3362 and 3363 do; the ledger is what keeps the applier from sending it twice.
- **Flags.** Two rows added, both seeded **TRUE**: `discovery_serve_log_retention_enabled`
  (`metadata.keep_days = 30`, `retention_scope = testing`; 3501) and `layover_crowd_reports_enabled` (3513).
  Every pre-existing row is unchanged.
- **Rollbacks, newest first.** 3561, 3560 and 3520 ran and removed their ledger rows. 3513's refuses while
  the flag reads TRUE, as it is written to, and ran once the flag was turned off; **it leaves 3513's ledger
  row**, so the applier will not re-seed the flag until that row is deleted by hand. 3505's ran, printed the
  mark count and removed its row. 3504 has no rollback by design. 3501's ran (it refuses while
  `discovery_serve_log_enabled` is ON; that flag is absent on the local database). Afterwards the flags are
  identical to the starting state and the catalogue differs from it only in the 53 ACLs 3504 narrowed.
- **Re-apply.** The six pending again applied, and the catalogue is identical to the first apply's.
- **The whole chain in byte order**, which is what the `kernel SQL executed on a throwaway database` job
  does: 398 files applied in order, 12 known-unreplayable, 2 applied on retry, none unexpected.

The local database is PostgreSQL 16.15 with no PostGIS package. `geography` and `geometry` were text
domains and the four `ST_*` functions the baseline names were stubs, in scratch copies of the shim and the
baseline; nothing geospatial is exercised by these seven files. It is a rehearsal, not `portava-ci`.

### What the hosted application needs before each file reaches the testing database

The hosted API runs a build older than these changes. "Before" and "after" below are relative to deploying
a build that contains this branch.

| file | apply it | why |
|---|---|---|
| 3513 | **before** the deploy | The new observation handlers read `layover_crowd_reports_enabled` fail-closed. With the build live and the row absent, both crowd-report routes refuse. The old build does not read the flag, so the row is inert until the deploy. |
| 3501 | before the deploy; after 3376 and 3491 | Its precondition requires 3376's table. Until it is applied, the new build's `discoveryServeLogRetention` job reports failing and `GET /healthz/schedulers` answers 503. Once both are live the hourly purge deletes `recommendations` rows older than 30 days. |
| 3504 | either side; after 2810 | No client path reaches the 53 tables on either build. A table absent when it runs is not reached, so it must follow 2810 (`telegraph_outbox`). |
| 3505 | either side | The watermark reader answers a refusal for an absent table and every caller keeps its old lookback. |
| 3520 | either side | No client-token read of `user_stamps` exists in either build; the API reads it as `service_role`. |
| 3560 | either side | Called only under `CREATOR_FATIGUE_ENABLED`, which is FALSE. |
| 3561 | either side | Records nothing until `SEARCH_SIGNAL_DECAY_DAYS` is ON. Before it is applied each search nudge logs a 42883 warning, as today. |

### Re-establish independently

    cd artifacts/api-server
    sha256sum src/migrations/350[145]_*.sql src/migrations/3513_*.sql src/migrations/3520_*.sql src/migrations/356[01]_*.sql
    grep -c 'DO \$pre\$' src/migrations/3504_client_table_privilege_boundary.sql     # 1
    grep -c 'DO \$post\$' src/migrations/350[45]_*.sql                               # 1 each
    grep -c 'REVOKE ALL ON TABLE public.scheduler_watermarks' src/migrations/3505_scheduler_watermarks.sql   # 2
    LOCAL_DB_URL=… node --import tsx/esm --test src/test/db/schedulerWatermarksBoundary.db.test.ts src/test/db/clientTablePrivileges.db.test.ts   # 6 + 13

## 2026-10-04 — `3530_rb_earnings_summary_nothing_collected.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3530_rb_earnings_summary_nothing_collected.sql` | **not applied** | **not applied** |

**What it is.** `CREATE OR REPLACE FUNCTION public.rb_buddy_earnings_summary(uuid, numeric)` — the SQL
half of M5 / `docs/architecture/09_Payment_Architecture.md` §1.3.1. The body `2330` installed builds
`totalInAppUsd` from `SUM(deposit_usd)`, i.e. it reports money as collected that no payment path ever
collected. The replacement reports `totalInAppUsd` and `monthlyBreakdown[].inApp` as a literal `0` and
carries the deposit sum under `totalInAppScheduledUsd` / `inAppScheduled`. Every other key, including
`totalNetUsd`, is unchanged.

**`2330` was not edited, deliberately.** Its bytes are a record of what ran; "An applied migration is a
historical artifact: do not annotate it", above, is the rule and the reason. A test asserts `2330` still
contains its original expression
(`artifacts/api-server/src/test/rentBuddyCollectedMoney.test.ts:1#/**`, the last case of S3).

**Whether `2330` itself is applied is still unknown** — it is one of the files
`docs/architecture/payments-reconciliation-20261004.md` §1.1 lists as "unknown — see §5". `3530` does not
depend on the answer: `CREATE OR REPLACE` creates the function when it is absent, so the file is
self-sufficient either way.

**Nothing waits on the press.** `routes/rentABuddy.ts` re-states whatever the deployed function returns
through `lib/rentBuddyCollectedMoney.ts:withNothingCollected`, which maps `2330`'s key shape onto the
honest one. The route is correct before this file is applied and after; applying it makes the database
agree rather than making the API honest. That is also why this was not held back waiting for an apply
window.

**No data, no flag, no grant widened.** One `CREATE OR REPLACE`, the same revoke/grant pair `2330`
carries, one `COMMENT`, and two `DO` postcondition blocks that only read `pg_proc` and `SELECT` through
the function. `rent_buddy_enabled` was FALSE in production when this was written (read it again before a release), and this file does not read it.

**Rollback:** re-apply `2330`'s definition of the function. There is no dependent object, so the revert
is one statement and loses nothing.

## 2026-10-05 — `3970_trip_private_anchor_shares.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3970_trip_private_anchor_shares.sql` | **not applied** | **not applied** |

**What it is.** `public.trip_private_anchor_shares` — one row per grant an anchor's owner made
(census-trips TR256; the owner's Trips decision of 2026-10-04: *"Private anchors: Owner-only by
default. The owner can share an individual anchor with selected trip members; trip membership or
organizer status alone does not grant access."*). Four `ON DELETE CASCADE` foreign keys (the plan
item, the trip, the owner, the member), RLS on with no policy, every client privilege revoked, and the
flag `trip_private_anchor_sharing_enabled` seeded FALSE. Postconditions assert all of that.

**Nothing waits on the press.** The access rule is in code and unconditional: the map projection now
serves a private anchor to its creator only (it served every member's to every member before). With
3970 absent, the reader treats 42P01 as zero grants — the owner-only default, exactly — and the grant
route answers 503 rather than pretending to share.

**Rollback:** `db/rollback/2026-10-05-3970-trip-private-anchor-shares-rollback.sql` — refuses while the
flag is TRUE or any grant row exists, then drops the table, the flag row and the ledger row.

## 2026-10-05 — `3971_trip_routes_api_spend_gate.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3971_trip_routes_api_spend_gate.sql` | **not applied** | **not applied** |

**What it is.** The hard half of the owner's Trips decision of 2026-10-04 (*"Routes API: Yes, for a
bounded rollout … behind a server-side provider interface, set daily quotas and a hard budget, and fall
back gracefully when the limit is reached"*): `public.routes_api_daily_usage` (one row per UTC day,
calls and assumed micro-USD, no user data) and `public.routes_api_try_spend(quota, budget_micros,
cost_micros)`, which takes one call's allowance under the row lock — so every API instance spends one
shared allowance — and answers `granted | quota_exhausted | budget_exhausted | off`. A refusal writes
nothing. service_role only; flag `trip_routes_api_enabled` seeded FALSE; postconditions assert the
grants, the OFF answer for an unconfigured call and the flag.

**Nothing waits on the press.** The Trips seams (feasibility, freedom windows, route chain) now bind
`TRIP_TRAVEL_TIME_PROVIDER` (`domain/trips/contracts/tripTravelTimeProvider.ts`): Google Routes behind
this gate, the straight-line bound as the fallback. Without 3971, the flag, the key and all three of
`ROUTES_API_DAILY_QUOTA` / `ROUTES_API_DAILY_BUDGET_USD` / `ROUTES_API_COST_PER_CALL_USD`, no paid call
is made and every answer is the straight-line bound it was before, naming why in its source refs.
The per-call price is deliberately not in the repository: read it off Google's billing page for the SKU.

**Rollback:** `db/rollback/2026-10-05-3971-trip-routes-api-spend-gate-rollback.sql` — refuses while the
flag is TRUE; drops the function, the table, the flag row and the ledger row.

## 2026-10-05 — `3972_trip_private_anchor_rls_and_grant_lifecycle.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3972_trip_private_anchor_rls_and_grant_lifecycle.sql` | **not applied** | **not applied** |

**What it is.** The client door of census-trips §81. 2337 left `plan_items_select` as *removed_at IS
NULL AND authz.is_trip_crew(trip_id)*, so any accepted crew member holding a session token could read
every other member's private plan item — coordinates, place name, title, notes — through PostgREST. The
policy now also requires the row to be non-private, the viewer's own, or covered by a grant that is still
true: `authz.private_anchor_granted(item, creator, trip)` (SECURITY DEFINER, `search_path` pinned, reads
`feature_flags`, `trip_private_anchor_shares`, `trip_members`, `trips` and never `trip_plan_items`, so no
42P17; the viewer is `auth.uid()` read inside, never a parameter). Two AFTER triggers delete grant rows
that stopped being true: on `trip_members` delete, insert, or a move into or out of accepted membership
(grants to AND by that person on that trip — a membership that begins holds none, so a left-over row cannot
revive on rejoining or on an admin restore), and on `trip_plan_items` turning non-private or soft-removed
(grants on that item). Requires 3970. *Corrected in place 2026-10-07 (still applied nowhere):* the membership
trigger compared the `member_role` enum with `coalesce(OLD.role, '')`, which raised 22P02 on every role or status
update (CI's local-db job: ACCEPT_INVITE, SET_PARTICIPANT_ROLE); it compares `role::text` now, and
`src/test/db/tripPlanItemsPrivateAnchorRls.db.test.ts` executes the policy and every trigger branch.

**Nothing waits on the press.** Every API reader runs as service_role (lib/http.ts `requireUser` hands
the route the service client) and applies the same rule in code
(`domain/trips/policies/privateAnchorAccess.ts`, loaded by `server/trips/privateAnchorShares.ts`
`planItemAccessFor`); the API also clears grants itself on member removal, item removal and an item made
public (the last BEFORE the change, refusing it if the clearing fails). The mobile app reads no
`trip_plan_items` row directly. Without 3972 the API's answers are the same; the direct PostgREST read stays
open, and a grant whose API clearing failed on member removal stays in the table (denied at read time while
the person is off the trip).

**Rollback:** `db/rollback/2026-10-05-3972-trip-private-anchor-rls-and-grant-lifecycle-rollback.sql` —
refuses while sharing is ON; restores 2337's policy verbatim and drops the function and both triggers. It
says in its header that it reopens the direct read.

## 2026-10-05 — `3973_trip_routes_api_user_trip_shares.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3973_trip_routes_api_user_trip_shares.sql` | **not applied** | **not applied** |

**What it is.** census-trips §82 (verifier finding 7: one member could drain the shared daily Routes API
quota). Two count tables — `routes_api_daily_user_usage` (usage_day, user_id) and
`routes_api_daily_trip_usage` (usage_day, trip_id), each row `ON DELETE CASCADE` with its account or trip,
RLS on, no client privilege — and `public.routes_api_try_spend_scoped(quota, budget, cost, user, trip,
user_share, trip_share)`, which creates the three counter rows if absent, locks them `FOR UPDATE` in one
fixed order (day, trip, user), checks all four limits and then moves all three counters or none. Every
spender takes the day row first, so spenders serialise on it and there is no lock cycle; a refusal writes
nothing. Answers `granted | quota_exhausted | budget_exhausted | trip_share_exhausted |
user_share_exhausted | unscoped | off`. service_role only. Requires 3971; 3971's `routes_api_try_spend` is
dropped (its one caller now calls the scoped function; an unreferenced definer function is reachable for
nothing) and the rollback re-creates it.

**Nothing waits on the press, and nothing is spent without it.** `RoutesSpendGate` now calls only the
scoped function and needs two more settings, `ROUTES_API_USER_DAILY_SHARE` and
`ROUTES_API_TRIP_DAILY_SHARE` (positive integers no larger than the quota); any missing is OFF. Without
3973 the RPC fails, the gate answers `unavailable`, and every estimate is the labelled straight-line bound.
In code, each Trips read is also capped (12 gate asks, 8 s of routed waiting; `RoutesRequestBudget.ts`).

**Rollback:** `db/rollback/2026-10-05-3973-trip-routes-api-user-trip-shares-rollback.sql` — refuses while
`trip_routes_api_enabled` is TRUE; drops the function, both tables and the ledger row.

## 2026-10-05 — `3974_trip_kernel_admin_restore_participant.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3974_trip_kernel_admin_restore_participant.sql` | **not applied** | **not applied** |

**What it is.** census-trips §83: the Trip Kernel command `ADMIN_RESTORE_PARTICIPANT` (admin family:
actor_role `admin` and `profiles.role = 'admin'`), added to `trip_kernel_execute` by transform (2764 / 2798's
method: anchors counted, one branch and one dispatch entry added and checked, postconditions re-read the
installed function). Base: the post-2798 kernel; refuses otherwise. It re-checks lane B's restoration plan
against the kernel's own ledger — the removal event is a `trip.participant_removed` of this person on this
trip recording this role, and the latest one; the role is member / co_host / viewer / invited; `access` is
`retained_record_only` for a completed / archived / cancelled trip and `membership` for planning / active —
then inserts the `trip_members` row in that role with `permissions = {access, restored_by_appeal}`, stops any
active location session for the person on the trip, and emits `trip.participant_added` with
`via = 'admin_restore'` (an existing, folded event type). The crew cap trigger still applies
(`TRIP_PARTICIPANT_CAPACITY_REACHED`). The caller is `domain/trips/commands/adminRestoreTripParticipant.ts`.

**Nothing waits on the press, and nothing is restored without it.** Lane B's executor refuses
(`ADMIN_RESTORE_COMMAND_ABSENT`) until it calls `adminRestoreTripParticipant`; with this file absent the kernel
answers `TRIP_COMMAND_UNKNOWN_TYPE`. Not executed anywhere (no Postgres on the authoring machine; not run on
`db/harness/run.sh`).

**Rollback:** `db/rollback/2026-10-05-3974-trip-kernel-admin-restore-participant-rollback.sql` — the inverse
transform; restored memberships stay.

## 2026-10-05 — `3975_trail_proposal_daily_allowance.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3975_trail_proposal_daily_allowance.sql` | **not applied** | **not applied** |

**What it is.** census-discovery §84: `public.trail_propose` (3415) replaced by the same function plus one
step 0 — a proposer may start three Trails per rolling 24 hours (lane C's number, for the owner to confirm;
`TrailService.TRAIL_PROPOSALS_PER_DAY`, pinned equal by test), decided under a per-proposer advisory lock
taken before 3415's per-token locks (so the lock order cannot cycle). Over the allowance it answers
`rate_limited` and writes nothing. Everything else is 3415's body byte for byte (asserted by test).

**Nothing waits on the press.** The API counts the same allowance before it calls the function (an
unreadable count is a 503) and answers 429 with `Retry-After`; without 3975 two proposals racing on
different instances can overshoot by the number of instances.

**Rollback:** `db/rollback/2026-10-05-3975-trail-proposal-daily-allowance-rollback.sql` — restores 3415's
function verbatim.
## 2026-10-06 — `3976_trip_events_private_place_minimised.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3976_trip_events_private_place_minimised.sql` | **not applied** | **not applied** |

**What it is.** census-trips §85 (verifier R1; lead ruling D-65). The kernel stored a private plan item's
title, notes, location name, place and source ids, city and country in `trip_events`, which 2420's
`trip_events_crew_select` let every accepted member read through PostgREST, and the snapshot fold copied the
title into the crew-readable `trip_snapshots`. 3976 closes both layers: the crew policy and the
`authenticated` SELECT grant on `trip_events` are withdrawn (no client reads it); a BEFORE INSERT trigger
minimises every plan-family event whose item is not known public (`public.trip_event_minimised`); a public
item made private takes its history with it (AFTER UPDATE trigger on `trip_plan_items`: its earlier events
minimised, its snapshot title nulled); a restore event (3974) loses the admin reason and the appeal id.
2420's append-only trigger now refuses every UPDATE except exactly that minimisation. Existing rows are
minimised once. Postconditions assert the grant, the policy, the three triggers and the function's output.

**Data change.** Existing events and snapshots lose the named keys for items not public now. Replay
still verifies (the fold reads events; both paths see `"title": null`). The keys remain on
`trip_plan_items` (owner-only by 3972) and in the service-role-only `trip_command_receipts`.

**Rollback:** `db/rollback/2026-10-06-3976-trip-events-private-place-minimised-rollback.sql` — restores
2420's policy, grant and append-only function; it cannot un-redact.
## 2026-10-06 — `3977_trail_review_before_visible.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3977_trail_review_before_visible.sql` | **not applied** | **not applied** |

**What it is.** census-discovery §122, lead ruling D-66: a new Trail is visible only to its creator until an admin
approves it. `trails.review_state` (pending / approved / rejected; DEFAULT 'approved' for the server's own writers;
a person's still-`proposed` Trail is backfilled 'pending'), `review_reason` (required by CHECK on a rejection),
`reviewed_by`, `reviewed_at`. `trail_review_decide` (service_role only): row-locked, pending only, approve also
activates a `proposed` lifecycle. `trail_propose` is 3975's byte for byte plus review_state ('pending' for a person,
'approved' for a system proposal). RESTRICTIVE select policies on `trails`, `content_trails` and `trail_edges`
(approved, or the client created the Trail) on top of 3390's untouched permissive ones, naming no role (a
role-named restrictive policy on a kept path is what 3390's postcondition reads as a deny, so it could not be
re-applied after its rollback; corrected in place 2026-10-07); `authz.trail_review_visible`
is their SECURITY DEFINER read. `rebuild_place_cooccurrence` (3495) reads approved Trails only (a transform, both
joins). `trail_creation_enabled` seeded FALSE: POST /v1/discovery/trails refuses while it is off.

**Needs** 2910, 3390, 3495 and 3975 (preconditions refuse otherwise). Until it is applied the API answers every
Trail read 503 (the review column cannot be read), never "approved".

**Rollback:** `db/rollback/2026-10-06-3977-trail-review-before-visible-rollback.sql` — refuses while
`trail_creation_enabled` is TRUE; publishes every pending and rejected Trail, and says so.
## 2026-10-06 — `3978_route_stops_private_plan_item_door.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3978_route_stops_private_plan_item_door.sql` | **not applied** | **not applied** |

**What it is.** census-trips §86 (wave 5 item 4; OD-TRIP-3; lead ruling D-65). A route stop made from a plan item
copies its title and `structured_location`; 2334's `route_stops_member_select` and `route_legs_member_select` let
every accepted crew member read every stop and leg (polyline included) of the trip's routes through PostgREST, so a
private item on a member's route reached the whole crew around 3972's door on `trip_plan_items`. 3978 replaces both
crew policies with 2334's predicate plus the API's rule (`withheldPlanItemStopIds` / `canSeePlanItemLocation`): a
crew member who does not own the route sees a plan-item stop only when the item is not private, or they created it,
or it is not removed and `authz.private_anchor_granted` holds on the route's trip; a leg only when both of its stops
pass. A `source_id` that is not an item id, or names no item, is withheld. Two SECURITY DEFINER functions in `authz`
(`plan_item_stop_visible`, `route_leg_endpoints_visible`) carry the rule, so no policy reads a table through RLS.
The route owner keeps everything through 0058's untouched owner policies. Postconditions assert both policies, 2334's
13-policy census, and that the function answers FALSE with no viewer, for a malformed id and for an id naming no item.

**Needs** 2334 and 3972 (preconditions refuse otherwise). No table, column, grant or row changes; no screen reads
these tables directly and every route reads them as service_role, so no answer the API gives changes.

**Rollback:** `db/rollback/2026-10-06-3978-route-stops-private-plan-item-door-rollback.sql` — restores 2334's two
policies verbatim and drops the two functions; it reopens the door, and says so.
## 2026-10-05 — `3900_layover_presence.sql`, written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3900_layover_presence.sql` | **not applied** | **not applied** |

**What it is.** Layover spec §4 `layover_presence` and §14's L1 rung ("5 open to food"), census-layover
L27 / L129 / L187. One row per layover session: a closed intent vocabulary (`food`, `nightlife`,
`shopping`, `culture`, `meetups`, CHECKed), an availability window bounded by the writer to the
session's departure, an optional `max_travel_minutes` (5–240), `visibility_scope`
(`aggregate` | `intent`), `precise_location_enabled` CHECKed FALSE until §14 L4 exists, and
`expires_at` as a read filter (not a retention promise). Plus the flag
`layover_presence_intents_enabled`, seeded FALSE.

**Posture.** RLS on with NO policies and every privilege revoked from `anon` / `authenticated`:
service-role writes only, through `services/layover/LayoverPresenceStore.ts`. No coordinate column,
asserted by the postcondition. Others are only ever shown COUNTS per intent among travellers
`cityPresence` already cleared (same city, opted in, not blocked, sharing not paused).

**Depends on** `0127` (`layover_sessions`) and `profiles`; independent of 2700 / 2992.
**Pre/postconditions** in the file. **Rollback:** `db/rollback/2026-10-05-3900-layover-presence-rollback.sql`
(refuses while the flag is TRUE; drops the table — its rows are short-lived by design).
**Activation** is an owner decision: apply 3900, then flip the flag.
## 2026-10-05 — `3780`, `3781`, `3782`, `3783` (Input Intelligence, lane D), written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3780_input_outcome_learning.sql` | **not applied** | **not applied** |
| `3781_input_telemetry_selection_reversed.sql` | **not applied** | **not applied** |
| `3782_input_memory_context_consent.sql` | **not applied** | **not applied** |
| `3783_input_outcome_task_aggregate.sql` | **not applied** | **not applied** |

**`3780` — outcome learning (owner decisions OD-INPUT-1, OD-INPUT-2; census G320/G370/G5/G14/G322/G323).**
`input_outcome_consent` (one row per user, service_role only, server-stamped disclosure version and
timestamps, absent = off), `input_outcome_counters` (per user, input context, canonical entity and UTC
DAY, so each completion is deleted whole 30 days after its day), `input_record_outcome(uuid, text,
text, text)` (SECURITY DEFINER, service_role only, re-checks BOTH the flag and the consent itself and
records nothing without them), `input_outcome_memory(uuid, text, date)` (SECURITY DEFINER, service_role
only: the serve's single read — `{active:false}` unless the flag is on and the consent active, else the
person's in-window counts, so a hinted serve costs one round trip), and the flag
`input_outcome_learning_enabled` seeded FALSE. Both tables cascade from `auth.users`. The 30-day deletion is `runInputOutcomeRetentionSweep`, registered flagless on the existing
retention timer.

**`3781` — §57 wrong-selection reversal (census G368).** Replaces 2950's `iate_event_name_known` CHECK
with the same fourteen names plus `selection_reversed`: a strict superset, so every existing row still
satisfies it. Must ship with (not after) the ingest change that admits the name: until it is applied,
any batch carrying one reversal is refused WHOLE (422, `accepted: 0`) and every event in it is lost;
`src/test/inputTelemetryVocabularyParity.test.ts` pins the newest CHECK to the code's vocabulary.

**`3782` — Compass memory opt-in (owner decision OD-INPUT-3; census G25).** `input_memory_context_consent`
(same shape as 3780's consent, a separate table so one purpose's grant is never another's) and the flag
`input_memory_context_enabled` seeded FALSE. Stores no memory; it governs only whether Input
Intelligence may read the person's own `CompassMemoryProjection`.

**`3783` — downstream task outcomes aggregated at ingest (OD-INPUT-1/2; census G370).**
`input_outcome_task_daily` (one row per UTC day, input context, task and ok, with a count — no user,
session, request or field id, asserted by its postcondition) and `input_record_task_outcome(text, text,
boolean)` (service_role only, takes no user argument, re-checks the 3780 flag). A consented
`downstream_task_completed` event is counted here and never stored as a 90-day session-linked
telemetry row. Depends on 3780.

**Flags:** both new capability flags ship FALSE; turning either on is an owner decision after approving
the disclosure text (`lib/inputAssistance/outcomeLearning.ts`, `lib/inputAssistance/memoryContext.ts`).

**Rollback:** `db/rollback/2026-10-05-3780-input-outcome-learning-rollback.sql`,
`db/rollback/2026-10-05-3781-input-telemetry-selection-reversed-rollback.sql`,
`db/rollback/2026-10-05-3782-input-memory-context-consent-rollback.sql` and
`db/rollback/2026-10-05-3783-input-outcome-task-aggregate-rollback.sql`. The first three REFUSE rather
than discard a decision: 3780/3782 while their flag is TRUE or any consent row exists, 3781 while any
`selection_reversed` row exists. 3783's drops its aggregate counts (they are no one's), and must run
after the ingest code that calls `input_record_task_outcome` is reverted.

**Numbering:** first written with prefixes above 4000, which `check:migration-prefixes` rejects; renumbered into lane D's corrected band 3780–3799 before
anything was applied anywhere (lead correction, 2026-10-05).
## 2026-10-05 — `3760_telegraph_thread_notification_policy.sql`, written and NOT applied anywhere (lane T2)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3760_telegraph_thread_notification_policy.sql` | **not applied** | **not applied** |

**What it is.** Telegraph §30A.6's per-thread notification policy (census-telegraph T398). Two columns on
`message_thread_members` — `notification_level text NOT NULL DEFAULT 'all'` with a CHECK of
`all | mentions | important | muted`, and `muted_until timestamptz NULL` (a temporary mute, read rather
than swept) — and the flag `telegraph_thread_notification_policy_enabled`, seeded **FALSE**. Nothing is
backfilled; a postcondition refuses a row carrying a level or a temporary mute.

**What works without it.** The live defect T398 found — `muted_at` was stored and never consulted when a
notification was created, so an @mention in a muted thread notified the member — is fixed in code on every
deployment: the mention dispatch in `routes/messaging.ts` decides through
`domain/telegraph/policies/threadNotificationPolicy.ts`, which reads `muted_at` as MUTED. With the flag
OFF no code names either new column; `PUT /api/threads/:id/notification-policy` stores ALL and MUTED
through `muted_at` and refuses MENTIONS, IMPORTANT and a temporary mute with `409 feature_disabled`.

**Flag ON (after the apply):** the route reads and writes both columns (keeping `muted_at` equal to
"MUTED" so the inbox icon agrees), and every thread-scoped notification the dispatch decides honours the
level. SAFETY is never suppressed by any level.

**Prefix band.** 3760 is in lane T2's band (3760-3779), inside the existing 3000-3999 range; the
prefix guard is unchanged.

**Rollback:** `db/rollback/2026-10-05-3760-telegraph-thread-notification-policy-rollback.sql` drops the
two columns and the CHECK, deletes the flag row only if it still carries this file's seed description,
and deletes the ledger row. Turning the flag off is almost always what is wanted instead.

## 2026-10-05 — `3761_telegraph_diagnostics_durable_audit.sql`, written and NOT applied anywhere (lane T2)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3761_telegraph_diagnostics_durable_audit.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T435's ceiling: the audit of `GET /api/telegraph/diagnostics` (§30A.17's
internal support tooling) was a log line because `admin_access_log_record_type_check` admitted five
values and none was this. The file re-creates that CHECK with the five values verbatim plus
`telegraph_diagnostics`, and seeds `telegraph_diagnostics_durable_audit_enabled` **FALSE**. No table,
column or grant changes; no row is written.

**Flag OFF (the seed, and every database without 3761):** the route audits by its structured log line,
exactly as before, and never asks the database to store the new value. **ON:** every served read first
writes one `admin_access_log` row (`record_type 'telegraph_diagnostics'`, `record_id 'snapshot'`,
`reason` = the admin's stated purpose, `action_taken 'view'`), and the read is refused with 503 if the row
cannot be written.

**Rollback:** `db/rollback/2026-10-05-3761-telegraph-diagnostics-durable-audit-rollback.sql` deletes any
`telegraph_diagnostics` rows (they would violate the five-value CHECK — export them first; they are an
audit trail), restores the five-value CHECK, deletes the flag row only if it carries this file's seed
description, and deletes the ledger row. Turning the flag off keeps the trail and is usually what is wanted.
## 2026-10-06 — `3700_moderation_reports_resolver_columns_withheld.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3700_moderation_reports_resolver_columns_withheld.sql` | **not applied** | **not applied** |

**What it is.** A reporter may read their own `moderation_reports` row (baseline policies
`moderation_reports_select_own`, `modrep_reporter_read`), and the baseline's `GRANT ALL` to `anon` /
`authenticated` covered every column — including `resolver_id` (the reviewing moderator) and
`resolver_note`. 3700 revokes the table-level SELECT from both client roles and grants SELECT back on the
twelve other columns by name. INSERT / UPDATE / DELETE and `service_role` are untouched, so the admin API
(service role) still reads both. Independent verification of lane L, finding 6.

**Posture.** No client-key read of `moderation_reports` exists in either build; a future client `select=*`
on this table is refused as a whole and must name its columns.
**Pre/postconditions** in the file (every column classified; the defect present; PUBLIC holds nothing;
afterwards exactly twelve columns readable by each client role, neither resolver column, service_role
reads both). **Rollback:** `db/rollback/2026-10-06-3700-moderation-reports-resolver-columns-withheld-rollback.sql`
(re-opens the read). **Proof:** `src/test/db/moderationReportsResolverColumns.db.test.ts` (live-DB tier;
no local PostgreSQL here, so not run by the lane). **Activation** is the owner's production press.

## 2026-10-06 — `3701_map_telemetry_retention_30_days.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3701_map_telemetry_retention_30_days.sql` | **not applied** | **not applied** |

**What it is.** Owner decision OD-INPUT-2's 30 days for per-user behavioural data (`docs/ops/owner-decisions-20261004.md`;
the Discovery ruling Q11(a) agrees and is only the analogue — it is a proposed default pending legal review) against 2202's 90-day `expires_at` DEFAULT on `map_telemetry_events` and
`map_telemetry_drops` (both per-viewer). 3701 sets both defaults to `now() + 30 days` and shortens any
row stamped later to `received_at + 30 days` (never lengthens one). 2960's sweep already deletes on
`expires_at`, so it now deletes at 30 days. The viewer-less disabled-discard counter (2964) is untouched.
**Pre/postconditions** in the file. **Rollback:**
`db/rollback/2026-10-06-3701-map-telemetry-retention-30-days-rollback.sql` (restores the 90-day DEFAULT,
lengthens no row). **Proof:** `src/test/db/mapTelemetryRetention30Days.db.test.ts` (live-DB tier; not run
locally). Collection itself stays off (`map_telemetry_enabled` FALSE). Not covered here, recorded for
the Wall: `wall_telemetry_events` (2308) also defaults to 90 days and no sweep deletes it at all.

## 2026-10-06 — `3702_wall_telemetry_retention_30_days.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3702_wall_telemetry_retention_30_days.sql` | **not applied** | **not applied** |

**What it is.** OD-INPUT-2's 30 days for per-user behavioural data (Q11(a) agrees; only the analogue) for
`wall_telemetry_events` (2308: per-viewer, `expires_at` DEFAULT 90 days, and nothing ever deleted a row).
3702 sets the default to `now() + 30 days` and shortens any row stamped later to `occurred_at + 30 days`
(never lengthens one). The delete is code, not SQL: `lib/wallTelemetryRetention.ts`
`runWallTelemetryRetentionSweep`, registered FLAGLESS on the intel retention scheduler (service_role
already holds DELETE; `wall_telemetry_events_expiry_idx` serves the predicate). **No flag**, as 3701 has
none: a retention control shipped off is a promise nothing keeps; collection stays behind `wall_enabled`.
**Pre/postconditions** in the file. **Rollback:**
`db/rollback/2026-10-06-3702-wall-telemetry-retention-30-days-rollback.sql` (restores the 90-day default;
lengthens no row; does not stop the sweep). **Proof:** `src/test/db/wallTelemetryRetention30Days.db.test.ts`
(live-DB tier; not run locally) and the sweep's unit tests in `intelRetentionScheduler.test.ts`.
Until 3702 is applied the sweep still deletes on the 90-day stamps; it fails as `error` (never "nothing
expired") where 2308 is absent.

## 2026-10-06 — `3703_sensing_consent_grants.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3703_sensing_consent_grants.sql` | **not applied** | **not applied** |

**What it is.** OD-MAP-6's three separate, revocable passive-sensing consents: `sensing_consent_grants`, one
row per (person, scope) for `capture` / `upload` / `surface`, each with the disclosure version agreed to;
a withdrawal keeps the row and stamps `withdrawn_at`. RLS on, no policies, no client privilege (the API
stamps the version as service_role); `user_id` → `auth.users` ON DELETE CASCADE (deletion fate in
`lib/deletionDispositions.ts`). Flag `sensing_consent_split_enabled` **seeded FALSE**: off, no grant can be
recorded (withdrawals always can) and the sensing session issuer issues nothing.
**Pre/postconditions** in the file. **Rollback:** `db/rollback/2026-10-06-3703-sensing-consent-grants-rollback.sql`
(refuses while the flag is TRUE; drops the table and the flag row). **Proof:**
`src/test/db/sensingConsentGrants.db.test.ts` (live-DB tier; not run locally). **Activation** waits on the
legal review of the words (`docs/contracts/sensing-consent-split-v1.md`), then 3703 applied, then the flag.

## 2026-10-07 — `3704_compass_live_search_quota.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3704_compass_live_search_quota.sql` | **not applied** | **not applied** |

**What it is.** Lead ruling CPH-08-ADAPT: Compass's `search_places` / `search_events` may also consult
Foursquare / Ticketmaster at tool time, at most 5 times per person per UTC day. `compass_live_search_usage`
(one row per person per day, the count) and `compass_live_search_take(p_user_id, p_daily_limit)`, which takes
one unit atomically (one `INSERT … ON CONFLICT … DO UPDATE … WHERE calls < limit`). RLS on, no policies,
REVOKE ALL from PUBLIC/anon/authenticated on the table and the function; SECURITY INVOKER, service_role only.
`user_id` → `auth.users` ON DELETE CASCADE (deletion fate in `lib/deletionDispositions.ts`). Flag
`compass_live_search_enabled` **seeded FALSE**. **Pre/postconditions** in the file. **Rollback:**
`db/rollback/2026-10-07-3704-compass-live-search-quota-rollback.sql` (refuses while the flag is TRUE).
**Activation is the owner's spend decision:** keys supplied AND the flag turned on
(`docs/ops/compass-live-search-setup.md`). Proof: `src/test/compassLiveSearch.test.ts` (the gates, the quota,
D-67 and the fallback, against a fake of the function's semantics); the SQL itself is certified by the
live-DB tier, not locally.

## 2026-10-08 — `3705_moderation_report_capture_and_action_link.sql`, written and NOT applied anywhere (lane L)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3705_moderation_report_capture_and_action_link.sql` | **not applied** | **not applied** |

**What it is.** Lead ruling Q-L23 / D-38a: the reported content is captured when a moderation report is filed,
kept for moderators only, deleted with the report, never shown to the reporter or the reported person.
`moderation_report_captures` (report_id PK → `moderation_reports` ON DELETE CASCADE; capture_state, snapshot jsonb,
captured_at); RLS on, no policies, REVOKE ALL from PUBLIC/anon/authenticated, service_role only. A table rather than a
column on `moderation_reports`, because 3700 classifies every column of that table (its precondition and its live-DB
test pin the set) and the client roles keep table-level INSERT/UPDATE there. Lead ruling D-MODACTION-SHAPE:
`moderation_actions.report_id uuid` → `moderation_reports` ON DELETE SET NULL, indexed, back-filled from
`metadata->>'report_id'` by text comparison; **no `expires_at`** (the expiry stays on `user_account_states`). Flag
`moderation_report_capture_enabled` **seeded FALSE** and kept off until the report retention questions (D-38b, D-39)
are answered — the capture's fate is its report's (`lib/deletionDispositions.ts` AWAITING_OWNER_DECISION, D-38b / D-39).
**Pre/postconditions** in the file. **Rollback:**
`db/rollback/2026-10-08-3705-moderation-report-capture-and-action-link-rollback.sql` (refuses while the flag is TRUE).
The code probes for 3705 (`lib/moderationReportSnapshots.ts` `MODERATION_REPORT_CAPTURE`): without it, intake captures
nothing, the moderator queue says `not_deployed`, and `logModerationAction` writes the old row shape. Proof:
`src/test/moderationReportCapture.test.ts`; `src/test/db/moderationReportCapture.db.test.ts` (live-DB tier).

## 2026-10-07 — `3650_telegraph_unsend_blocked_reader_excluded.sql`, written and NOT applied anywhere (lane T)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3650_telegraph_unsend_blocked_reader_excluded.sql` | **not applied** | **not applied** |

**What it is.** Lead ruling P-T6 (2026-10-07: a read position never crosses a block) on the unsend door —
the independent verification of lane T's branch, finding F1. `telegraph_unsend_message_before_seen` (3000)
counted every active recipient's `last_read_at`, and `POST /threads/:id/messages/:id/unsend` publishes
`seenBy` / `seen_by_recipient` to the sender, so a member who had blocked the sender (or been blocked)
still told them "read". The file re-creates the function with 3000's body and ONE rule added to its two
counts: a member in a block with the actor, either direction, is not an eligible recipient — not in
`recipientCount`, and their read does not close the window. Outcomes, order, write, locks and grants are
3000's; SECURITY DEFINER, the pinned search_path and service_role-only EXECUTE are re-asserted.

**Requires** 2325 and 3000 (precondition: the live body writes `lifecycle_state`). **Before it is
applied** the function keeps 3000's body; the receipts routes already apply P-T6 in code.

**Rollback:** `db/rollback/2026-10-07-3650-telegraph-unsend-blocked-reader-excluded-rollback.sql` restores
3000's body verbatim and deletes the ledger row.


## 2026-10-07 — `3651_nearby_proximity_observation_budget.sql`, written and NOT applied anywhere (lane T)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3651_nearby_proximity_observation_budget.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T26 — Telegraph §4.3's "repeated refreshes must not become a
movement-tracking side channel", as a per-RELATIONSHIP budget. One table,
`public.nearby_proximity_observations` (PK `(viewer_id, subject_id)`, both columns REFERENCE `profiles`
ON DELETE CASCADE, `bucket` / `travel` / `freshness` CHECKed to the coarse Nearby vocabularies,
`observed_at`), with RLS on, no policy and no client privilege. No flag; no row is written by the file.

**What reads and writes it.** `services/telegraph/proximityObservationBudget.ts`, called by
`GET /api/nearby/reachable`: a viewer is shown the proximity recorded for a person for 15 minutes after it
was observed, so one relationship is observed at most 96 times a day; a person who stops publishing
proximity, or leaves the viewer's list, is withdrawn at once and the pair's row deleted; rows older than
24 hours are deleted on the next read by any viewer. Not budgeted, stated: the transitions into and out of
publication (census-telegraph T26).

**Without it.** Nearby is dark (`nearby_reachable_enabled` absent → OFF). With the flag ON and 3651 absent,
the route answers 503 — the budget cannot be read, and fresh proximity is never served unrecorded.

**Deletion fate.** ERASED_BY_CASCADE (`lib/deletionDispositions.ts`, registered in POST_BASELINE_TABLES).

**Prefix band.** 3651 is in lane T's band (3650-3669), inside the 3000-3999 range; the guard is unchanged.

**Rollback:** `db/rollback/2026-10-07-3651-nearby-proximity-observation-budget-rollback.sql` drops the
table and deletes the ledger row. Turn `nearby_reachable_enabled` off first if Nearby is in use.

## 2026-10-07 — `3740_client_grant_excess_boundary.sql`, written and NOT applied anywhere (lane G)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3740_client_grant_excess_boundary.sql` | **not applied** | **not applied** |

**Why.** The scheduled inverse audit (`audit:live-unexplained`, run 37608414616 on main 116ca4541f) found
442 client-role privileges on `portava-ci` that no migration grants. Privilege-only; no row, policy, flag
or `service_role` privilege changes.

**Part 1.** `REVOKE ALL … FROM PUBLIC, anon, authenticated` on seven post-baseline tables whose creating
migrations never revoked Supabase's default client DML: `highlight_resurfacing_preferences` (2720),
`highlight_projection_policies` (2721), `highlight_sources` (2722), `message_edits`, `message_reactions`,
`message_attachments`, `conversation_action_refs` (2811). No client tree reaches any of them
(`src/test/clientGrantExcessBoundary.test.ts` P-1 enforces that premise). Each table is revoked only if it
exists: production records 2720–2722 but not 2811, and an absent table is named in a NOTICE, never refused;
the postcondition asserts every table that is present. The two media lifecycle tables (2951/2952) are NOT
in Part 1: 2955 kept their client SELECT on purpose and its own postcondition, which `certify:migrations`
re-runs on a full-chain build, pins it (verifier F1; lead ruling G-2 withdrawn).

**Part 2.** `profiles`: revoke TABLE-level SELECT/UPDATE from `anon`/`authenticated` and re-grant the
baseline's exact column lists (61 SELECT, 80 UPDATE). Any database built by replaying the baseline over
Supabase's default ACL — `portava-ci` (measured), the beta bootstrap (`scripts/src/beta-db-core.ts`) and
the local harness (`scripts/local-db/shim.sql`) — gives both roles table-level SELECT and UPDATE on
`profiles`, which overrides the column grants: the anon key reads `date_of_birth`, `phone_e164`,
`expo_push_token` and `full_name` of every non-private profile. Production is the dump's source and keeps
the column ACL; there the part re-issues identical grants. The postcondition pins NO MORE than the
baseline's columns and no fewer than the ten the app reads, deliberately not the rest (verifier F5): the
baseline's UPDATE list carries authority columns no trigger guards (`verified_at`, `trust_score`,
`trust_label`, `verification_method`, `featured_count`), and the file that narrows them must not turn this
one red.

**Depends on** 2720–2722 (present on every database this runs on); 2811's tables are revoked where present.
**Rollback:** `db/rollback/2026-10-07-3740-client-grant-excess-boundary-rollback.sql` restores Part 1's
pre-3740 grants on the tables that exist (re-opening them) and deliberately does not restore Part 2's
table-level grants, which no migration ever made. **Guard:** `checkClientPrivilegeBoundary.ts` rule 4 fails
CI on a post-baseline `CREATE TABLE` (or a DROP-and-re-CREATE) that no migration follows with a client-role
REVOKE.

## 2026-10-07 — `3741_trip_presence_current_security_invoker.sql`, written and NOT applied anywhere (lane G)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3741_trip_presence_current_security_invoker.sql` | **not applied** | **not applied** |

`ALTER VIEW public.trip_presence_current SET (security_invoker = true)`. 2776 created the view without it
and granted SELECT to `authenticated`, so the view read `trip_presence` with its owner's rights, past
`trip_presence_select_crew`: any signed-in user could read every presence row of every trip, `private`
ones included. Confirmed on production by a read-only catalog query (owner `postgres`, `reloptions` NULL; 0
rows on 2026-10-07). Postcondition asserts the option, anon's lack of SELECT and RLS on `trip_presence`.
**Rollback:** `db/rollback/2026-10-07-3741-trip-presence-current-security-invoker-rollback.sql` (re-opens the
read; recovery only). **Guard:** `checkClientPrivilegeBoundary.ts` rule 5 fails CI on any view the chain
leaves readable by `anon`/`authenticated` without `security_invoker` (`ALTER VIEW` or `ALTER TABLE` forms),
with no exemptions: PostGIS's own metadata views are extension members the baseline and the chain never define.

### Correction: 2776_trip_presence_freshness_and_ordering.sql

Its comment above the grants reads "The view inherits trip_presence's RLS (it is not SECURITY DEFINER and the
underlying table's policy applies)". That is wrong in PostgreSQL: a view without `security_invoker = true`
checks the tables it reads with its OWNER's privileges, and the owner is not subject to row-level security
on a table that does not `FORCE` it. 2776's view therefore bypassed `trip_presence`'s RLS until 3741. The
correction lives here because 2776's bytes are applied and checksummed.

## 2026-10-06 — `3601`, `3602`, `3603` (Rent-a-Buddy commission, PR #616), written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3601_rent_buddy_commission_basis_points.sql` | **not applied** | **not applied** |
| `3602_rent_buddy_standard_level_commission_seed.sql` | **not applied** | **not applied** |
| `3603_rb_earnings_summary_floor_commission.sql` | **not applied** | **not applied** |

**Renumbered.** `3601` and `3602` were written as `3520` / `3521`; main has since used `3520` for
`3520_user_stamps_client_column_grants.sql`, which IS applied to portava-ci. The commission files were
applied nowhere under either number and do not self-register, so the rename (lane P band 3600–3619)
moves nothing that exists. `3602` still runs directly after `3601`, which its precondition requires.

**What they are.** OD-PAY-3 and the 2026-10-04 15:52 UTC decisions: a flat 10 % commission stored in
basis points with market overrides only when separately approved, and the `standard` level priced at it.
`3601` adds `rent_buddy_fee_rules.platform_fee_basis_points` (1000 = 10 %, every level, range CHECK)
and the rate column on `rent_buddy_earnings_ledger`; `3602` is one guarded `INSERT … ON CONFLICT DO NOTHING` for
`standard` at 1000. `3603` replaces `rb_buddy_earnings_summary`'s body (2330, then 3530) so the
per-booking fee is `FLOOR(total × rate × 100) / 100` — the rule the checkout's commission uses (lane B's
`commissionMinor`), so the summary, the TypeScript estimate (`applyBasisPoints`) and the charge agree;
every key and every other number is 3530's.

**Order with the deploy.** `resolveFeeSchedule` selects `platform_fee_basis_points` explicitly, so
against a database without `3601` every fee-dependent route refuses (42703 -> `read_failed`), never
prices at a default. Apply `3601` before or with the code, `3602` after `3601`. `3603` is independent of
both (until it is applied the RPC path rounds half-up while the fallback fold floors; both are labelled
`isEstimated`). `rent_buddy_enabled` was FALSE when this was written (read it again before a release); the legacy `pay-deposit` / `pay-full` are 503 stubs, and
lane B's checkout (`routes/rentABuddyPayments.ts`, #640) sits behind that flag and answers 503 while
payments are not operational (no `PAYMENT_PROVIDER`), so no commission is charged anywhere today.

**Database-tier proofs** run only in CI's local-db job: `src/test/db/rentBuddyStandardSeed.db.test.ts`
(3602) and `src/test/db/rentBuddyEarningsSummaryFloor.db.test.ts` (3603). The owner's condition for #616
is that this tier actually runs and passes: "11/11 checks is not full certification when the
live-database tier is absent."

**Override keying, after lane B's #640 (2026-10-07).** A commission override is keyed by (product,
seller market) in the checkout's `services/payments/bookingPayments/commissionPolicy.ts`, as OD-PAY-3
words it ("keep them configurable by product and market"). The per-level `rent_buddy_fee_rules` rate is
a mirror of that policy: `resolveFeeSchedule` refuses a row that disagrees (`read_failed`), so the
earnings estimate is the charge. A market-specific policy rule makes the estimate refuse until it is
given the seller market. Rate (1000 bps), base (the pre-tax service total, never a tip) and rounding
(floor, integer cents) agree with the charge, pinned for every cent from $0 to $2,000 in
`src/test/rentBuddyFeeSchedule.test.ts`. No SQL changed for this.

**No per-level approval (lead ruling P-6, 2026-10-08).** `3601` first added
`commission_override_approval` and the CHECK `rbfr_flat_rate_unless_approved`, and this entry called them
"the row-level layer"; that overstated them. They were keyed by `buddy_level`, OD-PAY-3 keys an override
by product and market, and `resolveFeeSchedule` refuses any level row whose rate is not the policy's `*`
rate, so an approved off-flat level row could never price anything. P-6 removed both from `3601` and
`3602` before either was applied anywhere (the files were edited in place; nothing that exists changed),
along with the resolver's approval refusal, the admin screen's approval display and the generated type.
What refuses an off-flat rate now: the policy-mismatch refusal in `resolveFeeSchedule` (kept), and the
admin editor (`judgeFeeRuleUpdate`), which writes only the flat rate. `3601`'s range CHECK stays, and a
new postcondition refuses a table that still carries the draft's approval column or CHECK. A later
commission change is a change to `COMMISSION_RULES` and every level row together; a re-run of `3601`
converges every level to 1000 again (fail-closed: until the rows match the policy, the resolver refuses).

**Rollbacks** (house shape, each refuses where data would be lost; rehearsed with the forward files on a
WASM PostgreSQL, PGlite — not on portava-ci). Run in the reverse of apply order, 3603 → 3602 → 3601:
- `db/rollback/2026-10-08-3603-rb-earnings-summary-floor-commission-rollback.sql` — re-installs 3530's
  function definition verbatim (body, the five REVOKE/GRANT statements, comment); refuses unless the
  installed body is 3603's. No data involved.
- `db/rollback/2026-10-08-3602-rent-buddy-standard-level-commission-seed-rollback.sql` — 3602 knew whether
  `standard` pre-existed only through an `ON COMMIT DROP` temp table, so this deletes the `standard` row
  ONLY while it carries exactly the seeded values (1000 bps, 10 %, service fee 0 / 0) and
  refuses otherwise (an operator's pricing decision); refuses after 3601's rollback.
- `db/rollback/2026-10-08-3601-rent-buddy-commission-basis-points-rollback.sql` — drops the two
  basis-point columns and their range CHECKs; refuses while any schedule rate is not exactly
  its percent × 100, or any earnings-ledger row's basis points are not exactly its percent × 100 (the
  only lossless record of that row's rate). It cannot restore the legacy per-level percents 3601's own
  UPDATEs replaced (they were recorded nowhere); the rows keep the flat 10 %. Deploy code that does not
  select `platform_fee_basis_points` first, or every fee route refuses (`read_failed`) until then.

**No session state across requests (2026-10-09).** `3602` first snapshotted the schedule into a session temp
table and compared against it in a separate assertion-only `DO` block, which certify stage 4 re-runs as its own
request after the commit, where the table does not exist (`check:migration-session-state`). The snapshot, the INSERT
and the before/after comparison now share one writing `DO` block (snapshot held in a jsonb variable); the
assertion-only block after it recomputes everything from the table and the catalog. `3601` and `3603` had no such
read. Rehearsed on PGlite: every assertion-only block of 3601-3603 re-run alone after the forward run passes; the
same simulation on the previous `3602` fails with `relation "rbfr_before_3521" does not exist`.

## 2026-10-07 — `3620_layover_client_write_boundary.sql`, written and NOT applied anywhere (lane R)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3620_layover_client_write_boundary.sql` | **not applied** | **not applied** |

**What it is.** Owner decision **L199-b** written down as SQL (census-layover L200, L199). 0127's
default-privileges grant left `anon` and `authenticated` holding DELETE, INSERT, SELECT and UPDATE on
`layover_sessions`, `layover_plan_stops`, `layover_events` and `airport_profiles`. `layover_sessions`'
owner policy is FOR ALL with a WITH CHECK on `user_id`, so it is ownership-correct and column-blind: a
traveller could PATCH their own session's `status`, `return_reminder_at` and `share_city_status`
through PostgREST, around every rule the routes apply. No application path writes these tables as a
user; every writer is the service role.

**Posture after it.** `authenticated` = SELECT only (RLS still owner-scopes it; `airport_profiles`
stays readable to any signed-in user). `anon` = nothing. `service_role` unchanged. Column-level
grants on the four are revoked as well. No policy, row or flag is touched. The four
`authorization-contract.json` entries shrink to this state in the same PR, so until 3620 is applied
to a database, `check:authorization-contract` reports that database as wider than the contract —
the expected red of a migration-adding PR.

**Pre/postconditions** in the file; the postconditions run inside its transaction, verb by verb for
both client roles and the service role, so a partial result rolls back. **Static test:**
`src/test/layoverClientWriteBoundary.test.ts` (the SQL shape, no later re-grant, the contract and its
evaluator). **Depends on** 0127 and 2335. **Rollback:**
`db/rollback/2026-10-07-3620-layover-client-write-boundary-rollback.sql` (restores the 2026-09-07
measured grants; TRUNCATE stays revoked). **Activation** is the apply itself, and it is the owner's.

## 2026-10-07 — `3621_layover_erasure_audit_pseudonym.sql`, written and NOT applied anywhere (lane R)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3621_layover_erasure_audit_pseudonym.sql` | **not applied** | **not applied** |

**What it is.** Census-layover L163, under the lead's 2026-10-07 ruling adopting **OD-MAP-4**: "Keep a
pseudonymized, access-restricted audit record for up to 12 months, then delete it." Account deletion
now erases the traveller's layover sessions and everything that cascades from them. `layover_events`, the
decision ledger, is instead kept as a pseudonymised record. 0127's shape could not hold that: the session
FK was ON DELETE CASCADE, and `user_id` was NOT NULL.

**Changes.** `layover_events.user_id` and `session_id` become nullable, and the session FK becomes ON
DELETE SET NULL. The file adds `erasure_pseudonym`, `pseudonymised_at` and `retain_until`, plus the
`layover_events_identity_or_pseudonym` CHECK. That CHECK allows two kinds of row and nothing between:
- **a named row:** a user, no pseudonym;
- **a fully pseudonymised row:** no user, no session, a pseudonym, and `retain_until` no later than 12
  months after `pseudonymised_at`.

It also adds a partial index on `retain_until`. No grant, policy or row is touched; 3620 already leaves
`authenticated` with an owner-scoped SELECT, which a NULL user never matches.

**Writers.** AccountDeletionService's `pseudonymise_layover_events` runs, and then the sessions are deleted.
`lib/layoverAuditRetentionScheduler.ts` deletes the row at `retain_until` (365 days). Without 3621, the
service sees 42703 / PGRST204 and the events are erased with their sessions instead, which is inside
OD-MAP-4's ceiling.

**Pre/postconditions** are in the file; the postconditions are its last statement.
- **Tests:** `src/test/layoverAuditRetention.test.ts` (static + the sweep), `src/test/accountDeletionLayover.test.ts`,
  and `src/test/db/layoverClientBoundary.db.test.ts` B7 (kernel-SQL harness; CI only).
- **Depends on** 0127 and 3620. The postconditions refuse a database where `authenticated` can still UPDATE
  `layover_events`.
- **Rollback:** `db/rollback/2026-10-07-3621-layover-erasure-audit-pseudonym-rollback.sql`. It deletes the
  pseudonymised rows, then restores 0127's shape.
- **Activation** is the apply itself, and it is the owner's.

## 2026-10-07 — `3622_layover_post_session_pseudonymisation.sql`, written and NOT applied anywhere (lane R)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3622_layover_post_session_pseudonymisation.sql` | **not applied** | **not applied** |

**What it is.** Lead ruling PR-R-L163a (census-layover L163, OD-MAP-4): 30 days after a layover
session's departure, its `layover_events` are pseudonymised the way account deletion does it, and the
retention sweep deletes them at 12 months. 3622 adds the two pieces of storage that pass needs:
`layover_event_pseudonymisation_dead_letters` (session id, failure text, times; RLS on, no policy,
every client role revoked, `service_role` SELECT/INSERT/UPDATE and no DELETE; erased with its session)
and the flag `layover_events_post_session_pseudonymisation_enabled`, **seeded FALSE** because the pass is
destructive, plus a partial index over named events for the pass's read.

**Depends on 3621** (the precondition refuses to run without `layover_events_identity_or_pseudonym`),
and therefore on 3620. **Pre/postconditions** in the file, postconditions last. **Static test:**
`src/test/layoverPostSessionPseudonymisation.test.ts`. **Rollback:**
`db/rollback/2026-10-07-3622-layover-post-session-pseudonymisation-rollback.sql` (drops the table, the
index and the flag; un-pseudonymises nothing). **Activation:** apply 3620 → 3621 → 3622, then the flag;
both are the owner's.

## 2026-10-07 — `3742_profiles_authority_columns_server_only.sql`, written and NOT applied anywhere (lane G3)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3742_profiles_authority_columns_server_only.sql` | **not applied** | **not applied** |

**Why.** `anon` and `authenticated` hold column UPDATE on `profiles.verified`, `verified_at`, `trust_score`,
`trust_label`, `verification_method`, `featured_count`, `created_at` and `account_status` (the baseline's
80-column list, re-issued by 3740), no trigger guards them, and `profiles_update` admits a user's own row —
confirmed in production by the lead's read-only catalog query. A signed-in user could therefore set their own
verified badge (verified-only events and comments read `profiles.verified`), trust score and account age (the
Telegraph send tier reads `trust_score` and `created_at`) or "Featured by Portava" count. Every legitimate
writer is the service client (admin verify / unverify, the verification flow, `portava_adjust_profile_counter`,
the deactivate / reactivate routes and account deletion).

**What.** (1) `REVOKE UPDATE` on 19 authority columns from `PUBLIC`, `anon`, `authenticated`: the eight above,
`role` (restated), `is_official` and 2163's nine verification columns, whose triggers existed but whose grants
2163 could not take while `portava-ci` held table-level UPDATE (3740 removes that). (2) A SECURITY INVOKER
BEFORE INSERT OR UPDATE trigger, `trg_profiles_authority_privileged`, that refuses (42501) a change to — or a
non-default INSERT of — the seven columns other than `account_status` unless `caller_may_write_profile_role()`
admits the caller. `account_status`'s trigger is 3600's (PR #592); this file revokes its grant only, because
3740 re-grants it and 3600's postcondition (re-run by `certify:migrations` on a full-chain build) pins its
absence — measured on a replay: 3600 then 3740 fails 3600's postcondition, 3600 then 3740 then 3742 passes.

**Depends on** 3740 (the `$pre$` block refuses while a client role holds table-level UPDATE on `profiles`, and
while the seven columns' defaults differ from the ones the trigger admits on INSERT). **Postconditions:** no
client role can UPDATE any present authority column; no `PUBLIC` column grant; the trigger is a BEFORE INSERT
OR UPDATE row trigger enabled in the default mode (`tgenabled = 'O'`: DISABLE, ENABLE REPLICA and — strictly —
ENABLE ALWAYS are all refused) with no WHEN condition and no `UPDATE OF` column list (BETA2 verifier F6), and its
function still compares every guarded column on UPDATE **and on INSERT** (the trigger is the only barrier on
INSERT: the column REVOKE is UPDATE-only and the client roles keep table-level INSERT — verifier G3d F1), gates
its refusal on exactly `IF v_changed <> '' THEN` with `TG_OP` only in the two branch heads (a refusal gated on
`TG_OP = 'UPDATE'` lets every INSERT through), and reaches its 42501 refusal before any RETURN (textual: `/* */` then `--` comments removed by
regular expression, string literals not tracked, so a `'--'` inside a literal, an `EXCEPTION WHEN OTHERS`
wrapper or a predicate call only inside a literal passes it — the executed proof is the local-db suite);
`caller_may_write_profile_role()` still has 2078's header in the catalog (LANGUAGE sql, STABLE, SECURITY
INVOKER, `search_path=public, pg_catalog`), still reads the role GUC and `session_user`, and, executed with the
role GUC set to `anon` and to `authenticated`, returns false (verifier G3 F1–F3, G3b A). That execution is ONE
sample per role with nothing but the role GUC set (no `request.jwt.*` claim): a definition that admits a client
only under another condition passes it, which is why the header check and rule 6's full-definition pin exist
(verifier G3b F).

**The probe fails closed (lead ruling G3-3).** If the applying role cannot `SET ROLE anon` / `authenticated`,
the `$pre$` block refuses before anything changes and the `$post$` block raises (it no longer skips the probe
with a NOTICE). **`$pre$` asks everything `$post$` asserts about pre-existing state** (verifier G3d F2, the
3974 class): the predicate's catalog header, its text and the executed probe are checked read-only in `$pre$`
too, so a database whose predicate would fail the postcondition is refused before the REVOKE, never committed
behind a red postcondition. **Pre-press check**, as the role that will apply the file:

```sql
select pg_has_role(current_user, 'anon', 'MEMBER'), pg_has_role(current_user, 'authenticated', 'MEMBER');
-- must return: true | true
select l.lanname, p.provolatile, p.prosecdef, p.proconfig
  from pg_proc p join pg_language l on l.oid = p.prolang
 where p.oid = 'public.caller_may_write_profile_role()'::regprocedure;
-- must return: sql | s | false | {"search_path=public, pg_catalog"}   (what the $post$ header check requires)
begin; set local role anon; select public.caller_may_write_profile_role(); rollback;
begin; set local role authenticated; select public.caller_may_write_profile_role(); rollback;
-- each must return: false   (the executed probe; a permission-denied error also counts as refusing)
```

`2401`'s header records `SET LOCAL ROLE anon` run on CI and on production (it reached a 42P17 policy error,
so the role switch itself was allowed), so the first check is expected to hold; it is the press's to confirm,
not this file's to assume.
**Rollback:** `db/rollback/2026-10-07-3742-profiles-authority-columns-server-only-rollback.sql` (drops the
trigger and re-opens the seven columns; NOT an exact inverse — `account_status`, `is_official` and 2163's nine
stay revoked by design, verifier G3d F4). **Guard:** `checkClientPrivilegeBoundary.ts`
rule 6 replays every GRANT/REVOKE on `profiles`, every trigger on it and every definition of
`caller_may_write_profile_role()`, and fails if any authority column ends client-updatable or unguarded
(`account_status`'s trigger is reported PENDING until 3600 lands). It is enforced in the always-run tier by
`src/test/profileAuthorityColumns.test.ts` (ci.yml node:test); its `--require` line in `check:security` runs
only in `live-db.yml`.

## 2026-10-08 — `3974` cannot be applied by the live applier: SKIPPED, re-issued as `3979_trip_kernel_admin_restore_participant_reissue.sql` (written; NOT applied anywhere)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3970` … `3973` | **applied** (run 37737811561, `applied_by='ci'`) | not applied |
| `3974_trip_kernel_admin_restore_participant.sql` | **applied, recorded, postcondition FAILED** (run 37737811561) — now SKIPPED by `ORDER_OVERRIDES.json` | not applied; never to be applied (skipped) |
| `3975` … `3978` | not applied (the run stopped at 3974) | not applied |
| `3979_trip_kernel_admin_restore_participant_reissue.sql` | not applied — a verified no-op there | not applied |

**What happened.** main `2de186f820` (#650), live-DB run 37737811561, job 113182011739: `3970`–`3973` applied
with their postconditions; `3974` printed "applied + recorded (one transaction)" and then
"apply-migrations STOPPED at 3974_trip_kernel_admin_restore_participant.sql (postcondition-failed) … 42P01:
relation "pg_temp._k3974_after" does not exist". `scripts/src/apply-migrations.ts` sends a file's body (with
its ledger row) and its post-COMMIT postconditions as SEPARATE Management API requests — separate sessions —
and 3974's body left the participant-family count in a session temp table that its postcondition read back.
CI's local-db replay runs a whole file in one psql session, so every pre-merge tier passed it. Behind it was
a second live-only failure: 3974's `$base$` precondition ("already present; this migration is not
idempotent by design") is not tagged `$pre$`, so certify stage 4 would re-run it after the commit.

**Why 3974 is not edited.** Its body and ledger row committed before the postcondition ran, so portava-ci
records it `applied_by='ci'` with the sha256 of the file at `2de186f820` (pinned by
`migration-order-overrides.test.ts`). An edited 3974 would be refused by the applier as drift.

**The fix.** `3979` is 3974's transform with 3974's three literals byte for byte (branch, dispatch entry,
declarations — generated from 3974 and test-pinned), a `$pre$` precondition, and a self-contained `$post$`
that re-derives the family-count fact from the installed branch (exactly two `v_family := 'participant'`,
one branch, one dispatch entry, immediately before ADMIN_HIDE_TRIP's). Where 3974 already ran it proves the
installed command is 3974's exact text and does nothing; any other installed version is refused.
`ORDER_OVERRIDES.json` skips 3974, superseded by 3979 (entry 4 below). 3975–3978 do not touch the kernel, so
3979's byte position is correct. Rollback: `db/rollback/2026-10-08-3979-trip-kernel-admin-restore-participant-reissue-rollback.sql`
(3974's inverse transform; deletes 3979's ledger row; supersedes 3974's rollback wherever 3979 is recorded).

**Measured (PGlite full-chain replay from 2093, with the applier's own `runPlan` / `classifyMigration` /
`buildApplyStatement` and `DISCARD ALL` before every request — a new session for temp tables and settings):**
- main's tree: 3970–3973 apply, 3974 stops "postcondition-failed: relation "pg_temp._k3974_after" does not
  exist" — the live failure, reproduced; certify stage 4 over that run's scope would also fail 3974's `$base$`.
- portava-ci's shape (3970–3974 as run 37737811561 left them), next run on this tree: plan pending =
  3975, 3976, 3977, 3978, 3979, no drift; all apply with postconditions; 3979 notices "installed exactly as
  3974 wrote it; nothing to do"; certify stage 4 over 3975–3979: 5 blocks, 0 failures; kernel md5 unchanged.
- a fresh chain (3974 skipped): 3970–3973, 3975–3979 apply with postconditions; kernel md5
  `b62068969e9fde69bc672ee34d5e125b`, identical to the 3974-installed kernel.
- 3979's refusals: a dropped or re-familied `v_family` assignment fails its `$post$`; an installed
  ADMIN_RESTORE_PARTICIPANT that is not 3974's text is refused with no ledger row; its rollback then a
  re-apply returns the identical kernel.
- the psql-style replay of the whole chain on this tree (`resolve-order.mjs`, 3974 skipped): 439 applied,
  1 known-unreplayable (2970), 0 unknown failures.

**Do not re-run run 37737811561.** A re-run keeps its run id, and certify scopes stage 4 to the ledger rows
tagged with it — 3970–3978 — so it would re-run 3974's `$base$` and `$post$` (both fail) and 3971's `$post$`
(fails: 3973 drops `routes_api_try_spend`, which 3971's postcondition calls). The next run on main after this
change has a new id and certifies only what it applies.

**Also in this change.** `audit:schema` ALLOWLIST `function:routes_api_try_spend` (3971 creates it, 3973
drops it; bound to both by `auditSchemaAuthzResolution.test.ts`). `check:migration-session-state` (static
tier and check:all): a block the applier or certify sends as its own request reads no temp table or
session setting another request left behind, and certify never re-runs an untagged already-applied guard.
It names three such blocks in files already applied on portava-ci — 2570, 2745, 2798 — as KNOWN: correct
under the applier, they fail certify stage 4 on a database whose certification run applied them (a fresh
one, portava-beta).

## Apply-order overrides

**What.** `artifacts/api-server/src/migrations/ORDER_OVERRIDES.json` is the single declared list of
departures from byte-wise filename order. The canonical apply order is: sort every `*.sql` filename
byte-wise (§ "Prefix collisions" above; the header of `scripts/src/apply-migrations.ts` explains why
that base is safe), then apply the file's `overrides` in list order. There are two kinds of entry:

- a **move** — `{move, before|after, why, evidence}` — removes `move` and re-inserts it immediately
  before or after its anchor;
- a **skip** — `{skip, superseded_by, why, evidence}` — leaves `skip` out of the chain altogether. It
  is never applied and never pending, and the harness never runs it. On a real apply, a skipped file
  with no ledger row is recorded with 2254's backfill semantics — `applied_by='backfill'`,
  `checksum='backfill'`, a note naming the override, `ON CONFLICT (filename) DO NOTHING` — a row that
  asserts the filename exists and never that it ran. `--apply-unproven` naming a skipped file exits 2.

Nothing else moves. Two places honour the list, and nothing else may replay the chain in a different
order:

- the applier, `scripts/src/apply-migrations.ts` — `orderMigrations` (byte order, then
  `applyOrderOverrides`). `planApply` applies the overrides to the WHOLE on-disk list before it takes
  the pending set, so a pending set that contains neither file of a move is unaffected. Every run that
  reaches the plan prints each override (a move's new neighbours and whether either file is pending; a
  skip's successors and whether a backfill row will be recorded), and the dry run lists skipped files;
- the local replay harness, `artifacts/api-server/scripts/local-db/up.sh`, through
  `resolve-order.mjs` — the same algorithm in plain Node; `scripts/src/migration-order-overrides.test.ts`
  asserts the two produce the identical chain for the real tree.

An entry naming a file that is not on disk — moved, skipped, anchor or `superseded_by` — is a hard
refusal: the applier exits 2 before it reaches a network, the harness aborts. A missing overrides file
is the same refusal, not "no overrides". A stale entry is never silently ignored, because a chain that
quietly went back to byte order replays the very precondition refusals the entries exist to prevent.

The file sits beside the migrations it reorders and is not one: every reader of `src/migrations`
(`check:migration-prefixes`, the ledger and inventory checks, `auditMigrationsVsLive.ts`, the
telegraph inventory, `check:frozen-dir`'s `MIGRATION_SHAPED_RE`) filters on `.sql`.

**Why.** A clean replay must be deterministic AND must reach the state the reference database
(`portava-ci`) actually holds. Byte order did not, for ten files: the local-db job carried them in
`KNOWN_UNREPLAYABLE.json` (2136, 2140, 2276, 2277, 2278, 2279, 2292, 3002, 3003, 3310). Every replay
below is CI's `postgis/postgis:16-3.4` service container (ci.yml `api-server-local-db`), chain from
2093 onto the 2026-08-19 baseline.

**The entries (five).**

1. **`2136_profiles_auth_users_convergence.sql` AFTER `2139_shared_content_tombstones.sql`.** 2136 has
   two preconditions that only later-sorting files satisfy. Its second refuses while any FK to
   `public.profiles` is NO ACTION/RESTRICT, or SET NULL onto a NOT NULL column — `2138` performs those 61
   conversions. Its third refuses while any of 16 named shared-content tables keeps a CASCADE edge to
   profiles — `2139` re-rules them; its header calls itself "Second prerequisite for 2136". Placing
   2136 after 2139 puts both ahead of it.
   - Provenance: PR #111 (`claude/d6-rulings-20260823`, merged 2026-08-23) introduced 2138 and 2139 as
     2136's prerequisites and applied 2138 before 2136 on portava-ci; the ledger rows for 2136 and
     2138 are `applied_by='backfill'` (2254's seed), so the ledger cannot order them and 2136's own
     preconditions do.
   - Measured. Byte order, run 37442240254 (main `b102255da`): 2136 refuses "PRECONDITION FAILED: 54
     foreign key(s) to public.profiles would reject a cascading delete" and applies only on the
     post-chain retry. With 2138 moved before 2136 and nothing else, run 37445105786: 2136 refuses at
     its third precondition instead, "PRECONDITION FAILED: 14 CASCADE edge(s) would DELETE records
     belonging to other users once this migration lands." With 2136 after 2139, run 37446087758: 2136
     replays in order.
   - End state unchanged, which is why the auditors may keep reading byte order: 2136 writes only
     `profiles_id_fkey` (profiles → auth.users, CASCADE) and its comment, and only READS the FKs onto
     profiles; 2137 writes intel triggers, 2138 and 2139 rewrite FKs owned by other tables.

2. **SKIP `2137_intel_stmt_trigger_removal.sql`, superseded by
   `2134_intel_stmt_triggers_dropped_before_campaign.sql` and `2292_intel_stmt_trigger_removal_ig_campaign.sql`.**
   - 2130 creates `intel_append_only_stmt()` and a statement-level trigger executing it on each of
     intel_observations / intel_evidence / intel_confirmations. 2276 and 2277 require the function at
     their preconditions (2276's lines 73-74), and 2276, 2277 and 2279 each attach one more statement
     trigger to their own new table. 2292 drops those three and then, if the function still exists,
     refuses while ANY other trigger executes it, and drops it. 2137 drops 2130's three triggers AND
     the function, without CASCADE, in one transaction.
   - So the state portava-ci holds — read 2026-10-06: `intel_append_only_stmt()` absent,
     `intel_append_only()` present, no `*_no_update_delete_stmt` trigger on any intel table, the
     `*_no_truncate` guards present; ledger: 2137 `backfill` (unverified), 2276 `ci` 2026-09-04
     15:27:27, 2292 `manual` 2026-09-05 11:36:06 — needs 2130's triggers gone BEFORE 2292 while the
     function survives UNTIL 2292. No position of 2137 gives that, measured and proved: before 2276
     (byte order, run 37442240254) 2276 refuses "2130 append-only trigger functions are missing" and
     seven files follow it down; between 2276 and 2292 (2137 after 2279, run 37445105786) "ERROR:
     cannot drop function intel_append_only_stmt() because other objects depend on it"; after 2292,
     2292's postcondition refuses because 2130's three triggers still execute the function.
   - **The 2134 reissue.** `2134_intel_stmt_triggers_dropped_before_campaign.sql` (new, 2026-10-06, at a
     free prefix in the 2100-2999 band) is 2137's trigger half and nothing else: precondition 2130's
     tables exist; `DROP TRIGGER IF EXISTS` on the three `*_no_update_delete_stmt`; postconditions that
     none remain and that the three row-level `*_no_update_delete` and three `*_no_truncate` guards do.
     It must never drop the function — 2276-2279 need it and 2292 owns its removal. Replayed: 2130 →
     2134 (triggers gone, function kept) → 2276/2277/2279 (function present; their own statement
     triggers created) → 2292 (drops those, finds no other executor, drops the function) → 3002, 3003,
     3310. On portava-ci 2134 is a no-op: every DROP is IF EXISTS and none of the triggers exists there.
     It is a new migration, so it applies to portava-ci on merge like any other.
   - End state unchanged for the auditors: byte order still ends with no statement trigger and no
     function (2137 then 2292 IF EXISTS); the replay order ends the same way (2134 then 2292).

3. **`2140_deletion_receipt.sql` AFTER `2178_deletion_status_check_converge.sql`.** 2140's
   postcondition requires `user_deletion_requests`' status CHECK to permit `completed`. The replay's
   baseline is PRODUCTION's structure, whose CHECK is `('pending','cancelled','executed')`; 2178 adds
   `completed`. With 2136 replaying cleanly ahead of it (run 37446087758) 2140 still refuses
   "POSTCONDITION FAILED: status CHECK does not permit 'completed', which AccountDeletionService
   writes;" — its old `KNOWN_UNREPLAYABLE.json` entry blamed 2136's shape, wrongly. portava-ci's CHECK
   read 2026-10-06 is `status = ANY (ARRAY['pending','executing','cancelled','executed','completed','failed'])`
   and 2178's header records that CI always had `completed`. No file in 2141-2177 references
   `user_deletion_requests`.
   - **Stated plainly: this entry reproduces the CHECK 2140 found on portava-ci, not the calendar.**
     2140 (committed 2026-08-23) predates 2178 (2026-08-27) and passed there on CI's own drifted CHECK;
     the harness's baseline does not have that drift, so 2140 must follow the file that supplies it.
   - End state unchanged: 2140 and 2178 touch different parts of `user_deletion_requests` (2140 the key,
     columns, indexes and FKs; 2178 only the status CHECK, which 2140 reads).

4. **SKIP `3974_trip_kernel_admin_restore_participant.sql`, superseded by
   `3979_trip_kernel_admin_restore_participant_reissue.sql`.** The first skip whose defect is in the LIVE
   apply path rather than the replay: 3974 replays in one psql session, and no position lets the live
   applier apply it, because its postcondition reads `pg_temp._k3974_after` from a session the body's
   request owned (the 2026-10-08 section above).
   - Provenance: portava-ci ledger 3974 `applied_by='ci'`, notes `run=37737811561` (main `2de186f820`), body
     committed, postcondition failed. The row is left untouched; 3974 is out of the chain, so it is never
     pending and its unchanged checksum still matches.
   - Measured: the split-session simulation refuses 3974 at its postcondition with the live error and
     passes 3979 on a fresh chain and on portava-ci's shape. The psql replay passes both ways, so the
     local-db job cannot show the difference; that is the defect.
   - End state unchanged: the same kernel definition (md5 equal) whether 3974 or 3979 installed the
     command; in byte order (the auditors) 3979 runs after 3974 and is a verified no-op.

5. **SKIP `4383_restore_service_grants.sql`, superseded by 2093, 2920, 3376 and 3486.** The only entry that
   rests on an owner decision as well as a measurement. On 2026-12-18 the owner kept PR 827's limits on four
   `service_role` privileges (decision D1): SELECT on `discovery_admin_audit_events`, `recommendations` and
   `discovery_shadow_serves`, and INSERT on `creator_rule_versions`.
   - 4383 only repeats the four grants those earlier files make. After the release history alone it changes no
     catalog fact. After PR 827's 4053, 4059, 4075 and 4076 it gives back exactly the four privileges they
     took away, and the final checks of 4059 and 4075 then fail.
   - Provenance: portava-ci holds receipts for those four PR 827 files and lists 4383 as pending
     (run 50255175040). The first real planner run there records 4383 as `backfill` and runs none of it. The
     row's note gives the owner decision as the reason.
   - Where 4383 already ran, the entry undoes nothing. The planner says so, and warns when the four files are
     recorded too. `certify:migrations` fails in stage 3 while one of the four privileges is open.
   - The planner still refuses a batch that would run 4383 beside any of the four files. That guard stays, in
     case this entry is ever removed. It cannot fire while the entry is here, so `releaseHold()` now says openly
     what that refusal did by accident: no pending file reaches a database with PR 827's history until a person
     lifts the hold. A merged tree is held everywhere, beta included. Steps 7 and 11 under "Rollback" in the README
     below say when and how to lift it. The commit that lifts it must also update this paragraph.
   - Do not remove the entry to get a privilege back. 4383 would not become pending again. Get a new owner
     decision and write a forward migration with its own number.
   - Evidence: `docs/qualification/migration-crosswalk-dec18/README.md`.

**Measured with all three in place:** run 37450105833 (job 112224419923, head `fff4e5bf6`) — 411 files
applied in order, 2 known-unreplayable of 413, 0 applied on the post-chain retry, database suites
580/580 with 0 skipped. `KNOWN_UNREPLAYABLE.json` now holds only `2490_destructive_privilege_boundary.sql`
(a PostgreSQL 17 privilege on a 16 harness) and `2970_stamp_definitions_evidences_presence.sql` (seed
rows a structure-only baseline cannot carry); neither is an order defect.

**Adding an entry.** Only with a MEASURED fact about what the reference database received or holds —
the ledger provenance (`applied_by`, `applied_at`) of the files involved, and for a skip the live state
its successors reach — plus a replay that refuses without the entry and passes with it, all recorded in
`why` / `evidence`. A skip is for a file that NO position replays and whose effect other files reach;
it never hides a file that merely fails. Never add an entry to paper over a NEW migration's ordering:
a new migration must sort correctly by its own number (`check:migration-prefixes`, the 2100-2999 and
3000-3999 bands); if it needs a file that sorts after it, it needs a later number, not an override.
Check that the entry leaves the chain's end state unchanged (the auditors read byte order), then re-run
the local-db CI job and remove every `KNOWN_UNREPLAYABLE.json` entry that now replays — `up.sh` aborts
until you do.

**Not yet honoured:** `.github/scripts/clean-build-proof.sh` (workflow_dispatch only, destructive,
targets portava-ci) still replays `>= "2100"` in plain byte order. It would run 2136, 2137 and 2140
exactly as the harness did before these entries; it was left untouched here, and is the third replayer
that should read `resolve-order.mjs`. It would run 4383 too. Since 2026-12-18 it refuses before its DROP
while `releaseHold()` exists, and on any database with a table or receipt of PR 827 (GATE 3).

## 2026-10-07 — `3670_memory_deletion_dead_letters.sql`, written and NOT applied anywhere (lane H)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3670_memory_deletion_dead_letters.sql` | **not applied** | **not applied** |

**What it adds (Highlights/Memories spec §21, census H193).** One table, `memory_deletion_dead_letters`:
one row per Memory whose §21 deletion lifecycle (`services/memory/memoryDeletionLifecycle.ts`) exhausted a
step's retries — the failed steps, the furthest state reached, the steps' failure text, the lifecycle
version, a repeat count and first/last failure times, and `resolved_at`, stamped by a later run that
completes. No Memory content. RLS on with no policy; anon and authenticated get nothing; service_role gets
SELECT, INSERT, UPDATE and NOT DELETE (a resolved letter is stamped, never removed). `memory_id` cascades from
`public.memories` and `owner_id` from `auth.users`, so account deletion erases every letter without a service
step (`deletionDispositions.ERASED_BY_CASCADE`).

**Safe to leave unapplied.** The writer reads 42P01 / PGRST205, reports `deadLetterDurable: false` with that
reason, and the deletion itself is unaffected — the behaviour before this file. No function or trigger.

**One flag, seeded FALSE: `memory_deletion_redrive_enabled`.** It gates `lib/memoryDeletionRedriveScheduler.ts`
(hourly): ON, open letters whose Memory is still deleted (or gone) are re-run through the §21 lifecycle, and a
letter whose Memory is not deleted is closed as moot without running any step. OFF / absent: one flag read a tick.
The postcondition refuses a seed that finds it ON; turning it on is the owner's call.

**Rollback:** `db/rollback/2026-10-07-3670-memory-deletion-dead-letters-rollback.sql` — refuses while any letter
is still open (an unfinished deletion) or the flag is ON, otherwise drops the table, the FALSE flag row and its ledger row.

## 2026-10-07 — `3671_memory_resurfacing_preferences.sql`, written and NOT applied anywhere (lane H)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3671_memory_resurfacing_preferences.sql` | **not applied** | **not applied** |

**What it adds (spec §3 / §11, census H36; approved by the lead 2026-10-07).** One table,
`memory_resurfacing_preferences` (`memory_id`, `owner_id`, `control`, `created_at`; primary key `(memory_id, control)`):
the four Memory-scoped §11 controls, named exactly as 2720 names them — DO_NOT_RESURFACE, DO_NOT_INCLUDE_IN_RECAPS,
KEEP_PRIVATE_FOREVER, RETAIN_BUT_DO_NOT_PERSONALIZE. A row is the control ON; clearing deletes it. RLS on with no
policy; service_role SELECT / INSERT / DELETE only (a control is set or cleared, never edited). Cascades from
`memories` and `auth.users`. No flag, function or trigger.

**Safe to leave unapplied.** `services/memory/memoryResurfacingControls.ts` reads an absent table as "no control
set" (true: no row can exist) and an UNREADABLE one as kept private (fail closed). The routes answer 404
`feature_disabled` until it is applied.

**Rollback:** `db/rollback/2026-10-07-3671-memory-resurfacing-preferences-rollback.sql` — refuses while any row (a
person's recorded choice) exists, otherwise drops the table and its ledger row.

## 2026-10-07 — `3672_memory_item_visibility.sql`, written and NOT applied anywhere (lane H)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3672_memory_item_visibility.sql` | **not applied** | **not applied** |

**What it adds (spec §10 "Media visibility is independent from Memory visibility", census H80).**
`memory_items.visibility`, nullable, with one non-null value: NULL means the photo inherits its Memory's audience
(every existing row; nothing changes on apply), and `'only_me'` means the photo is the owner's alone. It can only narrow.
It also re-creates `memory_items_public_read` with `memory_items.visibility IS NULL` in front of its unchanged EXISTS,
so a private photo of a public Memory is not readable straight through PostgREST either. The owner policy is unchanged.
The postconditions check the column, the CHECK, the policy text, and that no row changed audience.

**Safe to leave unapplied.** `services/memory/memoryItemVisibility.ts` reads the hidden set in a separate query. A 42703
naming the column means no photo can be hidden, which is true. Any other failure refuses the read (fail closed). The owner's
switch (`PUT /memories/:id/items/:itemId/visibility`) answers 404 `feature_disabled` until 3672 is applied.

**Rollback:** `db/rollback/2026-10-07-3672-memory-item-visibility-rollback.sql` refuses while any photo is `only_me`
(rolling back would expose it). Otherwise it restores the 0067 policy verbatim and drops the column and its CHECK.

## 2026-10-07 — `3673_memory_corrections.sql`, written and NOT applied anywhere (lane H)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3673_memory_corrections.sql` | **not applied** | **not applied** |

**What it adds (spec §3 `memory_corrections`, §4 truth precedence; census H28, H48, H49, H73, H242).**
`memory_corrections` (`id`, `memory_id`, `owner_id`, `field`, `kind`, `place_id`, `canonical_location_id`, `source`,
`created_at`): the owner's statements about a Memory's place. `assert` states the place reference (the latest wins);
`reject` names exactly one value as a durable negative constraint. `field` is CHECKed to `'place'`, the only fact built.
Append-only: `public.intel_append_only()` (2130) refuses UPDATE. RLS is on with no policy, and `PUBLIC`, `anon` and
`authenticated` are revoked in the same file. `memory_id` cascades from `memories` and `owner_id` from `auth.users`.
**Erasure (lead ruling H-13, added before the file was applied anywhere):** `service_role` holds SELECT, INSERT and
DELETE. The DELETE is for the §21 lifecycle's purge of a deleted Memory's corrections, and the database holds it to that:
a row-level `BEFORE INSERT OR DELETE` trigger, `public.memory_corrections_guard()` (SECURITY DEFINER, `search_path`
pinned), refuses a DELETE while the Memory is live and its owner's account exists (so the §21 erasure after the soft
delete and the two cascades are the only deletes), and refuses an INSERT onto a deleted Memory. The postconditions check
RLS, the grants, both triggers, the guard's EXECUTE revoke and both cascades. Rehearsed on PGlite only (apply, replay,
grants, guard, both cascades, rollback), never on a Supabase project.

**Safe to leave unapplied.** `services/memory/memoryCorrections.ts` treats 42P01 / PGRST205 as "no correction", which is
true, so place resolution behaves as before. Any other failure, or a full 1000-row page, makes the place unreadable.
PATCH /memories/:id goes ahead without recording when the table is absent. `GET|POST /memories/:id/corrections` answers
404 `feature_disabled` until 3673 is applied.

**Rollback:** `db/rollback/2026-10-07-3673-memory-corrections-rollback.sql` refuses while any correction exists (dropping
one would put an owner back at a place they rejected). Otherwise it drops the table, which drops its triggers, and the
guard function; the shared `intel_append_only()` is untouched. Re-run, it is a no-op.

## 2026-10-07 — `3800_passport_place_stamps.sql`, written and NOT applied anywhere (lane M)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3800_passport_place_stamps.sql` | **not applied** | **not applied** |

**What it is.** The uniqueness half of census-passport P61 under lead ruling D-84 (a verified check-in at a
canonical place earns a Place stamp, one per person per place). It rebuilds `passport_stamps_dedup_idx`
partial (`WHERE stamp_type <> 'place'`), adds `passport_stamps_place_dedup_idx (user_id, place_id) WHERE
stamp_type = 'place'` and the CHECK `passport_stamps_place_has_place_id`, and seeds
`passport_place_stamps_enabled` FALSE. **It requires 2880** (the `'place'` label) and refuses to run without
it. Rollback: `db/rollback/2026-10-07-3800-passport-place-stamps-rollback.sql`, which refuses while the flag
is on or any Place stamp exists.

**Before the press, read the live index.** `SELECT pg_get_indexdef('public.passport_stamps_dedup_idx'::regclass);`
Two forms are named in this repository: the baseline's plain `(user_id, stamp_type, country, city)` (the only one any
file creates), and the `COALESCE(country, '')`/`COALESCE(city, '')` form that 2880's header names as live (no migration
creates it; corrected 2026-10-08, it was first attributed to 0042). 3800 accepts exactly those two, or the partial form of
either on a replay. It rebuilds the same column list with the `'place'` predicate, so how a NULL-city stamp
deduplicates never changes. It refuses any other definition, and the rollback restores the form it found.
**Turning the flag on** also needs `hidden_gems_passport_enabled` ON: the one writer is the hidden-gem
verify-visit.

## 2026-10-08 — `3801_posts_release_timing_columns_withheld.sql`, written and NOT applied anywhere (lane M)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3801_posts_release_timing_columns_withheld.sql` | **not applied** | **not applied** |

**What it is.** The PostgREST half of census-media N2 (verifier M3 finding N2b, census-media §50.16). On a
"Publish after I leave" post, `posts.updated_at` is the instant the author left the place (the geofence-exit
UPDATE) and then the release instant (the delayed-publish worker's UPDATE): `trg_posts_updated` stamps every
update. The API tells a non-author the creation instant instead, but 3362 grants `SELECT (updated_at)` to
`anon` and `authenticated`, so any signed-in user read the real instant through PostgREST. 3801 revokes the
table-level `SELECT` from `anon`, `authenticated` and `PUBLIC` and grants 3362's column list minus `updated_at`
and `publish_at` (release timing by definition; nothing writes it today). No policy, row, function or write
privilege changes; `service_role` (the API) still reads every column. No client code reads `posts`.

**It accepts two starting states.** 3362's end state (column grants), or 2148's (a table-level client
`SELECT`). **Production is in 2148's state** (the lead's read-only catalog read, 2026-10-08): 3362 was never
applied there, so in production every `posts` column — the GPS columns and `published_at` included — is
readable with the public key today, and 0 delayed posts existed that day. Applying 3362 and then 3801 (chain
order) and applying 3801 alone end in the same state. Anything else — PUBLIC holding a privilege, a grant
option, a write privilege, only one of the two roles, a column grant 3362 never made, a client privilege granted
by someone other than the table owner — refuses the apply.

**`certify:migrations`.** 3362's re-runnable postcondition pins `updated_at` as client-readable, so stage 4
would fail it on any run that has both files in scope (every full-chain build, the beta bootstrap included),
the class that withdrew lead ruling G-2. 3801's header line
`-- certify:supersedes-postconditions 3362_posts_client_column_grants.sql` declares the supersession: while
3801 is recorded applied, stage 4 holds 3362's postcondition back, names it in its report, and re-runs 3801's in
its place (`planPostconditionRerun`, `src/scripts/lib/migrationSqlBlocks.ts`). 3801's postcondition asserts
everything 3362's did with the narrower set, plus the release-timing columns. It declares the same for
`2148_posts_write_boundary.sql`, whose postcondition ("anon holds SELECT only", table-level) has failed every
full-chain re-run since 3362 removed that `SELECT`, and which 3801 itself removes where 3362 never ran; 2148's
other assertions (RLS on, a SELECT policy, the two verification columns, no client column INSERT/UPDATE) are
carried into 3801's postcondition. **A full-chain stage-4 re-run is red for other, older reasons as well:**
re-running every postcondition of every file from 2093 on a PGlite full-chain replica of this branch (after
merging #650), 38 blocks fail without 3801's two declarations and 36 with them (2148's and 3362's are the two held
back). The 36 are all pre-existing: point-in-time counts that later migrations change, temp tables gone after
commit, a second-apply guard left untagged (3974), and grants a later file narrows (2151, 2158, 2160 among them).
Only 3362's failure is 3801's doing.

**Rollback:** `db/rollback/2026-10-08-3801-posts-release-timing-columns-withheld-rollback.sql`. It re-grants
`SELECT (updated_at, publish_at)` — 3362's end state, and with it N2b — and deletes 3801's ledger row. It never
restores a table-level `SELECT`. **3801 is not idempotent:** a second apply refuses in its precondition.
**Rollback order (verifier M4 F1, 2026-10-08):** 3801's rollback first, then 3362's if 2148's state is wanted.
`db/rollback/2026-09-27-3362-posts-client-column-grants-rollback.sql` now refuses unless both client roles read
`updated_at` and `publish_at`. Before that check, it applied on 3801's state and restored a table-level client
`SELECT` with 3801 still recorded applied. 3801's own rollback then refused, so the ledger could not be cleared
by the documented path. That rollback file is applied nowhere, so it was edited in place.

**The supersession mechanism, hardened (lead ruling CERT-1, 2026-10-08).**
- The marker is read only from a file's leading comment header.
- The planner itself refuses a superseder that has no re-runnable postcondition. It then re-runs the superseded
  file, and stage 4 fails on the refusal.
- Every declaration on disk is held to three rules:
  - every relation the superseded postconditions name is named by the superseder's;
  - every column literal in the superseded never/withheld arrays appears in the superseder's postcondition;
  - at the chain end the superseded block fails and the superseder's passes.
- Tests: `certifyPostconditionSupersession.test.ts` and `db/postconditionSupersession.db.test.ts`.

### Correction: `3362_posts_client_column_grants.sql`

3362's header lists `updated_at` and `publish_at` among the columns "no location rule applies to"
("timestamps of the post itself"). For a "Publish after I leave" post that is false: `updated_at` dates the
author's exit and release, and `publish_at` is a scheduled release time. 3801 withholds both. The file itself
is not edited (it is applied on `portava-ci`, and its bytes are checksummed; see "An applied migration file is
a historical artifact" above).

## 2026-10-08 — `3652_availability_signal_contract.sql`, written and NOT applied anywhere (lane T)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3652_availability_signal_contract.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T22 / T23 / T27 — Telegraph §4.1's AvailabilitySignal contract, NEARBY as
its own permission, and the mutual ETA grant. Three service-role-only tables (RLS on, no policy, every
client privilege REVOKEd — rule 4): `availability_audience_policies` (an owner's named audience:
`crew_only` / `mutual_follow_and_crew` / `public`), `nearby_consents` (the Nearby opt-in; no row = not
opted in) and `eta_coordination_grants` (one person's grant to another, ≤ 12 hours, CHECKed). Three
columns on `availability_windows`: `audience_policy_id` (a COMPOSITE foreign key to the owner's OWN policy,
ON DELETE RESTRICT; NULL = the default audience, mutual follows and crew only — proposed ruling P-T10),
`proximity_visibility` (NOT NULL DEFAULT `'HIDDEN'`, CHECKed to §4.1's four rungs) and `geography_scope`
(NULL or neighborhood / city / region). One flag, `availability_signal_contract_enabled`, seeded FALSE
(beta policy: OFF).

**What reads and writes it.** Only behind the flag: `services/telegraph/availabilitySignalContract.ts`
on `GET /api/nearby/reachable` (it only narrows; an unreadable flag applies it; any failed read answers
503), and `routes/availabilitySignal.ts` (`/me/nearby-consent`, `/me/availability-audience-policies`,
`/me/availability-windows/:id/signal`, `/me/eta-grants[/:userId]`; 404 while the flag is off).

**Without it.** The flag is off, so nothing reads it. With the flag ON and 3652 absent, Nearby answers 503
and the routes answer 503 on their first read — never a wider answer. Nearby itself stays dark behind
`nearby_reachable_enabled`.

**Deletion fate.** All three tables ERASED_BY_CASCADE (`lib/deletionDispositions.ts`, registered in
POST_BASELINE_TABLES); the deletion-graph snapshot regenerated.

**Prefix band.** 3652 is in lane T's band (3650-3669).

**Rollback:** `db/rollback/2026-10-08-3652-availability-signal-contract-rollback.sql` drops the columns,
the tables and the flag row, and deletes the ledger row. Turn the flag off first.


## 2026-10-08 — `3653_availability_client_reads_withheld.sql` and `3762_profiles_open_to_meet_client_read_withheld.sql`, written and NOT applied anywhere (lane T)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3653_availability_client_reads_withheld.sql` | **not applied** | **not applied** |
| `3762_profiles_open_to_meet_client_read_withheld.sql` | **not applied** | **not applied** |

**What they are.** Lead rulings P-T1 ("invisible mode hides availability from everyone incl. crew") and P-T1a
(`profiles.open_to_meet` is availability, withheld on every non-self door) on the one door the API cannot
guard: PostgREST. The baseline grants anon and authenticated ALL on `user_availability` and
`quick_availability_status`, whose friend / circle / trip SELECT policies admit a crew-mate, and column
SELECT on `profiles.open_to_meet`, which `profiles_select` admits for every non-private row (to anon too).
No row policy can ask whether the owner is invisible, so a crew-mate read an invisible person's weekly grid
and live "free now" status, and the public anon key their "open to meet", straight from PostgREST.
**3653** REVOKEs ALL on the two tables from PUBLIC, anon and authenticated (the G-1 shape: no client path
uses them — the app goes through `/api/me/availability` and `/api/me/quick-availability`, and every server
reader runs on the service client). **3762** REVOKEs SELECT (open_to_meet) on `profiles` from the same three;
UPDATE (open_to_meet) and every other column grant are untouched. Policies, rows, RLS and service_role are
untouched by both.

**Why 3762 is outside lane T's band (3650-3669).** 3740 re-grants the baseline's `profiles` column list,
`open_to_meet` included; a band-T number sorts before 3740 and would be undone on every chain replay and in
every pending-apply order. It must sort after 3740 (and 3742). 3760/3761 are Telegraph's (#628); 3762 was
unused on origin/main and every origin branch on 2026-10-08. The lead may renumber it — the constraint is
"after 3740" (pinned by `telegraphAvailabilityClientDoor.test.ts` A-3). 3740's postcondition pins its
SELECT list as an upper bound plus the columns the app reads, so it stays green after 3762.

**Requires.** 3653: both tables, RLS on. 3762: no client TABLE-level SELECT on `profiles` (3740's state;
production's shape) — otherwise it refuses ("Apply 3740 first").

**Proof.** `src/test/telegraphAvailabilityClientDoor.test.ts` (offline: the chain's end-state ACL folded in
apply order, the ordering pin, certify shape, and the premise that no client tree reads the two tables or
the column); `src/test/db/telegraphAvailabilityClientDoor.db.test.ts` (local-db tier: a real friend's real
read refused, postconditions bite, 3740's postcondition still green after 3762).

**Rollback:** `db/rollback/2026-10-08-3653-availability-client-reads-withheld-rollback.sql` (re-grants
SELECT, INSERT, UPDATE, DELETE — the post-2490 state) and
`db/rollback/2026-10-08-3762-profiles-open-to-meet-client-read-withheld-rollback.sql` (re-grants the one
column's SELECT); each deletes its ledger row. Both RE-OPEN the door.

## 2026-10-10 — `3674_memory_graph_model.sql`, `3675_memory_graph_backfill.sql`, `3676_memory_graph_kernel.sql`, written and NOT applied anywhere (lane H band)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3674_memory_graph_model.sql` | **not applied** | **not applied** |
| `3675_memory_graph_backfill.sql` | **not applied** | **not applied** |
| `3676_memory_graph_kernel.sql` | **not applied** | **not applied** |

**Decision and plan:** `docs/architecture/memories-graph-model-decision.md`. Census H20, H26, H27, H39, H134, H135, H150, H151,
H194, H195, H196, H213 and H214.

**Requires 2993 then 2994.** Both are on portava-ci and not on production. 3674's `$pre$` refuses without
`memory_relations` and its unique edge key.

**3674, additive.**
- **`memories.source_mode`.** It is added with the constant default `LEGACY_IMPORTED`, which PostgreSQL stores as the
  column's missing value: every existing row reads `LEGACY_IMPORTED`, no row is rewritten, no trigger fires, and no
  `updated_at` moves. The default is then set to `USER_CREATED` for new rows.
- **`memory_relations.source_mode`.**
- **`memory_entity_links`**, a `security_invoker` view with client roles revoked.
- **`memory_id_redirects`.** It cascades from both Memories and from `auth.users`. RLS is on, there is no policy, and
  `PUBLIC`, `anon` and `authenticated` are revoked.
- **`memory_graph_shadow_daily`**, counts only, with its increment function. Same RLS and revoke posture as the redirects.
- **The mirror functions and the backfill function.**
- **Five triggers.**
  - The INSERT half of the mirror never fails a legacy write.
  - The REMOVAL half is never swallowed: tag deleted or withdrawn, soft delete, hard delete, episode delete.
- **Three flags, all FALSE:** `memory_merge_split_enabled`, `memory_graph_shadow_read_enabled` and
  `memory_graph_read_cutover_enabled`.

**3675.** Backfills `LEGACY_IMPORTED` edges through the mirror. Its postcondition re-derives the expected set with its
own SQL and requires exact equality.

**3676.** `memory_graph_kernel_execute`, which runs MERGE_MEMORY and SPLIT_MEMORY with events, outbox, receipt and audit
in one transaction.

**Safe to leave unapplied.**
- `GET /memories/graph` reads nothing new with its flags off.
- The redirect read treats an absent table as "no merge".
- The merge and split routes answer 404 `feature_disabled`.

**Proof.** `artifacts/api-server/sql/rehearsals/3674_00_seed.sql` and `3674_01_memory_graph_behaviour.sql`, run on a
PGlite full-chain replica:
- every block passes;
- 18 of 18 SQL mutants are killed;
- the live applier's split-session apply was simulated (`$pre$`, body and `$post$` as separate sessions) and is clean;
- every file applies twice idempotently.

The route behaviour is covered by `src/test/memoryGraphModel.test.ts`.

**Rollback, in reverse order.**
- `db/rollback/2026-10-10-3676-memory-graph-kernel-rollback.sql` drops the function.
- `db/rollback/2026-10-10-3675-memory-graph-backfill-rollback.sql` deletes the derived `LEGACY_IMPORTED` edges.
- `db/rollback/2026-10-10-3674-memory-graph-model-rollback.sql` REFUSES while any redirect exists (a merged URL would
  stop resolving) or any `USER_CREATED` edge exists (split lineage). Otherwise it drops everything 3674 added.

## 2026-10-10 — `3660_telegraph_dm_group_formation.sql`, `3661_telegraph_group_controls.sql`, `3662_telegraph_relationship_context_flag.sql`, written and NOT applied anywhere (lane T-GRP)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3660_telegraph_dm_group_formation.sql` | **not applied** | **not applied** |
| `3661_telegraph_group_controls.sql` | **not applied** | **not applied** |
| `3662_telegraph_relationship_context_flag.sql` | **not applied** | **not applied** |

**3660 (census-telegraph T212 / T213).** Widens `message_threads_thread_type_check` to admit `group` and adds a
`group` arm to `chk_thread_context` (no trip, no circle); every existing arm is restated verbatim. Seeds
`telegraph_dm_group_formation_enabled` **FALSE**. Thread access stays membership-only (2402's policies do not read
`thread_type`) and client roles have no INSERT path, so nothing is widened for a client. `POST
/api/threads/:id/add-people` creates a NEW group from a DM plus the added people; the DM is read, never written.

**3661 (T417).** Two server-only tables: `telegraph_thread_controls` (slow mode, posting / media / link policy; no
person column) and `telegraph_thread_member_mutes` (both person columns `REFERENCES auth.users ON DELETE CASCADE`;
classified ERASED_BY_CASCADE in `lib/deletionDispositions.ts`). RLS on, no policy, `REVOKE ALL` from PUBLIC / anon /
authenticated, service_role granted exactly what the routes use. Seeds `telegraph_group_controls_enabled` **FALSE**,
registered RESTRICTIVE_WHEN_ON and read three-valued. With the flag off neither table is read and every send is
decided as before.

**3662 (T380).** Seeds `telegraph_relationship_context_enabled` **FALSE** only; the relationship is derived on read,
nothing is stored.

**Postconditions** recompute from the catalog and the flag rows only (no session state).

**Rollback.**
- `db/rollback/2026-10-10-3662-telegraph-relationship-context-flag-rollback.sql` deletes the flag row.
- `db/rollback/2026-10-10-3661-telegraph-group-controls-rollback.sql` drops both tables (controls and mutes are lost;
  removals stay, they are `left_at`).
- `db/rollback/2026-10-10-3660-telegraph-dm-group-formation-rollback.sql` REFUSES while any `group` conversation
  exists (narrowing the CHECK would need their deletion — an owner decision); otherwise restores both constraints.

## 2026-10-10 — `3677_highlight_lifecycle_events.sql`, written and NOT applied anywhere (lane H-REST)

**What it adds.** Two functions and one flag. No table, column, policy or grant on an existing object changes.
- **`highlight_create_execute(jsonb)`** — CREATE_HIGHLIGHT (EXT). Inserts the Highlight (owner = the actor, never a
  payload field; the expiry from the function's own clock; PERMANENT with no expiry) and, in the same transaction,
  `highlight.created` (sequence 1) and `highlight.published` (sequence 2, `published_at_creation: true` — no writer
  stores a draft Highlight, so publication happens at creation), their outbox rows, the receipt (ids only) and the
  audit row. A PERMANENT Highlight on a database without 2975 is refused as `HIGHLIGHT_LIFETIME_UNAVAILABLE`.
- **`highlight_expiry_emit(timestamptz, integer)`** — writes `highlight.expired` + its outbox row for each Highlight
  whose event log last said ACTIVE and whose row is now EXPIRED (not pinned, hidden or deleted). Clock-caused (no
  actor, `occurred_at = expires_at`), bounded, `FOR UPDATE SKIP LOCKED`, and exactly once under overlapping passes
  (the last word is re-read under the lock). Payloads carry `visibility: null`, as 2993/3001 write it.
- **`highlight_expiry_events_enabled`**, seeded FALSE. `lib/highlightExpiryEventScheduler.ts` calls the emitter only
  when it AND `memory_kernel_enabled` are on.

**Writers.** `POST /highlights` and `POST /stories/:id/save-to-highlight` issue CREATE_HIGHLIGHT through
`dispatchMemoryCommand`; with `memory_kernel_enabled` off (the seed) they run the legacy insert, unchanged: the
`Idempotency-Key` header is judged only on the kernel path and the legacy path writes no audit line.

**Requires** 2710, 2993 (Highlight subjects on the kernel tables) and 2723. **Safe to leave unapplied**: with the
kernel off nothing calls either function; the scheduler reads its flag as absent = OFF.

**Proof.** `artifacts/api-server/sql/rehearsals/3677_01_highlight_lifecycle_events.sql` on the PGlite full-chain
replica: every block passes; 24 of 24 SQL mutants are killed; the live applier's split-session apply is clean; the
file applies twice, and apply → rehearsal → rollback → re-apply is clean. Routes, replay and scheduler:
`src/test/highlightLifecycleEvents.test.ts` + `healthSchedulers.test.ts` (21 of 21 TS mutants killed).

**Rollback.** `db/rollback/2026-10-10-3677-highlight-lifecycle-events-rollback.sql` drops both functions and the flag;
rows already written stay.

## 2026-10-10 — `3665_telegraph_forwarding_and_structured_schemas.sql`, written and NOT applied anywhere (lane T-PLAT)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3665_telegraph_forwarding_and_structured_schemas.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T406 / T407 / T353 (Telegraph §30A.9 forwarding provenance and content
capabilities) and the flag for T429 / T431 (§30A.16 versioned structured-message schemas and client
capability negotiation). Two service-role-only tables (RLS on, no policy, every client privilege REVOKEd —
rule 4): `message_content_capabilities` (the capability an author stated on their own message; no row =
SOURCE_POLICY) and `message_forwards` (the private lineage: derivative → source, provenance, inherited
capability, `revoked_at`). `telegraph_record_forward(...)`, service_role only, writes a derivative and its
provenance row in ONE transaction after re-checking under FOR SHARE locks that the source is live and its
capability is the caller's. Four SECURITY DEFINER trigger functions (no client EXECUTE) propagate
EXPIRES_WITH_SOURCE inside the source's own transaction: `telegraph_forward_expire_with_source` (AFTER UPDATE OF
`deleted_at`, row-level — delete and unsend), `telegraph_forward_mark_on_source_delete` (BEFORE DELETE — writes
`message_forwards` ONLY, so a multi-row DELETE such as account deletion's `delete messages` step is never aborted) with
`telegraph_forward_expire_pending` (AFTER DELETE, per statement — tombstones what was marked), and
`telegraph_forward_ratchet_capability` (on `message_content_capabilities` — an author's later EXPIRES_WITH_SOURCE is
raised onto every live link of the chain). Rehearsed on the full PGlite chain: apply, every case of
`src/test/db/telegraphForwardExpiry.db.test.ts`, rollback, re-apply, idempotent re-apply. Two flags seeded
FALSE (beta policy: OFF): `telegraph_forwarding_enabled`, `telegraph_structured_schemas_enabled`.

**What reads and writes it.** Only behind the flags: `routes/telegraphForward.ts` (`POST
/threads/:id/forward`, `PUT /threads/:id/messages/:id/content-capability`, `GET
/telegraph/structured-schemas`), and `services/telegraph/platformReadDecorations.ts` on `GET
/threads/:id/messages`. The expiry trigger is NOT flag-gated: a derivative that exists must expire with its
source whatever the flag says later. Proven on a real database by `src/test/db/telegraphForwardExpiry.db.test.ts`
(CI's local-db job), including the same-`xmin` measurement of T353's latency.

**Without it.** Both flags are off, so nothing reads it. With `telegraph_forwarding_enabled` ON and 3665
absent, the forward and capability routes answer 503 on their first read and the thread read marks rows
`forwardContext: 'unavailable'` — never a forward written without its provenance row (there is no writer but
the function).

**Deletion fate.** Both tables ERASED_BY_CASCADE (`lib/deletionDispositions.ts`, registered in
POST_BASELINE_TABLES): from `public.messages` and from `auth.users` (`set_by`, `forwarded_by`) — not from the
tombstoned `profiles` row.

**Prefix band.** 3665 is in lane T-PLAT's band (3665-3669).

**Rollback:** `db/rollback/2026-10-10-3665-telegraph-forwarding-and-structured-schemas-rollback.sql` drops the
triggers, functions, tables and flag rows. It states what it destroys: after it, an EXPIRES_WITH_SOURCE
derivative no longer expires. Turn the flags off instead.

## 2026-10-11 — `3743_telegraph_device_registry_revocation_links.sql`, written and NOT applied anywhere (wave W lane tg-devices)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3743_telegraph_device_registry_revocation_links.sql` | **not applied** | **not applied** |

**What it adds (census-telegraph T399 / T401, §30A.7).** Additive only. On `devices`: `auth_session_id uuid` (the auth
session a device last called from — the link device revocation needs to end that session), the four capability
fields the spec names (`push_capable`, `voice_video_capable`, `proximity_capable`, `background_location_capable`,
boolean, NULL = not declared) and `trust_state text NOT NULL DEFAULT 'unverified'` with a CHECK
(`unverified` / `verified`). On `notification_devices`: `crypto_device_id uuid` → `devices(id) ON DELETE CASCADE`
plus a partial index, so revoking (or deleting) a device drops exactly its push token. Every client privilege on
`devices` is revoked from PUBLIC, anon and authenticated (the table is server-only under 2070's RLS; `trust_state` is
an authority column); `service_role` is untouched (asserted). Seeds `telegraph_device_registry_enabled` **FALSE**,
which gates only the capability writes.

**Writers.** `routes/devices.ts` records `auth_session_id` on register and on the public-key call every launch makes
(not flag-gated: it is the security link), and the capability fields only while the flag is ON.
`routes/notifications.ts` POST `/me/devices` links the token to the `x-portava-device-id` device after resolving it
against the caller's own rows. Nothing writes `trust_state`.

**Safe to leave unapplied.** Revocation (`lib/deviceRevocation.ts`) still runs every step it can and reports the two
missing links as gaps (`auth_session_link_column_absent`, `push_tokens_link_column_absent`, `complete: false`).

**Proof.** A PGlite rehearsal over the baseline definitions of both tables: apply, re-apply, defaults, the CHECK
refuses an unknown state, deleting a device cascades its linked token only, client roles hold nothing and
`service_role` keeps its privileges, re-apply after the flag is flipped ON, rollback → re-apply, and the `$post$`
block run alone (split-session); 6 of 6 SQL mutants are killed. Route behaviour: `src/test/deviceRevocation.test.ts`
(21 tests, 11 of 11 TS mutants killed).

**Rollback.** `db/rollback/2026-10-11-3743-telegraph-device-registry-revocation-links-rollback.sql` drops the columns,
constraint, index and flag and restores the baseline `GRANT ALL` on `devices` to anon / authenticated.

## 2026-10-11 — `3748_telegraph_ride_proposal_identity_unique.sql`, written and NOT applied anywhere (lane tg-rides)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3748_telegraph_ride_proposal_identity_unique.sql` | **not applied** | **not applied** |

**Why.** Census-telegraph T107 (§80), owner ruling on PR #685. A shared-ride proposal was idempotent only by a
check-then-insert read, so two simultaneous requests carrying one identity could both write a ride. The owner
ruled that the identity is stored in a real column and a partial unique index scoped to it decides.

**What.** No column and no index are created on a database where 2810 applied: 2810 already holds exactly that
storage, `messages.idempotency_key` with `messages_idempotency_uniq` UNIQUE (thread_id, sender_id,
idempotency_key) WHERE idempotency_key IS NOT NULL. §17.2's resend (3654) is its other writer. The ride route now
writes its key there (`services/telegraph/threadEnvelopeWrites.ts`), not in the body. The file:
- `$pre$` refuses unless 2810's column exists.
- `$pre$` runs the read-only duplicate inspection (any `(thread_id, sender_id, idempotency_key)` group with more
  than one row) and refuses loudly on a finding. It never deletes or merges.
- `$pre$` refuses a same-named index with a different definition.
- The body runs `CREATE UNIQUE INDEX IF NOT EXISTS` with 2810's exact definition (a no-op where 2810 applied) and
  sets an index comment naming the ride writer.
- `$post$` recomputes the index shape, its validity, the absence of duplicates and the comment from the catalog
  and the data.

No table, grant, policy or flag changes. Rule 4 is unaffected.

**Scope of the identity** = (conversation, sender, key):
- A key means nothing outside its conversation.
- Two people's clients may mint one key, and neither may suppress, or be handed, the other's ride.

**Existing rows cannot violate it, by construction.** Where 2810 applied, the index has enforced uniqueness since
each keyed row was written. Rows from before 2810 have the key NULL, and the partial index excludes NULL.

**Proof.** On the PGlite full-chain replica (`scratchpad/m7/tgr-rehearse.mts`; nothing else touched):
- The duplicate inspection finds 0 groups before and after.
- The file applies, applies again, rolls back (2810's index kept) and re-applies.
- With the index dropped and two duplicate rows inserted, the file refuses with `PRECONDITION FAILED (3748)` and
  changes nothing (both rows kept, no index).
- A same-named index of another shape is refused.
- Through the real route, 8 simultaneous requests with one identity write ONE row. Postgres refused 7 inserts with
  23505, and every caller got the one id. Inserts are held until all 8 have read, so the race is forced.
- 4 distinct identities make 4 rides.
- Deleting the route's 23505 branch turns 7 of the 8 answers into 500.

CI: `src/test/db/telegraphRideProposalIdentity.db.test.ts` runs the same race on the local-db harness.

**Rollback.** `db/rollback/2026-10-11-3748-telegraph-ride-proposal-identity-unique-rollback.sql` clears the
comment. It does not drop 2810's index.

## 2026-10-11 — `3753_location_share_purpose.sql`, written and NOT applied anywhere (wave W lane tg-locpurpose)

**What it adds.** One column, one CHECK, one trigger. No row is written, backfilled or deleted, and no policy or table
grant changes.
- **`trip_crew_location_sessions.purpose`**: `text NULL`, no default. Its CHECK is `purpose IS NULL OR purpose IN`
  the twelve ids of `lib/locationPurposes.ts`. `src/test/locationSharePurpose.test.ts` parses this file and fails if
  the CHECK and the registry differ.
- **`trip_crew_location_sessions_purpose_immutable`**: a BEFORE UPDATE trigger. It refuses any change to `purpose`,
  for every role, including NULL → value. EXECUTE on its function is revoked from PUBLIC, anon and authenticated.

**Writers and readers.**
- `TripCrewLiveShareService.startLiveShare` stamps `live_session_sharing`.
- `getCrewMap`, `getViewerOwnPresence`, `getActiveLiveShares` and the conversation capability's INPUT 8 keep only rows
  of that purpose, plus NULL legacy rows (owner decision LSP-1's fail-closed default). They do this through
  `lib/locationSharePurpose.admitSharesForPurpose`.

**Safe to leave unapplied.**
- The writer sees the missing column (42703/PGRST204 naming `purpose`) and writes the pre-3753 row.
- The readers treat every row as legacy, which is exactly today's visibility.
- Expected live-tier noise until applied: `trip_crew_location_sessions.purpose` in check:write-path-columns and
  check:missing-live-columns on PR runs (apply is main-gated).

**Proof.** PGlite, on the baseline definition of the table plus its baseline RLS policies and client grants. Covered:
- apply over a legacy row, and re-apply;
- the legacy row stays NULL;
- the CHECK refuses unknown purposes;
- the trigger refuses re-purposing, legacy stamping and clearing, also as an authenticated owner through RLS;
- ordinary stop and narrow updates still work;
- client roles cannot EXECUTE the trigger function;
- the `$post$` block passes alone (split-session);
- 7 of 7 SQL mutants are killed.

**Rollback.** `db/rollback/2026-10-11-3753-location-share-purpose-rollback.sql` drops the trigger, the function, the
CHECK and the column, and deletes the ledger row. It REFUSES while any row carries a purpose other than
`live_session_sharing`: without the column such a row would read as a crew live share.

## 2026-10-11 — `3763_trip_membership_thread_atomic.sql`, written and NOT applied anywhere (wave W lane tg-membership)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3763_trip_membership_thread_atomic.sql` | **not applied** | **not applied** |

**What it adds (census-telegraph T319, §85).** Additive only: one SECURITY DEFINER trigger function,
`public.trip_members_end_thread_membership()` (pinned `search_path`, EXECUTE revoked from PUBLIC / anon /
authenticated), and the AFTER ROW trigger `trip_members_end_thread_membership` on `trip_members` for `DELETE OR UPDATE
OF role, status, user_id, trip_id`. When a row stops being accepted crew (3972's rule: owner / co_host / member /
viewer with status accepted) the trigger sets `left_at = now()` on that person's active row in that trip's thread, in
the same transaction as the membership write — so a removed member can no longer read the crew thread through the
`message_thread_members`-based RLS doors between the removal and the fire-and-forget `syncTripChatMembers`. No table,
column, row or flag. It never adds anyone to a thread.

**Writers.** Every writer of `trip_members` fires it — the flag-off route statements, `trip_kernel_execute`, the
`profiles` cascades — which is why it is a trigger rather than an RPC the routes call. No application code changed.

**Safe to leave unapplied.** Unapplied, every write behaves exactly as today and the sync ends the thread row later.

**Proof.** `src/test/db/tripMembershipThreadAtomic.db.test.ts` (CI local-db job, the real kernel): removal ends the
thread row with `left_at` = the kernel event's `recorded_at` (one transaction) and the removed member's RLS read of the
thread is empty; failure midway rolls back the membership change, the version bump and the event. PGlite rehearsal over
the baseline shapes of the four tables with a stub kernel: 13/13, including apply, re-apply, `$post$` run alone
(split-session), rollback → today's behaviour → re-apply, and profile / trip cascades behaving exactly as without it;
11 of 12 SQL mutants killed, the survivor equivalent under `chk_thread_context`. Static guard
`src/test/tripMembershipThreadAtomicGuard.test.ts` 6/6, 8/8 mutants killed.

**Rollback.** `db/rollback/2026-10-11-3763-trip-membership-thread-atomic-rollback.sql` drops the trigger and the
function. Nothing stored is lost; `left_at` values already set stay (they are what a successful sync would have set).

## 2026-10-12 — `3770_trip_hard_delete_thread_guard.sql`, written and NOT applied anywhere (wave W lane trip-delete)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3770_trip_hard_delete_thread_guard.sql` | **not applied** | **not applied** |

**What it adds (owner ruling OD-1012-DEL-1, census-trips §95).** Additive only: one SECURITY DEFINER trigger function,
`public.trips_refuse_delete_with_thread()` (pinned `search_path`, EXECUTE revoked from PUBLIC / anon / authenticated),
and the BEFORE DELETE ROW trigger `trips_refuse_delete_with_thread` on `trips`. A trip that a `message_threads` row
still names is refused with SQLSTATE `PT409` (PostgREST: HTTP 409), message `trip_delete_refused: …`, DETAIL naming
OD-1012-DEL-1, HINT naming the archive path — instead of the raw 23514 that `message_threads_trip_id_fkey` (ON DELETE
SET NULL) raised against `chk_thread_context`. The whole statement aborts, so nothing cascades. No table, column, row,
constraint, foreign key or flag; no thread or message is written. A trip with no thread deletes exactly as before.

**Decides nothing.** What a trip's conversation becomes when the trip itself is destroyed is open (census-trips §95.5).

**Safe to leave unapplied.** Unapplied, the same deletes fail as today, with 23514.

**Proof.** `src/test/db/tripHardDeleteThreadGuard.db.test.ts` (CI local-db job, the real chain): service path,
PostgREST path with the owner hidden from the thread by RLS, a two-trip statement, a thread-less trip, and account
deletion (`auth.users` → `profiles`; 2139 made `trips.owner_id` SET NULL, so the trip, its thread and the other
member's message survive). PGlite rehearsal on a full-chain replica: 24/24, including red-before (raw 23514), apply,
`$post$` run alone (split-session), idempotent re-apply, the 2026-08-19 baseline's CASCADE `trips.owner_id` edge
(refused PT409, nothing moved), rollback → 23514 → re-apply; 11/11 SQL mutants killed. Static guard
`src/test/tripHardDeleteThreadGuard.test.ts` 6/6, 12/12 mutants killed.

**Rollback.** `db/rollback/2026-10-12-3770-trip-hard-delete-thread-guard-rollback.sql` drops the trigger and the
function. Nothing stored is lost; the refused delete goes back to failing with 23514.

## 2026-10-14 — `certify:migrations` on a whole-chain run: statement-level amendments, and 429 retry (no migration)

No migration is added or edited. What changes is how stage 4 treats a postcondition that a LATER migration
deliberately made false, and what every certify caller does with a Management API 429.

**Why.** A beta bootstrap applies the whole chain under one run id, so certify's scope is ~490 files at once.
An offline rehearsal of the reset bootstrap (PGlite behind the same endpoint, the job's own steps, #711 head
`d981724bb`) passed stages 1–3 and 5 and failed stage 4 on 33 blocks: 30 pin something a later migration changed
on purpose (3363 withheld table-level SELECT; 2779 added stage-family branches; 3973 dropped
`routes_api_try_spend`; …) and 3 read apply-transaction state (`check:migration-session-state` KNOWN: 2570, 2745,
2798). Separately, beta-db run 38071891814 recorded 51 of 70 stage-4 requests as failed with `Management API 429`.

**Amendments.** `src/scripts/lib/postconditionAmendments.ts` declares, per block, the exact statements (file line
ranges) stage 4 drops, each with the migration after which it fails and never passes again (measured on the replay,
not inferred); the rest of the block is re-run, and the superseding migrations' postconditions (or an inline
re-assertion where none asserts the current form: 2274/3002, the memory namespace after 2994/3314) run in its
place (and, since review V-714, two more inline re-assertions: no client table-level privilege on
passport_postcards/post_media, and every trip-kernel count the dropped kernel statements pinned, at its chain-end
value). A drop applies only while its superseder is recorded applied; a declaration whose block text drifted
(`blockSha256`) is refused and fails the stage. `-- certify:supersedes-postconditions` (3801) still exists for
files not yet applied anywhere; an applied file is checksum-locked, so its supersession is declared here.
Held by `src/test/certifyPostconditionAmendments.test.ts` (static) and `src/test/db/postconditionAmendments.db.test.ts`
(CI local-db: as written FAILS, amended PASSES, every drop necessary with its declared error, re-assertions PASS;
`scripts/local-db/run-tests.sh` runs it first and alone, on the freshly replayed chain).

**If your migration deliberately changes an object an earlier postcondition pins**, a whole-chain certify (the
next beta reset) will fail on that earlier block. Prefer the header marker while your file is unapplied; once it
is applied, add an amendment here with the measured superseder.

**429.** `src/scripts/lib/managementApiThrottle.ts` resends only a 429 (the throttler answers before the database
sees the request): ≤ 8 attempts, `Retry-After` honoured (≤ 60 s) else 1–30 s backoff, jitter added, ≤ 180 s of
waiting per request, then the last 429 goes to the caller unchanged. Wired into certify, `check:migration-ledger`,
`audit:schema` and `check:missing-live-columns`. The applier is unchanged.

## 2026-10-14 — `3802` (Memory narratives, B58 cluster MEM-NARR-1), written and NOT applied anywhere

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3802_memory_narrative_ai_consent.sql` | **not applied** | **not applied** |

**`3802` — the optional AI summary of a Memory (census-highlights-memories H172, H14, H265; §BI).**
`memory_narrative_ai_consent` (one row per user, the 3780/3782 consent shape in its OWN table so no other
purpose's grant counts here; service_role only, every client privilege revoked, RLS on with no policy; the
server stamps the disclosure version and timestamps; absent = off; a grant must be stamped, by CHECK) and the
flag `memory_narrative_ai_enabled` seeded FALSE. The table cascades from `auth.users`, so account deletion
erases it (`lib/deletionDispositions.ts` ERASED_BY_CASCADE). It stores no Memory content and no generated text:
`POST /memories/:id/narrative/ai` sends nothing unless the flag is on, the person's grant is valid at the
current disclosure version, and the Memory carries none of DO_NOT_RESURFACE / KEEP_PRIVATE_FOREVER /
RETAIN_BUT_DO_NOT_PERSONALIZE (3671); the deterministic summary (`GET /memories/:id/narrative`) needs no
migration.

**Pre/postconditions** in the file, self-contained (the `$post$` block recomputes everything from the catalog).
**Rollback:** `db/rollback/2026-10-14-3802-memory-narrative-ai-consent-rollback.sql` — refuses while the flag is
TRUE or while anyone's choice is recorded; re-runs as a no-op (its table-existence test is a NESTED `IF`: the
one-line `to_regclass(...) IS NOT NULL AND EXISTS (SELECT … FROM t)` form fails 42P01 on a re-run, measured on
PGlite against 3782's rollback). **Rehearsed** on PGlite over a fixture of the touched objects (roles with
Supabase's default ACL, `auth.users`, `feature_flags`, `schema_migration_ledger`): apply, re-apply, `$pre$` and
`$post$` alone, the behaviour (no client privilege, unstamped grant refused, account deletion cascades), both
rollback refusals, rollback, rollback again, re-apply — 16 of 16 steps; 8 of 8 SQL mutants killed. The chain
half is `src/test/db/memoryNarrativeAiConsent.db.test.ts` (CI local-db job).
**Activation** is an owner decision (open questions Q-NARR-1..6; the disclosure text is an engineering draft that
needs legal review): apply 3802, then turn the flag on.

## 2026-10-14 — `3792_layover_certified_verdict_admits_entry_unverified.sql`, written and NOT applied anywhere (B58 lane LAY-2700)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3792_layover_certified_verdict_admits_entry_unverified.sql` | **not applied** | **not applied** |

**The defect it fixes (a press blocker, found by lane LAY-2).** 2700's `layover_certified_computations.verdict`
CHECK (`2700_layover_certified_feasibility.sql:135`) admits `yes`, `tight`, `no` and `stay_airside`. The engine also
certifies `entry_unverified` (`LayoverSafetyEngine.ts:1397`) for every session with 90 or more usable minutes whose
entry corridor is not confirmed. `entry_requirements` is uncurated, so that is every roomy layover. `ledgerRowFor`
(`layoverLedger.ts:513`) sends the verdict unmapped. With 2700 and 2992 applied and
`layover_decision_persistence_enabled` ON, `persistDecision` fails with 23514 and stores no decision, time budget or
return plan for those sessions.

**What it changes.** It drops every single-column CHECK on `verdict` (found in the catalog; 2700's is inline and
auto-named) and adds `layover_certified_computations_verdict_check` admitting the engine's five verdicts. The new set
is a strict superset of 2700's, so existing rows validate untouched. It changes no column, row, index, policy, grant,
trigger or flag.

**Press order: WITH 2700 and 2992, before the flip.** 2700 and 2992 are applied to `portava-ci` and not to
production. On a database without 2700 the `$pre$` block refuses, naming 2700, and creates nothing. Production must
press 2700, then 2992, then 3792, and only then flip `layover_decision_persistence_enabled` (2992's step 5). Flipping
after 2700 and 2992 but before 3792 stores nothing for every roomy layover with an unconfirmed corridor.

**Safe to leave unapplied while the flag is OFF.** With the flag OFF nothing writes the table, so the narrow CHECK is
never reached.

**Proof.**
- `src/test/layoverStoredVocabulary.test.ts` reads the writer's verdict type with the TypeScript checker
  (`ReturnType<typeof ledgerRowFor>["verdict"]`) and requires the NEWEST migration that states the CHECK to admit every
  member, so a sixth verdict is red until a migration admits it. It also sweeps every other enumerated and range CHECK
  on the 2700 and 2992 tables against what each writer sends. All of those hold.
- `src/test/db/layoverCertifiedVerdict.db.test.ts` (CI local-db job, the real chain): `persistDecision` stores a
  decision for each of the five verdicts; 3792's `$post$` passes alone and refuses five loosenings; re-applying the body
  is a no-op; the rollback's refusals and its exact inverse, each inside a rolled-back transaction.
- PGlite rehearsal on a full-chain replica: 33/33. That covers red-before (23514 on `entry_unverified`), apply over a
  table holding a 2700-era row, `$post$` run alone (split-session), idempotent re-apply, five `$post$` negative
  controls, both rollback refusals, rollback, re-run as a no-op, red again, re-apply, and the refusal without 2700.
  Mutants: 24 of 24 killed (10 TypeScript, 9 on 3792, 5 on the rollback).

**Rollback.** `db/rollback/2026-10-14-3792-layover-certified-verdict-admits-entry-unverified-rollback.sql` restores
2700's four-value CHECK under the same name and deletes 3792's ledger row. It refuses while any stored computation
carries a verdict outside the four, and while `layover_decision_persistence_enabled` is ON. Turn the flag OFF first.

## 2026-10-14 — `3803_memory_type.sql` and `3804_memory_place_occurrence_name.sql`, written and NOT applied anywhere (B58 cluster MEM-CANON)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3803_memory_type.sql` | **not applied** | **not applied** |
| `3804_memory_place_occurrence_name.sql` | **not applied** | **not applied** |

**What they add (census-highlights-memories §BH, H40/H71).** Additive only. 3803: `memories.memory_type text NULL`
(every existing row NULL, never inferred), then `DEFAULT 'MOMENT'` for new rows (open owner question Q-H40), the §4
thirteen-value CHECK, and `memory_type_enabled` seeded FALSE. 3804: `memories.place_display_name_at_occurrence text NULL`
(no default; legacy rows never backfilled), a trimmed-length CHECK, the SECURITY DEFINER trigger function
`public.memory_place_occurrence_name_fill()` (pinned `search_path`, EXECUTE revoked from PUBLIC / anon / authenticated)
and its BEFORE INSERT OR UPDATE OF `place_id, place_display_name_at_occurrence` ROW trigger, and
`memory_place_occurrence_name_enabled` seeded FALSE. The trigger: the same place never rewrites its text (one first
capture on NULL is allowed), a new place never keeps the old one's text, a catalog place records the catalog's name at
the write, a provider pick records the writer's text, no place means no name. No row is written by either file.

**Safe to leave unapplied.** The API names neither column unless its flag ROW exists (seeded only by these files), and
serves neither unless the flag is ON; with the files absent every Memory route answers exactly as before.

**Ceiling — the PostgREST door (PR #716 verifier; owner question OQ-716-1).** The rules above bind the API server only.
The 2026-08-19 baseline grants ALL on `public.memories` to `anon` and `authenticated`, and 0067's RLS lets any signed-in
non-owner SELECT every column of a published public Memory and an owner write any column of their own; nothing in the
chain revokes it. Once 3804 is applied, `place_display_name_at_occurrence` is readable that way with no H-16/H-17
correction, §10 rung or Hidden-Gem ceiling (as `place_id` and the exact coordinates already are), and an owner can
write either new column directly. The flags do not gate this. Apply a REVOKE of the client roles' privileges on
`public.memories` (a separate migration, as 2150/2161 did for `passport_memories`/`compass_memories`) BEFORE 3804, or
accept the widening explicitly — the owner's call.

**Proof.** `src/test/db/memoryCanonicalFields.db.test.ts` (CI local-db job, the real chain, D1–D6).
`sql/rehearsals/3803_01_memory_canonical_fields.sql` on PGlite over a fixture of the touched objects: 24/24 steps —
apply, re-apply, `$pre$`/`$post$` run alone (split-session), T1–T11 (T11 a negative control with the trigger disabled),
both rollbacks refusing (flag ON / an owner-chosen or server type / names present), succeeding, re-running as no-ops,
and re-apply; 11/11 SQL mutants killed. API: `src/test/memoryCanonicalFields.test.ts` (35, 25 red on main).

**Rollback.** `db/rollback/2026-10-14-3804-memory-place-occurrence-name-rollback.sql` then
`db/rollback/2026-10-14-3803-memory-type-rollback.sql`. Each refuses while its flag is ON, and while data it would
destroy exists (any occurrence name; any type other than the default) — that text and those types cannot be re-derived.

## 2026-10-14 — `3813_memories_client_privileges_revoked.sql`, written and NOT applied anywhere (B58 lane MEM-ACL)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3813_memories_client_privileges_revoked.sql` | **not applied** | **not applied** |

**What it is.** Verifier V-716's fix 2 (owner question OQ-716-1, census-highlights-memories §BJ). The baseline grants
ALL on `public.memories` to `anon` and `authenticated`; 2490 left them SELECT, INSERT, UPDATE and DELETE, and nothing
in the chain narrowed them. RLS decides rows, never columns: `memories_public_read` let any signed-in user read every
column of a stranger's published public Memory (exact coordinates, place references, `location_precision`, the
owner's `allowed_user_ids` / `hidden_user_ids`) past every rule the API applies, and `memories_owner_all` let an owner
write any column of their own rows (a moderator-removed Memory back to `published`, a hard DELETE past §21's
lifecycle). 3813 is `REVOKE ALL ON TABLE public.memories FROM PUBLIC, anon, authenticated` and grants nothing back,
the shape of 2161 (`compass_memories`). No policy, row, function, trigger or `service_role` privilege changes.

**Who it could break, re-verified.** No client tree reads `memories` (no `.from('memories')`, embed, RPC, REST path
or realtime channel; pinned by `memoriesClientBoundary.test.ts` P-1). The API reads and writes it on the service
client only. Every chain function whose body reads it is service-role-only or a trigger function (P-2). Seven
policies on `memory_items`, `memory_likes`, `memory_tags` and `memory_domain_events` read `memories` as the invoking
role; a client query that reaches one now fails with 42501 instead of reading through (no client issues one).

**Precondition** refuses a client or PUBLIC privilege granted by a non-owner or with a grant option, a session that
does not act for the owner, a client-readable view over `memories`, and a client-callable SECURITY INVOKER function
that reads it; it accepts a second apply. **Postcondition** (catalog only, re-runnable): no client or PUBLIC ACL entry
at table or column level, no effective privilege through membership, no client-readable view over `memories`, RLS
on, `service_role` keeps its four DML verbs.

**Guard.** `check:client-privilege-boundary` rule 7 (`src/scripts/lib/serverOnlyTables.ts`) checks every
server-only table (`memories`, `compass_memories`) three ways, and fails on what it reads; its header lists what it
does not read:
- It replays the client ACL over the baseline and the chain, including `RENAME TO` and `TO GROUP`, and fails if a
  client role ends holding anything.
- After the closing migration, it reads every string that begins with GRANT, whatever its quoting.
- It flags any role-membership grant to a client role.

`memories` is in `src/security/authorization-contract.json` with no client grant. Until 3813 is applied to
`portava-ci`, `check:authorization-contract` reports that database as wider than the entry. That check reads
`role_table_grants` by grantee name and only INSERT/UPDATE column privileges, so it never sees a membership grant or a
column-level SELECT. 3813's postcondition does see both.

**Order.** Apply no later than #716's 3804 (merged, unapplied) (it adds `place_display_name_at_occurrence` to what the door read),
before `memory_location_precision_enabled` is turned on, and no later than 3673. Owner's decision (OQ-716-1).

**Rollback:** `db/rollback/2026-10-14-3813-memories-client-privileges-revoked-rollback.sql`. It re-grants SELECT,
INSERT, UPDATE, DELETE to `anon` and `authenticated` (2490's state, never the baseline's ALL), refuses unless RLS is
on and both baseline policies are present, and deletes 3813's ledger row. **It re-opens the door.**

## 2026-10-14 — `3825_telegraph_message_link_previews.sql`, written and NOT applied anywhere (B58 cluster TM-1)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3825_telegraph_message_link_previews.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T404 (§30A.8, controlled server-side URL previews) and T446 (§30A.20, previews cause
no recipient-side network disclosure). One service-role-only table (RLS on, no policy, every client privilege
REVOKEd — rule 4), `message_link_previews`: one text-only preview per plaintext message (`status` ok | none, the
ORIGINAL link and host, title, description, site name, the sha256 `source_digest` of the body it was made from).
`telegraph_store_link_preview(...)` (SECURITY INVOKER, service_role only) is the only writer: under FOR SHARE on the
message row it re-checks the message is live, in the named thread, in a non-E2EE thread and still carries that body,
and inserts at most one row (`stored | exists | message_gone | stale | e2ee`). The trigger
`telegraph_link_preview_drop_on_change` (AFTER UPDATE OF body, deleted_at, row-level; SECURITY DEFINER, pinned
search_path, no client EXECUTE) deletes a message's preview in the same transaction as its edit, unsend or delete.
Flag `telegraph_link_previews_enabled` seeded FALSE (beta policy: OFF).

**What reads and writes it.** Only `routes/telegraphLinkPreview.ts`, only with the flag ON: the SENDER's
`POST /threads/:id/messages/:id/link-preview` (within 15 minutes of writing the message; the server takes the first
external https link from the STORED body — no URL is accepted from a client — and fetches it once through
`lib/outboundPreviewFetch.ts`), and members' `GET /threads/:id/link-previews?ids=…`, which never fetches. The trigger
is NOT flag-gated.

**Without it.** The flag is off, so nothing reads it. With the flag ON and 3825 absent, the POST's stored-preview
read fails and it answers 503 before any fetch; the GET answers 503 on its preview read. Never a fetch without a
place to store it, never a preview served without its checks.

**Deletion fate.** ERASED_BY_CASCADE (`lib/deletionDispositions.ts`, registered in POST_BASELINE_TABLES): no person
column; every row CASCADEs from `public.messages` (account deletion erases the account's messages) and from
`message_threads`, and the trigger removes it with its message's edit / unsend / delete. No separate retention
period (owner question Q-LP4, fail-closed default).

**Proof.** `src/test/db/telegraphLinkPreviews.db.test.ts` (CI local-db job): the writer's five outcomes, the CHECKs,
edit / the real §7.4 unsend (3000) / tombstone / `deleted_at` alone each removing the row inside the same
transaction, unrelated updates keeping it, hard delete / thread delete / the account-deletion messages step
cascading, the writer's FOR SHARE row lock, the drop running as its owner for a role that may edit messages but holds
nothing on the table, and an `authenticated` session reading nothing and unable to call the writer. Rehearsed on the PGlite
full-chain replica: apply, `$pre$` and `$post$` each alone (split-session), idempotent re-apply, six postcondition
negative controls, rollback, re-apply (20/20); the db suite 13/13 there (0/11 without 3825, before the FOR SHARE and
owner-rights cases were added).

**Prefix band.** 3825 is in the B58 telegraph+media band (3825-3839).

**Rollback:** `db/rollback/2026-10-14-3825-telegraph-message-link-previews-rollback.sql` drops the trigger, both
functions, the table and the flag row it seeded. It destroys every stored preview; turning the flag off is almost
always what is wanted instead.

## 2026-10-14 — `3814_memory_social_client_privileges_revoked.sql`, written and NOT applied anywhere (B58 lane MEM-ACL-2)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3814_memory_social_client_privileges_revoked.sql` | **not applied** | **not applied** |

**What it is.** The follow-up to 3813 (PR #726) that its report and VERIFY-726 asked for (owner question
OQ-MEM-ACL-2-1, census-highlights-memories §BL). The baseline grants ALL on `memory_saves`, `memory_likes`,
`memory_tags` and `memory_items` to `anon` and `authenticated`; 2490 left SELECT, INSERT, UPDATE and DELETE, and nothing
in the chain narrowed them. The policies decide rows only: a signed-in user saved or liked ANY Memory id (the foreign
key, checked as the owner, answered whether the id exists), read who liked a public Memory, re-pointed their own tag row
at another Memory (`memory_tags_tagged_update` writes every column), and an owner inserted tags and photos past the API's
checks. 3814 is `REVOKE ALL ON TABLE public.memory_saves, public.memory_likes, public.memory_tags, public.memory_items FROM
PUBLIC, anon, authenticated` and grants nothing back. No policy, row, function, trigger or `service_role` privilege
changes. 3813 alone does not close the save door, a plain like INSERT or a tag re-point without a WHERE clause.

**Who it could break, re-verified.** No client tree reads or writes the four (no `.from()`, embed, RPC, REST path or
realtime channel; the like and save buttons call the API). The API uses the service client only. Every chain function
whose body touches them is service-role-only or a SECURITY DEFINER trigger function; no view, publication or policy on
another table reads them. Pinned by `memorySocialClientBoundary.test.ts` P-1 to P-4.

**Precondition** (per table) refuses a client or PUBLIC privilege granted by a non-owner or with a grant option, a
session that does not act for the owner, a client-readable view, a client-callable SECURITY INVOKER function that reads
or writes the table, a SECURITY INVOKER trigger that does so on a client-writable table, and a policy on a client-usable
table that reads it; it accepts a second apply. **Postcondition** (catalog only, re-runnable): no client or PUBLIC ACL
entry at table or column level, no effective privilege through membership, no client-readable view, RLS on,
`service_role` keeps its four DML verbs.

**Guard.** Until #726's rule 7 merges, `src/test/memorySocialClientBoundary.test.ts` replays the client ACL of each
table over the baseline and the chain and fails if a client role ends holding anything; after 3814 it also fails on a
run-time-built GRANT (dollar-quoted, `E''`, concatenated or `format()`), a role-membership grant to a client role, and a
table renamed into one of the four names. The four are in `src/security/authorization-contract.json` with no client
grant; until 3814 is applied to `portava-ci`, `check:authorization-contract` reports that database as wider.

**Order.** Independent of 3813 in either order (rehearsed both ways). Press it alone or straight after 3813.

**Rollback.** `db/rollback/2026-10-14-3814-memory-social-client-privileges-revoked-rollback.sql` re-grants SELECT,
INSERT, UPDATE and DELETE on the four to both client roles (2490's state, never ALL or PUBLIC) and clears the ledger row.
It refuses unless each table has RLS and its baseline policies, and unless `memory_items_public_read` still hides an
`only_me` photo (3672) where the column exists. It re-opens every door above.

## 2026-10-18 — `3901_telegraph_safety_notification_once_per_member.sql`, written and NOT applied anywhere (wave 5, migration-fixes lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3901_telegraph_safety_notification_once_per_member.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T254 (§19 P0 safety). One partial unique index on `public.notifications`, with a
comment: `notifications_safety_once_per_member_uniq`, UNIQUE (`user_id`, `metadata->>'causal_event_id'`) WHERE
`source_type = 'thread_safety_alert'` AND the causal id IS NOT NULL. No table, column, row, grant, policy or flag.

It closes the cross-instance double-tell. The safety layer decided "never told twice" by a read, so two API instances
re-driving one help request inside the same ~100 ms both read "untold", both created a row, and the member was woken
twice. With the index the second insert fails 23505 and `NotificationService.createDetailed` answers `insert_failed`.
The code half then counts the member `already_told` once it sees the winner's row
(`artifacts/api-server/src/services/telegraph/safetyNotifications.ts:776#async function classifyInsertFailures`).
The code half is safe without the index: no insert conflicts, so that path is never taken.

**Who it could break, re-verified.** Only a writer of a second `notifications` row with `source_type =
'thread_safety_alert'` and the same (`user_id`, causal id). The safety layer is the only producer of that source type
(`artifacts/api-server/src/services/telegraph/safetyNotifications.ts:97#SAFETY_NOTIFICATION_SOURCE`, written at
`artifacts/api-server/src/services/telegraph/safetyNotifications.ts:268#sourceType: SAFETY_NOTIFICATION_SOURCE`). No other file in the API, the client trees or the chain names it, and
no migration inserts into `notifications`. Every other producer's row falls outside the predicate, so no other insert
can start failing. The API's other writers insert rows of other source types, delete rows (account deletion, the
expiry purge), or set only `read_at` or `dismissed_at`; none rewrites a key column of an existing row. No client tree
reads or writes `notifications` directly.

**Precondition** refuses:
- when `public.notifications` is missing, or lacks `user_id uuid`, `source_type text` or `metadata jsonb`;
- while any (member, causal id) group of safety rows holds more than one row. It names one group and changes nothing:
  it never deletes or merges;
- when an index of that name exists with another definition.

It accepts a second apply. **Postcondition** (re-runnable, after the COMMIT):
- the index exists, valid and unique, keyed (`user_id`, causal id), with exactly that predicate;
- no duplicate group exists;
- the comment names T254.

**Order.** 3901 is a gap number. It sorts at 3901, before 3930–3999, but portava-ci and production will apply it
after 3999, because the applier applies pending files in filename order. The house rule for a gap number
(`docs/ops/wave5-owner-decisions-20261018.md:70#new migrations do not need a band ruling`) is order independence: the
file depends on nothing above it, and nothing above it alters or drops what it touches. The evidence:
- 3901 depends only on the baseline `public.notifications`. No migration from 2093 onwards names that table in code
  (the word appears in six of them, only in comments, flag descriptions and file paths).
- No file sorting above 3901 (3902–3905, and 3930–3999) names `notifications`, `thread_safety_alert`,
  `causal_event_id` or the index name in code. Checked by grep, and mechanically by the production packet's builder
  (`prod-apply-packet-20261017/addendum-3901-3905/manifest.json` → `order.independence`).
- Both orders were run on the packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; no server, nothing hosted). Applying the five after 3999 (production's order) and replaying
  the chain with the five at their numeric position give the same catalog: 0 differences in 19,348 keys. 3901
  changes the same 2 keys on both paths.

Press it after the main packet and addendum-3996-3999; the packet's guard step enforces that order.

**Table locks.** The applier wraps each file and its ledger row in one transaction, so the index cannot be built
CONCURRENTLY (the applier refuses that form).
- `CREATE INDEX` holds a SHARE lock on `public.notifications` from the build until the COMMIT. Reads continue. Every
  INSERT, UPDATE and DELETE on `notifications` waits, including every new notification the API writes.
- The build is one sequential scan of the whole table plus a sort of the matching safety rows. The wait therefore
  grows with the table's total size, not with the number of safety rows.
- The `$pre$` duplicate inspection is a second full scan just before the build, under ACCESS SHARE only.
- On the replica's empty table the whole file took 9 ms. Production's row count is not known offline; the packet
  README §6 (c) reads it, read-only, before the press. The packet sets `lock_timeout 5s`, so the file fails fast
  instead of queueing behind a long transaction.

**Proof.** `artifacts/api-server/src/test/telegraphSafetyOncePerMember.test.ts` (PGlite: the index's definition, the
refused second row, nothing else refused, existing duplicates refused and kept) and
`artifacts/api-server/src/test/db/telegraphSafetyOncePerMember.db.test.ts` (CI local-db). On the packet's PostgreSQL
18.3 end-state replica, a second safety row fails 23505 naming the index; another member, another help request,
another producer and a row with no causal id are all accepted.

**Rollback:** `db/rollback/2026-10-18-3901-telegraph-safety-notification-once-per-member-rollback.sql`.
- It drops the index and deletes 3901's ledger row. It refuses a same-named index that is not 3901's.
- 3901 writes no row of its own; the ledger row is the applier's.
- It re-opens the double-tell. No notification row is deleted.
- DROP INDEX takes ACCESS EXCLUSIVE on `notifications` for the catalog change.
- Proven: forward, rollback, then catalog and rows equal to before. Equal on a PGlite 16.4 fixture, and on the
  PGlite 0.5.8 replica (PostgreSQL 18.3 in WASM) (0 differences in 19,344 keys). A second run is a no-op, and 3901 re-applies after it.

## 2026-10-18 — `3902_place_best_of_updated_at_index.sql`, written and NOT applied anywhere (wave 5, migration-fixes lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3902_place_best_of_updated_at_index.sql` | **not applied** | **not applied** |

**What it is.** census-highlights-memories, the place-collection refresh ruling. One plain btree index, with a comment:
`place_best_of_updated_at_place_id_idx` ON `public.place_best_of (updated_at, place_id)`. It is the stale sweep's walk
key (`artifacts/api-server/src/lib/places/placeCollectionsWorker.ts:835#export async function runStaleSweep`, pages
read by `artifacts/api-server/src/lib/places/placeCollectionsWorker.ts:768#async function readOverduePage`).
- The backlog count (`updated_at < cutoff`) becomes an index range scan.
- Each keyset page reads in index order and stops at its LIMIT, instead of sorting every overdue row.
- The lane's PGlite plans on 20,000 rows show a Bitmap Index Scan for the count, and an Index Only Scan with no Sort
  for the first and next pages.

No table, column, row, grant, policy or flag. No result changes.

**Who it could break, re-verified.** No read or write can start failing: the index is not unique.
- `place_best_of` is written only by the collections worker's upsert, on the service client (`.from("place_best_of")`
  in `placeCollectionsWorker.ts`). It is read by the worker and by `lib/places/placeCollections.ts`.
- RLS is on with no policy (`rlsDispositions.ts`: DENY_ALL_BY_DESIGN), so a client role reads no row whatever its
  grants.
- The costs are the build's lock (below) and one more btree entry per upserted row.

**Precondition** refuses when `public.place_best_of` is missing or lacks `place_id uuid` and `updated_at timestamptz`,
and when an index of that name exists with another definition. It accepts a second apply. **Postcondition**: a valid,
non-unique btree on exactly (`updated_at`, `place_id`) with no predicate, whose comment names `runStaleSweep`.

**Order.** A gap number, under the rule in the 3901 entry above.
- It depends only on `public.place_best_of` (baseline; 2047).
- Of the files from 2093 onwards, only 2293 (comments) and 3504 (client privileges) name `place_best_of`. Both sort
  below 3902, and no file above it names the table.
- The replica's two-path run gives 0 differences. 3902 changes the same 2 keys on both paths.

**Table locks.** `CREATE INDEX` holds a SHARE lock on `public.place_best_of` from the build until the COMMIT. The
worker's upserts wait; reads continue. The build scans and sorts the whole table, one row per precomputed place, so the
wait is proportional to the table's size. On the replica's empty table the whole file took 3 ms. The packet README
§6 (c) reads production's count, read-only, before the press.

**Proof.** `artifacts/api-server/src/test/placeBestOfUpdatedAtIndexMigration.test.ts` (PGlite EXPLAIN before and after,
same answers). On the PGlite 0.5.8 end-state replica (PostgreSQL 18.3 in WASM), the sweep's first-page query is served by a Bitmap Index Scan
on the new index.

**Rollback:** `db/rollback/2026-10-18-3902-place-best-of-updated-at-index-rollback.sql`.
- It drops the index and deletes 3902's ledger row. It refuses a same-named index that is not 3902's.
- Behaviour is unchanged; the sweep scans again.
- DROP INDEX takes ACCESS EXCLUSIVE on `place_best_of` for the catalog change.
- Proven the same way as 3901's rollback: catalog and rows equal to before.

## 2026-10-18 — `3903_project_user_memory_block_check_of_record.sql`, written and NOT applied anywhere (wave 5, migration-fixes lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3903_project_user_memory_block_check_of_record.sql` | **not applied** | **not applied** |

**What it is.** census-telegraph T220 §15 ("No subsystem may independently 'rediscover' a blocked relationship"), from
independent verification pass 4's boundary note. It amends `public.project_user_memory(uuid, boolean)` (2963, as
amended by 2965) in place.
- The social lane read `public.blocks` inline twice: once in the `memory_events` insert, once in the
  `memory_projections` insert.
- Both reads become `NOT authz.is_blocked(p_user_id, uf.following_id)`, the definition of record. That is the baseline
  `public.is_blocked` (`artifacts/api-server/baseline/20260819_baseline_structure.sql:1838#CREATE FUNCTION public.is_blocked`),
  moved to `authz` by 2182.
- The method is 2965's. The file reads the installed text with `pg_get_functiondef`, replaces the two predicates and
  EXECUTEs the result as CREATE OR REPLACE.
- It refuses unless masking the old predicate out of the old text, and the new call out of the new text, leaves the
  same text, character for character.

No table, column, row, grant, policy or flag.

**Who it could break, re-verified.** No caller can observe a change.
- The function is SECURITY INVOKER and only `service_role` may EXECUTE it (2193). `service_role` already read
  `blocks` past RLS, so both forms exclude the same follows, in both directions.
- Its callers are `project_all_memory` (2187), which the scheduler calls
  (`artifacts/api-server/src/lib/memoryProjectionScheduler.ts:132#project_all_memory`), and
  `project_user_memory_with_retraction` (2190, 2195, 3314). All run as `service_role`, and no client tree names the
  function.
- The cost: a SECURITY DEFINER function is not inlined, so the anti-join becomes one indexed probe of `blocks` per
  followed account, for one user per call.

**Precondition** refuses when the function is absent or overloaded; when `authz.is_blocked(uuid, uuid)` is absent or
not SECURITY DEFINER; and when `service_role` cannot reach it. The `$mig$` block refuses unless the installed text
holds exactly 2 inline predicates and 0 calls. Re-running is a no-op that says so. **Postcondition** checks:
- exactly 2 calls in the code (comments stripped), and no read of `blocks`;
- the signature, the four lanes, the flag gate and 2965's `_canon_saves WHERE true` delete are kept;
- the function is still INVOKER, and its EXECUTE is still `service_role` only.

**Production.** On 2026-10-17 the packet fingerprinted production's `project_user_memory`, read-only. It equals the
definition the repo's 2963 + 2965 produce (`1f468c6f1a63` on both), so the `$mig$` count should find 2 and 0 there.

**Order.** A gap number, under the rule in the 3901 entry.
- It depends on 2963 + 2965 and on 2182, all below it.
- No file above 3903 names `project_user_memory`; 3314, the last file to call it, sorts below.
- No file above it alters `blocks` or redefines `is_blocked`. 3905 calls it in a policy; the packet builder reviewed
  that hit.
- The replica's two-path run gives 0 differences. 3903 changes the same 2 keys on both paths.

**Table locks.** None on any table: CREATE OR REPLACE FUNCTION locks only the function's catalog row. The replica
measured no relation lock.

**Proof.** `artifacts/api-server/src/test/sqlBlockChecksOfRecordMigrations.test.ts` (PGlite: the projector's events
and projections byte-identical before and after; the definition differs in two lines). On the PGlite 0.5.8 (PostgreSQL 18.3 in WASM)
end-state replica, the projector still leaves out a followed account that blocked the user.

**Rollback:** `db/rollback/2026-10-18-3903-project-user-memory-block-check-of-record-rollback.sql`, the inverse
surgery.
- It puts 2963's inline predicate, as 2965 left it, back in place of each call, then deletes 3903's ledger row.
- It refuses unless the installed text is 3903's: exactly 2 calls of 3903's form, no other `authz.is_blocked`, no
  inline read.
- It refuses unless the result differs from the installed text in those two predicates only.
- It refuses when `service_role` cannot SELECT `blocks`.
- If the definition already reads `blocks` inline, it changes nothing.
- Proven: `pg_get_functiondef` byte-identical to before, on PGlite 16.4 and on the PGlite 0.5.8 replica (PostgreSQL 18.3 in WASM).

## 2026-10-18 — `3904_memory_public_feed_block_check_of_record.sql`, written and NOT applied anywhere (wave 5, migration-fixes lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3904_memory_public_feed_block_check_of_record.sql` | **not applied** | **not applied** |

**What it is.** The same T220 §15 boundary. It amends `public.memory_public_feed(uuid, integer, timestamptz)` in place,
by 2965's method. The function is 2338's
(`artifacts/api-server/src/migrations/2338_memory_location_precision.sql:138#CREATE FUNCTION public.memory_public_feed`).
- Its one inline read of `blocks` becomes `AND NOT authz.is_blocked(p_viewer, m.owner_id)`.
- Everything else is carried: the other predicates, the columns, the ORDER BY, the LIMIT clamp, STABLE, INVOKER, the
  pinned search_path, the `service_role`-only ACL and the comment.

No table, column, row, grant, policy or flag.

**Who it could break, re-verified.** No caller can observe a change.
- It is `service_role` only (2338), and it already read `blocks` past RLS.
- Its one caller is `GET /memories`, on the service client, and only while `memory_public_feed_projection_enabled` is
  on (`artifacts/api-server/src/routes/memories.ts:653#memory_public_feed_projection_enabled`). 2338 seeded that flag
  FALSE.
- The cost: one indexed probe of `blocks` per public Memory the scan reaches before the LIMIT.

**Precondition** refuses when the function is absent or overloaded, and when `authz.is_blocked` is absent, not
SECURITY DEFINER, or unreachable for `service_role`. The `$mig$` block refuses unless the installed text holds exactly
1 inline predicate and 0 calls. Re-running is a no-op. **Postcondition** checks:
- exactly 1 call, and no read of `blocks`;
- 2338's state, visibility, hidden-viewer, viewer and LIMIT predicates are present;
- the function is STABLE and INVOKER, with `search_path=public, pg_temp`;
- EXECUTE is `service_role` only.

**⚠ Production's feed is drifted from 2338.** On 2026-10-17 the packet fingerprinted production's
`memory_public_feed`, read-only: `91b5d7c40a75`. The repo's 2338 gives `e5f33a8b55cb` (the packet's
`verify/logs/fidelity-C-ledgered-mismatches.json`; its README §12 counts about 20 such function bodies as hand drift).
What differs is not known offline, so the press can go two ways:
- The `$mig$` count finds no inline predicate it recognises and refuses. Nothing is applied and nothing is recorded.
- It amends the function, and after the COMMIT the `$post$` finds one of 2338's other fragments, or its shape, missing.
  The migration is then applied and recorded, and the run stops on a postcondition failure.

Both are visible before the press. The packet's dry run runs each `$post$` inside its rolled-back transaction, and the
packet README §6 (d) reads the same counts and fragments read-only. Capture the definition at that point: the rollback
restores 2338's spelling of the predicate, which may not be production's.

**Order.** A gap number, under the rule in the 3901 entry.
- It depends on 2338 and 2182, both below it.
- No file above it names `memory_public_feed` or `blocks`. Of the files above, only 3905 names `is_blocked`, and it
  calls it.
- No file above it alters `public.memories`. That matters because CREATE OR REPLACE re-validates a SQL body, so a
  dropped column would make this file refuse.
- The replica's two-path run gives 0 differences. 3904 changes the same 2 keys on both paths.

**Table locks.** ACCESS SHARE on `public.memories`, taken because the body is re-validated, and nothing stronger. No
write waits.

**Proof.** `artifacts/api-server/src/test/sqlBlockChecksOfRecordMigrations.test.ts` (PGlite: eight call shapes return
the same rows in the same order before and after). On the PGlite 0.5.8 end-state replica (PostgreSQL 18.3 in WASM), the feed still leaves out
the Memories of an author who blocked the viewer.

**Rollback:** `db/rollback/2026-10-18-3904-memory-public-feed-block-check-of-record-rollback.sql`, the inverse surgery.
- It restores 2338's predicate byte for byte, line breaks and alignment included.
- It refuses as 3903's rollback does, with 1 call in place of 2.
- Proven byte-identical to the pre-3904 definition, on PGlite 16.4 and on the PGlite 0.5.8 replica (PostgreSQL 18.3 in WASM).
- On production it restores 2338's spelling of the predicate (see the drift note above).

## 2026-10-18 — `3905_post_media_public_select_block_check_of_record.sql`, written and NOT applied anywhere (wave 5, migration-fixes lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3905_post_media_public_select_block_check_of_record.sql` | **not applied** | **not applied** |

**What it is.** The same T220 §15 boundary, and it closes a live defect. It drops `post_media_public_select` ON
`public.post_media` and re-creates it with one conjunct changed. 2337 last re-created the policy
(`artifacts/api-server/src/migrations/2337_trip_crew_rls_membership_convergence.sql:662#CREATE POLICY "post_media_public_select"`).
- 2337's inline `NOT EXISTS (SELECT 1 FROM public.blocks b WHERE …)` becomes
  `NOT authz.is_blocked(auth.uid(), post_media.user_id)`.
- Everything else is 2337's text verbatim: the owner arm, ready and not rejected or flagged, the post's status, public
  or trip-crew visibility through `authz.is_trip_crew`, FOR SELECT, PERMISSIVE, TO public, no WITH CHECK.

No table, column, row, grant or flag.

**The defect it closes.** A person the media's owner blocked could read the owner's public post media through
PostgREST, because the policy's block test read `blocks` under blocks' own RLS.
- A policy's subquery runs as the querying role, through the subqueried table's RLS.
- `blocks` admits a reader only the rows they made
  (`artifacts/api-server/baseline/20260819_baseline_structure.sql:26259#CREATE POLICY blocks_select_own` and
  `artifacts/api-server/baseline/20260819_baseline_structure.sql:33560#CREATE POLICY users_view_own_blocks`).
- So 2337's "the owner blocked the viewer" direction read no row and never bit. Only the block the viewer made did.
- `authz.is_blocked` is SECURITY DEFINER and reads `blocks` as its owner, so both directions bite. It is the house's
  policy form for this (2401, 3502).
- The API reads `post_media` as `service_role` and was never affected.

**Who it could break, re-verified.** The one client-visible change: a signed-in person the media's owner blocked no
longer reads that media through PostgREST.
- No client tree reads `post_media` directly: no `.from('post_media')`, embed, RPC, REST path or realtime channel in
  `travel-buddy-standalone`, `src`, `app`, `packages`, `posts-ui` or `lib`. The API reads it on the service client.
- No view and no policy on another table reads `post_media`. The two SECURITY INVOKER functions that read it (3981's
  and 3982's) are `service_role` only.
- Every client read of `post_media` now calls `authz.is_blocked`, so `anon` and `authenticated` must keep EXECUTE on
  it and USAGE on `authz`. The precondition and the postcondition both check this.
- The cost: one indexed definer call per candidate row, as on messages and highlights.

**Precondition** refuses:
- when `post_media`, `posts` or `blocks` is missing;
- when `authz.is_trip_crew(uuid)` or `authz.is_blocked(uuid, uuid)` is absent;
- when `is_blocked` is not SECURITY DEFINER, or its owner is subject to `blocks`' RLS;
- when a client role cannot call `is_blocked`;
- when the policy is missing, or is not (SELECT, PERMISSIVE, TO public, no WITH CHECK).

The `$mig$` block re-states 2337's and 3905's texts on the policy with ALTER POLICY, inside the transaction. It refuses
unless the installed policy deparses as one of them, and unless the two differ in the block conjunct only.
**Postcondition** checks the shape above; exactly one `authz.is_blocked(auth.uid(), user_id)`; no read of `blocks`;
every other arm present; and client EXECUTE on `is_blocked`.

**Production.** 2337 reached production through Supabase MCP, with no ledger row (packet README §3.3). The packet's
fingerprints did not sample this policy, so whether production's text deparses as 2337's is not known offline. If it
does not, the `$mig$` block refuses and nothing changes; the dry run shows that first. Production's fingerprints of
`is_blocked` and `is_trip_crew` equal the repo's.

**Order.** A gap number, under the rule in the 3901 entry.
- It depends on `post_media`, `posts` and `blocks` (baseline), `authz.is_trip_crew` (2334) and `authz.is_blocked`
  (2182), all below it.
- Above it, 3981 and 3982 name `post_media`. 3981 adds FKs to it from two new tables, a trigger on it and service-role
  reads; 3982 adds a service-role read. 3972 and 3978 call `authz.is_trip_crew` in their own policies.
- None of them touches `post_media`'s policies, its grants or the columns this policy reads, and none redefines
  `is_trip_crew`. The packet builder refuses any statement that would.
- The replica's two-path run gives 0 differences. 3905 changes the same 2 keys on both paths.

**Table locks.** ALTER, DROP and CREATE POLICY take ACCESS EXCLUSIVE on `public.post_media` until the COMMIT (measured
on the replica). Every read and write of `post_media` waits for the file. It is catalog work only, with no scan: the
whole file took 9 ms on the replica.

**Proof.**
- `artifacts/api-server/src/test/sqlBlockChecksOfRecordMigrations.test.ts`: red on 2337, fixed after; every other
  reader and block scenario unchanged.
- `artifacts/api-server/src/test/db/postMediaBlockCheckOfRecord.db.test.ts`: CI local-db, on the real policies and
  column grants.
- On the PGlite 0.5.8 end-state replica (PostgreSQL 18.3 in WASM), with production's chain grants, reading as `authenticated`: the viewer the
  owner blocked reads 0 rows; a stranger, the owner and `anon` read theirs.
- With 2337's policy put back inside a savepoint, the blocked viewer reads the media again: the defect, reproduced.

**Rollback:** `db/rollback/2026-10-18-3905-post-media-public-select-block-check-of-record-rollback.sql`.
- It re-creates 2337's statement verbatim and deletes 3905's ledger row.
- It refuses unless the installed policy deparses as 3905's. If it is already 2337's, it is re-created unchanged.
- It refuses unless the policy's shape is right.
- It refuses unless `anon` and `authenticated` can SELECT `blocks` and reach `authz.is_trip_crew`. 2337's inline read
  runs as the reader, so without SELECT every client read of `post_media` would fail 42501.
- **It re-opens the defect.** Proven on PGlite 16.4, where the blocked viewer reads the media again. On the
  PGlite 0.5.8 replica (PostgreSQL 18.3 in WASM) the catalog returns exactly to its state before 3905.

## 2026-10-18 — `3906_event_waitlist_seat_under_event_lock.sql`, written and NOT applied anywhere (wave 5, events waitlist race lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3906_event_waitlist_seat_under_event_lock.sql` | **not applied** | **not applied** |

**What it is.** census-trust, the waitlist corrections' "Still open": two promotion passes in the same instant could
each offer one person for one seat, and two accepts for the last seat could both be seated. Two new functions, each with
a comment. No table, column, row, policy, grant on a table or flag.
- `public.claim_waitlist_seat(p_event_id uuid, p_user_id uuid, p_offer_expires_at timestamptz) → text` locks the event
  row (`FOR NO KEY UPDATE`). When `max_attendees` is set, it counts `going` RSVPs plus live offers under the lock, and
  claims the named person's queue row only below `max_attendees`. It answers `claimed`, `no_seat`, `contended` or
  `no_event`; only `claimed` writes.
- `public.accept_waitlist_seat(p_event_id uuid, p_user_id uuid) → text` takes the same lock. It refuses an event that is
  not live, a person not queued, without an offer or with a lapsed one, and a full event. Otherwise it upserts the
  `going` RSVP and deletes the queue row, both or neither. Only `seated` writes.
- Both are plpgsql, VOLATILE, SECURITY INVOKER, `SET search_path = pg_catalog`, EXECUTE for `service_role` only, and
  refuse (25000) to run outside READ COMMITTED. Under a transaction snapshot the count taken after the lock could not
  see the racer, so they refuse rather than decide without the guarantee.
- The eligibility pick (blocks, bans, trust, age, private membership) stays in `routes/events.ts`. The functions decide
  only whether a seat is free.

The code half calls them only after a side-effect-free probe has seen them answer: the function itself, called with a
nil event id, answers `no_event` and writes nothing
(`artifacts/api-server/src/routes/events.ts:7430#async function lockedSeatFunctionVerdict`).
- Missing (PGRST202 or 42883, `artifacts/api-server/src/routes/events.ts:7417#function isLockedSeatFunctionAbsent`),
  or an unclear probe: today's statements run unchanged.
- Present: the claim (`artifacts/api-server/src/routes/events.ts:7460#async function claimWaitlistSeatLocked`) and the
  accept (`artifacts/api-server/src/routes/events.ts:7480#async function acceptWaitlistSeatLocked`) go through the
  functions. A failed locked call holds the seat or answers 503, and never falls back to the unlocked statements,
  because a lost answer may already have committed.
- The verdict is memoised per process and per database URL
  (`artifacts/api-server/src/routes/events.ts:7519#function lockedSeatMemoFor`), with schemaCapability's TTLs
  (`artifacts/api-server/src/lib/capability/schemaCapability.ts:64#export const READY_TTL_MS` and
  `artifacts/api-server/src/lib/capability/schemaCapability.ts:65#export const ABSENT_TTL_MS`).
- **The probe's cost on production.** Until 3906 is applied, each API process sends at most one probe per function every
  30 s; it fails PGRST202 (logged at info) and today's statements run. Within 30 s of applying it (no restart needed;
  reload PostgREST's schema cache), the next probe answers and the locked functions are used. After that, one
  successful probe per function per 5 min per process.

**Who it could break, re-verified.** Nothing can break at the apply. What changes afterwards is the API's behaviour,
once its probe sees the functions.
- No function of either name exists anywhere else. Before this entry and its rollback, `git grep` found the two names
  only in 3906, `routes/events.ts`, its three test files, the unapplied-schema ledger,
  `checkFlagSchemaPrerequisites.ts`, the census acknowledgement file and census-trust.
- No client can call either function: EXECUTE is revoked from PUBLIC, `anon` and `authenticated` and granted to
  `service_role`. Supabase's default privileges would otherwise grant EXECUTE to both client roles at CREATE; the
  replica's smoke shows they do on the chain, so the REVOKE is load-bearing.
- The only client-tree access to these tables is one SELECT of the user's own `going` RSVPs
  (`travel-buddy-standalone/app/profile/edit/who-can-see-me.tsx:88#.from('event_rsvps')`). It takes no row lock, and no
  client tree calls either function.
- At run time each locked call holds `FOR NO KEY UPDATE` on one event row until its transaction commits. That
  serialises claims, accepts and every UPDATE or DELETE of the row: a cancel, a capacity edit, the route's own count
  writes. It does not block the `FOR KEY SHARE` that an insert into `event_rsvps`, `event_waitlist` or another child
  table takes for its FK, so an unrelated RSVP never waits behind a claim.
- A cascade delete of a person's profile concurrent with that same person's accept can deadlock on the waitlist row
  and the profile row. PostgreSQL detects it (40P01) and aborts one; the route then holds the seat or answers 503
  (independent verification pass 12, owner note 3). Every other writer of these rows is a single statement and can
  only wait.
- Behaviour that changes on the press, through the API: a promotion with no free seat offers nobody; the second of two
  accepts for the last seat answers 403 "This spot was filled…" and keeps its place in the queue; an offer that lapsed
  between the route's check and the lock answers 403 expired.
- Not serialised, as before: the sweeper still claims with its own unlocked UPDATE
  (`artifacts/api-server/src/lib/eventWaitlistSweeper.ts:273#.update({ offer_expires_at: offerExpiresAt })`), and the
  admissions that take a seat without the queue (POST /rsvp, the join-request approvals, PATCH attendee status) count
  outside the lock.

**Precondition** refuses, changing nothing:
- when `public.events`, `public.event_rsvps` or `public.event_waitlist` is missing, or lacks a column the bodies use
  with that type (`events.id`, `max_attendees`, `state`; `event_rsvps.event_id`, `user_id`, `status`, `updated_at`;
  `event_waitlist.event_id`, `user_id`, `offer_expires_at`);
- when `event_rsvps` has no unique key on exactly (`event_id`, `user_id`), which the accept's upsert needs;
- when the labels `going`, `open`, `full` or `waitlist`, or the roles `service_role`, `anon` and `authenticated`, are
  missing;
- when `service_role` lacks a privilege the bodies use (SECURITY INVOKER: SELECT and UPDATE on `events`, since the row
  lock needs UPDATE; SELECT, INSERT and UPDATE on `event_rsvps`; SELECT, UPDATE and DELETE on `event_waitlist`);
- when a function of either name exists that 3906 did not make: another signature, or the same one without 3906's
  comment.

It accepts a second apply. **Postcondition** (after the COMMIT, assertion-only):
- both functions exist with these signatures, return text, and are VOLATILE, SECURITY INVOKER, with
  `search_path=pg_catalog`;
- `anon`, `authenticated` and PUBLIC cannot EXECUTE them, and `service_role` can;
- each body takes the event row lock, counts `going` under it and carries the isolation guard, and the claim counts
  live offers;
- each carries its 3906 comment;
- both run: a nil event id answers `no_event` from each, writing nothing.

**Order.** 3906 is a gap number, under the rule in the 3901 entry above (`docs/ops/wave5-owner-decisions-20261018.md`,
the correction "new migrations do not need a band ruling"). It sorts at 3906, after 3901–3905 and before 3930–3999, so
portava-ci and production will apply it after 3999. The applier's own ordering puts it at chain position 775 of 807;
31 files sort above it (3974 is skipped by `ORDER_OVERRIDES.json`). The evidence:
- 3906 depends only on baseline objects: the three tables, `event_rsvps_pkey`
  (`artifacts/api-server/baseline/20260819_baseline_structure.sql:12816#ADD CONSTRAINT event_rsvps_pkey`), both enums,
  the roles, and `service_role`'s grants on the three tables
  (`artifacts/api-server/baseline/20260819_baseline_structure.sql:36100#GRANT ALL ON TABLE public.event_rsvps TO service_role`,
  `artifacts/api-server/baseline/20260819_baseline_structure.sql:36136#GRANT ALL ON TABLE public.event_waitlist TO service_role`,
  `artifacts/api-server/baseline/20260819_baseline_structure.sql:36145#GRANT ALL ON TABLE public.events TO service_role`).
  It creates nothing another file names.
- No file above 3906 names `event_rsvps`, `event_waitlist`, `public.events`, `max_attendees`, `offer_expires_at`,
  either enum, either function or `event_rsvps_pkey`. None contains `ALL FUNCTIONS`, `DEFAULT PRIVILEGES`, `ALTER ROLE`,
  `DROP OWNED`, `REASSIGN OWNED`, `DROP SCHEMA` or `default_transaction_isolation`. The bare word `events` above 3906
  appears only in a comment (3930) and a message (3974). This was re-run by grep on `c7f6a34fe`; the output is
  identical to the race lane's.
- Twelve files above match a plain grep for a REVOKE naming `service_role`. Eight revoke from `service_role`, each only
  on its own new objects: 3931 inside a `format()` loop over its five new tables, and 3989–3993, 3997 and 3998 on their
  own tables, schemas, sequences and functions. The other four are a header comment (3996) and a `GRANT EXECUTE … TO
  service_role` on their own functions whose names contain `revoke` (3983, 3986, 3987). The production packet's
  builder checks the masked code mechanically and refuses any statement that would alter, drop or re-grant what 3906
  reads (`prod-apply-packet-20261017/addendum-3906/manifest.json` → `order.independence`).
- None of 3901–3905 names anything 3906 reads or creates.
- Both orders were run on the packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; no server,
  nothing hosted). Applying 3906 after 3999 (production's order) and replaying the chain with 3906 at its numeric
  position give the same catalog: 0 differences in 19,354 keys. 3906 changes the same 6 keys on both paths.

Press it after the main packet, addendum-3996-3999 and addendum-3901-3905; the packet's guard step (305g) enforces that
order. It does not depend on 3901–3905. If one of them is held back on purpose, the guard refuses and names it, and the
addendum README §6 gives the per-file dry run and the one-file command; the replica proves that case. After applying,
reload PostgREST's schema cache. Until it is reloaded, the probe keeps failing PGRST202 and today's statements run.

**Table locks.** None at the apply: CREATE FUNCTION, COMMENT, REVOKE and GRANT on functions lock no table, and the
replica measured no relation lock for the body. The `$post$` runs after the COMMIT in its own short transaction. Its
nil-id probe takes ROW SHARE on `events` and finds no row; ROW SHARE conflicts only with EXCLUSIVE and ACCESS
EXCLUSIVE. There is no scan: the whole file took 10 ms on the replica, and no production table size matters.

**Proof.**
- `artifacts/api-server/src/test/eventWaitlistSeatLockMigration.test.ts` (24 cases on PGlite 16.4): claim and accept
  semantics, both races in their worst order (today's statements: two offers and three going; 3906: one and one),
  READ COMMITTED only, client roles refused, INVOKER proven, the probe writes nothing, re-apply, a load-bearing
  `$post$` and the header rollback.
- `artifacts/api-server/src/test/eventsWaitlistSeatLockRace.test.ts` (33 cases): the real router on PGlite with the
  race forced, with the function absent and present.
- `artifacts/api-server/src/test/db/eventWaitlistSeatLock.db.test.ts` (5 cases, CI local-db): its two lock-wait cases
  need two real sessions, so CI is their first run.
- On the packet's PGlite 0.5.8 replica, on the real chain's tables, keys, grants and default privileges, as
  `service_role`: the probe answers `no_event` and writes nothing. With one seat free the first queued person is
  `claimed`, and the second then gets `no_seat`. The first person's accept is `seated`, and a second live offer for the
  last seat gets `no_seat`. `no_offer`, `not_queued`, `expired` and `not_live` write nothing. `anon` and
  `authenticated` get 42501, REPEATABLE READ and SERIALIZABLE get 25000, and no user trigger exists on the three
  tables. In rolled-back savepoints, today's statements in the race's order still make two offers for one seat and
  three going in two seats: 30 of 30 checks.

**Rollback:** `db/rollback/2026-10-18-3906-event-waitlist-seat-under-event-lock-rollback.sql`.
- It drops both functions, deletes 3906's ledger row and sends `NOTIFY pgrst, 'reload schema'`, delivered at its COMMIT.
  3906 writes no row of its own; the ledger row is the applier's.
- It refuses, dropping nothing, unless the installed state is exactly 3906's. That rules out a foreign signature of
  either name, one function without the other, and a definition that is not 3906's: body and comment by sha256,
  argument names, plpgsql, VOLATILE, SECURITY INVOKER, not STRICT, `search_path=pg_catalog`. It also refuses unless
  EXECUTE is `service_role` only and nothing depends on either function. With neither function present it changes
  nothing, so a second run is a no-op.
- **It re-opens the same-instant race.** No row of the three tables is touched: offers and seats taken under the lock
  stay. `routes/events.ts` then reads the function as missing (42883, then PGRST202 once the cache reloads) and runs
  today's statements.
- DROP FUNCTION locks no table.
- Proven on PGlite 16.4: forward, rollback, then catalog and rows equal to before (116 keys). The rollback's `$post$`
  passes alone, a second run is a no-op, 3906 re-applies after it, and each of its 12 refusals fires with nothing
  dropped and nothing notified.
- Proven on the packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; no server, nothing
  hosted): the catalog returns exactly to its state before 3906, 0 differences in 19,348 keys, and the re-apply is equal
  to the end state.

## 2026-10-17 — `3996_layover_crew_location_grants.sql`, written and NOT applied anywhere (wave 4, Layover crew/location lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3996_layover_crew_location_grants.sql` | **not applied** | **not applied** |

This entry and the three after it were written on 2026-10-18, after the files. They describe the bytes at `93918cdf2`.
Those are byte-identical to the production packet's copies in `prod-apply-packet-20261017/addendum-3996-3999/migrations/`
(3996's sha256 is `9624cdfb7d41…`). The four files are on `claude/wave4-build-20261017`, not on main. If one is edited
before it merges, the addendum must be rebuilt, because its ledger checksums are these bytes. "The addendum" below is
the section `Addendum — migrations 3996–3999` of `prod-apply-packet-20261017/README.md`. The folder has no README of
its own.

**What it is.** census-layover L132, L158, L166, L203, L124 and L277 (server half): spec §14 L4, "temporary location —
explicit, scoped, auto-expiring", for a layover crew. 2984 kept the crew tables free of coordinates on purpose. This is
the grant store, in its own tables.
- `layover_crew_location_controls` (`crew_id`, `user_id`): the separate precise-sharing switch,
  `precise_sharing_enabled` DEFAULT FALSE. No row means off.
- `layover_crew_location_grants` (`crew_id`, `user_id`): one current share per member, upserted in place. It holds a
  precision (area, venue or exact), a purpose paired with it, a label, and `lat`/`lng` at venue or exact only. Its
  `expires_at` is NOT NULL with no default, and a CHECK bounds it to 4 hours after `granted_at`.
- Both tables FK (`crew_id`, `user_id`) to `layover_crew_members` ON DELETE CASCADE. The grant table also FKs
  `session_id` to `layover_sessions`, cascading.
- Four SECURITY INVOKER trigger functions, each with a pinned search_path and no client EXECUTE:
  - a BEFORE INSERT/UPDATE guard on the grant: a live membership on the same session, a live crew, no share that
    outlives the crew, and the precise switch on for an exact share;
  - the switch going off deletes the member's exact share;
  - a member leaving deletes their share and their switch
    (`artifacts/api-server/src/migrations/3996_layover_crew_location_grants.sql:263#CREATE TRIGGER layover_crew_location_member_left`,
    AFTER UPDATE OF `left_at` ON `layover_crew_members`);
  - a crew disbanding deletes every share in it
    (`artifacts/api-server/src/migrations/3996_layover_crew_location_grants.sql:282#CREATE TRIGGER layover_crew_location_crew_disbanded`,
    AFTER UPDATE OF `status` ON `layover_crews`).
- Both tables have RLS on, every client privilege revoked, the four DML verbs granted to `service_role`, and a
  `service_role` policy.
- `layover_events` gains `crew_location_shared` and `crew_location_stopped`. The `$vocab$` block rebuilds the
  event_type CHECK as the union of the values already in it plus the two, by 2985's technique, so it composes with any
  other lane's widening (`artifacts/api-server/src/migrations/3996_layover_crew_location_grants.sql:308#DO $vocab$`).
- Flag `layover_crew_location_enabled`, seeded FALSE with ON CONFLICT DO NOTHING.

**Who it could break, re-verified.** Nothing at the apply. The tables are new and empty, the CHECK is strictly wider,
and the triggers write only the new tables.
- The two triggers on existing tables are SECURITY INVOKER, so whoever updates `left_at` or `status` must hold DELETE on
  the new tables. Only `service_role` writes the crew tables:
  - 2984 revoked every client grant on them, with RLS on and no policy
    (`artifacts/api-server/src/migrations/2984_layover_crews.sql:204#REVOKE ALL ON public.layover_crew_members FROM authenticated;`);
  - no SQL function writes them: of the migrations, only 2984 and 3996 name them in code (corrected 2026-12-30: `layover_crew_create` and `layover_crew_join` of 4478 write them now, and only `service_role` may run these);
  - the writers are the crew store's leave
    (`artifacts/api-server/src/services/layover/LayoverCrewStore.ts:572#.update({ left_at: nowIso })`) and disband
    (`artifacts/api-server/src/services/layover/LayoverCrewStore.ts:560#.update({ status: "disbanded", updated_at: nowIso })`,
    and the same statement at line 379), on the service client;
  - the packet's smoke drove both triggers as `service_role`.
- Deletes now cascade into the new tables from the crew-expiry sweep
  (`artifacts/api-server/src/lib/layoverCrewExpiryScheduler.ts:300#const del = await db.from(CREW_TABLE).delete().in("id", ids);`)
  and from account deletion's membership step
  (`artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1413#step(steps, "delete_layover_crew_memberships"`).
- Only `routes/layoverCrewLocation.ts`, through `services/layover/LayoverCrewLocationStore.ts`, reads or writes the new
  tables, and only behind the flag, except the owner's stop.

**Without it.** With the flag off (the seed), the GET answers `available: false` and the POST and the PUT refuse
`feature_disabled`. The owner's stop is never flag-gated
(`artifacts/api-server/src/routes/layoverCrewLocation.ts:274#router.delete("/airport/sessions/:id/crew/location"`).
Without the table its delete fails and it answers 503 `degraded_unavailable`. No client reaches it: the card renders
nothing unless the read says available
(`travel-buddy-standalone/src/components/layover/LayoverCrewLocationCard.tsx:133#if (!read.available) return null;`).

**Deletion fate.** ERASED_BY_CASCADE, both tables
(`artifacts/api-server/src/lib/deletionDispositions.ts:50#export const ERASED_BY_CASCADE`, and in POST_BASELINE_TABLES).
They hang off `layover_crew_members` and `layover_sessions` ON DELETE CASCADE. The triggers also delete rows when a
member leaves, a crew disbands or the switch goes off, and the route purges an ended share it reads.

**Precondition** refuses when `layover_sessions` or `layover_events` (0127), `layover_crews` or `layover_crew_members`
(2984), or `feature_flags` is missing, and when `layover_crew_members` lacks PRIMARY KEY (`crew_id`, `user_id`). The
`$vocab$` block refuses when `layover_events` has no event_type CHECK that contains `session_created`, or when the list it
extracts is empty. It skips itself when both new values are already present. A second apply is accepted.
**Postcondition** (catalog only, inside the transaction):
- both tables exist with RLS on, no client or PUBLIC privilege, and no policy for a role other than `service_role`;
- the switch table has no coordinate column, and the grant table's are exactly `lat` and `lng`;
- `expires_at` is NOT NULL with no default; the 4-hour bound, the no-coordinate-at-area CHECK and the membership FK
  exist;
- the four functions are SECURITY INVOKER with the pinned search_path and no client EXECUTE, and each trigger exists and
  is enabled;
- the event_type CHECK holds `crew_location_shared`, `crew_location_stopped` and `crew_left`;
- the flag exists and is not on. Of the four files, only 3996 asserts its flag is FALSE.

**Order.** Addendum step 297, position 797 in the applier's own order. 3996 depends on 0127, 2984 and 2985, all on
production (addendum §A.2). Production's event_type CHECK fingerprint, `2e76e4b50971`, equals the replica's pre-3996
value.
- The main packet's 3620, 3621 and 3786 act on the same objects. 3621 adds a second CHECK on `layover_events`, but it
  never mentions `event_type`, so the `$vocab$` lookup cannot pick it up. Only 2983, 2985 and 3996 rebuild the
  event_type CHECK.
- None of 3997–3999 names anything 3996 touches (grep of their code, comments stripped).
- Press it after the main packet. The addendum's read-only guard, step `296g`, refuses until all 296 main-packet files
  are recorded with their checksums. The later addenda's guards (`300g` before 3901–3905, `305g` before 3906) refuse
  until 3996–3999 are recorded.

**Table locks.** Measured on the packet's replica (`verify/logs/locks.json`), held until the COMMIT:
- ACCESS EXCLUSIVE on `layover_events`, because the CHECK rebuild re-validates every row. Every read and write of
  `layover_events` waits, including the API's audit writes.
- SHARE ROW EXCLUSIVE on `layover_crew_members`, `layover_crews` and `layover_sessions`, for the FKs and the triggers.
  Their writes wait; reads continue.
- 64 ms on the replica's near-empty tables. The validation scan is the only row-proportional work; addendum §A.6 (c)
  counts `layover_events` first. The packet sets `lock_timeout 5s`.

**Proof.**
- `artifacts/api-server/src/test/layoverCrewLocationMigration.test.ts` runs on PGlite 16.4, over 2984's real file and a
  0127/2985 stand-in. It covers membership, the bounded window, the precise switch, every ending trigger, the cascades
  and the postcondition's drift checks
  (`artifacts/api-server/src/test/layoverCrewLocationMigration.test.ts:132#L203: a share needs a LIVE membership on the same session`,
  `artifacts/api-server/src/test/layoverCrewLocationMigration.test.ts:207#the postcondition block rejects drift`).
  census-layover's wave-4 crew-location section records 17/17 and 12 of 12 migration mutants killed, on 2026-10-17.
- The packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; nothing hosted), replica D plus the
  main packet's real run:
  - the file applied in its own session, as `run-real.sh` sends it;
  - its `$post$` passed inside the transaction, and again at the end state;
  - it changed 58 catalog keys, identical key for key to a fresh canonical replay that includes 3996–3999;
  - the end state differs from that replay in 0 of 17,123 keys.
- The trigger smoke, as `service_role` in a rolled-back transaction, passed 11 of 11 for 3996:
  - an area share is accepted;
  - an exact share without the switch, and a share longer than 4 h, are refused;
  - the switch going off deletes the exact share;
  - the vocabulary admits `crew_location_shared` and still refuses an unknown value;
  - a member leaving deletes their share, and disbanding the crew fires its trigger.
- Not verified offline (addendum §A.9): PostgreSQL 17 against 18 (production is 17.6); PGlite runs as superuser; no
  production data; and the production dry run itself.

**Rollback:** `db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql`. It replaced the 2026-10-17 file that the file's header names; see "3996's rollback replaced (2026-10-18)".
- It refuses while the flag is TRUE
  (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:135#ROLLBACK REFUSED (3996): layover_crew_location_enabled is TRUE`).
- It also refuses while any `layover_events` row carries either new event type
  (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:357#layover_events carries % crew_location_* row(s)`).
  Narrowing the CHECK under them would fail, and deleting audit rows is not a rollback's call. Once the feature has been
  used, those rows block the rollback until they are gone.
- Otherwise it drops the two triggers on the crew tables, both tables and the four functions. It narrows the
  vocabulary back to every value but the two, then deletes the flag row and 3996's ledger row. Its `$post$` runs after
  the COMMIT.
- It destroys every live share and every precise switch. Both are short-lived by design. Turning the flag off is almost
  always what is wanted instead.
- Locks, measured by this docs lane on PGlite 0.2.17 (PostgreSQL 16.4) over minimal stand-in tables, not the chain:
  ACCESS EXCLUSIVE on `layover_crew_members`, `layover_crews`, `layover_sessions` and `layover_events` until its COMMIT.
  Unlike the forward file, it blocks their reads too. DROP TRIGGER alone takes that lock (`layover_crews`), and so does
  dropping a foreign key to a table (`layover_sessions`). The CHECK rebuild re-validates every `layover_events` row.
- Neither the packet (addendum §A.9) nor any repo test exercised the 2026-10-17 file. Its replacement was proven on the
  packet's replica and on PostgreSQL 16.4 (see "3996's rollback replaced (2026-10-18)"); the CHECK returns byte for byte.

## 2026-10-17 — `3997_memory_visibility_policies_and_shared_experiences.sql`, written and NOT applied anywhere (wave 4, Highlights/Memories H33 and H53)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3997_memory_visibility_policies_and_shared_experiences.sql` | **not applied** | **not applied** |

Written 2026-10-18, as the 3996 entry says; the packet's copy has sha256 `bc49dfc7e7be…`, equal to the file.

**What it is.** census-highlights-memories H33 and H53, both NOT-BUILT before it. Highlights/Memories spec §3.6, §5,
§10, §25 and §28.7. It is additive: three tables, seven functions, three triggers and two flags seeded FALSE. No existing
row is read or written.
- `memory_visibility_policies` (`owner_id`, `audience`) is the owner's publication policy. It holds the finest location
  precision at which any of the owner's Memories may be served to that audience (public, followers, trip_crew or
  selected_people), on 2338's ladder. No row means no ceiling, which is today's behaviour. It composes stricter-wins with
  `memories.location_precision` and the Hidden-Gem ceiling.
- `memory_shared_experience_invitations` is the consent ledger. The host of a Memory may invite a person who holds an
  APPROVED `memory_tags` row on it. A trigger enforces pending → accepted or declined, and accepted → left. A decline or
  a leave is final for that Memory.
- `memory_shared_experiences` is the shared object. Only `memory_shared_experience_respond` creates it, in the
  transaction of the first acceptance. It is erased when no accepted participant remains (the dissolve trigger), when
  the host ends it, when the host's Memory is deleted, or with the host's account. It owns no Memory; while accepted, a
  participant may link one live Memory of their own.
- Four RPCs (`_invite`, `_respond`, `_leave`, `_end`): SECURITY INVOKER, EXECUTE for `service_role` only. Invite and
  accept check `memory_shared_experiences_enabled` in the SQL
  (`artifacts/api-server/src/migrations/3997_memory_visibility_policies_and_shared_experiences.sql:329#IF p_accept IS NOT FALSE AND NOT EXISTS`).
  Decline, leave and end never check it, so no switch traps anyone.
- The three tables: RLS on with no policy, every privilege revoked (`service_role`'s included), then `service_role`
  granted the four DML verbs. This is the 3990–3993 shape.
- One trigger on an existing table
  (`artifacts/api-server/src/migrations/3997_memory_visibility_policies_and_shared_experiences.sql:453#CREATE TRIGGER memory_shared_experience_memory_gone`):
  AFTER UPDATE OF `state` ON `public.memories`, only when a Memory becomes `deleted` or `removed`. It erases a host
  Memory's experience and invitations, and cuts a participant's link to it. Its function is SECURITY DEFINER, with a
  pinned search_path and no client EXECUTE, because a writer of `memories` holds nothing on the new tables.
- Flags `memory_visibility_policies_enabled` and `memory_shared_experiences_enabled`, seeded FALSE.

**Who it could break, re-verified.** Nothing at the apply: the tables are new and empty, and the trigger writes only
them.
- The trigger fires on every soft delete of a Memory. The writers are the owner's delete
  (`artifacts/api-server/src/routes/memories.ts:2032#.update({ state: "deleted"`), 2711's kernel delete
  (`artifacts/api-server/src/migrations/2711_memory_kernel_execute.sql:396#UPDATE public.memories SET state = 'deleted'`)
  and 3676's merge, for the Memories it absorbs
  (`artifacts/api-server/src/migrations/3676_memory_graph_kernel.sql:311#UPDATE public.memories SET state = 'deleted'`).
  No code in the repo sets `removed`. Each firing runs two DELETEs and one UPDATE on the new tables, which stay empty
  until a flag is on.
- Once H53 is on, a 3676 merge ends every shared experience hosted by a Memory it absorbs. The experience does not
  follow the merge into the surviving Memory. No test covers that interaction.
- Hard deletes now cascade too: an account's erasure (`auth.users`) into all three tables, and a Memory's hard delete
  into its experience and invitations. A participant's own Memory is unlinked (SET NULL), never deleted.
- Code: `routes/memoryVisibilityPolicies.ts`, `routes/memorySharedExperiences.ts`, their two services, and the
  non-owner Memory read's ceiling. All are behind the flags, except the ways out.

**Without it.** With the flags absent or off, no policy is read (today's behaviour exactly), and every way into a
shared experience refuses.
- With `memory_visibility_policies_enabled` on and the table absent, the policy read fails, and every non-owner read
  clamps location to `hidden`
  (`artifacts/api-server/src/services/memory/memoryVisibilityPolicies.ts:76#export async function readVisibilityPolicyGate`).
- With `memory_shared_experiences_enabled` on, an unreadable store is a refusal, never "no shared experience". The
  ungated exits read answers empty lists where 3997 is not applied
  (`artifacts/api-server/src/test/memorySharedExperiences.pglite.test.ts:663#where 3997 is not applied there is nothing to leave`).

**Deletion fate.** ERASED_BY_CASCADE, all three tables (`lib/deletionDispositions.ts`, and in POST_BASELINE_TABLES).
The postcondition counts the seven cascades. census-highlights-memories §W4.2 says the tables still needed their
entries there; they now have them.

**Precondition** refuses when `auth.users`, `public.memories`, `public.memory_tags` or `public.feature_flags` is
missing. **Postcondition** (from the catalog, inside the transaction):
- each table exists with RLS on and no policy. Neither client role holds any of the seven table privileges, and
  `service_role` holds the four DML verbs;
- the precision-ladder CHECK exists, and so does the CHECK that keeps an experience link only while accepted;
- there are exactly seven ON DELETE CASCADE foreign keys across the three tables, and the participant link is SET NULL;
- the guard and dissolve triggers are installed and enabled;
- the four RPCs are SECURITY INVOKER and executable by `service_role` only;
- the `memories` trigger is installed, SECURITY DEFINER with a pinned search_path, and not client-executable;
- both flag rows exist. Presence only: a row that already existed with `enabled = true` would stay true (addendum §A.3).
  Its pre-press check (b) confirms none exists.

**Order.** Addendum step 298, position 798. It depends on `auth.users`, `memories` and `memory_tags`, all in the
baseline.
- The main packet's 3676, 3813 and 3814 act on the same objects. The catalog allows either order: the replica's
  commutation run reaches the same end state.
- The guard still requires the main packet first. Production today grants `anon` and `authenticated` writes on
  `memory_tags`, and 3813/3814 withdraw them. The consent ledger assumes `memory_tags` is written only by the server.
- None of 3996, 3998 or 3999 names anything 3997 touches.

**Table locks.**
- Measured on the packet's replica: SHARE ROW EXCLUSIVE on `public.memories` until the COMMIT, for the FKs and the
  trigger. Writes of `memories` wait; reads continue.
- **And on `auth.users`, which the packet's lock table leaves out.** Its harness reads locks in `public` only. Adding a
  foreign key takes SHARE ROW EXCLUSIVE on the referenced table, and 3997 adds four to `auth.users`. This docs lane
  measured that lock on PGlite 0.2.17 (PostgreSQL 16.4) over a stand-in `auth.users`. So every INSERT, UPDATE and DELETE
  on `auth.users` waits for the file: a sign-up, Supabase Auth's own writes to a user row, an account deletion.
- 25 ms on the replica. No scan.

**Proof.**
- `artifacts/api-server/src/test/memorySharedExperiences.pglite.test.ts` applies 3997 to PGlite 16.4 and drives the
  routes over it as `service_role`. It covers consent before any shared object, final declines, own-Memory links,
  dissolution, a deleted host Memory
  (`artifacts/api-server/src/test/memorySharedExperiences.pglite.test.ts:340#a deleted host Memory takes the experience with it`),
  the account-erasure cascades and the flag-off ways out. census-highlights-memories §W4.2 records 21/21 and 24 of 24
  H53 mutants killed (9 in the SQL) on 2026-10-17. The suite has grown since, with the flag-off exits.
- The packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; nothing hosted): the file applied in
  its own session; its `$post$` passed inside the transaction and at the end state; it changed 85 catalog keys,
  identical to the fresh replay; the end state differs in 0 of 17,123 keys.
- The smoke passed 8 of 8 for 3997: invite; accept, linking the participant's own Memory; leaving dissolves the
  experience; a host Memory's soft delete erases its invitations.
- Not verified offline: as for 3996.

**Rollback.** **No rollback file exists.** The recipe is in the header
(`artifacts/api-server/src/migrations/3997_memory_visibility_policies_and_shared_experiences.sql:77#Rollback (nothing else depends on these objects):`).
It drops the three tables, six functions, the `memories` trigger and its function, and deletes the two flag rows.
- It destroys every owner policy and the whole consent ledger, including who declined. A decline is final for that
  Memory, so after a re-press that person could be asked again. Turning both flags off is almost always what is wanted.
- Unlike a house rollback file, it has no refusal (a flag still on, rows present), no transaction and no `$post$`. It
  does not delete 3997's ledger row either, so the applier would not re-apply 3997 afterwards.
- Code after it: with the flag rows gone, no policy is consulted and the exits read is empty.
- Locks, measured by this docs lane on PGlite 0.2.17 over stand-ins: ACCESS EXCLUSIVE on `auth.users` and
  `public.memories`, from dropping the tables' foreign keys and the trigger. Every read of `auth.users` waits while it
  runs.
- On the stand-in fixture it ran to completion and left none of 3997's objects. Neither the packet nor any repo test
  exercised it.
- **Follow-up:** a `db/rollback/` file with the house refusals, a ledger delete and a `$post$`, proven.

## 2026-10-17 — `3998_telegraph_conversation_snapshots.sql`, written and NOT applied anywhere (wave 4, Telegraph T155)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3998_telegraph_conversation_snapshots.sql` | **not applied** | **not applied** |

Written 2026-10-18, as the 3996 entry says; the packet's copy has sha256 `33727329dabf…`, equal to the file.

**What it is.** census-telegraph T155: Telegraph §12 `conversation_snapshots`, "rebuild/replay checkpoints where
useful". The coordination view reads a thread's session-kind messages newest first, capped at SESSION_SCAN_LIMIT. A
thread with more loses its oldest rows from the fold (`sessionScanTruncated: true`). The checkpoint is the fold's input
through a (`created_at`, `id`) cursor, and the read replays only the rows after it, through the same projection.
- `public.conversation_snapshots` (`thread_id`, `projection`) FKs `message_threads` ON DELETE CASCADE. `projection` can
  only be `coordination_sessions`, at version 1. `row_count` is 1 to 2000 and equals the length of `rows`, a jsonb
  array holding the id, sender, time, kind and body of each live session-kind message.
- RLS is on and every privilege is revoked, `service_role`'s included. `service_role` is then granted SELECT only, with
  a SELECT policy.
- `telegraph_write_conversation_snapshot(uuid, text)` is the only writer: SECURITY DEFINER, pinned search_path,
  EXECUTE for `service_role` only. It refuses unless `telegraph_conversation_snapshots_enabled` is TRUE, takes a
  per-thread advisory lock, and answers `written`, `empty`, `too_large`, `disabled` or `unknown_projection`.
- `telegraph_conversation_snapshot_invalidate()` (SECURITY DEFINER) runs four triggers on `public.messages`. None is
  flag-gated:
  - AFTER INSERT of a session-kind row at or before the cursor
    (`artifacts/api-server/src/migrations/3998_telegraph_conversation_snapshots.sql:208#CREATE TRIGGER telegraph_conversation_snapshot_on_insert`);
  - AFTER UPDATE OF `thread_id`, `sender_id`, `created_at`, `msg_type`, `body` or `deleted_at`, when one of them changed
    on a session-kind row
    (`artifacts/api-server/src/migrations/3998_telegraph_conversation_snapshots.sql:218#CREATE TRIGGER telegraph_conversation_snapshot_on_update`).
    A translation write does not fire it;
  - AFTER DELETE of a session-kind row
    (`artifacts/api-server/src/migrations/3998_telegraph_conversation_snapshots.sql:228#CREATE TRIGGER telegraph_conversation_snapshot_on_delete`);
  - AFTER TRUNCATE, which removes every checkpoint
    (`artifacts/api-server/src/migrations/3998_telegraph_conversation_snapshots.sql:235#CREATE TRIGGER telegraph_conversation_snapshot_on_truncate`).
  Each takes the writer's per-thread advisory lock and deletes in the same transaction as the change.
- Flag `telegraph_conversation_snapshots_enabled`, seeded FALSE.

**Who it could break, re-verified.** Nothing at the apply: the table is new and empty.
- Every message INSERT, and every UPDATE of the six columns, now evaluates a trigger's WHEN clause. Only a session-kind
  row (`coordination_session`, `coordination_transition`) runs the function. `msg_type` is text, so no enum label is
  involved.
- Session-kind writes to one thread now serialise on that thread's advisory lock, each waiting for the one before to
  commit. With the flag on, they also wait behind the writer. The key is a 64-bit `hashtextextended` of
  `conversation_snapshots:` and the thread id.
- Deleting messages, account deletion's included, fires the delete trigger once for each session-kind row.
- In code, only `services/telegraph/conversationSnapshots.ts` names the table, called from the coordination read
  (`artifacts/api-server/src/routes/telegraphCoordination.ts:901#readSessionRowsSnapshotAware(client, threadId`).

**Without it.** With the flag off (the seed), the read is the one before 3998, capped with the truncation stated, and
nothing touches the table
(`artifacts/api-server/src/services/telegraph/conversationSnapshots.ts:199#readFlagState(client, "telegraph_conversation_snapshots_enabled")`).
With the flag on and the table absent, the checkpoint read fails and the live read answers, saying why
(`artifacts/api-server/src/services/telegraph/conversationSnapshots.ts:216#if (cp === "unreadable" || cp === "malformed") return live(cp);`).

**Deletion fate.** ERASED_BY_CASCADE (`lib/deletionDispositions.ts`). It has no person column of its own and cascades
from `message_threads`. The triggers also delete a checkpoint with any change to a message it was built from, account
deletion's message deletes included.

**Precondition** refuses when `messages`, `message_threads` or `feature_flags` is missing, or when `messages` lacks any
of `id`, `thread_id`, `sender_id`, `created_at`, `msg_type`, `body` and `deleted_at`. **Postcondition** (inside the
transaction):
- exactly the eight expected columns, with their types, all NOT NULL;
- the cascading FK to `message_threads`, the validated row-count CHECK, and RLS on;
- `service_role` holds SELECT only, no client role holds anything, and the service read policy exists;
- the writer and the invalidation function are SECURITY DEFINER with the pinned search_path, and only `service_role` may
  execute the writer;
- all four triggers exist and are enabled on `messages`;
- the flag row exists. Presence only, as for 3997.

**Order.** Addendum step 299, position 799. It depends on `messages` and `message_threads`, both in the baseline. The
main packet's 2810, 3000, 3654, 3665 and 3825 act on the same objects (addendum §A.2). None of 3996, 3997 or 3999 names
anything 3998 touches. The guard requires the main packet first.

**Table locks.** Measured on the packet's replica: SHARE ROW EXCLUSIVE on `messages` and `message_threads` until the
COMMIT. Message sends and new threads wait; reads continue. 15 ms on the replica. No scan.

**Proof.**
- `artifacts/api-server/src/test/telegraphCoordination.test.ts` covers the flag-off read
  (`artifacts/api-server/src/test/telegraphCoordination.test.ts:2113#OFF (the seed): the read is the one before 3998`).
  A second suite there executes 3998 on PGlite
  (`artifacts/api-server/src/test/telegraphCoordination.test.ts:2293#T155 — migration 3998 executed`). It covers every
  invalidation path, a translation write that keeps the checkpoint, a row moved into another thread, the cap, TRUNCATE,
  the privileges and the postcondition's drift checks. That suite is skipped without `DISCOVERY_PGLITE_MODULE`.
  census-telegraph W4.3 records 154/154 with PGlite and 10 of 10 SQL mutants killed, on 2026-10-17.
- The packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; nothing hosted): the file changed 32
  catalog keys, identical to the fresh replay; its `$post$` passed in both places; the end state differs in 0 of
  17,123 keys.
- The smoke passed 16 of 16 for 3998:
  - a text message leaves the checkpoint alone, and session messages fire the trigger;
  - the writer writes;
  - an edit, a backdated insert and a delete each invalidate the checkpoint, and a later insert keeps it;
  - `service_role` cannot write the table directly (42501).

**Rollback.** **None: no rollback file, and no recipe in the header.** 3998 is the only one of the four with neither.
- A rollback would drop the four triggers on `messages`, both functions, the table and the flag row, and delete 3998's
  ledger row. It would destroy only derived checkpoints, which the read rebuilds on demand. Afterwards the code reads
  the absent table as unreadable and serves the live read.
- Its locks were not measured. The rule measured for 3996's rollback says DROP TRIGGER takes ACCESS EXCLUSIVE, here on
  `messages`, so every message read and send would wait while it runs. Dropping the table's FK would take ACCESS
  EXCLUSIVE on `message_threads`.
- Turning the flag off is what is wanted almost always. The triggers then go on deleting checkpoints that nothing
  writes.
- **Follow-up:** write `db/rollback/2026-10-17-3998-telegraph-conversation-snapshots-rollback.sql`, with the house
  refusals, a ledger delete and a `$post$`, and prove it.

## 2026-10-17 — `3999_memory_items_source_post.sql`, written and NOT applied anywhere (wave 5, memory/stamps/media lane)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3999_memory_items_source_post.sql` | **not applied** | **not applied** |

Written 2026-10-18, as the 3996 entry says; the packet's copy has sha256 `e685064ccaff…`, equal to the file at
`7a927022f` and at `93918cdf2`.

**What it is.** census-media MD385, lead ruling D-26j: Media spec §44 "Memory / Postcard created" and §31, a Memory
item made from the person's OWN post media, and only that. It is additive: one nullable column, its FK and two
indexes, one guard function and its trigger, and one flag seeded FALSE. No existing row is read or written.
- `memory_items.source_post_id uuid NULL REFERENCES posts(id) ON DELETE CASCADE`. NULL is every item added the old way,
  by URL. NOT NULL marks an item made from that post's media by `POST /memories/:id/items/from-post`.
- Two partial indexes: `memory_items_source_post_id_idx` on the link, and `memory_items_source_post_media_uniq`, UNIQUE
  (`memory_id`, `source_post_id`, `media_url`), so a Memory holds one copy of one post photo.
- `memory_items_source_post_guard()`: SECURITY INVOKER, pinned search_path, no client EXECUTE. Its trigger fires BEFORE
  INSERT OR UPDATE OF `source_post_id`, `memory_id`, `media_url`
  (`artifacts/api-server/src/migrations/3999_memory_items_source_post.sql:143#CREATE TRIGGER memory_items_source_post_guard`).
  - A NULL link is never checked.
  - An INSERT, or an UPDATE that changes the link or `media_url`, needs a post whose author owns the item's Memory, that
    is live (`active`, `deleted_at` NULL), and that carries this `media_url`.
  - An UPDATE that moves `memory_id` alone re-checks ownership only
    (`artifacts/api-server/src/migrations/3999_memory_items_source_post.sql:129#Re-parenting (an UPDATE moving memory_id alone: 3676's split / merge) needs ownership only.`).
    This is 7a927022f's narrowing, so 3676's split and merge are not blocked by a source post soft-deleted since.
- Flag `memory_from_own_media_enabled`, seeded FALSE.

**Who it could break, re-verified.** Nothing at the apply. Every existing row gets NULL, which the guard passes at
once, and the FK validates trivially.
- The guard fires on every INSERT into `memory_items` and every UPDATE of the three columns. Its writers are the API's
  item inserts, 2711's ADD_MEDIA, and 3676's split
  (`artifacts/api-server/src/migrations/3676_memory_graph_kernel.sql:337#UPDATE public.memory_items SET memory_id = v_new_id`)
  and merge (`artifacts/api-server/src/migrations/3676_memory_graph_kernel.sql:236#UPDATE public.memory_items i`).
- **Open, once the flag is on.** A 3676 merge of two of the owner's Memories that each hold a copy of the same post
  photo fails 23505 on the one-copy index, because the merge does not de-duplicate items. census-media's 2026-10-17
  correction reproduced it in PGlite and left the fix to the lead.
- Hard-deleting a post, as account erasure does, now also deletes the items made from it. A soft delete keeps them.
  Whether it should withdraw them is owner question MD385-Q1.
- The from-post route supplies the source link to the existing command writer
  (`artifacts/api-server/src/routes/memories.ts:3813#write: { memory_id: id`). The local recovery candidate also
  reads source links when resolving retained media bindings; the earlier route-only reference claim is obsolete.

**Without it.** With the flag off, the route refuses `feature_disabled` and reads nothing. With the flag on and the
column absent, the probe answers that storage is absent
(`artifacts/api-server/src/services/memory/memoryFromOwnMedia.ts:56#migration 3999 is not applied to this database`).
The route then refuses `degraded_unavailable` and never writes an unlinked item.

**Deletion fate.** `memory_items` keeps its fate. The new column adds a cascade from the source post's row.

**Precondition** refuses when `memory_items`, `memories`, `posts` or `feature_flags` is missing; when `memory_items`
lacks `id`, `memory_id` or `media_url`; when `posts` lacks `id`, `author_id`, `status`, `deleted_at` or `media_urls`; and
when `source_post_id` exists with a type other than uuid. **Postcondition**: a nullable uuid column; the FK to `posts`
with ON DELETE CASCADE; both indexes; the guard SECURITY INVOKER with the pinned search_path and not client-executable;
the trigger installed and enabled; the flag row present (presence only, as for 3997).

**Order.** Addendum step 300, position 800: the last slot of the 3000–3999 band. A later migration takes the next band.
The gap numbers 3901–3906 sort before 3930 but are pressed after 3999; their entries above cover that.
- It depends on `memory_items`, `memories` and `posts`, all in the baseline. The main packet's 3672, 3676, 3801 and 3814
  act on the same objects.
- The guard's reason: production grants `anon` and `authenticated` writes on `memory_items` until 3814 (main step 263).
  Applied before it, the new column would be client-writable.
- None of 3996–3998 names anything 3999 touches.

**Table locks.** Measured on the packet's replica, held until the COMMIT:
- ACCESS EXCLUSIVE on `memory_items` (ADD COLUMN, ADD CONSTRAINT), so every read and write of a Memory's items waits.
- SHARE ROW EXCLUSIVE on `posts`, for the FK: post writes wait, reads continue.
- The column is nullable with no default, a catalog-only change with no rewrite. The FK validation and the two index
  builds each scan `memory_items`. Addendum §A.6 (c) counts it first.
- 22 ms on the replica.

**Proof.**
- `artifacts/api-server/src/test/memoryFromOwnMedia.pglite.test.ts` runs 3999 in PGlite 16.4 with the route over it,
  including the flag on without the column
  (`artifacts/api-server/src/test/memoryFromOwnMedia.pglite.test.ts:338#flag ON over a database without 3999`).
- A second suite in that file applies 3676 after 3999:
  - `artifacts/api-server/src/test/memoryFromOwnMedia.pglite.test.ts:490#3676 SPLIT_MEMORY moves a linked item whose source post was soft-deleted`;
  - `artifacts/api-server/src/test/memoryFromOwnMedia.pglite.test.ts:501#3676 MERGE_MEMORY absorbs a Memory holding a linked item whose source post is held`.
- census-media's 2026-10-17 correction records 18/18 after the re-parenting fix, with 11 of 12 trigger mutants killed.
  The survivor is equivalent.
- The packet's PGlite 0.5.8 replica (PostgreSQL 18.3 compiled to WASM, in-process; nothing hosted): the file changed 10
  catalog keys, identical to the fresh replay; its `$post$` passed in both places; the end state differs in 0 of
  17,123 keys.
- The smoke passed 7 of 7 for 3999:
  - an item added by URL is unchanged;
  - an item from the owner's own post media is accepted;
  - foreign media, and someone else's Memory, are refused (23514);
  - re-parenting within the owner's Memories after the post's soft delete is accepted, and into another user's Memory
    is refused.
- The wave-5 Fable gate judged 3999 SAFE TO APPLY before 7a927022f narrowed the trigger (addendum §A.3). The packet and
  the smoke ran the narrowed form.

**Rollback.** **No rollback file exists.** The recipe is in the header
(`artifacts/api-server/src/migrations/3999_memory_items_source_post.sql:47#Rollback (nothing else depends on these objects):`).
It drops the trigger, the function, both indexes and the column, whose FK goes with it, and deletes the flag row.
- It destroys every source link. The items stay, as plain URL items, and no longer go with their post.
- Like 3997's recipe, it has no refusal, no transaction, no `$post$` and no ledger delete.
- Code after it: the probe answers that storage is absent, and with the flag row gone the route refuses
  `feature_disabled`.
- Locks, measured by this docs lane on PGlite 0.2.17 over stand-ins: ACCESS EXCLUSIVE on `memory_items` and `posts`
  (DROP COLUMN, and the FK's removal).
- On the stand-in fixture it ran to completion. Neither the packet nor any repo test exercised it.
- **Follow-up:** a `db/rollback/` file with the house refusals, a ledger delete and a `$post$`, proven.

## Rollback files for 3996–3999 (2026-10-18)

Three new rollback files, and the first run of 3996's existing one on the chain. None was applied to portava-ci or
production. Everything below was proven on PGlite only (no hosted database). The harness and its logs are in the lane's
scratchpad, not in the repo.

**The files, their locks and their data rule.** Each lock is held until the COMMIT and was measured on both engines.

| File | ACCESS EXCLUSIVE on existing tables (reads blocked) | Data rule |
|---|---|---|
| `db/rollback/2026-10-18-3997-memory-visibility-policies-and-shared-experiences-rollback.sql` | `public.memories` and `auth.users`, so Memory reads and Supabase Auth's reads and writes of a user row wait | Refuses while any of its three tables holds a row |
| `db/rollback/2026-10-18-3998-telegraph-conversation-snapshots-rollback.sql` | `public.messages` and `public.message_threads` | Refuses while `conversation_snapshots` holds a checkpoint. The rows are derived from `messages`; the header gives the one `DELETE` that clears them |
| `db/rollback/2026-10-18-3999-memory-items-source-post-rollback.sql` | `public.memory_items` and `public.posts` | Refuses while any `memory_items.source_post_id` is set. The check reads a 3999 partial index, not the table |
| `db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql` (replaced the 2026-10-17 file) | `layover_events`, `layover_crews`, `layover_crew_members` and `layover_sessions` | Refuses over the flag's audit history and over crew_location_* events; drops its own share and control rows by design, with a NOTICE (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:52#IT DROPS THE ROWS OF ITS OWN TWO TABLES, BY DESIGN`) |

Each also takes ACCESS EXCLUSIVE on the tables it drops (3999 drops none). Each strong lock is inherent to an exact undo: DROP TRIGGER,
DROP INDEX and DROP COLUMN lock their own table, and removing a foreign key's RI triggers locks the referenced table.

The three new files follow the house shape (3901–3906):
- **Refusals.** Each refuses, changing nothing, unless the installed state is exactly the forward file's:
  - a flag is TRUE;
  - a flag has audit history (below);
  - an object is missing, or a same-named function was added;
  - the definition differs: 84 / 31 / 7 canonical rows, compared as the server deparses them with `search_path` pinned
    to `pg_catalog`;
  - an object the file did not make depends on its objects;
  - the data rule above.
- **The undo.** It drops the objects, deletes the flag row and the ledger row, and sends `NOTIFY pgrst`. A `$post$`
  follows the COMMIT.
- **Locks kept short.**
  - Every check runs first, under ACCESS SHARE only.
  - The strong-lock phase is catalog-only, with the hottest table locked last.
  - `lock_timeout = 5s`, the packet's own setting
    (`db/rollback/2026-10-18-3997-memory-visibility-policies-and-shared-experiences-rollback.sql:73#SET LOCAL lock_timeout = '5s';`).
  - A second run takes no strong lock: only ROW SHARE / ROW EXCLUSIVE on `feature_flags` and the ledger.

**The flag audit cascade (a refusal in all three new files).** `feature_flag_audit_log.flag` cascades from
`feature_flags`
(`artifacts/api-server/src/migrations/0118_feature_flag_audit_log.sql:8#REFERENCES feature_flags(flag) ON DELETE CASCADE`).
The admin toggle writes an audit row on every on or off
(`artifacts/api-server/src/migrations/2974_toggle_feature_flag_caller_guard.sql:203#INSERT INTO feature_flag_audit_log(flag`).
So deleting a flag row silently erases who changed it and when. The new files refuse while that history exists
(`db/rollback/2026-10-18-3997-memory-visibility-policies-and-shared-experiences-rollback.sql:128#public.feature_flag_audit_log holds % row(s)`).
111 other rollback files delete a `feature_flags` row without considering it. They were not changed (not this lane).

**Proof.**
- **PGlite 0.2.17 (PostgreSQL 16.4).** A fixture mirrors the replica's shapes, plus 2984's real file. The forward is
  the applier's own statement. Per file, in chain order:
  - forward then rollback equals before: catalog and rows, 293 / 355 / 463 / 495 keys, 0 differences;
  - the `$post$` passes on its own, and a second run changes nothing;
  - the forward re-applies to the same state;
  - the newest-first unwind returns each prior state;
  - 74 of 74 refusals fire with their message and change nothing;
  - each header's own way past its data refusal works.
- **The packet's PGlite 0.5.8 replica (PostgreSQL 18.3).** A copy of `real-full-D` with the 3982 stand-in and seeded
  rows. Each file is applied at its own chain position by the packet's real-run step, then:
  - forward then rollback equals before: 24,997–25,233 keys, 0 differences;
  - a second run changes nothing, the forward re-applies, and the newest-first unwind holds;
  - 74 of 74 refusals fire.
- **The 3906 end state** (3901–3906 on top). Each rollback is the exact inverse of its forward delta: 14 / 40 / 122 /
  75 keys. The ledger rows for 3901–3906 stay.
- The canonical rows are byte-identical on PostgreSQL 16.4 and 18.3. PostgreSQL 17 was not run.

**3996's existing rollback, first run on the chain.**
- Forward then rollback equals before: 0 differences in 24,997 keys. That includes the `layover_events` event_type
  CHECK, restored byte for byte because 2985 left it sorted.
- A second run is a no-op with no strong lock, the forward re-applies, and both of its refusals fire.
- **Defect: unstated data loss.** Its flag delete
  (line 64 of the removed 2026-10-17 file, `DELETE FROM public.feature_flags WHERE flag = 'layover_crew_location_enabled' AND enabled = FALSE;`)
  cascades to the flag's audit history. On the replica, 2 audit rows became 0, with no refusal.
- It also drops a populated grant and control without refusing
  (line 35 of the removed 2026-10-17 file, `DROP TABLE IF EXISTS public.layover_crew_location_grants;`).
  Its header states this loss, and the rows last at most 4 hours.
- **Not fixed here.** A fix is a separate file. `rehearse-pending-apply.ts` runs a rollback only when exactly one file
  matches its number
  (`artifacts/api-server/scripts/local-db/rehearse-pending-apply.ts:588#const rb = available.filter(`), so the
  fix should replace the 2026-10-17 file rather than sit beside it. Fixed by the replacement; see "3996's rollback
  replaced (2026-10-18)".

## 3996's rollback replaced (2026-10-18)

`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql` replaces the 2026-10-17 file, which is deleted in
the same change. It was not applied to portava-ci or production. Everything below was proven on PGlite only.

**Why it replaces the file instead of sitting beside it.** `rehearse-pending-apply.ts` runs a rollback only when
exactly one `db/rollback/` file matches the number
(`artifacts/api-server/scripts/local-db/rehearse-pending-apply.ts:588#const rb = available.filter(`). The new file is
dated the day it was written, the `db/rollback/` convention.

**What the removed file got wrong** (the defect recorded in "Rollback files for 3996–3999" above):
- Its flag delete cascaded to the flag's audit history, with no refusal. On the replica, 2 audit rows became 0.
- It checked no installed state beyond the flag and the event rows.
- It set no `lock_timeout` and sent no `NOTIFY pgrst`.
- Its `$post$` asserted neither the ledger row's removal nor the narrowed vocabulary.

**What the new file does.** It follows the house shape of 3997–3999. It refuses, changing nothing:
- while the flag is TRUE;
- NEW: while `feature_flag_audit_log` holds a row for the flag
  (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:175#public.feature_flag_audit_log holds % row(s)`);
- while `layover_events` holds a `crew_location_*` row. This is checked twice: once before any strong lock, and again
  under the table's lock as the narrowed CHECK's own validation
  (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:402#a crew_location_* row was written to layover_events while this file ran`);
- on a partial state, or when the event_type CHECK is not the validated `layover_events_event_type_check`;
- when any of its 54 canonical rows differs, or when an object 3996 did not make depends on its objects.

Otherwise it does the following:
- drops both tables, the two triggers on the crew tables and the four functions;
- narrows the vocabulary back;
- deletes the flag row and the ledger row;
- sends `NOTIFY pgrst`.

A `$post$` follows the COMMIT. It also asserts the ledger row's removal and the narrowed vocabulary.

**The data decision: shares and controls are dropped by design, and a NOTICE says how many**
(`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:386#dropping % crew location share(s)`). The file
does not refuse over them. Its header gives the reasons:
- Every row is built to be deleted. A share is bounded to 4 hours and to its crew; a control lives for one
  membership. The member leaving, the crew disbanding or expiring, the control going off, the route's purge and the
  owner's stop each delete them, and neither table holds history.
- The file runs only with the flag FALSE, and then nothing reads or writes either table.
- The drop goes the private way: no share means not sharing, and no control means precise sharing is off, 3996's
  default.
- The record that shares happened is the `layover_events` rows. The file refuses over them and never deletes them.

**Locks.** Measured on both engines; the table sets are identical. Each is held until the COMMIT.
- ACCESS EXCLUSIVE on `layover_events`, `layover_crews`, `layover_crew_members` and `layover_sessions`, so reads of
  those four are blocked. Also ACCESS EXCLUSIVE on its own two tables.
- There is one scan: validating the narrowed CHECK over `layover_events`. It runs before the crew tables and
  `layover_sessions` are locked.
- `lock_timeout = 5s`
  (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:104#SET LOCAL lock_timeout = '5s';`).
- A second run locks only `feature_flags` and the ledger.
- The whole file took 51 ms on the replica (172 ms on a cold first run).

**Proof.** The harness is in the lane's scratchpad, not in the repo.
- **PGlite 0.5.8 (PostgreSQL 18.3), the packet's replica.** Each file runs at its chain position through the real-run
  step.
  - Forward then rollback equals before: 0 differences in 24,997 keys.
  - The `$post$` passes on its own, and a second run equals before.
  - The forward re-applies to the same state, and the 3999 → 3996 unwind holds.
  - 41 of 41 refusals fire with their message and change nothing.
- **The same replica, on committed rows.**
  - With 2 audit rows, a share and a control in place, the file refuses, and all of those rows remain.
  - For contrast, the removed file was run over the same state in a rolled-back transaction. It left 0 audit rows.
  - After the audit rows are deleted deliberately, the file drops the share and the control, says so, and equals the
    state before 3996.
- **The 3906 end state.** The rollback's delta is the exact inverse of 3996's forward: 75 keys.
- **PGlite 0.2.17 (PostgreSQL 16.4).**
  - The 54 canonical rows are byte-identical to 18.3.
  - The round trip, the second run, the re-apply and the unwind hold (293 keys).
  - 41 of 41 refusals fire, and the three data paths hold on committed rows.
- PostgreSQL 17 (production) was not run.

**Repointed above.** The passages that described the removed file were edited in place when this section was
committed: the "**Rollback:**" paragraph of 3996's section, the 3996 row of the table in "Rollback files for
3996–3999", and that section's "3996's existing rollback" paragraph now name the 2026-10-18 file or quote the removed
one by line.

**Verified independently (2026-10-18).** A second reviewer re-ran the PostgreSQL 18.3 and 16.4 proofs and 11 cases
of its own, and found one latent defect: the vocabulary rebuild read the CHECK's values with `[a-z_]+`, so a value a
later file added with a digit or capital would have been dropped silently, against this file's own header. Every
value on the chain today matches `[a-z_]+`, so nothing was reachable. Fixed: the rebuild now reads every quoted
literal (`db/rollback/2026-10-18-3996-layover-crew-location-grants-rollback.sql:397#regexp_matches(v_def, '''((?:[^'']|'''')*)'''`),
and the refusal's message no longer blames a concurrent write for a value no literal names. The header's lock list
now names the ROW EXCLUSIVE lock the flag row's DELETE takes on `public.feature_flags`.

3996's own header still names the old path
(`artifacts/api-server/src/migrations/3996_layover_crew_location_grants.sql:81#-- Rollback:`). 3996 is checksummed into
the ledger and the sealed packet, so its header is not edited. The sealed packet's README names the old path too.

## 2026-10-18 — `3846_layover_compass_assistant_flag.sql`, written and NOT applied anywhere (Layover 165 program, lane B1-C)

Seeds `layover_compass_assistant_enabled` FALSE: the §12 Layover Compass assistant (census-layover L100, L102–L113,
L268), under the owner's directive of 2026-10-18. Flag only: no table, column, function or policy.

- **Gap number.** It applies at 3846 on a fresh replay (local-db, beta) and after 3999 on portava-ci and production.
  It is order-independent: it depends on nothing numbered above it, and nothing above it alters `feature_flags`' shape
  or this flag (the file's header records the grep).
- **Seed.** `INSERT … ON CONFLICT DO NOTHING`, FALSE. With the flag OFF, absent or unreadable, POST
  /airport/sessions/:id/compass answers exactly as the certified-only door does today.
- **Rollback:** `db/rollback/2026-10-18-3846-layover-compass-assistant-flag-rollback.sql`. It refuses while the flag
  is TRUE and while `feature_flag_audit_log` holds history for it (0118's cascade would erase that history), then
  deletes the flag row and 3846's ledger row. Proven by the lane on PGlite: forward, rollback, a second rollback and
  a re-apply each leave the expected state, and every refusal fires.
- **Press.** Apply 3846 (portava-ci, then production), then turn the flag ON. The assistant uses the AI integration
  Compass already uses (`AI_INTEGRATIONS_OPENAI_BASE_URL`, `AI_INTEGRATIONS_OPENAI_API_KEY`); without it every
  assisted answer falls back to the certified answer and names the reason.

## 2026-10-18 — `3856_layover_routes_session_budget.sql`, written and NOT applied anywhere (Layover 165 program, lane B1-R1)

The owner approved Google Routes for Layover on 2026-10-18 (decision R5: a layover's routed calls are charged to a
layover-session scope with its own caps). One transaction, additive:
- the flag `layover_routed_corridor_enabled`, seeded FALSE: the kill switch for every layover Routes call;
- `public.routes_api_layover_session_usage` (calls one layover session has taken; cap 36) and
  `public.routes_api_layover_user_daily_usage` (calls one person's layover sessions have taken per UTC day; cap 60):
  RLS on, no policy, no client privilege, service_role SELECT only;
- `public.routes_api_try_spend_layover(...)`, SECURITY DEFINER with a pinned search_path, EXECUTE for service_role
  only. It locks day → session → user (Trips' 3973 takes day → trip → user, so every spender serialises on the day row
  and no lock cycle exists) and increments all three counters or none. The day row is 3971's: one daily ceiling for the
  Cloud bill. It refuses a session that is not the caller's.

- **Gap number.** Applied at 3856 on a fresh replay and after 3999 on portava-ci and production. It depends at CREATE
  time only on auth.users, layover_sessions (0127) and feature_flags (0118). Its one reference to a later file (3971's
  routes_api_daily_usage) is inside the function body and guarded: until that table exists the function answers
  'unavailable' and spends nothing. Nothing above 3856 touches what it creates (the header records the grep).
- **Rollback:** `db/rollback/2026-10-18-3856-layover-routes-session-budget-rollback.sql`, proven by the lane on the
  production-shaped replica (PostgreSQL 18.3): forward, rollback restores catalog and rows, a second rollback changes
  nothing, the forward re-applies, and all seven refusals fire.
- **Press.** Enable the Routes API on the project that owns `GOOGLE_MAPS_API_KEY`; set
  `LAYOVER_ROUTED_CORRIDOR_ENABLED=true`, `ROUTES_API_DAILY_QUOTA` (≤ 500), `ROUTES_API_DAILY_BUDGET_USD` (≤ 10) and
  `ROUTES_API_COST_PER_CALL_USD=0.01`; apply 3971 (if not yet), then 3856, and 2745 so routed rows persist; then turn
  `layover_routed_corridor_enabled` ON.

**Correction to the 3846 entry above (2026-10-18, independent verification).** "With the flag OFF, absent or unreadable,
POST /airport/sessions/:id/compass answers exactly as the certified-only door does today" overstates it. The certified
text is identical and no model is called, but each question makes one more `feature_flags` read, the response body
carries two more fields (`planComparison`, `assistant`), and the question's event row carries three more keys. The
verifier also proved 3846 and its rollback independently on PGlite (forward, idempotent re-apply, rollback, a no-op second
rollback, and every refusal, including the refusal over audit history). The flag must stay FALSE until the assistant's
flag-ON defects found by that verification are fixed (census-compass, "Correction (2026-10-18, independent verification of
the Layover 165 assistant)").

## 2026-10-18 — `3826_trip_kernel_flight_segments.sql`, `3827_layover_sessions_flight_connection.sql`, `3828_layover_sessions_active_snapshot.sql`, written and NOT applied anywhere (Layover 165 program, lane B1-F)

- **3826** adds thirteen nullable flight columns (with ten CHECKs) to `trip_transport_segments` and extends the trip
  kernel: ADD_TRANSPORT_SEGMENT stores the itinerary and stamps a flight `unknown`; RECORD_FLIGHT_STATUS (capability
  `engine`) records a status, binds its source to the actor's role and refuses a stale observation. Seeds
  `trip_flight_segments_enabled` FALSE.
- **3827** links `layover_sessions` to its arrival and departure segments (ON DELETE SET NULL) and adds `state` (the
  seventeen §4.1 values, TEXT + CHECK), `connection_type`, `detected_source` and `expires_at`, with partial indexes for
  the flight fan-out. A BEFORE trigger derives the state on insert and from terminal statuses; a client role writing any
  of these columns is refused 42501. Its `$pre$` refuses without 3826. Seeds `layover_flight_connections_enabled` FALSE.
- **3828** adds `active_snapshot_id` (FK to `layover_certified_computations.snapshot_id`) and `confidence_band`, written
  by one AFTER INSERT trigger on `layover_certified_computations` that moves the pointer only to a higher snapshot
  version. No flag. Needs 2700, 2992 and 3623 first.
- **Gap numbers.** Applied at their numbers on a fresh replay and after 3999 on portava-ci and production. The lane
  replayed the chain both ways: 0 of 24,989 catalog and row keys differ, and the kernel function's md5 is the same. Nothing
  numbered 3829–3999 alters these tables or adds a trigger to them.
- **Rollbacks:** `db/rollback/2026-10-18-3826-trip-kernel-flight-segments-rollback.sql`,
  `db/rollback/2026-10-18-3827-layover-sessions-flight-connection-rollback.sql`,
  `db/rollback/2026-10-18-3828-layover-sessions-active-snapshot-rollback.sql`, in reverse order. 21 of 21 proofs on
  PGlite: each restores catalog and rows exactly, a second run changes nothing, each forward re-applies, and every
  refusal fires (a linked session, a stored state, a pointer, recorded flight facts, a flag that is TRUE or has audit
  history — a flag row is never deleted while its history exists).
- **Press.** 3826, then 3827; 3828 after 2700, 2992 and 3623. Then `trip_flight_segments_enabled` and
  `layover_flight_connections_enabled` ON.

## 2026-10-23 — `3909_post_media_moderation_design_codified.sql`, written and NOT applied anywhere (production's 2098 codified)

**What it is.** Production's post_media moderation design, as a migration. The owner applied it as "2098" through the
Supabase SQL editor in mid-August 2026, and no file ever created it
(`reconciliation-staging/2096-2099_OWNER_ASSERTED_APPLIED.md`). It consists of:

- `post_media_moderation_ledger`
- `post_media_path_is_owned(text, uuid)` and `post_media_path_is_moderated(text, uuid)`
- `post_media_record_moderation_verdict()` with its trigger
- the owner insert/update/delete policies, and `post_media_service_role_all`

They replace 0103's FOR ALL `post_media_owner_write`. Production and the 2026-08-19 baseline carried them. portava-ci,
which replays the chain from 0001, did not.

**The text.** Every definition is the baseline's, byte for byte. Each object's privileges are production's, read
2026-10-23. Restoring the dump under Supabase's default privileges leaves anon and authenticated able to execute all three
functions and write the ledger, which is what the local-db harness carried.

**By starting shape:**

- **Production.** Every object exists and matches, so nothing is created, granted or dropped. Read-only on 2026-10-23,
  every guard in the body evaluated to "skip" and the postconditions held.
- **portava-ci.** Creates the objects, sets production's privileges and drops `post_media_owner_write`. Rehearsed on
  2026-10-23 on portava-ci itself in a transaction that ended in a deliberate error and rolled back. The postconditions held
  and the database is unchanged.
- **The local-db harness.** Only the over-granted privileges narrow. Every oid is unchanged, and a second run changes nothing.

The postconditions fingerprint each object (body, settings, privileges, predicates, comment) against production's values,
and require post_media's policy set to be exactly production's five.

**Not in scope.** post_media's client UPDATE column grants. 2098 revoked them on production. The tree keeps 2158's 12
descriptor columns, which 3365 narrowed but did not remove, and `moderation_status` is not among them. Removing them would
also make 3365's rollback refuse.

**Rollback.** None at the schema level. On production 3909 changes nothing; elsewhere, undoing it would re-open the gap 2098
closed. Deleting its ledger row is the whole rollback.

**Proofs.** `src/test/db/postMediaModerationDesign3909.db.test.ts`, M0–M4:

- **M0, M1:** on the replayed chain the postconditions hold, and re-running the body rewrites no catalog row.
- **M2:** on portava-ci's shape the body creates 2098 and drops 0103's policy.
- **M3:** a rejected key is ledgered and cannot be re-attached.
- **M4:** the helper answers only about the caller's own keys and refuses anon.

`authorization-contract.json` lists the five policies. Until 3909 is applied to portava-ci, `check:authorization-contract`
reports that database's `post_media_owner_write`.

## 2026-10-23 — `3910_reviews_and_compass_memories_2096_2099_codified.sql`, written and NOT applied anywhere (production's 2096 and 2099 codified)

Two more of the owner's August 2026 SQL-editor migrations
(`reconciliation-staging/2096-2099_OWNER_ASSERTED_APPLIED.md`), after 3909 codified 2098.

- **2096:** RLS on `compass_memories`. Production has it on, with no policy and no client privilege (deny-all).
  portava-ci had it off. 2161's REVOKE kept that from being a hole, but one future GRANT would have exposed every user's
  private Compass memories.
- **2099:** "Public reads published public reviews" (state published AND visibility public) replaces 0067's "Public read
  published reviews" (any published review). Under 0067's policy, anon on portava-ci read reviews their authors published
  as `anonymous`. The policy text is the baseline's. 2099's comment stamp is not copied, because it records production's
  pre-state.
- **2097:** a column-limited grant on profiles. It needs nothing: production and portava-ci hold identical profiles column
  grants.

**By starting shape:**

- **Production.** A strict no-op. Read-only on 2026-10-23, every guard evaluated to "skip" and the postconditions held.
- **portava-ci.** Rehearsed on 2026-10-23 in a transaction that ended in a deliberate error and rolled back. RLS was
  enabled, the policies converged and the postconditions held.
- **The local-db harness.** A no-op: no oid or xmin changed across two runs.

**Proofs.** `src/test/db/reviewsCompassMemories3910.db.test.ts`, R0–R3:

- **R0, R1:** the postconditions hold, and re-running the body is a strict no-op.
- **R2:** on portava-ci's shape the body converges.
- **R3:** red before, anon reads the anonymous review under 0067; after, anon reads only the public one and the author
  still reads both.

Mutants seen red: an RLS guard that always fires fails R1, and an off-by-one fingerprint fails R0 and R2.

**Not codified.** production's `profiles_select` also requires `account_status <> 'deleted'`. That predicate is absent from
the baseline and from every migration, with no Supabase history. It was added out of band after 2026-08-19, and whether
deleted accounts' tombstone profiles should be unreadable is an owner decision.

**Rollback.** None at the schema level; deleting the ledger row is the whole rollback.

## 2026-10-23 — `3911_memory_kernel_create_participants_and_canonical_fields.sql`, written and NOT applied anywhere (census drive, Highlights & Memories batch 2)

**What it is.** A `CREATE OR REPLACE` of `public.memory_kernel_execute(jsonb)`. It is 2711's function byte for byte,
plus four writes the routes used to make after the kernel returned, with no event, receipt or outbox row
(census-highlights-memories §CA.4 / §CB):

1. CREATE_MEMORY takes `payload.tagged_user_ids` and inserts each named person as a PENDING `memory_tags` row in the
   creating transaction. The actor is never tagged, an id with no profile is skipped, and a list that is not an array of
   at most 1000 uuids is refused as `MEMORY_COMMAND_MALFORMED` before any write. `memory.created` names the people it
   tagged, as ids only. The key is added to `refs` only on such a create, so every other event's `refs` keeps 2711's shape.
2. CREATE_MEMORY writes `memory_type` (3803) when the write names it, and the INSERT carries
   `place_display_name_at_occurrence` (3804).
3. Every edit's UPDATE writes `memory_type` and `place_display_name_at_occurrence` when the patch names them.
4. ADD_MEDIA's INSERT carries `source_post_id` (3999), so 3999's own-media guard judges the link inside the command.

The signature, SECURITY INVOKER, the pinned `search_path`, the grants (service_role only) and every rejection reason
are unchanged. No table, column, row or flag is touched.

**Order.** 3911 sorts after 2711, 3803 and 3804, which it requires (`$pre$`), and before 3999. ADD_MEDIA names 3999's
column, but PL/pgSQL resolves a column when the statement first runs, not at CREATE, and nothing runs ADD_MEDIA
during a replay. That is why it is deliberately not a precondition. Read-only on 2026-10-23, production and portava-ci
both hold 3803, 3804 and 3999, and both run 2711's kernel (md5 `542cc3a256e7452a5629cc5d87e7a45f`, identical to this
tree's 2711). No other file defines the function.

**Order-independent with the API, both ways.** The API (same PR) sends the new keys and reads back what the kernel
wrote. With the code first, 2711 ignores the keys, and the routes tag and type as before. With 3911 first, the old
routes send no `tagged_user_ids` and tag as before. The `memory_type` and occurrence text they already send are now
written by the kernel, so their read-back reconcile finds nothing to change. They do not send `source_post_id` (this PR
adds that key), so with the old code from-post's follow-up UPDATE still links the post once, as it does today.

**Proofs.** `src/test/db/memoryKernelParticipants.db.test.ts`, P1–P12. The real routers run over HTTP on the replayed
chain, and the bridge logs every statement. For POST /memories, POST /trips/:tripId/memory, PATCH /memories/:id,
POST /me/memory-drafts and from-post, the cases assert two things. First, the tag, type, occurrence text, draft or
source link was written by the event's own transaction (equal `xmin`). Second, the route issued no write of its own to
`memories`, `memory_tags` or `memory_items`. P11 installs this rollback (2711) and shows the routes' compat arms still tag
and type. It then re-applies 3911 and checks the definition's md5 is restored exactly. Mutants seen red:
10 SQL mutants of the function and 11 TypeScript mutants of the routes and bus (census §CB).

**Rollback.** `db/rollback/2026-10-23-3911-memory-kernel-create-participants-rollback.sql` re-creates 2711's definition
verbatim (the md5 above) with its grants, then delete 3911's ledger row. The routes keep their pre-3911 arms, so
nothing breaks.

## 2026-10-14 — `3942_profiles_avatar_url_storage_only.sql` (written as 3827, renumbered 2026-11-04 because main's 3827 is `3827_layover_sessions_flight_connection.sql`), written and NOT applied anywhere (lane PRIV-FIX-3)

| | `portava-ci` (`hwokxgbmezheskbzskfr`) | production (`ajrurzioarfkagpuxfnb`) |
|---|---|---|
| `3942_profiles_avatar_url_storage_only.sql` | **not applied** | **not applied** |

**What it is.** A person's avatar is drawn by every viewer of them, and until this file a signed-in person could
point it at any host: `anon` and `authenticated` hold column UPDATE on `profiles.avatar_url` (the baseline's list,
re-issued by 3740; 2078 took back `role` only) and `profiles_update` admits the owner's row. Every viewer's device
then fetched the URL the person chose — a presence beacon (census-telegraph §97; B58 lane TM-2's adjacent finding).
3942 takes the two barriers 2078 set up for `role`: `REVOKE UPDATE (avatar_url)` from PUBLIC, anon and
authenticated, and `trg_profiles_avatar_url_storage_only` (BEFORE INSERT OR UPDATE, row-level; SECURITY INVOKER,
pinned search_path, no client EXECUTE), which refuses 42501 a value being SET by a caller
`caller_may_write_profile_role()` does not admit unless it is exactly the row owner's own upload reference
`profile-media/avatars/<id>/<file>` (NULL always admitted). The same rule guards the API's door
(`artifacts/api-server/src/lib/avatarStorageRef.ts`, PATCH /api/me/profile). No row is rewritten: a row already
holding an outside URL keeps it through other edits, and the app draws it as nothing.

**What writes the column.** The app: POST /api/me/avatar/upload then PATCH /api/me/profile, on the API's service
client. Admin (clears it) and seed scripts: service role. No client tree writes it through PostgREST
(`src/test/profileAvatarUrlStorageOnly.test.ts` AV-P1; the root tree's uncalled `updateMyProfile` stopped naming it
in the same change).

**Without it.** PATCH /api/me/profile still refuses an outside avatar, but PostgREST accepts one.

**Proof.** `src/test/db/profileAvatarUrlStorageOnly.db.test.ts` (CI local-db job, AV0-AV8): the self-write refused at
the grant, the trigger alone after a table-level re-grant (an outside URL, another person's path, an absolute URL of
one's own object, traversal and a cover refused; the own upload path and NULL land; an unchanged stored value never
trips), INSERT, the service path, the pre-3942 posture open and closed again, thirteen postcondition negative
controls, idempotence, the postcondition alone, and the `$pre$` refusal over a table-level UPDATE. Rehearsed on a
lane-private PGlite replica of `profiles` (baseline table, policies and client column grants, 2078's predicate): 9/9
with 3942, 7/9 red without it (the two that pass need no 3942: the service path and the `$pre$` text).
`src/test/profileAvatarUrlStorageOnly.test.ts` AV-C replays the chain under both starting ACLs (no client UPDATE on
the column; `triggerGuards` finds the trigger) and pins 3942 after every file that grants the column (3740).

**Prefix band.** 3942 is in the B58 telegraph+media band (3825-3839; 3825 TM-1, 3826 TM-5); it must sort after 3740,
which re-grants the baseline's `profiles` column list.

**Rollback:** `db/rollback/2026-10-14-3942-profiles-avatar-url-storage-only-rollback.sql` drops the trigger and its
function and re-grants the column to anon and authenticated. It re-opens the door.

## 2026-11-04 — `3985_definer_client_execute_and_search_path_pins.sql`, written and NOT applied anywhere (portava-ci security advisor)

**What it is.** It changes privileges and function settings only, and closes the portava-ci advisor's findings
where that does not break a policy. It changes no table, column, policy, trigger, row, flag or function body.

- **Withdrawn from PUBLIC, anon and authenticated:** the five trigger functions `add_owner_as_member`,
  `enforce_is_official_privileged`, `enforce_profile_role_privileged`, `enforce_trip_max_members` and
  `handle_new_user`, and `event_is_in_state`. PostgreSQL never lets a client call a trigger function, and a
  firing trigger does not check EXECUTE. `event_is_in_state` is referenced by nothing (ledgered HOLD in
  `SECURITY_DEFINER_ORACLES.json`), so withdrawing it ends the anonymous event-existence oracle.
- **Withdrawn from PUBLIC and anon only:** `can_post_to_trip`, `user_is_event_participant` and
  `is_accepted_trip_member`. Every policy that calls one is TO authenticated, and `is_accepted_trip_member`'s
  callers are SECURITY DEFINER. authenticated is granted EXPLICITLY, so a database where it held EXECUTE only
  through PUBLIC keeps it.
- **service_role** keeps EXECUTE on all nine.
- **`SET search_path = ''`** (2175's form) on the ten functions the advisor flagged:
  `canonical_events_append_only`, `input_normalize_city_key`, `stories_freeze_deleted_at`,
  `trip_presence_freshness`, `trip_reservation_events_append_only`, `trip_reservation_events_no_direct_delete`,
  `trip_snapshot_fold`, `trip_snapshot_fold_all`, `trip_snapshot_replay` and `trip_snapshot_seed`. Each body names
  only pg_catalog built-ins or `public.`-qualified objects.

**Kept, and why.**

- `auth_uid_has_event_role`, `auth_uid_has_event_rsvp`, `auth_uid_is_event_cohost`, `auth_uid_is_event_host`,
  `can_see_post`, `can_see_postcard`, `can_see_trip` and `viewer_is_blocked` are called by policies TO public on
  tables anon reads, so a revoke from either role turns those reads into errors. 2534's postcondition also pins
  both roles on `can_see_trip`, and 2973's pins authenticated on every policy-referenced definer.
- `intel_self_contributor_tokens` and `post_media_path_is_moderated` are already authenticated-only, and their
  policies need it.
- The three PostGIS `st_estimatedextent` overloads are extension members that postgres cannot revoke on.
- **Owner checks.** `viewer_is_blocked` is the advisor's block-status oracle. Moving it out of the exposed schema
  (2182's method) contradicts `docs/architecture/10_Database_Architecture.md` section 7 and needs `can_see_trip`
  re-pinned, so that is an owner decision. authenticated is kept on `is_accepted_trip_member` only because
  2973's postcondition 4 matches policy text by bare word.

**Default privileges.** Unchanged, as 2973 decided. The offline ratchet `src/scripts/lib/definerClientExecuteWithdrawn.ts`,
run by `check:security-definer-oracles` and required by `scripts/run-security-checks.sh`, fails a later migration
that:

- grants one of these back;
- drops or plainly re-creates one without the revoke;
- re-defines a pinned function without `SET search_path`; or
- writes a policy, view or invoker caller for a role that no longer holds EXECUTE.

**Safety at apply time.** The `$pre$` refuses unless the nineteen functions exist with these signatures, none is an
extension member, and the migration role can act as each owner. Nothing a losing role reaches may call a function
withdrawn from it. That is checked by OID through `pg_depend` (policies, views, defaults, constraints) and by text
over SECURITY INVOKER bodies, in every schema. `authz.is_accepted_trip_member(uuid, uuid)` is a different function
and does not trip it. Each pinned function must have no search_path yet, or already `''`.

**The `$post$` stays inside the transaction**, and certify stage 4 re-runs it. It checks:

- the privilege matrix, with PUBLIC read from the ACL;
- that each of the ten pins is `''`;
- that every non-trigger pinned function, called under the pin, answers what its own migration asserted. These are
  3440's three city keys, 2776's four freshness grades, the 2773 seed, a stage fold, fold_all and an empty replay.

**Order.** 3985 is a gap number. No file numbered above it on main, and none in open PRs #814 or #748, names any of the
nineteen functions.

**Proofs.** `src/test/definerClientExecuteWithdrawn3985.test.ts` (registered in `test`).

- **Statically:** it pins every GRANT, REVOKE and ALTER statement and the advisor disposition of all 22 flagged
  signatures. It holds the `$pre$`/`$post$` lists, the ratchet's lists and the rollback equal, and runs the ratchet's
  19 red and 13 green fixtures and the real corpus.
- **On PGlite,** over stubbed definers and the real bodies from 2120, 2773+2787+2799, 2776, 2784, 2998 and 3440:
  - Before the apply, anon reads a draft event through the oracle, and a caller's search_path redirects
    `input_normalize_city_key`.
  - After it, the matrix is exact. anon's reads still work, and its insert is refused by RLS, not by a function
    permission.
  - authenticated's policies pass through the definer chain, the triggers still fire, and the pinned bodies resolve
    and ignore a hostile search_path.
  - A re-apply is a no-op, and the `$post$` stands alone and is load-bearing.
  - Each of nine unsafe starting states is refused with nothing changed.
  - The rollback restores the pre-state.

**Rollback.** `db/rollback/2026-11-04-3985-definer-client-execute-and-search-path-pins-rollback.sql` grants client
EXECUTE back as the replayed chain had it, RESETs the ten search_paths and deletes the ledger row.

## 2026-11-04 — `4001_media_upload_store_codified.sql`, written and NOT applied anywhere (production's chunked-upload store codified)

**What it is.** Production's chunked-upload store, as a migration: `media_upload_sessions`, `media_upload_chunks`,
`commit_media_upload_chunk(uuid, uuid, bigint, integer, text, text)` and three `media_assets` columns (`hls_path`,
`subtitle_paths`, `subtitle_processing_status` with its CHECK). Code outside this repository created them on production
between the 2026-09-22 and 2026-10-24 captures and writes rows through them (3 sessions, 3 assets with `hls_path` set on
2026-10-24); no file in this tree declared them and nothing in this tree reads or writes them. `check:undeclared-production-objects`
(PR #820) carried all nine as owner-pending; on 2026-11-04 the owner chose "codify", and this file strikes them.

**The text.** Every definition is the census note's transcription of production's catalogue
(`docs/architecture/census-media.md`, "Note (2026-10-24, capability refresh, PR #788)"): the columns, checks, keys and
indexes by name, and the function byte for byte. The census records `md5(pg_get_functiondef)` =
`016ffeae860d57898841514512beabb1` for production's copy; the same text applied on PostgreSQL 16 yields the same digest,
and the postcondition requires it. Privileges are production's: RLS on with no policy, table privileges and EXECUTE to
`service_role` only, nothing to `anon`, `authenticated` or PUBLIC. The function is SECURITY DEFINER with `search_path`
pinned; nothing in this tree references it, so `SECURITY_DEFINER_ORACLES.json` carries it as OPERATOR-ONLY.

**By starting shape:**

- **Production.** Every object exists and matches. The function is skipped by its digest guard; every other statement is
  `IF NOT EXISTS` or a privilege already held. Only the postconditions read.
- **portava-ci and the local-db harness.** Neither carries any of it (the 2026-08-19 baseline predates the store), so the
  body creates the two tables, the function and the three columns with production's privileges.

**Shape.** Body inside `BEGIN; … COMMIT;`, postconditions after the COMMIT as read-only DO blocks: the shape
`scripts/src/apply-migrations.ts` applies and `certify:migrations` stage 4 re-runs.

**Rollback.** None at the schema level: on production 4001 changes nothing, and elsewhere undoing it would re-open the gap
between the tree and production. Deleting its ledger row is the whole rollback.

**Proofs.** `src/test/db/undeclaredObjectsCodified4001And4002.db.test.ts`, U0–U3: the postconditions hold on the replayed
chain (U0); re-running the body keeps every oid and the definition fingerprint (U1); on portava-ci's shape, rebuilt in a
rolled-back transaction, the body creates everything and the postconditions then hold (U2); the commit function accepts a
first chunk, answers replay to an identical re-send, invalid past `total_bytes` and invalid to a stranger (U3). Applied
twice on an embedded PostgreSQL 16 (PGlite) before commit, with the digest read back.

## 2026-11-04 — `4002_user_deletion_execution_lease_codified.sql`, written and NOT applied anywhere (production's deletion execution lease codified)

**What it is.** The deletion execution lease on `user_deletion_requests`: `execution_token`, `execution_started_at`,
`execution_lease_expires_at`, the CHECK `user_deletion_requests_execution_claim_check` and the partial index
`user_deletion_requests_execution_lease_idx`. Production has carried them in every capture since 2026-09-07,
`checkSchemaReferences` tolerated the three columns as undeclared-but-live since 2026-09-04, and no row holds an
`execution_token`. The `executing` status the CHECK refers to is declared by 2178. Same owner decision and same census
source as 4001.

**By starting shape:** on production a strict no-op apart from the read-only postcondition; on portava-ci and the harness it
adds the three nullable columns (no default, so no row is rewritten), the CHECK and the index. It changes no row anywhere.

**Shape, rollback, proofs.** As 4001: body inside `BEGIN; … COMMIT;` with the postcondition after the COMMIT; no schema
rollback, the ledger row is the whole rollback; U0–U2 of `undeclaredObjectsCodified4001And4002.db.test.ts` cover it. After
4002, `checkSchemaReferences`' tolerated columns are the six journey-shadow ones only
(`undeclaredProductionObjects.test.ts` pins that the three lease columns are no longer tolerated).

## 2026-11-05 — `4003_journey_shadow_programme_retired.sql`, written and applied to `portava-ci` by hand (a no-op there); NOT applied to production (goes with the next release)

**What it is.** The retirement of the dormant journey-shadow programme from production, on the owner's decision of
2026-11-05 00:29 UTC ("approve all calls on 50 journey shadow objects", delegating the call to the recommendation on
record: retire). The programme is migration 2127 on a branch never merged to main, applied to production anyway
(2976's header establishes the origin; `docs/architecture/census-media.md`, "Note (2026-10-24, capability refresh,
PR #788)", item 3, records every object with its definition digest). Nothing in this tree reads or writes any of it,
and no other artifact in the repository names it. The file drops nine `journey_*` tables, the six columns on
`location_sessions` and `user_location_preferences` with their CHECKs, the 35 functions `check:undeclared-production-objects`
carried plus 2976's `global_journey_shadow_stop_v1` (the one programme function a file here describes), every trigger
that calls a programme function wherever it sits (the purge triggers are on the host tables), and the three
`COMPASS_JOURNEY_*` feature-flag rows that only the programme read (the 2026-11-05 flag census: production-only, read by
no code). The one row of `journey_retention_health` (job-health counters, no user column) is printed as a NOTICE before
the drop so the apply log keeps it.

**What it refuses.** It was written without a production read, so it does not assume the programme is still dormant:
its `$pre$` block raises, and the transaction changes nothing, when any programme table other than
`journey_retention_health` holds a row, any location session carries `journey_purpose = 'journey_observation_v1'`, any
preference row has `journey_observation_enabled` on, a `COMPASS_JOURNEY_*` flag is enabled or is one the file does not
know, a function outside the programme names a programme object in its body, or a view or a foreign key from outside
the programme depends on a programme table or column. Every DROP is without CASCADE for the same reason. A refusal
names what it found; the owner decides, and the file is edited, not forced.

**By starting shape:**

- **Production.** Retires the programme as described. Every statement is `IF EXISTS` or catalogue-driven, so a second
  apply is a no-op.
- **portava-ci and the local-db harness.** None of it exists (the chain never created it; 2976 refuses to create its
  stop from nothing), so the file is a strict no-op apart from the ledger row. Applied to portava-ci by hand on
  2026-11-05 as manual pre-merge certification (ledger row `applied_by = 'manual'`), because the PR run of `live-db.yml`
  only dry-runs the applier and `check:migration-ledger` fails on a file with no row.

**Shape.** Body inside `BEGIN; … COMMIT;` (a `$pre$` premise block, a catalogue-driven trigger drop, one `DROP TABLE`
naming all nine tables so their own foreign keys do not matter, the column drops, the top-level `DROP FUNCTION` of the
stop so `check:security-definer-oracles` sees it leave, a catalogue-driven function drop by identity arguments so an
overload the tree never recorded cannot survive, the flag-row delete), then two read-only postcondition DO blocks
after the COMMIT: nothing of the programme remains, and the host tables and the flag table are intact.

**What it does not touch, and the follow-up it leaves.** `lib/locationPurposes.ts`'s `journey_observation` purpose
and 3753's purpose CHECK on `trip_crew_location_sessions` (an application purpose id, not a column of the programme);
`lib/d6Classifications.ts` and `lib/deletionDispositions.ts`'s `journey_*` rows; and the 50 ratchet entries in
`checkUndeclaredProductionObjects.ts`, now decision `drop`. Those entries, the two registries' rows and the purpose's
table list are struck together on the first production capture taken after the release that applies 4003 (the check
fails on the "gone" direction until the entries go). 2976 stays in the chain unchanged: it is gated on the stop's
presence and no-ops once the stop is gone; its `SECURITY_DEFINER_ORACLES.json` entry (which said "if abandoned, the
function should be DROPPED by a new migration") goes with this file.

**Rollback.** None at the schema level: the programme's DDL is not in this tree (that is why it was on the ratchet), so
the only way back is the census note's transcription, by hand. On portava-ci and the harness there is nothing to undo;
deleting the ledger row is the whole rollback there.

**Proofs.** `src/test/db/journeyShadowProgrammeRetired4003.db.test.ts`, J0–J3: the postconditions hold on the replayed
chain (J0); re-running the body there keeps every host oid and the definition fingerprint (J1); on production's shape,
rebuilt in a rolled-back transaction from the census note's DDL and the capture's column lists (36 functions plus an
unrecorded overload, three triggers, three flags, the health row), the body removes all of it, the host rows survive and
the postconditions hold (J2); each of the nine premises refuses by name and says it changed nothing (J3). Before commit
the same four properties were run on an embedded PostgreSQL 16 (PGlite) in every starting shape: the chain twice, the
rebuilt production shape then a second apply, the `$pre$` block and the postconditions alone on both, and the nine
refusals each leaving the catalogue byte-identical.


## Pending: 4035 Passport Memory source association (November 16)

`4035_passport_memory_source_association.sql` is not recorded as applied to a
hosted target. It adds `passport_memory_sources` (one private FK association per
scrapbook entry, cascade erasure and source index) and the service-only
`passport_memory_source_set` command. Anon/authenticated have no association
access; service reads and the validated command are the only paths. It changes
no existing Memory contents, participants, audiences or source writers.

Local acceptance runs use the designated reusable synthetic fixture and restore
its baseline. Before rollout, verify target identity, migration ledger/checksum
and the latest canonical source schema. Apply through the existing migration
runner once, then verify private access, duplicate retry, stale choice,
revocation and deletion using the intended release.

Rollback: revert the new API/client path and revoke service-role EXECUTE on
`passport_memory_source_set(uuid,uuid,uuid,uuid)`. Retain the private association
rows for recovery; do not drop owner choices or alter canonical Memories.

## 2026-11-16 — 4036 candidate source origin, pending rollout

`4036_memory_candidate_source_origin.sql` extends the existing `memory_kernel_execute(jsonb)` after 3913 and the 3674 source-mode column. The installed CLI generated `20261116152531_memory_candidate_source_origin.sql`; it was moved to the canonical numeric path, with no duplicate CLI migration left to apply.

A suggested create must name its owner's confirmed episode and reserved candidate key. Source-origin corrections require the explicit owner-confirmed evidence link or original candidate receipt. An exclusive candidate-row lock precedes the receipt read. The canonical kernel remains the only durable Memory command writer, with its original invoker security, events, outbox and receipt. The new read-only readiness function is service-role-only and checks the current kernel before the application claims a candidate.

The migration also corrects nonterminal `USER_CREATED` Memories with explicit owner-confirmed candidate links, through `UPDATE_MEMORY` commands and stable origin-correction receipt keys. It preserves `LEGACY_IMPORTED` and unrelated records. A refused or conflicting reconciliation aborts the migration; it does not silently skip an inconsistent history. Before application, verify target identity/history and inspect the exact eligible source links/counts. Do not apply it through both migration workflows.

Nine actual PostgreSQL tests cover upgrade/replay, resulting origin, transaction identity, two independent sessions, current ownership, pre-upgrade refusal, old-link repair, preserved histories and grants.341 existing regressions pass; a negative control fails when persistence is removed. No production schema/data/flag was changed by this work.

Rollback: stop candidate confirmations and drain in-flight commands before restoring the pre-application kernel definition and previous application release. The readiness probe then returns false or may have its service grant revoked. Retain corrected origin metadata, events and receipts; do not erase confirmed history or relabel it to the old wrong default.

## Pending: 4426 promotion of reports stored under a weekly contributor id (December 26)

`4426_intel_promotion_contributor_consent.sql` is applied nowhere. It replaces the body of
`system_promote_admissible_intel_claims(timestamptz)` (2174) and nothing else: no table, column, grant or row changes.
2174 looks for consent by account id, and since 3002 `intel_observations.actor_id` never holds one, so nothing was
promoted. The new body recognises the account id and the token of every live epoch, and passes over observations without
a place, which `intel_claims.subject_id` cannot hold. **Needs** 2172, 2174 and 3002 (the precondition refuses otherwise,
and also refuses a body that is not 2174's).

`intel_claim_projection_crowd` is on in production, so the first pass runs within five minutes of the apply. Count what
it takes, and apply, with [the owner's note](qualification/intel-promotion-consent/apply-4426.md).

**Rollback.** `db/rollback/2026-12-26-4426-intel-promotion-contributor-consent-rollback.sql` puts 2174's body back.

**Proofs.** `src/test/intelPromotionContributorConsent.pglite.test.ts` runs 2174, 3002, 3310, 4426 and the rollback on
PGlite and reads `intel_claims`: with 2174's body nobody's report is promoted; with 4426 those of consenting people are,
under this week's and last week's id, and nobody else's. It also takes each condition out and shows what goes wrong.
## Pending: 4428 to 4434 the steps of the Roam rollout window (December 27)

Applied nowhere. They end what was approved or handed over under the rules before 4343, 4363 and 4391, once, and let a
paired Trail stop go on after a withdrawal. 4428, 4430, 4432 and 4434 change rows and refuse unless Roam is paused. 4429, 4430,
4431 and 4434 replace function bodies, each checked by its digest. 4430 adds `roam_approval_restarts`, one row per restarted
review, which no API role can read.

- **4428** ends unsent reviews that a closed request should have ended (4330 missed two kinds), and tells who had approved them.
- **4429** lets a paired stop be sent again after a guest withdrew and everyone approved again.
- **4430** makes everyone on an unsent request approve again and tells them.
- **4431** leaves the uncovered amount out of the dispatch digest, so a host can approve the first of two paired stops.
- **4432** ends the unsent handovers that are left.
- **4433** ends a Buddy coordinator's reservation that cannot be completed any more. Its only row change is on reservations
  whose coordinator has no permission now. It needs no pause.
- **4434** lets a queued handover run out after 15 minutes and ends it when the coordinator or the hosts change. It adds
  `enqueued_at` and `unsent_reason` to `roam_core_jobs` and closes the jobs that are queued when it is installed. Handing over again after the 15 minutes is a new handover, also before a worker closed the old one.

**Needs** 4343, 4363, 4369 and 4391, and this order: 4430 and 4432 refuse without 4429 where a paired stop is affected,
4432 refuses without 4430, and 4434 without 4391 and 4429. The window, the 30 seconds the workers need, the manual ledger rows and what each refusal
means are in [the run document](qualification/roam/apply-4428-4432.md).

**Rollback.** `db/rollback/2026-12-27-44NN-*-rollback.sql`, newest first, after those of 4471, 4441 and 4440 and before those of
4391, 4369, 4363, 4343, 4333 and 4330, which refuse otherwise. The run document has the whole list. What was ended stays ended. 4430 keeps its table on purpose: it is the mark that the
approvals were ended once.

**Proofs.** `roamRetirementReconciliation`, `trailPairedReapproval`, `trailRetiredReplacement`, `roamApprovalRestart`,
`trailTwoStopAdmission`, `bookingBuddyReleaseRehearsal`, `bookingRoamExpiryRehearsal`, `bookingRecoveryRollbackProposal`,
`rollbackOrderGuards` and, for the whole window at once, `roamRolloutWindow` in `src/test/db`.

## Pending: 4440 a traveler leaves a trip (December 27)

`4440_trip_leave.sql` is applied nowhere. It adds `trip_apply_departure(uuid,uuid,timestamptz)` (service role only) and
the kernel command `LEAVE_TRIP`, teaches the snapshot fold `trip.participant_left`, and makes `trail_fare_over(uuid)` ask
for an accepted place. No table, column or row changes. **There is no other switch:** once the file and its ledger row
are there, `GET /api/trips/:tripId/leave` answers `canLeave: true` and the app shows "Leave trip".

**Needs** 4328, 4329, 4343, 4395 and 4399 (its precondition names what is missing), and a server that asks for the
accepted status (commit `1d72c0f8c` or later) running before it.

**Rollback.** `db/rollback/2026-12-27-4440-trip-leave-rollback.sql`, after those of 4471 and 4441, without which it refuses,
after that of 4486, for which it does not ask, and before those of 4395, 4343, 4329 and 4328, which refuse while 4440 is installed. It also refuses while somebody who
left has an unfinished Trail payment, and takes no person's row away. An older server needs
`2026-12-27-4440-return-to-previous-server.sql` as well;
`2026-12-27-4440-rows-back-after-previous-server.sql` undoes that step.

**Proofs.** `src/test/db/tripLeave.db.test.ts` takes the file off in a throwaway clone, shows that the kernel refuses to
leave, installs it, and covers the second install, the rollback, its refusals and the return. `rollbackOrderGuards` holds
the order. `src/test/db/tripLeave.http.db.test.ts` goes the whole way over the routes with two accounts: leave, decline the
return, accept it, and no message from the absence anywhere, with the kernel and the history protection on or off.

## Pending: 4441 the notice of a departure survives a restart (December 27)

`4441_trip_departure_notices.sql` is applied nowhere. It adds the table `trip_departure_notices` (no client and no service
role reads it), a trigger on `trip_members` that stores a request for the organizer's notice together with the departure,
and two service-role functions that claim and finish it. **Needs** 4440.

**The switch** is the server setting `TRIP_DEPARTURE_NOTICE_WORKER=1`, off by default. Without it the server tells the
organizer as before and nobody takes the rows: one stays per departure, without a name or a text, until the setting is on
or the membership goes. A row older than 23 hours is dropped, not told. Earlier departures are not taken in.

**Rollback.** `db/rollback/2026-12-27-4441-trip-departure-notices-rollback.sql`, before that of 4440. It refuses while a
notice is outstanding; its header says how to drain.

**Proofs.** `src/test/db/tripLeave.db.test.ts` (claim, lease, return, drain, refusals, install, rollback and reinstall),
`src/test/tripDepartureNotices.test.ts` (the worker) and `rollbackOrderGuards` (order, receipt).
## Pending: 4442 the chat of somebody who came back while history protection was off (December 27)

`4442_trip_return_chat_recovery.sql` is applied nowhere. 4329 opens a returned traveler's trip chat only while
`telegraph_history_bound_enabled` is on. 4442 adds one trigger on `feature_flags`: turning that flag on also opens the
chats of those who returned while it was off, from that moment on. **Needs** 4329. It turns nothing on. Turning the flag on
is three steps, which the head of the file lists.

**Rollback.** `db/rollback/2026-12-27-4442-trip-return-chat-recovery-rollback.sql`, before that of 4329. Opened chats stay
open.

**The 4329 rollback** now refuses while 4440 or 4442 is installed, while a returned traveler has no row in the trip chat,
and while one still waits for it. After 4329 was away and is installed again, a script repairs the rows made meanwhile. If
only the newer server ran, that is `db/rollback/2026-12-16-4329-trip-chat-departure-resume.sql`. If a server from before 4326
ran, it is `db/rollback/2026-12-29-4329-chat-starts-after-previous-server.sql` and never the other one, which would also hide
what others wrote after the traveler came back. Such a server also needs a script before it starts:
[the whole way back](qualification/trip-invitations/README.md).

**Proofs.** `src/test/db/tripReturnChatRecovery.db.test.ts` and `src/test/db/tripChatReturnFloor.db.test.ts`, each with a
control on the schema from before; `rollbackOrderGuards` (order, receipt, planner).
## Pending: 4443 the chat of somebody who was removed and invited back (December 27)

`4443_trip_removed_chat_return.sql` is applied nowhere. Owner decision of 22 December 2026 (D17-2): a traveler the host
removed and later invited back gets the trip chat again and sees only messages from the new acceptance on. A chat the
person left themself stays closed. **Needs** 4329; independent of 4442.

**Turn `telegraph_history_bound_enabled` on with it.** While that flag is off, the chat waits. Somebody who was removed
before they ever had a chat row waits then too; before this file the next chat sync would have added them, with the
messages of their absence. Turning the flag on opens the chats that waited, from that moment on.

**It also gives co-hosts and viewers a seat in the chat.** The guard of 4329 gives one only to the organizer and to
members. 4443 changes that one condition: every accepted role of somebody on the trip. A co-host or viewer who holds only
the record of an ended trip gets the chat while the trip is over; for a member nothing changes. Over means what it means
to the server (`tripHasEnded`): completed, archived or cancelled, or the last day is past in the trip's own time zone, UTC
without one. Nobody is added by the file itself, and a closed chat stays closed. Until 4443 is installed the server goes
on without the people the guard refuses: the chat opens for the others, and an open seat stays open. 4442 accepts either guard.

**Rollback.** `db/rollback/2026-12-27-4443-trip-removed-chat-return-rollback.sql`, before that of 4329, which refuses
while 4443 is installed or while somebody it would open still waits. The stricter limit on direct reads stays. The guard
of 4329 comes back; seats that are open stay open.

**Order of the rollbacks around returning to a trip:** 4486, 4474, 4473, 4471, 4441 and 4440; 4442 and 4443 in either order;
4329 and 4427 in either order; 4328 last. The 4328 rollback refuses while 4329 is installed. [Rehearsed with an older server](qualification/trip-invitations/README.md).

**Proofs.** `src/test/db/tripRemovedChatReturn.db.test.ts`, with a control on the schema from before, and
`rollbackOrderGuards` (order, receipt, planner).

## Pending: 4450 an end time for every Safe Return location share (December 27)

`4450_safe_return_share_end_time.sql` is applied nowhere. It adds the check `safe_return_live_shares_active_has_end`: an
open share has an end time. It creates no function and changes no privilege. **Needs** 0167.

Every version of the server writes an end time, so there should be no open share without one. If there is, 4450 stops it
as its owner's own stop would: `stopped`, with the time of the stop. The end time stays empty, the row stays, and an
event says `no_end_time`. The other ways were to write an end that nobody agreed to, to leave the row open and refuse it
only when it is read, or to delete it. Stopping ends the exposure soonest and keeps the history. Count them first:

```sql
SELECT count(*) FROM public.safe_return_live_shares WHERE status = 'active' AND expires_at IS NULL;
```

Server and database can go in either order. The server that comes with 4450 refuses a share without an end by itself.

**Rollback.** `db/rollback/2026-12-27-4450-safe-return-share-end-time-rollback.sql` takes the check off, at any time. The
shares that were stopped stay stopped.

**Proofs.** `src/test/db/safeReturnShareEndTime.db.test.ts`.

## Pending: 4451 and 4452 one active share per contact, and a receipt for its start (December 27)

`4451_safe_return_one_share_per_contact.sql` and `4452_safe_return_share_receipt.sql` are applied nowhere. 4451 adds the
trigger `start_safe_return_share` on `safe_return_live_shares`: under the lock of the session it checks the session and
the contact again and ends an earlier share to the same contact, with an event. It changes no stored share: doubles from
before end within four hours, or with the next share. 4452 adds the command `safe_return_start_live_share(...)` for
`service_role` and the index `sre_live_share_start_request`. A start and its receipt are stored together, and the same
request is answered with the same share. **Needs** 0167 for 4451, and 4451 for 4452.

Server and database can go in either order. The server reads the ledger, and offers receipts to the phone only with
exactly 4452. The phone has no switch of its own. An older phone starts a share as before, and 4451 replaces for it too.

**Rollback.** First `db/rollback/2026-12-27-4452-safe-return-share-receipt-rollback.sql`, then
`db/rollback/2026-12-27-4451-safe-return-one-share-per-contact-rollback.sql`, which refuses while 4452 is there. Shares
and events stay.

**Proofs.** `src/test/db/safeReturnShareReplacement.db.test.ts`; the order in `src/test/db/rollbackOrderGuards.db.test.ts`.

## Pending: 4453 and 4454 a chat suggestion used once, and only while it may be used (December 27)

`4453_telegraph_card_once_in_a_plan.sql` and `4454_telegraph_card_once_in_a_poll.sql` are applied nowhere. 4453 adds the
unique index `trip_plan_items_telegraph_card_once`, one active plan item per card in any trip, and a check on
`trip_plan_items`. 4454 adds the same check for a poll on `messages`; it looks only at a message whose id was made from a
card, and at no other. Both read the card, the traveler's switch, the seat in the chat, and the trip or circle again in
the insert, and refuse with `42501` and 'This suggestion is no longer available'. An entry that stands stays when its card
expires or its maker's account goes. **Needs** 2420 for 4453. The two do not need each other.

4453 stops, and changes nothing, if a card is already in two plans. Look first; those plans belong to travelers:

```sql
SELECT count(*) FROM (SELECT FROM public.trip_plan_items WHERE source_type = 'telegraph' AND source_id IS NOT NULL
  AND removed_at IS NULL GROUP BY source_id HAVING count(*) > 1) cards;
```

It holds the writes of plans while it builds the index: use a quiet window. Server and database can go in either order;
an older server answers a refusal with a failed save. A poll takes its conversation for itself, as the numbering of
messages (2810) does right after: two polls at the same moment go one after the other. Both checks lock the trip or the
place on it before the seat in its chat, as a removal from the trip does.

**Rollback.** `db/rollback/2026-12-27-4453-telegraph-card-once-in-a-plan-rollback.sql` and
`db/rollback/2026-12-27-4454-telegraph-card-once-in-a-poll-rollback.sql`, in any order. No plan and no message changes.

**Proofs.** `src/test/db/telegraphCardOnce.db.test.ts`, and the answers of the routes in
`src/test/telegraphChatOutageHonesty.test.ts`.

## Pending: 4455 release of an interrupted account deletion (December 27)

`4455_release_interrupted_account_deletion.sql` is applied nowhere. An administrator can give back the claim of a
deletion whose worker never reported back, 15 minutes after the attempt began. It erases nothing, is stored in
`moderation_actions`, and a new attempt still needs the reviewed claim. The receipt gets `earlier_counts_unknown`, set
where an attempt ran before counts were recorded; no number is made up. **It turns nothing on:** permanent deletion has
its own setting of the server, which this neither reads nor changes.

**Needs** 4040, 4043, 4370, 4376 and 4378. Server and database can go in either order: the server offers the release only
where the ledger has exactly this file.

**Rollback.** `db/rollback/2026-12-27-4455-release-interrupted-account-deletion-rollback.sql`. It refuses while a receipt
carries the marker, because that would be lost. Released requests stay as they are.

**Proofs.** `src/test/db/accountDeletionRelease.db.test.ts`; how it is used is in
`docs/qualification/account-deletion-recovery/README.md`.

## Pending: 4460 departure after a lost bank dispute (December 27)

`4460_trail_departure_after_lost_dispute.sql` is applied nowhere. Owner decision of 27 December 2026: a traveler whose
payment is lost in a bank dispute may still go on the trip. The file replaces one condition in the body of
`trail_departure_facts` (4305) and nothing else: no table, column, grant or row changes. A Buddy payment that is
`reversed` counts as paid for the departure when at least one dispute was lost, every dispute is closed, none is held for
a contradiction, everything was captured and nothing was refunded. An open dispute still stops it. The fare part of the
same decision is server code and needs no migration. The debt, the chargeback entries, refunds and holds stay.

**Needs** 4305 and 4344. It refuses any other body. A second install changes nothing.

**Order.** The server asks for the receipt of 4460 before it reads the departure facts (`v2MigrationContracts.ts`), so
4460 goes in before that server version, and that version comes off before the rollback. Otherwise no Trail
can depart.

**Rollback.** `db/rollback/2026-12-27-4460-trail-departure-after-lost-dispute-rollback.sql` puts 4305's body back.

**Proofs.** `src/test/db/trailDepartureLostDispute.db.test.ts` and `src/test/db/trailPaidInterruptions.db.test.ts` (I9).

## Pending: 4461 assigning people to local communities (December 27)

`4461_event_community_assignment.sql` is applied nowhere. Owner decision of 27 December 2026: only administrators assign
people to local communities for event signals. It adds the table `event_menu_community_assignments` (who assigned whom to
which community, whether their actions count, the reason, when), the function `assign_event_menu_community`, which is the
only way in and asks the database whether the one who assigns is an active administrator, and it takes INSERT and UPDATE on
`event_menu_evidence_actors` away from `service_role`. Rows that are there stay as they are. **Needs** 4263 and 4341.

`POST /admin/event-signals/community-assignments` calls it, and answers 503 until it is installed. No screen in the app
does. Not decided yet, and not guessed anywhere: which communities exist, and who belongs to one.

**Rollback.** `db/rollback/2026-12-27-4461-event-community-assignment-rollback.sql` gives the direct writes back. It
refuses while an assignment is on record, and says how to stop assigning without losing the record.

**Proofs.** `src/test/db/eventCommunityAssignment.db.test.ts` and `src/test/adminEventCommunities.test.ts`.

## Pending: 4462 the server's layover return reminders (December 27)

`4462_layover_server_return_reminders.sql` is applied nowhere. It adds one column,
`notification_devices.layover_return_reminders_capable` (boolean, may be NULL, no default), and one switch,
`layover_server_return_reminders_enabled`, off. No row, grant or policy changes. **Needs** 0062 and `feature_flags`.

The column is what an app reports about itself. Without it the server cannot tell an app that takes its own alert back
from an older one, whose user would be warned twice every time.

**Order.** Apply the file; release the server; release the app; switch on when enough phones have registered with it.
Any other order is safe: a server without the file registers phones as before and sends nothing. With the switch on, a
phone that reported nothing gets no timed push and warns by itself, as today.

**Rollback.** Switch off first, then `db/rollback/2026-12-27-4462-layover-server-return-reminders-rollback.sql`. It
refuses while the switch is on, and removes the column and the switch. What phones reported is lost; they report it again
when they register.

**Proofs.** `src/test/layoverReturnReminders.test.ts` holds the rules of the sender, and
`src/test/db/layoverReturnReminders.db.test.ts` runs the apply, the sender with two servers at once, a restart, and the
rollback on PostgreSQL. No push was sent to a phone.

## Held: 4466 shared map tiles for the place backup (December 28)

Not on the approved list, and since January 2 not in the chain: [the file and its rollback](qualification/migration-crosswalk-dec18/held/README.md).

`4466_discovery_osm_catalog.sql` adds the table `discovery_osm_catalog` and the function `store_discovery_osm_tiles(jsonb)`.
They keep small pieces of the public OpenStreetMap data that the Supabase function `discovery-photon` has read, so that the
next search in the same neighbourhood need not read the map again. At most 4,096 pieces are kept, none longer than 14 days.
There is no person, search or position in it. Only the server's role may read or write.

**On a database that already has both objects.** The file has no `IF NOT EXISTS`, so it stops at the first statement with
"already exists" and changes nothing. A release that meets such a database without a receipt decides first how the receipt
gets there. The file itself stays as it is.

**Needs** nothing. **Rows.** None changes.

**Order.** In any order with the server and the function. The server never touches the table. Without it the function reads
the public map for each search, which takes longer, and keeps nothing.

**Rollback.** `2026-12-28-4466-discovery-osm-catalog-rollback.sql` takes both objects and the receipt away, also
where there is no receipt. It refuses when the function is not the text of 4466 any more.

**Proofs.** `src/test/discoveryOsmCatalog.pglite.test.ts`: roles, replacement, limits, a second run, the rollback, and the
function without the table. `src/test/discoveryPlaceBackup.test.ts`: what the pages of Discovery do with the places.

## Pending: 4467 to 4472 together (December 28)

Each file has its own section below. This holds for all of them.

**Receipt.** None of these files writes its own row in `schema_migration_ledger`. `db:apply-migrations` writes it. Whoever
runs a file by hand adds the row: the file name, the SHA-256 of the file and `applied_by` `'manual'`. The server compares
that row. While the row of 4469 is missing or holds another checksum, it refuses every decision about a friend request, and
for 4467 every raised or answered change, also when the file itself was applied. Nothing asks for the row of 4472 while the
server runs, and 4468, 4470 and 4471 are not registered: no call waits for them.

**Locks.** Each file gives up after three seconds of waiting for a lock. Nothing of it has changed then, and it can be
started again. A quiet moment is best:

| File | While it runs |
|---|---|
| 4467 | raising and answering a change of a booking waits |
| 4468 | everything that reads or writes bookings waits |
| 4469 | blocking somebody, reporting somebody for a serious reason, friend requests, the start or end of a friendship and declining an invitation to a trip or a circle wait |
| 4470 | changes of proposed meetup times and of trip members wait; a second run also stops reads of `trip_members` |
| 4471 | locks no table |
| 4472 | everything that reads or writes Buddy reviews waits |

**Before Rent a Buddy is opened** (`rent_buddy_enabled` on), check by hand that 4467 and 4472 are applied and that no older
server runs any more. The switch does not check this, and nothing reports that 4472 is missing.

## Pending: 4472 one release rule for Buddy reviews (December 28)

`4472_rab_review_one_release_rule.sql` is applied nowhere. A database may carry an earlier design of the Buddy reviews
beside 4210 and 4310: the trigger `rb_set_review_deadline`, anonymous reviews and a rating kept by triggers. No file here
makes those. The two designs contradict each other: the review of a disputed or unconfirmed booking was offered and then
refused, a second review published the first before both were approved, one approved anonymous review stopped the worker
for every booking, and the stars were counted in two ways. **Needs** 4210, 4310 and 4380.

The file removes the trigger, whose other duties `rab_bind_review` already does, lets both counts of the stars use one
rule, and keeps anonymous reviews private. The worker no longer waits for a review that somebody is deciding about. Where
the earlier design is not, only the functions change and one index is added. Two faults of 4310 go everywhere: a review that
came out could drop from the stars when an earlier decision ended later, and the worker never found an approved review with
an open objection from before the policy.

Two answers change on every database as well. A verified session that is disputed while it runs has no end on record,
because the two people may still be together, so neither could review it, also not after the dispute was resolved as
completed. The service now counts as proven until the dispute was opened, as it does for a booking in a plan (4406), and the
seven days begin there. The booking itself gets no end: payouts, earnings and the safety features read that. A dispute that
is resolved for the traveler cancels the booking, and a cancelled booking still has no review. And an administrator who held
a review a second time, after the first hold was decided, was told that it was held. That is a conflict (409) now. One
administrator holds a review once; another one can hold it again, or it can be rejected.

**Rows.** A deadline that the trigger had set goes back to the one of the policy, earlier or later. A review that came out
too early is withheld until it is due. It stays out when the decisions and holds on record show that both reviews were
cleared at one moment. Where the last decision on record is not the present state of a review, the record proves nothing
and the review waits; a decision that was never recorded and is hidden by a later one cannot be seen. Without the earlier
design no row changes. A trust credit that was already given stays, and is not given twice. A review from before 4210 keeps
its deadline.

**Order.** Apply the file, then release the server. The older server is safe with the new functions. The new server without
the file still meets the refusals on a database with the earlier design.

**Guard.** It refuses a function, trigger or view that is not the text it was written for, and an earlier design that is
only partly there. It can run again.

**Rollback.** `db/rollback/2026-12-28-4472-rab-review-one-release-rule-rollback.sql`. On a database with the earlier design
it refuses while a review policy is on record, because the trigger would publish reviews early again: repair forward there.
It locks the policies before it looks, so one that is being stored at that moment counts. It also refuses when a function or
the view is not the text of 4472 any more. Afterwards a trigger (`rab_policy_waits_for_4472`) refuses to approve a policy
there until 4472 is applied again. A session that was disputed while it ran cannot be reviewed in between; reviews that were
written stay. Corrected deadlines and stars stay.

**Proofs.** `src/test/db/rabReviewOneReleaseRule.db.test.ts` runs the real routes and the worker on the database as
migrated, on one with the earlier design before the file, where each fault has to show, and on that one afterwards.

## Pending: 4467 one answer to a change of a Buddy booking (December 28)

Keep the recorded `4467_rab_one_change_decision.sql` unchanged. The local pricing update follows in 4492. The server read a pending change request, changed the booking and then
wrote the answer. Two answers at once were both taken, a failure in between left new terms with an open request, and a
request past its deadline could still be accepted and stood in the way of a new one. **Needs** 3894, 4222 and 4372.

`rab_decide_booking_change` changes the booking and records the answer in one transaction, or does neither. It locks the
profile, the booking and the request, checks who answers, the state of the booking, the value the request was raised on,
blocked days and the certified time of a layover, and looks at the blocked days and the clock of the database again after
its last wait. The line of the history is written in the same transaction, so a reply that gets lost on its way to the
server takes nothing with it. The server then reads the request to see how it was answered. `rab_raise_booking_change`
files a request under the same lock, one open request for each booking and field, which a unique index holds as well. A
waiting booking that closes while the request waits to be filed takes none. An open request about a value that the booking
does not have any more, or for one that it cannot have, can only be refused, so a new one closes it.
`rab_suggest_booking_changes` follows the same rules: a newer suggestion replaces an open one for the same field, whoever
made that one.

All three refuse new terms that the booking cannot have, by the clock of the database: a day that is over everywhere
(midnight at UTC-12, as in 4372), 24:00 and what is rounded up to it, a package that this Buddy does not offer, and another
package than the one that was bought with the booking (4222). Raising and suggesting write their line of the history in the
same transaction too. When their reply is lost, the server looks for an open request that was not there before, and tells
the other person once if the change is there.

**Rows.** Open requests past their deadline become `expired`. Of several open ones for one field the newest stays open.

**Order.** The combined server checks both the 4467 and 4492 receipts before raising or answering a change.
A missing or mismatched receipt returns 503. An older server beside the file works and still has the faults, and writes the line of a suggestion a second time, so
keep Rent a Buddy closed until no older server runs any more.

**Guard.** Never replay 4467 over 4492. Undo 4492 first.

**Rollback.** `db/rollback/2026-12-28-4467-rab-one-change-decision-rollback.sql`. Close Rent a Buddy first
(`rent_buddy_enabled` off): the new server then refuses to raise or answer a change, and an older one has the faults again.
Answers that were given stay. It refuses when one of its five functions is not the text of 4467 any more. The rollback of
4372 refuses while 4467 is installed.

**Proofs.** `src/test/db/rabOneChangeDecision.db.test.ts` runs the real routes on PostgreSQL: answers at the same moment in
both orders, a cancellation or a failure in the middle, retries, a lost reply, and the time before, at and after the
deadline, also while an answer waits for a lock or the Buddy blocks the day meanwhile.

## Pending: 4468 a Buddy's exact appointments in a repeated hour (December 28)

`4468_rab_exact_slots_only.sql` is applied nowhere. A database may carry an earlier rule, `rb_accepted_slot_overlap`, beside
the three of 4202. It compares local clock times, so when the clocks go back it refused the second of two appointments that
follow each other, and one at the same clock time in another time zone. **Needs** 4200 and 4202 with their own definitions.

The file retires that rule and adds `rab_local_booking_no_overlap`. It compares the local clock as before, and lets two
bookings stand only when both come from a reviewed quote and their instants do not overlap. The three rules of 4202 stay as
they are: legacy bookings, a legacy one beside an exact one, days without a start time, setup and turnaround.

**Rows.** None changes.

**Order.** In any order with the server.

**Guard.** It refuses when one of the three rules, or what they rest on, is not there with the definition this file knows:
that includes the triggers `rab_apply_quote_guard` and `rab_lock_active_schedule` and the text of their functions. It also
refuses when an active quoted booking has a local time that is not that of its instant, and when active bookings already
break the new rule. The terms of a quote cannot be changed afterwards, so leave the earlier rule until such a booking is
over or was ended in the app, and run the file again then. It locks the table of bookings while it works and gives up after
three seconds. It can run again.

**Rollback.** `db/rollback/2026-12-28-4468-rab-exact-slots-only-rollback.sql`. It puts the earlier rule back where there was
one. It refuses while two active bookings are apart in time and share clock times. Keep 4468 then; no booking is cancelled
for a rollback.

**Proofs.** `src/test/db/rabRepeatedHourSlots.db.test.ts` books both occurrences of the repeated hour, neighbours, overlaps,
setup and turnaround, legacy and mixed bookings and simultaneous confirmations on PostgreSQL, on the database as migrated
and on one with the earlier rule before and after the file.

## Pending: 4469 one decision between two people about a friend request (December 28)

`4469_friend_request_decisions.sql` is applied nowhere. The server wrote a request and the friendship in separate steps.
Two taps stored two requests that nobody could answer, an accept that stopped halfway could not be repeated, a request
stayed accepted after the friendship had ended, a block that came in between left two people friends across it, and two
people who asked each other at once waited for each other. A decline also replaced the 90 days of a report by one day.
**Needs** the tables of requests, friendships, blocks and pauses.

`friend_request_decide` asks, accepts, declines and withdraws under one lock for the pair, and stores the request and the
friendship together. Triggers carry a block and the end of a friendship to the other tables, and refuse a friendship while a
block stands, whoever writes it. The end of a friendship also closes an older request of the other person that was refused
or withdrawn, so that asking again is a new question for both. A unique index allows one request in each direction.

`interaction_pause_kept`, a trigger on `user_interaction_cooldowns`, keeps the later end when a pause that is in force would
be replaced by a shorter one, whoever writes it and for every kind of pause. To end a pause on purpose, delete its row or set
an end that is not in the future.

**Rows.** Friendships and requests across a block go. A friendship stored in the wrong order is turned round, and a double
one merged with the earlier date. Repeated requests are merged. An open request beside a friendship becomes accepted. An
accepted one without a friendship becomes cancelled, because nobody may be made the friend of somebody who left them; that
person can ask again. An older closed request of the other person is over with it. A notice tells the counts. Nobody becomes
a friend by this file.

**Order.** Apply the file, release the server, and when no older server runs any more **apply the file once more**: until
then the older one can leave an accepted request without a friendship and a request across a block.

`db:apply-migrations` cannot do that second run. It skips a file that has its receipt, and refuses it when it is named with
`--apply-unproven`. Run the file itself, and leave its receipt as it is, because without it the new server refuses every
decision:

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f artifacts/api-server/src/migrations/4469_friend_request_decisions.sql
```

People use the app during this run. When it ends with `deadlock detected` or `canceling statement due to lock timeout`, it
has changed nothing, because the file is one transaction. Run it again, until it ends with `COMMIT`.

After that all four numbers must be 0:

```sql
SELECT (SELECT count(*) FROM user_friendships f JOIN blocks b ON (f.user_a,f.user_b) IN ((b.blocker_id,b.blocked_id),(b.blocked_id,b.blocker_id))),
  (SELECT count(*) FROM friend_requests r JOIN blocks b ON (r.requester_id,r.recipient_id) IN ((b.blocker_id,b.blocked_id),(b.blocked_id,b.blocker_id))),
  (SELECT count(*) FROM friend_requests r WHERE status='accepted' AND NOT EXISTS (SELECT FROM user_friendships f
     WHERE f.user_a=least(r.requester_id,r.recipient_id) AND f.user_b=greatest(r.requester_id,r.recipient_id))),
  (SELECT count(*) FROM user_friendships WHERE user_a>user_b);
```

The new server without the file stores nothing and answers an error to every request, accept, decline and withdrawal.

**Rollback.** `db/rollback/2026-12-28-4469-friend-request-decisions-rollback.sql`, after those of 4479 and 4475, without which it
refuses, and after the older server is back. Rows that were merged or removed do not return.

**Proofs.** `src/test/db/friendRequestDecisions.db.test.ts` runs the real routes on PostgreSQL: taps and answers at the same
moment, blocks in between, rows in every state, an older server beside the file, a second run and the rollback.

## Pending: 4470 meetup times, trip invite links, event share links and approved guests (December 28)

`4470_meetup_confirm_and_invite_link.sql` is applied nowhere. A meetup that was cancelled while its time was being confirmed
came back, and two confirmations at once marked two times. Somebody could still join a trip by a link that had been revoked
or had run out a moment before. Uses of an event share link at the same time counted as one. A guest who left an event or its
queue while an approval was under way was put back. **Needs** the text of
`claim_invite_link_slot_for_user` that the earlier files leave.

`confirm_meetup_time` does the confirmation in one step after it has locked the meetup, and an index allows one confirmed
time for each meetup. Claiming a place looks at the end of the link again under its lock, and a trigger on `trip_members`
refuses a link that ends after the claim. `count_event_share_link_use` counts in one statement. `seat_approved_guest` locks
the event, looks whether the guest has left, answered otherwise or been removed since the approval, and stores the seat with
its entry in the activity log. `queue_approved_guest` does the same for the queue of a full event. `leave_event` ends the place
or the wait in the queue and records it in one step, under the same lock; before, an approval between the two saw neither. The
two approvals ask `approved_place_ended`, and only the server may run the four. Leaving the queue has its own word in the
activity log, `left_waitlist`.

**Rows.** A meetup with several confirmed times keeps the one it starts at, otherwise the newest; the others are proposals
again, with their votes. Nothing else changes.

**Order.** Apply the file, then release the server. The new server works without it, with three gaps. While the Trip Kernel is
off, a link that ends at the last moment of a join still lets that person in. Two confirmations of a meetup at the same moment
can still mark two times. A guest who joins and leaves, or is seated and leaves, or leaves the queue, while an approval is under
way can be put back; a stored "can't go" stays. An older server works on beside the file, but of two confirmations at the same moment one is
answered with a database error (500), and asking again works.

**Rollback.** `db/rollback/2026-12-28-4470-meetup-confirm-and-invite-link-rollback.sql`.

**Proofs.** `src/test/db/lateAnswersMigrations.db.test.ts` holds the database rules, a second run and the rollback.
`src/test/db/lateAnswers.http.db.test.ts` runs the real routes with and without 4470 and 4471.

## Pending: 4471 a trip proposal ends at its time (December 28)

`4471_trip_proposal_expiry.sql` is applied nowhere. `trip_kernel_execute` never read `trip_proposals.expires_at`: a proposal
whose time was over took votes and could still change the plan. **Needs** 4440.

Two passages are added to the function. A vote and an acceptance after the time are refused with
`TRIP_PROPOSAL_NOT_PENDING` and the state `expired`, by the clock after the row is locked. Rejecting stays possible. The
stored state stays `pending`; the server shows such a proposal as expired. No row changes.

**Order.** In any order with the server, which knows the refusal already.

**Rollback.** `db/rollback/2026-12-28-4471-trip-proposal-expiry-rollback.sql` restores the function as 4440 left it. Those of
4474 and 4473 come first, in this order: this one knows only its own text and refuses while either changes the function. The
rollback of 4440 refuses while 4471 is installed, so this one comes before it; run it before that of 4441 as well. Those of 4417
and 4421 change other passages of the function and may run before or after it. It refuses when the function has any other
change. Afterwards install 4417 and 4421 again before 4471.

**Proofs.** The same two suites as 4470.

## 4475 memory, highlight and story decisions

The [approved file list](qualification/migration-crosswalk-dec18/dec28-through-4475.csv) includes this migration. The release hold remains in place. Only local disposable databases were used for this rehearsal.

The memory kernel checks the current tag as it writes. Removal takes precedence over an older approval. The tag route maps that refusal to a conflict. An absent tag still follows the missing-tag response. The same migration serializes repeated memory and highlight commands, protects story links, merges repeated photos conservatively, honors blocks and refreshes the two readiness checks. It adds a service-only writer for one memory per trip and owner.

The [reversal](../db/rollback/2026-12-28-4475-memory-highlight-story-decisions-rollback.sql) restores the earlier functions, including their old approval behavior. It checks each replaced passage and the readiness definitions. It cannot repair an earlier incorrect tag decision. Review any existing affected records separately.

## Local integration of 4491 and 4492 (December 29)

Both numbers are provisional. The December 28 release list is unchanged. Production and beta remain on hold.

- `4491_rab_confirmed_tax.sql` allows a confirmed booking to be paid after the reservation window.
  The service amount must match the approved price. The payment and refund totals include tax.
  The separate 4436 proposal has its own matching charge guard and stays outside this migration sequence.
  `db/rollback/2026-12-29-4491-rab-confirmed-tax-rollback.sql` restores the earlier payment and departure guards.
- `4492_rab_booking_change_amounts.sql` follows 3931 and the recorded 4467. A newly accepted price updates
  the amount due in the app or in cash. A price already paid or being paid stays fixed. The migration leaves
  prior bookings and open requests alone. Reapplying the same definitions is safe. A partial update stops.
  Close price changes before using `db/rollback/2026-12-29-4492-rab-booking-change-amounts-rollback.sql`.
  It restores both original functions, retains 4467's receipt and leaves accepted changes in place.

## Local integration notes for trip, membership and location changes (December 29)

The [local rehearsal](qualification/migration-crosswalk-dec18/dec29-local-4501.md) covers 4486–4488, 4490 and 4497–4501 in addition to the 151 approved files. The following notes describe compatibility for a later authorized run. Neither manual execution nor new receipts are authorized. The installed version of 4485 retains its existing digest.

Each file has its own section below. Neither 4489 nor 4491 is one of these nine additions.
`4491_rab_confirmed_tax.sql` already appears in both the earlier 151 files and the approved 160 files.

**Receipt.** None of these files writes its own row in `schema_migration_ledger`. `db:apply-migrations` writes it. Whoever
runs a file by hand adds the row: the file name, the SHA-256 of the file and `applied_by` `'manual'`. No call of the server
waits for one of these files, so none of them is registered for the check of the receipts.

**Order.** Apply in filename order, and before the server that knows them. That server works without each of them, with the
fault that the section names. The earlier server works on beside each of them. Where it answers differently, the section says
so. 4479 is run once more when no older server runs any more.

**Locks.** Each file gives up after three seconds of waiting for a lock. Nothing of it has changed then, and it can be
started again. A quiet moment is best, and for 4480 it is needed:

| File | While it runs |
|---|---|
| 4473, 4486 | changes of trip members wait; a second run also stops reads of `trip_members` |
| 4474, 4475, 4484, 4485, 4487, 4488, 4490 | locks no table |
| 4476 | everything that reads or writes chats waits |
| 4477 | everything that reads or writes the Safe Return links of layovers waits |
| 4478 | locks no table; changes of the crews that it closes wait |
| 4479 | blocks, follows, "Locate friends" sessions, meeting points and restrictions cannot be changed; reading goes on |
| 4480 | everything that reads or writes trip plans waits while the index is built, and so do answers to meetup invitations |
| 4481 | changes of Shared Moment members and contributions wait; a second run also stops reads of them |
| 4482 | everything that reads or writes city restrictions waits, and so do bookings, which ask them |
| 4483 | everything that reads or writes tips waits |
| 4501 | everything that reads or writes the saved location waits |

**Rollback.** For a complete fresh replay see the [reconciled order](qualification/migration-crosswalk-dec18/README.md#what-stops-a-rollback-on-a-database-in-use). Use the recorded installation order for an incremental upgrade.

## Pending: 4473 a place on a trip is decided under the lock of the trip (December 28)

`4473_trip_places_under_the_lock.sql` decides about a place on a trip under the lock of the trip. Before it, the server
read the trip and the person and sent the command afterwards. Somebody could get a place or an invitation on a trip that
was cancelled, completed or archived in between, or across a block between the organizer and that person. Removing
somebody who had just left deleted the record of it, and with it the rule that they come back only by a new invitation.
And giving a place back after an upheld appeal was refused on a trip whose state is `upcoming`. **Needs** the trip
kernel, `trip_kernel_execute`.

Two passages of the kernel change. A place or an invitation on a trip that has ended is refused with
`TRIP_LIFECYCLE_ENDED`, and one across a block with `TRIP_AUTH_NOT_INVITED`, which does not say that there is a block.
Removing somebody who has just left is answered with `TRIP_PARTICIPANT_CHANGED`. Cancelling an invitation works as
before. An appeal gives the place back on an `upcoming` trip too. On a trip that is over by its dates while a live state
is still stored, the server can now ask for the record of the trip alone. A completed, archived or cancelled trip gave
back only its record before as well. While `trip_kernel_enabled` is off, the trigger `trip_members_place_guard` asks the
first two questions for a new row, and `trip_legacy_role_change` gives a role under the lock of the trip.

**Rows.** None changes. A place that somebody has on an ended trip stays.

**Order.** Apply the file after 4471, then release the server. An older server works on beside it: it reports the
refused place and the refused removal as something that was not saved, and gives a role without the kernel as before.
After an appeal on a trip that is over by its dates while a live state is stored, it still gives the whole place back.

**Guard.** Each of the two places in the kernel must be there exactly once. What other files changed elsewhere in the
function is left alone. It can run again.

**Rollback.** `db/rollback/2026-12-28-4473-trip-places-under-the-lock-rollback.sql`, after that of 4474 and before that
of 4471. It takes the trigger, `trip_legacy_role_change` and the two passages away and leaves the rest of the kernel.
The server may run on, with the faults from above. After an appeal on a trip that is over by its dates while `planning`
or `active` is stored, it then gives the whole place back again. It refuses when a part is not the text of 4473 any
more. No row changes, and a place that was given back in the meantime stays.

**Proofs.** `src/test/db/tripPlaceDecisions.db.test.ts` runs the real routes with and without 4473, with the kernel on and
off, and covers the second run and the rollback.

## Pending: 4474 an older proposal does not change a plan that is over (December 28)

`4474_trip_proposal_finished_plan.sql` protects a plan that is over, and a newer choice of people, from an older
request. Before it, accepting an older proposal cancelled a plan that was done, and nobody could put that right. It also
moved a plan that was cancelled, and the answer said that it was moved. And a request that names the people a plan is
shared with, arriving a second time after its author had chosen others, put the first ones back. **Needs** the trip
kernel and 3727.

Accepting now reads the status once the plan is locked. For a plan that is done or skipped, and for a move also one that is
cancelled, it is refused with `TRIP_PLAN_INVALID_TRANSITION`. The proposal stays pending and can be rejected. A proposal to
cancel a plan that is cancelled already is accepted, and the plan stays as it is. `trip_plan_item_audience_decided` saves the
people of a request as of the moment at which that request changed the plan. It leaves a newer choice as it is, and saves
nothing when one of the people has left or joined since. It notes `settled` on the requests that are done with, in the
receipt or, without the kernel, in the activity log.

**Rows.** None changes. A plan that was cancelled by mistake before stays cancelled, because nothing tells it from the
others.

**Order.** Apply the file after 4473, then release the server. An older server works on beside it: it knows the refusal
already and ignores the note. The new server without the file looks before it saves the people and leaves its note
afterwards.

**Rollback.** `db/rollback/2026-12-28-4474-trip-proposal-finished-plan-rollback.sql`, before those of 4473 and 4471. It
takes the two passages and the function away. The server may run on, with the faults from above. The people who are
stored stay, and so does the note `settled`: without it a late request could let somebody in again once 4474 is back. It
refuses when one of the two passages is missing or was changed since, or when the function is not the text of 4474 any
more. Where neither the passages nor the function are there, it only takes away a receipt that was left behind.

**Proofs.** `src/test/db/tripDecisions.db.test.ts` applies it twice, takes it back to the exact text and applies it again,
also beside a change that somebody else made in the kernel.

## Pending: 4475 Memories, Highlights and stories decide once (December 28)

`4475_memory_highlight_story_decisions.sql` repairs eight faults, each between two requests or at a state that a
function did not know:

- A Memory that its owner had deleted could not be made again by the same button.
- Two devices could make two Memories of one trip.
- An approval on its way brought back somebody who had been taken out of a Memory.
- The same tap twice at once failed for Highlights and for the graph of Memories.
- A story that was taken down while it was being saved became a Highlight.
- Two Memories with the same photo of a post could not be merged.
- An import stopped for good at a Memory whose place had been corrected.
- An approval to be named in a Memory went through although a block had overtaken it.

**Needs** the Memory kernel that 4096 leaves. For a block it takes the lock for a pair of 4469, so it comes after that file.

The file replaces passages in six functions and nothing else in them, and adds `insert_trip_memory_once` for a server
that writes without the kernel. A Memory that its owner deleted is made anew by the same tap, but not one that Portava
had suggested. The second Memory of a trip is answered with `MEMORY_TRIP_MEMORY_EXISTS`, the late approval with
`MEMORY_TAG_NOT_FOUND`, and a story that is gone or was saved in between with `HIGHLIGHT_STORY_CHANGED`. The kernel
looks for a second Memory only when the server sends `one_per_trip`, and holds the story only when it sends
`source_story_id`. Without the kernel, `insert_trip_memory_once` answers `created` false for the second Memory. The
second of two taps waits for the first. A photo that two merged Memories share is kept once, as private as its strictest
copy. The import passes over the corrected place. `memory_item_source_ready` knows the Memory kernel by its fingerprint,
and `postcard_canonical_lifecycle_ready` knows that check. The file renews both.

**Rows.** None changes. Two Memories of one trip that exist already stay. An import that had stopped goes on at its next
step.

**Order.** Apply the file, then release the server. An older server works on beside it. It sends neither of the two
fields and does not call `insert_trip_memory_once`, so it can still make a second Memory of a trip and a Highlight of a
story that was taken down. The new one works without the file, with the faults above.

**Guard.** Each passage must be there exactly once. It refuses a text that it does not know, and it can run again.

**Rollback.** `db/rollback/2026-12-28-4475-memory-highlight-story-decisions-rollback.sql`, after that of 4481 and before
that of 4469, which refuses while 4475 is installed. The script does not ask for 4481. It puts the earlier text back in
the place of the passages of 4475, takes `insert_trip_memory_once` away, renews the two fingerprints and leaves what
another file changed in the same functions. The server may run on, with the faults from above. It refuses when a passage
is not the text of 4475 any more, or when one of the four checks that know the Memory kernel would not be ready
afterwards. No row changes.

**Proofs.** `src/test/db/memoryHighlightStoryDecisions.db.test.ts` runs with and without the file and with the kernel on and
off, and covers a second run, the rollback and a function that neither script knows.

## Pending: 4476 chat requests that are sent again, and the host of a group (December 28)

`4476_telegraph_repeats_and_group_host.sql` lets a chat request that is sent again count once, gives a group a new host
when its last one leaves, and notices when another step of a meeting came in between. Before it, a forward that was sent
again after a lost answer arrived twice, and a new group was made twice. A forwarded photo was refused in a group when
one of several other members had a block with the sender. A group whose last host left had none for ever, and with "only
hosts can post" nobody could write any more. Of two steps of a meeting stored at once, one was lost while both people
were told that it worked. **Needs** the unique key `messages_idempotency_uniq` of 2810 and the forward functions as the
earlier files leave them.

`telegraph_forward_once` keeps the id of the request and answers `forwarded`, `replay` or `conflict`. Whether something may
be forwarded is still decided by `telegraph_record_forward`. A forwarded photo or video keeps the id as well. A block stops
it only when there is one other member, or when the block is with the person whose message it is. `telegraph_form_group`
stores the group, its members and what they bring in one step, and `message_threads.formation_request_id` makes one group of
one request. `telegraph_add_coordination_step` answers `changed` when another step came in between.

When the last active host of a group leaves, is removed or their account is deleted, the member who is there longest becomes
host. A working account that is not muted comes first, and one that is restricted without an end last. The step waits for a
taken row at most half a second. When that is in vain, the group stays without a host, as before.

**Rows.** A group that has members but no active host gets one by the same rule, and the count is told. Nothing else changes.

**Order.** Apply the file, then release the server. An older server works on beside it, and the new one works without it as
before.

**Guard.** It refuses a function that is not a text it knows. It can run again.

**Rollback.** `db/rollback/2026-12-28-4476-telegraph-repeats-and-group-host-rollback.sql`. The server may run on, with the
faults from above. Hosts who were named stay hosts, and forwarded messages keep the id of their request. The column
`formation_request_id` goes, so a request for a group from before, sent once more, makes a second one. It refuses when a
function is not the text of 4476 any more.

**Proofs.** `src/test/db/telegraphDecisions.db.test.ts` runs the real routes with and without the file.
`src/test/db/telegraphDecisionsMigration.db.test.ts` holds the file itself, a second run and the rollback.

## Pending: 4477 one decision about a layover when two requests meet (December 28)

`4477_layover_decisions.sql` decides about a layover in one place. Before it, starting a layover again after a lost
reply made a second one. An idea that was tapped twice was in the plan twice, and a stop could come back after the
traveler had turned back to the airport. A delay that was reported before a cancellation and stored after it made the
cancelled flight a late one again. And a layover could have one Safe Return timer ever, so a second trip into the city
had none. **Needs** 2992 and 3893.

`layover_session_start` gives back the traveler's own live layover when everything they typed is the same.
`layover_plan_stop_write` adds or changes a stop while it holds the layover, and says when the idea is in the plan
already, the plan is full or the layover has ended. On the way back it takes no new stop outside the airport and moves
none there; one inside the airport can still be added. Whoever was back at the airport and reports leaving it again can
add stops outside as before. `layover_disruption_record` stores a report only on the last one that the server has seen.
`layover_safe_return_links` is keyed by the timer now, so a layover can have several, one after the other, and never two
open ones. Only `layover_safe_return_link_next` adds a further one.

**Rows.** None changes. Ideas that are in a plan twice stay there.

**Order.** Apply the file first, then release the server. An older server works on beside it and gets no second timer. Once
the new server has made second timers, an older one cannot read a layover that has one until it is over. The new server
without the file looks and writes in separate steps, as before.

**Guard.** It refuses a function, a key or an index that it does not know. It can run again.

**Rollback.** `db/rollback/2026-12-28-4477-layover-decisions-rollback.sql`. **It refuses while a layover has more than one
Safe Return timer on record**, because the earlier key has room for one. The older links say when a return was started, and
that exists nowhere else. To remove them is the owner's decision and not a step of the rollback. This shows them:

```sql
SELECT layover_session_id,count(*) FROM public.layover_safe_return_links GROUP BY 1 HAVING count(*)>1;
```

It also refuses when a function is not the text of 4477 any more. No row changes. The server may run on, with the faults from
above.

**Proofs.** `src/test/db/layoverDecisions.db.test.ts` runs with and without the file, and covers a second run, the rollback
and its refusal.

## Pending: 4478 one decision about who is in a layover crew (December 28)

`4478_layover_crew_decisions.sql` decides in one place who is in a layover crew. Before it, two travelers who took the
last place at once both got it. A double tap made two crews, and one traveler could be in two. Whoever joined while the
owner closed the crew was told that they were in. So was whoever joined again after leaving, and their row stayed marked
as left. **Needs** the tables of layovers, crews and blocks.

`layover_crew_create` and `layover_crew_join` decide under one lock for the traveler and then hold the crew. They answer
`ok`, `layover_over`, `already_in_a_crew`, `crew_unavailable`, `city_mismatch` or `crew_full`. `crew_unavailable` is also the
answer when a block stands in the way, so nobody learns of one. Somebody whose layover has ended or whose flight has left
takes no place.

**Rows.** An open crew whose owner has left it, or whose owner's layover is over, is closed, and the count is told. Its
members are left as they are.

**Order.** Apply the file, then release the server. An older server works on beside it. The new one works without it, with
the first three faults when two requests meet.

**Rollback.** `db/rollback/2026-12-28-4478-layover-crew-decisions-rollback.sql` takes the two functions away. The server may
run on, with those faults. The crews that were closed stay closed. It refuses when a function is not the text of 4478 any
more.

**Proofs.** `src/test/db/layoverCrewDecisions.db.test.ts` runs with and without the file, and covers the file itself.

## Pending: 4479 follows, "Locate friends", meeting points and restrictions (December 28)

`4479_circle_follow_trust_decisions.sql` lets the database decide when two requests meet. Before it, a follow could be
stored across a block that was being placed, a group could get two open "Locate friends" sessions or two active meeting
points, and the same restriction could be active twice. A check-in without an end was shown long after its trip.
**Needs** 4469, whose lock for a pair every block takes.

A follow is not stored across a block, in either direction, and the refusal does not name the reason. A group has one open
session; the server joins the first when a second one starts. `circle_meeting_point_decide` sets, changes or removes the one
meeting point, and of two at once the one that was asked last stands. Two indexes hold one active meeting point for each
group, and one active restriction for the same person, type, reason and end. Restrictions that name an event or have no
reason are left out.

**Rows.** Follows across a block go. Of several active meeting points the newest stays and the others are switched off.
Of several equal restrictions the oldest stays and the others are lifted, so nobody becomes free by it. A presence
without an end gets one from its trip (the end of the day after the last day, in UTC) or from its event (two hours after
its end). A trip or event without an end gives none, and a call for help gets none when that time has passed. Open
sessions stay; they end by themselves within twelve hours. A notice tells the counts.

**Order.** Apply the file, release the server, and when no older server runs any more **apply the file once more**: until
then the older one still stores check-ins without an end. As with 4469, `db:apply-migrations` skips a file that has its
receipt, so run the file itself and leave the receipt as it is:

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f artifacts/api-server/src/migrations/4479_circle_follow_trust_decisions.sql
```

An older server works on beside the file. It gets an error for the second session or meeting point of two at once, for
the same restriction again and for a follow that meets a block, and the first one stands. The new server without the
file looks once more after it has stored a follow, a session or a new meeting point. For a restriction it looks only
before it writes, so the same one twice at once is still stored twice.

**Rollback.** `db/rollback/2026-12-28-4479-circle-follow-trust-decisions-rollback.sql`, before that of 4469, which refuses
while 4479 is installed. The functions, triggers and indexes go, and the server may run on, with the faults of two requests
at the same moment. What changed in the rows stays: the follows are gone, the restrictions lifted, the meeting points
switched off, and a presence keeps its end. It refuses when a function is not the text of 4479 any more.

**Proofs.** `src/test/db/circleTrustDecisions.db.test.ts` runs with and without the file, and covers the rows, a second run,
unknown texts and the rollback.

## Pending: 4480 answers to a cancelled meetup, and private plan items (December 28)

`4480_event_and_meetup_decisions.sql` holds a meetup while a guest answers, and lets each member have their own private
item in a plan. Before it, a guest could be told that they are going to a meetup that was cancelled at that moment. And
when a member had an event, a meetup, a place or a hidden gem in the plan of a trip for themselves alone, nobody else
could add the same one: every attempt ended in an error. **Needs** the tables of the meetups and the index
`trip_plan_items_source_uniq` in a form that it knows.

The trigger `meetup_invites_open_meetup` locks the meetup and refuses "going" and "maybe" with `P4480` when it is cancelled.
"Can't go" stays possible. For the four sources the index now counts for each maker. `trip_plan_items_shared_source_once`
still refuses what the whole trip sees already, with the code and the index name of before. It looks at new items only:
whoever shows a private item to the trip later keeps it, and the plan can then list the same thing twice.

**Rows.** None changes.

**Order.** Run it in a quiet window, because plans wait while the index is built. Then release the server. An older server
works on beside the file and answers `P4480` as an answer that could not be saved. The new server without the file looks
before it writes. A meetup that is cancelled after that look still keeps the guest, and the earlier index still refuses the
second member.

**Guard.** It refuses a function or an index that it does not know. It can run again.

**Rollback.** `db/rollback/2026-12-28-4480-event-and-meetup-decisions-rollback.sql`. The server may run on. A guest can
again be told that they are going to a meetup that is being cancelled. Where the earlier index comes back, a private
item again keeps everybody else from adding the same thing. When two members have added the same thing meanwhile, the
earlier index cannot be built. Nobody's item is removed for that: the index of 4480 stays, and a warning says how many
there are. Nothing then keeps what the whole trip sees from being added twice at the same moment. It refuses when a
function is not the text of 4480 any more. 4480 can be applied again in either case. **Undo 4500 first.** 4500 changes the
index and the trigger of 4480, not its functions, so this script does not notice it and would take a part of 4500 away.

**Proofs.** `src/test/db/eventMeetupDecisions.db.test.ts` runs with and without the file, and covers the file itself.

## Pending: 4481 archived Shared Moments and the photos of posts (December 28)

`4481_moments_and_photo_sources.sql` lets the database hold three decisions about Shared Moments and photos. Before it,
an archived Shared Moment still took people and contributions when it was archived between the look of the server and
its write. Archiving a post took its photos away for good, from its author too. A reported photo could not be taken down
once its owner had closed the account. And an abandoned upload whose cleaned copy was never stored kept its original
file, with the place it was taken at. **Needs** the functions and the check `postcard_canonical_lifecycle_ready` as the
earlier files leave them.

A trigger on the members and the contributions of a Shared Moment locks the Moment and refuses with `shared_moment_closed`.
Saying no, leaving, taking something back and the owner's yes to an earlier contribution stay possible. Photos are withdrawn
only when the post is deleted or its draft was discarded. The moderation status of a photo can be lowered, never raised,
while its owner's account is not active. An abandoned upload that never got past its first step is cleaned up once it is old
enough. The file renews the fingerprints in `postcard_canonical_lifecycle_ready`.

**Rows.** None changes. Photos that were withdrawn by archiving before stay withdrawn, because nothing tells them from photos
that their owner deleted.

**Order.** Apply the file after 4475, then release the server. An older server works on beside it: what comes too late for an
archived Moment fails there and is not stored.

**Rollback.** `db/rollback/2026-12-28-4481-moments-and-photo-sources-rollback.sql`, before that of 4475. Its five conditions
and their fingerprints are turned back, and what a later file changed elsewhere in these functions stays. The server may run
on, with the faults from above. A photo that was cleaned up is gone. Photos of posts that were archived meanwhile keep their
record; until 4481 is back such a photo can be taken down only while the post and the account are active, or together with
the whole post. It refuses when a function has not the part of 4481 any more.

**Proofs.** `src/test/db/momentsGemsMediaDecisions.db.test.ts` runs with and without the file, and covers the file itself.

## Pending: 4482 a restriction for a whole city exists once (December 28)

`4482_city_restriction_identity.sql` lets a restriction for a whole city exist once. The unique key of
`rent_buddy_city_restrictions` was the city and the category. A restriction for a whole city has no category, and two
rows without one did not count as the same. Saving it a second time added a row. The booking gate then found two where
it expects one, took that as unreadable and refused every booking in the city. 2304 repaired the same fault in the
launch controls. **Needs** the key as the earlier files leave it.

The new key `rent_buddy_city_restrictions_key_nnd` counts two rows without a category as the same.

**Rows.** Of several rows for the same city and category the newest stays, and of rows from the same moment the one with more
restrictions. **The older ones are deleted**, and the count is told.

**Order.** In any order with the server, which changes an existing row itself and reads the same one out of several. Only two
first saves at the same moment need the key. An older server works on beside it.

**Rollback.** `db/rollback/2026-12-28-4482-city-restriction-identity-rollback.sql` puts the earlier key back. The server may
run on. Two administrators who save the first restriction of a whole city at the same moment leave two rows again. The
deleted rows do not return. It refuses only when 4482 is not installed.

**Proofs.** `src/test/db/rentBuddyAdminDecisions.db.test.ts` runs with and without 4482 and 4485.

## Pending: 4483 a tip that is sent twice is one tip (December 28)

`4483_rab_tip_once.sql` adds a tip once, however often it is sent. `rb_accumulate_booking_tip` (2330) adds every amount
to the tip of a booking. A tip that was sent again after a lost reply was added twice. **Needs** 2330.

`rb_accumulate_booking_tip_once` takes an operation as well, a word that the app makes up for one tip and sends again with
it. It adds the amount with the function of 2330 and keeps the word and the amount in `rent_buddy_tips.applied_operations`,
in one transaction. It answers `added`, `already`, or `other_tip` when the word belongs to another amount; the last two write
nothing.

**Rows.** Every tip gets an empty list. No amount changes.

**Order.** Apply the file, then release the server. An older server works on with the function of 2330, and the new one uses
that where 4483 is missing.

**Rollback.** `db/rollback/2026-12-28-4483-rab-tip-once-rollback.sql` takes the function and the column away. Tips and totals
stay. The server may run on, and a tip that is sent twice is added twice again. The list is lost: a tip from before is not
recognised after 4483 is applied again. It refuses when the function is not the text of 4483 any more.

**Proofs.** `src/test/db/buddyBookingDecisions.db.test.ts`.

## Pending: 4484 a choice that is stored late does not undo a newer one (December 28)

`4484_newer_choice_stands.sql` stores a choice in one step, so that a late one does not undo what was decided after it.
Before it, the server stored five kinds of choices in several steps, and a late one could undo a newer one: "Stop
sharing" of a Passport at an event, the push address of a phone that two accounts use, who may see a profile, the stamp
showcase, and an answer about a claim that had been replaced. **Needs** the tables that it writes.

- `create_event_passport_share` and `stop_event_passport_share` make and end a share in one step. A share that was being made
  while it was stopped is not stored.
- `settle_push_token` leaves the address of a phone to the newest registration.
- `copy_profile_visibility` writes the two copies from the stored setting and not from the request.
- `replace_stamp_showcase` replaces the selection as a whole, and answers `changed` when a newer one is stored.
- `answer_intel_claim` stores the answer while it holds the claim, and answers `claim_over` when the claim was replaced.

**Rows.** None changes. A mixed showcase is put right by the next save, and wrong copies when the person chooses again.

**Order.** Apply the file, then release the server. An older server works on beside it and does not call these functions. The
new one without them stores in separate steps, as before.

**Rollback.** `db/rollback/2026-12-28-4484-newer-choice-stands-rollback.sql` takes the functions away. The server may run on,
with the faults from above. Rows stay as they are. It refuses when a function is not the text of 4484 any more.

**Proofs.** `src/test/db/passportProfileDecisions.db.test.ts` runs with and without the file, and applies it twice, takes it
back and applies it again.

## Pending: 4485 the decision about a Buddy application is stored in one step (December 29)

`4485_rab_application_decision.sql` stores the decision about a Buddy application in one step. Before it, the server
wrote the decision, the public page and the record of the decision one after the other. When a later one failed, an
approval stayed without its page or without its record. **Needs** the applications, the pages and the records with the
columns and unique keys that it checks.

`rab_decide_application` is called twice for a press that writes something. The first call only reads: the application,
the page, and whether the decision is on record. The second one gets what the first one saw, locks the application and
the page, and writes what the press calls for (the decision, the page, the record) together, and only when nothing has
changed. The first answers `read`, the second `stored` or `changed`, and both `none` when there is no such application.
A page that somebody else makes at that moment counts as a change too. Such a call also puts an earlier decision on
record once, when that has its time but no record, with the name and the words that are stored with it. One without a
time gets a record only when this press says the same; what is not stored about it is then taken from this press.

**What waits for a second file.** The function dates and signs a decision anew whenever it stores one, so it cannot change
only the words of a decision that stands. The server does not ask it to. It answers that change with 503, to try again
later, and writes nothing. The same goes for a page that is repaired after an approval or a rejection that has its time but no record.
Both work once the [companion for decision notices](qualification/buddy-decision-notices/README.md) is installed. That is
a proposal without a number. New decisions, a press that is repeated and other changes of the page do not need it.

**Rows.** None changes.

**Order.** Apply the file, then release the server. An older server works on beside it and does not call the function.
The new one without it writes the decision, the page and the record one after the other, as before.

**Rollback.** `db/rollback/2026-12-29-4485-rab-application-decision-rollback.sql` takes the function away. The server may run
on, with the fault from above. No row changes. It refuses when the function is not the text of 4485 any more, so undo the companion first.

**Proofs.** `src/test/db/rentBuddyAdminDecisions.db.test.ts` runs with and without 4482 and 4485.

## Pending: 4486 a removal from a trip clears what a departure clears (December 29)

`4486_trip_removal_like_leaving.sql` makes a removal from a trip clear what a departure clears. When a traveler leaves,
4440 clears what the crew still counts on. Before this file, a removal by the organizer cleared none of it. The person
stayed expected at an open meeting point, which kept the whole trip in its safety state, and stayed in their subgroup,
which could make no meeting point any more. **Needs** 4440.

Two triggers on `trip_members` do it in the transaction of the removal, with the kernel and without it. Where the person is
said to be goes, and so do their place in a subgroup, their invitations and votes for meetups still to come, and an offer to
take over the trip. Nobody waits for them at an open meeting point any more; whoever had arrived stays in the record.
Attendance of plans stays, as for a departure. The server ends live shares right after the removal and tells whom it
concerns. An invitation that is withdrawn or declined clears nothing.

**Rows.** Once, presence, subgroups and open meeting points are cleared of people who have no place on their trip any more. A
notice tells the counts.

**Order.** In any order with the server. The older and the new one both work with it and without it.

**Rollback.** `db/rollback/2026-12-29-4486-trip-removal-like-leaving-rollback.sql`, before that of 4440. The script of
4440 does not ask for it, and 4486 cannot be applied again without 4440. This one takes the triggers and their function
away. The server may run on, with the fault from above. What was cleared does not return. It refuses when the function
is not the text of 4486 any more.

**Proofs.** `src/test/db/tripRemovalLikeLeaving.db.test.ts` compares leaving with a removal, with and without the file and
with the kernel on and off.

## Pending: 4487 stranded places on trip invite links are freed (December 29)

`4487_invite_places_freed.sql` repairs the job that frees places on invite links. A place on an invite link counts as
used before the member is added. When the server stops in between, nobody has it. `reconcile_invite_link_slots` (0111)
is there to give such places back, but it failed with "column reference link_id is ambiguous" as soon as it found one.
Everything it did was undone, so it freed none, on every run. **Needs** the text of 0111.

The new text names its tables. It decides after it has the locks, so a guest who is joining at that moment keeps the place.
What somebody else holds is left for the next run. Name, arguments, result and rights stay.

**Rows.** None changes here. The next run of the job frees the places that are stranded.

**Order.** In any order with the server. An older server works on beside it.

**Rollback.** `db/rollback/2026-12-29-4487-invite-places-freed-rollback.sql` puts the text of 0111 back, and the fault with
it: the job fails when it finds a stranded place. Places that were freed stay free. The server may run on. It refuses when
the function is not the text of 4487 any more.

**Proofs.** `src/test/db/inviteSlotReconcile.db.test.ts` covers one place and several, places in use, guests who join or
claim at the same moment, a second run and the rollback.

## Pending: 4488 a copy of a trip holds each place once (December 29)

`4488_trip_copy_each_place_once.sql` leaves out the second of two plans for the same place or event when a trip is
copied. Since 4480 two members can each have the same place or event in the plan, and the plan lists both when both show
it to the trip. A copy of that trip put both into the new one in the name of whoever copies. The second was refused
there, so the whole copy failed, at every attempt. **Needs** `trip_place_snapshot` as 4294 leaves it.

One passage is added to that function. It leaves the second one out and keeps the order in which the plans were chosen. The
receipt still names the whole choice, so the same tap again gets the same copy. An export lists what was chosen, as before.

**Rows.** None changes.

**Order.** In any order with the server, which calls the function as before. An older server works on beside it.

**Rollback.** `db/rollback/2026-12-29-4488-trip-copy-each-place-once-rollback.sql` takes the passage out. Copies that were
made stay. The server may run on. The fault is back with it: a trip cannot be copied when two of the chosen plans name the
same place or event. It refuses when the function is not the text of 4488 any more.

**Proofs.** `src/test/db/tripMembershipRaces.db.test.ts`.

## Pending: 4490 a new departure is stored with its report (December 29)

`4490_layover_departure_with_its_report.sql` stores the new departure of a delayed flight together with its report.
Before it, the server stored the departure first and the report afterwards. The original departure is written down in
the first report. A second report that came between the two, or after a report that was never stored, took the moved
departure for the original one. Its delay was zero, and every later delay of that flight was counted from the wrong
time. **Needs** the tables of layovers and their events.

`layover_disruption_move` stores the new departure, and the boarding time when one was given, together with the report, or
neither. It holds the layover first, as the functions of 4477 do, and answers `recorded`, `changed` when the times or the
last report are others by now, or `ended`.

**Rows.** None changes. A layover whose first report has a wrong original departure keeps it.

**Order.** Apply the file, then release the server. An older server works on beside it and does not call the function. The
new one without it stores in two steps, as before.

**Rollback.** `db/rollback/2026-12-29-4490-layover-departure-with-its-report-rollback.sql` takes the function away. The
server may run on, with the fault from above. Rows stay as they are. It refuses when the function is not the text of 4490 any
more.

**Proofs.** `src/test/db/layoverDecisions.db.test.ts` runs without 4477, with it, and with 4477 and 4490.

## Pending: 4501 when location was switched off (December 29)

`4501_location_off_time.sql` keeps the time at which location was switched off. A position that was asked for before
location was switched off is not stored. Before this file, the server took `updated_at` for the time of the switch-off,
but every save moves that one, also a city that is picked on another phone. So a position that was asked for after the
switch-off was dropped, and the person looked switched off to others. The other way round, a switch-off that was stored
slowly removed a position that was asked for after it. **Needs** `user_location_state` with the columns that it knows.

Two columns keep the times: `location_off_at`, when location was last switched off, and `position_asked_at`, when the stored
position was asked for. The trigger `note_location_off` keeps them. The time of the switch-off never goes back, whatever
order the requests arrive in, and it stays when location is switched on again. A server that does not know the columns gets
the time of its own write for a switch-off, and none for its position.

**Rows.** Where location is switched off now, `location_off_at` gets the value of `updated_at`. No position, city or
permission changes.

**Order.** Apply the file, then release the server. An older server works on beside it. The new one goes by `updated_at`
where the file is missing.

**Rollback.** `db/rollback/2026-12-29-4501-location-off-time-rollback.sql` takes the trigger, its function and both columns
away. The server may run on, with the faults from above. The times are lost: after 4501 is applied again, only whoever has
location switched off then gets one, from `updated_at`. Positions, cities and permissions stay. It refuses when the function
is not the text of 4501 any more.

**Proofs.** `src/test/db/overtakenDecisions.db.test.ts` covers an older server beside the file, a second run and the
rollback.

## Held: 4505 no cancel after the end of a Safe Return timer (January 1)

Not on the approved list, and since January 2 not in the chain: [the file and its rollback](qualification/migration-crosswalk-dec18/held/README.md).
Until it is installed, a cancel that was sent in time and waited for the row past the end is still accepted.

`4505_safe_return_cancel_deadline.sql` refuses to cancel a running timer from its end on. The server asks for a later end
in the UPDATE itself, but it compares with its own clock when it writes the request. A cancel that was sent in time and then
waited for the row was still accepted after the end, and then nobody was told about the missed check-in. PostgreSQL does not
compare again when the row itself did not change. The trigger `safe_return_cancel_before_deadline` reads the clock after
the lock and compares it with the stored end. From the end on, no row is changed and no error is raised, so the server
answers as for a timer that is already closed. **Needs** `safe_return_sessions` and nothing else. No file before it uses the
trigger or its function, so it may be applied before or after the files with lower numbers.

A timer that was only saved, one without an end and one with time left are cancelled as before. "I'm safe" and more time stay
open after the end. This tree has no 4502, 4503 and 4504: those numbers are kept for proposals.

**Order.** Apply the file, then release the server. Any server works beside it. Without the file, the server refuses by
its own clock alone, with the fault from above.

**Rollback.** `2027-01-01-4505-safe-return-cancel-deadline-rollback.sql` takes the trigger and its function away.
Leave them in place when only the server goes back: without them the fault is there again. The script refuses without
the receipt of exactly this file, and when the function or the trigger is another one. Rows stay as they are. It waits at
most three seconds for the table and gives way to a Safe Return that is being started, and then it has changed nothing.

**Proofs.** `src/test/db/safeReturnCancelDeadline.db.test.ts`, with a control on the schema from before, and
`rollbackOrderGuards` (receipt).
