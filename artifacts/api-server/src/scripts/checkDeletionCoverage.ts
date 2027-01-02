/**
 * check:deletion-coverage — every user-LINKED table has a stated deletion fate.
 *
 * Plain Node + the committed baseline. No database, no network, no credentials:
 * it reads baseline/20260819_baseline_structure.sql, derives which tables are
 * linked to a user account, and asserts each appears in exactly one bucket of
 * src/lib/deletionDispositions.ts.
 *
 * ── THE DENOMINATOR IS MEASURED, NOT GUESSED (corrected 2026-09-08) ──────────
 * This gate used to answer "is this table about a user?" by matching 18
 * recognised COLUMN NAMES. A column name is a convention, not a fact: a table
 * can carry a person's uuid behind a FOREIGN KEY to profiles/auth.users and
 * carry no recognised name at all. So the gate reported 248 user-keyed tables
 * while the schema declares 366, and 91 tables — `blocks`, `appeals`,
 * `moderation_actions`, `reviews`, `media_assets`, `user_restrictions`,
 * `user_mutes`, `safe_return_contacts`, `trip_documents` and `profiles` itself
 * among them — sat outside the universe a legal-surface guard is supposed to
 * govern. Worse, tables the deletion service ALREADY erases could not be
 * recorded as erased: an entry the name list could not see was reported as a
 * STALE ENTRY, so the manifest was pushed to under-state real behaviour.
 *
 * The universe now comes from src/lib/deletion/userLink.ts, which walks the
 * foreign-key graph of the dump. Column names still contribute — they are the
 * only evidence for a uuid no constraint backs — but they are never the sole
 * source of truth. Every table gets a STATED REASON, printable with --json.
 *
 * WHAT IT ENFORCES: that a NEW user-linked table cannot be added without
 * someone writing down what happens to it when a user deletes their account.
 *
 * WHAT IT DOES NOT ENFORCE — stated rather than implied:
 *   * that UNCLASSIFIED_BACKLOG / DENOMINATOR_CORRECTION_BACKLOG entries are
 *     safe. They are not. Being on those lists means the data survives deletion
 *     and nobody has decided whether it should. Both counts are printed on
 *     every run so the debt stays visible.
 *   * that ERASED_BY_CASCADE entries are actually erased. This checks the
 *     manifest against the schema, not against the service's behaviour.
 *   * post-baseline tables. The baseline is the 2026-08-19 snapshot; tables
 *     created after cutover (the journey_* family is live on production and
 *     absent here) are invisible to this check until someone types their names
 *     into deletionDispositions.POST_BASELINE_TABLES by hand. Their COLUMNS without a foreign key are read from src/migrations/ (leftoverProblems, 2026-12-19).
 *
 *     ── MEASURED 2026-10-04, because "recapture will fix it" was wrong ───────
 *     This gate reads TWO things and neither is the migration chain: the
 *     2026-08-19 dump, and that hand-written list (passed as `extraTables`).
 *     Nothing reads src/migrations/. So a migration that CREATEs a user-keyed
 *     table enters the denominator only if a person remembers to register it,
 *     and FORGETTING IS NOT A FAILURE THIS GATE CAN REPORT — the table is not in
 *     the baseline, so it is not in the denominator, so this script exits 0 while
 *     the table has no stated deletion fate at all.
 *
 *     Recapture does not close that. Recapture snapshots PRODUCTION, so it can
 *     only ever see APPLIED migrations; a committed-but-unapplied migration's
 *     tables are invisible to the dump, to a recapture of it, and to
 *     baseline/*_production_tables.txt alike. The creator-ledger tables
 *     (2901 / 2920 / 2921 / 3387) were exactly that: absent from all three, and
 *     carrying money owed to a named person plus the admin who held it.
 *
 *     The size of the gap is a number, not a worry, and the thing that measures
 *     it already ships: scripts/lib/canonicalSchema.ts replays every file in
 *     migrations/ and src/migrations/ over this same baseline (754 files) and
 *     backs check:schema-references. It knows 529 tables; 142 are post-baseline;
 *     114 of those, the five creator-ledger tables included, were named in no
 *     bucket of the manifest on 2026-10-04.
 *
 *     READING THE CHAIN IS THE FIX, and the cheap half of it needs no new
 *     parser: "every table the canonical chain creates is named in the manifest"
 *     is a presence check over canonicalSchema.columns, and it is the half that
 *     would have caught these five. It is not this change, because it reports
 *     114 tables at once and the failure text below forbids parking a new table
 *     in either dated backlog — correctly. Classifying them needs more: that
 *     wants the FK graph, which userLink.ts gets from the dump's format via
 *     lib/deletion/schemaFacts.ts, not from migration DDL.
 *   * a user's uuid in a `text` column or inside jsonb. The foreign-key graph
 *     cannot see it and neither can the name rules. AMBIGUOUS is where the
 *     schema's inability to tell is made visible instead of assumed away.
 *
 * Exit 0 only if every user-linked table is classified exactly once.
 *
 *   node --import tsx/esm src/scripts/checkDeletionCoverage.ts
 *   node --import tsx/esm src/scripts/checkDeletionCoverage.ts --json
 *   node --import tsx/esm src/scripts/checkDeletionCoverage.ts --leftovers
 *   node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals ../../docs/qualification/deletion-table-rulings
 *
 * ── THE PROPOSALS (2026-12-24) ───────────────────────────────────────────────
 * lib/deletion/proposals/ says for each undecided table what could happen to it.
 * This check prints that list under the undecided tables and beside them: a
 * proposal is no decision, both dated backlogs stay as they are, and
 * lib/deletion/approvals.ts holds what the owner said yes to. It fails for a
 * proposal that names a table or a column that is not there, that does not do
 * what its words say, that contradicts the measurement (lib/deletion/tableFates.ts),
 * or whose approval no longer fits it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BASELINE_PATH } from "./parseBaselineSchema.js";
import { classifyUserLinks, userLinkCounts } from "../lib/deletion/userLink.js";
import type { UserLinkFact } from "../lib/deletion/types.js"; import { GENERAL_NAMES, LEFTOVER_IDS, RULINGS, type LeftoverId } from "../lib/deletion/leftoverIds.js"; import { replayTables, schemaSources, unkeyedPersonColumns, type PersonColumn } from "../lib/deletion/personColumns.js";
import {
  ERASED_BY_CASCADE,
  ANONYMISED_FK_NULLED,
  DELETION_FLOW_TABLES,
  RETAINED_WITH_REASON,
  AWAITING_OWNER_DECISION,
  UNCLASSIFIED_BACKLOG,
  DENOMINATOR_CORRECTION_BACKLOG,
  POST_BASELINE_TABLES,
} from "../lib/deletionDispositions.js";
import { approvedProposals, APPROVALS, GROUP_NAME } from "../lib/deletion/approvals.js";
import { ACTS, FATES, PROPOSAL_GROUPS, TABLE_PROPOSALS, takesEveryRow, type RulingStep } from "../lib/deletion/proposals/index.js";
import { proposalFiles, proposalText, standings, type Proposed } from "../lib/deletion/proposals/report.js";
import { evidenceProblems, readFates } from "../lib/deletion/tableFates.js";

/**
 * FLOORS. A denominator that shrinks is the failure mode this whole change
 * exists to prevent, and a silent shrink would look exactly like a pass. These
 * are the measured values on 2026-09-08; they may only be revised UPWARD, or
 * downward in a change that says in its message which tables left the schema.
 */
export const TOTAL_TABLE_FLOOR = 380;
/** The 248 the old column-name heuristic found. The measured answer is a superset. */
export const NAME_HEURISTIC_FLOOR = 248;
export const GOVERNED_FLOOR = 360;
export const DIRECT_FLOOR = 290;

/** Every table linked to a user account, with the reason it is in scope. */
export function userLinkFacts(sql: string): Map<string, UserLinkFact> {
  return classifyUserLinks({ sql, extraTables: POST_BASELINE_TABLES });
}

/**
 * The deletion denominator: table -> the reason(s) it is in scope.
 *
 * Kept as Map<string, string[]> because callers (and the coverage suite) treat
 * the value as "the evidence that put this table here". It used to be the list
 * of matching column names; it is now the stated reasons from the user-link
 * graph, which is strictly more information in the same shape.
 */
export function userKeyedTablesFromBaseline(sql: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of userLinkFacts(sql).values()) {
    if (f.governed) out.set(f.table, f.reasons);
  }
  return out;
}

export interface CoverageProblem { kind: string; table: string; detail: string }

/**
 * @param postBaselineExempt tables the baseline predates, which are therefore
 *   exempt from the STALE ENTRY check. Defaults to the manifest's own list;
 *   passed explicitly by the tests, because a post-baseline entry's staleness is
 *   otherwise unreachable — the same exemption that makes the entry legal makes
 *   the check that would catch it unobservable.
 */
export function computeProblems(
  tables: Map<string, string[]>,
  postBaselineExempt: readonly string[] = POST_BASELINE_TABLES,
): CoverageProblem[] {
  const problems: CoverageProblem[] = [];
  const erased = new Set(ERASED_BY_CASCADE);
  const nulled = new Set(ANONYMISED_FK_NULLED);
  const flow = new Set(DELETION_FLOW_TABLES);
  const retained = new Set(RETAINED_WITH_REASON.map((r) => r.table));
  const awaiting = new Set(AWAITING_OWNER_DECISION.map((r) => r.table));
  const backlog = new Set(UNCLASSIFIED_BACKLOG);
  const correction = new Set(DENOMINATOR_CORRECTION_BACKLOG);

  for (const [t] of tables) {
    const buckets = [
      erased.has(t) && "ERASED_BY_CASCADE",
      nulled.has(t) && "ANONYMISED_FK_NULLED",
      flow.has(t) && "DELETION_FLOW_TABLES",
      retained.has(t) && "RETAINED_WITH_REASON",
      awaiting.has(t) && "AWAITING_OWNER_DECISION",
      backlog.has(t) && "UNCLASSIFIED_BACKLOG",
      correction.has(t) && "DENOMINATOR_CORRECTION_BACKLOG",
    ].filter(Boolean) as string[];

    if (buckets.length === 0) {
      problems.push({
        kind: "UNCLASSIFIED NEW TABLE",
        table: t,
        detail:
          `is linked to a user account but appears in no bucket of deletionDispositions.ts. ` +
          `Decide what happens to it on account deletion: add it to ERASED_BY_CASCADE (and clear it in ` +
          `AccountDeletionService), or to RETAINED_WITH_REASON with a reason a user could be shown. ` +
          `If the fate is genuinely an OWNER's to decide, AWAITING_OWNER_DECISION is the honest bucket — but only ` +
          `when the decision has an identifier, somewhere it is written down, and a mechanism that refuses the DELETE ` +
          `meanwhile; "nobody has thought about it yet" is not an open decision and does not qualify. ` +
          `Do NOT add it to UNCLASSIFIED_BACKLOG — that list is a dated record of pre-existing debt, not a place to put new tables. ` +
          `Do NOT add it to DENOMINATOR_CORRECTION_BACKLOG either — that list is closed: it is the dated record of the 91 tables ` +
          `the old column-name denominator could not see, not a second hiding place.`,
      });
    } else if (buckets.length > 1) {
      problems.push({ kind: "DOUBLE-CLASSIFIED", table: t, detail: `appears in ${buckets.join(" and ")}` });
    }
  }

  // Stale entries keep the manifest honest over time.
  for (const list of [
    { name: "ERASED_BY_CASCADE", items: ERASED_BY_CASCADE },
    { name: "ANONYMISED_FK_NULLED", items: ANONYMISED_FK_NULLED },
    { name: "DELETION_FLOW_TABLES", items: DELETION_FLOW_TABLES },
    { name: "AWAITING_OWNER_DECISION", items: AWAITING_OWNER_DECISION.map((r) => r.table) },
    { name: "UNCLASSIFIED_BACKLOG", items: UNCLASSIFIED_BACKLOG },
    { name: "DENOMINATOR_CORRECTION_BACKLOG", items: DENOMINATOR_CORRECTION_BACKLOG },
  ]) {
    const postBaseline = new Set(postBaselineExempt);
    for (const t of list.items) {
      // Post-baseline tables are classified but not yet in the snapshot; they
      // stop being exempt once the baseline is recaptured.
      if (!tables.has(t) && !postBaseline.has(t)) {
        problems.push({
          kind: "STALE ENTRY",
          table: t,
          detail: `listed in ${list.name} but is not a user-linked table in the baseline. Remove it.`,
        });
      }
    }
  }
  for (const r of RETAINED_WITH_REASON) {
    if (!r.reason || r.reason.trim() === "") {
      problems.push({ kind: "EMPTY REASON", table: r.table, detail: "RETAINED_WITH_REASON needs a written reason." });
    }
  }
  problems.push(...openDecisionProblems(AWAITING_OWNER_DECISION));
  return problems;
}

/**
 * An open decision that names neither the question nor what holds it open is a
 * shrug in a bucket, and would make AWAITING_OWNER_DECISION the third hiding
 * place its own documentation forbids. Takes its entries as an argument so a
 * test can prove the rejection on a bad entry rather than on the live manifest,
 * which is (and should stay) well-formed.
 */
export function openDecisionProblems(
  entries: ReadonlyArray<{ table: string; decision: string; heldOpenBy: string }>,
): CoverageProblem[] {
  const problems: CoverageProblem[] = [];
  for (const r of entries) {
    if (!r.decision || r.decision.trim().length < 40) {
      problems.push({
        kind: "UNNAMED DECISION",
        table: r.table,
        detail:
          "AWAITING_OWNER_DECISION must name the owner decision (its identifier and where it is written down) — " +
          "otherwise this bucket means no more than UNCLASSIFIED_BACKLOG while sounding like it does.",
      });
    }
    if (!r.heldOpenBy || r.heldOpenBy.trim().length < 40) {
      problems.push({
        kind: "NOTHING HOLDS IT OPEN",
        table: r.table,
        detail:
          "AWAITING_OWNER_DECISION must state what stops either answer being taken by default (the migration and the " +
          "refusal it installs). Without that the rows are simply governed by whatever the cascades already do, which " +
          "is a decision made by omission.",
      });
    }
  }
  return problems;
}

/**
 * The six headline counts, plus the vacuity floors. Returns the problems the
 * COUNTS themselves reveal — a shrunken denominator is a failure even when
 * every table in it is classified.
 */
export function denominatorProblems(links: Map<string, UserLinkFact>): CoverageProblem[] {
  const c = userLinkCounts(links);
  const out: CoverageProblem[] = [];
  const floor = (label: string, got: number, min: number, why: string) => {
    if (got < min) out.push({ kind: "DENOMINATOR SHRANK", table: label, detail: `${got} < floor ${min} — ${why}` });
  };
  floor("TOTAL APPLICATION TABLES", c.TOTAL_APPLICATION_TABLES, TOTAL_TABLE_FLOOR,
    "the dump parsed far fewer tables than it holds, so the scan has lost its subject");
  floor("GOVERNED", c.GOVERNED, GOVERNED_FLOOR,
    "the deletion denominator has shrunk; tables have fallen out of the universe this gate governs");
  floor("DIRECT USER-LINKED", c.DIRECT_USER_LINKED, DIRECT_FLOOR,
    "the foreign-key scan is finding fewer user constraints than the schema declares");
  if (c.GOVERNED < NAME_HEURISTIC_FLOOR) {
    out.push({
      kind: "DENOMINATOR SHRANK",
      table: "GOVERNED",
      detail:
        `${c.GOVERNED} governed tables is FEWER than the ${NAME_HEURISTIC_FLOOR} the column-name heuristic ` +
        `alone used to find. The measured graph is strictly more evidence, so this can only mean it lost tables.`,
    });
  }
  return out;
}

function main(): void { if (process.argv.includes("--leftovers")) { console.log(leftoverTable()); return; }
  const proposed: Proposed = { groups: PROPOSAL_GROUPS, proposals: TABLE_PROPOSALS, approvals: APPROVALS };
  if (process.argv.includes("--proposals")) { writeProposalFiles(process.argv[process.argv.indexOf("--proposals") + 1], proposed); return; }
  const sql = readFileSync(BASELINE_PATH, "utf8");
  const links = userLinkFacts(sql);
  const counts = userLinkCounts(links);
  const tables = new Map([...links.values()].filter((f) => f.governed).map((f) => [f.table, f.reasons]));

  if (process.argv.includes("--json")) {
    process.stdout.write(
      JSON.stringify(
        {
          counts,
          floors: { TOTAL_TABLE_FLOOR, NAME_HEURISTIC_FLOOR, GOVERNED_FLOOR, DIRECT_FLOOR },
          tables: [...links.values()],
          proposals: { undecided: UNDECIDED_TABLES, groups: standings(proposed).map(({ tables: own, ...each }) => ({ ...each, tables: own.length })), tables: TABLE_PROPOSALS },
        },
        null,
        1,
      ) + "\n",
    );
    return;
  }

  if (tables.size === 0) {
    console.error("✖ check-deletion-coverage: zero user-linked tables derived — the scan has no subject.");
    process.exit(1);
  }

  const ambiguous = [...links.values()].filter((f) => f.linkClass === "AMBIGUOUS").map((f) => f.table);

  console.log(
    `\ncheck-deletion-coverage: the user-link graph, measured from the baseline's FOREIGN KEYS\n` +
      `   TOTAL APPLICATION TABLES ${counts.TOTAL_APPLICATION_TABLES}\n` +
      `   DIRECT USER-LINKED       ${counts.DIRECT_USER_LINKED}  (a foreign key to public.profiles / auth.users, or the user record itself)\n` +
      `   INDIRECT USER-LINKED     ${counts.INDIRECT_USER_LINKED}  (an ownership-preserving foreign key to a user-linked row)\n` +
      `   DERIVED USER-LINKED      ${counts.DERIVED_USER_LINKED}  (an unbacked user column, or a hand registration in the manifest)\n` +
      `   AMBIGUOUS                ${counts.AMBIGUOUS}  (evidence that does not settle it — IN SCOPE, because "we cannot tell" is not "no")\n` +
      `   NOT USER-LINKED          ${counts.NOT_USER_LINKED}  (no evidence of any kind; each carries a stated reason)\n` +
      `   ─────────────────────────\n` +
      `   DENOMINATOR              ${counts.GOVERNED} table(s) that must have a stated deletion fate\n` +
      `                            (the column-name heuristic this replaced found ${NAME_HEURISTIC_FLOOR})\n` +
      `\n   ${ERASED_BY_CASCADE.length} erased by the cascade\n` +
      `   ${ANONYMISED_FK_NULLED.length} anonymised in place (FK identifier NULLed, row kept)\n` +
      `   ${DELETION_FLOW_TABLES.length} deletion-flow tables (not user content)\n` +
      `   ${RETAINED_WITH_REASON.length} retained with a written reason\n` +
      `   ${AWAITING_OWNER_DECISION.length} awaiting a NAMED owner decision, DELETE refused meanwhile ` +
      `(${[...new Set(AWAITING_OWNER_DECISION.map((r) => r.decision.split(" ")[0]))].sort().join(", ")})\n` +
      `   ${UNCLASSIFIED_BACKLOG.length} UNCLASSIFIED — survive deletion, undecided (owner decision D6)\n` +
      `   ${DENOMINATOR_CORRECTION_BACKLOG.length} UNCLASSIFIED and never triaged — the tables the old denominator could not see\n` +
      `   = ${UNCLASSIFIED_BACKLOG.length + DENOMINATOR_CORRECTION_BACKLOG.length} tables whose rows survive account deletion with nobody having ruled on them\n` +
      (ambiguous.length > 0
        ? `\n   AMBIGUOUS, and therefore needing a person: ${ambiguous.join(", ")}\n`
        : "") +
      `\n   Per-table reasons: node --import tsx/esm src/scripts/checkDeletionCoverage.ts --json\n`,
  );

  console.log(`${proposalText(proposed, UNDECIDED_TABLES)}\n`);
  const { tables: replayed, columns, every, problems: ids } = personIdProblems(BASELINE_PATH); const problems = [...denominatorProblems(links), ...computeProblems(tables), ...ids, ...proposalProblems(every, proposed), ...(TABLE_PROPOSALS.length > 0 ? evidenceProblems(TABLE_PROPOSALS, readFates(), [...LEFTOVER_IDS, ...GENERAL_NAMES]) : [])];
  console.log(`   ${columns.length} columns in ${replayed} tables of the dump AND the migrations can keep a person's id with no foreign key to clear it:\n   ${RULINGS.map((ruling) => `${LEFTOVER_IDS.filter((entry) => entry.ruling === ruling).flatMap((entry) => entry.columns).length} ${ruling}`).join(", ")}. The last three are proposals (--leftovers prints them).\n`);
  if (problems.length > 0) {
    console.error(`✖ check-deletion-coverage FAILED — ${problems.length} problem(s):\n`);
    for (const p of problems) console.error(`  • ${p.kind}: "${p.table}" ${p.detail}`);
    process.exit(1);
  }
  console.log("✓ every user-linked table in the baseline has a stated deletion fate, and so has every column of the migrations that names a person without a key.\n");
}

/** Below these the reader of the migrations has lost its subject (measured 2026-12-19: 777 and 189). */
export const REPLAYED_TABLE_FLOOR = 770;
export const PERSON_COLUMN_FLOOR = 180;

/** Columns of the dump and of every later migration that name a person without a key. */
export function personColumnsOf(baseline: string, migrations = new URL("../migrations", import.meta.url).pathname): { tables: number; columns: PersonColumn[]; every: Map<string, boolean> } {
  const tables = replayTables(schemaSources(baseline, migrations));
  const every = new Map([...tables].flatMap(([table, { columns, keys }]) => [...columns.keys()].map((column) => [`${table}.${column}`, [...keys.values()].some((key) => key.columns.includes(column))] as const)));
  return { tables: tables.size, columns: unkeyedPersonColumns(tables), every };
}

/** Everything that is wrong with the two lists of ids, over the dump and the migrations. */
export function personIdProblems(baseline: string, migrations?: string): { tables: number; columns: PersonColumn[]; every: Map<string, boolean>; problems: CoverageProblem[] } {
  const { tables, columns, every } = personColumnsOf(baseline, migrations);
  return { tables, columns, every, problems: [...leftoverProblems(columns, LEFTOVER_IDS, tables), ...generalProblems(every)] };
}

/** A new column that keeps a person's id needs a ruling, and a ruling needs its column. */
export function leftoverProblems(columns: readonly PersonColumn[], rulings: readonly LeftoverId[] = LEFTOVER_IDS, tables = REPLAYED_TABLE_FLOOR): CoverageProblem[] {
  const found = new Set(columns.map(({ table, column }) => `${table}.${column}`)), ruled = new Map<string, number>(), problems: CoverageProblem[] = [];
  for (const { table, columns: names, ruling, holds } of rulings) {
    if (!RULINGS.includes(ruling) || !holds.trim() || names.length === 0) problems.push({ kind: "UNREADABLE RULING", table, detail: "leftoverIds.ts needs a known ruling, at least one column, and what it holds." });
    for (const column of names) ruled.set(`${table}.${column}`, (ruled.get(`${table}.${column}`) ?? 0) + 1);
  }
  for (const key of found) if (!ruled.has(key)) problems.push({ kind: "ID WITHOUT A RULING", table: key, detail: "can hold a person's id, and no foreign key clears it when the account goes. Give it a key to profiles or auth.users " +
    "with ON DELETE CASCADE or SET NULL, or clear it in the deletion. Either way, say in lib/deletion/leftoverIds.ts what it holds and what should happen." });
  for (const [key, times] of ruled) {
    if (!found.has(key)) problems.push({ kind: "STALE RULING", table: key, detail: "is in leftoverIds.ts, and the schema has no such column without a key. Remove it." });
    if (times > 1) problems.push({ kind: "RULED TWICE", table: key, detail: "has more than one line in leftoverIds.ts." });
  }
  if (tables < REPLAYED_TABLE_FLOOR) problems.push({ kind: "DENOMINATOR SHRANK", table: "MIGRATIONS", detail: `${tables} tables < floor ${REPLAYED_TABLE_FLOOR}: the migrations were not read in full.` });
  if (columns.length < PERSON_COLUMN_FLOOR) problems.push({ kind: "DENOMINATOR SHRANK", table: "PERSON COLUMNS", detail: `${columns.length} < floor ${PERSON_COLUMN_FLOOR}: columns that name a person are no longer recognised.` });
  return problems;
}

/** The columns found by reading: still there, still without a key, and not in the other list. `every` says for each column whether it has a key. */
export function generalProblems(every: ReadonlyMap<string, boolean>, rulings: readonly LeftoverId[] = GENERAL_NAMES): CoverageProblem[] {
  const listed = new Set(LEFTOVER_IDS.flatMap(({ table, columns }) => columns.map((column) => `${table}.${column}`)));
  return rulings.flatMap(({ table, columns }) => columns.map((column) => `${table}.${column}`)).filter((key) => every.get(key) !== false || listed.has(key))
    .map((key) => ({ kind: "STALE RULING", table: key, detail: "is under GENERAL_NAMES in leftoverIds.ts, and has a key now, is gone, or is in the other list as well. Remove it." }));
}

/** The tables of both dated backlogs. An approval does not take one off them: what a yes
 * covers is in approvals.ts, and the lists stay the record of what was found. */
export const UNDECIDED_TABLES: readonly string[] = [...UNCLASSIFIED_BACKLOG, ...DENOMINATOR_CORRECTION_BACKLOG];
/** What the evidence of a `remove` or `unname` without steps has to say, one of the three, with how it is known. The deletion: a step of the service. */
export const DONE_WITHOUT_STEPS = /\b(the (database|deletion) does it|it names nobody)\b/i;
/** Every column a step names, in its own table and in the ones it looks at. */
const columnsOf = ({ column, empty = [], only, through, alone = [] }: RulingStep, table: string): string[] => [
  ...[column, ...empty, ...(only ? [only.column] : []), ...alone.map(({ of = "id" }) => of)].map((name) => `${table}.${name}`),
  ...[...(through ? [through] : []), ...alone].flatMap((other) => [`${other.table}.${other.key}`, `${other.table}.${other.by}`]),
];

/** What is wrong with the proposals. They decide nothing, but the owner says yes to them as
 * they are: each has to name what exists, and to do what its words say. `every` has all
 * columns of the replayed schema (personColumnsOf). */
export function proposalProblems(every: ReadonlyMap<string, unknown>, { groups, proposals, approvals = APPROVALS }: Proposed, undecided: readonly string[] = UNDECIDED_TABLES): CoverageProblem[] {
  const problems: CoverageProblem[] = [], say = (kind: string, table: string, detail: string) => { problems.push({ kind, table, detail }); };
  const known = new Set([...every.keys()].map((key) => key.split(".")[0]!)), named = new Set(proposals.map(({ table }) => table)), blank = (...words: Array<string | undefined>) => words.some((text) => text !== undefined && !text.trim());

  for (const [at, { id, title, suggestion, why }] of groups.entries()) {
    const own = proposals.filter(({ group }) => group === id), asks = own.filter(({ fate }) => fate === "ask").length;
    if (!GROUP_NAME.test(id)) say("UNREADABLE GROUP", id, "needs a name of small letters, digits and hyphens.");
    if (groups.findIndex((group) => group.id === id) !== at) say("GROUP TWICE", id, "is in the list of groups more than once.");
    if (blank(title, suggestion, why)) say("EMPTY WORDS", id, "is a group without a title, a suggestion or a reason. The owner decides by these words.");
    if (own.length === 0) say("EMPTY GROUP", id, "is a group with no table, so it asks the owner about nothing.");
    if (asks > 0 && asks < own.length) say("MIXED GROUP", id, `has ${asks} of ${own.length} tables with the fate "ask". A group with one can never be approved, so the others would wait with it. Give them a group of their own.`);
  }

  for (const [at, { table, group, fate, steps, holds, why, evidence, others, lawyer, needs, doubt, after = [] }] of proposals.entries()) {
    if (proposals.findIndex((proposal) => proposal.table === table) !== at) say("PROPOSED TWICE", table, "has more than one proposal. Keep one.");
    if (!groups.some(({ id }) => id === group)) say("UNKNOWN GROUP", table, `is proposed for the group "${group}", which does not exist.`);
    if (!known.has(table) && !undecided.includes(table)) say("UNKNOWN TABLE", table, "has a proposal, and neither a backlog nor the replayed schema knows it.");
    if (blank(holds, why, evidence, others, lawyer, needs, doubt)) say("EMPTY WORDS", table, "needs what it holds, a reason that can be shown, and the evidence. A field that has nothing to say is left out.");
    for (const step of steps) {
      if (!ACTS.includes(step.act) || [step.empty, step.only?.in, step.alone, step.prefix].some((given) => given?.length === 0)) say("UNREADABLE STEP", table, `has a step on ${step.column} that nobody can carry out: an unknown act, or an empty list or prefix.`);
      for (const column of new Set(columnsOf(step, table))) if (!every.has(column)) say("UNKNOWN COLUMN", column, `is named by a step for ${table}, and the replayed schema has no such column.`);
    }
    const deletes = steps.some(({ act }) => act === "delete"), all = steps.some(takesEveryRow);
    if (!FATES.includes(fate)) say("UNREADABLE FATE", table, `has the fate "${fate}". It has to be one of ${FATES.join(", ")}.`);
    else if (fate !== "remove" && fate !== "unname") { if (steps.length > 0) say("NOT WHAT IT SAYS", table, `has the fate "${fate}", which changes nothing, and has steps.`); }
    else if (steps.length === 0) { if (!needs && !DONE_WITHOUT_STEPS.test(evidence)) say("NO STEPS", table, `has the fate "${fate}" and no steps. Add them, write in its evidence that the database or the deletion does it, and how, or say in \`needs\` what is missing.`); }
    // The rows of the person can go by themselves, and the steps are only about traces of them in the rows of others.
    else if (fate === "remove" ? !deletes && !DONE_WITHOUT_STEPS.test(evidence) : all) say("NOT WHAT IT SAYS", table, fate === "remove" ? "is to be removed, and no step deletes a row. Add one, or write in its evidence that the database or the deletion does it, and how." : "is to stay without the person, and a step deletes every row of theirs. Say with `alone` or `only` which ones.");
    // One group can get a yes without the other. Then half of these numbers would be new ones, or a row would refuse to let the other one go.
    for (const { number } of steps) if (number && proposals.some((other) => other.group !== group && other.steps.some((step) => step.number === number))) say("ACROSS GROUPS", table, `uses the number "${number}" together with a table of another group. Both have to stand in the same group.`);
    for (const name of after) {
      const other = proposals.find((proposal) => proposal.table === name);
      if (!other || other.steps.length === 0) say("WAITS FOR NOTHING", table, `is to come after "${name}", which has no steps.`);
      else if (other.group !== group) say("ACROSS GROUPS", table, `is to come after "${name}", which belongs to another group. Both have to stand in the same group.`);
    }
  }

  // The list is empty until the measurement is sorted. From its first proposal on it has to be complete, or a table is forgotten in silence.
  if (proposals.length > 0) for (const table of undecided) if (!named.has(table)) say("UNDECIDED WITHOUT A PROPOSAL", table, "is in a backlog, and nothing is proposed for it. Say what should happen, or use the fate \"ask\" and say why.");
  for (const problem of approvedProposals(proposals, approvals).problems) say("APPROVAL THAT DOES NOT COUNT", "approvals.ts", `has a line that carries out nothing: ${problem}`);
  return problems;
}

/** The files for the owner, into a folder that is there. */
function writeProposalFiles(folder: string | undefined, proposed: Proposed): void {
  if (!folder || !existsSync(folder)) { console.error("✖ --proposals needs the folder for the files, and it has to be there."); process.exit(1); }
  for (const [name, text] of Object.entries(proposalFiles(proposed, UNDECIDED_TABLES))) { mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), text); console.log(name); }
}

/** The list as a table for whoever decides. */
export function leftoverTable(rulings: readonly LeftoverId[] = [...LEFTOVER_IDS, ...GENERAL_NAMES]): string {
  return ["| Table | Column | What it holds | Today or proposed |", "| --- | --- | --- | --- |",
    ...rulings.map(({ table, columns, holds, ruling }) => `| \`${table}\` | ${columns.map((name) => `\`${name}\``).join(", ")} | ${holds} | ${ruling} |`)].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) main();
