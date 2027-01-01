/**
 * migrationSqlBlocks.ts — the SQL text layer certifyMigrations.ts reads with.
 *
 * Lifted out of certifyMigrations.ts unchanged so it can be exercised directly.
 * That script's first import is the strict CI front door and its last line is
 * `await main()`, so nothing inside it could be imported and asserted on; the
 * classification rule that decides which of a migration's `DO` blocks get
 * re-run against a live database had therefore never been under test.
 *
 * ONE implementation, here. Anything needing these rules imports them rather
 * than restating them — a second copy of a parsing rule drifts, and the copy
 * that drifts quietly is the one that gets believed.
 */
import { createHash } from "node:crypto";
// ─────────────────────────────────────────────────────────────────────────────
// SQL text helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Blank comments and quoted literals, KEEPING dollar-quoted bodies (which are
 * executable code). Used for every keyword scan below, so that a `CREATE TABLE`
 * inside a `DO $$ … $$` block is seen and a `'DELETE'` inside a string literal
 * is not.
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

/** Blank comments, literals AND dollar-quoted bodies, preserving offsets. */
export function maskNonCode(sql: string): string {
  const out = sql.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < sql.length; k++) {
      out[k] = sql[k] === "\n" ? "\n" : " ";
    }
  };
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      const s = i;
      while (i < sql.length && sql[i] !== "\n") i++;
      blank(s, i);
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const s = i;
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
      blank(s, i);
      continue;
    }
    if (ch === "'") {
      const s = i;
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i++;
          break;
        } else i++;
      }
      blank(s, i);
      continue;
    }
    if (ch === '"') {
      const s = i;
      i++;
      while (i < sql.length && sql[i] !== '"') i++;
      i++;
      blank(s, i);
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const s = i;
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        blank(s, i);
        continue;
      }
    }
    i++;
  }
  return out.join("");
}

export const MUTATION_KEYWORD_RE =
  /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|COMMENT|REFRESH|REINDEX|CALL|COPY|EXECUTE)\b/i;

/**
 * True when `stmt` is a `DO` block that raises and changes nothing.
 *
 * `EXECUTE` is on the mutation list even though it is not itself a change:
 * inside plpgsql it runs a string this scan cannot see, so a block containing
 * it is not something this script can certify as read-only.
 */
export function isAssertionOnlyDoBlock(stmt: string): boolean {
  const masked = maskForKeywordScan(stmt);
  if (!/^\s*DO\b/i.test(masked)) return false;
  if (!/\bRAISE\b/i.test(masked)) return false;
  return !MUTATION_KEYWORD_RE.test(masked);
}

/**
 * True when `stmt` is a `DO $pre$ … $pre$;` block — a PRECONDITION.
 *
 * WHY THESE ARE EXCLUDED FROM STAGE 4, AND WHY THAT IS NOT A WEAKENING
 * ===================================================================
 *
 * Stage 4's contract is in its own name: postconditions, re-run AFTER the
 * commit, "which is the only place they can observe what persisted". A
 * precondition observes the state BEFORE. Re-running one after the commit does
 * not ask a weaker version of stage 4's question — it asks a different
 * question, and for one whole family of preconditions it asks a question whose
 * answer must now be "no".
 *
 * That family is the house style here. Measured 2026-09-21 over 580 migration
 * files: 32 carry an assertion-only `DO $pre$` block, and 23 of those 32 RAISE
 * EXCEPTION on a second apply. 25 files in the tree say it in the same words,
 * "this migration is not idempotent by design":
 *
 *     2760  IF n <> 0 THEN RAISE EXCEPTION '2760: trip_stages already exists';
 *     2784  RAISE EXCEPTION '2784: trip_reservation_events already exists; …'
 *     2796  RAISE EXCEPTION '2796: … is already SECURITY DEFINER; this migration has run'
 *     2965  RAISE EXCEPTION '2965: the installed definition already qualifies …'
 *
 * Every one of those is FALSE before the apply and TRUE after it. Feeding them
 * to stage 4 means a migration that worked perfectly certifies as failed, and
 * the better the guard, the louder the false failure.
 *
 * THIS WAS LATENT UNTIL 2026-09-21, and the reason is NOT that it had never
 * been in scope — that was the first guess and the ledger refuted it. 16 of the
 * 23 were applied by CI with a `run=` tag, on run 34972255308, so they were in
 * scope that day. What saved that run is that certify STOPS AT THE FIRST FAILED
 * STAGE, and it failed at stage 1: twelve other files on that branch had no
 * ledger row at all, so stage 4 never executed.
 *
 * Run 35581577283 is simply the first run to reach stage 4 with such a file in
 * scope — stages 1-3 all passed, 580 files against 580 ledger rows — and it
 * failed on 2965's guard fourteen seconds after 2965 applied cleanly. The
 * landmine was always armed; a redder pipeline had been standing in front of
 * it.
 *
 * WHAT STILL HOLDS THESE BLOCKS. They are not unchecked, they are checked in
 * the only place they mean anything: the applier runs them inside the
 * migration's own transaction, before the change, and a raise there aborts the
 * apply. Excluding them here removes a re-run that could only ever have been a
 * tautology or a false alarm.
 *
 * WHY THE TAG IS THE SIGNAL. `$pre$` is the author's own declaration and an
 * established convention in this tree (32 files open a `DO $pre$` block, 53 a
 * `DO $post$`; 474 assertion blocks are still re-run after the split). Keying
 * on intent stated in the file beats inferring it from the assertion's text,
 * which would mean pattern-matching English. It is also not a new escape
 * hatch: a migration that declares no assertion blocks at all already passes
 * stage 4, whereas a `$pre$` block is COUNTED AND NAMED in the stage's report,
 * so an author who mis-tags a real postcondition is visible in the output
 * rather than silently exempt. `DO $$` is not a `$pre$` tag and is unaffected.
 */
export function isPreconditionDoBlock(stmt: string): boolean {
  return /^DO\s+\$pre\$/i.test(stripLeadingTrivia(stmt));
}

/**
 * Drop whitespace and comments from the FRONT of a statement, leaving the first
 * real token first.
 *
 * topLevelStatements() slices from just after the previous semicolon, so a
 * block written under a `-- ── Preconditions ──` banner arrives with the banner
 * attached and a bare `/^\s*DO/` never matches it. 12 of the 32 `$pre$` files
 * are written that way, among them 2779, 2789, 2791, 2793 and 2921 — every one
 * a second-apply guard that would then have failed certification exactly as
 * 2965 did.
 *
 * maskForKeywordScan() is the wrong tool for this and was tried first: it
 * replaces each dollar-quote DELIMITER with a single space (`out += " " + body
 * + " "`), so the `$pre$` tag it is being asked about does not survive it and
 * the predicate matched nothing at all.
 */
function stripLeadingTrivia(stmt: string): string {
  let s = stmt;
  for (;;) {
    const before = s;
    s = s.replace(/^\s+/, "").replace(/^--[^\n]*/, "").replace(/^\/\*[\s\S]*?\*\//, "");
    if (s === before) return s;
  }
}

/** Split into top-level statements (semicolons outside literals and bodies). */
export function topLevelStatements(sql: string): string[] {
  const masked = maskNonCode(sql);
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== ";") continue;
    const raw = sql.slice(start, i + 1);
    if (masked.slice(start, i).trim() !== "") out.push(raw);
    start = i + 1;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Postcondition supersession (certify:migrations stage 4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A later migration that DELIBERATELY changes the end state an earlier
 * migration's postcondition pins declares it in its own header, one line per
 * earlier file:
 *
 *     -- certify:supersedes-postconditions 3362_posts_client_column_grants.sql
 *
 * WHY THIS EXISTS. Stage 4 re-runs every in-scope file's postconditions against
 * the committed database. On a full-chain build (the beta bootstrap applies the
 * whole chain under one run id) the earlier and the later file share a scope,
 * so the earlier block — "exactly these columns are client-readable" — is
 * re-run against the later file's narrower state and fails by construction.
 * That is the class that withdrew lead ruling G-2 (2955 against 3740). The
 * alternative to declaring it is never narrowing a grant an earlier
 * postcondition pins, which would leave a confirmed exposure open (census-media
 * §50.16, N2b) to keep a re-run green.
 *
 * WHY IT IS NOT A WEAKENING. A superseded block is held back ONLY while its
 * superseder is recorded applied, and the superseder's OWN postconditions are
 * re-run in its place even when the superseder is not otherwise in scope. A
 * superseder without a re-runnable postcondition is refused (the declaration
 * would then delete an assertion rather than replace it). Every held-back block
 * is counted and named in the stage's report, like a `$pre$` block. Once the
 * superseder is rolled back (its rollback deletes its ledger row), the earlier
 * block is re-run again.
 */
export const SUPERSEDES_POSTCONDITIONS_RE = /^--[ \t]*certify:supersedes-postconditions[ \t]+(\S+\.sql)[ \t]*$/;

/**
 * The earlier files whose postconditions `sql` declares it supersedes.
 *
 * Only the file's LEADING COMMENT HEADER is read: the lines before the first
 * line that is neither blank nor a `--` comment (verifier M4 F4). A marker
 * inside a dollar-quoted body, a block comment or a string literal, or anywhere
 * after the first statement, is not a declaration.
 */
export function supersededPostconditionFiles(sql: string): string[] {
  const out: string[] = [];
  for (const raw of sql.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") continue;
    if (!line.startsWith("--")) break;
    const m = SUPERSEDES_POSTCONDITIONS_RE.exec(line);
    if (m) out.push(m[1]!);
  }
  return out;
}

export interface PostconditionRerunPlan {
  /** Files whose postconditions stage 4 re-runs, in filename order. */
  run: string[];
  /** In-scope files whose postconditions are held back, and the applied file that supersedes each. */
  heldBack: Array<{ file: string; by: string }>;
  /**
   * Declarations REFUSED because the superseder has no re-runnable postcondition
   * of its own: a supersession must replace the assertion, not delete it. The
   * superseded file's postconditions are re-run as if nothing were declared,
   * and stage 4 fails on any entry here (verifier M4 F3).
   */
  refused: Array<{ file: string; by: string }>;
}

/**
 * Which files' postconditions stage 4 re-runs, given the run's scope, the files
 * the ledger records as applied, the supersession declarations on disk
 * (superseding file → the earlier files it names), and whether a file has a
 * re-runnable postcondition of its own.
 *
 * A declaration counts only when the superseding file is recorded applied and
 * sorts AFTER the file it names. Supersession is followed transitively: if the
 * superseder is itself superseded by a later applied file, that one's
 * postconditions run. A superseder without a postcondition is refused (and the
 * chain stops there), so a declaration can never make an assertion disappear.
 */
export function planPostconditionRerun(
  scope: readonly string[],
  applied: ReadonlySet<string>,
  declarations: ReadonlyMap<string, readonly string[]>,
  hasPostcondition: (file: string) => boolean,
): PostconditionRerunPlan {
  const supersededBy = new Map<string, string>();
  for (const [by, earlier] of declarations) {
    if (!applied.has(by)) continue;
    for (const f of earlier) {
      if (!(f < by)) continue;
      const prev = supersededBy.get(f);
      if (prev === undefined || by > prev) supersededBy.set(f, by);
    }
  }
  const refused: Array<{ file: string; by: string }> = [];
  const resolve = (f: string): string => {
    let cur = f;
    for (let hops = 0; supersededBy.has(cur) && hops < 1000; hops++) {
      const next = supersededBy.get(cur)!;
      if (!hasPostcondition(next)) {
        if (!refused.some((r) => r.file === cur && r.by === next)) refused.push({ file: cur, by: next });
        break;
      }
      cur = next;
    }
    return cur;
  };
  const run = new Set<string>();
  const heldBack: Array<{ file: string; by: string }> = [];
  for (const f of scope) {
    const by = resolve(f);
    if (by !== f) heldBack.push({ file: f, by });
    run.add(by);
  }
  return { run: [...run].sort(), heldBack, refused };
}

// ─────────────────────────────────────────────────────────────────────────────
// Postcondition AMENDMENTS (certify:migrations stage 4, whole-chain runs)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A re-runnable postcondition block exactly as stage 4 collects it (the
 * topLevelStatements() slice, leading trivia included), with its 1-based
 * ordinal among the file's re-runnable postconditions, the FILE line of its
 * first code token (`DO`) and of its terminating `;`.
 */
export interface PostconditionBlock {
  index: number;
  text: string;
  firstLine: number;
  lastLine: number;
}

/** Every re-runnable postcondition of `sql`, in file order — certify's stage-4 list, with positions. */
export function postconditionBlocks(sql: string): PostconditionBlock[] {
  const out: PostconditionBlock[] = [];
  let cursor = 0;
  for (const stmt of topLevelStatements(sql)) {
    const at = sql.indexOf(stmt, cursor);
    cursor = at + stmt.length;
    if (!isAssertionOnlyDoBlock(stmt) || isPreconditionDoBlock(stmt)) continue;
    const lead = stmt.length - stripLeadingTrivia(stmt).length;
    const lineAt = (offset: number) => sql.slice(0, offset).split("\n").length;
    out.push({ index: out.length + 1, text: stmt, firstLine: lineAt(at + lead), lastLine: lineAt(at + stmt.length - 1) });
  }
  return out;
}

/** sha256 of a block's exact text, first 16 hex — what an amendment pins. */
export function blockSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

/** One statement (a whole-line span of the FILE) dropped from a block before stage 4 re-runs it. */
export interface AmendmentDrop {
  /** First and last FILE line, inclusive. Whole lines; inside the block; never overlapping another drop. */
  lines: readonly [number, number];
  /**
   * A substring of the error the block raises when THIS drop is the only one
   * not applied, at the chain end. db/postconditionAmendments.db.test.ts holds
   * every drop to it: a drop that is not necessary, or fails for another
   * reason, is a wrong declaration.
   */
  failsWith: string;
  /**
   * kind "superseded": the later migration after which this statement fails
   * and never passes again, measured on a whole-chain replay (the evidence is
   * the entry's `why`). The drop applies only while that file is recorded
   * applied in the ledger; otherwise the statement is re-run as written.
   */
  supersededBy?: string;
}

/**
 * A declaration that stage 4 re-runs a postcondition block WITHOUT named
 * statements — the statement-level form of `-- certify:supersedes-postconditions`,
 * for blocks in files that cannot carry a header line (every applied migration
 * is checksum-locked in the ledger, so a header would be an edit).
 *
 *   superseded     a LATER applied migration deliberately changed the object
 *                  the statement pins (a narrowed grant, a rewritten policy or
 *                  kernel body, a dropped function). The rest of the block is
 *                  still re-run, and the re-asserting migrations' own
 *                  postconditions are re-run in its place even when they are
 *                  not in scope — a supersession replaces an assertion, it
 *                  never deletes one.
 *   session-bound  the statement reads a temp table or session setting that
 *                  only the file's own apply transaction had (a KNOWN
 *                  check:migration-session-state finding). No separate request
 *                  can ever evaluate it; the applier did, inside the
 *                  transaction that also wrote the file's ledger row.
 */
export interface PostconditionAmendment {
  file: string;
  /** FILE line of the block's `DO` and the block's blockSha256(): the block this entry was written against. */
  blockLine: number;
  blockSha256: string;
  kind: "superseded" | "session-bound";
  drops: readonly AmendmentDrop[];
  /** superseded: migrations whose re-runnable postconditions assert the object's current state. Default: the drops' supersededBy. */
  reassertedBy?: readonly string[];
  /**
   * superseded: an assertion-only DO block re-asserting the dropped statement's
   * intent in its CURRENT form, for when no migration's postcondition does (the
   * superseding migration changed the object but asserted nothing about it).
   * Run in the block's place, beside reassertedBy's postconditions.
   */
  reassert?: string;
  /** For a pin changed in successive migrations, select its version from
   * the applied ledger only. The declaration above describes the chain end. */
  forApplied?: (applied: ReadonlySet<string>) => Pick<PostconditionAmendment, "drops" | "reassertedBy" | "reassert">;
  /** session-bound: the temp table or setting the dropped statements read. */
  sessionState?: string;
  /** Why the statement no longer holds at the chain end, naming the superseding migration and the measurement. */
  why: string;
}

/** The text stage 4 sends for `block` once `drops` are removed, or why it refuses to narrow it. */
export function amendBlock(
  fileSql: string,
  block: PostconditionBlock,
  drops: readonly Pick<AmendmentDrop, "lines">[],
): { ok: true; text: string } | { ok: false; reason: string } {
  const fileLines = fileSql.split("\n");
  const sorted = [...drops].sort((a, b) => a.lines[0] - b.lines[0]);
  let prevEnd = 0;
  const spans: Array<{ at: number; len: number }> = [];
  for (const d of sorted) {
    const [a, z] = d.lines;
    if (!Number.isInteger(a) || !Number.isInteger(z) || a > z) return { ok: false, reason: `drop ${a}-${z} is not a line range` };
    if (a < block.firstLine || z > block.lastLine) {
      return { ok: false, reason: `drop ${a}-${z} is outside the block (lines ${block.firstLine}-${block.lastLine})` };
    }
    if (a <= prevEnd) return { ok: false, reason: `drop ${a}-${z} overlaps the previous drop` };
    prevEnd = z;
    const span = fileLines.slice(a - 1, z).join("\n");
    if (span.trim() === "") return { ok: false, reason: `drop ${a}-${z} is blank` };
    const at = block.text.indexOf(span);
    if (at < 0 || block.text.indexOf(span, at + 1) >= 0) {
      return { ok: false, reason: `drop ${a}-${z} is not exactly one span of the block's text` };
    }
    spans.push({ at, len: span.length });
  }
  let text = block.text;
  for (const s of spans.sort((x, y) => y.at - x.at)) text = text.slice(0, s.at) + text.slice(s.at + s.len);
  // Narrow, never delete: what is left must still be an assertion-only DO block that RAISEs.
  if (!isAssertionOnlyDoBlock(text)) {
    return { ok: false, reason: "the narrowed block is no longer an assertion-only DO block that raises; a declaration may narrow a block, never delete it" };
  }
  return { ok: true, text };
}

/** A block as stage 4 will send it, and what (if anything) was dropped from it and why. */
export interface PlannedBlock {
  file: string;
  /** FILE line of the block's `DO`. */
  line: number;
  text: string;
  dropped: Array<{ lines: readonly [number, number]; because: string }>;
}

export interface AmendmentPlan {
  /** Every block stage 4 re-runs, amended where a declaration applies, in (file, line) order. */
  blocks: PlannedBlock[];
  /** Files added to the run because a declaration names them as the re-assertion of an amended block. */
  reasserted: Array<{ file: string; for: string }>;
  /** Declarations refused; the block concerned is re-run as written, and stage 4 fails on every entry here. */
  refused: string[];
}

/**
 * Which postcondition text stage 4 sends, given the files it re-runs (after
 * header supersession), the files recorded applied, and the declarations.
 *
 *   * A block with no declaration is sent as written.
 *   * A declaration whose block text no longer matches (blockLine/blockSha256),
 *     or that cannot be applied (amendBlock refuses), is REFUSED: the block is
 *     sent as written and the refusal fails the stage.
 *   * A superseded drop applies only while its supersededBy is recorded
 *     applied; otherwise that statement is sent as written (fail closed).
 *   * Every re-asserting file of an applied supersession is added to the run
 *     (resolved through `resolveSuperseded`, then amended in turn); one with no
 *     re-runnable postcondition is REFUSED — a supersession must replace the
 *     assertion, not delete it.
 */
export function planPostconditionAmendments(args: {
  files: readonly string[];
  applied: ReadonlySet<string>;
  amendments: readonly PostconditionAmendment[];
  sqlOf: (file: string) => string | null;
  resolveSuperseded?: (file: string) => string;
}): AmendmentPlan {
  const resolve = args.resolveSuperseded ?? ((f: string) => f);
  const byBlock = new Map<string, PostconditionAmendment[]>();
  for (const a of args.amendments) {
    const k = `${a.file}:${a.blockLine}`;
    byBlock.set(k, [...(byBlock.get(k) ?? []), a]);
  }
  const blocks: PlannedBlock[] = [];
  const reasserted: Array<{ file: string; for: string }> = [];
  const refused: string[] = [];
  const inline = new Set<string>();
  const inlineBlocks: PlannedBlock[] = [];
  const queued = new Set<string>(args.files);
  const queue = [...args.files].sort();
  const enqueue = (file: string, reason: string) => {
    const r = resolve(file);
    if (queued.has(r)) return;
    queued.add(r);
    queue.push(r);
    reasserted.push({ file: r, for: reason });
  };

  for (let qi = 0; qi < queue.length; qi++) {
    const file = queue[qi]!;
    const sql = args.sqlOf(file);
    if (sql === null) {
      refused.push(`${file}: named as a re-assertion but not on disk.`);
      continue;
    }
    for (const b of postconditionBlocks(sql)) {
      const entries = byBlock.get(`${file}:${b.firstLine}`) ?? [];
      const asWritten: PlannedBlock = { file, line: b.firstLine, text: b.text, dropped: [] };
      if (entries.length === 0) {
        const committed = historicalOwnerCheck(file, sql, b, args.applied, args.sqlOf)
          ?? committedOwnerCheck(file, sql, b, args.applied)
          ?? installedGuardCheck(file, sql, b, args.applied, args.sqlOf);
        if (committed !== undefined && isAssertionOnlyDoBlock(committed)) {
          blocks.push({ ...asWritten, text: committed });
          reasserted.push({ file: file + ":" + b.firstLine + " committed owner", for: file + ":" + b.firstLine });
          continue;
        }
        if (committed !== undefined) refused.push(file + ":" + b.firstLine + ": invalid committed owner check");
        blocks.push(asWritten);
        continue;
      }
      if (entries.length > 1) {
        refused.push(`${file}:${b.firstLine}: ${entries.length} amendments name this block; exactly one may.`);
        blocks.push(asWritten);
        continue;
      }
      const entry = entries[0]!;
      if (blockSha256(b.text) !== entry.blockSha256) {
        refused.push(
          `${file}:${b.firstLine}: the amendment was written against different text (sha256 ${entry.blockSha256}, ` +
            `the block is ${blockSha256(b.text)}); REFUSED, the block is re-run as written.`,
        );
        blocks.push(asWritten);
        continue;
      }
      const a = entry.forApplied ? { ...entry, ...entry.forApplied(args.applied) } : entry;
      const live = a.kind === "session-bound" ? [...a.drops] : a.drops.filter((d) => d.supersededBy !== undefined && args.applied.has(d.supersededBy));
      if (a.kind === "superseded" && a.drops.some((d) => d.supersededBy === undefined)) {
        refused.push(`${file}:${b.firstLine}: a superseded drop names no superseding migration; REFUSED.`);
        blocks.push(asWritten);
        continue;
      }
      if (live.length === 0) {
        blocks.push(asWritten);
        continue;
      }
      if (a.kind === "superseded") {
        const reasserting = a.reassertedBy ?? [...new Set(live.map((d) => d.supersededBy!))];
        let ok = true;
        if (reasserting.length === 0 && a.reassert === undefined) {
          refused.push(`${file}:${b.firstLine}: names nothing that re-asserts it; REFUSED — a supersession must replace the assertion, not delete it.`);
          ok = false;
        }
        if (a.reassert !== undefined && !isAssertionOnlyDoBlock(a.reassert)) {
          refused.push(`${file}:${b.firstLine}: its re-assertion is not an assertion-only DO block that raises; REFUSED.`);
          ok = false;
        }
        for (const r of reasserting) {
          const rs = args.sqlOf(resolve(r));
          if (rs === null || postconditionBlocks(rs).length === 0) {
            refused.push(
              `${file}:${b.firstLine}: re-assertion ${r} has no re-runnable postcondition; REFUSED — a supersession must replace the assertion, not delete it.`,
            );
            ok = false;
          }
        }
        if (!ok) {
          blocks.push(asWritten);
          continue;
        }
        for (const r of reasserting) enqueue(r, `${file}:${b.firstLine}`);
        if (a.reassert !== undefined && !inline.has(a.reassert)) {
          inline.add(a.reassert);
          inlineBlocks.push({ file: `${file} (re-assertion)`, line: b.firstLine, text: a.reassert, dropped: [] });
          reasserted.push({ file: `${file}:${b.firstLine} inline re-assertion`, for: `${file}:${b.firstLine}` });
        }
      }
      const narrowed = amendBlock(sql, b, live);
      if (!narrowed.ok) {
        refused.push(`${file}:${b.firstLine}: ${narrowed.reason}; REFUSED, the block is re-run as written.`);
        blocks.push(asWritten);
        continue;
      }
      blocks.push({
        file,
        line: b.firstLine,
        text: narrowed.text,
        dropped: live.map((d) => ({
          lines: d.lines,
          because: a.kind === "session-bound" ? `session-bound: reads ${a.sessionState ?? "state"} only its own apply transaction had` : `superseded by ${d.supersededBy}`,
        })),
      });
    }
  }
  blocks.push(...inlineBlocks);
  blocks.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.line - y.line));
  return { blocks, reasserted, refused };
}

// These checksum-locked migrations use untagged input guards. They still run
// during apply. At certification check the resulting owners, including each
// subsequent Roam and account-deletion revision that is actually installed.
// Hashes are pg_get_functiondef on PG16 after each file in the 4386 replay.
// Never infer an exemption from an error message, a tag or a numeric prefix.
// 4391 was read the same way on a replay through 4391. "private" means that no API role may execute it.
type CommittedOwner = readonly [signature: string, digest: string, access?: "private"];
const committedChecks: Record<string, { sha256: string; line: number; owners: CommittedOwner[] }> = {
  "4323_roam_coordinator_expiry.sql": {
    sha256: "bdb213c72161dff4d7bf141a2a566748833bb67d1ae06cb08b52e17f683d3863", line: 4,
    owners: [
      ["public.roam_coordinate(uuid,uuid,text,jsonb)", "4d02ec840f7371466e311e428d7f8add6a52c6e01c3d6a374eb8eddb395aca9e"],
    ],
  },
  "4336_event_menu_audience.sql": {
    sha256: "aa47af182f24a66cf462ebea00254c8b445e3e2c6f8f7660e9e3e4c9790b3886", line: 32,
    owners: [
      ["public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[])", "d81db9783fcf900c67b7116ef839995beb3d2b4fb9c52049e620b3d5ff6d1a27"],
      ["public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamp with time zone)", "e6ec95ee81a8dd293186a9bf2443617d3c085328a8fd09efbee19a86186dea61"],
      ["public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid)", "6968767a11ed1ddbe281dcfe55065a42e0f551f27e1c76f27ea1a5e9e62576d4"],
      ["public.event_menu_current_sources(uuid,uuid[])", "eca7fc5c63abf94aa7eaf98ea030910ea4780f188772dec6ff24e27a7e583a4c"],
    ],
  },
  "4341_event_menu_qualified_signals.sql": {
    sha256: "bd238b9d0fabd321e40b6fa0bafb38ffa335eefa6ac09feb341f9483c9b67e33", line: 4,
    owners: [
      ["public.event_menu_current_sources(uuid,uuid[])", "eca7fc5c63abf94aa7eaf98ea030910ea4780f188772dec6ff24e27a7e583a4c"],
      ["public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamp with time zone)", "e6ec95ee81a8dd293186a9bf2443617d3c085328a8fd09efbee19a86186dea61"],
      ["public.publish_event_menu(text,uuid,uuid,uuid,jsonb)", "e52543893b2359f9401159641b0e380bb160b05ad167907325253848f61b4717"],
      ["public.read_event_menu_owner_4085(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint)", "1ebf9ebff8b305fd0d6aa2bbe0502934c9e2b64f427e47d2b0ecdff3baca7241"],
      ["public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)", "d986f56ca2ea7067653235191aded2260fbad007e1b369f2c461eb813b403ded"],
    ],
  },
  "4364_event_offer_withdrawal_notices.sql": {
    sha256: "27d543ff2b208014a10be92704173518ffc6af39c88079159d6652f29838103e", line: 5,
    owners: [
      ["public.event_withdraw_excess_offers()", "127104e8f2e5e64cbaf977ad60a1790601191dcbd2ecee647aec560783166d9d"],
    ],
  },
  "4373_rab_quote_write_deadline.sql": {
    sha256: "051710ad2686fb41157d129ede33f610a74bcd9106bfe32cc6634b3b3c6e2b65", line: 18,
    owners: [
      ["public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb)", "adc88e45cb980dcef35ec770e7db73fd740bb63a279d4c22994e70bbba419bdf"],
    ],
  },
  "4374_rab_outer_write_deadline.sql": {
    sha256: "a963a42e32d5ffb8dfa358e05b3b1a1d5fa0a762d214a862a6909ad7679299b9", line: 24,
    owners: [
      ["public.rab_plan_accept(uuid,uuid,text,jsonb)", "1258349094cd788bbd463bd68e302be5958cfd324a635e99853dee1508c2605b"],
      ["public.rab_plan_confirm_selection(uuid,uuid,text,uuid[],bigint,jsonb,boolean)", "04a05e08327b5524b1a5589935d767ad937175598c58b11babc55f98a3ea78d7"],
      ["public.rab_accept_team_role(uuid,uuid,uuid,text)", "c00b896df70707dd2a7e1aa1e0afb7689fa82e0fd4e31c7000599a5a72432e86"],
      ["public.rab_owner_action(uuid,uuid,uuid,text,jsonb)", "1006f31bc66624438cc8b812fc421ec429a060bbe2e46a4a1ee0c95332501e85"],
      ["public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)", "880afc148587df7fb1e2bf49997a93cf7e20b7db8755c5a5b847736aee394660"],
    ],
  },
  "4376_account_media_progress.sql": {
    sha256: "1704323872d5c24034a758c961b644d3d4d225a598214dbc5ff2ae7d0a72e5c0", line: 5,
    owners: [
      ["public.account_deletion_terminal_ready(integer)", "91bd325eb7aba6c42b6533daf32e4503eb1352b804185329d55df77124a36faf"],
    ],
  },
  "4384_roam_refused_review_retry.sql": {
    sha256: "342bc643dc6784fd81de7f86cc94202a8a1b4ce0137ae059862489ff0403fec6", line: 6,
    owners: [
    ],
  },
  // Its guard expects the fifteen owners it replaces. Afterwards, check what it installed.
  // The owner decided 600 seconds on 2026-12-22. roam_withdrawal_hold_seconds() is checked below without its value, so that a later file can change it.
  "4391_roam_withdrawal_hold.sql": {
    sha256: "8b3ec25f4d1299a599f99b9ad40d427a3bc8d2d9d76b12dc378b191a2d75fdf4", line: 19,
    owners: [
      ["public.roam_trip_action(uuid,uuid,text,jsonb)", "2d2a26ae4722b639d2ac8a64a83cc24f458747975a20eba947f9ac975ffeaac9"],
      ["public.roam_admission_command(uuid,uuid,uuid,jsonb)", "ed2a8a34336643923e68e568a2b4f52ffaa3c7ed01fbc2ba0618e45620f52b99"],
      ["public.roam_coordinate(uuid,uuid,text,jsonb)", "48d699ee4ec024ce0ab2aee122dfe8a7e91c4a5a4ba3f688ea9c59c7e8484040"],
      ["public.roam_calendar(uuid,text,uuid)", "124c33c3382f58c84ee6dfe40365eb8619d8bd68f387b41fdfcdc9b26abbf0b5"],
      ["public.roam_resolve_interruption(uuid,uuid,uuid)", "f95be4ae716546ee718cdb8d18ecae3b23cf1c4e988edcdfb6785f03f200fffd"],
      ["public.roam_host_invites(uuid,uuid,jsonb)", "818024cb152fdefab2b2ffcb57694f92ac55d5e58196f9d48043e009abb968ba"],
      ["public.roam_my_withdrawals(uuid)", "cd81bf235f530144d263c1528342222b71d4dcaf50c2ee488ac86737362e04d6"],
      ["public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz)", "06e998f4af9ccb40b231233ed83cc835ee4e10ccee9c431eb32ba604e2ee6900", "private"],
      ["public.roam_party_conflict(public.roam_occurrences,uuid,uuid)", "c03b554ba6deafd778a0431b84746de133e81ff3f0db28c023fe80a4e94be05d", "private"],
      ["public.roam_transition_guard(public.roam_occurrences,text,uuid,jsonb,uuid)", "cf99891beaa050a8df78cceaad1e16c19b7af272ded7275ac919f4590d4fddf0", "private"],
      ["public.roam_recovery_candidates(uuid,uuid,uuid,uuid,text,timestamptz,jsonb)", "ae58e48d5bd1949a99b4d653c3e17a1a84567c26cdcc3e8147c4735afb4142e2", "private"],
      ["public.roam_retire_competing_reviews(uuid,uuid,uuid)", "126200da3c78d0c2edd2ed4510da825cc2bfdd344f3fea8f5377671cd2801d96", "private"],
      ["public.roam_record_withdrawal(public.roam_trip_links,public.roam_occurrences,uuid)", "b07549242f08c128ed854989672fe1dbc4845ec12c0c48594ae06292473a6637", "private"],
      ["public.roam_person_freed(uuid,uuid)", "96b05dab254810e748d55b4f0708c05e817742ad0f219818f99183ba221983a4", "private"],
      ["public.roam_block_ends_delegation()", "956270f33873545cc202b63f83402af560528afa70e7524f98c04f3f63d0cee1", "private"],
      ["public.roam_command_access(public.roam_occurrences,uuid,text,uuid)", "a77b211ae651c2c279914bcce2274ede200491582401395f2d877999a3323971", "private"],
      ["public.roam_trip_scope(public.roam_trip_links)", "9d8a72ec0094a142c04def874f78448901c772ab66eac02816c36f8c2d23b7c5", "private"],
      ["public.roam_store_review_endings(uuid[])", "d5b205f25111e0384408ae5b311ab2dd5b184c89e5d02df790e9883167e2ce09", "private"],
      ["public.roam_settle_withdrawal()", "a92f298db1d78b426ae52f02da8116c763ab8260c2060002d73d1ff4f5e551c1", "private"],
      ["public.roam_block_reach(public.roam_trip_links,uuid,uuid)", "d4e071e193b912fa8c3819326cf5e3a5007a001c1eb4aff1e6aa6c44a29cfa10", "private"],
      ["public.roam_apply_block_endings(public.roam_trip_links)", "1d7612c16df479a4de04554679957883b0c78607c55e109ba0e501bfe811a7dc", "private"],
      ["public.trail_mixed_native(public.trail_mixed_recoveries)", "0a3a8f0a849512ab75bbc7bc2ebeaa24f9a133d5481ec41d24bd74249a4cf5c4"],
      ["public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)", "ec9b6a1b9a1d1cb2312266c0d364d549301a67acd1efab7add945095603de700", "private"],
    ],
  },
};
const laterOwners: Record<string, readonly (readonly [string, string])[]> = {
  "4323_roam_coordinator_expiry.sql": [
    ["4391_roam_withdrawal_hold.sql", "48d699ee4ec024ce0ab2aee122dfe8a7e91c4a5a4ba3f688ea9c59c7e8484040"],
    ["4363_roam_dispatch_withdrawal.sql", "a9efc98fbbd64326ca7ae561a3e15f3a3b0b24bc6eab75c0fc62bbfea3f67cf5"],
    ["4343_roam_trip_access.sql", "e51ac01aa75cc25607ed68c4550b3fc065561afb0e99c4b1754f33a0af168530"],
    ["4334_trail_dispatch_owner.sql", "6acdc28db5cbff4fd779cacb4e1d17e31587321cc8c323525d0d31efaee6bdfa"],
    ["4330_roam_trip_replacement_consent.sql", "31223641ac11ee7205926c937f3f98b0a136f107427db322a570d1a97748387f"],
  ],
  "4376_account_media_progress.sql": [
    ["4378_account_post_progress.sql", "62162c9ec4f6a33beda28c3716dbaca96287d62609f5ca18acad0c7ac51683d6"],
  ],
};

// A successor that replaced one owner of a file with several. The newest one recorded counts, read like the hashes above.
const laterDefinitions: Record<string, readonly (readonly [file: string, digest: string])[]> = {
  "public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)": [
    ["4429_trail_paired_reapproval.sql", "da7408b3bcff92357e7dba6c1aad9973e39c8b359c70f5253a5e558ade786af7"],
  ],
  "public.roam_host_invites(uuid,uuid,jsonb)": [["4434_roam_unsent_expiry.sql", "2735d4d54bfb9ccfa5a8c5ac68f1b0d4677ade3d5c96ac358bd9c90f6ddf7b5a"]],
};

// Select only a reviewed block from an exact file. Every replacement raises
// on drift and must pass the same read-only gate as a regular postcondition.
export function needsOwnerHistory(file: string): boolean {
  return Object.hasOwn(laterOwners, file) || Object.hasOwn(historicalChecks, file) || Object.hasOwn(installedGuards, file)
    || (committedChecks[file]?.owners.some(([signature]) => Object.hasOwn(laterDefinitions, signature)) ?? false);
}

function committedOwnerCheck(file: string, sql: string, block: PostconditionBlock, applied: ReadonlySet<string>): string | undefined {
  const spec = committedChecks[file];
  if (!spec || (block.firstLine !== spec.line && !(file === "4323_roam_coordinator_expiry.sql" && block.firstLine === 77))) return;
  if (createHash("sha256").update(sql).digest("hex") !== spec.sha256) return;
  const successor = laterOwners[file]?.find(([name]) => applied.has(name));
  const assertions = spec.owners.map(([signature, hash, access]) => {
    const expected = laterDefinitions[signature]?.find(([name]) => applied.has(name))?.[1] ?? successor?.[1] ?? hash;
    return `IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('${signature}')
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') = '${expected}'
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND ${access === "private" ? "NOT " : ""}has_function_privilege('service_role',p.oid,'EXECUTE'))
      THEN RAISE EXCEPTION 'Unexpected committed definition or grants: ${signature}'; END IF;`;
  });
  if (file === "4374_rab_outer_write_deadline.sql") {
    assertions.push(`IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_bookings'::regclass
      AND tgname='rab_use_cash_response' AND tgfoid='public.rab_apply_cash_response()'::regprocedure
      AND tgenabled IN ('O','A')) THEN RAISE EXCEPTION 'Unexpected cash response trigger'; END IF;`);
  }
  if (file === "4376_account_media_progress.sql") {
    assertions.push(`IF public.account_deletion_terminal_ready(${successor ? 4 : 3})
      IS DISTINCT FROM true THEN RAISE EXCEPTION 'Incomplete account deletion protocol'; END IF;`);
  }
  if (file === "4384_roam_refused_review_retry.sql") {
    assertions.push(`IF NOT EXISTS (SELECT FROM pg_index i WHERE i.indexrelid='public.roam_current_trip_review'::regclass
      AND i.indrelid='public.roam_trip_links'::regclass AND i.indisunique AND i.indisvalid
      AND pg_get_indexdef(i.indexrelid) LIKE '% USING btree (stop_id, stop_version, outing_id, booker, checkpoint) WHERE %'
      AND pg_get_expr(i.indpred,i.indrelid)=$predicate$((retired_by_request IS NULL) AND (COALESCE((receipt ->> 'outcome'::text), ''::text) <> ALL (ARRAY['joining_closed'::text, 'party_unavailable'::text, 'full'::text, 'waitlist'::text])))$predicate$)
      THEN RAISE EXCEPTION 'Unexpected committed Roam review index'; END IF;
      IF EXISTS (SELECT FROM public.roam_trip_links l JOIN public.roam_parties p
        ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
        WHERE l.receipt->>'outcome' IN ('joining_closed','party_unavailable','full','waitlist'))
      THEN RAISE EXCEPTION '4384 found an admission with a refusal receipt'; END IF;`);
  }
  if (file === "4391_roam_withdrawal_hold.sql") {
    assertions.push(`IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.roam_parties'::regclass
      AND t.tgname='roam_retire_alternates' AND t.tgfoid='public.roam_release_review_authority()'::regprocedure
      AND t.tgenabled IN ('O','A') AND pg_get_triggerdef(t.oid) LIKE '%AND (NOT ((old.state = ''reconfirm''::text) AND (old.deadline <= clock_timestamp()))))) EXECUTE %')
      THEN RAISE EXCEPTION 'Unexpected committed review retirement trigger'; END IF;
      IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.blocks'::regclass
      AND t.tgname='roam_block_ends_delegation' AND t.tgfoid='public.roam_block_ends_delegation()'::regprocedure
      AND t.tgtype=5 AND t.tgqual IS NULL AND t.tgenabled IN ('O','A'))
      THEN RAISE EXCEPTION 'Unexpected committed block trigger'; END IF;
      IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.roam_parties'::regclass
      AND t.tgname='roam_settle_withdrawal' AND t.tgfoid='public.roam_settle_withdrawal()'::regprocedure
      AND t.tgtype=17 AND t.tgenabled IN ('O','A') AND pg_get_triggerdef(t.oid) LIKE '%WHEN ((((old.state = ''reconfirm''::text) AND (new.state = ''approved''::text)) OR ((new.state = ANY (ARRAY[''withdrawn''::text, ''closed''::text])) AND (old.state <> ALL (ARRAY[''withdrawn''::text, ''closed''::text]))))) EXECUTE %')
      THEN RAISE EXCEPTION 'Unexpected committed withdrawal trigger'; END IF;
      IF EXISTS (SELECT FROM unnest(ARRAY['public.roam_consent_withdrawals','public.roam_block_endings','public.roam_review_endings']) AS r(name)
        LEFT JOIN pg_class c ON c.oid=to_regclass(r.name)
        WHERE c.relrowsecurity IS NOT TRUE OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) AS api(role)
          WHERE has_any_column_privilege(api.role,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(api.role,c.oid,'DELETE,TRUNCATE,TRIGGER')))
      THEN RAISE EXCEPTION 'Unexpected access to a committed withdrawal table'; END IF;
      IF (SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
        WHERE c.conrelid='public.roam_consent_withdrawals'::regclass AND c.contype='f' AND c.confdeltype='c' AND c.convalidated
          AND ((a.attname='person' AND c.confrelid='public.profiles'::regclass) OR (a.attname='link' AND c.confrelid='public.roam_trip_links'::regclass))) <> 2
      THEN RAISE EXCEPTION 'A withdrawal would outlive its review or its person'; END IF;
      IF EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid IN ('public.roam_review_endings'::regclass,'public.roam_block_endings'::regclass) AND c.contype IN ('f','p','u','x'))
        OR EXISTS (SELECT FROM pg_index i WHERE i.indrelid IN ('public.roam_review_endings'::regclass,'public.roam_block_endings'::regclass) AND (i.indisunique OR i.indisexclusion))
      THEN RAISE EXCEPTION 'A key would make a withdrawal or a block wait'; END IF;
      IF EXISTS (SELECT FROM (VALUES
        ('public.roam_review_endings_review','public.roam_review_endings',' USING btree (review)'),
        ('public.roam_review_endings_ended_by','public.roam_review_endings',' USING btree (ended_by)'),
        ('public.roam_block_endings_link','public.roam_block_endings',' USING btree (link)'),
        ('public.roam_unsent_review_people','public.roam_trip_links',' USING gin (people) WHERE ((receipt IS NULL) AND (retired_by_request IS NULL))')
      ) AS wanted(name,of,terms) WHERE NOT EXISTS (SELECT FROM pg_index i WHERE i.indexrelid=to_regclass(wanted.name) AND i.indrelid=to_regclass(wanted.of)
        AND i.indisvalid AND i.indisready AND right(pg_get_indexdef(i.indexrelid),length(wanted.terms))=wanted.terms))
      THEN RAISE EXCEPTION 'A lookup of ended reviews has no valid index'; END IF;
      IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.roam_withdrawal_hold_seconds()') AND p.prorettype='integer'::regtype
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) AS api(role) WHERE has_function_privilege(api.role,p.oid,'EXECUTE')))
      THEN RAISE EXCEPTION 'Unexpected definition or grants of the hold length'; END IF;
      IF public.roam_withdrawal_hold_seconds() BETWEEN 1 AND 86400 IS NOT TRUE
      THEN RAISE EXCEPTION 'The hold length is not a number of seconds up to a day'; END IF;`);
  }
  return `DO $committed$ BEGIN\n${assertions.join("\n")}\nEND $committed$;`;
}

// These files open with a guard that is true before their own apply and false after it ("already installed",
// "is not the 4358 body"), under a tag other than $pre$. The files are checksum-locked, so the tag cannot change.
// Leaving the guard out would drop its other conditions. Each is asked the other way round instead: what it
// refused to find has to be there. The text comes from the pinned file, and every replacement has to match once.
type Turned = readonly [refused: string, required: string];
interface GuardSuccessor {
  file: string;
  sha256: string;
  turn: readonly Turned[];
  // Two independent edits to the same function may be installed separately.
  withEarlier?: { file: string; turn: readonly Turned[] };
}
const installedGuards: Record<string, {
  sha256: string; line: number | readonly number[]; turn: readonly Turned[]; later?: readonly GuardSuccessor[];
}> = {
  "4405_rab_booking_chat.sql": {
    sha256: "29c99705696747c0b2678af3e9d019ef3e62b657bf3a698fb8e565d42ce69e1f", line: 39,
    turn: [
      ["(type_now = old_type AND context_now = old_context) IS NOT TRUE\n     AND (type_now = new_type", "(type_now = new_type"],
      ["4405 expects the two checks exactly as 3660 left them", "4405: the two checks of a chat are not the ones it leaves"],
    ],
    // 4421 lets a circle chat stay when its owner deleted the account, and changes nothing else in the rule.
    later: [{
      file: "4421_account_table_doors.sql", sha256: "3618eef1caab3aadfc00b060a3705b4cf2a8742ce91a41c0a05dfecea0256f8b",
      turn: [["context_now = new_context)", `context_now = replace(new_context,
       $o$((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL))$o$,
       $o$((thread_type = 'circle'::text) AND ((circle_owner_id IS NOT NULL) OR person_left) AND (trip_id IS NULL))$o$))`]],
    }],
  },
  "4407_retire_trial_commission_writer.sql": {
    sha256: "24b29dbfca3b8e9bf06bd8e70f4636029b053a9c33d7e6731af4e137d236a0bc", line: 9,
    turn: [
      [`IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc
    WHERE oid=to_regprocedure('public.record_verified_booking_commission(jsonb)')
      AND prosecdef AND prorettype='void'::regtype AND prolang=(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='d60697a880e0d70489827274cc982741d4e0be763fe6d58aa4c73ae0643f2bd3') THEN`,
        "IF to_regprocedure('public.record_verified_booking_commission(jsonb)') IS NOT NULL THEN"],
      ["4407 requires the original 4079 trial writer", "4407: the retired trial commission writer is back"],
    ],
  },
  "4418_event_manager_erasure.sql": {
    sha256: "50b689f0f2bce53ad61bd2bfe28aec4b578e4c119dd70eaf2f63ff4e1019f4cf", line: 11,
    turn: [["6f165914c15cba38e33e16634c9bf638", "01b7ac750857772f38086e761593e9b7"], ["is not the 4358 body", "is not the 4418 body"]],
  },
  "4427_trip_record_invited_again.sql": {
    sha256: "3426726b1251cfc1558f64a1812a7d72c55cf4e47c93bf39f4eec908c19b1a4e", line: 21,
    turn: [
      ["IF to_regprocedure('public.trip_return_unanswered_records()') IS NOT NULL THEN", "IF to_regprocedure('public.trip_return_unanswered_records()') IS NULL THEN"],
      ["a record again is already installed", "a record again is not installed"],
      // The one trigger of 0115 is two now: one before an insert, one before a change of the status.
      ["t.tgname='trip_members_max_members_guard' AND t.tgtype=23", "t.tgname='trip_members_max_members_guard_update' AND t.tgtype=19 AND t.tgenabled IN ('O','A')"],
      ["AND t.tgqual IS NULL", `AND pg_get_triggerdef(t.oid) LIKE '%WHEN (((old.status IS DISTINCT FROM ''invited''::text) OR ((new.permissions ->> ''access''::text) IS DISTINCT FROM ''retained_record_only''::text))) EXECUTE %'`],
      [`RAISE EXCEPTION 'the member limit is not checked by the 0115 trigger';
  END IF;`, `RAISE EXCEPTION 'the member limit is not checked when a status changes';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.trip_members'::regclass AND t.tgname='trip_members_max_members_guard'
      AND t.tgtype=7 AND t.tgqual IS NULL AND t.tgenabled IN ('O','A') AND t.tgfoid='public.enforce_trip_max_members()'::regprocedure) THEN
    RAISE EXCEPTION 'the member limit is not checked when a member is added';
  END IF;`],
    ],
  },
  "4450_safe_return_share_end_time.sql": {
    sha256: "19dfa98f00552f60d0f6b5fbe9c87b24ed04c49f65f9100c633f6a3659105bbc", line: 21,
    turn: [
      ["IF EXISTS (SELECT FROM pg_constraint", "IF NOT EXISTS (SELECT FROM pg_constraint"],
      ["AND conname='safe_return_live_shares_active_has_end')", `AND conname='safe_return_live_shares_active_has_end' AND convalidated
      AND pg_get_constraintdef(oid) = $c$CHECK (((status <> 'active'::text) OR (expires_at IS NOT NULL)))$c$)`],
      ["the end time of a location share is already required", "the end time of a location share is not required"],
    ],
  },
  "4451_safe_return_one_share_per_contact.sql": {
    sha256: "7e722bc8b69c1b74314e2f606839111a5373284a94ead965b64671004eb738db", line: 17,
    turn: [
      ["IF to_regprocedure('public.start_safe_return_share()') IS NOT NULL THEN", `IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.safe_return_live_shares'::regclass
      AND tgname='start_safe_return_share' AND tgfoid=to_regprocedure('public.start_safe_return_share()') AND tgenabled IN ('O','A')) THEN`],
      ["start_safe_return_share is already installed", "start_safe_return_share is not installed"],
    ],
  },
  "4455_release_interrupted_account_deletion.sql": {
    sha256: "5b0b8dae7555306ec43b157143daadb39be108c8b8a54c56d87641d73c85e44a", line: 13,
    turn: [
      ["IF to_regprocedure('public.release_interrupted_account_deletion(uuid,uuid,uuid,text)') IS NOT NULL THEN", "IF to_regprocedure('public.release_interrupted_account_deletion(uuid,uuid,uuid,text)') IS NULL THEN"],
      ["release_interrupted_account_deletion is already installed", "release_interrupted_account_deletion is not installed"],
    ],
  },
  "4462_layover_server_return_reminders.sql": {
    sha256: "812c4e4547061ba1eac43f3979d55cf2910177e040eed1e411166b8acfc0d15c", line: 17,
    turn: [
      ["IF EXISTS (SELECT FROM public.feature_flags", "IF NOT EXISTS (SELECT FROM public.feature_flags"],
      ["reminders is there already", "reminders is missing"],
    ],
  },
  // These three already check their own installed bodies. Change only the
  // digests superseded by recorded, byte-pinned successors. In particular,
  // leave privilege, search path, return type and uniqueness checks intact.
  "4460_trail_departure_after_lost_dispute.sql": {
    sha256: "785e8f7d9dca4402731df42e4a9469369ae12ac24866085f39441428d6e37985", line: 48, turn: [],
    later: [{ file: "4491_rab_confirmed_tax.sql", sha256: "d6cfaa18e49967feb4bc04c8f181078ed794668433b78d5e4bf2f39fa1c03022",
      turn: [["b203dbc0e3f4b68271434375dd421954", "212d395026d429b399a4ea58790d2819"]] },
      // 4503 depends on 4491. This substitution only matches after the 4491 check above.
      { file: "4503_trail_open_buddy_dispute.sql", sha256: "831e729942bc88c3c5d3bff8e757392cd9b187c315052ee70e06145033a1db5b",
        turn: [["212d395026d429b399a4ea58790d2819", "5fd2e9991bf2a80ae67350586582a6a8"]] }],
  },
  "4467_rab_one_change_decision.sql": {
    sha256: "d0488b9d6c4a7c1756c6b2f33d468db603e78d1341e4a2966e367b8b75028d1f", line: 427, turn: [],
    later: [{ file: "4492_rab_booking_change_amounts.sql", sha256: "76e548b6f8ad9caeea4ab96d951b91ddeaa275778a83455910dc1a0647e91fbb",
      turn: [
        ["fa061dafd6b8f5b93b35970bfa2e093b", "42ae21a21e1271e84024e26d80fe18cf"],
        ["3e765bb601edde29dc44254f3d6ed996", "03499aebd912e01307d008490bc63591"],
      ] }],
  },
  // 4499 changes only the host ranking. Require both exact sources and the new installed body.
  "4476_telegraph_repeats_and_group_host.sql": {
    sha256: "243e05fc81e816bec15a88b3f45d0215d8854b633122a78ac416cd7ab173b7e2", line: [38, 256], turn: [],
    later: [{ file: "4499_telegraph_host_eligibility.sql", sha256: "7e8d92e5ac892fbe2cd17617c6a6929d83b05f2336f9094e134365b3976d9845",
      turn: [["1a4fde66146a78c61b8035bdab444c62", "095a3e372b808e6bea158000ecfc09d7"]] }],
  },
  "4471_trip_proposal_expiry.sql": {
    sha256: "30e83368aa6f42efe3986a5aafb0c6e598a8abb98a1f02231a3f36602fb324c1", line: 48, turn: [],
    later: [
      { file: "4473_trip_places_under_the_lock.sql", sha256: "81af728c505e88c6cc970fccf4ea582b80dcbaa4d22e8b59b462d1f9dd16695f",
        turn: [["dafba875fdaee757e9b22ee2a98b85dc", "3a42975afa75597a1e936dbc2b7f5a82"]] },
      { file: "4474_trip_proposal_finished_plan.sql", sha256: "09770d9dd590d0f249f06a47267def49ca6f6ca7422b4b964296bbff7de723b8",
        turn: [["dafba875fdaee757e9b22ee2a98b85dc", "b7f868a1d3d80bf2d7cb6b8f6b5989d8"]],
        withEarlier: { file: "4473_trip_places_under_the_lock.sql",
          turn: [["3a42975afa75597a1e936dbc2b7f5a82", "4463bd0bf3a5385b6fd1945766a5d40a"]] } },
    ],
  },
  // 4491's apply guard expects the previous two charge bodies. Its rollback
  // pins the exact installed versions that must be present after a commit.
  "4491_rab_confirmed_tax.sql": {
    sha256: "d6cfaa18e49967feb4bc04c8f181078ed794668433b78d5e4bf2f39fa1c03022", line: 7,
    turn: [
      ["daa28b7c14a7fec7437b8848d5483ed549d4fcf193980d53ad85e6ae102958f8", "4559ddc4fb5b6823791f1c049841a0c723f01f3cb8bcc5d8628f96f532cee425"],
      ["c76e2b4fd6699a76a4dc48d2d27ae3ec5158801ae0f95400bfc0c1bf9e2fd512", "ab47dada6e54a3046a5638aee4d96a6ea9f7e5fca1d1e4f4b85b1e0683cdad56"],
    ],
  },
};

/** The guard of an installed file, turned round, or undefined when a pinned text differs: then it runs as written. */
function installedGuardCheck(file: string, sql: string, block: PostconditionBlock, applied: ReadonlySet<string>,
  sqlOf: (name: string) => string | null): string | undefined {
  const spec = installedGuards[file];
  if (!spec || !applied.has(file)) return;
  const lines = typeof spec.line === "number" ? [spec.line] : spec.line;
  if (!lines.includes(block.firstLine)) return;
  const digest = (source: string) => createHash("sha256").update(source).digest("hex");
  if (digest(sql) !== spec.sha256) return;
  const turn = [...spec.turn];
  const verified = new Set<string>();
  for (const next of spec.later ?? []) {
    if (!applied.has(next.file)) continue;
    if (digest(sqlOf(next.file) ?? "") !== next.sha256) return;
    const variant = next.withEarlier;
    turn.push(...(variant && verified.has(variant.file) ? variant.turn : next.turn));
    verified.add(next.file);
  }
  if (!turn.length) return;
  let text = block.text;
  for (const [refused, required] of turn) {
    if (text.split(refused).length !== 2) return;
    text = text.replace(refused, () => required);
  }
  return text;
}

// Earlier checks describe the database at apply time. A successor can change
// the checked code or replace a temporary apply-time measurement. Pin both
// sources and keep the original assertion until that successor is recorded.
const historicalChecks: Record<string, { lines: number[]; hash: string; successor: string; successorHash: string }> = {
  "4350_roam_inbox_receipts.sql": {
    lines: [4], hash: "f6f471b98f72242b3404fb701223fa7e9d8361babcd8915250908d8f674938be",
    successor: "4390_roam_last_call.sql", successorHash: "51f0c922ef06406a66a133ca59a94500ad1c7fc8d9189317b628553756da462f",
  },
  "2085_converge_absent_seeded_flags.sql": {
    lines: [73, 97], hash: "a9a56b3a3d6348ac86c6511fd50a3024054fbdb578e75fc72b8f096b4255886a",
    successor: "3932_retire_rent_buddy_kyc_override.sql", successorHash: "1773886c9a7e022b014906e5d15c22c20269f66012db1fb507e9c3d4d83ee3a3",
  },
  "2190_memory_lifecycle_fixes.sql": {
    lines: [318], hash: "f9703292c0b0d89b547ee5ee0a64c702a8c69c5d5c9bafb64700fabcd0280dd7",
    successor: "2994_memory_relations_and_outbox_consumer.sql", successorHash: "c9ec9dff507e22795733b27cb7f66cc9895c93c4b924589ed66481b347fe0c31",
  },
  "2973_security_definer_execute_boundary.sql": {
    lines: [419], hash: "bca8cc7ec445d9916470015bd658ef35ce97b729f43e7b137ab257dadf1767d7",
    successor: "3992_memory_import_batches.sql", successorHash: "538b45c9bd078a3b4e537185a0411b6380c401994b7847d776a5a4c84f685cbb",
  },
  "2782_trip_transport_segments.sql": {
    lines: [249], hash: "8e0023d8c4da16e4970d9160ed1ae52f95a851c7c0333bbb9a85b68aab68e6c8",
    successor: "3826_trip_kernel_flight_segments.sql", successorHash: "4aabf3ef4838f2a91c7c9c11d50a94df8b25e93562f2d928401aa61962e6f8f4",
  },
  "4047_post_media_owner_descriptions.sql": {
    lines: [23], hash: "81acf3f0401c3fc4038fa369ee88ae8aaeb9659638c9e1bee8edfb8f2c8e89cd",
    successor: "4399_client_database_access.sql", successorHash: "608366dea1730fff4b578614948397bbe375c2168ada3b506efbe091278ee3c7",
  },
  "3363_place_copies_client_column_grants.sql": {
    lines: [179], hash: "8189a754d60ff8d0ae833726344d572c3531c75c5ff6152a2a22128e4a7cedd9",
    successor: "4047_post_media_owner_descriptions.sql", successorHash: "81acf3f0401c3fc4038fa369ee88ae8aaeb9659638c9e1bee8edfb8f2c8e89cd",
  },
  "3365_post_media_write_boundary.sql": {
    lines: [195], hash: "0fc0f3f7260630cc5fa2566b2d8bd91a612b7a6088757c2b8a3484865592fea5",
    successor: "4047_post_media_owner_descriptions.sql", successorHash: "81acf3f0401c3fc4038fa369ee88ae8aaeb9659638c9e1bee8edfb8f2c8e89cd",
  },
  "3376_discovery_recommendations_per_request.sql": {
    lines: [298], hash: "c26eea61329496eb613b4c7313760ce2f4b5a605f150387ef178e9999f732d5c",
    successor: "4059_discovery_request_event_retention.sql", successorHash: "9bcf1841ce9ff78492806df08dd102fe1760102a37f257432820020d364e77f3",
  },
  "3435_place_momentum_feature_version.sql": {
    lines: [203], hash: "ea4620ab120b5746110a1ad01551061e946efdbf297a51754713982ecb97b2ad",
    successor: "3988_discovery_trend_protected_contributions.sql", successorHash: "02ccb4403304c634f5905447db194f75eacbb39a0c3cd19baa4ad646322aa070",
  },
  "3477_discovery_trend_v2_rebuild.sql": {
    lines: [642], hash: "d79f421ce89ab7362191f147e45d27e501b9cd0981abc56ad66143cc10cdc2e3",
    successor: "3988_discovery_trend_protected_contributions.sql", successorHash: "02ccb4403304c634f5905447db194f75eacbb39a0c3cd19baa4ad646322aa070",
  },
  "3468_tag_permission_approval_required.sql": {
    lines: [64], hash: "165ea05842562100e0567251fe77d342bf349246bdb7ad2a087c09efddd1299d",
    successor: "4057_retire_tag_consent_copy_switch.sql", successorHash: "a0e6d825038aea3156b2c32c7ac66ba934186653a4f07a7139e19b2676135a6e",
  },
  "3503_client_sequence_privilege_boundary.sql": {
    lines: [113], hash: "78326cfe1b0c98f1a4d234cfe0937b0233aeea73ef967370c2605286a55d05b8",
    successor: "4072_booking_referral_provenance.sql", successorHash: "5115be2e7aa45aa1d662f6235dec90e04997228b2859773c842c18246829d079",
  },
  "3922_ranking_debug_samples_purge_flag.sql": {
    lines: [45], hash: "4c65b70e8a0bce92059ea7d4f6ad9f45c127d347bc0334044552358fe1ebe515",
    successor: "4054_discovery_ranking_debug_incidents.sql", successorHash: "57b502eb3af141bc6630418fd33666eafa1299bbd2b79b41708315880e187c6f",
  },
  "3768_trips_current_stage_and_home_timezone.sql": {
    lines: [214], hash: "8c4d5787a12264e407b227b9d3339463d907732ee357927c10c150c88ecb34e8",
    successor: "4291_trip_organizer_handover.sql", successorHash: "6019b6545caf11cffef26d9adc33ef9151c07545d3aa568e758757e468452800",
  },
  "3911_memory_kernel_create_participants_and_canonical_fields.sql": {
    lines: [534], hash: "b2a882936b0e6838ed18e9e92adcee460922a3ccbde524f8f17f8c3987634fc6",
    successor: "4041_media_recovery_retention.sql", successorHash: "834373b8e8b35ca679976729048b5df3c5e01354ddb0b44cae9d75c8bc52d442",
  },
  "3912_memory_kernel_item_visibility_and_moderation_restore.sql": {
    lines: [592], hash: "dc49402a726902fc6265d12c899e3be960e5f72a88731f4a4d94032086297cbd",
    successor: "4041_media_recovery_retention.sql", successorHash: "834373b8e8b35ca679976729048b5df3c5e01354ddb0b44cae9d75c8bc52d442",
  },
  "3913_memory_kernel_tag_block_gate.sql": {
    lines: [605], hash: "cd115dd8deca0f58b23aa469ac5843b724697c798b08930cebeb8f7aab361789",
    successor: "4041_media_recovery_retention.sql", successorHash: "834373b8e8b35ca679976729048b5df3c5e01354ddb0b44cae9d75c8bc52d442",
  },
  "3935_telegraph_member_window_sequence.sql": {
    lines: [262], hash: "3ce35e712ccbbe3b43fe48547e91bb4c507b96c38b88fb49c2d4cf84f428aef4",
    successor: "4005_telegraph_sequence_receipts.sql", successorHash: "233bb6b1c5177093c6614892df5e5930294a6decca6b4da0fb6c20092e1e4904",
  },
  "3974_trip_kernel_admin_restore_participant.sql": {
    lines: [62, 240], hash: "e40ae0463085a5a4683332c888113dcf5ae70369b23e36f7a20e9f497d72a47c",
    successor: "3979_trip_kernel_admin_restore_participant_reissue.sql", successorHash: "e29aded8eeff36620442a1c157f5728b89e2ae0dc84f46e3e6494d6e64c7a4f9",
  },
  "4385_trail_capture_withdrawal_fence.sql": {
    lines: [165], hash: "387c78fdb0b2aa787ebc26dc7ebdb8d71b10b0d8ed5f3693e8681601af707d8b",
    successor: "4395_trail_payment_cancellation.sql", successorHash: "dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0",
  },
};

// These migrations explicitly make helpers private to their SQL owners.
// 4385 renames the 4281 helper and keeps its replacement private too.
const privateHelpers = [
  ["3890_layover_service_write_audit.sql", "7871a06a186bc2884992473c739ab85eaf2cc622a2e270082f8c5c5224583dd3", [
    "public.layover_install_service_write_audit()",
  ]],
  ["3992_memory_import_batches.sql", "538b45c9bd078a3b4e537185a0411b6380c401994b7847d776a5a4c84f685cbb", [
    "public.memory_import_batches_enabled()",
    "public.memory_import_batches_reject_command(jsonb,text)",
  ]],
  ["4059_discovery_request_event_retention.sql", "9bcf1841ce9ff78492806df08dd102fe1760102a37f257432820020d364e77f3", [
    "public.purge_discovery_requests_by_creation_time(integer)",
  ]],
  ["4079_verified_booking_commission.sql", "6692d5044d282140d98683833d200f298e35fd38c35a78aa6ed3a47d972897ad", [
    "public.post_verified_booking_commission(uuid)",
    "public.reconcile_verified_booking_commission(uuid)",
  ]],
  ["4241_roam_delivery_sources.sql", "1ad7eb0e04092527cb72650ca9e95f8b3c4b969944b672bf589e853b851f8758", [
    "public.roam_unscoped_delivery_step(text,uuid,uuid,text)",
  ]],
  ["4254_roam_activity_pages.sql", "d1198f65398daa892f870a0c47689576f13905bf66e5dd347055b52c83fe8c68", [
    "public.roam_activity_rows(uuid,text,integer,uuid[])",
  ]],
  ["4281_trail_party_funding.sql", "81f8f411e6e8e411389ed4e9f9f0ee724e9893289849bf6e8d6a016add0beb51", [
    "public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)",
  ]],
  ["4287_rab_unsubmitted_reservation.sql", "9ff305e0ca123b85fc24d68e7fa89722dab3e98c7a7027537d49f387e2794c00", [
    "public.rab_record_payer_attestation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz)",
  ]],
  ["4316_rab_pilot_rescue_openings.sql", "6da0952d703531ef2c37e118bd6bec567c8e0c6a28bd44aff9696eaf66c23568", [
    "public.rab_store_rescue_signals(uuid,uuid,integer,jsonb)",
    "public.rab_open_pilot_rescue(uuid,text)",
    "public.rab_pilot_buddy_loss(uuid)",
  ]],
  ["4385_trail_capture_withdrawal_fence.sql", "387c78fdb0b2aa787ebc26dc7ebdb8d71b10b0d8ed5f3693e8681601af707d8b", [
    "public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)",
  ]],
  ["4395_trail_payment_cancellation.sql", "dfa4f749da37ab70317ed44824b1930185dfe0280f94943422e6b17d59ee2de0", [
    "public.trail_fare_payment_ended(uuid)",
    "public.trail_fare_share_ended(uuid,uuid,integer)",
    "public.trail_fare_returned(uuid,boolean)",
    "public.trail_fare_share_unsettled(uuid,uuid,integer)",
    "public.trail_fare_terms_changed(uuid)",
    "public.trail_fare_over(uuid)",
    "public.trail_fare_end_withdrawn()",
    "public.trail_fare_activity(uuid,integer,uuid)",
    "public.trail_fare_earlier(uuid,uuid,jsonb)",
    "public.trail_fare_share(uuid)",
    "public.trail_fare_share_waiting(uuid,uuid,integer)",
    "public.trail_fare_others_unpaid(uuid)",
    "public.trail_fare_blocks_new(uuid)",
    "public.trail_fare_news(uuid)",
    "public.trail_fare_paused(uuid)",
    "public.trail_fare_plain(text)",
    "public.trail_fare_same_activity(jsonb,jsonb,boolean)",
    "public.trail_fare_others_charged(uuid)",
    "public.trail_fare_others_withdrawing(uuid)",
    "public.trail_fare_open_case(uuid)",
    "public.trail_fare_returned_outside(uuid)",
    "public.trail_fare_report(uuid)",
    "public.trail_fare_bank(uuid)",
    "public.trail_fare_gone(uuid)",
    "public.trail_fare_direct(uuid)",
    "public.trail_fare_shown(uuid)",
    "public.trail_fare_unclaimed(uuid)",
    "public.trail_fare_fell(uuid)",
    "public.trail_fare_fallen(uuid)",
    "public.trail_fare_known(uuid)",
    "public.trail_fare_sends(uuid,bigint,timestamptz,text[])",
    "public.trail_fare_money(uuid)",
    "public.trail_fare_refunds(uuid)",
    "public.trail_fare_left(uuid)",
    "public.trail_fare_sent_for(uuid,text)",
    "public.trail_fare_operator_row(uuid)",
    "public.trail_fare_refund_underway(uuid)",
    "public.trail_fare_case_seen(uuid)",
    "public.trail_fare_carrier_said(uuid,jsonb)",
    "public.trail_fare_to_settle(uuid)",
  ]],
] as const;

function historicalOwnerCheck(file: string, sql: string, block: PostconditionBlock,
  applied: ReadonlySet<string>, sqlOf: (name: string) => string | null): string | undefined {
  const entry = historicalChecks[file];
  if (!entry || !entry.lines.includes(block.firstLine)) return;
  const payout = "4394_rab_single_payout_path.sql";
  const payoutHash = "b49f34d0335f5d54541639be512a76e8646d30aebae1f53bc2e52e8046a96c75";
  const payoutOnly = entry.successor.startsWith("4072_") && !applied.has(entry.successor) && applied.has(payout);
  if (!payoutOnly && !applied.has(entry.successor)) return;
  const successor = sqlOf(payoutOnly ? payout : entry.successor);
  const digest = (source: string) => createHash("sha256").update(source).digest("hex");
  if (!successor || digest(sql) !== entry.hash || digest(successor) !== (payoutOnly ? payoutHash : entry.successorHash)) return;
  const invalidHelper = (signature: string, hash: string) => `NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('${signature}')
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')='${hash}'
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
      AND has_function_privilege('service_role',p.oid,'EXECUTE'))`;
  switch (entry.successor.slice(0, 4)) {
    case "4390":
      // 4350's original check also accepts the pre-installation bodies.
      // After 4390 require exactly the final definitions, including the
      // unchanged public dispatcher. Keep all grants and column checks.
      return block.text
        .replace("96f272a79788393af9536151c250adaf", "4f6e9db625ae15ddc291a68f3a6bd5c5")
        .replace("eeb33f8c22309e24e3f6cc6d56bab4f2", "9f9daa891387dd532e2c123002a89fe9")
        .replace("true)\n ) AS expected", "true),\n   ('public.roam_issue_last_call(uuid)',NULL,'dde2e19e3d8353d067b8c71a514e6147',true)\n ) AS expected")
        .replace("NOT IN (item.original,item.updated)", "IS DISTINCT FROM item.updated");
    case "2994":
      // A trigger cannot be invoked as an RPC. Require the specific invoker
      // trigger and its enabled binding, keeping every other 2190 grant check.
      return block.text.replace("  -- Catch the DROP/CREATE", `  IF NOT EXISTS (
        SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
        WHERE t.tgrelid='public.memory_relations'::regclass
          AND t.tgname='trg_memory_relations_owner_matches' AND t.tgtype=23
          AND t.tgenabled IN ('O','A') AND NOT p.prosecdef AND p.prorettype='trigger'::regtype
          AND p.oid=to_regprocedure('public.memory_relations_owner_matches_source()')
      ) THEN RAISE EXCEPTION '2994: expected memory ownership trigger missing or changed'; END IF;
  -- Catch the DROP/CREATE`).replace("AND (p.proname LIKE 'memory",
        "AND p.oid <> 'public.memory_relations_owner_matches_source()'::regprocedure AND (p.proname LIKE 'memory");
    case "3992": {
      // The histories share the first two owners. Each branch adds its
      // own helpers. A partial branch must never relax the original check.
      const hasBooking = applied.has("4079_verified_booking_commission.sql");
      const hasFence = applied.has("4385_trail_capture_withdrawal_fence.sql");
      if (!hasBooking && !hasFence) return;
      const signatures: string[] = [];
      for (const [name, hash, functions] of privateHelpers) {
        if (name.startsWith("40") && !hasBooking) continue;
        if (name >= "4200" && !hasFence) continue;
        // Before 4395 its helpers do not exist. Any other private function still fails the check.
        if (name.startsWith("4395_") && !applied.has(name)) continue;
        if (!applied.has(name) || digest(sqlOf(name) ?? "") !== hash) return;
        signatures.push(...functions);
      }
      const ids = signatures.map(sig => `'${sig}'::regprocedure`).join(",\n         ");
      return block.text.replace("AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE');",
        `AND p.oid NOT IN (${ids})
     AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE');
  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.oid IN (${ids})
      AND (NOT p.prosecdef OR has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
           OR has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN RAISE EXCEPTION '2973: private helper definition or grants changed'; END IF;`);
    }
    case "3826":
      // The third assignment must be inside the new flight branch.
      return block.text.replace("IF n <> 2 THEN RAISE EXCEPTION '2782: expected 2", `IF d IS NULL OR
        regexp_count(split_part(split_part(d, E'      WHEN ''RECORD_FLIGHT_STATUS'' THEN\\n', 2),
          $next$WHEN 'UPDATE_TRANSPORT_SEGMENT',$next$, 1), $family$v_family[[:space:]]+:= 'transport';$family$) <> 1 THEN
        RAISE EXCEPTION '2782: flight transport assignment missing'; END IF;
  IF n <> 3 THEN RAISE EXCEPTION '2782: expected 3`);
    case "4291":
      return block.text.replace("      WHEN ''CANCEL_TRIP'', ''COMPLETE_TRIP'', ''ARCHIVE_TRIP'' THEN",
        " WHEN ''ORGANIZER_HANDOVER'' THEN");
    case "3932":
      // 3932 retires the KYC override outright. Even a disabled row is drift.
      if (block.firstLine === 97) return `DO $retired$ BEGIN
        IF EXISTS (SELECT FROM public.feature_flags WHERE flag = 'rent_buddy_allow_bookings_without_kyc') THEN
          RAISE EXCEPTION '3932: retired booking override is present';
        END IF;
      END $retired$;`;
      return block.text.replace(",\n     'rent_buddy_allow_bookings_without_kyc'", "")
        .replace("n <> 6", "n <> 5").replace("expected 6 converged", "expected 5 surviving");
    case "3988":
      // The protected-zone version applies only while zones are active.
      return block.text.replace("c_feature    CONSTANT text := ''discovery-row-activity-v2''",
        "c_feature    CONSTANT text := CASE WHEN EXISTS (SELECT 1 FROM public.protected_zones z WHERE z.active) THEN ''discovery-row-activity-v2+protected-contributions-v1'' ELSE ''discovery-row-activity-v2'' END");
    case "4399":
      // Descriptions are edited through the API after 4399. The service
      // must retain access and neither client role may edit media directly.
      return block.text.replace(/IF NOT \(has_column_privilege\('authenticated'[\s\S]*?END IF;/, `IF NOT has_table_privilege('service_role','public.post_media','UPDATE')
      OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated']) r
                 WHERE has_any_column_privilege(r, 'public.post_media','SELECT,INSERT,UPDATE,REFERENCES')) THEN
    RAISE EXCEPTION '4399: unexpected media access after 4047';
  END IF;`);
    case "4047":
      // 4399 withdraws client access even to the two description columns.
      // A target that installed 4047 last must fail until reconciled.
      if (block.firstLine === 195 && applied.has("4399_client_database_access.sql")) {
        if (digest(sqlOf("4399_client_database_access.sql") ?? "") !== "608366dea1730fff4b578614948397bbe375c2168ada3b506efbe091278ee3c7") return;
        return block.text.replace("  -- anon: no write of any kind.", `  ins_ok := ARRAY[]::text[];
  upd_ok := ARRAY[]::text[];`);
      }
      if (block.firstLine === 179) {
        // Only authenticated readers gain the two description fields.
        const description = "(t = 'post_media' AND r = 'authenticated' AND a.attname IN ('caption','alt_text'))";
        return block.text
          .replace("a.attname::text <> ALL (granted)", `a.attname::text <> ALL (granted) AND NOT ${description}`)
          .replace("a.attname::text = ANY (granted)", `(a.attname::text = ANY (granted) OR ${description})`);
      }
      return block.text.replace("  -- anon: no write of any kind.", `  ins_ok := array_remove(array_remove(array_remove(ins_ok, 'duration_seconds'), 'width'), 'height');
  upd_ok := ARRAY['caption','alt_text'];
  IF NOT (has_column_privilege('authenticated',rel,'caption','UPDATE')
      AND has_column_privilege('authenticated',rel,'alt_text','UPDATE')) THEN
    RAISE EXCEPTION '4047: media description writes missing';
  END IF;`);
    case "4059":
      // 4059 separately rejects direct reads. Preserve the writer requirement
      // and validate read access via its bounded view, even on a partial run.
      return block.text.replace("AND has_table_privilege('service_role', 'public.recommendations', 'SELECT'))",
        "AND has_table_privilege('service_role', 'public.recommendations_visible', 'SELECT'))")
        .replace("cannot INSERT and SELECT recommendations.", "cannot insert recommendations and read recommendations_visible.");
    case "4057":
      return block.text.replace(
        "flag IN ('tag_permission_approval_required_enabled', 'tag_permission_consent_copy_enabled')) <> 2",
        `flag = 'tag_permission_approval_required_enabled') <> 1
     OR EXISTS (SELECT FROM public.feature_flags WHERE flag = 'tag_permission_consent_copy_enabled')`)
        .replace("expected both flags present", "expected approval flag and no retired consent copy flag");
    case "4054":
      return block.text.replace("IF NOT EXISTS (SELECT 1 FROM public.feature_flags",
        "IF EXISTS (SELECT 1 FROM public.feature_flags")
        .replace("purge_enabled is absent.", "purge_enabled was reinstated.")
        .replace("END $post$;", `  IF NOT EXISTS (SELECT FROM public.feature_flags
        WHERE flag='ranking_debug_incident_capture_enabled'
          AND (enabled IS FALSE OR (enabled IS TRUE AND EXISTS (
            SELECT FROM public.ranking_debug_incidents WHERE closed_at IS NULL
              AND capture_until > statement_timestamp()))))
      OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.purge_ranking_incident_samples()'::regprocedure
        AND has_function_privilege('service_role',p.oid,'EXECUTE')
        AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
        AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')) THEN
    RAISE EXCEPTION '4054: expected incident-scoped capture and service-only purge';
  END IF;
END $post$;`);
    case "4072": {
      // These identity sequences are reserved to their database owners.
      // Keep the original client and default ACL checks for every sequence.
      const restricted: string[] = payoutOnly ? [] : ["public.discovery_booking_referral_taps_id_seq"];
      if (applied.has(payout)) {
        if (digest(sqlOf(payout) ?? "") !== payoutHash) return;
        restricted.push("public.rab_payout_switch_id_seq");
      }
      const commission = "4079_verified_booking_commission.sql";
      if (applied.has(commission)) {
        if (digest(sqlOf(commission) ?? "") !== "6692d5044d282140d98683833d200f298e35fd38c35a78aa6ed3a47d972897ad") return;
        restricted.push("public.rent_buddy_commission_proofs_seq_seq");
      }
      const ids = restricted.map(name => `'${name}'::regclass`).join(", ");
      return block.text.replace("AND CASE WHEN c.relkind = 'S' THEN NOT has_sequence_privilege",
        `AND c.oid NOT IN (${ids})
     AND CASE WHEN c.relkind = 'S' THEN NOT has_sequence_privilege`)
        .replace("IF v_svc IS NOT NULL THEN", `IF EXISTS (SELECT FROM unnest(ARRAY[${ids}]) AS private_seq(id)
      WHERE has_sequence_privilege('service_role', id, 'USAGE,SELECT,UPDATE')) THEN
    RAISE EXCEPTION '3503: private booking sequence accessible to service_role';
  END IF;
  IF v_svc IS NOT NULL THEN`);
    }
    case "4041":
      return block.text.replace("position('(v_write->>''source_post_id'')::uuid' IN def) = 0",
        `position('public.insert_memory_media_item(v_actor,v_memory_id,v_write)' IN def) = 0
     OR ${invalidHelper("public.insert_memory_media_item(uuid,uuid,jsonb)", "6a00315681b293ad1f33f524fee13c5002c7bfa789f2ffc7811a0b8bba0800e2")}`);
    case "4005":
      return block.text.replace("position('telegraph_window_first_sequence' IN pg_get_functiondef('public.telegraph_backfill_message_sequences(uuid)'::regprocedure)) = 0",
        invalidHelper("public.telegraph_backfill_message_sequences(uuid)", "0cffbb67642c4acdbdb072b4b3647ca2efb4307ba46258f51f61deba925ce4c8"));
    case "4395":
      // 4395 extends two of the four definitions 4385 pinned. Require exactly
      // the extended ones, and keep the other two, every grant and the column.
      return block.text
        .replace("e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910", "906b94b411889bbf4e834bb08e25a0f9063c6539f8b8a5fbf0b2a780c94390fa")
        .replace("33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695", "a314e4d7b804fbbe5e934effce3b7807601aa307f46b34b8a77046f666387b30");
    case "3979":
      if (block.firstLine === 62) return block.text
        .replace("position('ADMIN_RESTORE_PARTICIPANT' in d) > 0", "position('ADMIN_RESTORE_PARTICIPANT' in d) = 0")
        .replace("is already present; this migration is not idempotent by design", "is missing after the reissue");
      // The reissue measures the restored branch directly, without pg_temp.
      return postconditionBlocks(successor).find(b => b.firstLine === 251)?.text;
  }
  return undefined;
}
