/**
 * Canonical VALUE vocabulary — what a column is allowed to CONTAIN.
 *
 * THE DEFECT CLASS THIS EXISTS FOR
 * --------------------------------
 * `lib/canonicalSchema.ts` models which COLUMNS a table has. That catches
 * `places.country`. It cannot catch this:
 *
 *     .from("trips").eq("status", "in_progress")
 *
 * `trips.status` is a real column. `in_progress` is not a label of the
 * `trip_status` enum (draft | planning | upcoming | active | completed |
 * cancelled | archived). Postgres does not match zero rows for an unknown enum
 * literal — it REJECTS the cast, 22P02, and PostgREST fails the WHOLE request.
 * The read returns an error object rather than throwing, so a surrounding
 * `try/catch` never fires and a `{ data }` destructure quietly yields
 * `undefined`. The feature is then permanently, silently empty.
 *
 * The CHECK-constrained TEXT variant is quieter still: no error at all, the
 * predicate simply matches nothing, forever.
 *
 * WHY NO TEST COULD SEE IT
 * ------------------------
 * Every fake Supabase client in this repo implements `eq` as
 * `filters.push(r => r[col] === val)`. It answers *"does my fixture's value
 * appear in what you passed?"* — never *"is what you passed a real label of
 * that column?"*. So a fixture written from a fiction PINS the fiction: a 2026-
 * 09-05 audit found three tests that were load-bearing (mutate the production
 * literal and they go RED) on values the database rejects outright. Passing
 * tests and load-bearing tests are both insufficient. The double has to be able
 * to fail the way the database fails — or, as here, something has to check the
 * literals against the schema instead of against the double.
 *
 * WHY `src/lib/database.types.ts` IS NOT THE SOURCE
 * -------------------------------------------------
 * It OVER-reports: it carries union members the live enums do not have (e.g.
 * `"suspended"` for account status). Believing it is how several of these
 * literals were written in the first place. The truth is the baseline dump plus
 * every migration that alters a type or a constraint — the same source
 * `lib/canonicalSchema.ts` uses, for the same reason: it needs no network, no
 * credentials, and cannot be starved by a flaky live-DB lane.
 *
 * FAILURE POSTURE — over-permissive on purpose
 * --------------------------------------------
 * A false failure here blocks unrelated work, so every ambiguity resolves
 * toward "allowed":
 *   - a column with no enum type and no parseable CHECK is NOT modelled, and
 *     nothing is ever flagged against it;
 *   - `ALTER TYPE … ADD VALUE` is unioned in regardless of the `IF NOT EXISTS`
 *     / `DO $$` guard around it;
 *   - when two CHECKs constrain one column the real vocabulary is their
 *     INTERSECTION, but this model takes the UNION — the wider, safer set;
 *   - a `DROP CONSTRAINT` with no replacement removes the vocabulary entirely,
 *     so the column stops being judged.
 * The cost is stated rather than hidden: this cannot catch a literal that is
 * legal in the declared schema but absent from the live one. `audit:schema`
 * owns that.
 */
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { splitStatements, stripSqlComments } from "./canonicalSchema.js";

export interface CanonicalVocabulary {
  /** `table.column` -> the set of values the repo declares it may hold. */
  values: Map<string, Set<string>>;
  /** `table.column` -> how that vocabulary was derived, for the report. */
  origin: Map<string, string>;
  /** Provenance. */
  sources: { baseline: string; migrationFiles: number };
}

const CREATE_TYPE_ENUM_RE =
  /CREATE\s+TYPE\s+(?:public\.)?"?([A-Za-z0-9_]+)"?\s+AS\s+ENUM\s*\(([^)]*)\)/gi;
const ALTER_TYPE_ADD_RE =
  /ALTER\s+TYPE\s+(?:public\.)?"?([A-Za-z0-9_]+)"?\s+ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'([^']*)'/gi;
const CREATE_TABLE_RE =
  /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:public|auth|storage)\.)?"?([A-Za-z0-9_]+)"?\s*\(/i;
const ALTER_TARGET_RE =
  /^\s*ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:public\.)?"?([A-Za-z0-9_]+)"?/i;
const CLAUSE_ADD_COLUMN_RE =
  /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z0-9_]+)"?\s+((?:public\.)?"?[A-Za-z0-9_]+"?)/gi;
const CLAUSE_ALTER_COLUMN_TYPE_RE =
  /\bALTER\s+(?:COLUMN\s+)?"?([A-Za-z0-9_]+)"?\s+(?:SET\s+DATA\s+)?TYPE\s+((?:public\.)?"?[A-Za-z0-9_]+"?)/gi;
const ADD_CONSTRAINT_CHECK_RE =
  /\bADD\s+CONSTRAINT\s+"?([A-Za-z0-9_]+)"?\s+CHECK\s*\(/gi;
const DROP_CONSTRAINT_RE =
  /\bDROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?"?([A-Za-z0-9_]+)"?/gi;
const INLINE_CONSTRAINT_CHECK_RE =
  /\bCONSTRAINT\s+"?([A-Za-z0-9_]+)"?\s+CHECK\s*\(/gi;

/** Reserved words that begin a table-level constraint line, not a column. */
const CONSTRAINT_STARTERS = new Set([
  "constraint", "primary", "unique", "foreign", "check", "exclude", "like", "partition",
]);

function normalizeType(raw: string): string {
  return raw.replace(/^public\./i, "").replace(/"/g, "").toLowerCase();
}

/**
 * Read the balanced parenthesised expression that starts at `open` (the index
 * of its `(`). Returns the inside, or null if it never closes.
 */
function balanced(sql: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * Pull `col -> labels` out of one CHECK expression body.
 *
 * Recognises the two forms Postgres and this repo write:
 *   col = ANY (ARRAY['a'::text, 'b'::text])     — pg_dump's normalisation
 *   col IN ('a', 'b')                            — how migrations are written
 *
 * Anything else (a range, a regex, a cross-column predicate, a subquery) yields
 * nothing, which correctly leaves the column unmodelled rather than asserting a
 * vocabulary this parser did not understand.
 */
/**
 * Drop SQL line comments, so a comment cannot truncate a value list.
 *
 * THE BUG THIS FIXES, measured 2026-09-06. The IN-list matcher below captures
 * with `IN\s*\(([^)]*)\)`, which stops at the FIRST `)`. Migration 2250 writes:
 *
 *     CHECK (moderation_status IN (
 *       -- §36 MediaModerationStatus (canonical)
 *       'processing','active','limited','rejected','removed','owner_deleted',
 *       -- legacy shipped values (0191), kept for existing rows
 *       'pending','approved','flagged'
 *     ))
 *
 * The `)` inside "(canonical)" closed the capture, the captured fragment held no
 * quoted values, and the ENTIRE constraint was discarded in silence. So
 * media_assets.moderation_status kept the baseline's `pending | approved |
 * flagged | rejected` — a constraint 2250 had already DROPPED — and 'active',
 * the canonical promoted state, read as dead. Proven both ways: the same text
 * parses to nothing with the comments and to all nine values without them.
 *
 * This is not a write-side problem; it silently mis-scoped the FILTER side too,
 * for every constraint written in this style. Comments are stripped before any
 * matching rather than the regexes being made cleverer, because the failure was
 * a comment being treated as SQL, not a parenthesis being hard to match.
 *
 * `--` INSIDE a string literal is not a comment: `CHECK (x IN ('a--b'))` is a
 * legal value. The scan therefore tracks single-quoted literals, including the
 * doubled-quote escape ('' inside a literal), and only strips outside them.
 */
export function stripSqlLineComments(sql: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (inStr) {
      out += c;
      if (c === "'") {
        if (sql[i + 1] === "'") { out += "'"; i++; continue; }  // '' escape
        inStr = false;
      }
      continue;
    }
    if (c === "'") { inStr = true; out += c; continue; }
    if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    out += c;
  }
  return out;
}

/** True when `OR` appears at parenthesis depth 0 of `body`, outside string literals. */
function hasTopLevelOr(body: string): boolean {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (inStr) { if (c === "'") { if (body[i + 1] === "'") { i++; continue; } inStr = false; } continue; }
    if (c === "'") { inStr = true; continue; }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /[Oo]/.test(c) && /^or\b/i.test(body.slice(i, i + 3)) && (i === 0 || /[\s)]/.test(body[i - 1]!))) {
      return true;
    }
  }
  return false;
}

export function vocabularyFromCheck(rawBody: string): Map<string, Set<string>> {
  const body = stripSqlLineComments(rawBody);
  const out = new Map<string, Set<string>>();
  // A CHECK whose expression is a top-level disjunction — `state IN ('a','b')
  // OR significance IS NOT NULL` — does not confine the column to that
  // in-list; the list is one branch of a rule about several columns. Reading
  // it as a vocabulary would reject every value the OTHER branch admits (that
  // is exactly what 2320's memory_episodes_eligibility_check did to
  // 'confirmed'). Such a constraint contributes no vocabulary. A conjunction
  // (`… AND other IS NOT NULL`) still confines the column, and is kept.
  if (hasTopLevelOr(body)) return out;
  const add = (col: string, vals: string[]): void => {
    if (vals.length === 0) return;
    if (!out.has(col)) out.set(col, new Set());
    for (const v of vals) out.get(col)!.add(v);
  };
  for (const m of body.matchAll(
    /"?([A-Za-z0-9_]+)"?\s*=\s*ANY\s*\(\s*\(?\s*ARRAY\s*\[([^\]]*)\]/gi,
  )) {
    add(m[1]!, [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1]!.replace(/''/g, "'")));
  }
  for (const m of body.matchAll(/"?([A-Za-z0-9_]+)"?\s+IN\s*\(([^)]*)\)/gi)) {
    add(m[1]!, [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1]!.replace(/''/g, "'")));
  }
  return out;
}

function listSqlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...listSqlFiles(p));
    else if (e.endsWith(".sql")) out.push(p);
  }
  return out;
}

interface Model {
  /** enum type name -> labels */
  enums: Map<string, Set<string>>;
  /** `table.column` -> declared SQL type (lower-cased, schema-stripped) */
  columnTypes: Map<string, string>;
  /** `table.column` -> constraintName -> labels */
  checks: Map<string, Map<string, Set<string>>>;
  /** constraintName -> `table.column` it constrained, so DROP can find it */
  constraintOwner: Map<string, Set<string>>;
}

function absorbEnums(sql: string, model: Model): void {
  for (const m of sql.matchAll(CREATE_TYPE_ENUM_RE)) {
    const name = m[1]!;
    const labels = [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) =>
      x[1]!.replace(/''/g, "'"),
    );
    if (!model.enums.has(name)) model.enums.set(name, new Set());
    for (const l of labels) model.enums.get(name)!.add(l);
  }
  // Absorbed unconditionally: an ADD VALUE inside a `DO $$ … $$` guard still
  // means the label MAY exist, and over-inclusion is the safe direction.
  for (const m of sql.matchAll(ALTER_TYPE_ADD_RE)) {
    if (!model.enums.has(m[1]!)) model.enums.set(m[1]!, new Set());
    model.enums.get(m[1]!)!.add(m[2]!);
  }
}

function recordCheck(
  model: Model,
  table: string,
  constraintName: string,
  body: string,
): void {
  for (const [col, vals] of vocabularyFromCheck(body)) {
    const key = `${table}.${col}`;
    if (!model.checks.has(key)) model.checks.set(key, new Map());
    model.checks.get(key)!.set(constraintName, vals);
    if (!model.constraintOwner.has(constraintName)) {
      model.constraintOwner.set(constraintName, new Set());
    }
    model.constraintOwner.get(constraintName)!.add(key);
  }
}

/** Parse `CREATE TABLE t ( … )` bodies for column types and inline CHECKs. */
function absorbCreateTables(sql: string, model: Model): void {
  const lines = sql.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = CREATE_TABLE_RE.exec(lines[i]!);
    if (!m) continue;
    const table = m[1]!;
    const openIdx = lines[i]!.indexOf("(");
    let rest = lines[i]!.slice(openIdx) + "\n";
    let depth = 0;
    let closed = false;
    for (const ch of rest) {
      if (ch === "(") depth++;
      else if (ch === ")") { depth--; if (depth === 0) { closed = true; break; } }
    }
    let j = i;
    while (!closed && ++j < lines.length) {
      rest += lines[j]! + "\n";
      depth = 0;
      let seen = false;
      for (const ch of rest) {
        if (ch === "(") { depth++; seen = true; }
        else if (ch === ")") { depth--; if (seen && depth === 0) { closed = true; break; } }
      }
    }
    const body = balanced(rest, rest.indexOf("("));
    if (body === null) { i = j; continue; }

    // A table the model already knows is not created again. Postgres makes
    // `CREATE TABLE IF NOT EXISTS` a no-op on an existing table, and a plain
    // CREATE TABLE of one would have failed the migration — either way the
    // statement's column CHECKs are not what the live table carries. The
    // case that matters is every migration sorting before the baseline's
    // cutover (`0041_trip_crew_location.sql` creates trip_crew_location_events
    // with the labels that were later renamed): the baseline already holds
    // the table's real shape, and re-registering the old inline CHECK under
    // the same default name would overwrite it with history.
    let known = false;
    for (const key of model.columnTypes.keys()) {
      if (key.startsWith(`${table}.`)) { known = true; break; }
    }
    if (known) { i = j; continue; }

    // Split on top-level commas into column / constraint definitions.
    const parts: string[] = [];
    let cur = "";
    let d = 0;
    for (const ch of body) {
      if (ch === "(") d++;
      else if (ch === ")") d--;
      if (ch === "," && d === 0) { parts.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);

    for (const raw of parts) {
      const line = raw.trim();
      if (!line) continue;
      const first = line.split(/\s+/)[0]!.replace(/"/g, "").toLowerCase();
      if (CONSTRAINT_STARTERS.has(first)) {
        INLINE_CONSTRAINT_CHECK_RE.lastIndex = 0;
        const cm = INLINE_CONSTRAINT_CHECK_RE.exec(line);
        if (cm) {
          const inner = balanced(line, line.indexOf("(", cm.index));
          if (inner !== null) recordCheck(model, table, cm[1]!, inner);
        }
        continue;
      }
      const cm = /^"?([A-Za-z0-9_]+)"?\s+((?:public\.)?"?[A-Za-z0-9_]+"?)/.exec(line);
      if (!cm) continue;
      model.columnTypes.set(`${table}.${cm[1]!}`, normalizeType(cm[2]!));
      // A CHECK written INSIDE the column definition (`state text NOT NULL
      // DEFAULT 'candidate' CHECK (state IN (…))`) is the column's vocabulary
      // just as much as a table-level `CONSTRAINT … CHECK` is. Until
      // 2026-10-06 it was invisible here, so a column whose only other CHECK
      // was a compound eligibility rule (2320's memory_episodes.state) was
      // modelled from the wrong constraint. Postgres names an anonymous
      // column CHECK `<table>_<column>_check`; recording it under that name
      // lets a later DROP CONSTRAINT / ADD CONSTRAINT of that name be
      // honoured exactly like a table-level one.
      const inlineCheck = /\bCHECK\s*\(/i.exec(line);
      if (inlineCheck) {
        const inner = balanced(line, line.indexOf("(", inlineCheck.index));
        if (inner !== null) recordCheck(model, table, `${table}_${cm[1]!}_check`, inner);
      }
    }
    i = j;
  }
}

/**
 * Statements to apply, with `DO $$ … $$` blocks flattened into the statements
 * they contain.
 *
 * THIS IS NOT A NICETY. The repo's idiom for an idempotent constraint change is
 *
 *     DO $$ BEGIN
 *       ALTER TABLE t DROP CONSTRAINT IF EXISTS c;
 *       ALTER TABLE t ADD CONSTRAINT c CHECK (col IN (…));
 *     END $$;
 *
 * and `splitStatements` deliberately keeps a `$$` body intact so its inner
 * semicolons do not split the outer statement. The result is one statement
 * beginning `DO`, which `ALTER_TARGET_RE` (anchored at `^\s*ALTER TABLE`) never
 * matches — so every widening written in that idiom was invisible and the model
 * kept reporting the PRE-migration vocabulary.
 *
 * That is not an over-permissive miss like the ones listed at the top of this
 * file; it is the one direction this check must never fail in. Migration 2302
 * widens `plan_attendance_events_event_type_check` to admit
 * 'suspicious_check_in' exactly this way, and without this flattening the check
 * called a live, correct, schema-legal literal DEAD and demanded it be
 * "repaired" into one nothing writes.
 *
 * Nesting is not attempted: `$$` bodies do not nest in this repo, and a `$$`
 * that never closes is left alone rather than guessed at.
 */
export function* flattenStatements(sql: string): Generator<string> {
  const emit = function* (stmt: string): Generator<string> {
    yield stmt;
    // ── AN `ALTER TABLE` GUARDED BY `IF … THEN` IS STILL AN ALTER TABLE ────────
    // ALTER_TARGET_RE is anchored at the start of a statement, and the repo's
    // idempotency idiom puts the DDL inside a conditional:
    //
    //     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE …) THEN
    //       ALTER TABLE media_assets ADD CONSTRAINT …_canonical_check
    //         CHECK (moderation_status IN (…));
    //     END IF;
    //
    // Splitting the $$ body yields ONE statement beginning `IF NOT EXISTS`, so
    // the anchor never matched and migration 2250's widening was invisible:
    // media_assets.moderation_status kept the baseline's four values — from a
    // constraint 2250 had already dropped — and 'active', the canonical promoted
    // state, was reported dead. Re-yielding from each embedded `ALTER TABLE`
    // gives the existing anchored parser a statement it can read, without
    // loosening the anchor itself (which would start matching ALTER inside
    // comments and strings).
    //
    // Over-yielding is safe: absorbAlters acts only on well-formed matches, and
    // a slice that parses to nothing contributes nothing.
    const re = /\bALTER\s+TABLE\b/gi;
    for (let m = re.exec(stmt); m; m = re.exec(stmt)) {
      if (m.index > 0) yield stmt.slice(m.index);
    }
  };
  for (const stmt of splitStatements(sql)) {
    yield* emit(stmt);
    let at = stmt.indexOf("$$");
    while (at !== -1) {
      const end = stmt.indexOf("$$", at + 2);
      if (end === -1) break;
      for (const inner of splitStatements(stmt.slice(at + 2, end))) yield* emit(inner);
      at = stmt.indexOf("$$", end + 2);
    }
  }
}

/** Apply `ALTER TABLE` statements: ADD COLUMN, ALTER COLUMN TYPE, ADD/DROP CONSTRAINT. */
function absorbAlters(sql: string, model: Model): void {
  for (const stmt of flattenStatements(sql)) {
    const target = ALTER_TARGET_RE.exec(stmt);
    if (!target) continue;
    const table = target[1]!;

    for (const m of stmt.matchAll(CLAUSE_ADD_COLUMN_RE)) {
      const key = `${table}.${m[1]!}`;
      if (!model.columnTypes.has(key)) model.columnTypes.set(key, normalizeType(m[2]!));
    }
    for (const m of stmt.matchAll(CLAUSE_ALTER_COLUMN_TYPE_RE)) {
      model.columnTypes.set(`${table}.${m[1]!}`, normalizeType(m[2]!));
    }
    // DROP before ADD: `DROP CONSTRAINT IF EXISTS x; ADD CONSTRAINT x CHECK(…)`
    // is the repo's idiom for widening, and it is frequently one statement.
    for (const m of stmt.matchAll(DROP_CONSTRAINT_RE)) {
      const owners = model.constraintOwner.get(m[1]!);
      if (!owners) continue;
      for (const key of owners) model.checks.get(key)?.delete(m[1]!);
    }
    for (const m of stmt.matchAll(ADD_CONSTRAINT_CHECK_RE)) {
      const openIdx = stmt.indexOf("(", m.index + m[0]!.length - 1);
      const inner = balanced(stmt, openIdx);
      if (inner !== null) recordCheck(model, table, m[1]!, inner);
    }
  }
}

/**
 * Build the value vocabulary from the baseline dump plus every migration,
 * replayed in the repo's own lexical order.
 */
export function buildCanonicalVocabulary(
  baselinePath: string,
  migrationDirs: string[],
): CanonicalVocabulary {
  const model: Model = {
    enums: new Map(),
    columnTypes: new Map(),
    checks: new Map(),
    constraintOwner: new Map(),
  };

  const baselineSql = stripSqlComments(readFileSync(baselinePath, "utf8"));
  absorbEnums(baselineSql, model);
  absorbCreateTables(baselineSql, model);
  absorbAlters(baselineSql, model);

  const files: string[] = [];
  for (const d of migrationDirs) files.push(...listSqlFiles(d));
  // Numeric prefix order, then name — the order check:migration-prefixes enforces.
  // The chain's order is a plain byte-wise comparison of the whole filename
  // (scripts/src/apply-migrations.ts, "THE ORDER"): `20260730_…` sorts BEFORE
  // `2290_…`. The numeric sort this used to apply put every dated file LAST,
  // so a dated file's CREATE TABLE re-registered the original narrow CHECK
  // after a later `2xxx_` migration had dropped and widened it — which is how
  // compass_conversation_messages.role "lost" 'system-event' (2996) and
  // compass_graph_nodes.node_type regained the kinds 2290 retired. Absorb in
  // apply order, and the last word is the migration that really had it.
  files.sort((a, b) => {
    const fa = a.split("/").pop() ?? a;
    const fb = b.split("/").pop() ?? b;
    return fa === fb ? 0 : fa < fb ? -1 : 1;
  });
  for (const f of files) {
    const sql = stripSqlComments(readFileSync(f, "utf8"));
    absorbEnums(sql, model);
    absorbCreateTables(sql, model);
    absorbAlters(sql, model);
    absorbComputedWidenings(sql, model);
  }

  const values = new Map<string, Set<string>>();
  const origin = new Map<string, string>();
  for (const [key, type] of model.columnTypes) {
    const labels = model.enums.get(type);
    if (labels && labels.size > 0) {
      values.set(key, new Set(labels));
      origin.set(key, `enum ${type}`);
    }
  }
  for (const [key, byName] of model.checks) {
    if (values.has(key)) continue; // an enum type is the stronger authority
    const union = new Set<string>();
    const names: string[] = [];
    for (const [name, vals] of byName) {
      names.push(name);
      for (const v of vals) union.add(v);
    }
    if (union.size === 0) continue; // every CHECK on it was dropped
    values.set(key, union);
    origin.set(key, `check ${names.sort().join(" + ")}`);
  }

  return {
    values,
    origin,
    sources: { baseline: baselinePath, migrationFiles: files.length },
  };
}

/** True when this column's value vocabulary is known well enough to judge. */
export function hasVocabulary(v: CanonicalVocabulary, table: string, column: string): boolean {
  return v.values.has(`${table}.${column}`);
}

/** True when `literal` is a declared value of `table.column` (or it is unmodelled). */
export function permits(
  v: CanonicalVocabulary,
  table: string,
  column: string,
  literal: string,
): boolean {
  const set = v.values.get(`${table}.${column}`);
  if (!set) return true; // decline to judge
  return set.has(literal);
}

const COMPUTED_CHECK_RE =
  /'ALTER\s+TABLE\s+(?:public\.)?([A-Za-z0-9_]+)\s+ADD\s+CONSTRAINT\s+([A-Za-z0-9_]+)\s+CHECK\s*\(([A-Za-z0-9_]+)\s+IN\s*\(%s\)\)'/gi;

/**
 * The widening whose list is computed (2983, 2985, 3996): the old labels are read out of the live constraint with
 * `regexp_matches(def, …)`, new ones join them as `UNION SELECT 'label'`, and `EXECUTE format('… IN (%s))', vals)`
 * writes the constraint again. Read as text it has no list, so its labels were called dead although the column holds
 * them. Only labels written out in the same `$tag$` block are added, only where the old ones are kept, and only to the
 * constraint of that name that is already modelled.
 */
function absorbComputedWidenings(sql: string, model: Model): void {
  for (const block of sql.matchAll(/(\$[A-Za-z_]*\$)([\s\S]*?)\1/g)) {
    const body = block[2]!;
    if (!/\bregexp_matches\s*\(\s*def\b/i.test(body)) continue;
    for (const [, table, constraint, column] of body.matchAll(COMPUTED_CHECK_RE)) {
      const labels = model.checks.get(`${table!}.${column!}`)?.get(constraint!);
      if (!labels) continue;
      for (const added of body.matchAll(/\bUNION\s+SELECT\s+'([^']+)'/gi)) labels.add(added[1]!);
    }
  }
}
