/**
 * census-telegraph T366 — "No automatic Memory creation from private conversation
 * history" (§29), and §10.2's "Telegraph never automatically converts whole
 * conversations into Memories."
 *
 * The row was an UNGUARDED ABSENCE: no automatic path existed and nothing would
 * have refused one. The guarded version, on the precedent of T19
 * (`CANONICAL_MUTUALITY_SOURCES`): three closed lists in
 * `domain/telegraph/policies/conversationMemoryBoundary.ts`, enforced here over
 * every non-test server module and every SQL migration.
 *
 * WHAT IS EXERCISED
 *   1. The detector itself, on synthetic sources — so a guard that could never
 *      fire cannot pass for one.
 *   2. The whole server tree: no top-level unit reads conversation history AND
 *      reaches a memory creation, except the closed list's one explicit path.
 *   3. The closed list is not stale: its one path really does both, and its
 *      named suite exists.
 *   4. Every SQL migration and the baseline: none inserts into a memory table
 *      in the same file that reads a conversation-history table.
 *
 * SHOWN RED (mutation proof, recorded in the T2 lane report): a `.from("messages")`
 * read added inside `routes/memories.ts`'s create handler turns test 2 red,
 * naming that unit; removed, green.
 *
 * Run: node --import tsx/esm --test src/test/telegraphConversationMemoryBoundary.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONVERSATION_HISTORY_TABLES,
  EXPLICIT_CONVERSATION_MEMORY_PATHS,
  MEMORY_CREATION_TABLES,
  REVIEWED_CALL_TREE_NON_FLOWS,
  codeUnits,
  conversationReadsIn,
  conversationReadsResolved,
  crossingsInFile,
  importedNames,
  memoryCreationsIn,
  memoryCreationsResolved,
  reachingNamesThrough,
  crossingsThrough,
  moduleLinks,
  withoutModuleStatements,
  tableParameterUses,
  callArguments,
  historyTriggerFunctions,
  sqlFunctionBodies,
  sqlInsertsMemory,
  sqlCrossesBoundary,
  stringConstsIn,
  stripComments, objectConstsIn, importedConsts, jsxReferences, references, REVIEWED_CLIENT_JSX_NON_FLOWS, jsxPassesData, dynamicImportLocal, fromSites, // §64
  REVIEWED_OPAQUE_READ_HELPERS, REVIEWED_CLIENT_SHARED_STORES, CLIENT_SHARED_STORE_RE, REVIEWED_PREDICATE_READS, isReviewedPredicateRead, predicateReadProblems, declaredSignature, historySelects, // §66; wave 5: predicate reads
  type CodeUnit, type ReviewedPredicateRead,
} from "../domain/telegraph/policies/conversationMemoryBoundary.js";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = join(PKG, "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (p === join(SRC, "test")) continue;
      walk(p, out);
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

const files = walk(SRC);
const codeOf = new Map<string, string>(files.map((f) => [f, stripComments(readFileSync(f, "utf8"))]));

/** Files that create memory rows anywhere (file level — the conservative side for imports). */
const creatorFiles = new Set(files.filter((f) => memoryCreationsIn(codeOf.get(f)!).length > 0));

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(from), spec).replace(/\.js$/, "");
  for (const cand of [`${base}.ts`, join(base, "index.ts")]) if (existsSync(cand)) return cand;
  return null;
}

function crossingsFor(file: string) {
  const code = codeOf.get(file)!;
  const importedCreators = new Set<string>();
  for (const imp of importedNames(code)) {
    const target = resolveImport(file, imp.spec);
    if (target && creatorFiles.has(target)) for (const n of imp.names) importedCreators.add(n);
  }
  return crossingsInFile(code, importedCreators);
}

const allowed = new Set(EXPLICIT_CONVERSATION_MEMORY_PATHS.map((p) => join(PKG, p.file)));

describe("T366 — the detector can fire (synthetic sources)", () => {
  it("a handler that reads messages and inserts a memory is a crossing", () => {
    const src = [
      'router.post("/x", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body").eq("thread_id", t);',
      '  await sc.from("memories").insert({ caption: data[0].body });',
      "});",
    ].join("\n");
    const c = crossingsInFile(stripComments(src), new Set());
    assert.equal(c.length, 1);
    assert.deepEqual(c[0]!.reads, ["messages"]);
    assert.deepEqual(c[0]!.creates, ["memories"]);
  });

  it("…including through a same-file helper and through an imported creator", () => {
    const viaHelper = [
      "async function remember(sc, body) {",
      '  await sc.from("memory_items").upsert({ body });',
      "}",
      'router.post("/y", async (req, res) => {',
      '  const { data } = await sc.from("saved_messages").select("*");',
      "  await remember(sc, data);",
      "});",
    ].join("\n");
    assert.equal(crossingsInFile(stripComments(viaHelper), new Set()).length, 1);

    const viaImport = [
      'router.post("/z", async (req, res) => {',
      '  const { data } = await sc.from("message_translations").select("*");',
      "  await createMemoryFromText(sc, data);",
      "});",
    ].join("\n");
    const c = crossingsInFile(stripComments(viaImport), new Set(["createMemoryFromText"]));
    assert.deepEqual(c[0]!.creates, ["call:createMemoryFromText"]);
  });

  it("a memory-creating RPC counts; erasure and retrieval RPCs do not", () => {
    assert.deepEqual(memoryCreationsIn('await sc.rpc("memory_kernel_execute", { p });'), ["rpc:memory_kernel_execute"]);
    assert.deepEqual(memoryCreationsIn('await sc.rpc("erase_memory_for_user", { p });'), []);
    assert.deepEqual(memoryCreationsIn('await sc.rpc("memory_retrieve", { p });'), []);
  });

  it("a read of a memory table, or an update/delete, is not creation", () => {
    assert.deepEqual(memoryCreationsIn('await sc.from("memories").select("id").eq("id", x);'), []);
    assert.deepEqual(memoryCreationsIn('await sc.from("memories").update({ state: "x" }).eq("id", x);'), []);
    assert.deepEqual(memoryCreationsIn('await sc.from("memories").delete().eq("user_id", u);'), []);
  });

  it("two units of one file that never meet are NOT a crossing (the routes/events.ts shape)", () => {
    const src = [
      'router.post("/events/:id/memory", async (req, res) => {',
      '  const { data: ev } = await sc.from("events").select("*");',
      '  await sc.from("passport_memories").insert({ title: ev.title });',
      "});",
      'router.post("/events/:id/chat", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("id");',
      "});",
    ].join("\n");
    assert.equal(codeUnits(stripComments(src)).length, 2);
    assert.deepEqual(crossingsInFile(stripComments(src), new Set()), []);
  });

  it("an explanation in a comment is not an offence", () => {
    const src = '// we never do sc.from("messages") then sc.from("memories").insert(...)\nconst x = 1;';
    assert.deepEqual(conversationReadsIn(stripComments(src)), []);
    assert.deepEqual(memoryCreationsIn(stripComments(src)), []);
  });

  it("a SQL file that inserts a memory and selects messages crosses; either alone does not", () => {
    assert.equal(sqlCrossesBoundary("INSERT INTO public.memories (x) SELECT body FROM public.messages;"), true);
    assert.equal(sqlCrossesBoundary("INSERT INTO public.memories (x) VALUES (1);"), false);
    assert.equal(sqlCrossesBoundary("SELECT 1 FROM messages;"), false);
    assert.equal(sqlCrossesBoundary("-- INSERT INTO memories ... FROM messages\nSELECT 1;"), false);
  });
});

describe("T366 — the server tree holds the boundary", () => {
  it("the scan is not vacuous: it sees conversation readers and memory creators", () => {
    const readers = files.filter((f) => conversationReadsIn(codeOf.get(f)!).length > 0);
    assert.ok(files.length > 500, `walked ${files.length} files`);
    assert.ok(readers.length >= 10, `only ${readers.length} conversation readers seen`);
    assert.ok(creatorFiles.size >= 3, `only ${creatorFiles.size} memory creators seen`);
  });

  it("no unit outside the closed list reads conversation history and creates a memory", () => {
    const violations: string[] = [];
    for (const f of files) {
      if (allowed.has(f)) continue;
      for (const c of crossingsFor(f)) {
        violations.push(`${relative(PKG, f)} :: ${c.unit} — reads ${c.reads.join(",")} → creates ${c.creates.join(",")}`);
      }
    }
    assert.deepEqual(
      violations,
      [],
      "§29: no automatic Memory creation from private conversation history. A new " +
        "conversation→Memory path must be an EXPLICIT, per-item user action and be added to " +
        "EXPLICIT_CONVERSATION_MEMORY_PATHS with its rule and the suite that proves it.",
    );
  });

  it("the closed list is exactly one path, and it is live — it really does both", () => {
    assert.equal(EXPLICIT_CONVERSATION_MEMORY_PATHS.length, 1);
    for (const p of EXPLICIT_CONVERSATION_MEMORY_PATHS) {
      const abs = join(PKG, p.file);
      assert.ok(existsSync(abs), `${p.file} is listed and does not exist`);
      assert.ok(crossingsFor(abs).length > 0, `${p.file} is listed but no longer crosses — remove the entry`);
      assert.ok(existsSync(join(PKG, p.provedBy)), `${p.provedBy} is named as the proof and does not exist`);
      assert.ok(p.rule.length > 80, "a listed path carries the rule that makes it explicit");
    }
  });

  it("the explicit path takes ONE message and writes a private draft, as literals", () => {
    const route = readFileSync(join(PKG, "src/routes/telegraphMemory.ts"), "utf8");
    assert.match(route, /messageId: z\.string\(\)/);
    for (const forbidden of ["threadId", "messageIds", "conversationId", "all"]) {
      assert.ok(route.includes(`"${forbidden}"`), `the route no longer refuses ${forbidden} by name`);
    }
    const notes = readFileSync(join(PKG, "src/services/telegraph/memoryNotes.ts"), "utf8");
    assert.match(notes, /state: "draft"/);
    assert.match(notes, /visibility: "only_me"/);
  });
});

describe("T366 — no migration crosses the boundary in SQL", () => {
  it("no migration (or the baseline) inserts a memory row in a file that reads conversation history", () => {
    const sqlFiles = [
      ...readdirSync(join(SRC, "migrations")).filter((n) => n.endsWith(".sql")).map((n) => join(SRC, "migrations", n)),
      join(PKG, "baseline/20260819_baseline_structure.sql"),
    ];
    assert.ok(sqlFiles.length > 100);
    const crossing = sqlFiles.filter((f) => sqlCrossesBoundary(readFileSync(f, "utf8"))).map((f) => relative(PKG, f));
    assert.deepEqual(crossing, []);
  });

  it("the vocabularies are the ones the schema defines", () => {
    const schema = [
      readFileSync(join(PKG, "baseline/20260819_baseline_structure.sql"), "utf8"),
      ...readdirSync(join(SRC, "migrations")).filter((n) => n.endsWith(".sql"))
        .map((n) => readFileSync(join(SRC, "migrations", n), "utf8")),
    ].join("\n");
    for (const t of [...MEMORY_CREATION_TABLES, ...CONVERSATION_HISTORY_TABLES]) {
      assert.match(schema, new RegExp(`CREATE TABLE (IF NOT EXISTS )?(public\\.)?${t}\\b`), `${t} is not a table any migration defines`);
    }
  });

  it("every memory event log a migration appends to is on the closed list — both logs, kept distinct", () => {
    // Verification of a58aa01d3f / check:memory-table-ownership (census-telegraph §45f). The
    // projection family's log and the §17 command kernel's log are two different tables
    // (lib/memoryTableOwnership.ts), and migrations append to each: projector triggers to the
    // first, memory_kernel_execute to the second. A conversation must create rows in NEITHER,
    // so both are on MEMORY_CREATION_TABLES; dropping either would let a trigger or migration
    // that reads history and appends there pass the SQL check above. Names are found, not typed.
    const appended = new Set<string>();
    for (const n of readdirSync(join(SRC, "migrations")).filter((x) => x.endsWith(".sql"))) {
      const sql = readFileSync(join(SRC, "migrations", n), "utf8").replace(/--.*$/gm, "");
      for (const m of sql.matchAll(/INSERT\s+INTO\s+(?:public\.)?"?(memory_[a-z_]*events)"?\b/gi)) appended.add(m[1]!.toLowerCase());
    }
    assert.equal(appended.size, 2, `expected the two memory event logs, found: ${[...appended].join(", ")}`);
    const listed = new Set<string>(MEMORY_CREATION_TABLES);
    assert.deepEqual([...appended].filter((t) => !listed.has(t)).sort(), [], "a memory event log is missing from MEMORY_CREATION_TABLES");
    for (const t of appended) {
      assert.equal(sqlCrossesBoundary(`INSERT INTO public.${t} (x) SELECT body FROM public.messages;`), true, `${t}: the SQL check does not fire`);
    }
  });
});


/* ══════════════════════════════════════════════════════════════════════════
 * HARDENING (lane T, mission 4, 2026-10-07). census-telegraph §45c moved T366
 * back to W as "a tripwire with stated holes": a dynamic `.rpc(fn)` (the memory
 * kernel's own call), a table name held in a constant, the mobile app unscanned
 * — and the header's own "two levels of indirection". Each hole is shown closed
 * on a synthetic source FIRST, then the trees are judged with the closed holes.
 * ════════════════════════════════════════════════════════════════════════ */

interface Analysis {
  readonly files: string[];
  readonly units: Map<string, CodeUnit[]>;
  readonly code: Map<string, string>;
  readonly readers: Map<string, Set<string>>;
  readonly creators: Map<string, Set<string>>;
  /** §66: each file's resolved imports. */
  readonly linksOf: (file: string) => ReturnType<typeof moduleLinks>;
  /** §66: the comment-stripped source WITH its module statements. */
  sourceOf(file: string): string;
  /** §66: the unit reads conversation history, directly or through a reader name. */
  isReaderUnit(file: string, unit: CodeUnit): boolean;
  /** Local names in `file` (its own and imported, aliases and namespaces applied) that reach a read / a creation. */
  namesFor(file: string): { readers: Set<string>; creators: Set<string>; opaque: Set<string> };
  crossings(file: string): ReturnType<typeof crossingsThrough>; /** wave 5: the history reads a unit seeds the readers fixpoint with (before the predicate exemption). */ knownReadsOf(file: string, unit: CodeUnit): string[];
}

type Seed = (file: string, unitCode: string, consts: ReadonlyMap<string, string>, fileCode: string) => string[];

/**
 * The analysis, round 2 (verification F3): static AND dynamic imports with
 * aliases, namespaces, re-exports and `export *` (moduleLinks); a value counts
 * as a reference, not only a call (references); a table named by a parameter is
 * resolved at every call site, for reads and for writes (tableParameterUses);
 * an unresolvable `.from(expr)` counts as a possible read IN ITS OWN UNIT
 * (`unknownReads`) — it is not a fixpoint seed, or every generic helper would
 * become a reader of everything.
 */
function analyse(
  sources: Map<string, string>,
  resolveFrom: (from: string, spec: string) => string | null,
  seedReads: Seed,
  seedCreates: Seed,
  unknownReads: Seed = () => [],
  jsx = false,
  opaqueReads: Seed | null = null, notASeed: (file: string, unitCode: string) => boolean = () => false, // wave 5: a REVIEWED_PREDICATE_READS unit does not seed the readers fixpoint
): Analysis {
  const files = [...sources.keys()];
  const code = new Map(files.map((f) => [f, withoutModuleStatements(sources.get(f)!)]));
  const consts = new Map(files.map((f) => [f, stringConstsIn(code.get(f)!)]));
  const units = new Map(files.map((f) => [f, codeUnits(code.get(f)!)]));
  const links = new Map(files.map((f) => [f, moduleLinks(sources.get(f)!, (spec) => resolveFrom(f, spec))]));
  // §64 (b): object-literal constants (`TABLES.history`) and constants an import brings in, under their local names.
  for (const f of files) for (const [k, v] of objectConstsIn(code.get(f)!)) consts.get(f)!.set(k, v);
  for (let round = 0; round < 3; round++) {
    for (const f of files) for (const [k, v] of importedConsts(links.get(f)!.imports, (t) => consts.get(t))) if (!consts.get(f)!.has(k)) consts.get(f)!.set(k, v);
  }
  const params = new Map(files.map((f) => [f, tableParameterUses(units.get(f)!)]));
  const unitOf = new Map(files.map((f) => [f, new Map(units.get(f)!.map((u) => [u.code, u]))]));
  // A function that passes one of ITS parameters on, in the table position, to a
  // table-parameter function is one too — followed to a fixpoint, across imports.
  for (let round = 0, grew = true; grew && round < 8; round++) {
    grew = false;
    for (const f of files) {
      const visible = new Map(params.get(f)!);
      for (const imp of links.get(f)!.imports) {
        const theirs = imp.target ? params.get(imp.target) : undefined;
        if (theirs) for (const b of imp.bindings) { const use = theirs.get(b.exported); if (use) visible.set(b.local, use); }
      }
      for (const u of units.get(f)!) {
        const head = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(u.code.trim())
          ?? /^(?:export\s+)?(?:const|let)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]*)?=>/.exec(u.code.trim());
        if (!head || params.get(f)!.has(head[1]!)) continue;
        const ps = head[2]!.split(",").map((x) => x.trim().replace(/[:=?][\s\S]*$/, "").trim());
        for (const [local, use] of visible) {
          if (local === head[1]) continue;
          for (const args of callArguments(u.code, local)) {
            const i = ps.indexOf((args[use.index] ?? "").trim());
            if (i >= 0) { params.get(f)!.set(head[1]!, { index: i, reads: use.reads, writes: use.writes }); grew = true; break; }
          }
          if (params.get(f)!.has(head[1]!)) break;
        }
      }
    }
  }
  const history = new Set<string>(CONVERSATION_HISTORY_TABLES);
  const memory = new Set<string>(MEMORY_CREATION_TABLES);

  const visibleParams = new Map<string, Map<string, { index: number; reads: boolean; writes: boolean }>>();
  const paramFnsIn = (f: string) => {
    let m = visibleParams.get(f);
    if (m) return m;
    m = new Map(params.get(f)!);
    for (const imp of links.get(f)!.imports) {
      const theirs = imp.target ? params.get(imp.target) : undefined;
      if (!theirs) continue;
      for (const b of imp.bindings) { const use = theirs.get(b.exported); if (use) m.set(b.local, use); }
    }
    visibleParams.set(f, m);
    return m;
  };
  const resolveArg = (f: string, a: string | undefined): string | null => {
    if (a === undefined) return null;
    const lit = /^(["'`])([A-Za-z0-9_]+)\1$/.exec(a.trim());
    return lit ? lit[2]! : (consts.get(f)!.get(a.trim()) ?? null);
  };
  const ownParams = (f: string, u: CodeUnit): Set<string> => {
    const out = new Set<string>();
    for (const d of u.declares) {
      const use = params.get(f)!.get(d);
      const head = use ? /\(([^)]*)\)/.exec(u.code) : null;
      if (use && head) out.add(head[1]!.split(",").map((x) => x.trim().replace(/[:=?][\s\S]*$/, "").trim())[use.index]!);
    }
    return out;
  };
  const argUses = (f: string, u: CodeUnit, want: "reads" | "writes", tables: Set<string>) => {
    const known: string[] = [];
    const unknown: string[] = [];
    for (const [local, use] of paramFnsIn(f)) {
      if (!use[want] || u.declares.includes(local)) continue;
      for (const args of callArguments(u.code, local)) {
        const t = resolveArg(f, args[use.index]);
        if (t === null) unknown.push(`?arg:${local}`);
        else if (tables.has(t)) known.push(`arg:${local}:${t}`);
      }
    }
    return { known, unknown };
  };
  const knownReads = (f: string, u: CodeUnit) => [...seedReads(f, u.code, consts.get(f)!, code.get(f)!), ...argUses(f, u, "reads", history).known];
  const allReads = (f: string, u: CodeUnit) => {
    const own = ownParams(f, u);
    return [
      ...knownReads(f, u),
      ...unknownReads(f, u.code, consts.get(f)!, code.get(f)!).filter((x) => !own.has(x.replace(/^\?/, ""))),
      ...argUses(f, u, "reads", history).unknown,
    ];
  };
  const creates = (f: string, u: CodeUnit) => [...seedCreates(f, u.code, consts.get(f)!, code.get(f)!), ...argUses(f, u, "writes", memory).known];

  const readers = reachingNamesThrough(units, (f) => links.get(f)!, (f, c) => !notASeed(f, c) && knownReads(f, unitOf.get(f)!.get(c)!).length > 0); // wave 5: crossings() still judges the predicate unit by its own reads
  // §66: an unresolvable `.from(expr)` that is not the unit's own table parameter
  // (that one is resolved at the call sites) SEEDS a second fixpoint — the
  // "opaque readers" — so a caller of such a helper counts as a POSSIBLE history
  // reader. Reviewed generic helpers (REVIEWED_OPAQUE_READ_HELPERS) do not seed.
  const opaqueSeeded = (f: string, u: CodeUnit) => {
    if (!opaqueReads) return false;
    const own = ownParams(f, u);
    return opaqueReads(f, u.code, consts.get(f)!, code.get(f)!).some((x) => !own.has(x.replace(/^\?/, "")));
  };
  const opaque = opaqueReads ? reachingNamesThrough(units, (f) => links.get(f)!, (f, c) => opaqueSeeded(f, unitOf.get(f)!.get(c)!)) : null;
  const creators = reachingNamesThrough(units, (f) => links.get(f)!, (f, c) => creates(f, unitOf.get(f)!.get(c)!).length > 0, jsx ? jsxReferences : references);
  const namesFor = (f: string) => {
    const pick = (reach: Map<string, Set<string>>) => {
      const s = new Set(reach.get(f)!);
      for (const imp of links.get(f)!.imports) {
        const theirs = imp.target ? reach.get(imp.target) : undefined;
        if (!theirs || theirs.size === 0) continue;
        for (const b of imp.bindings) if (theirs.has(b.exported)) s.add(b.local);
        if (imp.namespace) s.add(imp.namespace);
      }
      return s;
    };
    return { readers: pick(readers), creators: pick(creators), opaque: opaque ? pick(opaque) : new Set<string>() };
  };
  // §67 (V-T3 F2): on the client, a component a reader HANDS DATA to through JSX
  // (`<RecapPanel messages={messages} />`) holds history too — it is a reader for
  // the store-taint check, followed to a fixpoint down the render tree and across imports.
  const baseReader = (f: string, u: CodeUnit) => allReads(f, u).length > 0 || [...namesFor(f).readers].some((x) => !u.declares.includes(x) && references(u.code, x));
  const fed = new Map(files.map((f) => [f, new Set<string>()]));
  const isFed = (f: string, u: CodeUnit) => u.declares.some((d) => fed.get(f)!.has(d)) || (fed.get(f)!.has("default") && /^export\s+default\s/.test(u.code.trim()));
  if (jsx) {
    for (let round = 0, grew = true; grew && round < 12; round++) {
      grew = false;
      for (const f of files) for (const u of units.get(f)!) {
        if (!baseReader(f, u) && !isFed(f, u)) continue;
        for (const v of units.get(f)!) for (const d of v.declares) if (v !== u && !fed.get(f)!.has(d) && jsxPassesData(u.code, d)) { fed.get(f)!.add(d); grew = true; }
        for (const imp of links.get(f)!.imports) {
          if (!imp.target || !fed.has(imp.target)) continue;
          for (const b of imp.bindings) if (!fed.get(imp.target)!.has(b.exported) && jsxPassesData(u.code, b.local)) { fed.get(imp.target)!.add(b.exported); grew = true; }
        }
      }
    }
  }
  return {
    files, units, code, readers, creators, namesFor, knownReadsOf: (f, u) => knownReads(f, u),
    linksOf: (f) => links.get(f)!,
    sourceOf: (f) => sources.get(f)!,
    isReaderUnit: (f, u) => baseReader(f, u) || isFed(f, u),
    crossings: (f) => {
      const n = namesFor(f);
      const opaqueCalls = (u: CodeUnit) => [...n.opaque].filter((x) => !u.declares.includes(x) && references(u.code, x)).map((x) => `?call:${x}`);
      return crossingsThrough(units.get(f)!, (c) => { const u = unitOf.get(f)!.get(c)!; return [...allReads(f, u), ...opaqueCalls(u)]; }, (c) => creates(f, unitOf.get(f)!.get(c)!), n.readers, n.creators, jsx ? jsxReferences : references);
    },
  };
}

// The server analysis. Known reads: history tables by literal or constant. Unknown
// reads (direct, own unit): an unresolvable `.from(expr)`. Creations: memory tables
// by literal or constant, and an unresolvable RPC (fail closed).
const serverReads: Seed = (_f, u, consts) => conversationReadsResolved(u, consts).filter((x) => !x.startsWith("?"));
const serverUnknownReads: Seed = (_f, u, consts) => conversationReadsResolved(u, consts).filter((x) => x.startsWith("?"));
const serverCreates: Seed = (_f, u, consts, fileCode) =>
  memoryCreationsResolved(u, consts, fileCode).filter((x) => !x.startsWith("?") || x.startsWith("rpc:?"));

// §66: the opaque-reader seed — an unresolvable DATABASE `.from(expr)` (a storage
// bucket, `.storage.from(…)`, is not a table), outside the reviewed generic helpers.
const opaqueReadsExcept = (reviewedList: readonly { file: string; unit: string }[]): Seed => {
  const reviewedAbs = reviewedList.map((r) => ({ abs: join(PKG, r.file), unit: r.unit }));
  return (f, u, consts) => {
    if (reviewedAbs.some((r) => r.abs === f && u.trim().startsWith(r.unit))) return [];
    return conversationReadsResolved(u.replace(/\.storage\s*\??\.\s*from(?=\s*(?:<[^()]*?>)?\s*\()/g, ".storage.bucket"), consts).filter((x) => x.startsWith("?"));
  };
};
const serverOpaqueReads = opaqueReadsExcept(REVIEWED_OPAQUE_READ_HELPERS);

function serverAnalysis(extra: Map<string, string> = new Map(), opaqueSeed: Seed = serverOpaqueReads, predicates: readonly ReviewedPredicateRead[] = REVIEWED_PREDICATE_READS): Analysis {
  const sources = new Map<string, string>([...codeOf, ...extra]);
  return analyse(sources, (from, spec) => {
    if (!spec.startsWith(".")) return null;
    const base = resolve(dirname(from), spec).replace(/\.js$/, "");
    for (const cand of [`${base}.ts`, join(base, "index.ts")]) if (sources.has(cand)) return cand;
    return null;
  }, serverReads, serverCreates, serverUnknownReads, false, opaqueSeed, (f, c) => isReviewedPredicateRead(relative(PKG, f), c, predicates));
}

const server = serverAnalysis();
const reviewed = new Map(REVIEWED_CALL_TREE_NON_FLOWS.map((r) => [join(PKG, r.file), r]));

describe("T366 hardening — each hole §45c named, shown closed on a synthetic source", () => {
  it("hole 1: `sc.rpc(fn)` with fn a constant expression is the memory kernel — a creation", () => {
    const src = [
      'const MEMORY_KERNEL_FN = "memory_kernel_execute";',
      'const HIGHLIGHT_KERNEL_FN = "highlight_kernel_execute";',
      "export async function executeMemoryCommand(sc, cmd, highlight) {",
      "  const fn = highlight ? HIGHLIGHT_KERNEL_FN : MEMORY_KERNEL_FN;",
      "  return sc.rpc(fn, { p_command: cmd });",
      "}",
    ].join("\n");
    assert.deepEqual(memoryCreationsIn(src), [], "the OLD detector misses it — the hole as §45c measured it");
    assert.deepEqual(memoryCreationsResolved(src, stringConstsIn(src)), ["rpc:memory_kernel_execute"]);
  });

  it("hole 1, cont.: an RPC wrapper's name comes from its same-file call sites; an unresolvable one fails closed", () => {
    const wrapped = [
      "async function callRpc(sc, fn, args) { return sc.rpc(fn, args); }",
      'export async function grant(sc) { return callRpc(sc, "intel_consent_grant", {}); }',
    ].join("\n");
    assert.deepEqual(memoryCreationsResolved(wrapped, stringConstsIn(wrapped)), [], "a wrapper whose every caller names a non-memory RPC is not a creation");
    const viaKernel = wrapped + '\nexport async function sneak(sc) { return callRpc(sc, "memory_kernel_execute", {}); }';
    assert.deepEqual(memoryCreationsResolved(viaKernel, stringConstsIn(viaKernel)), ["rpc:memory_kernel_execute"]);
    const opaque = 'export async function anyRpc(sc, fn) { return sc.rpc(fn, {}); }';
    assert.deepEqual(memoryCreationsResolved(opaque, stringConstsIn(opaque)), ["rpc:?fn"], "an exported wrapper cannot be resolved and must count");
  });

  it("hole 2: `const HISTORY = \"messages\"; sc.from(HISTORY)` is a conversation read", () => {
    const src = [
      'const HISTORY = "messages";',
      'router.post("/x", async (req, res) => {',
      "  const { data } = await sc.from(HISTORY).select(\"body\");",
      '  await sc.from("memories").insert({ caption: data[0].body });',
      "});",
    ].join("\n");
    assert.deepEqual(crossingsInFile(stripComments(src), new Set()), [], "the OLD detector misses it — the hole as §45c measured it");
    const a = analyse(new Map([["/syn/h2.ts", src]]), () => null,
      (f, u) => conversationReadsResolved(u, stringConstsIn(src)).filter((x) => !x.startsWith("?")),
      (f, u) => memoryCreationsResolved(u, stringConstsIn(src), src));
    assert.equal(a.crossings("/syn/h2.ts").length, 1);
  });

  it("a WRITE into a thread is not a read of what people said", () => {
    assert.deepEqual(conversationReadsResolved('await sc.from("messages").insert({ body: card });', new Map()), []);
    assert.deepEqual(conversationReadsResolved('await sc.from("messages").select("id").eq("thread_id", t);', new Map()), ["messages"]);
  });

  it("hole 4: a read and a creation three files apart are followed (route → helper → kernel)", () => {
    const route = [
      'import { remember } from "./helper.js";',
      'router.post("/r", async (req, res) => {',
      '  const { data } = await sc.from("message_translations").select("translated_body");',
      "  await remember(sc, data);",
      "});",
    ].join("\n");
    const helper = 'import { executeMemoryCommand } from "./kernel.js";\nexport async function remember(sc, d) { return executeMemoryCommand(sc, d, false); }';
    const kernel = 'const K = "memory_kernel_execute";\nexport async function executeMemoryCommand(sc, c, h) { const fn = h ? "x" : K; return sc.rpc(fn, c); }';
    const sources = new Map([["/syn/route.ts", route], ["/syn/helper.ts", helper], ["/syn/kernel.ts", kernel]]);
    const resolveSyn = (_from: string, spec: string) => (spec === "./helper.js" ? "/syn/helper.ts" : spec === "./kernel.js" ? "/syn/kernel.ts" : null);
    const R = (f: string, u: string) => conversationReadsResolved(u, stringConstsIn(sources.get(f)!)).filter((x) => !x.startsWith("?"));
    const C = (f: string, u: string) => memoryCreationsResolved(u, stringConstsIn(sources.get(f)!), sources.get(f)!).filter((x) => !x.startsWith("?") || x.startsWith("rpc:?"));
    const c = analyse(sources, resolveSyn, R, C).crossings("/syn/route.ts");
    assert.equal(c.length, 1, "two levels of indirection are not followed");
    assert.deepEqual(c[0]!.creates, ["call:remember"]);
    // CONTROL: cut the helper's call and nothing crosses.
    const cut = new Map(sources).set("/syn/helper.ts", "export async function remember(sc, d) { return d; }");
    assert.equal(analyse(cut, resolveSyn, R, C).crossings("/syn/route.ts").length, 0);
  });

  it("the verifier's own counterexample, on the REAL tree: a handler that reads `messages` and calls executeMemoryCommand is caught", () => {
    const synthetic = join(SRC, "routes/__t366_synthetic.ts");
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      'router.post("/auto-memory", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body").eq("thread_id", req.params.id);',
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    const c = serverAnalysis(new Map([[synthetic, stripComments(src)]])).crossings(synthetic);
    assert.equal(c.length, 1, "executeMemoryCommand is not seen as a memory creation");
    assert.ok(c[0]!.creates.includes("call:executeMemoryCommand"));
  });
});

describe("T366 hardening, round 2 — the verifier's five survivors (verification of 54ddc1de4, F3), each caught on the REAL tree", () => {
  const route = (name: string) => join(SRC, `routes/__t366_probe_${name}.ts`);
  const caught = (name: string, src: string, extra: Array<[string, string]> = []) => {
    const file = route(name);
    const a = serverAnalysis(new Map<string, string>([[file, stripComments(src)], ...extra.map(([f, c]) => [f, stripComments(c)] as [string, string])]));
    return a.crossings(file);
  };

  it("A: a helper that reads a table named by its PARAMETER, called with \"messages\" — the call site is the read", () => {
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      "async function readHistory(sc, table) { return sc.from(table).select(\"body\"); }",
      'router.post("/a", async (req, res) => {',
      '  const { data } = await readHistory(sc, "messages");',
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    const c = caught("a", src);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.reads.includes("arg:readHistory:messages"), JSON.stringify(c));
  });

  it("A, two levels: a helper that passes its table parameter on to another is followed too", () => {
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      "async function readRows(sc, table) { return sc.from(table).select(\"body\"); }",
      "async function readThread(sc, which) { return readRows(sc, which); }",
      'router.post("/a1", async (req, res) => {',
      '  const { data } = await readThread(sc, "message_translations");',
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    const c = caught("a1", src);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.reads.includes("arg:readThread:message_translations"), JSON.stringify(c));
  });

  it("A, unresolvable: the same helper called with a table the file cannot name counts as a POSSIBLE read in that unit", () => {
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      "async function readAny(sc, table) { return sc.from(table).select(\"*\"); }",
      'router.post("/a2", async (req, res) => {',
      "  const { data } = await readAny(sc, req.body.table);",
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    assert.equal(caught("a2", src).length, 1);
  });

  it("A, direct: an unresolvable `.from(expr)` in the unit that creates a memory counts (the policy's own words)", () => {
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      'router.post("/a3", async (req, res) => {',
      "  const { data } = await sc.from(req.query.t).select(\"*\");",
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    assert.equal(caught("a3", src).length, 1);
  });

  it("B: a DYNAMIC import of the memory kernel, after a history read", () => {
    const src = [
      'router.post("/b", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body");',
      '  const { executeMemoryCommand } = await import("../lib/memoryCommandBus.js");',
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    assert.equal(caught("b", src).length, 1);
  });

  it("C: the kernel reached through a BARREL re-export", () => {
    const barrel = join(SRC, "lib/__t366_barrel.ts");
    const src = [
      'import { executeMemoryCommand } from "../lib/__t366_barrel.js";',
      'router.post("/c", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body");',
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    assert.equal(caught("c", src, [[barrel, 'export { executeMemoryCommand } from "./memoryCommandBus.js";']]).length, 1);
    const star = join(SRC, "lib/__t366_star.ts");
    const src2 = src.replace("__t366_barrel", "__t366_star");
    assert.equal(caught("c2", src2, [[star, 'export * from "./memoryCommandBus.js";']]).length, 1, "export * is followed too");
  });

  it("D: the kernel used as a VALUE (`const run = executeMemoryCommand; await run(…)`)", () => {
    const src = [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      'router.post("/d", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body");',
      "  const run = executeMemoryCommand;",
      '  await run(sc, { commandType: "CREATE_MEMORY", payload: data });',
      "});",
    ].join("\n");
    assert.equal(caught("d", src).length, 1);
  });

  it("E: a TRIGGER on a history table whose function inserts a memory row from NEW.* — no FROM messages anywhere", () => {
    const sql = [
      "CREATE OR REPLACE FUNCTION public.remember_message() RETURNS trigger LANGUAGE plpgsql AS $fn$",
      "BEGIN INSERT INTO public.memory_items (user_id, caption) VALUES (NEW.sender_id, NEW.body); RETURN NEW; END $fn$;",
      "CREATE TRIGGER remember AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.remember_message();",
    ].join("\n");
    assert.equal(sqlCrossesBoundary(sql), false, "the file-level check misses it — the hole as F3 measured it");
    const fns = historyTriggerFunctions(sql);
    assert.deepEqual(fns, ["remember_message"]);
    assert.equal(sqlInsertsMemory(sqlFunctionBodies(sql).get("remember_message")!), true);
  });
});

describe("T366 — no trigger on a conversation-history table creates a memory row, in any migration", () => {
  it("every history trigger's function, wherever it is defined, inserts into no memory table", () => {
    const sqlFiles = [
      ...readdirSync(join(SRC, "migrations")).filter((n) => n.endsWith(".sql")).map((n) => join(SRC, "migrations", n)),
      join(PKG, "baseline/20260819_baseline_structure.sql"),
    ];
    const bodies = new Map<string, string>();
    for (const f of sqlFiles) for (const [name, body] of sqlFunctionBodies(readFileSync(f, "utf8"))) bodies.set(name, body);
    const triggers: string[] = [];
    const offending: string[] = [];
    for (const f of sqlFiles) {
      for (const fn of historyTriggerFunctions(readFileSync(f, "utf8"))) {
        triggers.push(fn);
        const body = bodies.get(fn);
        if (body === undefined) offending.push(`${relative(PKG, f)}: trigger function ${fn} has no body in any migration (cannot be checked)`);
        else if (sqlInsertsMemory(body)) offending.push(`${relative(PKG, f)}: trigger function ${fn} inserts a memory row`);
      }
    }
    assert.ok(triggers.length >= 2, `only ${triggers.length} history trigger(s) seen — the scan is not reading the triggers`);
    assert.deepEqual(offending, []);
  });
});

describe("T366 hardening — the server tree, followed to any depth", () => {
  it("the analysis is not vacuous: the kernel's bus is a creator, and creators and readers are many files apart", () => {
    assert.ok(server.creators.get(join(SRC, "lib/memoryCommandBus.ts"))!.has("executeMemoryCommand"), "the memory kernel's bus is not seen as a creator");
    assert.ok([...server.readers.values()].filter((s) => s.size > 0).length >= 20);
    assert.ok([...server.creators.values()].filter((s) => s.size > 0).length >= 5);
  });

  it("no unit outside the closed lists reads conversation history and reaches a memory creation, at any depth", () => {
    const violations: string[] = [];
    for (const f of server.files) {
      if (allowed.has(f)) continue;
      for (const c of server.crossings(f)) {
        const r = reviewed.get(f);
        if (r && c.unit.startsWith(r.unit)) continue;
        violations.push(`${relative(PKG, f)} :: ${c.unit} — reads ${c.reads.join(",")} → creates ${c.creates.join(",")}`);
      }
    }
    assert.deepEqual(violations, [], "§29: a conversation→Memory path, possibly through several calls. Make it an EXPLICIT per-item action " +
      "(EXPLICIT_CONVERSATION_MEMORY_PATHS), or — if the two branches never carry content into each other — review it into " +
      "REVIEWED_CALL_TREE_NON_FLOWS with the argument and its pin.");
  });

  it("every reviewed non-flow still crosses (or must be removed), and its argument is pinned", () => {
    for (const r of REVIEWED_CALL_TREE_NON_FLOWS) {
      const abs = join(PKG, r.file);
      assert.ok(server.crossings(abs).some((c) => c.unit.startsWith(r.unit)), `${r.file} ${r.unit} no longer crosses — remove the entry`);
      assert.ok(existsSync(join(PKG, r.pinnedBy)));
    }
    // The pin for /compass/ask: compression reads the Compass conversation and keeps USER turns only.
    const svc = stripComments(readFileSync(join(SRC, "compass/CompassMemoryService.ts"), "utf8"));
    const unit = codeUnits(svc).find((u) => u.declares.includes("compressConversationIfDue"))!.code;
    assert.match(unit, /\.from\("compass_conversation_messages"\)/);
    assert.match(unit, /\.filter\(\(m: any\) => m\.role === "user"\)/, "compression no longer keeps user turns only — a tool result could reach compass_memories");
    assert.deepEqual(conversationReadsResolved(unit, new Map()), [], "compression reads a Telegraph table directly");
  });
});

/* ── §45c hole 3: the mobile app ─────────────────────────────────────────── */

const CLIENT = resolve(PKG, "../../travel-buddy-standalone");

function clientWalk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      clientWalk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

/** The server's own endpoints, classified by the server analysis: a GET that reads history, a write that creates a memory. */
function serverEndpoints(a: Analysis = server): { reads: Set<string>; creates: Set<string> } {
  const reads = new Set<string>();
  const creates = new Set<string>();
  for (const f of a.files) {
    const n = a.namesFor(f);
    const fileCode = a.code.get(f)!;
    const consts = stringConstsIn(fileCode);
    for (const u of a.units.get(f)!) {
      const m = /^router\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/.exec(u.code);
      if (!m) continue;
      const path = m[2]!.replace(/:[A-Za-z0-9_]+/g, "X").replace(/\*[A-Za-z0-9_]*/g, "X");
      // Use the same reference recognizer as the call graph. A typed call
      // such as dispatchMemoryCommand<Result>(...) must classify the endpoint.
      const mentionsAny = (names: Set<string>) => [...names].some((x) => references(u.code, x));
      if (m[1] === "get" && (serverReads(f, u.code, consts, fileCode).length > 0 || mentionsAny(n.readers))) reads.add(path);
      if (m[1] !== "get" && (serverCreates(f, u.code, consts, fileCode).length > 0 || mentionsAny(n.creators))) creates.add(path);
    }
  }
  return { reads, creates };
}

const endpoints = serverEndpoints();
/** `/${id}` is a path segment; any other interpolation (`${qs}`) is a suffix and is dropped. */
const normTpl = (s: string) => s.replace(/\/\$\{[^}]*\}/g, "/X").replace(/\$\{[^}]*\}/g, "");
function apiCalls(unit: string): Array<{ path: string; method: string }> {
  const code = normTpl(unit);
  const out: Array<{ path: string; method: string }> = [];
  for (const m of code.matchAll(/(["'`])[^"'`\n]*?\/api(\/[^"'`\s]*)\1/g)) {
    const path = m[2]!.replace(/\?.*$/, "").replace(/\/$/, "");
    const at = m.index ?? 0;
    const helper = /\b(?:api|http|fetch|call|request)?(post|put|patch|delete)[A-Za-z]*\s*(?:<[^>]*>)?\s*\(\s*$/i.exec(code.slice(Math.max(0, at - 60), at))?.[1];
    const method = helper?.toUpperCase() ?? /method\s*:\s*["'`](POST|PUT|PATCH|DELETE)/.exec(code.slice(at, at + 300))?.[1] ?? "GET";
    out.push({ path, method });
  }
  return out;
}
const clientReads = (_f: string, u: string, ep: { reads: Set<string> } = endpoints): string[] => [
  ...apiCalls(u).filter((c) => c.method === "GET" && ep.reads.has(c.path)).map((c) => `GET ${c.path}`),
  ...conversationReadsResolved(u, stringConstsIn(u)).filter((x) => !x.startsWith("?")),
];
const clientCreates = (_f: string, u: string, ep: { creates: Set<string> } = endpoints): string[] => [
  ...apiCalls(u).filter((c) => c.method !== "GET" && ep.creates.has(c.path)).map((c) => `${c.method} ${c.path}`),
  ...memoryCreationsResolved(u, stringConstsIn(u)).filter((x) => !x.startsWith("?")),
];
function clientAnalysis(extra: Map<string, string> = new Map(), ep: { reads: Set<string>; creates: Set<string> } = endpoints): Analysis {
  const sources = new Map<string, string>([
    ...[...clientWalk(join(CLIENT, "src")), ...clientWalk(join(CLIENT, "app"))].map((f) => [f, stripComments(readFileSync(f, "utf8"))] as [string, string]),
    ...extra,
  ]);
  return analyse(sources, (from, spec) => {
    let base: string | null = null;
    if (spec.startsWith(".")) base = resolve(dirname(from), spec);
    else if (spec.startsWith("@/")) base = join(CLIENT, spec.slice(2));
    else if (spec.startsWith("src/")) base = join(CLIENT, spec);
    if (!base) return null;
    base = base.replace(/\.(js|ts|tsx)$/, "");
    for (const cand of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) if (sources.has(cand)) return cand;
    return null;
  }, (f, u) => clientReads(f, u, ep), (f, u) => clientCreates(f, u, ep), () => [], true);
}

describe("T366 — the mobile app (§45c: 'the mobile app is not scanned at all')", () => {
  const client = clientAnalysis();

  it("typed command calls retain their endpoint creation classification", () => {
    const source = `
export async function createItem(sc) { return sc.from("memory_items").insert({ memory_id: "synthetic" }); }
router.post("/typed-item", async (req, res) => { return createItem<{ id: string }>(req.sc); });
router.post("/unrelated", async (req, res) => { return unrelated<{ id: string }>(req.sc); });`;
    const a = analyse(new Map([["/synthetic/typed.ts", source]]), () => null, serverReads, serverCreates);
    assert.deepEqual([...serverEndpoints(a).creates], ["/typed-item"]);
    assert.ok(endpoints.creates.has("/memories/X/items"), "the real typed ADD_MEDIA command is a Memory creation");
  });

  it("the endpoint vocabularies come from the server analysis, and are not vacuous", () => {
    for (const p of ["/threads/X/messages", "/me/saved-messages", "/telegraph/search"]) assert.ok(endpoints.reads.has(p), `${p} is not seen as a history read`);
    for (const p of ["/memories", "/me/memory-drafts", "/compass/me/memories/teach"]) assert.ok(endpoints.creates.has(p), `${p} is not seen as a memory creation`);
  });

  it("the client analysis sees the app's history readers and memory creators", () => {
    const creatorOf = (rel: string, name: string) => client.creators.get(join(CLIENT, rel))?.has(name) === true;
    assert.ok(creatorOf("src/services/memories.ts", "createMemory"));
    assert.ok(creatorOf("src/features/telegraph/memory/memoryApi.ts", "saveMessageAsMemoryDraft"));
    assert.ok(client.readers.get(join(CLIENT, "src/services/messaging.ts"))?.has("getThreadMessages"), "the thread read is not seen");
    assert.ok([...client.readers.values()].filter((s) => s.size > 0).length >= 10);
  });

  // CHANGED 2026-10-08 (lane T, §64; verification F2 on 3e2b9c1afd): the client analysis now counts a JSX element
  // that PASSES DATA to a memory-creating component as a reference (jsxReferences), so two reviewed units —
  // each argued and pinned below — are excepted by name; any other component they render, or any other unit, fails.
  const reviewedClient = new Map(REVIEWED_CLIENT_JSX_NON_FLOWS.map((r) => [`${r.file}::${r.unit}`, r]));
  const isReviewedClient = (f: string, c: { unit: string; creates: readonly string[] }) => {
    const r = [...reviewedClient.values()].find((x) => relative(CLIENT, f) === x.file && c.unit.startsWith(x.unit));
    return r !== undefined && c.creates.every((x) => r.components.some((k) => x === `call:${k}`));
  };
  it("no unit in the app reads conversation history and reaches a memory creation, at any depth", () => {
    const violations: string[] = [];
    for (const f of client.files) {
      for (const c of client.crossings(f)) if (!isReviewedClient(f, c)) violations.push(`${relative(CLIENT, f)} :: ${c.unit} — reads ${c.reads.join(",")} → creates ${c.creates.join(",")}`);
    }
    assert.deepEqual(violations, [], "§29 on the client: Save-to-Memory is ONE long-pressed message (saveMessageAsMemoryDraft); nothing else may carry conversation content into a memory.");
  });

  it("§64: the reviewed exceptions are narrow — another file, another unit or one more creation is NOT excepted", () => {
    const thread = join(CLIENT, "app/messages/[id].tsx");
    assert.equal(isReviewedClient(thread, { unit: "function ThreadContent({ params, userId, sessionRevision }: {", creates: ["call:LongPressActionSheet"] }), true, "CONTROL");
    assert.equal(isReviewedClient(thread, { unit: "function ThreadContent({ params, userId, sessionRevision }: {", creates: ["call:LongPressActionSheet", "call:createMemory"] }), false);
    assert.equal(isReviewedClient(thread, { unit: "function SomethingElse() {", creates: ["call:LongPressActionSheet"] }), false);
    assert.equal(isReviewedClient(join(CLIENT, "app/other.tsx"), { unit: "function ThreadContent({ params, userId, sessionRevision }: {", creates: ["call:LongPressActionSheet"] }), false);
  });

  it("a synthetic screen that loads a thread and creates a memory from it is caught (the scan can fire)", () => {
    const synthetic = join(CLIENT, "app/__t366_synthetic.tsx");
    const src = [
      "import { getThreadMessages } from '../src/services/messaging.ts';",
      "import { createMemory } from '../src/services/memories.ts';",
      "export default function AutoRecap({ threadId }) {",
      "  useEffect(() => { void getThreadMessages(threadId).then((r) => createMemory({ caption: r.data.messages.map((m) => m.body).join(' ') })); }, []);",
      "  return null;",
      "}",
    ].join("\n");
    const c = clientAnalysis(new Map([[synthetic, src]])).crossings(synthetic);
    assert.equal(c.length, 1);
    assert.ok(c[0]!.reads.includes("call:getThreadMessages") && c[0]!.creates.includes("call:createMemory"), JSON.stringify(c));
  });
});

describe("T366 hardening, round 2 — the other two dynamic-import shapes", () => {
  const caughtIn = (name: string, src: string) => {
    const file = join(SRC, `routes/__t366_probe_${name}.ts`);
    return serverAnalysis(new Map<string, string>([[file, stripComments(src)]])).crossings(file);
  };
  const lines = (call: string[]) => [
    `router.post("/bx", async (req, res) => {`,
    '  const { data } = await sc.from("messages").select("body");',
    ...call,
    "});",
  ].join("\n");

  it("B2: a NAMESPACE dynamic import (`const bus = await import(…); await bus.executeMemoryCommand(…)`)", () => {
    const src = lines([
      '  const bus = await import("../lib/memoryCommandBus.js");',
      '  await bus.executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
    ]);
    assert.equal(caughtIn("b2", src).length, 1);
  });

  it("B3: an INLINE dynamic import (`(await import(…)).executeMemoryCommand(…)`)", () => {
    const src = lines([
      '  await (await import("../lib/memoryCommandBus.js")).executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
    ]);
    assert.equal(caughtIn("b3", src).length, 1);
  });

  it("CONTROL: the same three shapes importing a module that creates nothing are not crossings", () => {
    for (const [n, call] of [
      ["c1", ['  const { logger } = await import("../lib/logger.js");', "  logger.info(data);"]],
      ["c2", ['  const log = await import("../lib/logger.js");', "  log.logger.info(data);"]],
      ["c3", ['  (await import("../lib/logger.js")).logger.info(data);']],
    ] as const) {
      assert.equal(caughtIn(n, lines([...call])).length, 0, n);
    }
  });
});

describe("T366 hardening, round 3 — the verifier's three shapes (verification of 3e2b9c1afd, F2), each caught", () => {
  const caughtIn = (name: string, files: Array<[string, string]>) => {
    const extra = new Map<string, string>(files.map(([rel, src]) => [join(SRC, rel), stripComments(src)]));
    const a = serverAnalysis(extra);
    return files.flatMap(([rel]) => a.crossings(join(SRC, rel)));
  };

  it("(a) a `.then` dynamic import of the memory kernel, after a history read, is a crossing", () => {
    const c = caughtIn("a", [["routes/__t366_r3_then.ts", [
      'router.post("/r3a", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body");',
      '  await import("../lib/memoryCommandBus.js").then((m) => m.executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data }));',
      "});",
    ].join("\n")]]);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.creates.includes(`call:${dynamicImportLocal("../lib/memoryCommandBus.js")}`));
  });

  it("(a) CONTROL: a `.then` dynamic import of a module that creates nothing is not", () => {
    assert.equal(caughtIn("a0", [["routes/__t366_r3_then0.ts", [
      'router.post("/r3a0", async (req, res) => {',
      '  const { data } = await sc.from("messages").select("body");',
      '  await import("../lib/logger.js").then((m) => m.logger.info(data));',
      "});",
    ].join("\n")]]).length, 0);
  });

  it("(b) a table name read off an exported OBJECT in another file, inside a helper, makes the helper a reader — the caller crosses", () => {
    const c = caughtIn("b", [
      ["lib/__t366_r3_tables.ts", 'export const TABLES = { history: "messages", other: "trips" } as const;'],
      ["routes/__t366_r3_obj.ts", [
        'async function readHistory(sc) { const { data } = await sc.from(TABLES.history).select("body"); return data; }',
        'router.post("/r3b", async (req, res) => {',
        "  const rows = await readHistory(sc);",
        '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: rows });',
        "});",
      ].join("\n").replace(/^/, 'import { TABLES } from "../lib/__t366_r3_tables.js";\nimport { executeMemoryCommand } from "../lib/memoryCommandBus.js";\n')],
    ]);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.reads.includes("call:readHistory"), JSON.stringify(c));
  });

  it("(b) the same object read through a namespace import, and an imported plain constant, resolve too", () => {
    assert.equal(objectConstsIn('export const T = { h: "messages" };').get("T.h"), "messages");
    const imported = importedConsts(
      [{ target: "x", bindings: [{ exported: "TABLES", local: "TB" }, { exported: "HIST", local: "H" }] }, { target: "x", bindings: [], namespace: "ns" }],
      () => new Map([["TABLES.history", "messages"], ["HIST", "messages"]]),
    );
    assert.equal(imported.get("TB.history"), "messages");
    assert.equal(imported.get("H"), "messages");
    assert.equal(imported.get("ns.TABLES.history"), "messages");
  });

  it("(b) bracket access (`TABLES[\"history\"]`) resolves like a property; a template with an interpolation is an UNRESOLVED read", () => {
    const consts = new Map([["TABLES.history", "messages"]]);
    assert.deepEqual(fromSites('sc.from(TABLES["history"]).select("body")', consts).map((x) => x.table), ["messages"]);
    assert.deepEqual(fromSites("sc.from(`${prefix}messages`).select('body')", consts).map((x) => [x.table, x.expr]), [[null, "`${prefix}messages`"]]);
    assert.ok(conversationReadsResolved("sc.from(`${prefix}messages`).select('body')", consts)[0]!.startsWith("?"), "an unresolvable template is not dropped");
  });

  it("(b) CONTROL: the object's other key, a non-history table, is not a read", () => {
    assert.equal(caughtIn("b0", [
      ["lib/__t366_r3_tables0.ts", 'export const TABLES = { history: "messages", other: "trips" } as const;'],
      ["routes/__t366_r3_obj0.ts", [
        'import { TABLES } from "../lib/__t366_r3_tables0.js";',
        'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
        'async function readTrips(sc) { const { data } = await sc.from(TABLES.other).select("id"); return data; }',
        'router.post("/r3b0", async (req, res) => {',
        "  const rows = await readTrips(sc);",
        '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: rows });',
        "});",
      ].join("\n")],
    ]).length, 0);
  });

  it("(c) a screen that loads a thread and HANDS it to a component that creates a memory (`<AutoRecapCard messages={messages} />`) is caught", () => {
    const card = join(CLIENT, "src/components/__t366_AutoRecapCard.tsx");
    const screen = join(CLIENT, "app/__t366_jsx_screen.tsx");
    const a = clientAnalysis(new Map([
      [card, [
        "import { createMemory } from '../services/memories.ts';",
        "export function AutoRecapCard({ messages }) {",
        "  useEffect(() => { void createMemory({ caption: messages.map((m) => m.body).join(' ') }); }, [messages]);",
        "  return null;",
        "}",
      ].join("\n")],
      [screen, [
        "import { getThreadMessages } from '../src/services/messaging.ts';",
        "import { AutoRecapCard } from '../src/components/__t366_AutoRecapCard.tsx';",
        "export default function Screen({ threadId }) {",
        "  const [messages, setMessages] = useState([]);",
        "  useEffect(() => { void getThreadMessages(threadId).then((r) => setMessages(r.data.messages)); }, []);",
        "  return <AutoRecapCard messages={messages} />;",
        "}",
      ].join("\n")],
    ]));
    const c = a.crossings(screen);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.creates.includes("call:AutoRecapCard"));
  });

  it("(c) CONTROL: rendering a component with literal-only attributes passes no data and is not a reference", () => {
    assert.equal(jsxPassesData('<AutoRecapCard title="Recap" />', "AutoRecapCard"), false);
    assert.equal(jsxPassesData("<AutoRecapCard messages={messages} />", "AutoRecapCard"), true);
    assert.equal(jsxPassesData("<AutoRecapCard {...props} />", "AutoRecapCard"), true); assert.equal(jsxPassesData("<AutoRecapCard icon={<Pin />} messages={messages} />", "AutoRecapCard"), true, "data beside an attribute that is an element"); assert.equal(jsxPassesData('<AutoRecapCard title="Recap"><Text style={s.t} /></AutoRecapCard>', "AutoRecapCard"), false, "an attribute of its child is not its own");
    assert.equal(references("<AutoRecapCard messages={messages} />", "AutoRecapCard"), false, "references alone does not see JSX");
  });

  describe("(c) the reviewed client units: each still crosses only through its named components, and its argument is pinned", () => {
    const client = clientAnalysis();
    for (const r of REVIEWED_CLIENT_JSX_NON_FLOWS) {
      it(`${r.file} :: ${r.unit}`, () => {
        const f = join(CLIENT, r.file);
        const c = client.crossings(f).filter((x) => x.unit.startsWith(r.unit));
        assert.equal(c.length, 1, `${r.file}: the reviewed unit no longer crosses — remove its entry`);
        for (const x of c[0]!.creates) assert.ok(r.components.some((k) => x === `call:${k}`), `${x} is not a reviewed component`);
      });
    }
    it("PIN — Circle opens a thread and feeds its social list to CircleUserRow", () => {
      const src = stripComments(readFileSync(join(CLIENT,"app/circle.tsx"),"utf8"));
      const open = src.slice(src.indexOf("async function openChatOf("),src.indexOf("const freeCount"));
      assert.match(open,/const \{ threadId, title \} = res\.data/);
      assert.match(open,/router\.push\(\x60\/messages\/\$\{threadId\}/); assert.equal((src.match(/openCircleChat\(/g) ?? []).length, 1);
      assert.doesNotMatch(open,/setFollowing|setFollowers|createMemory|addMemoryItem|saveMessageAsMemoryDraft/);
      assert.match(src,/const list = tab === 'circle' \? following : followers/);
      assert.match(src,/list\.map\(\(u\) => \(\s*<CircleUserRow key=\{u\.id\} u=\{u\}/);
    });
    it("PIN — the highlight viewer uses its reply's answer for the state, the chat id and the sentence only", () => {
      const src = stripComments(readFileSync(join(CLIENT, "src/components/HighlightViewer.tsx"), "utf8"));
      assert.equal((src.match(/sendHighlightReply\(/g) ?? []).length, 1);
      const reply = src.slice(src.indexOf("async function handleReply()"), src.indexOf("function handleReport()"));
      assert.match(reply, /const r = await sendHighlightReply\(current\.id, current\.ownerId, replyText\.trim\(\)\);/);
      assert.deepEqual([...new Set([...reply.matchAll(/\br\b(?:\.(\w+))?/g)].map((m) => m[1]).filter(Boolean))].sort(), ["message", "state", "threadId", "title"]);
      assert.equal((reply.match(/\br\b(?!\.)/g) ?? []).length, 1, "the answer as a whole is handed on");
      assert.match(src, /archiveHighlight\(id\)/); assert.match(src, /unarchiveHighlight\(id\)/);
    });
    it("PIN — the thread screen's LongPressActionSheet creates ONE message's private draft, only on its own press", () => {
      const src = stripComments(readFileSync(join(CLIENT, "app/messages/[id].tsx"), "utf8"));
      assert.match(src, /<ThreadContent key=\{JSON\.stringify\(\[params\.id, userId, sessionRevision\]\)\}/);
      assert.match(src, /<LongPressActionSheet\s+message=\{actionMsg\}/);
      assert.equal(src.match(/\bsaveMessageAsMemoryDraft\(/g)?.length, 1);
      const sheet = src.slice(src.indexOf("function LongPressActionSheet("), src.indexOf("export default function TelegraphThread("));
      const creations = [...sheet.matchAll(/\b(saveMessageAsMemoryDraft|createMemory|createMemoryDraft|executeMemoryCommand)\s*\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`);
      assert.deepEqual(creations, ["saveMessageAsMemoryDraft(message.id)"]);
      assert.match(sheet, /testID="telegraph-save-to-memory"[\s\S]{0,300}onPress=\{async \(\) => \{[\s\S]{0,200}saveMessageAsMemoryDraft\(message\.id\)/);
    });
    it("PIN — the trip screen uses openTripChat's answer for threadId and title only, to navigate", () => {
      const src = stripComments(readFileSync(join(CLIENT, "app/trip/[id].tsx"), "utf8"));
      assert.equal((src.match(/openTripChat\(/g) ?? []).length, 1);
      assert.match(src, /const res = await waitForTripChat\(openTripChat\(id\), request\.signal\);[\s\S]{0,200}const \{ threadId, title \} = res\.data;[\s\S]{0,200}router\.push\(`\/messages\/\$\{threadId\}/);
      const wait = src.slice(src.indexOf("async function waitForTripChat("));
      assert.match(wait, /return await Promise\.race\(\[reply, deadline\]\);/);
      assert.equal((wait.match(/\breply\b/g) ?? []).length, 2, "the timeout helper must only race the original promise");
      const handler = src.slice(src.indexOf("async function handleOpenChat()"), src.indexOf("async function", src.indexOf("async function handleOpenChat()") + 10));
      assert.ok(handler.includes("openTripChat(id)"), "the read moved out of handleOpenChat");
      assert.equal((handler.match(/\bres\.data\b/g) ?? []).length, 2, "openTripChat's answer reached something other than threadId and title");
      assert.doesNotMatch(handler, /set[A-Z][A-Za-z]*\([^)]*res\b/, "openTripChat's answer was put into screen state");
    });
  });
});

describe("T366 hardening, round 4 (§66) — a helper's UNRESOLVABLE `.from(expr)` seeds the fixpoint (fail closed)", () => {
  const caughtIn = (files: Array<[string, string]>, seed?: Seed) => {
    const extra = new Map<string, string>(files.map(([rel, src]) => [join(SRC, rel), stripComments(src)]));
    const a = serverAnalysis(extra, seed);
    return files.flatMap(([rel]) => a.crossings(join(SRC, rel)));
  };
  const route = (helperCall: string) => [
    'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
    `import { readSomething } from "../lib/__t366_r4_helper.js";`,
    'router.post("/r4", async (req, res) => {',
    `  const rows = await ${helperCall};`,
    '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: rows });',
    "});",
  ].join("\n");

  it("a caller of a helper whose table the scan cannot name, that also creates a memory, crosses — through two files", () => {
    const c = caughtIn([
      ["lib/__t366_r4_helper.ts", 'export async function readSomething(sc, id) { const { data } = await sc.from(tableFor(id)).select("*"); return data; }'],
      ["routes/__t366_r4_route.ts", route("readSomething(sc, req.params.id)")],
    ]);
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.ok(c[0]!.reads.includes("?call:readSomething"), JSON.stringify(c));
  });

  it("…and through an intermediate helper (the reach is a fixpoint, not one hop)", () => {
    const c = caughtIn([
      ["lib/__t366_r4_helper.ts", [
        'async function inner(sc, id) { const { data } = await sc.from(registry[id].table).select("*"); return data; }',
        "export async function readSomething(sc, id) { return inner(sc, id); }",
      ].join("\n")],
      ["routes/__t366_r4_route.ts", route("readSomething(sc, req.params.id)")],
    ]);
    assert.equal(c.length, 1, JSON.stringify(c));
  });

  it("CONTROL: the same helper with a literal non-history table is not a crossing; a storage bucket is not a table", () => {
    assert.equal(caughtIn([
      ["lib/__t366_r4_helper.ts", 'export async function readSomething(sc, id) { const { data } = await sc.from("trips").select("*").eq("id", id); return data; }'],
      ["routes/__t366_r4_route.ts", route("readSomething(sc, req.params.id)")],
    ]).length, 0);
    assert.equal(caughtIn([
      ["lib/__t366_r4_helper.ts", "export async function readSomething(sc, path) { const { data } = await sc.storage.from(BUCKET).download(path); return data; }"],
      ["routes/__t366_r4_route.ts", route("readSomething(sc, req.params.id)")],
    ]).length, 0);
  });

  it("CONTROL: a table PARAMETER is still resolved at the call site (not double-counted as opaque)", () => {
    const helper = 'export async function readSomething(sc, table) { const { data } = await sc.from(table).select("*"); return data; }';
    assert.equal(caughtIn([["lib/__t366_r4_helper.ts", helper], ["routes/__t366_r4_route.ts", route('readSomething(sc, "trips")')]]).length, 0);
    assert.equal(caughtIn([["lib/__t366_r4_helper.ts", helper], ["routes/__t366_r4_route.ts", route('readSomething(sc, "messages")')]]).length, 1);
  });

  it("the seed is not vacuous on the real tree, and every reviewed helper is load-bearing: without the list, real units cross", () => {
    const bare = serverAnalysis(new Map(), opaqueReadsExcept([]));
    const extra: string[] = [];
    for (const f of bare.files) {
      if (allowed.has(f)) continue;
      for (const c of bare.crossings(f)) {
        const r = reviewed.get(f);
        if (r && c.unit.startsWith(r.unit)) continue;
        extra.push(`${relative(PKG, f)} :: ${c.unit}`);
      }
    }
    assert.ok(extra.length > 0, "nothing on the real tree reaches an opaque helper — the reviewed list would be dead");
    for (const r of REVIEWED_OPAQUE_READ_HELPERS) {
      const only = serverAnalysis(new Map(), opaqueReadsExcept(REVIEWED_OPAQUE_READ_HELPERS.filter((x) => x !== r)));
      const n = only.files.reduce((k, f) => k + (allowed.has(f) ? 0 : only.crossings(f).filter((c) => !(reviewed.get(f) && c.unit.startsWith(reviewed.get(f)!.unit))).length), 0);
      assert.ok(n > 0, `${r.file} ${r.unit}: un-reviewing it crosses nothing — remove the entry`);
    }
  });

  it("every reviewed helper still has an unresolved database read (or must be removed)", () => {
    for (const r of REVIEWED_OPAQUE_READ_HELPERS) {
      const code = codeOf.get(join(PKG, r.file));
      assert.ok(code, r.file);
      const unit = codeUnits(code!).find((u) => u.code.trim().startsWith(r.unit));
      assert.ok(unit, `${r.file}: ${r.unit} not found`);
      assert.ok(opaqueReadsExcept([])(join(PKG, r.file), unit!.code, stringConstsIn(code!), code!).length > 0, `${r.unit} no longer has an unresolved read`);
    }
  });

  it("PIN — probeSchemaReadiness: no CapabilityDefinition names a conversation-history table, and the probe keeps no rows", () => {
    const keyRe = new RegExp(`(?:^|[\\s{,])["']?(${CONVERSATION_HISTORY_TABLES.join("|")})["']?\\s*:`, "m");
    let defs = 0;
    for (const [f, code] of codeOf) {
      if (!/\bCapabilityDefinition\b/.test(code)) continue;
      defs++;
      for (const m of code.matchAll(/\btables\s*:\s*\{/g)) {
        let depth = 0, i = (m.index ?? 0) + m[0].length - 1;
        for (; i < code.length; i++) { if (code[i] === "{") depth++; else if (code[i] === "}" && --depth === 0) break; }
        const block = code.slice(m.index, i + 1);
        assert.doesNotMatch(block, keyRe, `${relative(PKG, f)}: a capability requires a conversation-history table — probeSchemaReadiness would read it`);
      }
    }
    assert.ok(defs >= 3, "no CapabilityDefinition found — the pin is vacuous");
    const unit = codeUnits(codeOf.get(join(SRC, "lib/capability/schemaCapability.ts"))!).find((u) => u.declares.includes("probeSchemaReadiness"))!.code;
    assert.doesNotMatch(unit, /\breturn\b[^;]*\bres\.data\b|\bres\.data\b/, "the probe now carries row data out");
  });
});

describe("T366 hardening, round 4 (§66) — a client context or store that conversation content reaches is a reviewed channel", () => {
  const client = clientAnalysis();
  /** Store/context modules (declare a context, an external store, or use a store library) that a history-reading unit feeds or that read history themselves. */
  const taintedStores = (a: Analysis) => {
    const stores = new Set(a.files.filter((f) => CLIENT_SHARED_STORE_RE.test(a.sourceOf(f))));
    const out = new Set<string>();
    for (const f of a.files) {
      const imports = a.linksOf(f).imports.filter((i) => i.target && stores.has(i.target));
      for (const u of a.units.get(f)!) {
        if (!a.isReaderUnit(f, u)) continue;
        if (stores.has(f)) out.add(f);
        for (const i of imports) if (i.bindings.some((b) => references(u.code, b.local)) || (i.namespace && references(u.code, i.namespace))) out.add(i.target!);
      }
    }
    return { stores, tainted: [...out].map((f) => relative(CLIENT, f)).sort() };
  };

  it("the store inventory is not vacuous", () => {
    const t = taintedStores(client);
    assert.ok(t.stores.size >= 10, `${t.stores.size} stores: ${[...t.stores].map((f) => relative(CLIENT, f)).join(", ")}`);
  });

  it("every context/store that history-reading code feeds (or that reads history itself) is reviewed — and every entry is live", () => {
    assert.deepEqual(taintedStores(client).tainted, REVIEWED_CLIENT_SHARED_STORES.map((r) => r.file).sort(),
      "conversation content may enter a context/store — a channel the client scan does not follow to its consumers. Review what it carries into REVIEWED_CLIENT_SHARED_STORES");
  });

  it("a synthetic store fed by a thread read is caught; the same store fed by something else is not", () => {
    const store = join(CLIENT, "src/context/__t366_ThreadStore.tsx");
    const feeder = join(CLIENT, "app/__t366_feeder.tsx");
    const mk = (read: string) => clientAnalysis(new Map([
      [store, "export const ThreadCtx = createContext(null);\nexport function setThreadData(d) { cur = d; }"],
      [feeder, [
        "import { getThreadMessages } from '../src/services/messaging.ts';",
        "import { getMyTrips } from '../src/services/trips.ts';",
        "import { setThreadData } from '../src/context/__t366_ThreadStore.tsx';",
        `export default function Feeder({ id }) { useEffect(() => { void ${read}(id).then((r) => setThreadData(r.data)); }, []); return null; }`,
      ].join("\n")],
    ]));
    assert.ok(taintedStores(mk("getThreadMessages")).tainted.includes("src/context/__t366_ThreadStore.tsx"));
    assert.ok(!taintedStores(mk("getMyTrips")).tainted.includes("src/context/__t366_ThreadStore.tsx"));
  });
});

describe("T366 hardening, round 5 (§67) — verification of 096e1bab4 (V-T3 F1, F2)", () => {
  const caughtIn = (files: Array<[string, string]>) => {
    const extra = new Map<string, string>(files.map(([rel, src]) => [join(SRC, rel), stripComments(src)]));
    const a = serverAnalysis(extra);
    return files.flatMap(([rel]) => a.crossings(join(SRC, rel)));
  };
  const probe = (name: string, read: string) => [[`routes/__t366_r5_${name}.ts`, [
    'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
    `router.post("/r5${name}", async (req, res) => {`,
    `  const { data } = await ${read}.select("body");`,
    '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: data });',
    "});",
  ].join("\n")]] as Array<[string, string]>;

  it("F1: the three spellings the verifier injected are each a history read on the REAL tree", () => {
    for (const [n, read] of [["paren", 'sc.from(("messages"))'], ["generic", 'sc.from<"messages", any>("messages")'], ["space", 'sc.from ("messages")']]) {
      const c = caughtIn(probe(n!, read!));
      assert.equal(c.length, 1, `${read}: ${JSON.stringify(c)}`);
      assert.ok(c[0]!.reads.includes("messages"), `${read}: ${JSON.stringify(c)}`);
    }
  });

  it("F1: an argument the parser cannot read is an UNRESOLVED read (fail closed), never no read", () => {
    for (const arg of ["pick(kind)[0]", "...args", "(a, b)", "", "`x`.trim()"]) {
      const sites = fromSites(`sc.from(${arg}).select("body")`, new Map());
      assert.equal(sites.length, 1, arg);
      assert.equal(sites[0]!.table, null, arg);
      assert.ok(conversationReadsResolved(`sc.from(${arg}).select("body")`, new Map())[0]?.startsWith("?"), `${arg} is not an unresolved read`);
    }
    assert.deepEqual(fromSites('sc.storage.from("post-media").remove([p])', new Map()), [], "a storage bucket is not a table");
    assert.deepEqual(fromSites("Array.from(rows)", new Map()), []);
  });

  it("F1 CONTROL: the same spellings of a non-history table are not crossings", () => {
    for (const [n, read] of [["paren0", 'sc.from(("trips"))'], ["generic0", 'sc.from<"trips", any>("trips")'], ["space0", 'sc.from ("trips")']]) {
      assert.equal(caughtIn(probe(n!, read!)).length, 0, read);
    }
  });

  it("F2: screen reads a thread → <RecapPanel messages={…}/> → the panel feeds a context store → the store is a TAINTED channel", () => {
    const screen = join(CLIENT, "app/__t366_r5_screen.tsx");
    const panel = join(CLIENT, "src/components/__t366_r5_RecapPanel.tsx");
    const store = join(CLIENT, "src/context/__t366_r5_RecapStore.tsx");
    const consumer = join(CLIENT, "app/__t366_r5_consumer.tsx");
    const mk = (props: string) => clientAnalysis(new Map([
      [store, "export const RecapCtx = createContext(null);\nlet cur = null;\nexport function setRecap(d) { cur = d; }\nexport function getRecap() { return cur; }"],
      [panel, [
        "import { setRecap } from '../context/__t366_r5_RecapStore.tsx';",
        "export function RecapPanel({ messages }) { useEffect(() => { setRecap(messages); }, [messages]); return null; }",
      ].join("\n")],
      [screen, [
        "import { getThreadMessages } from '../src/services/messaging.ts';",
        "import { RecapPanel } from '../src/components/__t366_r5_RecapPanel.tsx';",
        "export default function Screen({ threadId }) {",
        "  const [messages, setMessages] = useState([]);",
        "  useEffect(() => { void getThreadMessages(threadId).then((r) => setMessages(r.data.messages)); }, []);",
        `  return <RecapPanel ${props} />;`,
        "}",
      ].join("\n")],
      [consumer, [
        "import { getRecap } from '../src/context/__t366_r5_RecapStore.tsx';",
        "import { createMemory } from '../src/services/memories.ts';",
        "export default function Consumer() { useEffect(() => { void createMemory({ caption: String(getRecap()) }); }, []); return null; }",
      ].join("\n")],
    ]));
    const taintedOf = (a: Analysis) => a.files.filter((f) => f === store && a.units.get(f)!.length > 0)
      .filter(() => a.files.some((f) => a.units.get(f)!.some((u) => a.isReaderUnit(f, u) && a.linksOf(f).imports.some((i) => i.target === store && i.bindings.some((b) => references(u.code, b.local))))));
    assert.deepEqual(taintedOf(mk("messages={messages}")), [store], "the panel fed history through a JSX prop is not seen feeding the store");
    assert.deepEqual(taintedOf(mk('title="Recap"')), [], "CONTROL: a panel given only literals taints the store");
  });
});

/* ── Wave 5 (2026-10-17): T366's last stated hole — module-level state and device storage ── */

const w5mb = await import("../domain/telegraph/policies/conversationMemoryBoundary.js");

/** Channels a history-reading unit writes: module state (by entry point) and device storage (by write statement). A same-file function it hands data to counts as the unit itself. */
function writtenChannels(a: Analysis) {
  const stateOf = new Map(a.files.map((f) => [f, w5mb.moduleStateBindings(a.units.get(f)!)]));
  const moduleState = new Map<string, Set<string>>();
  const storage = new Map<string, Set<string>>();
  const put = (m: Map<string, Set<string>>, k: string, v: string) => { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(v); };
  const followed = (f: string, u: CodeUnit) => { const all = [u]; for (const v of all) for (const h of a.units.get(f)!) if (!all.includes(h) && h.declares.some((d) => w5mb.passesArguments(v.code, d))) all.push(h); return all; };
  for (const f of a.files) for (const reader of a.units.get(f)!) for (const u of a.isReaderUnit(f, reader) ? followed(f, reader) : []) {
    if (w5mb.unitWritesState(u, stateOf.get(f)!)) put(moduleState, f, `self:${u.declares[0] ?? "default"}`);
    for (const w of w5mb.deviceStorageWrites(u.code)) put(storage, f, w);
    for (const i of a.linksOf(f).imports) {
      if (!i.target) continue;
      const theirs = a.units.get(i.target) ?? [];
      for (const b of i.bindings) {
        if (!w5mb.passesArguments(u.code, b.local)) continue;
        const du = theirs.find((x) => x.declares.includes(b.exported));
        if (!du) continue;
        if (w5mb.unitWritesState(du, stateOf.get(i.target) ?? [])) put(moduleState, i.target, b.exported);
        for (const w of w5mb.deviceStorageWrites(du.code)) put(storage, i.target, w);
      }
    }
  }
  const rel = (m: Map<string, Set<string>>) => [...m].map(([f, s]) => ({ file: relative(CLIENT, f), items: [...s].sort() })).sort((x, y) => x.file.localeCompare(y.file));
  return { moduleState: rel(moduleState), storage: rel(storage), stateOf };
}

describe("T366 hardening, round 6 (wave 5) — module-level state and device storage are reviewed channels too", () => {
  const client = clientAnalysis();
  const live = writtenChannels(client);

  it("the inventories are not vacuous", () => {
    if (process.env.T366_W5_PRINT) console.log(JSON.stringify({ moduleState: live.moduleState, storage: live.storage }, null, 1)); // re-print the live sets after a JUDGED change
    assert.ok([...live.stateOf.values()].filter((s) => s.length > 0).length >= 50, "module state is not being seen");
    assert.ok(live.moduleState.length >= 5 && live.storage.length >= 3, JSON.stringify({ state: live.moduleState.length, storage: live.storage.length }));
  });

  it("every module whose top-level state history-reading code writes is reviewed, by entry point — and every entry is live", () => {
    assert.deepEqual(live.moduleState, w5mb.REVIEWED_CLIENT_MODULE_STATE.map((r) => ({ file: r.file, items: [...r.writers].sort() })).sort((x, y) => x.file.localeCompare(y.file)),
      "conversation content may be left in a module-level variable for another screen — review what it holds into REVIEWED_CLIENT_MODULE_STATE");
    for (const r of w5mb.REVIEWED_CLIENT_MODULE_STATE) assert.ok(r.carries.length > 40, r.file);
  });

  it("every device-storage write history-reading code makes is reviewed, by its exact statement — and every entry is live", () => {
    assert.deepEqual(live.storage, w5mb.REVIEWED_CLIENT_DEVICE_STORAGE.map((r) => ({ file: r.file, items: [...r.writes].sort() })).sort((x, y) => x.file.localeCompare(y.file)),
      "conversation content may be written to device storage for another screen — review what each write stores into REVIEWED_CLIENT_DEVICE_STORAGE");
    for (const r of w5mb.REVIEWED_CLIENT_DEVICE_STORAGE) assert.ok(r.carries.length > 40, r.file);
  });

  it("a synthetic module-level cache fed by a thread read is caught; fed by something else, or only read, it is not", () => {
    const cache = join(CLIENT, "src/lib/__t366_w5_threadCache.ts");
    const screen = join(CLIENT, "app/__t366_w5_screen.tsx");
    const mk = (read: string, call: string) => writtenChannels(clientAnalysis(new Map([
      [cache, "const lastThread = new Map();\nexport function rememberThread(id, msgs) { lastThread.set(id, msgs); }\nexport function peekThread(id) { return lastThread.get(id); }"],
      [screen, [
        "import { getThreadMessages } from '../src/services/messaging.ts';",
        "import { getMyTrips } from '../src/services/trips.ts';",
        "import { rememberThread, peekThread } from '../src/lib/__t366_w5_threadCache.ts';",
        `export default function Screen({ id }) { useEffect(() => { void ${read}(id).then((r) => ${call}); }, []); return null; }`,
      ].join("\n")],
    ])));
    const hit = (x: ReturnType<typeof writtenChannels>) => x.moduleState.find((m) => m.file === "src/lib/__t366_w5_threadCache.ts");
    assert.deepEqual(hit(mk("getThreadMessages", "rememberThread(id, r.data)"))?.items, ["rememberThread"]);
    assert.equal(hit(mk("getMyTrips", "rememberThread(id, r.data)")), undefined, "CONTROL: a trips read is not history");
    assert.equal(hit(mk("getThreadMessages", "peekThread(id)")), undefined, "CONTROL: reading the cache writes nothing");
  });

  it("a module-level `let` the reader's own unit assigns is caught", () => {
    const screen = join(CLIENT, "app/__t366_w5_let.tsx");
    const a = clientAnalysis(new Map([[screen, [
      "import { getThreadMessages } from '../src/services/messaging.ts';",
      "let lastBody = null;",
      "export default function Screen({ id }) { useEffect(() => { void getThreadMessages(id).then((r) => { lastBody = r.data; }); }, []); return null; }",
    ].join("\n")]]));
    assert.deepEqual(writtenChannels(a).moduleState.find((m) => m.file === "app/__t366_w5_let.tsx")?.items, ["self:default"]);
  });

  it("a thread read written to device storage — directly, or through a helper it hands the data to — is caught, by statement", () => {
    const helper = join(CLIENT, "src/lib/__t366_w5_persist.ts");
    const screen = join(CLIENT, "app/__t366_w5_store.tsx");
    const x = writtenChannels(clientAnalysis(new Map([
      [helper, "export async function persistDraft(key, value) { await AsyncStorage.setItem(key, JSON.stringify(value)); }"],
      [screen, [
        "import { getThreadMessages } from '../src/services/messaging.ts';",
        "import { persistDraft } from '../src/lib/__t366_w5_persist.ts';",
        "export default function Screen({ id }) { useEffect(() => { void getThreadMessages(id).then(async (r) => { await SecureStore.setItemAsync('last', String(r.data)); await persistDraft('t', r.data); }); }, []); return null; }",
      ].join("\n")],
    ])));
    assert.deepEqual(x.storage.find((m) => m.file === "app/__t366_w5_store.tsx")?.items, ["SecureStore.setItemAsync('last', String(r.data))"]);
    assert.deepEqual(x.storage.find((m) => m.file === "src/lib/__t366_w5_persist.ts")?.items, ["AsyncStorage.setItem(key, JSON.stringify(value))"]);
  });

  it("stateWriteRe and moduleStateBindings: a declaration is not a write; a mutation is", () => {
    const units = codeUnits("export const MODES = ['a', 'b'];\nconst cache = new Map();\nexport function put(k, v) { cache.set(k, v); }\nlet n = 0;");
    assert.deepEqual(w5mb.moduleStateBindings(units).sort(), ["cache", "n"], "MODES is never mutated, so it is not state");
    assert.equal(w5mb.stateWriteRe("x").test("const y = x.get(1);"), false);
    assert.equal(w5mb.stateWriteRe("x").test("x[k] = 1"), true);
    assert.equal(w5mb.stateWriteRe("x").test("obj.x = 1"), false, "a property of another object is not the binding");
    assert.equal(w5mb.passesArguments("rememberThread(id, msgs)", "rememberThread"), true);
    assert.equal(w5mb.passesArguments("peekThread()", "peekThread"), false);
  });
});

/* ── Wave 5 correction (2026-10-17): predicate reads ─────────────────────────
 * 60d199e2d made GET /memories/:id re-authorize each rendition through
 * lib/mediaAccess.ts, whose `decide` reads `messages` to answer "is this key a
 * message's media the viewer may see?" and returns a boolean. The fixpoint
 * classed GET /memories/X as a history read, and three client units that read a
 * Memory and add to one went red. REVIEWED_PREDICATE_READS: a unit whose history
 * read leaves only as a declared boolean does not SEED the readers fixpoint.
 * Every property that makes that true is checked here, on the real tree and on
 * mutated copies of it. */

describe("T366 wave 5 correction — a history read consumed only as a yes/no (REVIEWED_PREDICATE_READS) does not seed the readers fixpoint", () => {
  const MEDIA_ACCESS = join(SRC, "lib/mediaAccess.ts");
  const unitsOf = (src: string) => codeUnits(withoutModuleStatements(src));
  const unitIn = (src: string, head: string) => unitsOf(src).find((u) => u.code.trim().startsWith(head))!.code;
  /** The real (comment-stripped) mediaAccess source with one unit rewritten. */
  const mutate = (head: string, fn: (unit: string) => string) => { const src = codeOf.get(MEDIA_ACCESS)!; const u = unitIn(src, head); return src.replace(u, fn(u)); };
  const DECIDE = "async function decide(";
  const problemsIn = (src: string) => {
    const code = withoutModuleStatements(src);
    const consts = stringConstsIn(code);
    const units = codeUnits(code);
    const u = units.find((x) => x.code.trim().startsWith(DECIDE));
    return predicateReadProblems(REVIEWED_PREDICATE_READS[0]!, units, u ? serverReads(MEDIA_ACCESS, u.code, consts, code) : [], consts);
  };
  const clientViolations = (a: Analysis) => a.files.flatMap((f) => a.crossings(f)
    .filter((c) => !REVIEWED_CLIENT_JSX_NON_FLOWS.some((r) => relative(CLIENT, f) === r.file && c.unit.startsWith(r.unit) && c.creates.every((x) => r.components.some((k) => x === `call:${k}`))))
    .map((c) => `${relative(CLIENT, f)} :: ${c.unit} — reads ${c.reads.join(",")} → creates ${c.creates.join(",")}`)).sort();
  const MEMORY_DETAIL = "app/memory/[id].tsx :: function MemoryDetail({ id, userId, social, requestedAction, claimAction, onReport }:";

  it("every entry holds on the real tree: a declared boolean, primitive parameters, no module state, exactly its reads and selects", () => {
    assert.ok(REVIEWED_PREDICATE_READS.length >= 1);
    for (const r of REVIEWED_PREDICATE_READS) {
      const abs = join(PKG, r.file);
      assert.ok(server.units.has(abs), `${r.file} is not in the scan`);
      assert.ok(existsSync(join(PKG, r.pinnedBy)), `${r.pinnedBy} is named as the pin and does not exist`);
      assert.ok(r.why.length > 80, `${r.file}: the argument is missing`);
      const units = server.units.get(abs)!;
      const u = units.find((x) => x.code.trim().startsWith(r.unit));
      assert.ok(u, `${r.file}: ${r.unit} not found — remove or repoint the entry`);
      assert.deepEqual(predicateReadProblems(r, units, server.knownReadsOf(abs, u!), stringConstsIn(server.code.get(abs)!)), [], `${r.file} ${r.unit} is no longer a predicate read`);
      assert.equal(server.readers.get(abs)!.has(declaredSignature(u!.code)!.name), false, "a reviewed predicate is still a reader — the exemption is not applied");
    }
  });

  it("each entry's effect is EXACTLY its `declassifies` and `clears`: un-reviewed, those GET endpoints become history reads and those server units cross — nothing else", () => {
    const crossingsOf = (a: Analysis) => new Set(a.files.flatMap((f) => (allowed.has(f) ? [] : a.crossings(f).map((c) => `${relative(PKG, f)} :: ${c.unit}`))));
    const base = crossingsOf(server);
    for (const r of REVIEWED_PREDICATE_READS) {
      const without = serverAnalysis(new Map(), serverOpaqueReads, REVIEWED_PREDICATE_READS.filter((x) => x !== r));
      const ep = serverEndpoints(without);
      assert.deepEqual([...ep.reads].filter((p) => !endpoints.reads.has(p)).sort(), [...r.declassifies].sort(),
        `${r.file} ${r.unit}: the GET endpoints whose ONLY history read is this predicate changed — argue each new one in \`declassifies\`, or drop a stale one`);
      assert.deepEqual([...endpoints.reads].filter((p) => !ep.reads.has(p)), [], "un-reviewing a predicate REMOVED a read");
      assert.deepEqual([...ep.creates].sort(), [...endpoints.creates].sort(), "a predicate read changed the creation vocabulary");
      assert.deepEqual([...crossingsOf(without)].filter((c) => !base.has(c)).sort(), [...r.clears].sort(),
        "the SERVER crossings this predicate keeps green changed — review that each new unit carries nothing of the read into the Memory and pin it in `clears`, or drop a stale one");
    }
  });

  it("the false positive, reproduced and cleared: un-reviewed, MemoryDetailScreen (getMemory → addMemoryItem) crosses again, and every crossing that returns comes through a Memory endpoint (`clientMayClear`) alone", () => {
    const without = serverEndpoints(serverAnalysis(new Map(), serverOpaqueReads, []));
    assert.ok(without.reads.has("/memories/X"), "un-reviewed, GET /memories/X is not a history read — the false positive went away for another reason; re-check the entry");
    assert.equal(endpoints.reads.has("/memories/X"), false, "GET /memories/X is still classed as a conversation-history read");
    const back = clientViolations(clientAnalysis(new Map(), without));
    assert.ok(back.some((v) => v.startsWith(MEMORY_DETAIL) && v.includes("call:getMemory") && v.includes("call:addMemoryItem")), JSON.stringify(back));
    // The other declassified endpoints serve bytes or caption text of an object the CALLER names, which may be a
    // message's media. Their history classification was incidental, so it is kept as a tripwire: the review may clear
    // only crossings that come through an endpoint that serves Memories (`clientMayClear`). Through a media or caption endpoint: red.
    for (const r of REVIEWED_PREDICATE_READS) assert.deepEqual(r.clientMayClear.filter((x) => !r.declassifies.includes(x)), [], "clientMayClear names an endpoint the entry does not declassify"); const memoriesOnly = clientViolations(clientAnalysis(new Map(), { reads: new Set([...endpoints.reads, ...REVIEWED_PREDICATE_READS.flatMap((r) => r.clientMayClear)]), creates: endpoints.creates }));
    assert.deepEqual(back, memoriesOnly, "a client unit crosses through a media / caption endpoint the predicate declassified — review what it does with the object's bytes or captions");
  });

  it("mutation: decide made to hand the row out — a widened return type, an out-parameter, an inferred return — is refused", () => {
    assert.deepEqual(problemsIn(codeOf.get(MEDIA_ACCESS)!), [], "CONTROL: the real source holds");
    const widened = problemsIn(mutate(DECIDE, (u) => u.replace("): Promise<boolean> {", "): Promise<boolean | { thread_id: string; sender_id: string }> {")));
    assert.ok(widened.some((p) => p.startsWith("declares return type Promise<boolean | {")), JSON.stringify(widened));
    const outParam = problemsIn(mutate(DECIDE, (u) => u.replace(/,\n\)(?=: Promise<boolean> \{)/, ",\n  out: { row?: unknown },\n)")));
    assert.ok(outParam.some((p) => p.startsWith("parameter out:")), JSON.stringify(outParam));
    const inferred = problemsIn(mutate(DECIDE, (u) => u.replace("): Promise<boolean> {", ") {")));
    assert.ok(inferred.some((p) => p.includes("(none: inferred)")), JSON.stringify(inferred));
  });

  it("mutation: decide leaving something in module state, selecting what was said, reading a second history table, or no longer reading one, is refused", () => {
    // The production allow cache was retired. Plant a real module binding as
    // well as its write; calling an undeclared former cache is not a state leak.
    const stateSource = 'const leakedHistory = new Map<string, number>();\n' + mutate(DECIDE, (u) => u.replace("): Promise<boolean> {", "): Promise<boolean> {\n  leakedHistory.set(path, Date.now());"));
    const state = problemsIn(stateSource);
    assert.ok(state.includes("writes module-level state another unit can read"), JSON.stringify(state));
    const body = problemsIn(mutate(DECIDE, (u) => u.replace('.select("thread_id, sender_id, created_at")', '.select("thread_id, sender_id, created_at, body")')));
    assert.ok(body.some((p) => p.startsWith("selects ")), JSON.stringify(body));
    const second = problemsIn(mutate(DECIDE, (u) => u.replace("): Promise<boolean> {", '): Promise<boolean> {\n  const { data: tr } = await sc.from("message_translations").select("message_id").limit(1);')));
    assert.ok(second.some((p) => p.startsWith("reads message_translations,messages")), JSON.stringify(second));
    const none = problemsIn(mutate(DECIDE, (u) => u.replaceAll('.from("messages")', '.from("trips")')));
    assert.ok(none.includes("no longer reads conversation history — remove the entry"), JSON.stringify(none));
  });

  it("mutation: authorizeMediaAccess made to return a messages row of its own — GET /memories/X is a history read again and MemoryDetailScreen crosses (red)", () => {
    const mutated = mutate("export async function authorizeMediaAccess(", (u) => u.replace("): Promise<boolean> {",
      '): Promise<boolean | { row: unknown }> {\n  const { data: row } = await sc.from("messages").select("body").limit(1);\n  if (row) return { row };'));
    const ep = serverEndpoints(serverAnalysis(new Map([[MEDIA_ACCESS, mutated]])));
    assert.ok(ep.reads.has("/memories/X"), "a non-listed unit's own history read was not followed");
    assert.ok(clientViolations(clientAnalysis(new Map(), ep)).some((v) => v.startsWith(MEMORY_DETAIL)), "the client crossing did not return");
  });

  it("the exemption is per UNIT: another unit of mediaAccess.ts that reads messages is a reader", () => {
    const src = codeOf.get(MEDIA_ACCESS)! + '\nexport async function peekMessage(sc: SupabaseClient, id: string): Promise<boolean> { const { data } = await sc.from("messages").select("thread_id").eq("id", id); return Boolean(data); }\n';
    const a = serverAnalysis(new Map([[MEDIA_ACCESS, src]]));
    assert.equal(a.readers.get(MEDIA_ACCESS)!.has("peekMessage"), true, "a boolean helper beside the reviewed one is exempted too");
    assert.equal(a.readers.get(MEDIA_ACCESS)!.has("decide"), false, "CONTROL");
  });

  it("a planted crossing through a NON-listed boolean helper is caught; listing it clears only its seed — a direct read beside it, and its own creation, still count", () => {
    const helper = join(SRC, "lib/__t366_w5p_inThread.ts");
    const route = join(SRC, "routes/__t366_w5p_route.ts");
    const helperSrc = 'import type { SupabaseClient } from "@supabase/supabase-js";\nexport async function inThread(sc: SupabaseClient, id: string): Promise<boolean> { const { data } = await sc.from("messages").select("thread_id").eq("id", id).limit(1); return Boolean(data?.length); }';
    const routeSrc = (body: string) => [
      'import { executeMemoryCommand } from "../lib/memoryCommandBus.js";',
      'import { inThread } from "../lib/__t366_w5p_inThread.js";',
      'router.post("/w5p/:id", async (req, res) => {',
      body,
      '  await executeMemoryCommand(sc, { commandType: "CREATE_MEMORY", payload: req.body });',
      "});",
    ].join("\n");
    const listed: ReviewedPredicateRead = { file: "src/lib/__t366_w5p_inThread.ts", unit: "export async function inThread(", reads: ["messages"], selects: ["thread_id"], declassifies: [], clientMayClear: [], clears: [], why: "synthetic", pinnedBy: "src/test/telegraphConversationMemoryBoundary.test.ts" };
    const crossings = (body: string, list: readonly ReviewedPredicateRead[], h = helperSrc) =>
      serverAnalysis(new Map([[helper, h], [route, routeSrc(body)]]), serverOpaqueReads, list);
    const guarded = "  if (!(await inThread(sc, req.params.id))) return;";
    const planted = crossings(guarded, REVIEWED_PREDICATE_READS).crossings(route);
    assert.equal(planted.length, 1, "a boolean helper that reads messages, NOT reviewed, must still make its caller a reader");
    assert.ok(planted[0]!.reads.includes("call:inThread"), JSON.stringify(planted));
    assert.equal(crossings(guarded, [...REVIEWED_PREDICATE_READS, listed]).crossings(route).length, 0, "CONTROL: reviewed as a predicate, it no longer seeds");
    assert.deepEqual(predicateReadProblems(listed, unitsOf(helperSrc), ["messages"]), [], "CONTROL: the synthetic entry holds");
    assert.equal(crossings(`${guarded}\n  const { data } = await sc.from("messages").select("body");`, [...REVIEWED_PREDICATE_READS, listed]).crossings(route).length, 1, "a direct read beside the predicate still counts");
    const creating = helperSrc.replace("import type", 'import { executeMemoryCommand } from "./memoryCommandBus.js";\nimport type')
      .replace("return Boolean(data?.length); }", "await executeMemoryCommand(sc, { payload: data }); return Boolean(data?.length); }");
    assert.equal(crossings(guarded, [...REVIEWED_PREDICATE_READS, listed], creating).crossings(helper).length, 1, "a reviewed predicate that itself creates a memory still crosses");
  });
});

describe("T366 wave 5 correction — PIN for the reviewed composerTaskOutcome module state (REVIEWED_CLIENT_MODULE_STATE)", () => {
  it("the thread screen hands reportThreadSend only (id, the send result); reportThreadSend only deletes the hold; only holdRecipientPick sets it, with a user pick and a time", () => {
    const thread = stripComments(readFileSync(join(CLIENT, "app/messages/[id].tsx"), "utf8"));
    const calls = callArguments(thread, "reportThreadSend");
    assert.ok(calls.length >= 1, "the thread screen no longer reports a send — remove or re-review the entry");
    for (const args of calls) {
      assert.equal(args.length, 2, `reportThreadSend(${args.join(", ")}): the thread screen hands it more than (id, ok)`);
      assert.equal(args[0], "id");
      if (args[1] === "ok") assert.match(thread, /const res = await sendTypedFromChat\([^;]*\); const ok = res\.state === 'sent';/); // one yes or no of the send
      else assert.match(args[1]!, /^!*res\??\.ok$/, `reportThreadSend's second argument is not the send result: ${args[1]}`);
    }
    const mod = stripComments(readFileSync(join(CLIENT, "src/features/telegraph/composer/composerTaskOutcome.ts"), "utf8"));
    const units = codeUnits(mod);
    const report = units.find((u) => u.declares.includes("reportThreadSend"))!.code;
    assert.deepEqual([...report.matchAll(/\bheld\s*\.\s*(\w+)\s*\(/g)].map((m) => m[1]).sort(), ["delete", "delete", "get"], "reportThreadSend touches the hold other than reading and deleting it");
    assert.deepEqual(units.filter((u) => /\bheld\s*\.\s*set\s*\(/.test(u.code)).map((u) => u.declares[0]), ["holdRecipientPick"], "something other than holdRecipientPick sets the hold");
    assert.match(units.find((u) => u.declares.includes("holdRecipientPick"))!.code, /held\.set\(threadId, \{ served, at: now \}\)/);
    assert.match(mod, /const held = new Map<string, \{ served: ServedField; at: number \}>\(\);/, "the hold's shape changed — re-review what it carries");
    assert.match(units.find((u) => u.declares.includes("recipientServed"))!.code, /entities: \[\{ entityType: 'user', entityId: id \}\]/, "a recipient pick no longer names exactly one user");
  });
});

describe("T366 detector — a negated non-database `.from(` is not a read (Layover 165 release, fix lane B, 2026-10-20)", () => {
  // `!Array.from(xs)` captured its receiver as "!Array", which NON_DB_FROM_RECEIVER does not name, so the
  // detector seeded an UNRESOLVED read in services/airport/LayoverFeasibility.ts's namedReturnCorridorRisk
  // (`!Array.from(risk.contributingFactors)`), and every caller up to routes/safeReturn.ts's confirm handler
  // became a possible history reader beside its createSuggestedMemory. Nothing in that chain reads a table.
  it("a leading logical NOT does not turn Array/Buffer/Set.from into a database read", () => {
    for (const src of ["if (!Array.from(xs).every(ok)) return;", "const bad = !Buffer.from(raw).length;", "return !!Set.from(xs);"]) {
      assert.deepEqual(fromSites(src), [], src);
      assert.deepEqual(conversationReadsResolved(src, new Map()), [], src);
    }
  });

  it("CONTROL — a negated or non-null-asserted client read is still a read, resolved or not", () => {
    assert.deepEqual(fromSites("if (!db.from(table)) return;").map((s) => s.expr), ["table"]);
    assert.deepEqual(fromSites("const r = !sc!.from(table);").map((s) => s.expr), ["table"]);
    assert.deepEqual(fromSites('const r = await client!.from("messages").select("body");').map((s) => s.table), ["messages"]);
    assert.ok(conversationReadsResolved("const r = !sc.from(t);", new Map())[0]!.startsWith("?"), "an unresolved negated read still fails closed");
  });
});

describe("T366 release source-reference and recap controls", () => {
  it("a multiline RPC choice includes every creation branch", () => {
    const source = [
      "export async function dispatch(sc, command) {",
      " const fn = command.type === 'CREATE_MEMORY'",
      "   ? 'telegraph_memory_draft_execute' : command.type === 'CREATE_HIGHLIGHT'",
      "     ? 'submit_uploaded_highlight' : 'memory_kernel_execute';",
      " return sc.rpc(fn, command);",
      "}",
    ].join("\n");
    assert.deepEqual(memoryCreationsResolved(source, stringConstsIn(source), source).sort(),
      ["rpc:memory_kernel_execute", "rpc:telegraph_memory_draft_execute"]);
    assert.deepEqual(memoryCreationsResolved(source.replace("const fn =", "const another ="), stringConstsIn(source), source.replace("const fn =", "const another =")), ["rpc:?fn"]);
  });

  it("the shared post overlay opens the canonical source, and its Memory destination is a pressed save action", () => {
    const media = readFileSync(join(CLIENT, "src/features/telegraph/sharing/SharedMessageMedia.tsx"), "utf8");
    assert.match(media, /PostTakeover postId=\{projection\.objectId\}/);
    const sheet = readFileSync(join(CLIENT, "src/components/ShareSheet.tsx"), "utf8");
    assert.match(sheet, /PostSaveDestinationPanel[\s\S]*?postId=\{postId\}[\s\S]*?destination=\{mode\}/);
    const panel = readFileSync(join(CLIENT, "src/components/PostSaveDestinationPanel.tsx"), "utf8");
    assert.match(panel, /async function save\(\)/);
    assert.match(panel, /savePostToDestination\(postId, \{ \.\.\.intent, operationId: operation\.current\.id \}, owner\)/);
    assert.match(panel, /onPress=\{\(\) => void save\(\)\}/);
    assert.equal((panel.match(/savePostToDestination\(/g) ?? []).length, 1);
  });

  it("the postcard of the share sheet gets the post id alone and has nothing to press", () => {
    const sheet = stripComments(readFileSync(join(CLIENT, "src/components/ShareSheet.tsx"), "utf8"));
    assert.equal(sheet.split("<PostSharePreview postcard target={{ legacyPostId: postId }} active={visible} />").length, 2, "the postcard is given something else");
    assert.equal((sheet.match(/\bPostSharePreview\b/g) ?? []).length, 2, "one import and one element");
    const source = stripComments(readFileSync(join(CLIENT, "src/components/PostReferenceCard.tsx"), "utf8"));
    const from = source.indexOf("\n  if (postcard) {\n"), to = source.indexOf('\n  return <View style={s.card} testID="post-reference-card">');
    assert.ok(from > 0 && to > from, "the postcard no longer ends before the card that opens the post");
    const drawn = source.slice(from, to);
    // ImageGroup is the View that is read out as one: it has no press, and a screen reader can only load a failed picture again.
    assert.match(drawn, /\n {4}return <ImageGroup style=\{s\.postcard\} /);
    assert.match(drawn, /\n {4}<\/ImageGroup>;\n {2}\}\s*$/, "the postcard can fall through to the card that opens the post");
    assert.deepEqual([...new Set([...drawn.matchAll(/<([A-Z]\w*)/g)].map((m) => m[1]))].sort(), ["ImageGroup", "MediaPoster", "ShimmerBox", "Text", "TicketTear", "View"], "something new is drawn on the postcard");
    assert.doesNotMatch(drawn, /\bon[A-Z]\w*\s*=|\bopen\s*\(|\bsetOpened\b|\{\s*\.\.\./, "the postcard can be pressed");
    const group = /export function ImageGroup\([\s\S]*?\n\}\n/.exec(readFileSync(join(CLIENT, "src/components/ui/ImagePressable.tsx"), "utf8"));
    assert.ok(group && !/Pressable\b(?!\.tsx)|onPress|onLongPress/.test(group[0]), "the group around the postcard can be pressed");
  });

  it("a recap draft requires a selected live message and an explicit save press", () => {
    const recap = readFileSync(join(CLIENT, "src/features/telegraph/memory/RecapCurationScreen.tsx"), "utf8");
    assert.match(recap, /choices\?\.items\.find\(item => item\.messageId === selected\)/);
    assert.match(recap, /if \(!current\(\) \|\| !owner \|\| !selected \|\| !chosen \|\| locked\.current \|\| draft\) return/);
    assert.match(recap, /saveMessageAsMemoryDraft\(selected, undefined, \{ owner, signal: controller\.current\?\.signal, isCurrent: activity\.isCurrent \}\)/);
    assert.match(recap, /onPress=\{\(\) => void save\(\)\}/);
    assert.equal((recap.match(/saveMessageAsMemoryDraft\(/g) ?? []).length, 1);
  });
});

describe("T366 reviewed channels used by direct and group conversations", () => {
  const source = (file: string) => stripComments(readFileSync(join(CLIENT, file), "utf8"));

  it("only the current receipt page supplies reader faces and only the thread ID selects preferences", () => {
    for (const [file, id] of [["app/messages/[id].tsx", "id"], ["src/components/GroupChatScreen.tsx", "thread?.id"]] as const) {
      const screen = source(file);
      assert.deepEqual(callArguments(screen, "useReaderAvatars"), [["readState.readerFaces"]], file);
      assert.deepEqual(callArguments(screen, "useThreadPreferences"), [[id]], file);
    }
    const preferences = source("src/features/telegraph/translation/useThreadPreferences.ts");
    assert.match(preferences, /thread_preferences:v2:\$\{JSON\.stringify\(\[userId, threadId\]\)\}/);
    assert.doesNotMatch(preferences, /thread_ai_hidden:|thread_translation:/);
    const avatars = source("src/features/telegraph/lifecycle/useReaderAvatars.ts");
    assert.doesNotMatch(avatars, /useSyncExternalStore|publishReaderFaces/);
  });

  it("a private hide can refresh menus without passing any payload to the subscriber", () => {
    const event = source("src/services/eventMenuEvidence.ts");
    const revision = source("src/services/eventMenuRevision.ts");
    assert.match(event, /kind === 'hide' && owner\.isCurrent\(\)\) invalidateEventMenus\(\)/);
    assert.match(revision, /let revision = 0;/);
    assert.match(revision, /const snapshot = \(\) => revision;/);
    assert.match(revision, /function invalidateEventMenus\(\)\s*\{\s*revision\+\+;\s*for \(const listener of listeners\) listener\(\);\s*\}/);
  });
});

it("T366 detects a Compass memory commit fed by conversation history", () => {
  const unit = [
    'router.post("/test", async (req, res) => {',
    '  const { data } = await sc.from("messages").select("body");',
    '  await sc.rpc("compass_commit_memory", { p_item: data[0] });',
    "});",
  ].join("\n");
  const crossings = crossingsInFile(stripComments(unit), new Set());
  assert.equal(crossings.length, 1);
  assert.deepEqual(crossings[0]!.reads, ["messages"]);
  assert.deepEqual(crossings[0]!.creates, ["rpc:compass_commit_memory"]);
});

/**
 * CB94 — the pin of the StoryViewer entry in REVIEWED_CLIENT_JSX_NON_FLOWS. Its argument: saveToHighlight gets the
 * story id alone, from the owner's own press, and the viewer reads nothing of a chat but one yes or no. The entry
 * covers the whole unit, so this names everything else that would make it untrue. Empty = the argument holds.
 */
function storyViewerProblems(viewer: string, service: string, card: string): string[] {
  const out: string[] = [];
  const code = stripComments(viewer);
  const units = codeUnits(code);
  const session = units.find((u) => u.declares.includes("StorySession"))?.code ?? "";
  const uses = (text: string, name: string) => text.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
  const saves = callArguments(code, "saveToHighlight");
  if (JSON.stringify(saves) !== JSON.stringify([["storyId"]])) out.push(`saveToHighlight is called with ${JSON.stringify(saves)}`);
  // One import and one call: no alias, no reference handed to something else.
  if (uses(code, "saveToHighlight") !== 2) out.push("saveToHighlight is referred to other than by its import and its one call");
  const save = /async function saveCurrentToHighlight\(\) \{([\s\S]*?)\n {2}\}/.exec(session)?.[1] ?? "";
  if (!/const storyId = current\.id;[\s\S]*await saveToHighlight\(storyId\)/.test(save) || uses(save, "storyId") !== 6) out.push("the saved id is not simply the id of the story on the screen");
  if (uses(code, "saveCurrentToHighlight") !== 2 || !/onPress=\{(?:\(\) => \{ void saveCurrentToHighlight\(\); \}|\(\) => void saveCurrentToHighlight\(\)|saveCurrentToHighlight)\}/.test(session)) out.push("the save does not come from one press");
  // The conversation side: these two modules and these two names, and nothing that lists or opens a chat's messages.
  const chat = moduleLinks(code, (spec) => spec).imports.filter((i) => /messag|telegraph|conversation|thread|chat|storyReply/i.test(i.target ?? ""))
    .flatMap((i) => i.namespace ? [`* as ${i.namespace}`] : i.bindings.map((b) => b.exported)).sort();
  if (JSON.stringify(chat) !== JSON.stringify(["sendStoryReply", "tellNotSent"])) out.push(`the viewer takes ${chat.join(", ")} from the conversation side`);
  const reply = codeUnits(stripComments(service)).find((u) => u.declares.includes("saveToHighlight"))?.code ?? "";
  if (!/function saveToHighlight\(storyId: string\)/.test(reply) || !/method: 'POST', body: \{\}/.test(reply)) out.push("saveToHighlight takes or sends more than the story id");
  if (!/export async function chatIsEncrypted\([^)]*\): Promise<boolean \| null> \{/.test(stripComments(card))) out.push("chatIsEncrypted answers more than yes, no or unknown");
  return out;
}

describe("T366 CB94 — PIN for the reviewed StoryViewer unit: a Highlight gets the story id and nothing of a chat", () => {
  const read = (file: string) => readFileSync(join(CLIENT, file), "utf8");
  const viewer = read("src/components/StoryViewer.tsx");
  const service = read("src/services/stories.ts");
  const card = read("src/features/telegraph/sharing/sendSharedCard.ts");
  const change = (source: string, from: string, to: string) => {
    assert.ok(source.includes(from), `the counter-example no longer applies: ${from}`);
    return source.replace(from, to);
  };

  it("holds for the viewer as it is", () => {
    assert.deepEqual(storyViewerProblems(viewer, service, card), []);
  });

  it("COUNTER-CHECK: fails as soon as anything but the story id could reach a Highlight", () => {
    const CALL = "saveToHighlight(storyId)";
    const mutants: Record<string, [string, string, string]> = {
      "a second argument": [change(viewer, CALL, "saveToHighlight(storyId, replyText)"), service, card],
      "another value in its place": [change(viewer, CALL, "saveToHighlight(replyText)"), service, card],
      "the id replaced on the way": [change(viewer, `await ${CALL}`, `await (storyId = replyText, ${CALL})`), service, card],
      "a second call": [change(viewer, "say(storyId, res.ok ? 'Reaction sent'", "void saveToHighlight(emoji); say(storyId, res.ok ? 'Reaction sent'"), service, card],
      "an alias": [change(viewer, "async function react(", "const keep = saveToHighlight;\n  async function react("), service, card],
      "a save without a press": [change(viewer, "async function react(", "useEffect(() => { void saveCurrentToHighlight(); }, []);\n  async function react("), service, card],
      "the messages of a chat": [change(viewer, "import { sendStoryReply }", "import { getThreadMessages } from '../services/messaging.ts';\nimport { sendStoryReply }"), service, card],
      "a wider service": [viewer, change(service, "saveToHighlight(storyId: string)", "saveToHighlight(storyId: string, note?: string)"), card],
      "a check that answers with content": [viewer, service, change(card, "Promise<boolean | null> {", "Promise<{ last: string } | null> {")],
    };
    for (const [name, sources] of Object.entries(mutants)) assert.notDeepEqual(storyViewerProblems(...sources), [], name);
  });
});

describe("T366 — a conversation unit that hands data to a function of its own file", () => {
  const cache = join(CLIENT, "src/lib/__t366_own_cache.ts");
  const card = join(CLIENT, "src/components/__t366_own_Card.tsx");
  const scan = (read: string, helper: string, call = "keep(r.data)") => writtenChannels(clientAnalysis(new Map([
    [cache, "const last = new Map();\nexport function rememberLast(v) { last.set('last', v); }\nexport function peekLast(k) { return last.get(k); }"],
    [card, [
      "import { getThreadMessages } from '../services/messaging.ts';",
      "import { getMyTrips } from '../services/trips.ts';",
      "import { rememberLast, peekLast } from '../lib/__t366_own_cache.ts';",
      "let own = null;",
      helper,
      `export default function Card({ id }) { useEffect(() => { void ${read}(id).then((r) => ${call}); }, []); return null; }`,
    ].join("\n")],
  ])));
  const cached = (x: ReturnType<typeof writtenChannels>) => x.moduleState.find((m) => m.file === "src/lib/__t366_own_cache.ts")?.items;

  it("is followed to module state, through one or more such functions", () => {
    assert.deepEqual(cached(scan("getThreadMessages", "const keep = (v) => rememberLast(v);")), ["rememberLast"]);
    assert.deepEqual(cached(scan("getThreadMessages", "function keep(v) { return hold(v); }\nfunction hold(v) { rememberLast(v); }")), ["rememberLast"]);
  });

  it("is followed to its own module state and to device storage", () => {
    const x = scan("getThreadMessages", "function keep(v) { own = v; void AsyncStorage.setItem('last', String(v)); }");
    assert.deepEqual(x.moduleState.find((m) => m.file === "src/components/__t366_own_Card.tsx")?.items, ["self:keep"]);
    assert.deepEqual(x.storage.find((m) => m.file === "src/components/__t366_own_Card.tsx")?.items, ["AsyncStorage.setItem('last', String(v))"]);
  });

  it("CONTROL: a unit that reads no conversation, a function that gets no data, and one that only reads are not named", () => {
    assert.equal(cached(scan("getMyTrips", "const keep = (v) => rememberLast(v);")), undefined);
    assert.equal(cached(scan("getThreadMessages", "const keep = () => rememberLast(1);", "keep()")), undefined);
    assert.equal(cached(scan("getThreadMessages", "const keep = (v) => peekLast(v);")), undefined);
  });

  it("an arrow after a name is not a write to it", () => {
    assert.equal(w5mb.stateWriteRe("waits").test("const isWait = (why): why is keyof typeof waits=>why in waits;"), false);
    assert.equal(w5mb.stateWriteRe("waits").test("waits=why"), true);
  });
});

/**
 * Roadmap 313 — the pin of the GroupChatScreen entry in REVIEWED_CLIENT_JSX_NON_FLOWS. Its argument: a card in a group
 * chat hands the post overlay the id of the shared post, which of its media was tapped and the playback position, and the
 * overlay reads the post itself by that id. Names everything that would make it untrue. Empty = the argument holds.
 */
type GroupCardSources = { group: string; card: string; object: string; media: string; takeover: string; detail: string };
const GROUP_CARD_FILES: GroupCardSources = {
  group: "src/components/GroupChatScreen.tsx", card: "src/components/PostCardMessage.tsx", object: "src/features/telegraph/sharing/PortavaObjectMessage.tsx",
  media: "src/features/telegraph/sharing/SharedMessageMedia.tsx", takeover: "src/components/PostTakeover.tsx", detail: "app/post/[id].tsx",
};
function groupCardProblems(sources: GroupCardSources): string[] {
  const out: string[] = [];
  const s = Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, stripComments(v).replace(/\s+/g, " ")])) as GroupCardSources;
  const uses = (text: string, name: string) => text.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
  /** Every element of this name, whole. `=>` inside an attribute does not end it. */
  const elements = (text: string, name: string) => [...text.matchAll(new RegExp(`<${name}\\b(?:=>|[^>])*>`, "g"))].map((m) => m[0]);
  const expect = (what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: ${JSON.stringify(got)}`); };

  // The second one only asks whether there is a card: isApart keeps a yes or no, and is asked of two neighbors in the list.
  expect("sharedCard is given", callArguments(s.group, "sharedCard"), [["m", "mine", "thread?.id ?? null"], ["m", "false", "null"]]);
  expect("sharedCard is named", uses(s.group, "sharedCard"), 3);
  expect("isApart is", /const isApart = (.*?;)/.exec(s.group)?.[1], "(m: Message) => m.msgType === 'system' && !m.deleted && !sharedCard(m, false, null);");
  expect("isApart is asked of", callArguments(s.group, "isApart"), [["a"], ["b"]]);
  expect("isApart is named", uses(s.group, "isApart"), 3);
  const own = codeUnits(stripComments(sources.group)).find((u) => u.declares.includes("sharedCard"))?.code.replace(/\s+/g, " ") ?? "";
  expect("sharedCard draws", [...own.matchAll(/<([A-Z]\w*) [^>]*>/g)].map((m) => m[0]),
    ["<MeetupCard payload={meetup} mine={mine} />", "<DiscoveryCardMessage {...props} />", "<PostCardMessage {...props} />", "<CompassCardMessage {...props} />"]);
  expect("a card is given", /const props = (\{[^}]*\})/.exec(own)?.[1], "{ body: m.body ?? '', mine, threadId, messageId: m.id, serverCard: m.card ?? null }");
  expect("the reference card is given", elements(s.group, "PortavaObjectMessage"), ["<PortavaObjectMessage body={m.body ?? null} mine={mine} threadId={thread?.id ?? null} messageId={m.id} />"]);

  expect("the post card hands on", elements(s.card, "SharedPostMediaMessage"), ['<SharedPostMediaMessage projection={p} messageId={messageId} caption={payload.caption} width={width} testID="post-card-live" />']);
  expect("the reference card hands on", [...elements(s.object, "SharedPostMediaMessage"), ...elements(s.object, "SharedMessageMedia")],
    ['<SharedPostMediaMessage projection={projection} messageId={messageId} caption={parsed.caption} width={width} testID="telegraph-portava-object-card" />', "<SharedMessageMedia key={projection.objectId} projection={projection} messageId={messageId} flush />"]);
  expect("the media is given", elements(s.media, "SharedMessageMedia"), ["<SharedMessageMedia key={projection.objectId} projection={projection} messageId={messageId} height={196} />"]);
  expect("the overlay is given", elements(s.media, "PostTakeover"),
    ["<PostTakeover postId={projection.objectId} initialMediaUri={original ?? undefined} initialPositionMillis={position.current} onPositionChange={value => { position.current = value; }} onClose={() => setOpen(false)} />"]);

  const props = /export interface PostTakeoverProps \{(.*?)\} export function/.exec(s.takeover)?.[1] ?? "";
  expect("the overlay takes", [...props.replace("(position: number)", "()").matchAll(/(\w+)\??: /g)].map((m) => m[1]).sort(),
    ["authorizedMedia", "initialMediaUri", "initialPositionMillis", "onClose", "onPositionChange", "postId"]);
  expect("the overlay hands on", elements(s.takeover, "PostDetailContent"), ["<PostDetailContent key={JSON.stringify([scope, userId, postId])} id={postId} onClose={onClose} {...playback} />"]);

  expect("the post is read by", callArguments(s.detail, "getPostById"), [["id"]]);
  expect("the post on the screen is", callArguments(s.detail, "setPost").map((a) => a[0]).filter((a) => a !== "null"), ["result.data"]);
  // The element holds another one (the note of a post taken down), where `elements` would end it: so it is compared whole.
  expect("the playback choice goes to", s.detail.split("<PostDetailCard onHeroLayout={onHeroLayout} notice={isOwnPost && post.postStatus === 'private' ? <TakenDownNote postId={post.id} /> : null} post={post} commentCount={commentCount} takeover={!!onClose} onCommentCountChange={setCommentCount} {...playback} />").length - 1, 1);
  expect("the post card is named", uses(s.detail, "PostDetailCard"), 2);
  // Its third use: how many pictures there are decides the color of the clock. They are counted and go nowhere.
  expect("the playback choice is named", uses(s.detail, "playback"), 3);
  expect("the pictures are", /const pictures = (.*?;)/.exec(s.detail)?.[1], "playback.authorizedMedia ?? [...(post?.media ?? []), ...(post?.mediaUrls ?? [])];");
  expect("the pictures are only counted", [uses(s.detail, "pictures"), (s.detail.match(/\bpictures\.length === 0/g) ?? []).length], [2, 1]);
  expect("the tapped media is only compared", (s.detail.match(/=== initialMediaUri\b/g) ?? []).length, uses(s.detail, "initialMediaUri") - 2);
  expect("a save is given", [...elements(s.detail, "ShareSheet"), ...elements(s.detail, "SaveOwnPostToMemorySheet")],
    ["<ShareSheet visible={shareOpen} postId={post.id} onClose={() => setShareOpen(false)} />", "<SaveOwnPostToMemorySheet visible={saveToMemoryOpen} post={post} viewerId={userId} onClose={() => setSaveToMemoryOpen(false)} />"]);
  return out;
}

describe("T366 roadmap 313 — PIN for the cards of a group chat: a memory gets the shared post and nothing of the chat", () => {
  const real = Object.fromEntries(Object.entries(GROUP_CARD_FILES).map(([k, f]) => [k, readFileSync(join(CLIENT, f), "utf8")])) as GroupCardSources;

  it("holds for the screens as they are", () => {
    assert.deepEqual(groupCardProblems(real), []);
  });

  it("of the cards that sharedCard draws, only the post card can lead to a memory", () => {
    const client = clientAnalysis();
    const group = join(CLIENT, GROUP_CARD_FILES.group);
    const creators = client.linksOf(group).imports.flatMap((i) => i.target ? i.bindings.filter((b) => client.creators.get(i.target!)?.has(b.exported)).map((b) => b.local) : []);
    assert.deepEqual(creators.sort(), ["PortavaObjectMessage", "PostCardMessage"]);
  });

  it("COUNTER-CHECK: fails as soon as anything else could travel with the post", () => {
    const mutants: Record<string, [keyof GroupCardSources, string, string]> = {
      "the messages handed to sharedCard": ["group", "sharedCard(m, mine, thread?.id ?? null)", "sharedCard({ ...m, body: allMessages }, mine, thread?.id ?? null)"],
      "a message kept by isApart": ["group", "&& !sharedCard(m, false, null);", "&& !keep(m, sharedCard(m, false, null));"],
      "isApart asked of more than one message": ["group", "&& !isApart(a) && !isApart(b)", "&& !isApart(a) && !isApart({ ...b, body: allMessages })"],
      "a further prop of a card": ["group", "serverCard: m.card ?? null }", "serverCard: m.card ?? null, history: m }"],
      "another card": ["group", "<CompassCardMessage {...props} />", "<RecapCard {...props} />"],
      "the note handed to the media": ["media", "<SharedMessageMedia key={projection.objectId} projection={projection}", "<SharedMessageMedia key={projection.objectId} note={caption} projection={projection}"],
      "the note handed to the overlay": ["media", "<PostTakeover postId={projection.objectId}", "<PostTakeover note={caption} postId={projection.objectId}"],
      "a wider overlay": ["takeover", "postId: string;", "postId: string; note?: string;"],
      "the overlay's choice handed to a save": ["detail", "<ShareSheet visible={shareOpen}", "<ShareSheet {...playback} visible={shareOpen}"],
      "the overlay's choice handed to a note": ["detail", "<TakenDownNote postId={post.id} />", "<TakenDownNote postId={post.id} media={playback} />"],
      "the pictures kept": ["detail", "const pictures = playback.authorizedMedia", "keep(playback); const pictures = playback.authorizedMedia"],
      "the pictures handed on": ["detail", "pictures.length === 0", "keep(pictures).length === 0"],
      "the tapped media kept": ["detail", "const firstMediaItem =", "keep(initialMediaUri); const firstMediaItem ="],
    };
    for (const [name, [file, from, to]] of Object.entries(mutants)) {
      assert.ok(real[file].includes(from), `the counter-example no longer applies: ${name}`);
      assert.notDeepEqual(groupCardProblems({ ...real, [file]: real[file].replace(from, to) }), [], name);
    }
  });
});

describe("T366 — PIN for the reviewed snapshotCacheUtils and deviceTiming module state (REVIEWED_CLIENT_MODULE_STATE)", () => {
  const read = (file: string) => stripComments(readFileSync(join(CLIENT, file), "utf8"));

  it("snapshotCacheUtils keeps a count of its writes and nothing else", () => {
    const units = codeUnits(read("src/hooks/snapshotCacheUtils.ts"));
    assert.deepEqual(w5mb.moduleStateBindings(units), ["writes"]);
    const code = units.map((u) => u.code).join("\n");
    assert.match(code, /let writes = 0;/);
    assert.equal((code.match(/\bwrites\b/g) ?? []).length, (code.match(/\bwrites\+\+;/g) ?? []).length + 2, "the count is used other than by its declaration, its increments and its one reader");
    assert.match(code, /export const _snapshotWrites = \(\): number => writes;/);
    assert.deepEqual(callArguments(read("app/(tabs)/trips.tsx"), "_clearSnapshot"), [["AsyncStorage", "'trips'", "userId"]]);
  });

  it("deviceTiming keeps names of screens and times, and the inbox and the conversation hand over nothing else", () => {
    const mod = read("src/lib/perf/deviceTiming.ts");
    assert.deepEqual(w5mb.moduleStateBindings(codeUnits(mod)).sort(), ["rows", "writing"]);
    assert.match(mod, /export function recordScreen\(screen: string, open: ScreenTiming\['open'\], source: ScreenTiming\['source'\], startedAt: number\): void \{\s*if \(!deviceTimingOn\(\) /);
    assert.match(mod, /const row = \{ launch, screen, open, source, ms: now - startedAt, sinceJsMs: now - launch \};/);
    assert.deepEqual(callArguments(mod, "append"), [["row"]]);
    assert.deepEqual(callArguments(read("src/hooks/useMessaging.ts"), "recordScreen"),
      [["'Inbox'", "'cold'", "'saved'", "mountedAtRef.current"], ["'Conversation'", "'cold'", "'saved'", "mountedAtRef.current"]]);
  });

  it("covers keeps how to close the sheets that are open now, and takes each one out again", () => {
    const mod = read("src/lib/covers.ts");
    assert.deepEqual(w5mb.moduleStateBindings(codeUnits(mod)), ["covers"]);
    assert.match(mod, /type Cover = \{ back: \(\) => void;\s*mayGo\?: \(\) => Promise<boolean> \};/);
    assert.deepEqual(callArguments(mod, "covers.push"), [["cover"]]);
    assert.match(mod, /const cover = \{ back, mayGo \};/);
    assert.match(mod, /return \(\) => \{ const at = covers\.indexOf\(cover\); if \(at !== -1\) covers\.splice\(at, 1\); \};/);
    assert.doesNotMatch(mod, /export (const|let|function) covers\b/, "nobody outside reads the list");
  });
});

describe("T366 — the restored viewer clears only its login attempt", () => {
  it("accepts a viewer ID and navigation callback and cannot park conversation data", () => {
    const read = (name: string) => stripComments(readFileSync(join(CLIENT, name), "utf8"));
    const mod = read("src/lib/postAuthRedirect.ts");
    const units = codeUnits(mod);
    assert.deepEqual(w5mb.moduleStateBindings(units).sort(), ["login", "pending"]);
    const viewer = units.find((u) => u.declares.includes("routeSignedInViewer"));
    assert.ok(viewer);
    assert.match(mod, /type SignInRoute = \{ userId: string; onboarding: boolean \};/);
    assert.equal(w5mb.unitWritesState(viewer, ["pending"]), false);
    assert.equal(w5mb.unitWritesState(viewer, ["login"]), true);
    assert.match(viewer.code, /if \(!mounted \|\| login !== attempt\) return;\s*login = null;/);
    assert.equal((viewer.code.match(/\blogin\b/g) ?? []).length, 3, "only capture, compare and clear the attempt");
    assert.equal((viewer.code.match(/\battempt\b/g) ?? []).length, 4, "only read the current attempt and wait for its decision");
    for (const screen of ["app/(auth)/sign-in.tsx", "app/(tabs)/_layout.tsx"]) {
      assert.deepEqual(callArguments(read(screen), "routeSignedInViewer"), [["userId", "path => router.replace(path as any)"]]);
    }
  });
});

/**
 * The pins of the entries that came with the redesign of 2026-12 in REVIEWED_CLIENT_SHARED_STORES and
 * REVIEWED_CLIENT_MODULE_STATE. Each names everybody who writes the channel, in the whole app, and what they hand in.
 */
type ChannelSource = (file: string) => string;
/**
 * Every call of `name`, an export of `home`, in the whole app, as [file, ...arguments]. Another way to get hold of it is a
 * row of its own, so it cannot pass unseen: the whole module, another name for it, the function handed on as a value.
 */
function channelCalls(all: readonly string[], source: ChannelSource, home: string, name: string): string[][] {
  const whole = new RegExp(`(?:\\*(?:\\s+as\\s+\\w+)?\\s+from|\\b(?:import|require)\\s*\\()\\s*["'][^"']*\\b${home.replace(/^.*\/|\.\w+$/g, "")}(?:\\.\\w+)?["']`);
  return all.flatMap((f) => {
    const code = source(f), calls = callArguments(code, name), uses = code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;
    // Named once where it is declared; elsewhere once in the import and once in every call.
    const plain = f === home ? uses === 1 : uses === 0 || (calls.length > 0 && uses === calls.length + 1);
    return [...(whole.test(code) ? [[f, `all of ${home}`]] : []), ...(plain ? [] : [[f, `${name} other than called`]]), ...calls.map((a) => [f, ...a])];
  });
}
/** What is kept until a person has signed in. Empty = only the address of a page, with the id of that page. */
function signInPageProblems(all: readonly string[], source: ChannelSource): string[] {
  const HOME = "src/lib/postAuthRedirect.ts", out: string[] = [];
  const expect = (what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: ${JSON.stringify(got)}`); };
  /** What a call hands over: the text itself, or everything that the name is ever given in that file. */
  const written = channelCalls(all, source, HOME, "setPostAuthRedirect").flatMap(([f, ...args]) => {
    const [arg] = args;
    if (args.length !== 1 || !/^[A-Za-z_$][\w$]*$/.test(arg!)) return [args.join(", ")];
    const code = source(f!), given = [...code.matchAll(new RegExp(`\\b${arg} = ([^;]*);`, "g"))].map((m) => m[1]!);
    const asParameter = new RegExp(`\\b${arg}\\b[^(){};=]*[)}\\s]*=>|\\bfunction\\b[^()]*\\([^()]*\\b${arg}\\b`).test(code);
    return given.length === 0 || asParameter ? [`${f}: ${arg}`] : given;
  });
  expect("kept until the person has signed in", [...new Set(written)].sort(), [
    // The second `here` of the event page: a yes or no about its reminder, in a function of its own.
    "!!upcoming && await eventAlertHere(upcoming.id)",
    "'/post/' + encodeURIComponent(id ?? '')",
    "'/stories'",
    "`/event/${encodeURIComponent(id ?? '')}${typeof shareToken === 'string' ? `?share=${encodeURIComponent(shareToken)}` : ''}`",
    "`/highlights/${encodeURIComponent(id)}`",
    "`/invite/${encodeURIComponent(token)}`",
    "`/memory/${encodeURIComponent(id)}`",
    "`/postcard/${encodeURIComponent(id ?? '')}`",
    "`/stamp/${encodeURIComponent(stampId)}`",
    "`/trip/${encodeURIComponent(id ?? '')}`",
  ]);
  expect("who opens it", channelCalls(all, source, HOME, "routeSignedInViewer").map(([, ...args]) => args.join(", ")), ["userId, path => router.replace(path as any)", "userId, path => router.replace(path as any)"]);
  const redirect = source(HOME);
  expect("module state", w5mb.moduleStateBindings(codeUnits(redirect)).sort(), ["login", "pending"]);
  expect("the page is", [...redirect.matchAll(/\bpending(?:: [^=]*)? = ([^;]*);/g)].map((m) => m[1]), ["null", "isSafeInAppPath(path) ? { path, at: now } : null", "null", "null"]);
  expect("the sign-in is", [...redirect.matchAll(/\blogin(?:: [^;]*;[^;]*\})?(?: \| null)? = ([^;]*);/g)].map((m) => m[1]), ["null", "null", "attempt", "null"]);
  expect("a sign-in holds", /type SignInRoute = (\{[^}]*\});/.exec(redirect)?.[1], "{ userId: string; onboarding: boolean }");
  return out;
}
/** What the person hid. Empty = only a category or a hashtag of a suggested card, from their own press. */
function hiddenChoiceProblems(all: readonly string[], source: ChannelSource): string[] {
  const HOME = "src/services/hiddenChoices.ts", ROWS = "src/components/compass/useHideRows.ts", TOAST = "src/components/compass/HiddenChoiceToast.tsx", PAGE = "app/compass-preferences.tsx";
  const out: string[] = [];
  const expect = (what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: ${JSON.stringify(got)}`); };
  expect("hideChoice is given", channelCalls(all, source, HOME, "hideChoice"), [[ROWS, "'topic'", "slug"], [ROWS, "'category'", "category"]]);
  expect("showAgain is given", channelCalls(all, source, HOME, "showAgain"), [[PAGE, "'category'", "cat"], [PAGE, "'topic'", "tag"]]);
  expect("dismissHiddenNotice is given", channelCalls(all, source, HOME, "dismissHiddenNotice"), [[TOAST, "id"], [TOAST, "id"]]);
  const store = source(HOME), rows = source(ROWS);
  expect("what can write it", codeUnits(store).filter((u) => /^export\b/.test(u.code.trim()) && /\b(?:set|change|learn|save|undoHide)\(/.test(u.code)).flatMap((u) => u.declares).sort(), ["_resetHiddenChoices", "dismissHiddenNotice", "hideChoice", "showAgain"]);
  expect("it holds", /interface State (\{[^}]*\})/.exec(store)?.[1]?.replace(/\s+/g, " "), "{ viewer: string | undefined; category: ReadonlySet<string>; topic: ReadonlySet<string>; tapped: ReadonlyMap<string, number>; notice: HiddenNotice | null }");
  expect("a notice holds", /export interface HiddenNotice (\{[^}]*\})/.exec(store)?.[1], "{ id: number; text: string; undo?: () => void }");
  expect("a topic is", [...rows.matchAll(/const topics = ([^;]*);/g)].map((m) => m[1]), ["[...new Set((card.topics ?? []).map(choiceSlug).filter(Boolean))]"]);
  expect("a category is", [...rows.matchAll(/const category = ([^;]*);/g)].map((m) => m[1]), ["hideableCategory(card.category)"]);
  expect("a card hands in", /export interface HideableCard (\{[^}]*\})/.exec(source("src/types/hideableCard.ts"))?.[1], "{ category?: string | null; topics?: readonly string[] | null }");
  expect("a conversation offers it", all.filter((f) => /^app\/messages\/|\/features\/telegraph\/|Message\.tsx$|\/GroupChatScreen|\/TelegraphInbox|\/CompassTelegraphTray/.test(f) && /\b(?:HideableCard|HideCardMenu|useHideRows|hideable)\b/.test(source(f))), []);
  return out;
}
/** The pictures of places a person reported. Empty = kept are ids and the address of a picture that a place card shows. */
function pictureReportProblems(all: readonly string[], source: ChannelSource): string[] {
  const HOME = "src/components/visuals/ImageReportSheet.tsx", BADGE = "src/components/visuals/ImageSourceBadge.tsx", out: string[] = [];
  const expect = (what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: ${JSON.stringify(got)}`); };
  const report = source(HOME);
  expect("module state", w5mb.moduleStateBindings(codeUnits(report)), ["_reported"]);
  expect("it keeps", callArguments(report, "_reported.add"), [["key"]]);
  expect("a key is", [...report.matchAll(/\bkey\s+= ([^;]*);/g)].map((m) => m[1]), ["reportKey(placeId, imageUrl)"]);
  expect("a key is made of", /function reportKey\([^)]*\)[^{]*\{\s*return ([^;]*);/.exec(report)?.[1], "`${currentAccountKey()}|${placeId}|${imageUrl}`");
  const drawn = (what: string) => all.flatMap((f) => [...source(f).matchAll(new RegExp(`<${what}\\b(?:=>|[^>])*>`, "g"))].map((m) => [f, / placeId=(\{[^}]*\})/.exec(m[0]!.replace(/\s+/g, " "))?.[1] ?? "", / imageUrl=(\{[^}]*\})/.exec(m[0]!.replace(/\s+/g, " "))?.[1] ?? "", /\{\s*\.\.\./.test(m[0]!) ? "and more" : ""]));
  expect("who draws the report", drawn("ImageReportSheet"), [[BADGE, "{placeId}", "{imageUrl}", ""]]);
  // The other badges, the ticket of an event among them, name neither a place nor a picture: they offer no report.
  expect("who names a picture to report", drawn("ImageSourceBadge").filter(([, ...given]) => given.some(Boolean)), [
    ["src/components/discovery/PlaceCard.tsx", "{place.id}", "{resolved?.url ?? undefined}", ""],
    ["src/components/discovery/PlaceDetailSheet.tsx", "{place.id}", "{resolvedSheet?.url ?? undefined}", ""],
    ["src/components/map/MapEntityPreviewCard.tsx", "{place.id}", "{resolvedPreview?.url ?? undefined}", ""],
    ["src/components/search/SearchResultCard.tsx", "{result.id}", "{resolvedUrl}", ""],
  ]);
  return out;
}
/** What the reviewed argument of the Watch controls needs to stay true. Empty = it holds. `all`: every file of the app. */
function watchControlProblems(all: readonly string[], source: ChannelSource): string[] {
  const out: string[] = [];
  const expect = (what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: ${JSON.stringify(got)}`); };
  const HOME = "src/components/media/WatchVideoControls.tsx", CELL = "src/components/media/WatchVideoCell.tsx";
  const mod = source(HOME);
  expect("module state", w5mb.moduleStateBindings(codeUnits(mod)).sort(), ["outOfSight", "slots"]);
  expect("hand is called with", callArguments(mod, "hand"), [["id", "part", "React.Children.toArray(children)"], ["id", "part", "null"]]);
  expect("hand is called only with an id", (mod.match(/if \(id !== undefined(?: && hosted)?\) hand\(/g) ?? []).length, 2);
  expect("hand keeps only what is shown over the video", /function hand\([^)]*\) \{\s*const slot = read\(id\);\s*if \(!slot\.hosted \|\|/.test(mod), true);
  expect("without an id nothing is hosted", /const read = \(id: string \| undefined\) => \(id === undefined \? NONE :/.test(mod) && /const NONE: Slot = \{ hosted: false, parts: \{\} \};/.test(mod), true);
  // Who names an id: the Watch cell its own; the controls hand on what they were given.
  const drawn = (what: string) => all.flatMap((f) => [...source(f).matchAll(new RegExp(`<${what}\\b(?:=>|[^>])*>`, "g"))].map((m) => [f, m[0]!] as const));
  expect("who draws the controls with an id", ["MediaCaptionControls", "MediaDubbingSession"].flatMap((c) => drawn(c).filter(([, e]) => /\bwatch\b|\{\s*\.\.\./.test(e)).map(([f, e]) => [f, /\bwatch=\{(\w+)\}/.exec(e)?.[1] ?? e])), [[CELL, "id"], [CELL, "id"]]);
  expect("who else names an id", [...new Set(all.filter((f) => f !== CELL && /\bwatch=/.test(source(f))))].sort(), ["src/components/media/MediaCaptionControls.tsx", "src/components/media/MediaDubbingManagementEntry.tsx", "src/components/media/MediaDubbingSession.tsx"]);
  expect("the ids they hand on", [...new Set(all.filter((f) => f !== CELL).flatMap((f) => [...source(f).matchAll(/\bwatch=(\{[^}]*\}|"[^"]*")/g)].map((m) => m[1])))], ["{watch}"]);
  expect("who hands a part on", [...new Set(drawn("WatchSlot").map(([f, e]) => `${f} ${/ id=(\{[^}]*\})/.exec(e)?.[1]}`))].sort(), ["src/components/media/MediaCaptionControls.tsx {watch}", "src/components/media/MediaDubbingManagementEntry.tsx {watch}", "src/components/media/MediaDubbingSession.tsx {watch}"]);
  expect("who shows the parts", drawn("WatchControls").concat(drawn("WatchCue")).map(([f]) => f), ["src/components/media/WatchItemOverlay.tsx", "src/components/media/WatchItemOverlay.tsx"]);
  expect("who draws the Watch cell", drawn("WatchVideoCell").map(([f, e]) => [f, / id=(\{[^}]*\})/.exec(e)?.[1]]), [["src/components/media/WatchFeedList.tsx", "{item.id}"]]);
  return out;
}

describe("T366 — PIN for the channels that came with the redesign: who writes them, and with what", () => {
  const all = [...clientWalk(join(CLIENT, "src")), ...clientWalk(join(CLIENT, "app"))].map((f) => relative(CLIENT, f)).sort();
  const texts = new Map(all.map((f) => [f, stripComments(readFileSync(join(CLIENT, f), "utf8"))]));
  const source: ChannelSource = (file) => { const t = texts.get(file); assert.ok(t !== undefined, `${file} is gone`); return t; };
  const providers = (code: string) => [...code.matchAll(/<(\w+)\.Provider\b([^>]*)>/g)].map((m) => `${m[1]}${m[2]}`);

  it("AdminKit, DarkPage and SheetParts carry a yes or no about the layout, a height and the phone's own insets", () => {
    const admin = source("src/components/admin/AdminKit.tsx");
    assert.deepEqual([...admin.matchAll(/const (\w+) = createContext\(([^)]*)\);/g)].map((m) => [m[1], m[2]]), [["Wide", "false"], ["Stacked", "false"], ["Inside", "false"], ["OnSoft", "false"]]);
    assert.equal((admin.match(/\bcreateContext\b/g) ?? []).length, 5, "another context in AdminKit");
    assert.deepEqual([...new Set(providers(admin))].sort(), ["Inside value", "OnSoft value", "Stacked value={tall}", "Wide value={wide}"]);
    assert.match(admin, /const \[wide, setWide\] = useState\(false\);[\s\S]{0,160}setWide\(nativeEvent\.layout\.width >= TABLE_FROM\)/);
    assert.match(admin, /tall = fontScale > 1\.4 \|\| width < \(lead \? 430 : 360\);/);

    const dark = source("src/components/ui/DarkPage.tsx");
    assert.match(dark, /const PhotoEnd = createContext<\(\(height: number\) => void\) \| null>\(null\);/);
    assert.equal((dark.match(/\bcreateContext\b/g) ?? []).length, 2, "another context in DarkPage");
    assert.deepEqual(providers(dark), ["PhotoEnd value={setMeasured}"]);
    assert.match(dark, /\[measured, setMeasured\] = useState\(0\);/);
    assert.deepEqual(callArguments(dark, "say"), [["e.nativeEvent.layout.height"]]);
    assert.equal((dark.match(/\bsetMeasured\b/g) ?? []).length, 2);

    const parts = source("src/components/ui/SheetParts.tsx");
    assert.match(parts, /const MeasuredInsets = SafeAreaInsetsContext \?\? createContext<EdgeInsets \| null>\(null\);/);
    assert.equal((parts.match(/\bcreateContext\b/g) ?? []).length, 2, "another context in SheetParts");
    assert.deepEqual(providers(parts), []);
    assert.equal((parts.match(/\bMeasuredInsets\b/g) ?? []).length, 2, "the insets are read other than by SheetEnd");
  });

  it("hiddenChoices is written by the person's own press alone, with a category or a hashtag of the card", () => {
    assert.deepEqual(hiddenChoiceProblems(all, source), []);
    // The unit the scan names it for reads it and writes nothing.
    assert.match(source("app/(tabs)/events.tsx"), /import \{ fromEvent, isHiddenCard, useHiddenChoices \} from '\.\.\/\.\.\/src\/services\/hiddenChoices';/);
    assert.deepEqual([...source("app/(tabs)/trips.tsx").matchAll(/<EventsTabScreen\b[^>]*>/g)].map((m) => m[0]), ["<EventsTabScreen topInset={insets.top + 8 + tabsHeight} />"]);
  });

  it("the page to open after signing in is an address with its id, and the report of a place's picture keeps ids and that picture's address", () => {
    assert.deepEqual(signInPageProblems(all, source), []);
    assert.deepEqual(pictureReportProblems(all, source), []);
  });

  it("COUNTER-CHECK: a message handed to one of these channels is seen, whatever it is wrapped in or called", () => {
    const CHAT = "src/components/GroupChatScreen.tsx", REDIRECT = "../lib/postAuthRedirect.ts", HIDDEN = "../services/hiddenChoices.ts";
    const add = (line: string) => (code: string) => `${code}\n${line}\n`;
    const swap = (from: string, to: string) => (code: string) => { assert.ok(code.includes(from), `the counter-example no longer applies: ${from}`); return code.replace(from, () => to); };
    const mutants: Array<[string, typeof signInPageProblems, string, (code: string) => string]> = [
      ["the page is a message", signInPageProblems, CHAT, add(`import { setPostAuthRedirect } from '${REDIRECT}'; const keep = (m) => setPostAuthRedirect(m.body);`)],
      ["the page is a message, behind a choice", signInPageProblems, CHAT, add(`import { setPostAuthRedirect } from '${REDIRECT}'; const keep = (m) => setPostAuthRedirect(m ? \`/x?m=\${m.body}\` : '/');`)],
      ["another name for it", signInPageProblems, CHAT, add(`import { setPostAuthRedirect as keepPage } from '${REDIRECT}'; const keep = (m) => keepPage(m.body);`)],
      ["the whole module", signInPageProblems, CHAT, add(`import * as page from '${REDIRECT}'; const keep = (m) => page.setPostAuthRedirect(m.body);`)],
      ["handed on as a value", signInPageProblems, CHAT, add(`import { setPostAuthRedirect } from '${REDIRECT}'; const keep = (m) => [m.body].forEach(setPostAuthRedirect);`)],
      ["the name given a second value", signInPageProblems, "app/trip/[id].tsx", add("here = trip.notes;")],
      ["the name is a parameter", signInPageProblems, "app/trip/[id].tsx", swap("onPress: () => { setPostAuthRedirect(here);", "onPress: (here) => { setPostAuthRedirect(here);")],
      ["a second door to the page", signInPageProblems, "src/lib/postAuthRedirect.ts", add("export function keepPage(path) { pending = { path, at: 0 }; }")],
      ["a word is muted from a chat, behind a choice", hiddenChoiceProblems, CHAT, add(`import { hideChoice } from '${HIDDEN}'; const keep = (m) => hideChoice('topic', m.body ? m.body : '');`)],
      ["a card made of a message", hiddenChoiceProblems, CHAT, add("const menu = (m) => <HideCardMenu card={{ topics: [m.body] }} />;")],
      ["a second door to the store", hiddenChoiceProblems, "src/services/hiddenChoices.ts", add("export const keepWord = (word) => change('topic', word, true, null);")],
      ["a picture of a chat to report", pictureReportProblems, CHAT, add("const badge = (m) => <ImageSourceBadge sourceLabel=\"photo\" placeId={m.id} imageUrl={m.mediaUrl} />;")],
      ["the ticket of an event names a picture", pictureReportProblems, "src/components/events/EventTicket.tsx", swap("<ImageSourceBadge", "<ImageSourceBadge placeId={id} imageUrl={cover}")],
    ];
    for (const [name, problems, file, change] of mutants) {
      assert.notDeepEqual(problems(all, (f) => f === file ? change(source(f)) : source(f)), [], name);
    }
  });

  it("only a video on Watch hands its controls on; one in a chat, a shared post or a memory keeps them", () => {
    assert.deepEqual(watchControlProblems(all, source), []);
  });

  it("COUNTER-CHECK: fails as soon as a video outside Watch gets an id, or a part is kept without one", () => {
    const mutants: Record<string, [string, string, string]> = {
      "the player of a chat names an id": ["src/components/ui/SharedVideoPlayer.tsx", "<MediaCaptionControls ", "<MediaCaptionControls watch={uri} "],
      "the player of a chat spreads its props": ["src/components/ui/SharedVideoPlayer.tsx", "<MediaDubbingSession ", "<MediaDubbingSession {...props} "],
      "an id made up on the way": ["src/components/media/MediaDubbingSession.tsx", "watch={watch}", "watch={watch ?? session.source}"],
      "a part kept while nothing shows it": ["src/components/media/WatchVideoControls.tsx", "if (!slot.hosted ||", "if ("],
      "a part kept under a name of its own": ["src/components/media/WatchVideoControls.tsx", "if (id !== undefined && hosted) hand(id,", "hand(hosted ? 'last' : 'other', part, null); if (id !== undefined && hosted) hand(id,"],
      "a part handed on without an id": ["src/components/media/WatchVideoControls.tsx", "if (id !== undefined && hosted) hand(id,", "hand(id ?? 'last',"],
    };
    for (const [name, [file, from, to]] of Object.entries(mutants)) {
      assert.ok(source(file).includes(from), `the counter-example no longer applies: ${name}`);
      assert.notDeepEqual(watchControlProblems(all, (f) => f === file ? source(f).replace(from, to) : source(f)), [], name);
    }
  });
});
