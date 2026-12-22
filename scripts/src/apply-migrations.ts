/**
 * apply-migrations.ts — the ORDERED, IDEMPOTENT, ATOMIC migration applier.
 *
 * WHY THIS EXISTS
 * ===============
 *
 * Five migrations reached `main` and were never applied to the CI database
 * (`portava-ci`, ref hwokxgbmezheskbzskfr): 2220, 2223, 2224, 2250, 2252.
 * Nothing in the merge path applied them, so `CI (live DB)` went red ON MAIN
 * ITSELF, and the repair each time was a later contributor hand-applying old
 * migrations through the Management API — unordered, unrecorded, and dependent
 * on somebody noticing.
 *
 * Every one of those three words names a property this script has:
 *
 *   ORDERED   — the canonical chain order, established below, not "whatever the
 *               operator pasted next".
 *   RECORDED  — the ledger row is written INSIDE the same transaction as the
 *               migration. "Applied but not recorded" is precisely the state
 *               that produced the mess, and it is unreachable here.
 *   AUTOMATIC — invoked by .github/workflows/live-db.yml, so nobody has to
 *               notice.
 *
 * THE ORDER, AND HOW IT WAS ESTABLISHED (not assumed)
 * ==================================================
 *
 * The canonical order is a PLAIN BYTE-WISE COMPARISON OF THE WHOLE FILENAME —
 * the BASE order — followed by the declared overrides in
 * artifacts/api-server/src/migrations/ORDER_OVERRIDES.json, which are the ONLY
 * departures from it (point 5). The base was checked rather than taken on
 * faith, because the repo has two filename conventions and two documented
 * prefix collisions:
 *
 *   1. docs/migrations.md § "Prefix collisions" states it outright: "Migration
 *      files are applied in lexicographic order".
 *   2. Every existing reader agrees, in code: checkMigrationPrefixes.ts,
 *      checkMissingLiveColumns.ts and auditMigrationsVsLive.ts each do
 *      `readdirSync(dir).filter(f => f.endsWith('.sql')).sort()`. Introducing a
 *      DIFFERENT order here would mean the applier and every auditor disagreed
 *      about what the chain is.
 *   3. The one thing that could make lexicographic order WRONG is closed by
 *      construction. The chain mixes 4-digit numeric prefixes (0010_, 2059_,
 *      2253_) with 8-digit dated ones (20260720_), and "20270101" sorts BELOW
 *      "2100" under a length-blind string compare. src/scripts/
 *      migrationPrefixRules.ts exists for exactly that: it reserves 2096-2099
 *      as a permanently unusable buffer and confines every NEW 4-digit prefix
 *      to 2100-2999 (/^2[1-9]\d{2}_/), a range whose second digit can never
 *      appear in a YYYYMMDD prefix in this century. The two conventions
 *      therefore cannot interleave ambiguously, and check:migration-prefixes
 *      enforces it on every build.
 *   4. Ambiguity WITHIN a prefix is the remaining case, and this script refuses
 *      it rather than picking a side: see assertUnambiguousOrder() below. The
 *      exceptions are the pairs that SHARED_PREFIXES.json marks `apply_together`.
 *      Two older documented collisions (2059, 2089) are both fully applied, so
 *      they are in the ledger and never enter the pending set.
 *   5. Byte order is NOT always the order the reference database received. The
 *      cases where it was measured not to be — a file applied to portava-ci
 *      before a file that sorts ahead of it, so that a clean replay in byte
 *      order refuses at a precondition the real history satisfied — are
 *      DECLARED in ORDER_OVERRIDES.json, each with the ledger provenance that
 *      establishes it. They are applied after the sort, in list order: a MOVE
 *      places exactly the file it names next to its anchor; a SKIP leaves a
 *      file out of the chain altogether — never applied, recorded only as a
 *      backfill row — because the files it names reach the state it was meant
 *      to (applyOrderOverrides() below). An override naming a file that is not
 *      on disk is a hard refusal, never a silent no-op. The local replay harness (artifacts/api-server/scripts/
 *      local-db/up.sh, via resolve-order.mjs) honours the same list, so the
 *      applier and the harness replay one chain.
 *
 * So: lexicographic IS the base and it is correct because of (3), not by luck;
 * the overrides are the only departures, and each is a measured defect, never a
 * convenience — a NEW migration must sort correctly by its own number. The
 * auditors in (2) still read the base order; they model the chain's END state,
 * and docs/migrations.md § "Apply-order overrides" records why each declared
 * entry leaves that end state unchanged. The comparator below is written out
 * explicitly instead of calling `.sort()` so that it is a byte-order comparison
 * on purpose rather than by default, and so no locale can ever be consulted.
 *
 * MIGRATIONS THAT CARRY THEIR OWN BEGIN/COMMIT
 * ============================================
 *
 * 109 of the 381 canonical files open with `BEGIN;` and close with `COMMIT;`.
 * Sending such a file inside an outer transaction is NOT harmless, and the way
 * it fails is the specific way that matters here:
 *
 *   * the inner `BEGIN;` is merely a warning ("there is already a transaction
 *     in progress") — that part is survivable;
 *   * the inner `COMMIT;` is NOT. It commits the OUTER transaction at that
 *     point. Everything after it — including our ledger INSERT — then runs in a
 *     separate implicit transaction. A failure after that point leaves the
 *     migration COMMITTED AND UNRECORDED, which is the exact state this script
 *     exists to make unreachable.
 *
 * So the body is PARSED (comment-, string- and dollar-quote-aware) for
 * top-level transaction-control statements, and exactly two shapes are
 * accepted:
 *
 *   * NONE at all                      -> wrap as-is.
 *   * exactly `BEGIN` first and `COMMIT` last, with nothing but comments after
 *                                      -> strip both and wrap. Semantics are
 *                                         preserved: the file asked to be
 *                                         atomic, and it is — plus the ledger
 *                                         row, in the same transaction.
 *
 * ANYTHING ELSE IS REFUSED BY NAME. An interior COMMIT, a second BEGIN block, a
 * ROLLBACK (2182_close_authz_rpc_oracle.sql has a BEGIN/ROLLBACK verification
 * block after its body), or SQL following the final COMMIT — each of those
 * makes "one transaction per migration" a false claim, and a false claim is
 * worse than a refusal. The refusal names the file, the offending statement and
 * its line.
 *
 * CREATE INDEX CONCURRENTLY is refused for the same reason from the other
 * direction: Postgres cannot run it inside a transaction block at all, so it
 * can never be atomic with its ledger row. 0186_geo_indexes.sql is the one such
 * file, and it has been applied for months. A new one must be applied by hand
 * and its ledger row inserted with applied_by='manual'.
 *
 * TARGET GUARD
 * ============
 *
 * THIS SCRIPT WRITES DDL. It asserts its target with the repo's strict front
 * door, artifacts/api-server/src/lib/ciSupabaseGuard.mjs, which runs
 * .github/scripts/assert-nonprod-supabase.sh in-process and exits 2. It fails
 * closed on an unset CI_SUPABASE_PROJECT_REF, an unset or malformed
 * KNOWN_PROD_PROJECT_REF, an unparseable SUPABASE_URL, any ref that is not the
 * sanctioned CI project, and on the production ref (ajrurzioarfkagpuxfnb) even
 * if somebody sanctions it.
 *
 * WHY IT IS AN ENTRY-POINT IMPORT RATHER THAN THE USUAL STATIC FIRST IMPORT.
 * Everywhere else in this repo the guard is `import "…/ciSupabaseGuard.mjs";`
 * at the top of the file, so module evaluation order makes it unskippable.
 * Here it is a dynamic import at the bottom, under RUN_DIRECTLY. The property
 * that matters is preserved exactly:
 *
 *   * NOTHING in this module's body reaches a network. Every top-level
 *     statement is a constant or a function declaration; `fetch` appears only
 *     inside main(), which is called on the line after the guard is awaited.
 *     The guard therefore still runs before any client is constructed and
 *     before any query — the claim the static form makes.
 *   * A workflow author still cannot skip it: it is in the execution path, not
 *     in YAML.
 *
 * What it buys is that the PURE half of this file — ordering, planning,
 * classification — is importable by a unit test with no credentials and no
 * mention of a credential variable, which is what
 * artifacts/api-server/scripts/check-guard-coverage.mjs requires of a test it
 * scans. The repo's other answer to that is a separate guard-free `*Core.ts`
 * module; this reaches the same separation without splitting the reasoning
 * across two files. IF A MODULE-SCOPE STATEMENT EVER REACHES A DATABASE, this
 * arrangement stops being equivalent and the guard must move back to a static
 * first import.
 *
 * THE LEDGER'S BACKFILL ROWS ARE NOT PROOF OF AN APPLY
 * ===================================================
 *
 * See isProofOfApply(). 2254 seeds a row for every filename that existed when
 * it ran, including the six that had never been applied. Treating "a row
 * exists" as "it was applied" would make this script a no-op forever.
 *
 * USAGE
 * =====
 *   pnpm --filter @workspace/scripts run db:apply-migrations -- --dry-run
 *   pnpm --filter @workspace/scripts run db:apply-migrations
 *   pnpm --filter @workspace/scripts run db:apply-migrations -- \
 *     --apply-unproven 2220_canonical_locations_search_key.sql,2223_map_media_evidence.sql
 *
 * (In CI, always through .github/scripts/pnpm-run.sh.)
 *
 * EXIT CODES
 *   0  every pending migration applied, or there were none
 *   1  a migration failed, or a file was refused; apply STOPPED at that file
 *   2  environment / precondition failure (no token, no ledger table, an
 *      apply-order override naming a file that is not on disk, …)
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ─────────────────────────────────────────────────────────────────────────────
// Locations
// ─────────────────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));

/**
 * The CANONICAL tree, and only that tree. docs/migrations.md § "Migration
 * directory map": artifacts/api-server/migrations/ is frozen legacy and
 * migrations/ at the repo root is archived history. Neither is replayable and
 * neither is applied here.
 */
export const MIGRATIONS_DIR = resolve(
  __dir,
  "..",
  "..",
  "artifacts",
  "api-server",
  "src",
  "migrations",
);

export const LEDGER_TABLE = "public.schema_migration_ledger";

// ─────────────────────────────────────────────────────────────────────────────
// ORDER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Byte-wise comparison of two migration filenames.
 *
 * Deliberately not `String.prototype.localeCompare` (locale-dependent, and
 * under some collations punctuation and case are ignored entirely — "2100_a"
 * and "2100-a" could compare equal) and deliberately not the implicit
 * comparator of a bare `.sort()`. Both of the alternatives could produce an
 * order that differs from what every auditor in this repo computes.
 */
export function compareMigrationFilenames(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * A declared MOVE (header, point 5): exactly one of `before` / `after` names the
 * file `move` is placed next to.
 */
export interface MoveOverride {
  /** The file that moves. Nothing else moves. */
  move: string;
  /** Re-insert `move` immediately BEFORE this file. */
  before?: string;
  /** Re-insert `move` immediately AFTER this file. */
  after?: string;
  /** The measured defect the move repairs. */
  why: string;
  /** Where the measurement can be re-read: ledger rows, PR, CI run. */
  evidence: string;
}

/**
 * A declared SKIP: a file that is never applied, because what the reference
 * database actually holds is reached by `superseded_by` instead. It is left out
 * of the chain entirely (the local harness never runs it) and out of the pending
 * set; on a real apply, a skipped file with no ledger row is RECORDED with 2254's
 * backfill semantics — a row asserting the filename exists, never an apply (see
 * buildSkipRecordStatement()).
 */
export interface SkipOverride {
  /** The file that is never applied. */
  skip: string;
  /** The files that, together, reach the state `skip` was meant to reach. Each must be on disk. */
  superseded_by: string[];
  /** The measured defect: why no position of `skip` replays. */
  why: string;
  /** Where the measurement can be re-read: ledger rows, PR, CI run. */
  evidence: string;
}

/** One declared departure from byte-wise order. */
export type OrderOverride = MoveOverride | SkipOverride;

export function isSkipOverride(o: OrderOverride): o is SkipOverride {
  return "skip" in o;
}

/** The declared overrides live beside the files they reorder. Not a migration: every reader filters on `.sql`. */
export const ORDER_OVERRIDES_FILE = "ORDER_OVERRIDES.json";

/**
 * Validate the parsed ORDER_OVERRIDES.json. Pure; throws naming the first
 * problem. The file is an object whose `_`-prefixed keys are prose and whose
 * `overrides` is the list; anything else is refused rather than guessed at. A
 * file may be named by at most one entry as the thing moved or skipped, and a
 * skipped file may not be anyone's anchor or successor.
 */
export function parseOrderOverrides(raw: unknown): OrderOverride[] {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const isName = (v: unknown): v is string => typeof v === "string" && v.endsWith(".sql") && !v.includes("/");
  const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

  if (!isObject(raw)) throw new Error(`${ORDER_OVERRIDES_FILE}: the top level must be an object`);
  for (const key of Object.keys(raw)) {
    if (key !== "overrides" && !key.startsWith("_")) {
      throw new Error(`${ORDER_OVERRIDES_FILE}: unknown top-level key "${key}"`);
    }
  }
  const list = raw.overrides;
  if (!Array.isArray(list)) throw new Error(`${ORDER_OVERRIDES_FILE}: "overrides" must be an array`);

  const out: OrderOverride[] = [];
  const subjects = new Set<string>();
  list.forEach((entry, idx) => {
    const at = `${ORDER_OVERRIDES_FILE}: overrides[${idx}]`;
    if (!isObject(entry)) throw new Error(`${at} must be an object`);
    const { why, evidence } = entry;
    const isSkip = "skip" in entry;
    const allowed = isSkip ? ["skip", "superseded_by", "why", "evidence"] : ["move", "before", "after", "why", "evidence"];
    for (const key of Object.keys(entry)) {
      if (!allowed.includes(key)) throw new Error(`${at}: unknown key "${key}"`);
    }
    let subject: string;
    let parsed: OrderOverride;
    if (isSkip) {
      const { skip, superseded_by } = entry;
      if (!isName(skip)) throw new Error(`${at}: "skip" must be a migration filename (*.sql)`);
      if (!Array.isArray(superseded_by) || superseded_by.length === 0 || !superseded_by.every(isName)) {
        throw new Error(`${at}: "superseded_by" must be a non-empty array of migration filenames (*.sql)`);
      }
      if (superseded_by.includes(skip)) throw new Error(`${at}: ${skip} cannot supersede itself`);
      if (!isText(why)) throw new Error(`${at}: "why" must state the measured defect`);
      if (!isText(evidence)) throw new Error(`${at}: "evidence" must state where the measurement can be re-read`);
      subject = skip;
      parsed = { skip, superseded_by: [...superseded_by], why, evidence };
    } else {
      const { move, before, after } = entry;
      if (!isName(move)) throw new Error(`${at}: "move" must be a migration filename (*.sql)`);
      if ((before === undefined) === (after === undefined)) {
        throw new Error(`${at}: exactly one of "before" / "after" is required`);
      }
      const anchor = before ?? after;
      if (!isName(anchor)) throw new Error(`${at}: "${before !== undefined ? "before" : "after"}" must be a migration filename (*.sql)`);
      if (anchor === move) throw new Error(`${at}: ${move} cannot be placed next to itself`);
      if (!isText(why)) throw new Error(`${at}: "why" must state the measured defect`);
      if (!isText(evidence)) throw new Error(`${at}: "evidence" must state where the measurement can be re-read`);
      subject = move;
      parsed = before !== undefined ? { move, before: anchor, why, evidence } : { move, after: anchor, why, evidence };
    }
    if (subjects.has(subject)) throw new Error(`${at}: ${subject} is named by an earlier entry too; one entry per file`);
    subjects.add(subject);
    out.push(parsed);
  });

  const skipped = new Set(out.filter(isSkipOverride).map((o) => o.skip));
  for (const o of out) {
    const refs = isSkipOverride(o) ? o.superseded_by : [(o.before ?? o.after) as string];
    const bad = refs.filter((f) => skipped.has(f));
    if (bad.length > 0) {
      throw new Error(`${ORDER_OVERRIDES_FILE}: ${bad.join(", ")} is skipped, so it cannot anchor or supersede anything`);
    }
  }
  return out;
}

/** Read and validate `<dir>/ORDER_OVERRIDES.json`. A missing file is an error, not "no overrides". */
export function readOrderOverrides(dir: string = MIGRATIONS_DIR): OrderOverride[] {
  return parseOrderOverrides(JSON.parse(readFileSync(join(dir, ORDER_OVERRIDES_FILE), "utf8")));
}

/**
 * Apply the declared overrides to an already-ordered list. Pure; the input is
 * not mutated. The result is the CHAIN — what is applied, in order.
 *
 * In list order: a MOVE removes `move` and re-inserts it immediately before
 * `before` (or immediately after `after`); a SKIP removes `skip` from the chain
 * altogether. Every other file keeps its relative position. An entry naming a
 * file that is not in `ordered` — the moved or skipped file, an anchor, or any
 * `superseded_by` file — THROWS: a stale override must never be silently
 * ignored, because a chain that quietly went back to byte order is the defect
 * this exists to close.
 */
export function applyOrderOverrides(
  ordered: readonly string[],
  overrides: readonly OrderOverride[],
): string[] {
  const out = [...ordered];
  const refuseMissing = (label: string, names: readonly string[]) => {
    const missing = names.filter((f) => !out.includes(f));
    if (missing.length > 0) {
      throw new Error(
        `order override "${label}" names ${missing.join(" and ")}, which ` +
          `${missing.length > 1 ? "are" : "is"} not in the migration list. A stale override is ` +
          `refused, never skipped: remove or correct the entry in ${ORDER_OVERRIDES_FILE}.`,
      );
    }
  };
  for (const o of overrides) {
    if (isSkipOverride(o)) {
      refuseMissing(`skip ${o.skip} (superseded by ${o.superseded_by.join(", ")})`, [o.skip, ...o.superseded_by]);
      out.splice(out.indexOf(o.skip), 1);
      continue;
    }
    if ((o.before === undefined) === (o.after === undefined)) {
      throw new Error(`order override for ${o.move}: exactly one of "before" / "after" is required`);
    }
    const anchor = (o.before ?? o.after) as string;
    refuseMissing(`${o.move} ${o.before !== undefined ? "before" : "after"} ${anchor}`, [o.move, anchor]);
    if (anchor === o.move) throw new Error(`order override for ${o.move}: cannot be placed next to itself`);
    out.splice(out.indexOf(o.move), 1);
    const at = out.indexOf(anchor);
    out.splice(o.before !== undefined ? at : at + 1, 0, o.move);
  }
  return out;
}

/**
 * The canonical chain, in apply order: byte-wise, then the declared overrides
 * (skipped files are not in it). `overrides` defaults to none so the base order
 * stays directly testable; the applier passes readOrderOverrides().
 */
export function orderMigrations(
  filenames: readonly string[],
  overrides: readonly OrderOverride[] = [],
): string[] {
  return applyOrderOverrides([...filenames].sort(compareMigrationFilenames), overrides);
}

/**
 * One line per declared override. A move names the neighbours it landed between
 * in `order` and whether the moved file and its anchor are pending; a skip names
 * what supersedes it and whether a backfill row will be recorded for it (it is in
 * `unrecorded`: no ledger row yet). A skip in `applied` ran here before it was
 * declared, and its line says so. Pure.
 */
export function describeOrderOverrides(
  order: readonly string[],
  overrides: readonly OrderOverride[],
  pending: ReadonlySet<string> = new Set(),
  unrecorded: ReadonlySet<string> = new Set(),
  applied: ReadonlySet<string> = new Set(),
): string[] {
  return overrides.map((o) => {
    if (isSkipOverride(o) && applied.has(o.skip)) {
      return (
        `${o.skip} SKIPPED by this run, but it WAS APPLIED here earlier, and skipping it does not undo it; ` +
        `superseded by ${o.superseded_by.join(", ")} [ledger row proves the apply: left untouched]`
      );
    }
    if (isSkipOverride(o)) {
      return (
        `${o.skip} SKIPPED — never applied; superseded by ${o.superseded_by.join(", ")}` +
        ` [${unrecorded.has(o.skip) ? "no ledger row: one is recorded with applied_by='backfill'" : "ledger row present: left untouched"}]`
      );
    }
    const idx = order.indexOf(o.move);
    const prev = idx > 0 ? order[idx - 1] : "(start of chain)";
    const next = idx >= 0 && idx < order.length - 1 ? order[idx + 1] : "(end of chain)";
    const anchor = (o.before ?? o.after) as string;
    const state = (f: string) => (pending.has(f) ? "pending" : "not pending");
    return (
      `${o.move} ${o.before !== undefined ? "BEFORE" : "AFTER"} ${anchor} — now ${prev} < ${o.move} < ${next}` +
      ` [${o.move}: ${state(o.move)}; ${anchor}: ${state(anchor)}]`
    );
  });
}

/**
 * The ledger row for a SKIPPED file that has none: 2254's backfill semantics —
 * `applied_by='backfill'`, `checksum='backfill'` — so the row asserts that the
 * filename exists and NEVER that it was applied (isProofOfApply() is false for
 * it). ON CONFLICT DO NOTHING: an existing row, whatever it says, is left exactly
 * as it is. The note ends with the first sentence of the entry's reason, so the
 * row itself says why the file was left out. Pure.
 */
export function buildSkipRecordStatement(o: SkipOverride): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const notes =
    `${ORDER_OVERRIDES_FILE} skip: never applied; superseded by ${o.superseded_by.join(", ")}. ` +
    `A backfill row asserts the filename exists, not that it ran. Reason: ${/^.*?\.(?=\s|$)/s.exec(o.why)?.[0] ?? o.why}`;
  return [
    `INSERT INTO ${LEDGER_TABLE} (filename, checksum, applied_by, notes)`,
    `VALUES (${q(o.skip)}, 'backfill', 'backfill', ${q(notes)})`,
    "ON CONFLICT (filename) DO NOTHING;",
  ].join("\n");
}

/** Every `.sql` file in the canonical tree, in BASE (byte-wise) order — the order every auditor reads. */
export function listMigrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  return orderMigrations(
    readdirSync(dir).filter((f) => f.endsWith(".sql")),
  );
}

/**
 * The digits a filename starts with, or null. The same expression as in check:migration-prefixes, so
 * `4075-third.sql` and `4075.sql` carry the number 4075 here too.
 */
export function prefixOf(filename: string): string | null {
  const m = /^(\d+)/.exec(filename);
  return m ? m[1] : null;
}

/** The files that share a number on purpose. check:migration-prefixes reads the same file. */
export const SHARED_PREFIXES_FILE = "SHARED_PREFIXES.json";

export interface SharedPrefix {
  /** Every file that may carry this number, in filename order. */
  files: string[];
  /** True: one batch may apply them all, in this order. False: they are only excused on disk. */
  apply_together: boolean;
  why: string;
}

/** Validate the parsed SHARED_PREFIXES.json. Pure; throws naming the first problem. */
export function parseSharedPrefixes(raw: unknown): SharedPrefix[] {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const stop = (what: string): never => {
    throw new Error(`${SHARED_PREFIXES_FILE}: ${what}`);
  };
  if (!isObject(raw)) return stop("the top level must be an object");
  for (const key of Object.keys(raw)) if (key !== "shared" && !key.startsWith("_")) stop(`unknown top-level key "${key}"`);
  if (!Array.isArray(raw.shared)) return stop('"shared" must be an array');
  const seen = new Set<string>();
  return raw.shared.map((entry: unknown, idx): SharedPrefix => {
    const at = `shared[${idx}]`;
    if (!isObject(entry)) return stop(`${at} must be an object`);
    const { files, apply_together, why } = entry;
    for (const key of Object.keys(entry)) if (!["files", "apply_together", "why"].includes(key)) stop(`${at}: unknown key "${key}"`);
    if (!Array.isArray(files) || files.length < 2 || !files.every((f): f is string => typeof f === "string" && /^\d+_[^/]+\.sql$/.test(f))) {
      return stop(`${at}: "files" must name two or more migrations (*.sql)`);
    }
    if (files.some((f, i) => i > 0 && compareMigrationFilenames(files[i - 1], f) >= 0)) stop(`${at}: "files" must be in filename order, each once`);
    const prefix = prefixOf(files[0]) as string;
    if (files.some((f) => prefixOf(f) !== prefix)) stop(`${at}: "files" must share one number`);
    if (seen.has(prefix)) stop(`${at}: ${prefix} has an earlier entry; one entry per number`);
    seen.add(prefix);
    if (typeof apply_together !== "boolean") return stop(`${at}: "apply_together" must be true or false`);
    if (typeof why !== "string" || why.trim() === "") return stop(`${at}: "why" must say why they share a number`);
    return { files: [...files], apply_together, why };
  });
}

/** Read and validate `<dir>/SHARED_PREFIXES.json`. A missing file is an error, not "none shared". */
export function readSharedPrefixes(dir: string = MIGRATIONS_DIR): SharedPrefix[] {
  return parseSharedPrefixes(JSON.parse(readFileSync(join(dir, SHARED_PREFIXES_FILE), "utf8")));
}

/**
 * Refuse to apply a set whose relative order is undefined.
 *
 * Two pending files with one number have no order this script can justify, so it
 * refuses them. check:migration-prefixes fails the build on a collision nobody
 * documented. This is not a duplicate of that check: it is scoped to exactly the
 * files about to be written, and being documented is not enough for it.
 *
 * The exception is a number whose entry in SHARED_PREFIXES.json says
 * `apply_together`. It holds only while every file with that number, on disk, in
 * the ledger or pending, is one the entry names, and only in filename order. A
 * third file, or one of them under another name, is refused even when it is the
 * only one pending.
 *
 * A pending file whose name does not start with digits and an underscore has no
 * place in the order at all, and is refused.
 *
 * `known` is every filename on disk and in the ledger. Without `shared` there is
 * no exception. Returns a list of human-readable problems; empty means the order
 * is defined.
 */
export function assertUnambiguousOrder(
  pending: readonly string[],
  known: readonly string[] = [],
  shared: readonly SharedPrefix[] = [],
): string[] {
  const byPrefix = new Map<string, string[]>();
  for (const f of pending) {
    const p = prefixOf(f);
    if (p === null) continue;
    const bucket = byPrefix.get(p);
    if (bucket) bucket.push(f);
    else byPrefix.set(p, [f]);
  }
  const problems = pending
    .filter((f) => !/^\d+_/.test(f))
    .map((f) => `${JSON.stringify(f)}: a migration's name starts with its number and an underscore, as in 4390_roam_last_call.sql.`);
  for (const [prefix, files] of byPrefix) {
    const pair = shared.find((s) => s.apply_together && prefixOf(s.files[0]) === prefix);
    if (pair) {
      const strangers = [...new Set([...known, ...files])].filter((f) => prefixOf(f) === prefix && !pair.files.includes(f));
      if (strangers.length > 0) {
        problems.push(
          `prefix ${prefix} belongs to ${pair.files.join(" and ")} only (${SHARED_PREFIXES_FILE}), ` +
            `and ${strangers.join(", ")} has it too. Give the new file a number of its own.`,
        );
      } else if (files.some((f, i) => i > 0 && compareMigrationFilenames(files[i - 1], f) >= 0)) {
        problems.push(
          `prefix ${prefix}: ${files.join(", ")} may be applied together only in filename order ` +
            `(${SHARED_PREFIXES_FILE}), and an entry in ${ORDER_OVERRIDES_FILE} changes it.`,
        );
      }
      continue;
    }
    if (files.length > 1) {
      problems.push(
        `prefix ${prefix} is shared by ${files.length} PENDING files (${files.join(", ")}). ` +
          "Their relative order is undefined, and this script will not pick one. " +
          "Renumber the one that has not been applied (see docs/migrations.md " +
          '§ "Prefix collisions"), or apply them by hand in a deliberate order ' +
          "and record both in the ledger with applied_by='manual'.",
      );
    }
  }
  return problems;
}

// ─────────────────────────────────────────────────────────────────────────────
// CHECKSUM
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The ledger checksum: SHA-256 of the file's exact bytes, lowercase hex.
 *
 * Stated here because it is a CONTRACT with whatever backfills the ledger. A
 * backfill that writes a different digest makes every row look like drift, and
 * this script fails closed on drift rather than re-applying over the top of a
 * schema it cannot account for.
 */
export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

// ─────────────────────────────────────────────────────────────────────────────
// SQL PARSING — comment-, string- and dollar-quote-aware
// ─────────────────────────────────────────────────────────────────────────────

export interface SqlToken {
  /** Uppercased keyword, e.g. "BEGIN". */
  keyword: string;
  /** 1-based line number in the original text. */
  line: number;
}

/**
 * Return every TOP-LEVEL transaction-control statement in `sql`, in order.
 *
 * "Top level" means: not inside a line comment, a block comment, a single- or
 * double-quoted literal, or a dollar-quoted body. That last one matters — the
 * word COMMIT appears inside plpgsql function bodies in this tree, and a naive
 * line grep would refuse perfectly good migrations because of a comment or a
 * function that mentions it.
 *
 * Only statements that begin a statement (i.e. follow a `;` or the start of
 * input) are reported, so `EXCEPTION WHEN ... END` inside a DO block and the
 * `END` that closes a plpgsql body are not mistaken for `END TRANSACTION`.
 */
export function findTransactionStatements(sql: string): SqlToken[] {
  const out: SqlToken[] = [];
  let i = 0;
  let line = 1;
  // True when the next non-whitespace, non-comment token starts a statement.
  let atStatementStart = true;

  const advance = (n: number) => {
    for (let k = 0; k < n && i < sql.length; k++, i++) {
      if (sql[i] === "\n") line++;
    }
  };

  while (i < sql.length) {
    const ch = sql[i];

    // Line comment
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") advance(1);
      continue;
    }
    // Block comment (Postgres nests them)
    if (ch === "/" && sql[i + 1] === "*") {
      let depth = 0;
      do {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          advance(2);
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          advance(2);
        } else {
          advance(1);
        }
      } while (i < sql.length && depth > 0);
      continue;
    }
    // Single-quoted literal ('' escapes a quote)
    if (ch === "'") {
      advance(1);
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") advance(2);
        else if (sql[i] === "'") {
          advance(1);
          break;
        } else advance(1);
      }
      atStatementStart = false;
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      advance(1);
      while (i < sql.length && sql[i] !== '"') advance(1);
      advance(1);
      atStatementStart = false;
      continue;
    }
    // Dollar-quoted body: $tag$ ... $tag$
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        advance(tag.length);
        const end = sql.indexOf(tag, i);
        if (end === -1) advance(sql.length - i);
        else advance(end - i + tag.length);
        atStatementStart = false;
        continue;
      }
    }
    if (ch === ";") {
      advance(1);
      atStatementStart = true;
      continue;
    }
    if (/\s/.test(ch)) {
      advance(1);
      continue;
    }

    // A word.
    const wm = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
    if (!wm) {
      advance(1);
      atStatementStart = false;
      continue;
    }
    const word = wm[0].toUpperCase();
    if (atStatementStart) {
      if (
        word === "BEGIN" ||
        word === "COMMIT" ||
        word === "ROLLBACK" ||
        word === "START" ||
        word === "ABORT" ||
        word === "SAVEPOINT"
      ) {
        out.push({ keyword: word, line });
      }
    }
    advance(wm[0].length);
    atStatementStart = false;
  }

  return out;
}

/** True when nothing but whitespace and comments remains. */
export function isEffectivelyEmpty(sql: string): boolean {
  return findFirstCodeOffset(sql) === -1;
}

/** Offset of the first non-comment, non-whitespace character, or -1. */
function findFirstCodeOffset(sql: string): number {
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      let depth = 0;
      do {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      } while (i < sql.length && depth > 0);
      continue;
    }
    return i;
  }
  return -1;
}

/**
 * `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block, so it can
 * never be atomic with its own ledger row.
 */
export function usesConcurrently(sql: string): boolean {
  return /\bCONCURRENTLY\b/i.test(maskForKeywordScan(sql));
}

/**
 * Blank out comments and quoted literals so a keyword scan reads code, not
 * prose — but KEEP the contents of dollar-quoted bodies, because a plpgsql
 * body is executable code and a `CREATE TABLE` inside one is a schema change.
 *
 * This is deliberately different from maskNonCode(), which blanks dollar-quoted
 * bodies wholesale. That is right for finding statement boundaries (a `;`
 * inside a function body must not split a statement) and wrong for asking "does
 * this statement change anything". Using maskNonCode() for the second question
 * was a real bug: `DO $$ BEGIN CREATE TABLE t (id int); END $$;` after a COMMIT
 * read as a harmless assertion.
 */
export function maskForKeywordScan(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      let depth = 0;
      do {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      } while (i < sql.length && depth > 0);
      out += " ";
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      out += " ";
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const bodyStart = i + tag.length;
        const end = sql.indexOf(tag, bodyStart);
        const bodyEnd = end === -1 ? sql.length : end;
        // Recurse INTO the body: it is code, and its own comments and string
        // literals still must not be read as keywords.
        out += " " + maskForKeywordScan(sql.slice(bodyStart, bodyEnd)) + " ";
        i = end === -1 ? sql.length : end + tag.length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLASSIFICATION — what shape is this migration, and can it be applied
// atomically together with its ledger row?
// ─────────────────────────────────────────────────────────────────────────────

export type Classification =
  | { kind: "bare"; body: string; postconditions: string }
  | { kind: "unwrapped"; body: string; postconditions: string }
  | { kind: "refuse"; reason: string };

/**
 * Mutation keywords. A trailing `DO` block containing any of these is a schema
 * change, not an assertion, and must stay inside the applying transaction.
 */
const MUTATION_KEYWORD_RE =
  /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|COMMENT|REFRESH|REINDEX|SECURITY\s+LABEL)\b/i;

/**
 * Split the text after the closing COMMIT into its top-level statements and
 * decide whether every one of them is a pure ASSERTION.
 *
 * THE CONVENTION THIS EXISTS FOR, quoted from 2224_route_hop_signal.sql:
 *
 *     -- ── Postconditions (separate transaction: an assertion inside the
 *     --    transaction it is verifying proves nothing about what persisted
 *     --    — see 2195). ────────────────────────────────────────────────────
 *
 * That is deliberate and correct, so refusing it wholesale would refuse one of
 * the five migrations this script was written to apply. But "there is SQL after
 * the COMMIT" is not by itself evidence that the SQL is an assertion:
 * 2190_memory_lifecycle_fixes.sql opens a SECOND `BEGIN … COMMIT` after its
 * first one and creates a function inside it. Splitting that off would apply
 * half the file inside the ledger's transaction and half outside it.
 *
 * So the tail is accepted only when every top-level statement in it is a `DO`
 * block whose body raises and mutates nothing.
 */
export function analyseTail(tail: string): { ok: true } | { ok: false; reason: string } {
  const masked = maskNonCode(tail);
  // Top-level statements, by masked semicolons.
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== ";") continue;
    const stmtMasked = masked.slice(start, i);
    const stmtRaw = tail.slice(start, i);
    start = i + 1;
    if (stmtMasked.trim() === "") continue;
    if (!/^\s*DO\b/i.test(stmtMasked)) {
      return {
        ok: false,
        reason:
          `a statement after the closing COMMIT is not a DO assertion block: ` +
          `"${stmtMasked.trim().slice(0, 80)}…". Only postcondition DO blocks may ` +
          "follow the COMMIT. Anything else would run in a second transaction, " +
          "outside the one carrying the ledger row — so a failure there would " +
          "leave the file half-applied with a ledger row claiming all of it.",
      };
    }
    if (MUTATION_KEYWORD_RE.test(maskForKeywordScan(stmtRaw))) {
      return {
        ok: false,
        reason:
          "a DO block after the closing COMMIT contains a schema-changing " +
          "statement, so it is not a postcondition. It must run inside the " +
          "applying transaction: move it above the COMMIT.",
      };
    }
  }
  if (masked.slice(start).trim() !== "") {
    return {
      ok: false,
      reason:
        "the text after the closing COMMIT ends without a semicolon, so its " +
        "final statement cannot be identified. Refusing rather than guessing.",
    };
  }
  return { ok: true };
}

/**
 * Decide how to embed `sql` in our transaction, or refuse it by name.
 *
 *   "bare"      — no top-level transaction control; the whole file, including
 *                 any trailing DO assertions, goes in ONE transaction with the
 *                 ledger row. Assertions there see the uncommitted state, which
 *                 is weaker than asserting what persisted — that is what
 *                 certifyMigrations.ts's postcondition stage re-establishes
 *                 after the fact. A file that wants the stronger property
 *                 should use the BEGIN/COMMIT + trailing-DO shape below.
 *   "unwrapped" — `BEGIN; … COMMIT;` with an optional tail of postcondition DO
 *                 blocks. The wrapper is stripped and the body is re-wrapped
 *                 around the ledger INSERT; the tail runs afterwards, in its
 *                 own transaction, exactly as the file intends.
 *   "refuse"    — any other shape. See the header for why guessing is worse
 *                 than refusing.
 */
export function classifyMigration(sql: string, filename: string): Classification {
  if (isEffectivelyEmpty(sql)) {
    return {
      kind: "refuse",
      reason:
        `${filename} contains no SQL (only comments and whitespace). An empty ` +
        "migration would write a ledger row asserting that something ran when " +
        "nothing did. Delete the file or give it a body.",
    };
  }

  if (usesConcurrently(sql)) {
    return {
      kind: "refuse",
      reason:
        `${filename} uses CONCURRENTLY. Postgres cannot run CREATE/DROP INDEX ` +
        "CONCURRENTLY inside a transaction block, so it cannot be applied in " +
        "the same transaction as its ledger row — and an apply that is not " +
        "atomic with its ledger row is the exact 'applied but unrecorded' " +
        "state this script exists to make unreachable. Apply it by hand, " +
        `verify it, then INSERT its ledger row with applied_by='manual'.`,
    };
  }

  const tcl = findTransactionStatements(sql);

  if (tcl.length === 0) {
    return { kind: "bare", body: sql, postconditions: "" };
  }

  const offenders = tcl.filter(
    (t) => t.keyword === "ROLLBACK" || t.keyword === "ABORT" || t.keyword === "SAVEPOINT",
  );
  if (offenders.length > 0) {
    const o = offenders[0];
    return {
      kind: "refuse",
      reason:
        `${filename} contains a top-level ${o.keyword} at line ${o.line}. This ` +
        "script wraps each migration in ONE transaction and writes the ledger " +
        "row inside it; a ROLLBACK, ABORT or SAVEPOINT in the body makes that " +
        "claim false. Files that carry a post-apply verification block (e.g. " +
        "2182_close_authz_rpc_oracle.sql's BEGIN/…/ROLLBACK probe) are not " +
        "replayable and must be applied by hand.",
    };
  }

  const isWrapper =
    tcl.length === 2 &&
    tcl[0].keyword === "BEGIN" &&
    tcl[1].keyword === "COMMIT";

  if (!isWrapper) {
    const shape = tcl.map((t) => `${t.keyword}@${t.line}`).join(", ");
    return {
      kind: "refuse",
      reason:
        `${filename} has transaction-control statements this script will not ` +
        `interpret: ${shape}. Exactly two shapes are accepted — no transaction ` +
        "control at all, or a single leading BEGIN with a single trailing " +
        "COMMIT. Anything else (an interior COMMIT, a second block, START " +
        "TRANSACTION) would commit the outer transaction early and leave the " +
        "ledger row outside it, which is the failure mode this script exists " +
        "to prevent.",
    };
  }

  // The wrapper must actually wrap: BEGIN first, COMMIT last, nothing after.
  const beginIdx = indexOfTopLevelKeyword(sql, "BEGIN");
  const commitIdx = lastIndexOfTopLevelKeyword(sql, "COMMIT");
  if (beginIdx === -1 || commitIdx === -1 || commitIdx < beginIdx) {
    return {
      kind: "refuse",
      reason: `${filename}: could not locate the BEGIN/COMMIT wrapper offsets. Refusing rather than guessing.`,
    };
  }

  const before = sql.slice(0, beginIdx);
  if (!isEffectivelyEmpty(before)) {
    return {
      kind: "refuse",
      reason:
        `${filename} has SQL BEFORE its opening BEGIN (line ${tcl[0].line}). ` +
        "That statement would run outside the file's own transaction, so the " +
        "file is not the single atomic unit it appears to be. Refusing.",
    };
  }

  // Body runs from just past `BEGIN;` to just before `COMMIT`.
  const afterBegin = sql.indexOf(";", beginIdx);
  if (afterBegin === -1 || afterBegin > commitIdx) {
    return {
      kind: "refuse",
      reason: `${filename}: opening BEGIN is not terminated by a semicolon. Refusing.`,
    };
  }

  const commitEnd = sql.indexOf(";", commitIdx);
  const after = commitEnd === -1 ? "" : sql.slice(commitEnd + 1);
  let postconditions = "";
  if (!isEffectivelyEmpty(after)) {
    const verdict = analyseTail(after);
    if (!verdict.ok) {
      return {
        kind: "refuse",
        reason:
          `${filename} has SQL AFTER its closing COMMIT (line ${tcl[1].line}) that ` +
          `is not a postcondition: ${verdict.reason}`,
      };
    }
    postconditions = after;
  }

  return {
    kind: "unwrapped",
    body: sql.slice(afterBegin + 1, commitIdx),
    postconditions,
  };
}

function indexOfTopLevelKeyword(sql: string, keyword: string): number {
  return scanForKeyword(sql, keyword, false);
}
function lastIndexOfTopLevelKeyword(sql: string, keyword: string): number {
  return scanForKeyword(sql, keyword, true);
}

/**
 * Offset of the first (or last) statement-initial occurrence of `keyword`,
 * using the same comment/literal/dollar-quote skipping as
 * findTransactionStatements. -1 when absent.
 */
function scanForKeyword(sql: string, keyword: string, last: boolean): number {
  const masked = maskNonCode(sql);
  const re = new RegExp(`\\b${keyword}\\b`, "gi");
  let found = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    // statement-initial: only whitespace back to the previous `;` or BOF
    const before = masked.slice(0, m.index);
    const lastSemi = before.lastIndexOf(";");
    if (before.slice(lastSemi + 1).trim() === "") {
      found = m.index;
      if (!last) return found;
    }
  }
  return found;
}

/**
 * Replace every comment, literal and dollar-quoted body with spaces of the SAME
 * LENGTH, so offsets in the masked text are offsets in the original.
 */
export function maskNonCode(sql: string): string {
  const out = new Array<string>(sql.length);
  for (let k = 0; k < sql.length; k++) out[k] = sql[k];
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < sql.length; k++) {
      out[k] = sql[k] === "\n" ? "\n" : " ";
    }
  };

  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      const start = i;
      while (i < sql.length && sql[i] !== "\n") i++;
      blank(start, i);
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const start = i;
      let depth = 0;
      do {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      } while (i < sql.length && depth > 0);
      blank(start, i);
      continue;
    }
    if (ch === "'") {
      const start = i;
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      blank(start, i);
      continue;
    }
    if (ch === '"') {
      const start = i;
      i++;
      while (i < sql.length && sql[i] !== '"') i++;
      i++;
      blank(start, i);
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const start = i;
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        blank(start, i);
        continue;
      }
    }
    i++;
  }
  return out.join("");
}

// ─────────────────────────────────────────────────────────────────────────────
// PLANNING — ordered + idempotent
// ─────────────────────────────────────────────────────────────────────────────

export interface LedgerRow {
  filename: string;
  checksum: string;
  /** 'ci' | 'manual' | 'backfill' — constrained by a CHECK in migration 2254. */
  applied_by: string;
}

// Both hybrid histories on PostgreSQL 16 and 17 showed that 4383 would
// undo these four explicit service-role revocations. An unproven receipt also
// needs review. Numeric prefixes alone are ambiguous between the two branches.
export function serviceGrantConflicts(pending: readonly string[], ledger: readonly Pick<LedgerRow, "filename">[]): string[] {
  if (!pending.includes("4383_restore_service_grants.sql")) return [];
  const history = new Set([...pending, ...ledger.map(row => row.filename)]);
  return [
    "4053_trail_audit_minimization.sql",
    "4059_discovery_request_event_retention.sql",
    "4075_discovery_shadow_event_retention.sql",
    "4076_creator_booking_rate_publication.sql",
  ].filter(filename => history.has(filename));
}

/** A real sha256, as opposed to 2254's `'backfill'` sentinel. */
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * IS THIS ROW EVIDENCE THAT THE FILE WAS APPLIED?
 *
 * THIS IS THE MOST IMPORTANT PREDICATE IN THIS FILE, AND GETTING IT WRONG THE
 * OBVIOUS WAY REPRODUCES THE ENTIRE DEFECT.
 *
 * 2254_schema_migration_ledger.sql seeds a row for EVERY filename that existed
 * in src/migrations/ when it ran — all ~380 of them, including 2220, 2222,
 * 2223, 2224, 2250, 2251, 2252 and 2253, the very files that had never been
 * applied. It seeds them with applied_by='backfill' and the literal string
 * 'backfill' in place of a checksum, and its own table comment says why:
 *
 *     "Rows with applied_by = 'backfill' … assert ONLY that the filename
 *      existed in src/migrations/ when 2254 ran; they are NOT evidence that the
 *      file was applied, and nothing verified that it was."
 *
 * An applier that skips on "there is a row" would therefore skip the six
 * unapplied migrations FOREVER, apply nothing, and leave `CI (live DB)` red on
 * main for exactly the original reason. So presence of a row is not the test.
 * Provenance is: a row proves an apply only when the applier wrote it —
 * applied_by 'ci' or 'manual' AND a real sha256, which is precisely what 2254's
 * backfill rows deliberately are not.
 */
export function isProofOfApply(row: LedgerRow): boolean {
  if (row.applied_by !== "ci" && row.applied_by !== "manual") return false;
  return SHA256_HEX_RE.test(row.checksum);
}

export interface MigrationOnDisk {
  filename: string;
  sql: string;
}

export interface ApplyPlan {
  /** Files to apply, in canonical order. */
  pending: string[];
  /** Files with a PROVEN ledger row whose checksum matches the file on disk. */
  skipped: string[];
  /**
   * Files whose ledger row is not proof of an apply — 2254's backfill rows.
   * Neither applied nor proven-applied. Not touched by default; see
   * `applyUnproven` and the --apply-unproven flag.
   */
  unproven: string[];
  /**
   * Files with a PROVEN ledger row whose recorded checksum differs from the
   * file on disk. A hard failure: the applied SQL and the committed SQL are not
   * the same text, and re-applying is not a safe repair. Unproven rows never
   * land here — comparing a hash against the literal 'backfill' would report
   * 380 false mismatches.
   */
  drifted: Array<{ filename: string; ledger: string; disk: string }>;
  /** Ledger rows naming files that no longer exist on disk. */
  orphaned: string[];
  /**
   * Files a SKIP override excludes from the chain (byte order). Never pending,
   * whatever their ledger row says, and never applied.
   */
  superseded: string[];
  /** The subset of `superseded` with no ledger row: a real apply records each with buildSkipRecordStatement(). */
  supersededUnrecorded: string[];
  /** The subset of `superseded` whose ledger row proves an apply: the file ran here before its skip was declared. */
  supersededApplied: string[];
}

/**
 * Decide, purely, what to apply. No I/O — every input is passed in, which is
 * what makes ordering, skip-if-in-ledger and stop-on-failure unit-testable
 * without a database.
 */
export function planApply(
  onDisk: readonly MigrationOnDisk[],
  ledger: readonly LedgerRow[],
  /**
   * Files with an UNPROVEN ledger row that the caller has explicitly named for
   * application anyway (the --apply-unproven flag). Deliberately an explicit
   * list and never a mode: replaying a migration that WAS in fact applied is
   * the destructive direction, and nothing in the ledger can tell the two
   * apart, so a human decides per file.
   */
  applyUnproven: readonly string[] = [],
  /**
   * The declared apply-order overrides (readOrderOverrides()). Applied to the
   * WHOLE on-disk list, not the pending subset, so an override whose files are
   * both already applied — the state on portava-ci — changes nothing, and one
   * naming a file that is not on disk throws. A skipped file is never pending.
   */
  overrides: readonly OrderOverride[] = [],
): ApplyPlan {
  const byName = new Map(ledger.map((r) => [r.filename, r]));
  const diskNames = new Set(onDisk.map((m) => m.filename));
  const forced = new Set(applyUnproven);

  const ordered = orderMigrations(onDisk.map((m) => m.filename), overrides);
  const sqlByName = new Map(onDisk.map((m) => [m.filename, m.sql]));

  const pending: string[] = [];
  const skipped: string[] = [];
  const unproven: string[] = [];
  const drifted: ApplyPlan["drifted"] = [];

  for (const filename of ordered) {
    const row = byName.get(filename);
    if (row === undefined) {
      pending.push(filename);
      continue;
    }
    if (!isProofOfApply(row)) {
      // A row exists, but it does not say the file ran.
      if (forced.has(filename)) pending.push(filename);
      else unproven.push(filename);
      continue;
    }
    const disk = checksumOf(sqlByName.get(filename)!);
    if (row.checksum === disk) skipped.push(filename);
    else drifted.push({ filename, ledger: row.checksum, disk });
  }

  const orphaned = ledger
    .map((r) => r.filename)
    .filter((f) => !diskNames.has(f))
    .sort(compareMigrationFilenames);

  const skipNames = new Set(overrides.filter(isSkipOverride).map((o) => o.skip));
  const superseded = [...diskNames].filter((f) => skipNames.has(f)).sort(compareMigrationFilenames);
  const supersededUnrecorded = superseded.filter((f) => !byName.has(f));

  const supersededApplied = superseded.filter((f) => { const row = byName.get(f); return row !== undefined && isProofOfApply(row); });

  return { pending, skipped, unproven, drifted, orphaned, superseded, supersededUnrecorded, supersededApplied };
}

/**
 * The apply statement for ONE migration: the body and the ledger row, in ONE
 * transaction.
 *
 * The INSERT sits between the migration's last statement and the COMMIT, so the
 * two either both land or neither does. If any statement raises, Postgres
 * aborts the transaction and the trailing COMMIT behaves as a ROLLBACK — there
 * is no reachable state in which the schema changed and the ledger did not.
 *
 * ON CONFLICT DO UPDATE, not DO NOTHING. There are exactly two ways to reach
 * this function, and the conflict clause has to be right for both:
 *
 *   * the file has NO ledger row     -> the INSERT is the whole story.
 *   * the file has an UNPROVEN row (2254's backfill) and the operator named it
 *     with --apply-unproven          -> the row must be UPGRADED in place, to
 *     applied_by='ci'|'manual' with a real sha256, because that is now a record
 *     of an apply rather than a record of a filename.
 *
 * DO NOTHING would leave the backfill row standing after a real apply, so the
 * next run would see the same unproven row and the same file would be offered
 * for application forever. The UPDATE happens inside the same transaction as
 * the migration, so the atomicity guarantee is unchanged.
 *
 * applied_by is constrained by schema_migration_ledger_applied_by_check to
 * ('ci','manual','backfill'); anything else raises, which is the correct
 * outcome for a caller that invented a provenance.
 */
export function buildApplyStatement(args: {
  filename: string;
  body: string;
  checksum: string;
  appliedBy: string;
  notes: string;
}): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  return [
    "BEGIN;",
    args.body.trim(),
    "",
    `INSERT INTO ${LEDGER_TABLE} (filename, checksum, applied_by, notes)`,
    `VALUES (${q(args.filename)}, ${q(args.checksum)}, ${q(args.appliedBy)}, ${q(args.notes)})`,
    "ON CONFLICT (filename) DO UPDATE SET",
    "  checksum   = EXCLUDED.checksum,",
    "  applied_at = now(),",
    "  applied_by = EXCLUDED.applied_by,",
    "  notes      = EXCLUDED.notes;",
    "COMMIT;",
  ].join("\n");
}

/**
 * Keep a second planner off the same file. `statement` is what buildApplyStatement() returned.
 *
 * The file's transaction first takes one lock that every planner takes, without waiting for it, and
 * then asks whether the file was applied after this run made its plan. Either one stops the run, and
 * the file's own SQL has not started. The lock ends with the transaction, so it says nothing about
 * the time between two files: only one person may apply a batch, as the README says.
 */
export function guardAgainstSecondPlanner(filename: string, statement: string): string {
  if (!statement.startsWith("BEGIN;\n")) throw new Error(`${filename}: the statement does not start its own transaction`);
  const guard = [
    "DO $one_planner$",
    "BEGIN",
    `  IF NOT pg_try_advisory_xact_lock(hashtextextended('${LEDGER_TABLE}', 0)) THEN`,
    "    RAISE EXCEPTION 'another apply-migrations run is applying a file to this database. Nothing of this file was applied. Wait for the other run to end, then start again.';",
    "  END IF;",
    // Asked separately, because the ledger's own migration runs before the table exists.
    `  IF to_regclass('${LEDGER_TABLE}') IS NOT NULL THEN`,
    `    IF EXISTS (SELECT 1 FROM ${LEDGER_TABLE} WHERE filename = '${filename.replace(/'/g, "''")}' AND applied_by IN ('ci', 'manual') AND checksum ~ '${SHA256_HEX_RE.source}') THEN`,
    "      RAISE EXCEPTION 'another run applied this file after this run had made its plan. It was not applied again. Start again, so that the plan is made anew.';",
    "    END IF;",
    "  END IF;",
    "END $one_planner$;",
  ].join("\n");
  return `BEGIN;\n${guard}\n${statement.slice("BEGIN;\n".length)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STOP-AT-FIRST-FAILURE
// ─────────────────────────────────────────────────────────────────────────────

export interface StepOutcome {
  filename: string;
  /**
   * "postcondition-failed" is deliberately distinct from "failed". The
   * migration DID apply and IS recorded — that part is atomic and true — but
   * the file's own assertion about the persisted result did not hold. Reporting
   * it as a plain failure would imply nothing landed, which is false and would
   * send the next operator looking for a rollback that is not needed.
   */
  status: "applied" | "failed" | "refused" | "postcondition-failed";
  detail?: string;
}

/**
 * The exit code for a completed (or aborted) run.
 *
 * Anything other than "every attempted file applied" is a non-zero exit. There
 * is deliberately no partial-success code: a run that stopped halfway left the
 * database in a state no environment has ever had until someone finishes the
 * job, and calling that anything but a failure is how it gets ignored.
 */
export function decideExitCode(outcomes: readonly StepOutcome[]): number {
  return outcomes.some((o) => o.status !== "applied") ? 1 : 0;
}

/**
 * Run the ordered plan, stopping at the FIRST failure or refusal.
 *
 * Later migrations routinely depend on earlier ones (2093 and 2094 both alter
 * the table 2092 creates). Continuing past a failure would invent a schema
 * state no environment has ever had, and would do it silently. `apply` is
 * injected so this is testable without a database.
 */
export async function runPlan(
  pending: readonly string[],
  read: (filename: string) => string,
  apply: (filename: string, statement: string, phase: "apply" | "postcondition") => Promise<void>,
  meta: { appliedBy: string; notes: string },
): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  for (const filename of pending) {
    const sql = read(filename);
    const cls = classifyMigration(sql, filename);
    if (cls.kind === "refuse") {
      outcomes.push({ filename, status: "refused", detail: cls.reason });
      return outcomes; // STOP.
    }
    const statement = buildApplyStatement({
      filename,
      body: cls.body,
      checksum: checksumOf(sql),
      appliedBy: meta.appliedBy,
      notes: meta.notes,
    });
    try {
      await apply(filename, statement, "apply");
    } catch (err) {
      outcomes.push({
        filename,
        status: "failed",
        detail: (err as Error).message,
      });
      return outcomes; // STOP.
    }

    // Phase 2: the file's own postconditions, in their own transaction, which
    // is the only place they can observe what actually persisted.
    if (cls.postconditions.trim() !== "") {
      try {
        await apply(filename, cls.postconditions, "postcondition");
      } catch (err) {
        outcomes.push({
          filename,
          status: "postcondition-failed",
          detail: (err as Error).message,
        });
        return outcomes; // STOP.
      }
    }
    outcomes.push({ filename, status: "applied" });
  }
  return outcomes;
}

/**
 * Files that mark PR 827's history, each with a table or view that only PR 827 creates. 4044 is the
 * first of its files and each run applies in order, so it marks a partial history too. The others
 * are the files of serviceGrantConflicts(). Numbers alone would not do: the release has its own
 * 4075 and 4076.
 */
export const PR827_MARKS: Readonly<Record<string, string>> = {
  "4044_rent_buddy_package_itineraries.sql": "rent_buddy_package_itineraries",
  "4053_trail_audit_minimization.sql": "discovery_admin_replay_receipts",
  "4059_discovery_request_event_retention.sql": "recommendations_visible",
  "4075_discovery_shadow_event_retention.sql": "discovery_shadow_serves_visible",
  "4076_creator_booking_rate_publication.sql": "creator_rate_authorities",
};

/** The marks whose table or view is in the catalog, whatever the ledger says. Read-only. */
export const PR827_OBJECTS_SQL =
  "select m.filename from (values " +
  Object.entries(PR827_MARKS).map(([filename, rel]) => `('${filename}', '${rel}')`).join(", ") +
  ") as m(filename, rel) where to_regclass('public.' || m.rel) is not null order by 1";

/**
 * PR 827's trial fee rule (4079): the platform's fee counts as earned only after the traveller
 * confirms the service. Owner decision D3 of 2026-12-19 keeps it off in this release. Bookings made
 * under it cannot be paid out, and the release's server does not support them. A run stops if it
 * finds the switch on, before its first write and again after its last file. Nothing here changes it.
 *
 * This outlives the release hold below. Remove it when the owner decides to use the rule.
 */
export const TRIAL_FEE_RULE = "rab_verified_booking_commission";
export const FLAG_TABLE_SQL = "select to_regclass('public.feature_flags') is not null as present";
export const TRIAL_FEE_RULE_SQL = `select flag from public.feature_flags where flag = '${TRIAL_FEE_RULE}' and enabled is distinct from false`;

/**
 * RELEASE HOLD: no pending file reaches a database that holds PR 827's history until a person
 * lifts this on purpose.
 *
 * live-db.yml runs the real apply on every push to main, every day and on request, with no backup
 * and with writers running. While 4383 was pending, serviceGrantConflicts() happened to refuse
 * every batch there. Owner decision D1 leaves 4383 out, so that refusal can no longer fire, and
 * this says openly what it did by accident. D2 and D3 were decided on 2026-12-19. That does not lift
 * this: the steps below come first, and the owner approves the apply to shared CI separately.
 *
 * TO LIFT IT, follow steps 7 and 11 under "Rollback" in
 * docs/qualification/migration-crosswalk-dec18/README.md: remove this function, PR827_MARKS,
 * PR827_OBJECTS_SQL, stopIfHeld() with its two calls in main(), and the hold's own tests in a commit
 * of their own, apply from a checkout of that commit, and merge it after the checks that follow the
 * apply. Until it is merged, the next ordinary migration is refused as well. There is deliberately no
 * flag or variable for it, because a workflow could set one.
 *
 * TRIAL_FEE_RULE, its two queries, stopIfTrialFeeRuleIsOn() and their tests are not part of the hold.
 * They stay.
 *
 * Not held: a database or a batch without PR 827's files. A merged tree is held everywhere, on a
 * fresh database and on beta too, because the batch itself holds them. `present` is what
 * PR827_OBJECTS_SQL found, for a ledger that is missing or was rebuilt. With nothing pending there
 * is nothing to hold, and a run may then still record the backfill row of a skipped file such as 4383.
 */
export function releaseHold(
  pending: readonly string[],
  ledger: readonly Pick<LedgerRow, "filename">[],
  present: readonly string[] = [],
): string | null {
  if (pending.length === 0) return null;
  const history = new Set([...pending, ...present, ...ledger.map((row) => row.filename)]);
  const marks = Object.keys(PR827_MARKS).filter((filename) => history.has(filename));
  if (marks.length === 0) return null;
  return (
    `RELEASE HOLD. No pending file was applied. This database or this batch holds PR 827's history (${marks.join(", ")}), and ` +
    `${pending.length} file(s) are pending. They must not be applied before the owner approves it, writers are ` +
    "stopped and a backup was restored and compared. Step 7 under \"Rollback\" in docs/qualification/migration-crosswalk-dec18/README.md " +
    "says how to lift the hold. If the release is already applied here, the hold was only left behind: merge the commit that lifts it (step 11), and ordinary migrations apply again."
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// REPORTING
// ─────────────────────────────────────────────────────────────────────────────

export function formatDryRun(plan: ApplyPlan, classify: (f: string) => Classification): string {
  const lines: string[] = [];
  lines.push("apply-migrations --dry-run — NOTHING IS WRITTEN.");
  lines.push("");
  lines.push(`Proven applied, skipped: ${plan.skipped.length}`);
  if (plan.unproven.length > 0) {
    lines.push(
      `Ledger row present but NOT proof of an apply (2254 backfill): ${plan.unproven.length}. ` +
        "Not applied. Name one with --apply-unproven to apply it deliberately.",
    );
  }
  if (plan.orphaned.length > 0) {
    lines.push(
      `Ledger rows with no file on disk: ${plan.orphaned.length} (${plan.orphaned.join(", ")})`,
    );
  }
  const neverApplied = plan.superseded.filter((f) => !plan.supersededApplied.includes(f));
  if (plan.supersededApplied.length > 0) {
    lines.push(
      `SKIPPED by ${ORDER_OVERRIDES_FILE}, but APPLIED here earlier: ${plan.supersededApplied.length} ` +
        `(${plan.supersededApplied.join(", ")}). Skipping a file does not undo it.`,
    );
  }
  if (neverApplied.length > 0) {
    lines.push(
      `SKIPPED by ${ORDER_OVERRIDES_FILE} (never applied): ${neverApplied.length} ` +
        `(${neverApplied.join(", ")}). Without a ledger row, so a real run records one with ` +
        `applied_by='backfill': ${plan.supersededUnrecorded.length > 0 ? plan.supersededUnrecorded.join(", ") : "none"}.`,
    );
  }
  lines.push("");
  if (plan.pending.length === 0) {
    lines.push("Would apply: NOTHING. The ledger already accounts for every file on disk.");
  } else {
    lines.push(`Would apply ${plan.pending.length} migration(s), IN THIS ORDER:`);
    plan.pending.forEach((f, idx) => {
      const cls = classify(f);
      const shape =
        cls.kind === "refuse"
          ? `REFUSED — ${cls.reason}`
          : `shape=${cls.kind}${cls.postconditions.trim() ? " +postconditions" : ""}`;
      lines.push(`  ${String(idx + 1).padStart(3, " ")}. ${f}   [${shape}]`);
    });
  }
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────

/**
 * True only when this module is the process entry point. The test suite imports
 * this file for its pure functions; without this it would apply migrations.
 */
const RUN_DIRECTLY =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

/** `--apply-unproven a.sql,b.sql` — an explicit list, never a mode. */
export function parseApplyUnproven(argv: readonly string[]): string[] {
  const idx = argv.indexOf("--apply-unproven");
  if (idx === -1) return [];
  const raw = argv[idx + 1];
  if (!raw || raw.startsWith("--")) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

async function main(): Promise<never> {
  const dryRun = process.argv.includes("--dry-run");
  const applyUnproven = parseApplyUnproven(process.argv);
  if (process.argv.includes("--apply-unproven") && applyUnproven.length === 0) {
    console.error(
      "::error::apply-migrations: --apply-unproven needs a comma-separated list " +
        "of filenames. It is deliberately not a bare switch: replaying a " +
        "migration that WAS in fact applied is the destructive direction, and " +
        "nothing in the ledger can tell an applied backfill row from an " +
        "unapplied one — so a human names the files.",
    );
    process.exit(2);
  }

  // ── The declared apply-order overrides — read and checked BEFORE anything ──
  // reaches a network. A stale entry (a file renamed or deleted since it was
  // declared) is an environment failure, not a reason to fall back to byte
  // order: a chain that silently went back to byte order replays the very
  // precondition refusals the entries exist to prevent.
  let overrides: OrderOverride[];
  try {
    overrides = readOrderOverrides();
    orderMigrations(listMigrationFiles(), overrides);
  } catch (err) {
    console.error(
      `::error::apply-migrations: the declared apply-order overrides in ` +
        `${join(MIGRATIONS_DIR, ORDER_OVERRIDES_FILE)} were refused: ${(err as Error).message}`,
    );
    process.exit(2);
  }
  let shared: SharedPrefix[];
  try {
    shared = readSharedPrefixes();
  } catch (err) {
    console.error(`::error::apply-migrations: the list of shared numbers was refused: ${(err as Error).message}`);
    process.exit(2);
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ACCESS_TOKEN =
    process.env.SUPABASE_PROJECT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN;

  if (!SUPABASE_URL) {
    console.error(
      "::error::apply-migrations: SUPABASE_URL is not set. There is no target " +
        "to resolve a project ref from, and an unresolvable target is not a " +
        "safe target. This is a failure, not a skip.",
    );
    process.exit(2);
  }
  if (!ACCESS_TOKEN) {
    console.error(
      "::error::apply-migrations: no Supabase Management API token. Set " +
        "SUPABASE_PROJECT_TOKEN (the name this repo's CI already uses, " +
        "configured on the 'ci-nonprod-supabase' environment) or " +
        "SUPABASE_ACCESS_TOKEN. This script does NOT degrade to a skip when " +
        "the token is absent: a migration apply that silently did not happen " +
        "is the entire defect it exists to fix.",
    );
    process.exit(2);
  }

  const projectRef = new URL(SUPABASE_URL).hostname.split(".")[0];
  const endpoint = `https://api.supabase.com/v1/projects/${projectRef}/database/query`;

  async function query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: sql }),
    });
    if (!res.ok) {
      throw new Error(`Management API ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as T[];
  }

  console.log(
    `apply-migrations: canonical tree ${MIGRATIONS_DIR}\n` +
      `                  target project ${projectRef}\n` +
      `                  mode ${dryRun ? "DRY RUN (writes nothing)" : "APPLY"}`,
  );

  // ── The ledger must exist — but it is itself a migration ─────────────────
  //
  // BOOTSTRAP. The ledger is created by a migration, so on a database that has
  // never seen it there is a cycle: the applier will not run without the
  // ledger, and only the applier applies the migration that creates it. An
  // earlier version exited 2 here, which made a fresh database impossible to
  // bootstrap by any route except the manual hand-application this script
  // exists to abolish.
  //
  // A MISSING TABLE and an UNREADABLE one are different facts and get
  // different handling. 42P01 (undefined_table) means "not bootstrapped yet",
  // which is a legitimate starting state. Anything else — permissions, a
  // network failure, a malformed response — is still fatal, because then we
  // genuinely cannot establish what has been applied.
  let ledger: LedgerRow[];
  let bootstrapping = false;
  try {
    ledger = await query<LedgerRow>(
      `select filename, checksum, applied_by from ${LEDGER_TABLE} order by filename`,
    );
  } catch (err) {
    const msg = (err as Error).message ?? "";
    // Postgres 42P01, surfaced through the Management API's message body.
    const missingTable =
      msg.includes("42P01") ||
      /relation .*schema_migration_ledger.* does not exist/i.test(msg);
    if (!missingTable) {
      console.error(
        `::error::apply-migrations: could not read ${LEDGER_TABLE}: ` +
          `${msg}\n` +
          `This is NOT the not-yet-bootstrapped case (that reports 42P01). The ` +
          `ledger is what makes this script idempotent and what makes an apply ` +
          `RECORDED, and we cannot currently read it — so we cannot say what has ` +
          `been applied. Refusing rather than guessing.`,
      );
      process.exit(2);
    }
    bootstrapping = true;
    ledger = [];
  }

  const stopIfHeld = async (pending: readonly string[]): Promise<void> => {
    let hold = releaseHold(pending, ledger);
    if (hold === null && pending.length > 0) {
      // The catalog is asked as well, because a ledger can be missing or rebuilt.
      try {
        const present = await query<{ filename: string }>(PR827_OBJECTS_SQL);
        hold = releaseHold(pending, ledger, present.map((r) => r.filename));
      } catch (err) {
        console.error(`::error::apply-migrations: could not read whether this database holds PR 827's history: ${(err as Error).message}`);
        process.exit(2);
      }
    }
    if (hold === null) return;
    console.error(`::error::apply-migrations: ${hold}`);
    process.exit(1);
  };

  /** Owner decision D3. What is wrong with the switch, or null. `when` says what had already been written. */
  const trialFeeRuleProblem = async (when: string): Promise<{ text: string; exit: 1 | 2 } | null> => {
    try {
      const [table] = await query<{ present: boolean }>(FLAG_TABLE_SQL);
      if (typeof table?.present !== "boolean") throw new Error("the database gave no answer");
      if (!table.present || (await query(TRIAL_FEE_RULE_SQL)).length === 0) return null;
    } catch (err) {
      return { exit: 2, text: `could not read whether ${TRIAL_FEE_RULE} is on: ${(err as Error).message}. ${when}` };
    }
    return {
      exit: 1,
      text:
        `the switch ${TRIAL_FEE_RULE} is on here. ${when} Owner decision D3 keeps PR 827's trial fee rule off ` +
        "in this release, because bookings made under it cannot be paid out. Find out who turned it on, and look for bookings with " +
        "hold_booking_commission, before turning it off. See D3 in docs/qualification/migration-crosswalk-dec18/README.md.",
    };
  };
  const stopIfTrialFeeRuleIsOn = async (when: string): Promise<void> => {
    const problem = await trialFeeRuleProblem(when);
    if (problem === null) return;
    console.error(`::error::apply-migrations: ${problem.text}`);
    process.exit(problem.exit);
  };

  const stopIfOrderIsUndefined = (pending: readonly string[], known: readonly string[]): void => {
    const problems = assertUnambiguousOrder(pending, known, shared);
    if (problems.length === 0) return;
    console.error("::error::apply-migrations: the pending set has no defined order.");
    for (const p of problems) console.error(`  ✖ ${p}`);
    process.exit(1);
  };

  const send = async (filename: string, statement: string, phase: "apply" | "postcondition"): Promise<void> => {
    await query(phase === "apply" ? guardAgainstSecondPlanner(filename, statement) : statement);
    console.log(
      phase === "apply"
        ? `  → ${filename}: applied + recorded (one transaction)`
        : `  → ${filename}: postconditions verified (separate transaction)`,
    );
  };

  let written = "Nothing was applied.";
  if (bootstrapping) {
    const readFile = (f: string) => readFileSync(join(MIGRATIONS_DIR, f), "utf8");
    const bootstrapFile = listMigrationFiles().find((f) =>
      readFile(f).includes("CREATE TABLE IF NOT EXISTS public.schema_migration_ledger"),
    );
    if (!bootstrapFile) {
      console.error(
        `::error::apply-migrations: ${LEDGER_TABLE} does not exist and no migration ` +
          `in ${MIGRATIONS_DIR} creates it. The ledger cannot be bootstrapped, and ` +
          `without it nothing can be applied as RECORDED.`,
      );
      process.exit(2);
    }

    if (dryRun) {
      console.log(
        `\nBOOTSTRAP REQUIRED — ${LEDGER_TABLE} does not exist on this project.\n` +
          `  An apply run would first apply ${bootstrapFile} alone, then re-read the\n` +
          `  ledger and continue. Nothing else can be applied before that, because\n` +
          `  there would be nowhere to record it. Before that it asks whether the database\n` +
          `  or this tree holds PR 827's history, and stops if so (releaseHold).\n` +
          `\n  This is a dry run, so nothing was written. Exiting 0: "not bootstrapped\n` +
          `  yet" is a state to report, not a failure to fix.`,
      );
      process.exit(0);
    }

    // All of this comes before the ledger itself is written. 2254 gives both files of a documented
    // number a receipt, so after it they are not pending. A pair that may be applied together is.
    const excused = new Set(shared.filter((s) => !s.apply_together).flatMap((s) => s.files));
    const everyFile = listMigrationFiles();
    stopIfOrderIsUndefined(orderMigrations(everyFile, overrides).filter((f) => !excused.has(f)), everyFile);
    await stopIfHeld(everyFile);
    await stopIfTrialFeeRuleIsOn(written);
    console.log(
      `\n${LEDGER_TABLE} does not exist — bootstrapping with ${bootstrapFile} before anything else.`,
    );
    const bootOutcomes = await runPlan(
      [bootstrapFile],
      readFile,
      send,
      {
        appliedBy: process.env.GITHUB_ACTIONS ? "ci" : "manual",
        notes: "bootstrap: created the ledger it records itself in",
      },
    );
    const bootBad = bootOutcomes.find((o) => o.status !== "applied");
    if (bootBad) {
      console.error(
        `::error::apply-migrations: bootstrap of ${bootstrapFile} ${bootBad.status}. ` +
          `${bootBad.detail ?? ""} Nothing else was attempted.`,
      );
      process.exit(decideExitCode(bootOutcomes));
    }
    written = `Only ${bootstrapFile}, which creates the ledger, was applied.`;
    // Re-read: the ledger now exists AND has backfilled itself, so the normal
    // proven/unproven classification below applies from here as usual.
    ledger = await query<LedgerRow>(
      `select filename, checksum, applied_by from ${LEDGER_TABLE} order by filename`,
    );
  }

  let files: string[];
  try {
    files = listMigrationFiles();
  } catch (err) {
    console.error(
      `::error::apply-migrations: cannot read ${MIGRATIONS_DIR}: ${(err as Error).message}`,
    );
    process.exit(2);
  }

  const read = (f: string) => readFileSync(join(MIGRATIONS_DIR, f), "utf8");
  const onDisk: MigrationOnDisk[] = files.map((filename) => ({
    filename,
    sql: read(filename),
  }));

  const plan = planApply(onDisk, ledger, applyUnproven, overrides);

  const forcedSkipped = applyUnproven.filter((f) => plan.superseded.includes(f));
  if (forcedSkipped.length > 0) {
    console.error(
      `::error::apply-migrations: --apply-unproven names ${forcedSkipped.join(", ")}, which ` +
        `${ORDER_OVERRIDES_FILE} declares SKIPPED: never applied, because the files that ` +
        "supersede it reach the state it was meant to. Remove the skip entry deliberately " +
        "(with a measurement) before asking for this.",
    );
    process.exit(2);
  }

  const unknownForced = applyUnproven.filter((f) => !plan.pending.includes(f));
  if (unknownForced.length > 0) {
    console.error(
      `::error::apply-migrations: --apply-unproven names ${unknownForced.length} ` +
        `file(s) that are not unproven-and-on-disk: ${unknownForced.join(", ")}. ` +
        "Either the filename is wrong, the file is not in the canonical tree, or " +
        "its ledger row is already proof of an apply. Refusing rather than " +
        "silently applying a different set than was asked for.",
    );
    process.exit(2);
  }

  // ── Drift: the ledger says applied, the file says something else. ─────────
  if (plan.drifted.length > 0) {
    console.error(
      "::error::apply-migrations: the ledger records these files as applied, " +
        "but their contents on disk no longer match the recorded checksum. The " +
        "SQL that ran and the SQL in this commit are not the same text, so the " +
        "live schema cannot be derived from the tree. Re-applying is NOT a safe " +
        "repair (a migration is not necessarily re-runnable). Reconcile by hand.",
    );
    for (const d of plan.drifted) {
      console.error(`  ✖ ${d.filename}\n      ledger ${d.ledger}\n      disk   ${d.disk}`);
    }
    console.error(
      "\nNOTE ON THE ALGORITHM, because a mismatch here is as likely to be a " +
        "backfill disagreement as a real edit: this script writes and compares " +
        "the SHA-256 of the file's exact bytes, lowercase hex. A backfill that " +
        "used a different digest will look exactly like drift.",
    );
    process.exit(1);
  }

  stopIfOrderIsUndefined(plan.pending, [...files, ...ledger.map((r) => r.filename)]);

  const classify = (f: string) => classifyMigration(read(f), f);

  // Every run that gets this far states the overrides it applied — dry or not,
  // and whether or not either file of an entry is pending.
  console.log(
    `\nApply-order overrides (${ORDER_OVERRIDES_FILE}): ${overrides.length} declared, each ` +
      `applied to the whole ${files.length}-file chain before the pending set was taken:`,
  );
  for (const line of describeOrderOverrides(
    orderMigrations(files, overrides),
    overrides,
    new Set(plan.pending),
    new Set(plan.supersededUnrecorded),
    new Set(plan.supersededApplied),
  )) {
    console.log(`  ↪ ${line}`);
  }

  // Leaving 4383 out takes nothing back where it has already run.
  const reopened = serviceGrantConflicts(plan.supersededApplied, ledger);
  if (reopened.length) {
    console.log(
      `::warning::apply-migrations: 4383 ran on this database, which also records ${reopened.join(", ")}. It may have ` +
        "given back the server privileges those files remove. See \"Where 4383 has already run\" in " +
        "docs/qualification/migration-crosswalk-dec18/README.md.",
    );
  }

  if (dryRun) {
    console.log("");
    console.log(formatDryRun(plan, classify));
    console.log("");
  }

  // Keep the full dry-run inventory available, but stop before any pending
  // migration or skip receipt can be written in a conflicting history.
  const conflicts = serviceGrantConflicts(plan.pending, ledger);
  if (conflicts.length) {
    console.error(
      "::error::apply-migrations: 4383 would restore direct privileges withdrawn by " +
      conflicts.join(", ") + ". Reconcile the access policy and migration history before applying this batch. See docs/qualification/ci-ledger-dec18.md.",
    );
    process.exit(1);
  }

  // The same place, for the same reason: also before the skip receipts.
  await stopIfHeld(plan.pending);
  await stopIfTrialFeeRuleIsOn(written);

  if (dryRun) {
    const refusals = plan.pending.filter((f) => classify(f).kind === "refuse");
    if (refusals.length > 0) {
      console.error(
        `::error::apply-migrations --dry-run: ${refusals.length} pending file(s) ` +
          "would be REFUSED (see above). A dry run that reports a refusal is a " +
          "failure, not an advisory: the real run would stop at the same file.",
      );
      process.exit(1);
    }
    console.log(
      `apply-migrations --dry-run PASSED — ${plan.pending.length} pending, ` +
        `${plan.skipped.length} already recorded, nothing written.`,
    );
    process.exit(0);
  }

  if (plan.unproven.length > 0) {
    console.log(
      `\napply-migrations NOTE: ${plan.unproven.length} file(s) have a ledger row ` +
        "that is NOT proof of an apply (2254 seeded them with " +
        "applied_by='backfill' and no real checksum, and its own table comment " +
        "says those rows assert only that the filename existed). They are not " +
        "applied here, because replaying a migration that DID run is the " +
        "destructive direction and the ledger cannot tell the two apart. " +
        "`audit:schema` and `check:missing-live-columns` answer whether their " +
        "objects are actually present; apply a specific one with " +
        "--apply-unproven <file>.",
    );
  }

  // A SKIPPED file with no ledger row gets 2254's backfill row — the filename
  // exists, nothing ran — so the ledger accounts for every file on disk. Each
  // is its own statement with ON CONFLICT DO NOTHING, so an existing row (on
  // portava-ci, 2137's own backfill row) is never touched.
  for (const o of overrides.filter(isSkipOverride)) {
    if (!plan.supersededUnrecorded.includes(o.skip)) continue;
    try {
      await query(buildSkipRecordStatement(o));
    } catch (err) {
      console.error(
        `::error::apply-migrations: could not record the skipped ${o.skip} in ${LEDGER_TABLE}: ` +
          `${(err as Error).message}. Nothing else was attempted.`,
      );
      process.exit(1);
    }
    console.log(`  → ${o.skip}: SKIPPED (${ORDER_OVERRIDES_FILE}); recorded applied_by='backfill' — never applied`);
  }

  if (plan.pending.length === 0) {
    console.log(
      `apply-migrations: NOTHING TO DO — ${plan.skipped.length} canonical ` +
        "migration(s) carry a ledger row that proves they were applied, and no " +
        "file lacks a row. This is what a re-run looks like; the script is " +
        "idempotent by construction, because every proven file is skipped by name.",
    );
    process.exit(0);
  }

  const appliedBy = process.env.GITHUB_ACTIONS ? "ci" : "manual";
  const notes = [
    "scripts/src/apply-migrations.ts",
    process.env.GITHUB_SHA ? `sha=${process.env.GITHUB_SHA}` : null,
    process.env.GITHUB_RUN_ID ? `run=${process.env.GITHUB_RUN_ID}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  console.log(`\nApplying ${plan.pending.length} migration(s), in canonical order:`);
  for (const f of plan.pending) console.log(`  · ${f}`);
  console.log("");

  const outcomes = await runPlan(
    plan.pending,
    read,
    send,
    { appliedBy, notes },
  );

  const code = decideExitCode(outcomes);
  const bad = outcomes.find((o) => o.status !== "applied");
  if (bad) {
    console.error("");
    console.error(
      `::error::apply-migrations STOPPED at ${bad.filename} (${bad.status}). ` +
        `${bad.detail ?? ""}\n` +
        "Later migrations were NOT attempted, on purpose: they routinely " +
        "depend on earlier ones, and applying past a failure invents a schema " +
        "state no environment has ever had.",
    );
    if (bad.status === "postcondition-failed") {
      console.error(
        `  NOTE: ${bad.filename} DID apply and IS recorded in the ledger — that ` +
          "transaction committed. What failed is the file's own assertion about " +
          "the persisted result. Do not look for a rollback; look at the " +
          "assertion and at what the migration actually produced.",
      );
    }
    const appliedCount = outcomes.filter((o) => o.status === "applied").length;
    console.error(
      `  applied before the stop : ${appliedCount}\n` +
        `  not attempted           : ${plan.pending.length - outcomes.length}`,
    );
    // A second error, if there is one. The stop above stays the first thing to look at, and its exit code stands.
    const feeRule = await trialFeeRuleProblem("The run had already stopped, as reported above.");
    if (feeRule !== null) console.error(`::error::apply-migrations: also, ${feeRule.text}`);
  } else {
    // A file of this batch could have turned it on.
    await stopIfTrialFeeRuleIsOn(`All ${outcomes.length} pending file(s) had been applied and recorded.`);
    console.log(
      `\napply-migrations PASSED — ${outcomes.length} migration(s) applied and ` +
        `recorded in ${LEDGER_TABLE}, each in one transaction with its ledger row.`,
    );
  }
  process.exit(code);
}

if (RUN_DIRECTLY) {
  // THE TARGET GUARD. The first thing this PROCESS does, and it is awaited
  // before main() so no client is constructed and no query is issued until the
  // allowlist has been asserted. See "TARGET GUARD" in the header for why this
  // is a dynamic entry-point import rather than a static first import, and for
  // the invariant that keeps the two equivalent.
  await import("../../artifacts/api-server/src/lib/ciSupabaseGuard.mjs");
  await main();
}
