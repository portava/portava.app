/**
 * Telegraph §29 / §10.2 — no automatic Memory creation from private conversation history.
 *
 * Spec §29 (Non-Negotiable Developer Invariants) and §10.2, verbatim:
 *   "No automatic Memory creation from private conversation history."
 *   "Telegraph never automatically converts whole conversations into Memories."
 *
 * ── THE DEFECT THIS CLOSES ──────────────────────────────────────────────────
 * census-telegraph T366: "Unguarded absence: no conversation→Memory path exists,
 * and nothing would refuse one." The first half stopped being true when §10.2's
 * explicit Save-to-Memory landed (`routes/telegraphMemory.ts`, one message per
 * call, a private draft) — that is a conversation→Memory path, deliberately, and
 * it is the ONLY one. The second half was still true: nothing in the tree would
 * notice a second path being added, so the invariant held by coincidence.
 *
 * ── WHAT IS GUARDED, AS DATA ────────────────────────────────────────────────
 * Three closed lists, enforced by `src/test/telegraphConversationMemoryBoundary.test.ts`
 * over the whole server tree and every SQL migration:
 *
 *   CONVERSATION_HISTORY_TABLES — the tables that hold what people said to one
 *     another. Thread METADATA (`message_threads`, `message_thread_members`) is
 *     deliberately not on it: knowing that a thread exists is not history.
 *   MEMORY_CREATION_TABLES — every table whose rows ARE a Memory, its evidence,
 *     its projection or its outbox. Compass's own memory is on it too: an
 *     assistant that quietly "remembered" a private conversation would be the
 *     same violation reached by a different door.
 *   EXPLICIT_CONVERSATION_MEMORY_PATHS — the modules allowed to do both, each
 *     with the rule that makes it explicit rather than automatic. It has one
 *     entry, and a second entry is a reviewed product decision, not a refactor.
 *
 * A top-level unit (a route handler, a function, a const) that READS
 * conversation history and CREATES a memory row — by an insert, an upsert or a
 * memory-creating RPC, itself or through a same-file function or an imported
 * symbol it calls — and whose file is not on the third list is the violation.
 * The unit, not the file, is what is judged: `routes/events.ts` reads `messages`
 * in its chat handler and writes `passport_memories` in its convert-to-memory
 * handler, from the EVENT row; those are two units that never meet, and a
 * file-level rule would have called that a conversation→Memory path. So is a
 * SQL migration that does both in one file a violation.
 *
 * ── WHAT THIS DOES NOT CLAIM ────────────────────────────────────────────────
 * It is a STATIC guard over the shipped tree: top-level units split at column
 * 0, comments stripped. Since 2026-10-07 (foot of file) calls are followed to a
 * FIXPOINT across files, table and RPC names through the file's constants, an
 * unresolvable RPC fails closed, and the mobile tree is scanned. Still not seen:
 * client data kept in module-level variables or device storage between two screens (§66, foot of file: JSX, opaque helpers, contexts/stores now followed).
 */

/** What people said to one another. Reading any of these is reading history. */
export const CONVERSATION_HISTORY_TABLES = [
  "messages",
  "message_translations",
  "message_edits",
  "message_attachments",
  "message_reactions",
  "saved_messages",
] as const;

/** Every table whose rows are a Memory, its evidence, its projection or its outbox. */
export const MEMORY_CREATION_TABLES = [
  "memories",
  "memory_items",
  "memory_episodes",
  "memory_evidence",
  "memory_events",
  "memory_domain_events",
  "memory_event_outbox",
  "memory_projections",
  "memory_relations",
  "passport_memories",
  "compass_memories",
] as const;

/**
 * Include RPCs that create or project memory rows. Exclude reads, exports, resets and erasure.
 */
export const MEMORY_CREATION_RPCS = [
  "memory_kernel_execute",
  "compass_commit_memory",
  "telegraph_memory_draft_execute",
  "project_user_memory",
  "project_user_memory_with_retraction",
  "project_inferred_preferences",
] as const;

export interface ExplicitConversationMemoryPath {
  /** Repo-relative module (from artifacts/api-server). */
  readonly file: string;
  /** Why this path is explicit rather than automatic. Checked by its own suite. */
  readonly rule: string;
  /** The suite that proves the rule. */
  readonly provedBy: string;
}

/**
 * The closed list. One entry: §10.2's Save-to-Memory, which promotes ONE message
 * the caller chose into a PRIVATE DRAFT, and refuses a thread, a list or "all"
 * by name.
 */
export const EXPLICIT_CONVERSATION_MEMORY_PATHS: readonly ExplicitConversationMemoryPath[] = [
  {
    file: "src/routes/telegraphMemory.ts",
    rule:
      "POST /me/memory-drafts takes a SINGULAR messageId the caller chose, writes exactly one row " +
      "with state='draft' and visibility='only_me' as literals, re-authorizes membership and the " +
      "§14.3 window at promotion, and refuses threadId / messageIds / conversationId / all by name.",
    provedBy: "src/test/telegraphMemory.test.ts",
  },
];

/** Strip block and line comments so an EXPLANATION is never counted as an offence. */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const FROM_RE = /\.from\s*(?:<[^()]*?>)?\s*\(\s*(?:\(\s*)*["'`]([a-z_]+)["'`]\s*(?:\)\s*)*\)/g; // §67: `.from (`, `.from<T>(`, `.from((…))`
const RPC_RE = /\.rpc\(\s*["'`]([a-z_]+)["'`]/g;

/** Tables a source file reads or writes through `.from("…")`. */
export function tablesTouched(code: string): Set<string> {
  const out = new Set<string>();
  for (const m of code.matchAll(FROM_RE)) out.add(m[1]!);
  return out;
}

/**
 * Memory tables this source file CREATES rows in: a `.from("<memory table>")`
 * whose own chained statement — up to the next `;` or the next `.from(` —
 * calls `.insert(` or `.upsert(`, plus any memory-creating RPC.
 */
export function memoryCreationsIn(code: string): string[] {
  const memory = new Set<string>(MEMORY_CREATION_TABLES);
  const found: string[] = [];
  for (const m of code.matchAll(FROM_RE)) {
    const table = m[1]!;
    if (!memory.has(table)) continue;
    const start = (m.index ?? 0) + m[0].length;
    const rest = code.slice(start);
    const stops = [rest.indexOf(";"), rest.search(/\.from\s*[<(]/)].filter((i) => i >= 0);
    const stmt = stops.length > 0 ? rest.slice(0, Math.min(...stops)) : rest;
    if (/\.\s*(insert|upsert)\s*\(/.test(stmt)) found.push(table);
  }
  const rpcs = new Set<string>(MEMORY_CREATION_RPCS);
  for (const m of code.matchAll(RPC_RE)) {
    if (rpcs.has(m[1]!)) found.push(`rpc:${m[1]}`);
  }
  return found;
}

/** Conversation-history tables this source file reads. */
export function conversationReadsIn(code: string): string[] {
  const history = new Set<string>(CONVERSATION_HISTORY_TABLES);
  return [...tablesTouched(code)].filter((t) => history.has(t));
}

/** A SQL file that both inserts into a memory table and selects from a history table. */
export function sqlCrossesBoundary(sql: string): boolean {
  const code = sql.replace(/--.*$/gm, "");
  const mem = MEMORY_CREATION_TABLES.join("|");
  const hist = CONVERSATION_HISTORY_TABLES.join("|");
  const inserts = new RegExp(`INSERT\\s+INTO\\s+(public\\.)?"?(${mem})"?\\b`, "i").test(code);
  const reads = new RegExp(`(FROM|JOIN)\\s+(public\\.)?"?(${hist})"?\\b`, "i").test(code);
  return inserts && reads;
}

// ── unit-level analysis ──────────────────────────────────────────────────────

export interface CodeUnit {
  /** Names this unit declares at top level (function / const / let). */
  readonly declares: readonly string[];
  readonly code: string;
}

/**
 * Split comment-stripped source into top-level units at column-0 starts of a
 * declaration or a router registration. A unit runs to the next such start.
 */
export function codeUnits(code: string): CodeUnit[] {
  const START = /^(?:export\s+default\s|export\s+(?:async\s+)?function\s|(?:async\s+)?function\s|export\s+(?:const|let)\s|(?:const|let)\s|router\.)/;
  const lines = code.split("\n");
  const units: CodeUnit[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length === 0) return;
    const text = buf.join("\n");
    const declares: string[] = [];
    const m = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|^(?:export\s+)?(?:const|let)\s+([A-Za-z0-9_$]+)/.exec(text);
    if (m) declares.push((m[1] ?? m[2])!);
    units.push({ declares, code: text });
    buf = [];
  };
  for (const line of lines) {
    if (START.test(line)) flush();
    buf.push(line);
  }
  flush();
  return units;
}

/** Local names bound by `import { a, b as c } from "<spec>"` / `import d from "<spec>"`. */
export function importedNames(code: string): Array<{ spec: string; names: string[] }> {
  const out: Array<{ spec: string; names: string[] }> = [];
  const re = /import\s+(?:type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g;
  for (const m of code.matchAll(re)) {
    const clause = m[1]!;
    const names: string[] = [];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1]!.split(",")) {
        const t = part.trim().replace(/^type\s+/, "");
        if (!t) continue;
        const as = /\bas\s+([A-Za-z0-9_$]+)$/.exec(t);
        names.push(as ? as[1]! : t);
      }
    }
    const def = /^([A-Za-z0-9_$]+)/.exec(clause.trim());
    if (def && !clause.trim().startsWith("{")) names.push(def[1]!);
    const ns = /\*\s+as\s+([A-Za-z0-9_$]+)/.exec(clause);
    if (ns) names.push(ns[1]!);
    out.push({ spec: m[2]!, names });
  }
  return out;
}

function mentions(code: string, name: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_$.])${name.replace(/\$/g, "\\$")}\\s*[(.]`).test(code);
}

export interface BoundaryCrossing {
  readonly unit: string;
  readonly reads: readonly string[];
  /** The memory creation reached: a table, an `rpc:` name, or `call:<name>`. */
  readonly creates: readonly string[];
}

/**
 * Units of ONE comment-stripped file that read conversation history and reach a
 * memory creation. `importedCreatorNames` are local names this file imported
 * from a module that creates memory rows.
 */
export function crossingsInFile(code: string, importedCreatorNames: ReadonlySet<string>): BoundaryCrossing[] {
  const units = codeUnits(code);
  const sameFileCreators = new Set<string>();
  for (const u of units) {
    if (memoryCreationsIn(u.code).length > 0) for (const d of u.declares) sameFileCreators.add(d);
  }
  const out: BoundaryCrossing[] = [];
  for (const u of units) {
    const reads = conversationReadsIn(u.code);
    if (reads.length === 0) continue;
    const creates = [...memoryCreationsIn(u.code)];
    for (const n of sameFileCreators) if (!u.declares.includes(n) && mentions(u.code, n)) creates.push(`call:${n}`);
    for (const n of importedCreatorNames) if (mentions(u.code, n)) creates.push(`call:${n}`);
    if (creates.length > 0) {
      const head = u.code.split("\n")[0]!.slice(0, 120);
      out.push({ unit: head, reads, creates });
    }
  }
  return out;
}

// ── Hardening (lane T, mission 4, 2026-10-07): the three holes §45c named ───
//
// census-telegraph §45c moved T366 back to W as "a tripwire with stated holes":
//   1. only a LITERAL `.rpc("…")` was recognised, and the memory kernel is
//      called as `sc.rpc(fn, …)` (lib/memoryCommandBus.ts), so a handler that
//      read `messages` and called `executeMemoryCommand(…CREATE_MEMORY…)` stayed
//      green;
//   2. `const HISTORY = "messages"; sc.from(HISTORY)` stayed green;
//   3. the mobile app was not scanned at all.
// And the header above stated a fourth: two levels of indirection were not
// seen. What follows closes all four:
//   1. an `.rpc(` whose name is not a literal is resolved through the file's
//      string constants, and an unresolved one COUNTS as a creation (fail
//      closed): the scan cannot prove it is not the memory kernel;
//   2. `.from(NAME)` is resolved through the file's string constants, and an
//      unresolved database `.from(expr)` counts as a possible history read AND,
//      chained to an insert or upsert, a possible memory creation;
//   3. the mobile tree is scanned (clientMemoryBoundary below and its suite);
//   4. reads and creations are carried through calls to a FIXPOINT across
//      files (`reachingNames`), not one level.

/** `const NAME = "literal"` declarations in one comment-stripped file (string literals of identifier characters only). */
export function stringConstsIn(code: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(?:^|[\s;{])(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=\n]+)?=\s*(["'`])([A-Za-z0-9_]+)\2/g;
  for (const m of code.matchAll(re)) out.set(m[1]!, m[3]!);
  return out;
}

/**
 * `const NAME = <expression>` whose expression names string constants or
 * literals — `const fn = highlight ? HIGHLIGHT_KERNEL_FN : MEMORY_KERNEL_FN` —
 * mapped to every value it can take. Plain-literal constants are included.
 */
export function constCandidatesIn(code: string, consts: ReadonlyMap<string, string> = stringConstsIn(code)): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [k, v] of consts) out.set(k, new Set([v]));
  for (const m of code.matchAll(/(?:^|[\s;{(])(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=\n]+)?=\s*([^;]+)/g)) {
    if (out.has(m[1]!)) continue;
    const vals = new Set<string>();
    for (const lit of m[2]!.matchAll(/(["'`])([A-Za-z0-9_]+)\1/g)) vals.add(lit[2]!);
    for (const id of m[2]!.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) { const v = consts.get(id[0]); if (v) vals.add(v); }
    if (vals.size > 0) out.set(m[1]!, vals);
  }
  return out;
}

/** `.from(` receivers that are not a database client. */
const NON_DB_FROM_RECEIVER = /^(storage|Array|Buffer|Object|Set|Map|String|Iterator|[A-Z][A-Za-z0-9]*Array)$/;

/** One `.from(...)` call: the table when it is known, or the unresolved expression. */
export interface FromSite {
  readonly table: string | null;
  readonly expr: string | null;
  /** Offset just past the call's opening argument, for statement scanning. */
  readonly end: number;
}

/** Every database `.from(` in a file, literal or not, with the table resolved where the file says what it is. */
export function fromSites(code: string, consts: ReadonlyMap<string, string> = stringConstsIn(code)): FromSite[] {
  const out: FromSite[] = [];
  const re = /([A-Za-z0-9_$\])!]*)\.from\s*(?:<[^()]*?>)?\s*\(\s*(?:\(\s*)*(?:(["'`])([A-Za-z0-9_-]+)\2(?=\s*\))|([A-Za-z_$][A-Za-z0-9_$.]*)(?:\[\s*["'`]([A-Za-z0-9_$]+)["'`]\s*\])?(?=\s*\))|(`[^`]*`)(?=\s*\))|([^\s)][^)]*|))/g; // §64: `NAME["key"]` reads as NAME.key; a template with an interpolation is an UNRESOLVED read. §67 (V-T3 F1): `.from (`, `.from<T>(`, `.from((…))`; ANY other argument is UNRESOLVED
  for (const m of code.matchAll(re)) {
    const receiver = (m[1] ?? "").replace(/.*\./, "").replace(/^!+/, ""); // a LEADING `!` is logical NOT (`!Array.from(xs)`), never part of a receiver; a trailing one (`db!.from`) is TypeScript's non-null assertion and stays
    if (NON_DB_FROM_RECEIVER.test(receiver)) continue;
    const end = (m.index ?? 0) + m[0].length;
    if (m[3]) { out.push({ table: m[3], expr: null, end }); continue; }
    if (m[6] || m[7] !== undefined) { out.push({ table: null, expr: m[6] ?? (m[7]!.trim() || "<no argument>"), end }); continue; } const ident = m[5] ? `${m[4]}.${m[5]}` : m[4]!; // §64; §67: the fallback is an UNRESOLVED read
    const resolved = consts.get(ident) ?? null;
    out.push({ table: resolved, expr: resolved ? null : ident, end });
  }
  return out;
}

/** The chained statement after a call: up to the next `;` or the next `.from(`. */
function statementAfter(code: string, end: number): string {
  const rest = code.slice(end);
  const stops = [rest.indexOf(";"), rest.search(/\.from\s*[<(]/)].filter((i) => i >= 0);
  return stops.length > 0 ? rest.slice(0, Math.min(...stops)) : rest;
}

/**
 * Conversation-history READS in one unit, the table named by a literal or a
 * constant. A statement that inserts, upserts, updates or deletes is a write,
 * not a read of what people said (posting a booking card INTO a thread reads
 * nothing). An unresolved `.from(expr)` is reported as `?expr`; the suite
 * decides what to do with it.
 */
export function conversationReadsResolved(code: string, consts: ReadonlyMap<string, string>): string[] {
  const history = new Set<string>(CONVERSATION_HISTORY_TABLES);
  const out = new Set<string>();
  for (const s of fromSites(code, consts)) {
    if (s.table === null) { out.add(`?${s.expr}`); continue; }
    if (!history.has(s.table)) continue;
    if (/\.(insert|upsert|update|delete)\(/.test(statementAfter(code, s.end))) continue;
    out.add(s.table);
  }
  return [...out];
}

/**
 * The names an `.rpc(<expr>)` can call, from what the FILE says: a constant or
 * a constant expression; `obj.prop` → every `prop: "literal"` in the file (the
 * probe-table shape); a parameter of a NON-exported function → the argument
 * every same-file call passes in that position. `null` = cannot be resolved.
 */
export function rpcNameCandidates(expr: string, unitCode: string, fileCode: string, consts: ReadonlyMap<string, string>): Set<string> | null {
  const direct = constCandidatesIn(unitCode, consts).get(expr) ?? constCandidatesIn(fileCode, consts).get(expr);
  if (direct) return direct;
  const member = /^[A-Za-z_$][A-Za-z0-9_$]*\.([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(expr);
  if (member) {
    const vals = new Set<string>();
    for (const m of fileCode.matchAll(new RegExp(`\\b${member[1]}\\s*:\\s*(["'\`])([A-Za-z0-9_]+)\\1`, "g"))) vals.add(m[2]!);
    return vals.size > 0 ? vals : null;
  }
  const fn = /^(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/.exec(unitCode.trim());
  if (!fn) return null;
  const params = fn[2]!.split(",").map((p) => p.trim().replace(/[:=?].*$/, "").trim());
  const idx = params.indexOf(expr);
  if (idx < 0) return null;
  const vals = new Set<string>();
  let calls = 0;
  for (const call of fileCode.matchAll(new RegExp(`(?<![A-Za-z0-9_$.])${fn[1]}\\s*\\(`, "g"))) {
    const start = (call.index ?? 0) + call[0].length;
    if (/\bfunction\s*$/.test(fileCode.slice(Math.max(0, (call.index ?? 0) - 24), call.index))) continue; // the declaration itself
    const arg = splitTopLevelArgs(fileCode, start)[idx];
    if (arg === undefined) return null;
    const lit = /^(["'`])([A-Za-z0-9_]+)\1$/.exec(arg.trim());
    const resolved = lit ? new Set([lit[2]!]) : (constCandidatesIn(fileCode, consts).get(arg.trim()) ?? null);
    if (resolved === null) return null;
    for (const v of resolved) vals.add(v);
    calls += 1;
  }
  return calls > 0 ? vals : null;
}

/** The top-level comma-separated arguments of a call whose `(` ends at `start`. */
function splitTopLevelArgs(code: string, start: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (let i = start; i < code.length; i++) {
    const ch = code[i]!;
    if (quote) { cur += ch; if (ch === quote && code[i - 1] !== "\\") quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    if (ch === ")" || ch === "}" || ch === "]") {
      if (depth === 0) { args.push(cur); return args; }
      depth -= 1;
    }
    if (ch === "," && depth === 0) { args.push(cur); cur = ""; continue; }
    cur += ch;
  }
  return args;
}

/** Memory creations in one unit: literal and constant tables, RPC names as far as the file resolves them, and — fail closed — the unresolved. */
export function memoryCreationsResolved(code: string, consts: ReadonlyMap<string, string>, fileCode: string = code): string[] {
  const memory = new Set<string>(MEMORY_CREATION_TABLES);
  const found: string[] = [];
  for (const s of fromSites(code, consts)) {
    if (s.table !== null && !memory.has(s.table)) continue;
    const rest = code.slice(s.end);
    const stops = [rest.indexOf(";"), rest.search(/\.from\s*[<(]/)].filter((i) => i >= 0);
    const stmt = stops.length > 0 ? rest.slice(0, Math.min(...stops)) : rest;
    if (/\.\s*(insert|upsert)\s*\(/.test(stmt)) found.push(s.table ?? `?${s.expr}`);
  }
  const rpcs = new Set<string>(MEMORY_CREATION_RPCS);
  for (const m of code.matchAll(/\.rpc\(\s*(?:(["'`])([A-Za-z0-9_]+)\1|([A-Za-z_$][A-Za-z0-9_$.]*))/g)) {
    const names = m[2] ? new Set([m[2]]) : rpcNameCandidates(m[3]!, code, fileCode, consts);
    if (names === null) found.push(`rpc:?${m[3]}`);
    else for (const n of names) if (rpcs.has(n)) found.push(`rpc:${n}`);
  }
  return found;
}

/**
 * The FIXPOINT. For every file, the top-level names whose unit reaches `seed` —
 * itself, through a same-file name, or through a name imported from a file
 * whose same-named export reaches it — iterated until nothing changes, so any
 * depth of indirection is followed. `importsOf(file)` gives each import's
 * resolved target file (or null for a package) and the local names it binds.
 */
export function reachingNames(
  units: ReadonlyMap<string, readonly CodeUnit[]>,
  importsOf: (file: string) => ReadonlyArray<{ target: string | null; names: readonly string[]; defaultName?: string | null; namespace?: string | null }>,
  seed: (file: string, unitCode: string) => boolean,
): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>();
  for (const f of units.keys()) reach.set(f, new Set());
  let changed = true;
  while (changed) {
    changed = false;
    for (const [f, us] of units) {
      const mine = reach.get(f)!;
      const imported = new Set<string>();
      for (const imp of importsOf(f)) {
        if (!imp.target) continue;
        const theirs = reach.get(imp.target);
        if (!theirs) continue;
        for (const n of imp.names) if (theirs.has(n)) imported.add(n);
        if (imp.defaultName && theirs.has("default")) imported.add(imp.defaultName);
        if (imp.namespace && theirs.size > 0) imported.add(imp.namespace);
      }
      for (const u of us) {
        if (u.declares.every((d) => mine.has(d)) && u.declares.length > 0) continue;
        const hit = seed(f, u.code) ||
          [...mine].some((n) => !u.declares.includes(n) && mentions(u.code, n)) ||
          [...imported].some((n) => mentions(u.code, n));
        if (!hit) continue;
        for (const d of u.declares) if (!mine.has(d)) { mine.add(d); changed = true; }
        if (u.declares.length === 0 && /^export\s+default\s/.test(u.code) && !mine.has("default")) { mine.add("default"); changed = true; }
      }
    }
  }
  return reach;
}

/**
 * Units of one file that READ conversation history and CREATE a memory, each
 * possibly at any depth: `readers` / `creators` are the fixpoint's names for
 * this file and its imports. A unit names what it reached.
 */
export function crossingsTransitive(
  units: readonly CodeUnit[],
  reads: (unitCode: string) => readonly string[],
  creates: (unitCode: string) => readonly string[],
  readerNames: ReadonlySet<string>,
  creatorNames: ReadonlySet<string>,
): BoundaryCrossing[] {
  const out: BoundaryCrossing[] = [];
  for (const u of units) {
    const r = [...reads(u.code)];
    for (const n of readerNames) if (!u.declares.includes(n) && mentions(u.code, n)) r.push(`call:${n}`);
    if (r.length === 0) continue;
    const c = [...creates(u.code)];
    for (const n of creatorNames) if (!u.declares.includes(n) && mentions(u.code, n)) c.push(`call:${n}`);
    if (c.length > 0) out.push({ unit: u.code.split("\n")[0]!.slice(0, 120), reads: r, creates: c });
  }
  return out;
}

/**
 * Call trees that reach a conversation read AND a memory creation in DIFFERENT
 * branches, reviewed and found to carry no conversation content into the
 * memory. The fixpoint cannot tell "reaches both" from "flows one into the
 * other" — that is the price of following calls to any depth — so each entry
 * names the unit, the argument, and the pin that keeps the argument true. A
 * listed unit that stops crossing must be removed (the suite says so).
 */
export interface ReviewedNonFlow {
  readonly file: string;
  /** The unit's first line starts with this. */
  readonly unit: string;
  readonly why: string;
  /** The suite whose assertion keeps `why` true. */
  readonly pinnedBy: string;
}

export const REVIEWED_CALL_TREE_NON_FLOWS: readonly ReviewedNonFlow[] = [
  {
    file: "src/routes/compass.ts",
    unit: 'router.post("/compass/ask"',
    why:
      "The tool loop can read a Telegraph conversation (telegraph_search_conversation and friends) and hands " +
      "the result to the model; compressConversationIfDue later extracts preferences from the COMPASS " +
      "conversation's USER turns only (compass_conversation_messages, role = 'user'), never from tool results " +
      "or assistant turns, so nothing a Telegraph read returned reaches compass_memories.",
    pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts",
  },
];

// ── Hardening, round 2 (lane T, 2026-10-07): the verifier's five survivors ───
// Independent verification of 54ddc1de4, finding F3, injected five bypasses into
// the real tree and only the plain control was caught:
//   A. a helper `readHistory(sc, table) { return sc.from(table)… }` called with
//      "messages" — an unresolved `.from(expr)` was DROPPED by the suite;
//   B. `const { executeMemoryCommand } = await import("…")` — a dynamic import;
//   C. a barrel `export { executeMemoryCommand } from "./memoryCommandBus.js"`;
//   D. `const run = executeMemoryCommand; await run(…)` — a value, not a call;
//   E. `CREATE TRIGGER … AFTER INSERT ON public.messages` whose function inserts
//      a memory row from NEW.* — automatic, and no `FROM messages` anywhere.
// What follows closes each. The suite applies them; the synthetic case for each
// is in telegraphConversationMemoryBoundary.test.ts.

/** A binding one file takes from another: `exported` there, `local` here ("default" for a default import). */
export interface ImportBinding { readonly exported: string; readonly local: string }
export interface ModuleImport {
  readonly target: string | null;
  readonly bindings: readonly ImportBinding[];
  /** `import * as ns` / `const ns = await import(…)`: every reaching name of the target, through `ns`. */
  readonly namespace?: string | null;
}
/** `export { a as b } from "x"` (bindings: exported = a there, local = b here) and `export * from "x"` (star). */
export interface ModuleReexport {
  readonly target: string | null;
  readonly bindings: readonly ImportBinding[];
  readonly star: boolean;
}

/**
 * Every static and DYNAMIC import of a comment-stripped file (D-B), and every
 * re-export (D-C). `resolveSpec` maps a specifier to a file, or null.
 */
export function moduleLinks(
  code: string,
  resolveSpec: (spec: string) => string | null,
): { imports: ModuleImport[]; reexports: ModuleReexport[] } {
  const imports: ModuleImport[] = [];
  const reexports: ModuleReexport[] = [];
  const parseBraces = (inner: string): ImportBinding[] => {
    const out: ImportBinding[] = [];
    for (const part of inner.split(",")) {
      const t = part.trim().replace(/^type\s+/, "");
      if (!t) continue;
      const as = /^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/.exec(t);
      out.push(as ? { exported: as[1]!, local: as[2]! } : { exported: t, local: t });
    }
    return out;
  };
  for (const m of code.matchAll(/import\s+(?:type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
    const clause = m[1]!.trim();
    const bindings: ImportBinding[] = [];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) bindings.push(...parseBraces(braces[1]!));
    const def = /^([A-Za-z0-9_$]+)/.exec(clause);
    if (def && !clause.startsWith("{") && !clause.startsWith("*")) bindings.push({ exported: "default", local: def[1]! });
    const ns = /\*\s+as\s+([A-Za-z0-9_$]+)/.exec(clause);
    imports.push({ target: resolveSpec(m[2]!), bindings, namespace: ns ? ns[1]! : null });
  }
  // Dynamic: `const { a, b: c } = await import("x")` and `const ns = await import("x")`.
  for (const m of code.matchAll(/(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*await\s+import\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
    const lhs = m[1]!.trim();
    const target = resolveSpec(m[2]!);
    if (lhs.startsWith("{")) {
      const bindings = lhs.slice(1, -1).split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
        const kv = /^([A-Za-z0-9_$]+)\s*:\s*([A-Za-z0-9_$]+)$/.exec(p);
        return kv ? { exported: kv[1]!, local: kv[2]! } : { exported: p, local: p };
      });
      imports.push({ target, bindings });
    } else {
      imports.push({ target, bindings: [], namespace: lhs });
    }
  }
  for (const m of code.matchAll(/\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) imports.push({ target: resolveSpec(m[1]!), bindings: [], namespace: dynamicImportLocal(m[1]!) }); // §64 (verification F2 on 3e2b9c1afd): ANY dynamic import — `.then((m) => m.x(…))` included — is the whole module, read as a namespace (fail closed)
  // `(await import("x")).name(` — a dynamic import used inline.
  for (const m of code.matchAll(/\(\s*await\s+import\(\s*["'`]([^"'`]+)["'`]\s*\)\s*\)\s*\.\s*([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
    imports.push({ target: resolveSpec(m[1]!), bindings: [{ exported: m[2]!, local: `__inline_${m[2]}` }] });
  }
  for (const m of code.matchAll(/export\s+(?:type\s+)?(\*|\{[^}]*\})\s*from\s+["']([^"']+)["']/g)) {
    const what = m[1]!.trim();
    const target = resolveSpec(m[2]!);
    if (what === "*") reexports.push({ target, bindings: [], star: true });
    else reexports.push({ target, bindings: parseBraces(what.slice(1, -1)), star: false });
  }
  return { imports, reexports };
}

/** Blank import and export-from statements (keeping line count), so a unit never "references" a name by importing it; an inline `(await import(x)).name` becomes the local `__inline_name` that moduleLinks binds. */
export function withoutModuleStatements(code: string): string {
  return code.replace(/(?:import|export)\s+(?:type\s+)?[^;]*?\s+from\s+["'][^"']+["'];?/g, (s) => s.replace(/[^\n]/g, " ")).replace(/\(\s*await\s+import\(\s*["'`][^"'`]+["'`]\s*\)\s*\)\s*\.\s*([A-Za-z_$][A-Za-z0-9_$]*)/g, "__inline_$1").replace(/\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g, (_m, spec: string) => dynamicImportLocal(spec));
}

/**
 * D-D: does `code` REFERENCE `name` — a call, a member access, or the bare value
 * (`const run = name`, `fn(name)`)? Not a property of something else (`.name`),
 * and not a JSX element (`<Name` / `</Name`): rendering a component is not
 * calling it, and following JSX would make every screen that renders both a
 * thread and a memory card a "path" with no data between them. `default` is a
 * keyword here, never a reference.
 */
export function references(code: string, name: string): boolean {
  if (name === "default") return false;
  return new RegExp(`(^|[^A-Za-z0-9_$.<\/])${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])`).test(code);
}

/**
 * D-A: functions of one file that read a table named by a PARAMETER —
 * `function readHistory(sc, table) { … sc.from(table) … }` → readHistory: 1.
 * Top-level `function` and `const name = (…) =>` forms.
 */
export function tableParameterFunctions(units: readonly CodeUnit[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const u of units) {
    const head = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(u.code.trim())
      ?? /^(?:export\s+)?(?:const|let)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]*)?=>/.exec(u.code.trim());
    if (!head) continue;
    const params = head[2]!.split(",").map((p) => p.trim().replace(/[:=?].*$/s, "").trim());
    for (const m of u.code.matchAll(/\.from\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[,)]/g)) {
      const idx = params.indexOf(m[1]!);
      if (idx >= 0) { out.set(head[1]!, idx); break; }
    }
  }
  return out;
}

/** The arguments of every call to `local` in `code`, by position, as written. */
export function callArguments(code: string, local: string): string[][] {
  const out: string[][] = [];
  for (const m of code.matchAll(new RegExp(`(?<![A-Za-z0-9_$.])${local.replace(/\$/g, "\\$")}\\s*\\(`, "g"))) {
    const before = code.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (/\bfunction\s*$/.test(before)) continue;
    out.push(splitTopLevelArgs(code, (m.index ?? 0) + m[0].length).map((a) => a.trim()));
  }
  return out;
}

/** D-E: functions a trigger runs AFTER/BEFORE a write ON a conversation-history table. */
export function historyTriggerFunctions(sql: string): string[] {
  const hist = CONVERSATION_HISTORY_TABLES.join("|");
  const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+[A-Za-z0-9_"]+[\\s\\S]*?\\bON\\s+(?:public\\.)?"?(${hist})"?\\b[\\s\\S]*?EXECUTE\\s+(?:FUNCTION|PROCEDURE)\\s+(?:public\\.)?"?([A-Za-z0-9_]+)"?\\s*\\(`, "gi");
  return [...sql.replace(/--.*$/gm, "").matchAll(re)].map((m) => m[2]!.toLowerCase());
}

/** D-E: the body of every `CREATE [OR REPLACE] FUNCTION name(` in a file, by lower-case name. */
export function sqlFunctionBodies(sql: string): Map<string, string> {
  const out = new Map<string, string>();
  const code = sql.replace(/--.*$/gm, "");
  for (const m of code.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([A-Za-z0-9_]+)"?\s*\(/gi)) {
    const start = m.index ?? 0;
    const tag = /AS\s+(\$[A-Za-z0-9_]*\$)/i.exec(code.slice(start));
    if (!tag) continue;
    const bodyStart = start + (tag.index ?? 0) + tag[0].length;
    const end = code.indexOf(tag[1]!, bodyStart);
    if (end < 0) continue;
    out.set(m[1]!.toLowerCase(), code.slice(bodyStart, end));
  }
  return out;
}

/** True when a SQL function body inserts a row into a memory-creation table. */
export function sqlInsertsMemory(body: string): boolean {
  const mem = MEMORY_CREATION_TABLES.join("|");
  return new RegExp(`INSERT\\s+INTO\\s+(public\\.)?"?(${mem})"?\\b`, "i").test(body);
}

/**
 * The fixpoint again, over `moduleLinks` (static AND dynamic imports with their
 * local aliases, namespace bindings, re-exports and `export *`) and with
 * `references` (a value counts, not only a call). Supersedes `reachingNames`
 * for the suite; `reachingNames` stays for its own synthetic cases.
 */
export function reachingNamesThrough(
  units: ReadonlyMap<string, readonly CodeUnit[]>,
  linksOf: (file: string) => { imports: readonly ModuleImport[]; reexports: readonly ModuleReexport[] },
  seed: (file: string, unitCode: string) => boolean, ref: (code: string, name: string) => boolean = references, // §64 (c): the client's creator reach passes jsxReferences
): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>();
  for (const f of units.keys()) reach.set(f, new Set());
  const seeded = new Map<string, Set<CodeUnit>>();
  for (const [f, us] of units) seeded.set(f, new Set(us.filter((u) => seed(f, u.code))));
  let changed = true;
  while (changed) {
    changed = false;
    for (const [f, us] of units) {
      const mine = reach.get(f)!;
      const links = linksOf(f);
      const importedLocal = new Set<string>();
      for (const imp of links.imports) {
        const theirs = imp.target ? reach.get(imp.target) : undefined;
        if (!theirs || theirs.size === 0) continue;
        for (const b of imp.bindings) if (theirs.has(b.exported)) importedLocal.add(b.local);
        if (imp.namespace) importedLocal.add(imp.namespace);
      }
      for (const u of us) {
        if (u.declares.length > 0 && u.declares.every((d) => mine.has(d))) continue;
        const hit = seeded.get(f)!.has(u) ||
          [...mine].some((n) => !u.declares.includes(n) && ref(u.code, n)) ||
          [...importedLocal].some((n) => ref(u.code, n));
        if (!hit) continue;
        for (const d of u.declares) if (!mine.has(d)) { mine.add(d); changed = true; }
        if (u.declares.length === 0 && /^export\s+default\s/.test(u.code) && !mine.has("default")) { mine.add("default"); changed = true; }
      }
      for (const re of links.reexports) {
        const theirs = re.target ? reach.get(re.target) : undefined;
        if (!theirs) continue;
        if (re.star) { for (const n of theirs) if (n !== "default" && !mine.has(n)) { mine.add(n); changed = true; } }
        else for (const b of re.bindings) if (theirs.has(b.exported) && !mine.has(b.local)) { mine.add(b.local); changed = true; }
      }
    }
  }
  return reach;
}

/** `crossingsTransitive` with `references` in place of `mentions`. */
export function crossingsThrough(
  units: readonly CodeUnit[],
  reads: (unitCode: string) => readonly string[],
  creates: (unitCode: string) => readonly string[],
  readerNames: ReadonlySet<string>,
  creatorNames: ReadonlySet<string>, creatorRef: (code: string, name: string) => boolean = references, // §64 (c)
): BoundaryCrossing[] {
  const out: BoundaryCrossing[] = [];
  for (const u of units) {
    const r = [...reads(u.code)];
    for (const n of readerNames) if (!u.declares.includes(n) && references(u.code, n)) r.push(`call:${n}`);
    if (r.length === 0) continue;
    const c = [...creates(u.code)];
    for (const n of creatorNames) if (!u.declares.includes(n) && creatorRef(u.code, n)) c.push(`call:${n}`);
    if (c.length > 0) out.push({ unit: u.code.trim().split("\n")[0]!.slice(0, 120), reads: r, creates: c });
  }
  return out;
}

/**
 * D-A, both directions: for each function of one file that touches a table
 * named by a PARAMETER, the parameter's position and whether that statement
 * READS it or WRITES (insert / upsert) it — so a call site passing "messages"
 * is a history read, and one passing "memories" to a writer is a creation.
 */
export function tableParameterUses(units: readonly CodeUnit[]): Map<string, { index: number; reads: boolean; writes: boolean }> {
  const out = new Map<string, { index: number; reads: boolean; writes: boolean }>();
  for (const u of units) {
    const code = u.code.trim();
    const head = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(code)
      ?? /^(?:export\s+)?(?:const|let)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]*)?=>/.exec(code);
    if (!head) continue;
    const params = head[2]!.split(",").map((p) => p.trim().replace(/[:=?][\s\S]*$/, "").trim());
    for (const m of u.code.matchAll(/\.from\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[,)]/g)) {
      const index = params.indexOf(m[1]!);
      if (index < 0) continue;
      const writes = /\.\s*(insert|upsert)\s*\(/.test(statementAfter(u.code, (m.index ?? 0) + m[0].length));
      const prev = out.get(head[1]!);
      out.set(head[1]!, { index, reads: (prev?.reads ?? false) || !writes, writes: (prev?.writes ?? false) || writes });
    }
  }
  return out;
}

// ── Hardening, round 3 (lane T, §64; verification F2 on 3e2b9c1afd) ─────────
// The verifier found two more server shapes the round-2 analysis did not follow, and named the client one
// round 2 had only stated:
//   (a) `await import("…memoryCommandBus.js").then((m) => m.executeMemoryCommand(…))` — closed in moduleLinks /
//       withoutModuleStatements above: ANY dynamic `import("x")` binds the whole module as a namespace local
//       (`dynamicImportLocal`), so the unit that holds it references every reaching name of that module;
//   (b) `sc.from(TABLES.history)` with `export const TABLES = { history: "messages" }` in another file —
//       closed by `objectConstsIn` (an object literal's `key: "literal"` pairs, as `NAME.key`) and
//       `importedConsts` (string and object constants an import brings in, under their LOCAL names);
//   (c) a component reached only through JSX (`<AutoRecapCard messages={messages} />` whose effect creates a
//       memory) — `jsxPassesData` / `jsxReferences`: a JSX element that PASSES DATA (any `{…}` attribute or
//       spread) to a component counts as a reference to it. An element with literal-only attributes passes
//       no conversation content, so it does not.

/** The local name a dynamic `import("spec")` is bound to (stable, identifier-safe). */
export function dynamicImportLocal(spec: string): string {
  return `__dynimport_${spec.replace(/[^A-Za-z0-9_$]/g, "_")}`;
}

/** `const NAME = { key: "literal", … }` (one level, `as const` allowed) → "NAME.key" → literal. */
export function objectConstsIn(code: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of code.matchAll(/(?:^|[\s;{])(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=\n]+)?=\s*\{([^{}]*)\}/g)) {
    for (const kv of m[2]!.matchAll(/(?:^|[,{\s])["']?([A-Za-z_$][A-Za-z0-9_$]*)["']?\s*:\s*(["'`])([A-Za-z0-9_]+)\2/g)) {
      out.set(`${m[1]}.${kv[1]}`, kv[3]!);
    }
  }
  return out;
}

/**
 * The constants an import brings into a file, under their LOCAL names: `import { TABLES as T }` → "T.history";
 * `import * as ns` → "ns.HISTORY" and "ns.TABLES.history". `constsOf(target)` is the target file's own constants
 * (plain and object, as from stringConstsIn + objectConstsIn).
 */
export function importedConsts(
  imports: readonly ModuleImport[],
  constsOf: (target: string) => ReadonlyMap<string, string> | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const imp of imports) {
    const theirs = imp.target ? constsOf(imp.target) : undefined;
    if (!theirs) continue;
    for (const b of imp.bindings) {
      for (const [k, v] of theirs) {
        if (k === b.exported) out.set(b.local, v);
        else if (k.startsWith(`${b.exported}.`)) out.set(`${b.local}${k.slice(b.exported.length)}`, v);
      }
    }
    if (imp.namespace) for (const [k, v] of theirs) out.set(`${imp.namespace}.${k}`, v);
  }
  return out;
}

/** True when `code` renders `<Name …>` passing data to it: a `{…}` attribute value or a `{...spread}`. */
export function jsxPassesData(code: string, name: string): boolean {
  const re = new RegExp(`<${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])([^<>]*?)/?>`, "g");
  for (const m of code.matchAll(re)) if (/=\s*\{|\{\s*\.\.\./.test(m[1] ?? "")) return true;
  return new RegExp(`<${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])(?:[^<>{}"']|"[^"]*"|'[^']*')*(?:=\\s*\\{|\\{\\s*\\.\\.\\.)`).test(code); // an attribute that is itself an element: `icon={<Pin />} note={body}`
}

/** `references` widened by JSX that passes data — the client's creator reach (§64 c). */
export function jsxReferences(code: string, name: string): boolean {
  return references(code, name) || jsxPassesData(code, name);
}

/**
 * §64 (c): client units that read conversation history AND render (JSX, passing data) a component that can
 * create a memory, reviewed and found to carry no conversation content into an AUTOMATIC memory. The JSX rule
 * is deliberately broad (any data-passing element counts), so each exception names the unit, the components,
 * the argument, and the pin that keeps the argument true. A listed unit that stops crossing must be removed.
 */
export interface ReviewedClientJsxNonFlow {
  /** Path under travel-buddy-standalone/. */
  readonly file: string;
  /** The unit's first line starts with this. */
  readonly unit: string;
  /** Every `call:<name>` creation the crossing may name — anything else is a violation. */
  readonly components: readonly string[];
  readonly why: string;
  readonly pinnedBy: string;
}

export const REVIEWED_CLIENT_JSX_NON_FLOWS: readonly ReviewedClientJsxNonFlow[] = [
  { file: "app/messages/[id].tsx", unit: "function MessageBubble({", components: ["PostCardMessage", "PortavaObjectMessage", "LinkedMessageMedia"], why: "The message renders a registered post/media reference. A tap opens a fresh authorized source projection. Save-to-Memory in its post overlay receives the canonical post id and requires an explicit destination action. The message caption and thread history are not supplied to that command.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  { file: "src/components/GroupChatScreen.tsx", unit: "export function GroupChatScreen(", components: ["PortavaObjectMessage", "sharedCard", "isApart"], why: "The group renders the same registered source-reference card. The nested overlay saves only its authorized canonical post id after the user chooses a destination. Its memory command cannot accept the surrounding group messages. sharedCard draws the direct chat's cards for one message. Of these only PostCardMessage leads to a memory, through the same overlay: it hands on the post id, which of the post's media was tapped and the playback position. The overlay reads the post itself again by that id. The sender's note is drawn beside the media and goes no further. isApart asks sharedCard whether one message has a card at all, to know where a group of bubbles ends. It answers yes or no, and the card it asked for is never put on the screen, so nothing in it runs and no chat id is given to it.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  { file: "src/components/ShareSheet.tsx", unit: "export function ShareSheet(", components: ["PostSaveDestinationPanel", "PostSharePreview"], why: "The sheet reads conversation summaries to choose chat recipients. Its separate Memory destination panel receives postId from the shared source plus the chosen destination and active scope. Saving requires a press inside that panel and never receives recipient messages. PostSharePreview shows as a small postcard what is about to be shared. It is given the id of that post and whether the sheet is open, reads the post itself by that id, and in this form has nothing to press, so it never reaches the overlay that can save. No chat, name or note of the sheet is given to it.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  { file: "src/components/TelegraphInboxScreen.tsx", unit: "export function TelegraphInboxScreen(", components: ["ThreadRow", "ArchivedThreadRow", "InboxFollowingHighlights"], why: "Thread rows display a profile Highlight viewer and the followed Highlight strip reads its own authorized Highlight feed. The source-post overlay inside a Highlight can explicitly save its canonical post. The inbox does not pass message bodies into that operation.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  { file: "app/circle.tsx", unit: "function CircleContent({ scope, tripId, tab, setTab }:", components: ["CircleUserRow"], why: "openCircleChat returns navigation metadata. Each CircleUserRow separately opens the selected profile Highlight feed. A source post can be saved from its overlay after an explicit action. Conversation contents are not passed to the profile or post save command.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  { file: "src/features/telegraph/memory/RecapCurationScreen.tsx", unit: "function OwnedSelection(", components: ["saveMessageAsMemoryDraft"], why: "The recap screen presents eligible individual messages. The person selects one radio item and presses Save private draft. The handler requires that selected id to remain in the current choices and uses the same explicit single-message private-draft endpoint as the long-press action. It never creates a Memory for the whole recap.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
  {
    file: "app/messages/[id].tsx",
    unit: "function ThreadContent({ params, userId, sessionRevision }",
    components: ["LongPressActionSheet", "MessageBubble"],
    why:
      "The sheet's ONLY memory creation is saveMessageAsMemoryDraft(message.id) behind its own 'Save to Memory' press: " +
      "ONE long-pressed message the person chose, as a private draft — §10.2 / §29's explicit path (the server's " +
      "EXPLICIT_CONVERSATION_MEMORY_PATHS). Nothing is created without that press, and never from more than one message.",
    pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts",
  },
  {
    file: "app/trip/[id].tsx",
    unit: "function TripDetailScreen()",
    components: ["ActiveSafeReturnCard", "MissedCheckinPrompt", "TripPlanSection", "TripGeofenceCard", "TripPostTripCard", "TripMemorySection"],
    why:
      "The screen's only conversation read is openTripChat in handleOpenChat, whose answer is used for threadId and title " +
      "to navigate to the chat — nothing of the chat is kept or handed to a card. The cards are given trip state.",
    pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts",
  }, { file: "src/components/StoryViewer.tsx", unit: "function StorySession({", components: ["saveToHighlight"], why: "The viewer's only conversation read is inside sendStoryReply, which asks whether the author's chat is encrypted and gets one yes or no. saveToHighlight is the owner's own press and receives the story id alone, nothing of a chat.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" }, { file: "src/components/HighlightViewer.tsx", unit: "export function HighlightViewer({", components: ["PostReferenceCard", "archiveHighlight", "unarchiveHighlight"], why: "The viewer's only conversation read is inside sendHighlightReply, which looks for the chat with the highlight's owner to learn whether it is encrypted and answers a state, a chat id or the sentence to show. Archiving is the owner's own press with the highlight id alone, and the reference card is given the highlight's own post.", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" },
];

// ── §66 (lane T, 2026-10-09): opaque reads seed the fixpoint ─────────────────
/**
 * A helper whose `.from(expr)` the scan cannot resolve (and which is not its own
 * table parameter, resolved at every call site) is a POSSIBLE conversation
 * reader, and so is everything that reaches it — fail closed. A generic helper
 * that provably never reads a conversation-history table is reviewed here by
 * name: it does not seed. A listed unit that no longer has an unresolved read
 * must be removed (the suite says so).
 */
export interface ReviewedOpaqueReadHelper {
  readonly file: string;
  /** The unit's first line starts with this. */
  readonly unit: string;
  readonly why: string;
}

export const REVIEWED_OPAQUE_READ_HELPERS: readonly ReviewedOpaqueReadHelper[] = [
  {
    file: "src/lib/capability/schemaCapability.ts",
    unit: "export async function probeSchemaReadiness(",
    why:
      "Probes each table a CapabilityDefinition's `requires.tables` names, with `.limit(1)`-style existence reads whose rows " +
      "are discarded — only error codes leave the function. No capability definition names a conversation-history table " +
      "(pinned: no file declaring a CapabilityDefinition has a history table as a `requires.tables` key).",
  },
];

/**
 * §66 (client): a React context or an external store is a channel the client
 * scan does not follow (data handed through it reaches a consumer with no call
 * and no JSX prop). Every such module that a conversation-history-reading unit
 * FEEDS (or that reads history itself) is on this closed list with what it
 * carries; a new one fails the suite until it is reviewed here. Paths under
 * travel-buddy-standalone/.
 */
export const CLIENT_SHARED_STORE_RE =
  /\bcreateContext\s*[<(]|\buseSyncExternalStore\s*[<(]|from\s+["'](?:zustand|jotai|valtio|mobx|redux|@reduxjs\/toolkit|react-redux|recoil)/;

export const REVIEWED_CLIENT_SHARED_STORES: readonly { readonly file: string; readonly carries: string }[] = [
  { file: "src/components/ui/ImagePressable.tsx", carries: "Each card provides a local retry registration callback. Its failed thumbnail registers the fixed Retry image label and a one-use callback that can reference the image source. Unmounting or recycling retires the action. The context never distributes the card children or caption and does not write to storage or Memory." },
  { file: "src/components/ui/Modal.tsx", carries: "The context of one open sheet: which of its fields and choices are changed or have the focus, and the question before they are dropped. For a field that is gone from the sheet it also holds what the person typed there and what the field started from (in the sheet for editing a message, that is their own message), in memory only; only the field with the same name in the same opening gets it back, and it is emptied when the sheet closes. It receives nothing that others wrote, writes to no storage and has no Memory writer." }, { file: "src/components/interaction/MenuFocusScope.tsx", carries: "Menu focus management tracks row IDs, their order, focus callbacks and a fallback ref. The scope moves keyboard or accessibility focus when a row disappears. It stores no conversation text or media." },
  { file: "src/features/eventMenu/EventMenuScrollView.tsx", carries: "The viewport context holds parent scroll host references to measure visible cards, with no message payload or history." },
  { file: "src/hooks/useFieldInSight.ts", carries: "Two contexts hold callbacks of the enclosing scroll view: one names the focused text field, the other a view that asks to be scrolled into sight. They pass native view references and pixel sizes, never what is typed or shown." },
  { file: "src/hooks/useHighlightRingState.ts", carries: "DmThreadAvatar passes the other member's user ID. The store publishes the Discovery epoch. The cache holds separately fetched highlights and viewed state and is cleared on scope changes. It receives no message content." }, { file: "src/hooks/useUnderShareSheet.ts", carries: "The store says whether the phone's share sheet is open and for which account ID. What a screen hands in (highlights with a start index, a remount key) stays in that screen's own state and comes back to it alone. No message text, attachment or draft is handed in." },
  { file: "src/hooks/useMediaScopeKey.ts", carries: "The external store exposes the Discovery scope and a numeric credential refresh revision. Thread media uses this key to retire stale answers. No message text, attachment bytes, credentials or draft input enters the store." }, { file: "src/features/telegraph/sharedContext/ConversationContext.tsx", carries: "The snapshot is the Discovery viewer and epoch, so that shared plans are read again after an account change, a block or a mute. It is only read here. The plans and messages of the chat stay in the component." }, { file: "src/components/admin/AdminKit.tsx", carries: "Four contexts of the staff pages, each one yes or no about the layout: whether the page has room for the columns of a table, whether the state of a row stands under its title, whether a part is drawn inside a body or a sheet, and whether it lies on soft ground. Staff pages that look up people or read reports are drawn inside them. No report, person, message or evidence is handed in." },
  { file: "src/features/telegraph/sharing/threadSharePlayback.tsx", carries: "The thread-local context carries message ids, visible/video membership, pause and mute choices, and callbacks. It schedules playback and contains no message text or Memory writer." },
  { file: "src/hooks/usePostPlaybackLayer.ts", carries: "The playback layer carries opaque symbols and subscriber callbacks. A stack grants playback to the topmost post modal. It stores no post or message contents." }, { file: "src/components/ui/DarkPage.tsx", carries: "One context: the function by which the photo at the top of a page tells the scrolling part around it how tall it is, in pixels, so that the clock turns dark where the photo ends. It is called with that height alone. No picture, text or message is handed in." }, { file: "src/components/ui/SheetParts.tsx", carries: "The phone's own safe area insets (four numbers), as react-native-safe-area-context measures them, or none where nobody did. SheetEnd reads the lower one for the room above the home bar. This file provides no value of its own, and the sheets that show chats hand nothing in." }, { file: "src/hooks/useIsOnScreen.ts", carries: "The hook asks the navigator whether its own screen is in front, and is told when that changes. It carries one yes or no about the screen, and no message, media or account data." },
  { file: "src/hooks/useNotificationScope.ts", carries: "Viewer and session scope, visibility, access and social revisions invalidate local notification and invite state. The generic state hook stores values in the calling component. It does not publish messages to other screens or Memory." },
  { file: "src/hooks/usePrivateSurfaceKey.ts", carries: "The hook subscribes to account/session epoch changes and exposes a remount key. It carries owner identifiers and generation numbers so private screens discard stale state." },
  { file: "src/platform/input-assistance/hooks/useInputAssistance.ts", carries: "The hook subscribes to sharedPolicyStore for input-permission and performance policy. Its account/field request state stays local to the hook. The shared subscription carries policy settings, and it has no Memory writer." },
  /* wave 5 correction: StampAnimationContext un-reviewed — it was reached only through the GET /memories/X false positive (REVIEWED_PREDICATE_READS, foot of file) */ { file: "src/components/stamps/StampEarnedToast.tsx", carries: "showStampToast(stamp) and checkForNewStamps(delay) — a PassportStampNew from /stamps/me; no message content. A thread screen consumes it, nothing of the thread is handed in." },
  { file: "src/context/BlockedIdsContext.tsx", carries: "blockedIds / blockerIds (user-id sets), load state, addBlock/removeBlock(id) — ids only." },
  { file: "src/context/CallContext.tsx", carries: "call state (phase, session, peer, participants, roles, device toggles, an error/notice string the call layer sets) and call actions — no message content." },
  { file: "src/context/FeatureFlagsContext.tsx", carries: "the flag lookups (isEnabled, isLivePlacesEnabled: a flag name to a boolean) over the server's flag map — booleans." },
  { file: "src/context/LanguagePreferenceContext.tsx", carries: "preferredLanguage (a language code or null, from GET my language settings), loading flags, updateLanguage(code), automaticDubbingPreference ({ userId, enabled } — a boolean read from services/languagePreferences.ts), updateAutomaticDubbing(preference) and preferenceSession (an epoch number) — the Provider value at LanguagePreferenceContext.tsx:174 is exactly these seven fields; no message content. It imports services/messaging.ts only for getMyLanguageSettings/updateMyLanguageSettings." },
  { file: "src/context/LocationContext.tsx", carries: "the viewer's resolved location, location preferences and prompt state; setSessionLocation(place) — places only." },
  { file: "src/context/SessionContext.tsx", carries: "userId, auth/role/account status, signOut — the session, no content." },
  { file: "src/components/place/PhotoPage.tsx", carries: "OnPaper supplies a boolean from useHeroClock indicating whether the header has scrolled past the photo. No photo, name, or conversation content is carried." },
  { file: "src/components/itinerary/TimelineView.tsx", carries: "ZonesOfTrip: the time zones of the trip whose plan is shown (each city's days and zone, or null while they are unknown), handed from the list to its own rows so that a moved event says its new hour there. Zones and days only: no item, title, note or message enters it, and nothing outside this file reads it." },
  { file: "src/services/eventMenuRevision.ts", carries: "A numeric revision shared by Pulse and Trip detail. A private hide settles and signals subscribers with no arguments. No event identifier, viewer or message is kept." }, { file: "src/services/hiddenChoices.ts", carries: "What the person hid from their own suggestions since the app started: the signed-in user id, the slugs of categories and topics, a counter of the taps, and the notice with its undo, which names the slug. The only writer is the person's own press on Hide this category or Mute in the menu of a card, with the category or a hashtag of that card. The events page, which the trips page hands a distance from the top, only reads it to leave cards out. No message, chat or name of a person enters it." }, { file: "src/components/media/WatchVideoControls.tsx", carries: "For a video on Watch, by the id of its Watch item: its drawn buttons and the caption that is read out now, so that the words over the video can show them, and which videos are not on the screen yet. Only the Watch cell names an id (`watch`). A video in a chat, in a shared post or in a memory uses the same caption and audio controls without one: they are then drawn inside the video and nothing is handed on. An entry goes when the words over the video or the control itself is taken away." },
  { file: "src/features/telegraph/media/useCompactPlaybackSource.ts", carries: "reports a thread's messages to compactPlaybackStore.ts, which keeps ONLY id, senderId, deleted, msgType, mediaType and mediaUrl per message (reportMessageSource projects before storing) — never body, translation or caption; the host reads them to decide whether the docked video may keep playing (census-telegraph §90)." },
  { file: "src/hooks/useRecentPlaces.ts", carries: "a module-level useSyncExternalStore cache of Place[] from GET /api/me/recent-places (publishCache is its only writer), plus loading, saveRecent(place, usedFor) which POSTs a Place, and reload — places only, no message content. It imports services/messagingOwnerRequest.ts only for the owner-scoped bearer token." },
  { file: "src/platform/input-assistance/hooks/useInputAccountEpoch.ts", carries: "useSyncExternalStore over services/discoveryViewerScope.ts: returns currentDiscoveryScope().epoch — a single number that changes on account switch; no content of any kind." }, { file: "src/components/DailyBriefCard.tsx", carries: "useSyncExternalStore over services/discoveryViewerScope.ts: returns currentDiscoveryScope().viewer — the signed-in user id, used only as the remount key. The brief itself stays in the card's local state, the trip chat screen hands the card a trip id, and nothing of the thread enters it." },
  { file: "src/components/interaction/UserOverflowMenu.tsx", carries: "The external store snapshot is the current viewer ID. A viewer change remounts the menu. The subscription does not supply messages, media or text for a memory." },
];

// ── Wave 5 (2026-10-17): T366's last stated hole — module-level state and device storage ──
//
// census-telegraph T366 (§67.2, its latest statement): "on the client, content
// kept in a module-level variable (outside a context or store module) or in
// device storage between two screens is not followed." Both are channels a
// screen can leave content in for another screen to pick up, with no call or
// JSX prop between them — the same shape §66 closed for contexts and stores.
// Both are now reviewed channels, by the same rule: a history-reading unit
// (`isReaderUnit`: it reads conversation history, or history reaches it through
// a JSX prop) that WRITES one is a crossing into a channel, and every such
// channel is on a closed list with what it holds. A new one is red until it is
// reviewed here; a listed one that no longer qualifies is red until removed.
//
//   MODULE STATE  a client module's top-level mutable binding — a `let`, or a
//                 top-level `const` Map/Set/array/object some other unit of
//                 the file mutates. A reader WRITES it when the reader's own
//                 unit mutates it, or the reader passes arguments to an
//                 imported function whose unit mutates it (one hop: the
//                 function that holds the write is the reviewed entry point).
//   DEVICE        AsyncStorage / SecureStore / local or session storage /
//   STORAGE       expo-file-system writes, MMKV. A reader writes it when the
//                 reader's own unit calls a write, or passes arguments to an
//                 imported function whose unit does. Each reviewed WRITE
//                 STATEMENT is pinned by its exact text, so a write that
//                 starts storing something else is red until re-reviewed.
//
// A function of the reader's own file that it calls with arguments counts as the reader. Not followed, stated: what an
// IMPORTED function passes to a further one, of its own file or another (the token cache every API call refreshes would
// name almost every screen), a function handed over by name, and data flow inside a unit (a reviewed writer is
// trusted to hold what its entry says; a NEW writer or entry point is not).

/** A device-storage write, by API. */
export const CLIENT_DEVICE_STORAGE_WRITE_RE =
  /\bAsyncStorage\s*\.\s*(?:setItem|mergeItem|multiSet|multiMerge)\b|\bSecureStore\s*\.\s*setItemAsync\b|\b(?:local|session)Storage\s*\.\s*setItem\b|\bFileSystem\s*\.\s*(?:writeAsStringAsync|copyAsync|moveAsync)\b|\bnew\s+MMKV\b|\bsetItemAsync\s*\(|\bwriteAsStringAsync\s*\(/;

const escapeName = (n: string) => n.replace(/\$/g, "\\$");

/** A write to binding `name`: a reassignment, a compound assignment, a property or index assignment, or a mutating method. */
export function stateWriteRe(name: string): RegExp {
  const n = escapeName(name);
  return new RegExp(
    `(?<![.\\w$])${n}\\s*(?:\\.\\s*(?:set|add|push|unshift|splice|delete|clear|pop|shift|sort|reverse|fill)\\s*\\(|\\[[^\\]]*\\]\\s*=(?!=)|\\.\\s*[A-Za-z_$][\\w$]*\\s*=(?!=)|=(?![=>])|\\+=|-=|\\?\\?=|\\|\\|=|&&=|\\+\\+|--)|Object\\.assign\\(\\s*${n}\\b`,
  );
}

/**
 * A file's top-level mutable state: every top-level `let`, and every top-level
 * `const` initialised with a Map/Set/array/object that a unit OTHER than its
 * declaration mutates.
 */
export function moduleStateBindings(units: readonly CodeUnit[]): string[] {
  const out: string[] = [];
  for (const u of units) {
    const text = u.code.trim();
    const l = /^(?:export\s+)?let\s+([A-Za-z0-9_$]+)/.exec(text);
    if (l) { out.push(l[1]!); continue; }
    const c = /^(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:new\s+(?:Map|Set|WeakMap|WeakSet|Array)\b|\[|\{)/.exec(text);
    if (c && units.some((v) => v !== u && stateWriteRe(c[1]!).test(v.code))) out.push(c[1]!);
  }
  return out;
}

/** Does `unit` write one of `bindings` (other than the one it declares)? */
export function unitWritesState(unit: CodeUnit, bindings: readonly string[]): boolean {
  return bindings.some((b) => !unit.declares.includes(b) && stateWriteRe(b).test(unit.code));
}

/** Does `code` call `local` with at least one argument — i.e. hand it data? */
export function passesArguments(code: string, local: string): boolean {
  return new RegExp(`(?<![.\\w$])${escapeName(local)}\\s*\\(\\s*[^)\\s]`).test(code);
}

/** The device-storage write statements in `code`, whitespace collapsed — what a review pins. */
export function deviceStorageWrites(code: string): string[] {
  const out: string[] = [];
  const re = new RegExp(CLIENT_DEVICE_STORAGE_WRITE_RE.source, "g");
  for (const m of code.matchAll(re)) {
    const start = m.index!;
    let depth = 0;
    let end = start;
    for (let i = start; i < code.length; i++) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") { depth--; if (depth === 0) { end = i + 1; break; } }
      else if ((ch === ";" || ch === "\n") && depth === 0 && i > start + m[0].length) { end = i; break; }
    }
    out.push(code.slice(start, Math.max(end, start + m[0].length)).replace(/\s+/g, " ").trim());
  }
  return out;
}

/** A client module whose top-level state a history-reading unit writes, reviewed. Paths under travel-buddy-standalone/. */
export interface ReviewedClientModuleState {
  readonly file: string;
  /** How readers reach the write: an imported function's name, or `self:<unit>` for the module's own reader unit. Exactly the computed set. */
  readonly writers: readonly string[];
  readonly carries: string;
}

export const REVIEWED_CLIENT_MODULE_STATE: readonly ReviewedClientModuleState[] = [
  { file: "src/components/ShareSheet.tsx", writers: ["self:ShareSheet"], carries: "lastShown: the public link of an item whose share sheet came up → an empty object, replaced whenever the sheet of that item comes up again, so that what was pressed in it before ends. No chat, recipient, note or message enters it, and it ends with the app." },
  { file: "src/components/TelegraphSuggestionTray.tsx", writers: ["clearTelegraphSuggestionsCache"], carries: "Clearing increments a numeric invalidation counter and removes the thread and owner-scoped cache keys. The counter receives no suggestion or message content." },
  { file: "src/services/discoveryBookmarks.ts", writers: ["getSavedListIds"], carries: "badgeReads: the read of this device's saved places that is running now, by storage key; it ends as place id → the lists that hold the place, and is dropped when the read ends. The trip picker, which the chat screens open, asks through its own savedUnder and hands over a place id only. The id is looked up in that index and never put into it." }, { file: "src/features/telegraph/connection/connectionMonitor.ts", writers: ["noteTelegraphRequest"], carries: "outcomes / durations / view / bandwidth: how the last requests ended ('ok', 'network', 'server'), how many milliseconds they took, and the connection state derived from that. No address, id, body or answer of a request enters it." }, { file: "src/features/telegraph/coordination/coordinationApi.ts", writers: ["self:sendState"], carries: "onTheWay: for a quick state whose answer is still waited for, that answer, held by the try it belongs to (typedAttempts.ts), so that the same press again gets it and sends nothing more. The answer is the server's receipt of the person's own status (its id, kind, chat, sender and time) or why it was not sent. It goes when the answer arrives. No message of the chat enters it." }, { file: "src/features/telegraph/kinds/kindsApi.ts", writers: ["sendTypedMessage"], carries: "onTheWay: the same for a safety status sent from the safety bar: the answer that is still waited for, held by its try, until it arrives. No message of the chat enters it." }, { file: "src/features/telegraph/kinds/typedAttempts.ts", writers: ["typedAttempt"], carries: "kept: for the account in use, the typed messages (status, location, note and so on) the person sent and the server has not confirmed: chat id and kind, the payload the person chose, a random id and the time of the try, so that asking again does not make a second message. The payload IS what the person is sending to that chat; nothing is read from the chat. A confirmed one is removed, another account's try empties it, it is never written to the device, and only the next try of the same kind in the same chat reads it." }, { file: "src/features/telegraph/outbox/storage.ts", writers: ["self:serialized"], carries: "ownerLocks: account id → the storage step that is running now, so that two steps do not run at the same time. The next step waits for it and ignores its result, and the entry goes when no step is left. What a step reads or writes is under REVIEWED_CLIENT_DEVICE_STORAGE." },
  { file: "src/features/trips/savedPlaces/tripSavedPlacesSync.ts", writers: ["applyTripSaveToggle"], carries: "removals: for a place whose removal from a trip was asked for on this device, the trip id and place id with a counter that says when. A save from the trip picker, which the chat screens open, takes the mark off again. No name, note or message enters it, and it ends with the app." },
  { file: "src/services/profile.ts", writers: ["subscribeOwnProfileChanges"], carries: "Only zero-argument notification callbacks enter ownProfileListeners. Persisted profile edits notify subscribers to re-read their own authenticated profile; the callback receives no profile or conversation content. Unsubscribe removes the callback." },
  { file: "src/hooks/usePostPlaybackLayer.ts", writers: ["enterPostPlaybackLayer"], carries: "The shared stack contains opaque layer symbols and notifies subscribers. Its writer pushes a symbol and returns a cleanup that removes it. It never stores media or message data." }, { file: "src/components/safeReturn/useSafeReturnSetup.ts", writers: ["useSafeReturnSetup"], carries: "endCheck: the function that closes the Safe Return form whose check for an open timer is on its way, so that it does not open over another sheet. It is dropped when that check ends. No message, place or timer enters it." },
  { file: "src/services/discoveryViewerScope.ts", writers: ["onDiscoveryScopeChange"], carries: "The module adds/removes subscriber callbacks to signal viewer-scope replacement. Its state is account identity, epoch and listeners. Conversation bodies are not passed through those callbacks." },
  { file: "src/components/trip/NeighborhoodMatchSheet.tsx", writers: ["self:LocationCheckSheet"], carries: "`_sessionMapFullScreen = true` when the person opens the map full screen — one boolean UI preference for the session; no content." },
  { file: "src/features/telegraph/composer/composerTaskOutcome.ts", writers: ["reportThreadSend"], carries: "held: thread id → { served, at } — the recipient pick that opened that thread from New Telegraph (a ServedField: the telegraph.recipient field id and context, and ONE entity { entityType: 'user', entityId }) and the epoch-ms time it was held. Its only setter is holdRecipientPick, called by app/telegraph/new.tsx, which reads no history. The thread screen hands reportThreadSend only (thread id, whether the send succeeded); that unit only DELETES the hold (on success, or once older than HOLD_MS) and reports the held pick as message_sent — ids, a field id, a boolean and a timestamp, never message content (wave 5 correction: reviewed on the lead's request; pinned below the REVIEWED_PREDICATE_READS suite)." }, { file: "src/features/telegraph/connection/sequenceCursorStore.ts", writers: ["noteThreadCursor"], carries: "cursors: thread id → the last §12 sequence NUMBER this device has seen (bounded, recency-ordered) — integers, never a message." },
  { file: "src/features/telegraph/kinds/useAnnouncementAcknowledgement.ts", writers: ["self:load", "self:useAnnouncementAcknowledgement", "useAnnouncementAcknowledgement"], carries: "cache: thread id → the in-flight GET /threads/:id/announcements promise for TTL_MS. That answer DOES hold conversation content — each announcement's title and the acknowledgement notes — but the map is module-private (only _resetAnnouncementCache is exported beside the hook), and the hook returns only { acknowledged, acknowledgedCount } for one announcement. No other module can read the cached answer." },
  { file: "src/features/telegraph/media/compactPlaybackStore.ts", writers: ["openMessageVideo"], carries: "session: the playing video's stored media reference and poster reference, its presentation, the (source, thread, message ids) that hold it and their sender ids — media references and ids, never body, translation or caption (sources are projected before storing, census-telegraph §90)." },
  { file: "src/features/telegraph/sharedContext/railSeenStore.ts", writers: ["captureRailSeenScope"], carries: "accountGenerations / accountOperations / writeOwners: per-account generation counters and the write-ownership closures that keep one account's rail-seen record from being written after a switch — numbers and functions, no content." },
  { file: "src/hooks/useHighlightRingState.ts", writers: ["invalidateHighlightCache", "useHighlightRingState"], carries: "cache / inFlight: user id → the Highlight ring state (whether that person has unseen Highlights) and its fetch promise; invalidateHighlightCache only deletes — state flags, no content." },
  { file: "src/hooks/useMessaging.ts", writers: ["self:useUnreadCounts"], carries: "The active notification scope shares one poll, reader callbacks and four numeric badge totals. Patches copy only nonnegative integer counts. The last reader clears the poll." },
  { file: "src/hooks/useRecentPlaces.ts", writers: ["useRecentPlaces"], carries: "A session-scoped cache of selected places and a map of pending save cancellation callbacks. Session changes evict stale places and cancel obsolete saves. The hook reads the messaging owner for request identity only and stores no conversation content." },
  { file: "src/lib/batchSignMedia.ts", writers: ["_evictBatchSignEntry"], carries: "the reader only EVICTS a signed-URL cache entry by its URL (_cache.delete) when an image fails to load — it removes, it never stores." }, { file: "src/lib/media/phonePicker.ts", writers: ["onceNoPickerIsOpen"], carries: "open / waiting: how many cameras and photo libraries of the phone are open, and the callbacks that take a page or a sheet away once they are closed. A callback takes no argument and is dropped when it has run or is called off. No picture, message or name enters either." }, { file: "src/components/media/WatchVideoControls.tsx", writers: ["self:hand"], carries: "slots: for a video on Watch whose words lie over it, by the id of its Watch item, the drawn buttons for captions and sound and the caption that is read out now. hand keeps a part only while those words are mounted, and WatchSlot calls it only with an id, which the Watch cell alone gives. A video in a chat has none, so its captions and controls stay inside it. The part goes when its control is taken away, all of them when the words go." }, { file: "src/components/visuals/ImageReportSheet.tsx", writers: ["self:ImageReportSheet"], carries: "_reported: which pictures of places were already reported since the app started, so that none is reported twice: the account key, the place id and the address of the place's picture. Written once the server has taken the person's own report. It is named because the events page is handed a distance from the top. The tickets of events give their picture badge no place id, so there the sheet is not even drawn. No picture, text or person of a chat enters it." }, { file: "src/lib/postAuthRedirect.ts", writers: ["routeSignedInViewer", "setPostAuthRedirect"], carries: "pending / login: the address of the page a signed-out person was trying to open (one page with its id, for an event also the token of the share link they opened) and when, for 30 minutes at most, and the sign-in that is running now, which ends as the user id and whether the profile is still to be filled in. The trip page hands over its own address when Sign in is pressed. The tab bar, which counts unread messages, hands over the signed-in user id and the function that changes the page. An account change or signing out clears it. No message, chat or count enters it." }, { file: "src/lib/covers.ts", writers: ["coverOpened"], carries: "covers: one entry for each sheet that is open now, with the function that closes it and the one that asks whether it may close. The sheet takes its entry out when it closes. A page opened from a link or a notification calls them and gets a yes or no; no text, message or name is handed over." },
  { file: "src/lib/location/resolveCanonical.ts", writers: ["resolveCanonicalPlace"], carries: "cache / cacheOwner: place id → the canonical Place the server resolved, scoped to the signed-in account — places only." },
  { file: "src/features/trips/planning/TripPlanPrivacyCard.tsx", writers: ["self:ViewerPlanPrivacy", "self:setOpenIn"], carries: "openChoices / openCards: by viewer and trip, the plan item ids whose audience the person changed and the server has not confirmed, with the chosen audience and its progress, and the callbacks of the open cards. An entry goes when a read settles it. No title, place, note or conversation content." }, { file: "src/services/compass.ts", writers: ["reportCompassViewed"], carries: "reportedViewedIds: the keys of Compass items whose 'viewed' outcome was already reported (so it is sent once) — ids only." },
  { file: "src/services/discovery.ts", writers: ["getDiscoveryPlaces"], carries: "_CLIENT_CACHE: (destination, category, radius, page, intent) → the Discovery places page and its viewer scope — places, no conversation content." },
  // wave 5 correction: src/services/memoryResurfacingControls.ts un-reviewed — its readers were history readers only through the GET /memories/X false positive (REVIEWED_PREDICATE_READS, foot of file).
  { file: "src/services/savedPostsCache.ts", writers: ["setSaved"], carries: "_store: user id → post id → saved (boolean) — whether a post is bookmarked; no content." }, { file: "src/hooks/snapshotCacheUtils.ts", writers: ["_clearSnapshot"], carries: "writes: a number that grows with every saved, changed or removed snapshot, so that whoever changes a stored copy sees that a newer one took its place. The reader here is the trips screen, which removes its own old 'trips' copy by name and account. No snapshot is kept in the module." }, { file: "src/lib/perf/deviceTiming.ts", writers: ["recordScreen"], carries: "rows / writing: in a build made for measuring only, the time a screen took to open: the fixed name of the screen, cold or warm, saved or from memory, and times in milliseconds, and the write to the timing file that is running now. The inbox and the conversation hand over their fixed name and the time they opened. No chat, person or message enters it, and the app never reads the file for anything but adding a row." },
  { file: "src/features/telegraph/outbox/refusedCard.ts", writers: ["tellRefusalMyself"], carries: "told: client-made random message ids whose refusal was, or is being, told to the person, so it is told once. An id is handed back when its send ends without a refusal. No message, title or card content enters the set." }, { file: "src/features/telegraph/voice/keptRecordings.ts", writers: ["forgetRecording", "keepRecording"], carries: "kept: (account, thread id) → the sender's own voice recordings whose sending was not confirmed, or failed after the sheet was closed: message id, replied message id, local file, length, waveform, the upload's address, the sends that still run and the app's own words of a refusal. Only VoiceRecorderSheet reads it, for the same account and thread, to send that recording again or discard it. In memory only and emptied when the login changes. Nothing received from others and no Memory destination." }, { file: "src/features/telegraph/voice/recordingFiles.ts", writers: ["holdRecording"], carries: "holds: the address of a local voice recording → how many parts of the app still need its file. The last one that lets go removes the entry and deletes the file. No sound, message or chat id enters it." }, { file: "src/components/interaction/menuAnnouncements.ts", writers: ["announceResult", "holdAnnouncements"], carries: "An in-memory queue pairs viewer IDs with screen reader feedback about menu actions, including the display name or fixed report text. A timer holds speech during focus changes. Delivery filters by current viewer and empties the queue. No thread body, attachment or memory write." }, { file: "src/features/telegraph/sharing/shareAttempts.ts", writers: ["accountShareAttempts"], carries: "kept: for the account in use, the shares of a memory and the replies to a highlight the server has not confirmed: thread id (or highlight id), object type and id, and the note the person typed in the share sheet or the reply field, each with a random id for the next try. Nothing is read from a chat. A confirmed share is removed, another account's share empties it, and it is never written to the device." }, { file: "src/services/meetups.ts", writers: ["createMeetup"], carries: "asked: for a meetup the server has not confirmed, the values of the form the person filled in (title, place, time, trip or circle, invited ids) as the key, with a random id and the time of the last try, so that asking again does not make a second one. The entry goes when the meetup is confirmed. No message of a chat enters it, and nothing reads it but createMeetup." },
];

/** A client module whose history-reading unit writes device storage (or hands data to one that does), reviewed. */
export interface ReviewedClientDeviceStorage {
  readonly file: string;
  /** Each write statement, exactly as `deviceStorageWrites` prints it. A changed statement is a new write. */
  readonly writes: readonly string[];
  readonly carries: string;
}

export const REVIEWED_CLIENT_DEVICE_STORAGE: readonly ReviewedClientDeviceStorage[] = [
  { file: "src/components/TelegraphSuggestionTray.tsx", writes: ["AsyncStorage.setItem(key, JSON.stringify({version:2, ids, savedAt:Date.now()}))"], carries: "By account and chat: the ids of the last suggestion cards shown and the time, to tell whether the cards are the same as before. No card text and no message. It is removed when the chat has no cards or the trip is over." }, { file: "src/features/trips/planning/TripContinuity.tsx", writes: ["AsyncStorage.setItem(key,JSON.stringify({fingerprint,command}))"], carries: "An account and trip scoped retry key for copying selected items. The fingerprint contains the version and selected item IDs. The command is a UUID." },
  { file: "src/features/telegraph/outbox/storage.ts", writes: ["AsyncStorage.setItem(indexKey(entry.ownerId), JSON.stringify([...next, ref]))", "AsyncStorage.setItem(indexKey(entry.ownerId), JSON.stringify([...refs, { ...ref, staging: true }]))", "AsyncStorage.setItem(indexKey(entry.ownerId), JSON.stringify(refs))", "AsyncStorage.setItem(indexKey(scope.ownerId), JSON.stringify(refs.filter((r) => !removed.includes(r))))", "AsyncStorage.setItem(indexKey(scope.ownerId), JSON.stringify(refs.map((r) => removed.includes(r) ? { ...r, staging: true } : r)))"], carries: "The native outbox index stores immutable-version references, owner/session ids, chunk counts and staging markers. Message payload and local display stay in secure storage. This retry queue publishes the user-requested chat message and has no Memory destination." },
  { file: "src/lib/secureStore.ts", writes: ["setItemAsync(key, value, ACCESSIBILITY_OPTION)"], carries: "Secure storage holds account credentials, encryption keys and the user-requested outgoing message queue, including local display text needed for retries. The outbox is scoped by owner/session and cleared by cancellation or account erasure. This persistence does not create a Memory." },
  { file: "src/features/telegraph/translation/useThreadPreferences.ts", writes: ["AsyncStorage.setItem(scope.prefix + name, value ? '1' : '0')"], carries: "Direct and group threads save one boolean per account, thread and setting. The three choices are automatic translation, showing the original and hiding AI suggestions. The old unscoped keys are ignored." },
  { file: "src/features/telegraph/coordination/CoordinationPanel.tsx", writes: ["AsyncStorage.setItem(closeoutDismissKey(threadId, closeoutPlanId), '1')"], carries: "A '1' under a (thread id, plan id) key once the person dismisses the closeout card — a flag." },
  { file: "src/features/telegraph/sharedContext/railSeenStore.ts", writes: ["AsyncStorage.setItem(scope.key, serialized)"], carries: "serialized = { v: 1, items: snapshot }: shared-context item id → { status, startsAt } as last seen, so the rail can promote a CHANGE (census T132) — object status and time, never message content." },
  { file: "src/features/trips/planning/TripPlanSection.tsx", writes: ["AsyncStorage.setItem(`tripPlanMode:${tripId}`, m)"], carries: "The trip plan's view mode (a ViewMode string such as 'list' or 'map') keyed by trip id." },
];

// ── Wave 5 correction (2026-10-17): PREDICATE READS ──────────────────────────
//
// The fixpoint cannot tell "reaches a history read" from "carries what was
// read", and REVIEWED_CALL_TREE_NON_FLOWS answers that per CROSSING. This
// answers it once, at the read: a unit that reads conversation history ONLY to
// decide a yes/no about the viewer's access, and lets nothing out but that one
// bit, does not SEED the readers fixpoint.
//
// THE FALSE POSITIVE. 60d199e2d made GET /memories/:id offer image renditions
// (services/memory/memoryItemRenditions.ts). A rendition may only be offered
// where the ORIGINAL's rules admit the viewer, so the descriptor path
// re-authorizes through lib/mediaAccess.ts, whose `decide` reads `messages` in
// branch 3c — "is this storage key a message's media the viewer may see?" —
// and returns a boolean. The fixpoint then classed GET /memories/X as a
// conversation-history read, and every client unit that reads a Memory and
// adds to one became a "crossing" (census-telegraph W5.4). The
// re-authorization is privacy-correct and stays.
//
// WHAT A LISTED UNIT MUST KEEP TRUE — `predicateReadProblems`, every run:
//   1. it DECLARES `boolean` or `Promise<boolean>` (an inferred return type
//      is refused): one bit leaves, never a row;
//   2. every parameter is DECLARED a primitive or the database client — no
//      object it could fill with a row for its caller;
//   3. it writes no module-level state of its file (moduleStateBindings);
//   4. the history tables it reads are EXACTLY `reads`, and each such read
//      selects EXACTLY one of `selects` — metadata, so the bit is decided on
//      who/where/when and never on what was said; a new history read, a
//      widened select, or the last read gone is red until re-reviewed or
//      removed;
//   5. (the suite) un-reviewing it re-classes EXACTLY `declassifies` — the
//      GET endpoints whose only history read is this predicate. A new GET that
//      reaches history only through it is red until argued here; so is a SERVER crossing it clears (`clears`, exact).
// NOT EXEMPTED: the unit's OWN crossing check (a predicate unit that itself
// reaches a memory creation still crosses); a history read it reaches through
// another unit (that unit seeds as before, and the predicate unit is reached
// through it); every unit not on the list.
// NOT CLAIMED: content leaving by a thrown error or a log line. And, stated
// because this list makes it visible: message MEDIA (storage bytes) and text
// derived from it (captions) were never modelled as history. Five of the
// endpoints `decide` declassifies serve them for a key the CALLER names, and
// were classed as history reads only because their authorization runs
// through `decide`. That incidental coverage is KEPT as a tripwire: the suite
// lets the review clear only client crossings through `clientMayClear` (the
// endpoints that serve Memories), so a client unit crossing through a media
// or caption endpoint is still red.

export interface ReviewedPredicateRead {
  /** Repo-relative module (from artifacts/api-server). */
  readonly file: string;
  /** The unit's first line starts with this. */
  readonly unit: string;
  /** Exactly the conversation-history tables the unit reads, as the scan resolves them. */
  readonly reads: readonly string[];
  /** Exactly the `.select(…)` argument text of each history read in the unit. */
  readonly selects: readonly string[];
  /** Exactly the GET endpoints (server-analysis spelling) that are history reads only through this unit. */
  readonly declassifies: readonly string[]; /** The subset of `declassifies` that serves MEMORIES: the only endpoints through which the review may clear a client crossing (the rest stay a tripwire). */ readonly clientMayClear: readonly string[]; /** Exactly the SERVER crossings ("file :: unit head") that exist only through this unit, each a memory creation that reaches the predicate and nothing else of the read. */ readonly clears: readonly string[];
  readonly why: string;
  /** The suite whose assertions keep `why` true. */
  readonly pinnedBy: string;
}

export const REVIEWED_PREDICATE_READS: readonly ReviewedPredicateRead[] = [
  {
    file: "src/lib/mediaAccess.ts",
    unit: "async function decide(",
    reads: ["messages"],
    selects: ["thread_id, sender_id, created_at"],
    declassifies: ["/capture-stamps/X/X", "/places/X/living", "/post-references/X", "/posts/X/share-preview", "${base}/draft", "/me/saved-memories", "/media/captions/X", "/media/captions/X/draft", "/media/captions/source", "/media/file/X/X", "/memories", "/memories/X", "/users/X/memories"], clientMayClear: ["/capture-stamps/X/X", "/places/X/living", "/post-references/X", "/posts/X/share-preview", "/me/saved-memories", "/memories", "/memories/X", "/users/X/memories"], clears: ['src/routes/memories.ts :: router.post("/memories/:id/items", async (req, res) => {', 'src/routes/memories.ts :: router.post("/memories/:id/items/from-post", async (req, res) => {'],
    why:
      "authorizeMediaAccess's decision function. Branch 3c finds the live message whose media_url or media_thumbnail_url IS " +
      "the requested storage key, selecting only thread_id, sender_id and created_at, and uses them to require that the " +
      "sender owns the object, the viewer is a current member of that thread, and the message is inside the viewer's " +
      "§14.3 window. It returns Promise<boolean>; the row never leaves. The endpoints it reaches serve Memories with their " +
      "renditions (/memories/X, and the cover renditions of the three Memory lists), or the bytes / caption text of an object the CALLER names (/media/file, /media/captions, " +
      "the caption-translation draft) — none returns a messages row. The capture stamp, living-place projection, post-reference and share-preview endpoints recheck media access and serve only their requested source projection. Explicit post saves consume its canonical source id. The two POSTs it `clears` add a Memory item from the request's own mediaUrl / post and only ENQUEUE that photo's rendition ladder (enqueueMemoryItemRenditions), which uses createImageVariantsAccess's enabled() and row() and never its authorized(); the fixpoint is unit-granular, so the factory as a whole reaches this boolean.",
    pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts",
  },
];

/** The return types a predicate read may declare: one bit. */
export const PREDICATE_RETURN_TYPES: readonly string[] = ["boolean", "Promise<boolean>"];
/** The parameter types a predicate read may declare: values it cannot fill, and the database client. */
export const PREDICATE_PARAMETER_TYPE_RE = /^(?:string|number|boolean|SupabaseClient)$/;

/** Is this unit of `file` (repo-relative) a reviewed predicate read? */
export function isReviewedPredicateRead(file: string, unitCode: string, list: readonly ReviewedPredicateRead[] = REVIEWED_PREDICATE_READS): boolean {
  return list.some((r) => r.file === file && unitCode.trim().startsWith(r.unit));
}

/** Split `code` from `start` at top-level commas until the bracket that closes depth 0; returns the parts and the index of that closer. */
function topLevelParts(code: string, start: number): { parts: string[]; end: number } {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (let i = start; i < code.length; i++) {
    const ch = code[i]!;
    if (quote) { cur += ch; if (ch === quote && code[i - 1] !== "\\") quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "=" && code[i + 1] === ">") { cur += "=>"; i++; continue; }
    if ("([{<".includes(ch)) depth++;
    else if (")]}>".includes(ch)) {
      if (depth === 0) { parts.push(cur); return { parts, end: i }; }
      depth--;
    }
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  return { parts, end: code.length };
}

/**
 * A top-level `function` unit's DECLARED signature, as written: each
 * parameter's name and annotation (null when untyped) and the return
 * annotation (null when inferred). `null` when the unit is not a function.
 */
export function declaredSignature(unitCode: string): { name: string; params: Array<{ name: string; type: string | null }>; returns: string | null } | null {
  const code = unitCode.trim();
  const head = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>(]*>)?\s*\(/.exec(code);
  if (!head) return null;
  const { parts, end } = topLevelParts(code, head[0].length);
  const params = parts.map((p) => p.trim()).filter(Boolean).map((p) => {
    // name[?] [: type] [= default], split at the TOP-LEVEL `:` and `=` (not `=>`).
    let depth = 0, colon = -1, eq = -1;
    for (let i = 0; i < p.length; i++) {
      const ch = p[i]!;
      if (ch === "=" && p[i + 1] === ">") { i++; continue; }
      if ("([{<".includes(ch)) depth++;
      else if (")]}>".includes(ch)) depth--;
      else if (depth === 0 && ch === ":" && colon < 0 && eq < 0) colon = i;
      else if (depth === 0 && ch === "=" && eq < 0) eq = i;
    }
    const nameEnd = colon >= 0 ? colon : eq >= 0 ? eq : p.length;
    const name = p.slice(0, nameEnd).trim().replace(/\?$/, "");
    const type = colon >= 0 ? p.slice(colon + 1, eq >= 0 ? eq : p.length).replace(/\s+/g, " ").trim() : null;
    return { name, type };
  });
  const after = code.slice(end + 1);
  const ret = /^\s*:\s*/.exec(after);
  if (!ret) return { name: head[1]!, params, returns: null };
  let depth = 0;
  let i = ret[0].length;
  for (; i < after.length; i++) {
    const ch = after[i]!;
    if (ch === "=" && after[i + 1] === ">") { i++; continue; }
    if (ch === "{" && depth === 0) break;
    if ("([{<".includes(ch)) depth++;
    else if (")]}>".includes(ch)) depth--;
  }
  return { name: head[1]!, params, returns: after.slice(ret[0].length, i).replace(/\s+/g, " ").trim() };
}

/** The `.select(…)` argument text of every history-table read in `unitCode` (table named by a literal or a constant). */
export function historySelects(unitCode: string, consts: ReadonlyMap<string, string>): string[] {
  const history = new Set<string>(CONVERSATION_HISTORY_TABLES);
  const out: string[] = [];
  for (const s of fromSites(unitCode, consts)) {
    if (s.table === null || !history.has(s.table)) continue;
    const sel = /\.select\(\s*(["'`])([^"'`]*)\1/.exec(statementAfter(unitCode, s.end));
    out.push(sel ? sel[2]!.replace(/\s+/g, " ").trim() : "<no select>");
  }
  return out;
}

/**
 * Checks 1–4 of a predicate-read entry against its file. `fileUnits` are the
 * file's comment-stripped units; `unitReads` the history tables the analysis
 * resolves for the unit (its fixpoint seed). Empty = the entry holds.
 */
export function predicateReadProblems(entry: ReviewedPredicateRead, fileUnits: readonly CodeUnit[], unitReads: readonly string[], consts: ReadonlyMap<string, string> = new Map()): string[] {
  const hits = fileUnits.filter((u) => u.code.trim().startsWith(entry.unit));
  if (hits.length !== 1) return [`${hits.length} units start with ${JSON.stringify(entry.unit)} (want exactly one)`];
  const u = hits[0]!;
  const out: string[] = [];
  const sig = declaredSignature(u.code);
  if (!sig) out.push("not a function declaration — its signature cannot be read");
  else {
    if (!PREDICATE_RETURN_TYPES.includes(sig.returns ?? "")) out.push(`declares return type ${sig.returns ?? "(none: inferred)"}; a predicate read declares boolean or Promise<boolean>`);
    for (const p of sig.params) if (!PREDICATE_PARAMETER_TYPE_RE.test(p.type ?? "")) out.push(`parameter ${p.name}: ${p.type ?? "(untyped)"} is not a primitive or the database client — it could carry a row out`);
  }
  if (unitWritesState(u, moduleStateBindings(fileUnits))) out.push("writes module-level state another unit can read");
  const want = [...new Set(entry.reads)].sort();
  const got = [...new Set(unitReads)].sort();
  if (got.length === 0) out.push("no longer reads conversation history — remove the entry");
  else if (got.join(",") !== want.join(",")) out.push(`reads ${got.join(",")}, reviewed for ${want.join(",")} — re-review`);
  const sels = [...new Set(historySelects(u.code, consts))].sort();
  if (sels.join("|") !== [...new Set(entry.selects)].sort().join("|")) out.push(`selects ${JSON.stringify(sels)}, reviewed for ${JSON.stringify(entry.selects)} — re-review`);
  return out;
}
