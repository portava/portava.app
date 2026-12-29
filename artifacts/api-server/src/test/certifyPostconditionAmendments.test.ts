/**
 * certify:migrations stage 4 — declared postcondition AMENDMENTS
 * (lib/postconditionAmendments.ts, planned by planPostconditionAmendments /
 * amendBlock in lib/migrationSqlBlocks.ts).
 *
 * Why they exist: a beta bootstrap certifies the whole chain in one run, and
 * the offline rehearsal of the reset bootstrap on #711 head (d981724bb) failed
 * stage 4 on 33 blocks, each a statement a LATER migration deliberately made
 * false (or a read of apply-transaction state). Every applied migration is
 * checksum-locked, so 3801's header marker cannot be used; these declarations
 * drop one statement at a time and keep the rest of each block.
 *
 *   A. the planner and amendBlock, on synthetic SQL: what is dropped, what is
 *      refused, when a declaration does not apply (fail closed), re-assertion;
 *   B. EVERY declaration on disk: block identity, spans, apply order, the
 *      superseder touches the object, every object the dropped statement reads
 *      is named by a re-assertion, failsWith names what the span asserts, the
 *      justification names the superseder;
 *   C. session-bound declarations ⟺ check:migration-session-state's findings
 *      for stage-4 blocks (no session-bound block is left un-amended, none is
 *      amended without the finding);
 *   D. certify:migrations is wired to the plan.
 * The chain-end half — as written FAILS, amended PASSES, each drop necessary
 * with its declared error, re-assertions PASS — is
 * db/postconditionAmendments.db.test.ts (CI local-db, real PostgreSQL).
 *
 * Run: node --import tsx/esm --test src/test/certifyPostconditionAmendments.test.ts
 */
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  amendBlock,
  blockSha256,
  isAssertionOnlyDoBlock,
  maskForKeywordScan,
  needsOwnerHistory,
  planPostconditionAmendments,
  postconditionBlocks,
  type PostconditionAmendment,
} from "../scripts/lib/migrationSqlBlocks.js";
import { POSTCONDITION_AMENDMENTS } from "../scripts/lib/postconditionAmendments.js";
import { findSessionStateFindings } from "../scripts/lib/migrationSessionState.js";
import { OPEN_LIMITS_SQL, SERVER_PRIVILEGE_LIMITS, limitsVerdict } from "../scripts/lib/serverPrivilegeLimits.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIG = resolve(HERE, "..", "migrations");
const APPLIER = resolve(HERE, "../../../../scripts/src/apply-migrations.ts");
const sqlOf = (f: string) => readFileSync(join(MIG, f), "utf8");
const onDisk = (f: string) => existsSync(join(MIG, f));

// ── object tokens: what a statement reads ────────────────────────────────────

const stripComments = (s: string) => s.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
/** A LIKE pattern as the literal prefix it names ('memory\_%' -> memory_). */
const likePrefix = (p: string) => p.replace(/\\/g, "").split("%")[0]!;

/** The relations, functions, policies, triggers, constraints and indexes a SQL text names. */
export function objectTokens(text: string): Set<string> {
  const s = stripComments(text);
  const out = new Set<string>();
  const pats = [
    /'(?:public|authz)\.([a-z0-9_]+)'::regclass/gi,
    /to_regclass\(\s*'(?:public\.)?([a-z0-9_]+)'/gi,
    /\b(?:table_name|tablename|relname|viewname|polname|policyname|proname|tgname|conname|indexname)\s*=\s*'([a-z0-9_]+)'/gi,
    /has_(?:table|column|function)_privilege\([^,()]+,\s*'(?:public\.)?([a-z0-9_]+)/gi,
    /to_regproc(?:edure)?\(\s*'(?:public\.|authz\.)?([a-z0-9_]+)/gi,
    /'(?:public\.)?([a-z0-9_]+)\([^']*\)'::regprocedure/gi,
    /\b(?:from|join)\s+public\.([a-z0-9_]+)/gi,
    /\bpublic\.([a-z0-9_]+)\s*\(/gi,
  ];
  for (const re of pats) for (const m of s.matchAll(re)) out.add(m[1]!.toLowerCase());
  for (const m of s.matchAll(/\bproname\s+like\s+'([^']+)'/gi)) out.add(likePrefix(m[1]!).toLowerCase());
  return out;
}

/**
 * The objects a dropped span depends on: those it names, plus those named by
 * the block's statements that assign a variable the span reads (`d :=
 * pg_get_functiondef(...)`, `SELECT ... INTO ins FROM ... WHERE table_name = ...`),
 * and the names a loop around the span walks (`FOREACH t IN ARRAY ARRAY['a', 'b'] LOOP`).
 */
export function dependencyTokens(blockText: string, span: string): Set<string> {
  const tokens = objectTokens(span);
  const vars = new Set([...stripComments(span).matchAll(/\b([a-z_][a-z0-9_]*)\b/gi)].map((m) => m[1]!.toLowerCase()));
  for (const st of stripComments(blockText).split(";")) {
    const assigned = [...st.matchAll(/\b([a-z_][a-z0-9_]*)\s*:=/gi)].map((m) => m[1]!.toLowerCase());
    const into = /\binto\s+([a-z_][a-z0-9_]*(?:\s*,\s*[a-z_][a-z0-9_]*)*)/i.exec(st)?.[1]?.split(",").map((x) => x.trim().toLowerCase()) ?? [];
    if ([...assigned, ...into].some((v) => vars.has(v))) for (const t of objectTokens(st)) tokens.add(t);
  }
  if (tokens.size > 0) return tokens;
  // Named at one remove: an IN list, the loop around the span, or the DECLARE section.
  const body = stripComments(blockText);
  for (const st of body.split(";")) {
    const into = /\binto\s+([a-z_][a-z0-9_]*)/i.exec(st)?.[1]?.toLowerCase();
    if (!into || !vars.has(into)) continue;
    for (const m of st.matchAll(/\b(?:table_name|tablename|relname)\s+in\s*\(([^)]*)\)/gi)) for (const n of m[1]!.matchAll(/'([a-z0-9_]+)'/gi)) tokens.add(n[1]!.toLowerCase());
  }
  if (tokens.size > 0) return tokens;
  const before = body.slice(0, Math.max(0, body.indexOf(stripComments(span))));
  const loop = [...before.matchAll(/\bFOR(?:EACH)?\s+([a-z_]+)\s+IN\b((?:(?!\bLOOP\b)[\s\S])*)\bLOOP\b/gi)].at(-1);
  if (loop && vars.has(loop[1]!.toLowerCase())) for (const m of loop[2]!.matchAll(/'([a-z][a-z0-9]*_[a-z0-9_]+)'/g)) tokens.add(m[1]!);
  if (tokens.size > 0) return tokens;
  const declared = body.slice(0, Math.max(0, body.search(/\bBEGIN\b/i)));
  for (const t of objectTokens(declared)) tokens.add(t);
  for (const m of declared.matchAll(/"([a-z0-9_]+)"\s*:\s*\[/g)) tokens.add(m[1]!);
  return tokens;
}

/** Does `text` name `token` (left word boundary; a LIKE prefix or a successor's longer name counts). */
const names = (text: string, token: string) =>
  new RegExp(`(?<![A-Za-z0-9_])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(stripComments(text).replace(/\\/g, ""));

const spanOf = (sql: string, [a, z]: readonly [number, number]) => sql.split("\n").slice(a - 1, z).join("\n");
const blockAt = (file: string, line: number) => postconditionBlocks(sqlOf(file)).find((b) => b.firstLine === line);

/**
 * A drop must be WHOLE statements (verifier V-714 F5: a one-line shift that kept
 * failsWith's words passed every static check). Its last code line ends a
 * statement, the code line before it ends one (or opens a body: THEN / LOOP /
 * BEGIN / ELSE / DECLARE / the DO line), and IF…END IF, LOOP…END LOOP and
 * parentheses balance inside it — literals and comments masked first.
 */
export function spanShapeProblems(sql: string, [a, z]: readonly [number, number]): string[] {
  const lines = sql.split("\n");
  const code = (l: string) => maskForKeywordScan(l).replace(/--.*$/, "").trim();
  const problems: string[] = [];
  const spanCode = lines.slice(a - 1, z).map(code).filter((l) => l !== "");
  if (spanCode.length === 0) return ["the span holds no code"];
  if (!spanCode[spanCode.length - 1]!.endsWith(";")) problems.push(`line ${z} does not end a statement`);
  let before = "";
  for (let i = a - 2; i >= 0 && before === ""; i--) before = code(lines[i]!);
  if (!/;$/.test(before) && !/\b(?:THEN|LOOP|BEGIN|ELSE|DECLARE)$/i.test(before) && !/^DO\b/i.test(before)) {
    problems.push(`the code before line ${a} does not end a statement ("${before.slice(-40)}")`);
  }
  const masked = maskForKeywordScan(lines.slice(a - 1, z).join("\n")).replace(/--[^\n]*/g, " ");
  const n = (re: RegExp) => (masked.match(re) ?? []).length;
  const endIf = n(/\bEND\s+IF\b/gi);
  const endLoop = n(/\bEND\s+LOOP\b/gi);
  if (n(/\bIF\b/gi) - endIf !== endIf) problems.push("IF / END IF do not balance");
  if (n(/\bLOOP\b/gi) - endLoop !== endLoop) problems.push("LOOP / END LOOP do not balance");
  if (n(/\(/g) !== n(/\)/g)) problems.push("parentheses do not balance");
  return problems;
}

/**
 * The counted literals of a COUNT-PIN statement (`n := (length(d) - length(replace(d, <literal>, '')))…`):
 * the identifiers inside its string literals, RAISE messages and the `v_family` scaffold excluded.
 * Empty for a statement that pins no count.
 */
export function countedTokens(span: string): Set<string> {
  if (!/\blength\s*\(\s*\w+\s*\)\s*-\s*length\s*\(\s*replace\s*\(/i.test(span)) return new Set();
  const noRaise = span.replace(/RAISE\s+EXCEPTION\s+'(?:[^']|'')*'/gi, " ");
  const out = new Set<string>();
  for (const lit of noRaise.match(/'(?:[^']|'')*'/g) ?? []) {
    for (const w of lit.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? []) if (w !== "v_family") out.add(w);
  }
  return out;
}

// ── A. the planner, on synthetic SQL ─────────────────────────────────────────

const F = [
  "BEGIN;",
  "CREATE TABLE t (a int);",
  "COMMIT;",
  "DO $post$",
  "DECLARE n int;",
  "BEGIN",
  "  IF to_regclass('public.t') IS NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED: t missing'; END IF;",
  "  SELECT count(*) INTO n FROM information_schema.columns WHERE table_name = 't';",
  "  IF n <> 1 THEN RAISE EXCEPTION 'POSTCONDITION FAILED: expected 1 column, found %', n; END IF;",
  "  IF n > 5 THEN RAISE EXCEPTION 'POSTCONDITION FAILED: too many'; END IF;",
  "END",
  "$post$;",
  "",
].join("\n");
const G = "DO $post$ BEGIN IF to_regclass('public.t') IS NULL THEN RAISE EXCEPTION 'G: t missing'; END IF; END $post$;\n";
const H = "DO $post$ BEGIN IF to_regclass('public.t') IS NULL THEN RAISE EXCEPTION 'H: t missing'; END IF; END $post$;\n";
const files: Record<string, string> = { "1000_f.sql": F, "2000_g.sql": G, "3000_h.sql": H, "4000_none.sql": "SELECT 1;\n" };
const sqlOfFixture = (f: string) => files[f] ?? null;
const blockF = postconditionBlocks(F)[0]!;
const decl = (over: Partial<PostconditionAmendment> = {}): PostconditionAmendment => ({
  file: "1000_f.sql",
  blockLine: 4,
  blockSha256: blockSha256(blockF.text),
  kind: "superseded",
  drops: [{ lines: [9, 9], failsWith: "expected 1 column", supersededBy: "2000_g.sql" }],
  why: "2000 adds a column on purpose",
  ...over,
});

describe("A. postconditionBlocks / amendBlock / planPostconditionAmendments", () => {
  it("postconditionBlocks finds the block where `DO` is, and ends at its `;`", () => {
    assert.equal(blockF.firstLine, 4);
    assert.equal(blockF.lastLine, 12);
    assert.equal(blockF.index, 1);
  });

  it("amendBlock removes exactly the span, and the rest is re-run", () => {
    const r = amendBlock(F, blockF, [{ lines: [9, 9] }]);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.ok(!r.text.includes("expected 1 column"));
    assert.ok(r.text.includes("t missing") && r.text.includes("too many"));
    assert.ok(isAssertionOnlyDoBlock(r.text));
  });

  it("amendBlock refuses a span outside the block, overlapping or blank spans, and a span that is not unique", () => {
    assert.equal(amendBlock(F, blockF, [{ lines: [2, 2] }]).ok, false);
    assert.equal(amendBlock(F, blockF, [{ lines: [9, 10] }, { lines: [10, 10] }]).ok, false);
    assert.equal(amendBlock(F, blockF, [{ lines: [13, 13] }]).ok, false);
    const dup = F.replace("  IF n > 5 THEN RAISE EXCEPTION 'POSTCONDITION FAILED: too many'; END IF;", "  IF n <> 1 THEN RAISE EXCEPTION 'POSTCONDITION FAILED: expected 1 column, found %', n; END IF;");
    const b = postconditionBlocks(dup)[0]!;
    assert.match((amendBlock(dup, b, [{ lines: [9, 9] }]) as { reason: string }).reason, /exactly one span/);
  });

  it("narrow, never delete: removing every RAISE is refused", () => {
    const r = amendBlock(F, blockF, [{ lines: [7, 7] }, { lines: [9, 10] }]);
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /never delete/);
  });

  it("applies only while the superseder is recorded applied (fail closed otherwise)", () => {
    const on = planPostconditionAmendments({ files: ["1000_f.sql"], applied: new Set(["1000_f.sql", "2000_g.sql"]), amendments: [decl()], sqlOf: sqlOfFixture });
    assert.deepEqual(on.refused, []);
    const f = on.blocks.find((b) => b.file === "1000_f.sql")!;
    assert.ok(!f.text.includes("expected 1 column"));
    assert.deepEqual(f.dropped, [{ lines: [9, 9], because: "superseded by 2000_g.sql" }]);
    const off = planPostconditionAmendments({ files: ["1000_f.sql"], applied: new Set(["1000_f.sql"]), amendments: [decl()], sqlOf: sqlOfFixture });
    assert.equal(off.blocks.find((b) => b.file === "1000_f.sql")!.text, blockF.text, "superseder not applied: as written");
    assert.deepEqual(off.reasserted, []);
  });

  it("the superseder's postconditions are re-run in its place even when out of scope", () => {
    const p = planPostconditionAmendments({ files: ["1000_f.sql"], applied: new Set(["1000_f.sql", "2000_g.sql"]), amendments: [decl()], sqlOf: sqlOfFixture });
    assert.deepEqual(p.reasserted, [{ file: "2000_g.sql", for: "1000_f.sql:4" }]);
    assert.ok(p.blocks.some((b) => b.file === "2000_g.sql" && b.text.trim() === G.trim()));
  });

  it("re-assertion is resolved (header supersession) and amended in turn", () => {
    const gDecl: PostconditionAmendment = {
      file: "2000_g.sql", blockLine: 1, blockSha256: blockSha256(postconditionBlocks(G)[0]!.text), kind: "superseded",
      drops: [{ lines: [1, 1], failsWith: "x", supersededBy: "3000_h.sql" }], why: "3000",
    };
    // 2000's only line is its whole block, so dropping it is refused (never delete) and it runs as written.
    const p = planPostconditionAmendments({
      files: ["1000_f.sql"], applied: new Set(["1000_f.sql", "2000_g.sql", "3000_h.sql"]), amendments: [decl(), gDecl], sqlOf: sqlOfFixture,
    });
    assert.ok(p.refused.some((r) => r.startsWith("2000_g.sql:1:") && /never delete/.test(r)), p.refused.join("\n"));
    assert.ok(p.blocks.some((b) => b.file === "3000_h.sql"), "3000 re-asserts 2000 in turn");
    const r = planPostconditionAmendments({
      files: ["1000_f.sql"], applied: new Set(["1000_f.sql", "2000_g.sql"]), amendments: [decl()], sqlOf: sqlOfFixture,
      resolveSuperseded: (f) => (f === "2000_g.sql" ? "3000_h.sql" : f),
    });
    assert.deepEqual(r.reasserted, [{ file: "3000_h.sql", for: "1000_f.sql:4" }]);
  });

  it("refusals: drifted text, two declarations, no superseder, a re-assertion with no postcondition, nothing re-asserting, a non-assertion inline re-assertion", () => {
    const run = (amendments: PostconditionAmendment[]) =>
      planPostconditionAmendments({ files: ["1000_f.sql"], applied: new Set(["1000_f.sql", "2000_g.sql", "4000_none.sql"]), amendments, sqlOf: sqlOfFixture });
    const asWritten = (p: ReturnType<typeof run>) => p.blocks.find((b) => b.file === "1000_f.sql")!.text === blockF.text;
    for (const [label, a] of [
      ["sha", [decl({ blockSha256: "0000000000000000" })]],
      ["two", [decl(), decl()]],
      ["no superseder", [decl({ drops: [{ lines: [9, 9], failsWith: "x" }] })]],
      ["re-assertion without postcondition", [decl({ reassertedBy: ["4000_none.sql"] })]],
      ["nothing re-asserts", [decl({ reassertedBy: [] })]],
      ["inline not an assertion", [decl({ reassertedBy: [], reassert: "DO $$ BEGIN DELETE FROM t; RAISE NOTICE 'x'; END $$;" })]],
    ] as Array<[string, PostconditionAmendment[]]>) {
      const p = run(a);
      assert.equal(p.refused.length > 0, true, `${label}: refused`);
      assert.ok(asWritten(p), `${label}: the block is re-run as written`);
    }
  });

  it("session-bound drops apply without a ledger; an inline re-assertion is added once", () => {
    const s = planPostconditionAmendments({
      files: ["1000_f.sql"], applied: new Set(), sqlOf: sqlOfFixture,
      amendments: [decl({ kind: "session-bound", sessionState: "n", drops: [{ lines: [9, 9], failsWith: "x" }] })],
    });
    assert.deepEqual(s.refused, []);
    assert.deepEqual(s.blocks[0]!.dropped[0]!.because, "session-bound: reads n only its own apply transaction had");
    const inline = "DO $r$ BEGIN IF to_regclass('public.t') IS NULL THEN RAISE EXCEPTION 'r'; END IF; END $r$;";
    const i = planPostconditionAmendments({
      files: ["1000_f.sql"], applied: new Set(["2000_g.sql"]), sqlOf: sqlOfFixture,
      amendments: [decl({ reassertedBy: [], reassert: inline })],
    });
    assert.equal(i.blocks.filter((b) => b.text === inline).length, 1);
  });
});

// ── B. every declaration on disk ─────────────────────────────────────────────

interface Applier {
  orderMigrations: (files: readonly string[], overrides: readonly unknown[]) => string[];
  listMigrationFiles: (dir?: string) => string[];
  readOrderOverrides: (dir?: string) => Array<{ skip?: string }>;
  classifyMigration: (sql: string, filename: string) => { kind: string; postconditions?: string };
}
const applier = (await import(pathToFileURL(APPLIER).href)) as Applier;
const ORDER = applier.orderMigrations(applier.listMigrationFiles(MIG), applier.readOrderOverrides(MIG));
const pos = (f: string) => ORDER.indexOf(f);
const reasserting = (a: PostconditionAmendment) => a.reassertedBy ?? [...new Set(a.drops.map((d) => d.supersededBy!))];

describe("B. every declaration in lib/postconditionAmendments.ts", () => {
  it("anti-vacuity: the 76 blocks and 119 statements (33/52 measured on the 2026-10-14 rehearsal, + 2786:96 superseded by 3826, + 3924's two session-bound postconditions, 2026-10-24, + 3909:311 superseded by 3925, + 2401:160 and 2402:225 by 4324 and 4329, + the client rights 4399 took away)", () => {
    assert.equal(POSTCONDITION_AMENDMENTS.length, 76);
    assert.equal(POSTCONDITION_AMENDMENTS.reduce((n, a) => n + a.drops.length, 0), 119);
  });

  it("2401 keeps the original checks until their specific successors are recorded", () => {
    const file = "2401_telegraph_messages_rls_latent_disclosure.sql";
    const membership = "2402_telegraph_membership_rls_recursion.sql";
    const live = "4324_telegraph_live_reference_visibility.sql";
    const trip = "4329_trip_chat_departure.sql";
    for (const version of [[], [membership], [live], [trip], [membership, live], [membership, trip], [live, trip], [membership, live, trip]]) {
      const applied = new Set(version);
      const plan = planPostconditionAmendments({ files: [file], applied, amendments: POSTCONDITION_AMENDMENTS, sqlOf });
      assert.deepEqual(plan.refused, []);
      const block = plan.blocks.find((b) => b.file === file && b.line === 127)!;
      assert.ok(block.text.includes("messages_hide_blocked_sender must be RESTRICTIVE"));
      assert.ok(block.text.includes("msg_select still compares a column to itself"));
      assert.equal(block.text.includes("mtm.thread_id = messages.thread_id"), !applied.has(membership));
      assert.equal(plan.reasserted.some((r) => r.file === membership), applied.has(membership));
      const extra = Number(applied.has(live)) + Number(applied.has(trip));
      assert.equal(block.text.includes("v_count <> 4"), extra === 0);
      assert.equal(plan.blocks.filter((b) => b.file.endsWith(" (re-assertion)")).length, extra ? 1 : 0);
      if (applied.has(membership)) {
        const thread = plan.blocks.find((b) => b.file === membership && b.line === 186)!;
        assert.equal(thread.text.includes("expected 2 / 4 / 1"), !extra);
      }
      const pin = plan.blocks.find((b) => b.file === file + " (re-assertion)")?.text ?? "";
      assert.equal(pin.includes("messages_live_reference_service_read"), applied.has(live));
      assert.equal(pin.includes("trip_chat_return_history"), applied.has(trip));
      if (extra) assert.ok(pin.includes(`total <> ${4 + extra} OR matched <> ${4 + extra}`));
      else assert.equal(pin, "");
    }
  });

  it("anti-vacuity for the count-pin rule (V-714 F4): it binds the 16 superseded kernel count statements (3826 superseded 2786's engine count)", () => {
    let n = 0;
    for (const a of POSTCONDITION_AMENDMENTS) {
      if (a.kind !== "superseded") continue;
      for (const d of a.drops) if (countedTokens(spanOf(sqlOf(a.file), d.lines)).size > 0) n++;
    }
    assert.equal(n, 16);
  });

  it("V-714 F3: 2151:113/117 and 2158:38/40 pinned EXACTLY SELECT at table level, so their declarations re-assert NO client table-level privilege on both tables", () => {
    for (const [file, line] of [["2151_passport_postcards_write_boundary.sql", 107], ["2158_post_media_write_boundary.sql", 34]] as const) {
      const a = POSTCONDITION_AMENDMENTS.find((x) => x.file === file && x.blockLine === line)!;
      assert.ok(a.reassert, `${file}: no inline re-assertion`);
      assert.match(a.reassert!, /aclexplode\(c\.relacl\)/, "every privilege type, from relacl");
      for (const t of ["'public.passport_postcards'::regclass", "'public.post_media'::regclass"]) assert.ok(a.reassert!.includes(t), `${file}: ${t}`);
      assert.match(a.reassert!, /a\.grantee = 0 OR a\.grantee IN \(SELECT r\.oid FROM pg_roles r WHERE r\.rolname IN \('anon', 'authenticated'\)\)/, "PUBLIC, anon and authenticated");
    }
  });

  it("one declaration per block", () => {
    const keys = POSTCONDITION_AMENDMENTS.map((a) => `${a.file}:${a.blockLine}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  for (const a of POSTCONDITION_AMENDMENTS) {
    describe(`${a.file}:${a.blockLine} (${a.kind})`, () => {
      it("names a chain file, a re-runnable postcondition block there, with the pinned text", () => {
        assert.ok(onDisk(a.file), "not on disk");
        assert.ok(pos(a.file) >= 0, "not in the applier's chain order");
        const b = blockAt(a.file, a.blockLine);
        assert.ok(b, `no re-runnable postcondition starts at line ${a.blockLine}`);
        assert.equal(blockSha256(b!.text), a.blockSha256);
      });

      it("every drop is a whole-line span of the block, and dropping them all leaves an assertion-only block", () => {
        const sql = sqlOf(a.file);
        const r = amendBlock(sql, blockAt(a.file, a.blockLine)!, a.drops);
        assert.ok(r.ok, (r as { reason?: string }).reason);
        assert.ok(a.drops.length > 0);
        for (const d of a.drops) assert.ok(d.failsWith.trim().length >= 8, "failsWith too short to mean anything");
      });

      it("every drop is whole statements: no shifted or half span (verifier V-714 F5)", () => {
        const sql = sqlOf(a.file);
        for (const d of a.drops) assert.deepEqual(spanShapeProblems(sql, d.lines), [], `${a.file}:${d.lines.join("-")}`);
      });

      it("failsWith names what the dropped span asserts", () => {
        const sql = sqlOf(a.file);
        for (const d of a.drops) {
          const span = spanOf(sql, d.lines);
          const words = d.failsWith.match(/[A-Za-z_][A-Za-z0-9_]{5,}/g) ?? [];
          assert.ok(words.some((w) => span.includes(w)), `${d.lines.join("-")}: none of ${words.join(", ")} is in the span`);
        }
      });

      it("the justification names every superseding and re-asserting migration", () => {
        assert.ok(a.why.trim().length > 40);
        const named = [...a.drops.map((d) => d.supersededBy), ...(a.reassertedBy ?? [])].filter((x): x is string => !!x);
        for (const f of named) assert.ok(a.why.includes(f.slice(0, 4)), `why does not name ${f.slice(0, 4)}`);
      });

      if (a.kind === "superseded") {
        it("each superseder exists, is applied LATER in the applier's order, and touches what the statement reads", () => {
          const sql = sqlOf(a.file);
          const block = blockAt(a.file, a.blockLine)!;
          for (const d of a.drops) {
            assert.ok(d.supersededBy, "no supersededBy");
            assert.ok(onDisk(d.supersededBy!), `${d.supersededBy} not on disk`);
            assert.ok(pos(d.supersededBy!) > pos(a.file), `${d.supersededBy} is not applied after ${a.file}`);
            const deps = dependencyTokens(block.text, spanOf(sql, d.lines));
            assert.ok(deps.size > 0, `${d.lines.join("-")}: the statement reads no object this test can name`);
            assert.ok([...deps].some((t) => names(sqlOf(d.supersededBy!), t)), `${d.supersededBy} names none of ${[...deps].join(", ")}`);
          }
        });

        it("a dropped COUNT pin is re-pinned by the inline re-assertion, literal for literal (verifier V-714 F4)", () => {
          const sql = sqlOf(a.file);
          for (const d of a.drops) {
            const counted = countedTokens(spanOf(sql, d.lines));
            if (counted.size === 0) continue;
            assert.ok(a.reassert, `${d.lines.join("-")} pins a count (${[...counted].join(", ")}); naming the object is not re-pinning it — an inline re-assertion must`);
            for (const t of counted) {
              assert.ok(new RegExp(`(?<![A-Za-z0-9_])${t}(?![A-Za-z0-9_])`).test(a.reassert!), `${d.lines.join("-")} counts ${t}; the re-assertion does not pin it`);
            }
          }
        });

        it("something re-asserts it, and names every object each dropped statement reads", () => {
          const files = reasserting(a);
          assert.ok(files.length > 0 || a.reassert !== undefined, "nothing re-asserts the dropped statements");
          for (const f of files) {
            assert.ok(onDisk(f), `${f} not on disk`);
            assert.ok(pos(f) > pos(a.file), `${f} is not applied after ${a.file}`);
            assert.ok(postconditionBlocks(sqlOf(f)).length > 0, `${f} has no re-runnable postcondition`);
          }
          if (a.reassert !== undefined) assert.ok(isAssertionOnlyDoBlock(a.reassert), "the inline re-assertion is not an assertion-only DO block");
          const text = [...files.flatMap((f) => postconditionBlocks(sqlOf(f)).map((b) => b.text)), a.reassert ?? ""].join("\n");
          const sql = sqlOf(a.file);
          const block = blockAt(a.file, a.blockLine)!;
          for (const d of a.drops) {
            for (const t of dependencyTokens(block.text, spanOf(sql, d.lines))) {
              assert.ok(names(text, t), `${d.lines.join("-")} reads ${t}; no re-assertion names it`);
            }
          }
        });
      } else {
        it("session-bound: no superseder, and every drop reads the declared state", () => {
          assert.ok(a.sessionState, "sessionState missing");
          assert.equal(a.reassertedBy, undefined);
          assert.equal(a.reassert, undefined);
          for (const d of a.drops) {
            assert.equal(d.supersededBy, undefined);
            assert.ok(spanOf(sqlOf(a.file), d.lines).includes(a.sessionState!), `${d.lines.join("-")} does not read ${a.sessionState}`);
          }
        });
      }
    });
  }
});

// ── C. session-bound declarations ⟺ check:migration-session-state ───────────

describe("C. session-bound declarations match check:migration-session-state, both ways", () => {
  const skips = new Set(applier.readOrderOverrides(MIG).map((o) => o.skip).filter((x): x is string => !!x));
  const stage4Findings: Array<{ file: string; line: number; name: string }> = [];
  for (const f of readdirSync(MIG).filter((x) => x.endsWith(".sql")).sort()) {
    if (skips.has(f)) continue;
    for (const x of findSessionStateFindings(f, sqlOf(f), applier.classifyMigration).findings) {
      if ((x.rule === "temp-table" || x.rule === "session-guc") && x.runBy.includes("certify stage 4")) {
        stage4Findings.push({ file: x.file, line: x.line, name: x.name });
      }
    }
  }
  const sessionBound = POSTCONDITION_AMENDMENTS.filter((a) => a.kind === "session-bound");

  it("anti-vacuity: the four KNOWN files (2570, 2745, 2798, and 3924 since 2026-10-24)", () => {
    assert.deepEqual([...new Set(stage4Findings.map((x) => x.file))].sort(), [
      "2570_intel_live_scope_admin_surface_flag.sql",
      "2745_layover_recommendation_travel_provenance.sql",
      "2798_trip_kernel_recurrence_family.sql", "3924_post_media_backfill_create_path_uploads.sql",
    ]);
  });

  it("every stage-4 session-state finding has a session-bound declaration for that block and that state", () => {
    for (const x of stage4Findings) {
      const b = postconditionBlocks(sqlOf(x.file)).find((p) => p.firstLine <= x.line && x.line <= p.lastLine);
      assert.ok(b, `${x.file}:${x.line} is not inside a stage-4 block`);
      assert.ok(sessionBound.some((a) => a.file === x.file && a.blockLine === b!.firstLine && a.sessionState === x.name), `${x.file}:${b!.firstLine} reads ${x.name} and is not declared`);
    }
  });

  it("every session-bound declaration is backed by such a finding", () => {
    for (const a of sessionBound) {
      const b = blockAt(a.file, a.blockLine)!;
      assert.ok(
        stage4Findings.some((x) => x.file === a.file && x.name === a.sessionState && b.firstLine <= x.line && x.line <= b.lastLine),
        `${a.file}:${a.blockLine} declares ${a.sessionState} with no session-state finding`,
      );
    }
  });
});

// ── D. certify:migrations is wired to the plan ──────────────────────────────

describe("D. certify:migrations stage 4 sends the planned (amended) blocks", () => {
  const src = readFileSync(resolve(HERE, "..", "scripts", "certifyMigrations.ts"), "utf8");
  it("plans with POSTCONDITION_AMENDMENTS, the ledger as `applied`, and header supersession as the resolver", () => {
    assert.match(src, /import \{ POSTCONDITION_AMENDMENTS \} from "\.\/lib\/postconditionAmendments\.js";/);
    assert.match(src, /planPostconditionAmendments\(\{\s*files: plan\.run,\s*applied,\s*amendments: POSTCONDITION_AMENDMENTS,/);
    assert.match(src, /resolveSuperseded: \(f\) => planPostconditionRerun\(\[f\], applied, declarations, hasPostcondition\)\.run\[0\]/);
  });
  it("re-runs each planned block's text, and nothing else, in stage 4", () => {
    assert.match(src, /for \(const b of amended\.blocks\) \{[\s\S]*?await query\(b\.text\);/);
    assert.doesNotMatch(src, /for \(const block of d\.postconditions\)/, "the unamended per-file loop is gone");
    assert.match(src, /for \(const r of amended\.refused\) problems\.push\(/, "a refused declaration fails the stage");
  });
  it("a scope no declaration names keeps the old plan exactly (no ledger read)", () => {
    assert.match(src, /if \(!headerNamesScope && !amendmentNamesScope\) \{/);
  });
});

// ── E. the db half runs FIRST, alone, on the freshly replayed chain ─────────

describe("E. scripts/local-db/run-tests.sh runs the amendments db suite first and alone (verifier V-714 F2)", () => {
  const sh = readFileSync(resolve(HERE, "..", "..", "scripts", "local-db", "run-tests.sh"), "utf8").split("\n").filter((l) => !/^\s*#/.test(l));
  const at = (re: RegExp) => sh.findIndex((l) => re.test(l));
  it("names it, refuses when it is missing, and keeps it out of the sorted pack", () => {
    assert.ok(at(/^FIRST="src\/test\/db\/postconditionAmendments\.db\.test\.ts"$/) >= 0);
    assert.ok(existsSync(resolve(HERE, "db", "postconditionAmendments.db.test.ts")));
    assert.ok(at(/\[ -f "\$FIRST" \] \|\| \{.*exit 2; \}/) >= 0, "a missing first suite must fail");
    assert.ok(at(/^FILES=\$\(ls src\/test\/db\/\*\.db\.test\.ts \| grep -vxF "\$FIRST"/) >= 0, "the first suite must not run again in the pack");
  });
  it("runs it in its own node --test BEFORE the pack, and its exit code and tallies count", () => {
    const first = at(/node --import tsx\/esm --test .*"\$FIRST"/);
    const pack = at(/node --import tsx\/esm --test .*\$FILES/);
    assert.ok(first >= 0 && pack >= 0 && first < pack, `first run at ${first}, pack at ${pack}`);
    assert.ok(at(/^\[ "\$rc_first" = "0" \] \|\| exit "\$rc_first"$/) > pack);
    assert.ok(at(/^reports=\("\$OUT_FIRST"\)$/) > first);
    assert.ok(at(/reports\+=\("\$OUT"\)/) < pack);
    assert.ok(at(/' "\$\{reports\[@\]\}"/) > pack, "all tallies are summed");
  });
  /** The committed script on a folder of empty suites, with a `node` that only writes down which files it was given. */
  const order = (share = "1/1") => {
    const root = mkdtempSync(join(tmpdir(), "run-tests-order-")), scripts = join(root, "scripts/local-db"), suites = join(root, "src/test/db"), bin = join(root, "bin");
    try {
      for (const folder of [scripts, suites, bin]) mkdirSync(folder, { recursive: true });
      const source = readFileSync(resolve(HERE, "../../scripts/local-db/run-tests.sh"), "utf8");
      writeFileSync(join(scripts, "run-tests.sh"), source);
      writeFileSync(join(scripts, "shard.sh"), readFileSync(resolve(HERE, "../../scripts/local-db/shard.sh")));
      writeFileSync(join(scripts, ".env.local-db"), "LOCAL_DB_URL=none\n");
      for (const file of readdirSync(join(HERE, "db")).filter((f) => f.endsWith(".db.test.ts"))) writeFileSync(join(suites, file), readFileSync(join(HERE, "db", file)));
      writeFileSync(join(bin, "node"), `#!/bin/sh\nfor a in "$@"; do case "$a" in src/*) printf '%s ' "$a" >> "${root}/calls";; esac; done\necho >> "${root}/calls"\nprintf '# pass 1\\n# fail 0\\n# skipped 0\\n'\n`, { mode: 0o755 });
      const ran = spawnSync("bash", [join(scripts, "run-tests.sh")], { encoding: "utf8", env: { PATH: `${bin}:${process.env["PATH"]}`, LOCAL_DB_WORK: join(root, "work"), LOCAL_DB_SHARD: share } });
      assert.equal(ran.status, 0, ran.stdout + ran.stderr);
      return readFileSync(join(root, "calls"), "utf8").trimEnd().split("\n").map((line) => line.trim().split(" ").map((file) => file.slice("src/test/db/".length, -".db.test.ts".length)));
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  it("runs the suites that compare the catalog before those that rebuild the database from a dump", () => {
    const packs = order(), where = (suite: string) => packs.findIndex((pack) => pack.includes(suite));
    assert.deepEqual(packs[0], ["postconditionAmendments"]);
    // A dump prints some brackets and rights in another order. The meaning stays, and a comparison by text fails.
    for (const suite of ["roamRolloutWindow", "targetCatalogCheck"]) {
      assert.ok(where(suite) > 0 && where(suite) < where("layoverPressedPresence"), `${suite} in pack ${where(suite)}, the first rebuild in ${where("layoverPressedPresence")}`);
    }
    const all = packs.flat(), files = readdirSync(join(HERE, "db")).filter((f) => f.endsWith(".db.test.ts"));
    assert.equal(all.length, files.length); assert.equal(new Set(all).size, files.length, "every suite once");
    assert.deepEqual([1, 2, 3, 4].flatMap((k) => order(`${k}/4`).slice(1).flat()).sort(), packs.slice(1).flat().sort(), "the four jobs together run the same suites");
  });
});


describe("committed owner checks for the release through 4391", () => {
  const files = ORDER.filter(f => /^(4323|4336|4341|4364|4373|4374|4376|4384|4391)_/.test(f));
  const plan = (applied: string[], source = sqlOf) => planPostconditionAmendments({
    files, applied: new Set(applied), sqlOf: source, amendments: POSTCONDITION_AMENDMENTS,
  });
  it("replaces ten obsolete checks with ten read-only assertions and keeps apply SQL intact", () => {
    assert.equal(files.length, 9);
    const result = plan(ORDER);
    assert.deepEqual(result.refused, []);
    assert.equal(result.blocks.length, 10);
    assert.equal(result.reasserted.length, 10);
    for (const b of result.blocks) {
      assert.ok(isAssertionOnlyDoBlock(b.text));
      assert.match(b.text, /DO \$committed\$/);
      assert.ok(!sqlOf(b.file).includes("$committed$"));
    }
    const changed = plan(ORDER, f => sqlOf(f) + "\n-- unreviewed change");
    assert.equal(changed.reasserted.length, 0);
    for (const b of changed.blocks) assert.ok(sqlOf(b.file).includes(b.text));
  });
  it("selects only the last recorded coordinator and account protocol", () => {
    for (const [n, expected] of [["4323","4d02ec8"],["4330","3122364"],["4334","6acdc28"],["4343","e51ac01"],["4363","a9efc98"],["4391","48d699e"]] as const) {
      const result = plan(ORDER.filter(f => f.slice(0,4) <= n));
      const checks = result.blocks.filter(b => b.file.startsWith("4323_"));
      assert.equal(checks.length, 2);
      for (const b of checks) assert.ok(b.text.includes(expected));
    }
    // 4429 replaced one of the owners 4391 installed. Only its digest changes, and only once 4429 is recorded.
    const of4391 = (applied: string[]) => plan(applied).blocks.find(b => b.file.startsWith("4391_"))!.text;
    const without = of4391(ORDER.filter(f => !f.startsWith("4429_"))), current = of4391(ORDER);
    assert.ok(without.includes("ec9b6a1b9a1d1cb2") && !without.includes("da7408b3bcff9235"));
    assert.equal(current, without.replace(/ec9b6a1b9a1d1cb2[0-9a-f]{48}/, "da7408b3bcff92357e7dba6c1aad9973e39c8b359c70f5253a5e558ade786af7"));
    // 4434 did the same with the co-host invitations.
    assert.equal(current, of4391(ORDER.filter(f => !f.startsWith("4434_"))).replace(/818024cb152fdefa[0-9a-f]{48}/, "2735d4d54bfb9ccfa5a8c5ac68f1b0d4677ade3d5c96ac358bd9c90f6ddf7b5a"));
    assert.ok(current.includes("2735d4d54bfb9ccf") && !current.includes("818024cb152fdefa"));
    assert.equal(needsOwnerHistory("4391_roam_withdrawal_hold.sql"), true, "the ledger is read, also when 4391 is alone in scope");
    for (const version of [3, 4]) {
      const result = plan(ORDER.filter(f => version === 4 || !f.startsWith("4378_")));
      assert.ok(result.blocks.some(b => b.text.includes("account_deletion_terminal_ready(" + version + ")")));
    }
  });
});

describe("historical checks with recorded successors", () => {
  const files = applier.listMigrationFiles(MIG).filter(f => /^(2782|3435|3477|3768|3911|3912|3913|3935|3974)_/.test(f));
  const plan = (applied: string[], source = sqlOf) => planPostconditionAmendments({
    files, applied: new Set(applied), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  it("uses ten read-only checks only after the reviewed migrations", () => {
    assert.equal(files.length, 9);
    const result = plan(ORDER);
    assert.deepEqual(result.refused, []);
    const changed = result.blocks.filter(b => !sqlOf(b.file).includes(b.text));
    assert.equal(changed.length, 10);
    for (const block of changed) assert.ok(isAssertionOnlyDoBlock(block.text));
    const original = plan(files);
    for (const b of original.blocks) assert.ok(sqlOf(b.file).includes(b.text));
    for (const alterEarlier of [true, false]) {
      const altered = plan(ORDER, name => sqlOf(name) + (files.includes(name) === alterEarlier ? "\n-- changed" : ""));
      assert.deepEqual(altered.blocks, original.blocks);
    }
  });
});

it("keeps the KYC prohibition before retirement and requires absence only after reviewed 3932", () => {
  const file = ORDER.find(name => name.startsWith("2085_"))!;
  const successor = ORDER.find(name => name.startsWith("3932_"))!;
  const plan = (applied: string[], source = sqlOf) => planPostconditionAmendments({
    files: [file], applied: new Set(applied), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  const before = plan([file]);
  assert.match(before.blocks.find(b => b.line === 97)!.text, /IS DISTINCT FROM false/);
  const current = plan([file, successor]);
  assert.deepEqual(current.refused, []);
  assert.equal(current.reasserted.length, 2);
  assert.doesNotMatch(current.blocks.find(b => b.line === 73)!.text, /without_kyc/);
  assert.match(current.blocks.find(b => b.line === 97)!.text, /retired booking override/);
  assert.deepEqual(current.blocks.find(b => b.line === 117), before.blocks.find(b => b.line === 117));
  for (const changed of [file, successor]) {
    assert.deepEqual(plan([file, successor], f => sqlOf(f) + (f === changed ? "\n-- changed" : "")).blocks, before.blocks);
  }
});

it("requires reviewed ownership for the memory trigger and private SQL helpers", () => {
  const files = ORDER.filter(f => /^(2190|2973)_/.test(f));
  const plan = (applied: string[], source = sqlOf) => planPostconditionAmendments({
    files, applied: new Set(applied), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  const current = plan(ORDER);
  assert.deepEqual(current.refused, []);
  assert.equal(current.reasserted.length, 2);
  const before = plan(files);
  assert.equal(before.reasserted.length, 0);
  for (const number of ["2994", "3890", "3992", "4241", "4254", "4281", "4287", "4316", "4079", "4385"]) {
    const owner = ORDER.find(f => f.startsWith(number + "_"))!;
    const missing = plan(ORDER.filter(f => f !== owner));
    // The intact branch can still prove its own helpers when the other is absent.
    // Changed bytes on an installed branch invalidate the entire helper exception.
    const booking = "4079_verified_booking_commission.sql";
    const fence = "4385_trail_capture_withdrawal_fence.sql";
    const changed = plan(ORDER, f => sqlOf(f) + (f === owner ? "\n-- changed" : ""));
    if (number === "4385" || number === "4079") {
      assert.equal(missing.reasserted.length, 2, number);
      const neither = plan(ORDER.filter(f => f !== fence && f !== booking));
      assert.equal(neither.reasserted.length, 1);
      assert.deepEqual(changed.blocks, neither.blocks);
      continue;
    } else assert.equal(missing.reasserted.length, 1, number);
    assert.deepEqual(changed.blocks, missing.blocks);
  }
});

// Replay only the literal substitutions in the credit patch. PostgreSQL CI
// separately verifies execution, permissions and the surrounding transaction.
it("4395 credit edits match preflight and roll back to the exact 4285 body", () => {
  const apply = sqlOf("4395_trail_payment_cancellation.sql");
  const undo = readFileSync(resolve(HERE, "../../../../db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql"), "utf8");
  const preflight = readFileSync(resolve(HERE, "../../../../docs/qualification/rc-capture-withdrawal/preflight.sql"), "utf8");
  const signature = "public.trail_fare_credit(uuid,uuid,uuid,jsonb)";
  const hash = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");
  const original = sqlOf("4285_trail_fare_commands.sql").split("CREATE FUNCTION public.trail_fare_credit(")[1]?.split("$$")[1];
  assert.ok(original);
  const changes = (sql: string) => {
    const block = sql.match(/DO \$limit\$([\s\S]*?)END \$limit\$;/)?.[1];
    assert.ok(block?.includes(signature));
    const values = block?.match(/FROM \(VALUES([\s\S]*?)\) AS v\(/)?.[1];
    assert.ok(values);
    return values;
  };
  let body = original;
  function replaceOnce(from: string, to: string) {
    assert.ok(from);
    assert.equal(body.split(from).length, 2, "each substitution must match exactly once");
    body = body.replace(from, () => to);
  }
  for (const [, before, after] of changes(apply).matchAll(/\$old\$([\s\S]*?)\$old\$,\s*\$new\$([\s\S]*?)\$new\$/g)) {
    replaceOnce(before!, after!);
  }
  assert.notEqual(body, original);
  assert.ok(apply.includes("('" + signature + "', true, true, '" + hash(body) + "')"));
  assert.ok(undo.includes("('" + signature + "', '" + hash(body) + "')"));
  assert.ok(preflight.includes("CASE WHEN later THEN '" + hash(body) + "' ELSE '" + hash(original) + "'"));
  for (const [, quoted, literal] of changes(undo).matchAll(/\((?:\$new\$([\s\S]*?)\$new\$|'([^']+)')\)/g)) {
    replaceOnce(quoted ?? literal!, "");
  }
  assert.equal(body, original);
});

describe("the Trail payment checks after 4395", () => {
  const boundary = ORDER.find(f => f.startsWith("2973_"))!;
  const file = "4385_trail_capture_withdrawal_fence.sql", later = "4395_trail_payment_cancellation.sql";
  const without = ORDER.filter(f => f !== later);
  const plan = (files: string[], applied: string[], source = sqlOf) => planPostconditionAmendments({
    files, applied: new Set(applied), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  const edited = (name: string) => (f: string) => sqlOf(f) + (f === name ? "\n-- changed" : "");

  it("keeps all 40 private helpers private, and only once the reviewed file is installed", () => {
    const helpers = [...sqlOf(later).matchAll(/\('public\.(trail_fare_\w+\([^']*\))', true, false, NULL\)/g)].map(m => m[1]!);
    assert.equal(new Set(helpers).size, 40);
    assert.ok(helpers.includes("trail_fare_shown(uuid)"));
    const current = plan([boundary], ORDER), before = plan([boundary], without);
    assert.deepEqual(current.refused, []);
    const boundaryText = current.blocks.find(b => b.line === 419)!.text;
    for (const signature of helpers) assert.equal(boundaryText.split(signature).length - 1, 2, signature);
    assert.equal(before.reasserted.length, 1, "a database without 4395 keeps the reviewed helpers of the files it has");
    const earlierText = before.blocks.find(b => b.line === 419)!.text;
    for (const signature of helpers) assert.equal(earlierText.includes(signature), false, signature);
    assert.equal(plan([boundary], ORDER, edited(later)).reasserted.length, 0, "an unreviewed 4395 exempts nothing");
  });

  it("reads 4385's four definitions as 4395 left them, and as 4385 left them before that", () => {
    const original = plan([file], without), current = plan([file], ORDER);
    assert.deepEqual(current.refused, []);
    assert.equal(current.blocks.length, 1);
    assert.ok(sqlOf(file).includes(original.blocks[0]!.text));
    const pins = (text: string): string[] => text.match(/'[0-9a-f]{64}'/g) ?? [];
    const was = pins(original.blocks[0]!.text), is = pins(current.blocks[0]!.text), own = pins(postconditionBlocks(sqlOf(later))[0]!.text);
    const credit = "'b8cfd9f4d4b2730ab0ad9c82b5673b70ff443db49636d861664d269322c39eab'";
    assert.ok(postconditionBlocks(sqlOf(later))[0]!.text.includes(`('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, true, ${credit})`));
    assert.deepEqual([...is, credit].sort(), [...own].sort(), "4395 pins the four 4385 definitions plus the separate credit function");
    assert.deepEqual(was.map((pin, i) => pin === is[i]), [true, false, true, false]);
    assert.ok(isAssertionOnlyDoBlock(current.blocks[0]!.text));
    assert.equal(is.reduce((text, pin, i) => text.replace(pin, was[i]!), current.blocks[0]!.text), original.blocks[0]!.text, "nothing else changed");
    for (const name of [file, later]) assert.deepEqual(plan([file], ORDER, edited(name)).blocks, original.blocks);
  });
});

it("pins all four last-call functions and their grants only after reviewed 4390", () => {
  const file = "4350_roam_inbox_receipts.sql", later = "4390_roam_last_call.sql";
  const plan = (applied: string[], source = sqlOf) => planPostconditionAmendments({
    files: [file], applied: new Set(applied), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  const original = plan([file]);
  const current = plan([file, later]);
  assert.equal(current.blocks.length, 1);
  assert.deepEqual(current.refused, []);
  const text = current.blocks[0]!.text;
  assert.ok(isAssertionOnlyDoBlock(text));
  assert.match(text, /IS DISTINCT FROM item.updated/);
  assert.match(text, /roam_issue_last_call\(uuid\)/);
  assert.equal(text.match(/has_function_privilege/g)?.length, 3);
  assert.match(text, /roam_inbox_receipts/);
  assert.match(text, /roam_delivery_jobs/);
  for (const name of [file, later]) {
    assert.deepEqual(plan([file, later], f => sqlOf(f) + (f === name ? "\n-- changed" : "")).blocks, original.blocks);
  }
});

// Run against real catalogs by docs/qualification/migration-crosswalk-dec18/check-service-boundary.mjs.
it("asks for the four server limits of owner decision D1 after every apply, and fails on an open one", () => {
  assert.deepEqual(limitsVerdict([]).ok, true);
  const open = SERVER_PRIVILEGE_LIMITS.map(([filename, privilege, tbl]) => ({ filename, privilege, tbl }));
  assert.equal(open.length, 4);
  for (const o of open) {
    const verdict = limitsVerdict([o]);
    assert.equal(verdict.ok, false);
    assert.ok(verdict.detail.includes(`service_role has ${o.privilege} on public.${o.tbl}, which ${o.filename} takes away`));
    assert.ok(OPEN_LIMITS_SQL.includes(`('${o.filename}', '${o.privilege}', '${o.tbl}')`));
  }
  assert.ok(!/\b(insert into|update|delete|grant|revoke|create|alter|drop)\b/i.test(OPEN_LIMITS_SQL), "read-only");
  const certify = readFileSync(resolve(HERE, "..", "scripts", "certifyMigrations.ts"), "utf8");
  const asked = certify.indexOf("query<OpenLimit>(OPEN_LIMITS_SQL).then(limitsVerdict"), stage4 = certify.indexOf("// ── STAGE 4");
  assert.ok(asked > certify.indexOf("// ── STAGE 3") && asked < stage4, "asked in stage 3");
  assert.match(certify.slice(asked, stage4), /if \(!record\(STAGES\[2\] \+ " \(server limits\)", limits\)\) \{\s+return finish\(results, failedStage\);/);
});

describe("rehearsal rollback receipts", () => {
  const dir = resolve(HERE, "../../../../db/rollback");
  for (const number of ["4406", "4407", "4408", "4412"]) {
    it(`removes only the ${number} receipt before committing the rollback`, () => {
      const files = ORDER.filter(name => name.startsWith(number + "_"));
      const scripts = readdirSync(dir).filter(name => name.includes(`-${number}-`) && name.endsWith("-rollback.sql"));
      assert.equal(files.length, 1);
      assert.equal(scripts.length, 1);
      const text = readFileSync(join(dir, scripts[0]!), "utf8");
      const deletes = text.match(/DELETE FROM public\.schema_migration_ledger[^;]*;/gi);
      assert.deepEqual(deletes, [`DELETE FROM public.schema_migration_ledger WHERE filename='${files[0]}';`]);
      const offset = text.indexOf(deletes![0]!);
      assert.ok(text.indexOf("BEGIN;") >= 0 && text.indexOf("BEGIN;") < offset && offset < text.indexOf("COMMIT;"));
    });
  }
});

describe("installed tax, booking decision and trip proposal checks", () => {
  const history = ["4460_trail_departure_after_lost_dispute.sql", "4467_rab_one_change_decision.sql", "4471_trip_proposal_expiry.sql", "4473_trip_places_under_the_lock.sql", "4474_trip_proposal_finished_plan.sql", "4491_rab_confirmed_tax.sql", "4492_rab_booking_change_amounts.sql"];
  const check = (id: string, later: string[], altered = "", installed = true) => {
    const owner = history.find(name => name.startsWith(id + "_"))!;
    assert.ok(needsOwnerHistory(owner));
    const applied = new Set(history.filter(name => later.includes(name.slice(0,4))));
    if (installed) applied.add(owner);
    const plan = planPostconditionAmendments({
      files: [owner], applied, amendments: POSTCONDITION_AMENDMENTS,
      sqlOf: f => sqlOf(f) + (altered && f.startsWith(altered) ? "\n-- changed" : ""),
    });
    assert.deepEqual(plan.refused, []);
    const block = plan.blocks.find(b => b.line === ({"4460":48,"4467":427,"4471":48,"4491":7} as Record<string,number>)[id])!;
    assert.ok(isAssertionOnlyDoBlock(block.text));
    assert.deepEqual(block.dropped,[]);
    return block.text;
  };
  for (const [id, later, digests] of [
    ["4460", ["4491"], ["212d395026d429b399a4ea58790d2819"]],
    ["4467", ["4492"], ["42ae21a21e1271e84024e26d80fe18cf","03499aebd912e01307d008490bc63591"]],
    ["4471", ["4473"], ["3a42975afa75597a1e936dbc2b7f5a82"]],
    ["4471", ["4474"], ["b7f868a1d3d80bf2d7cb6b8f6b5989d8"]],
    ["4471", ["4473","4474"], ["4463bd0bf3a5385b6fd1945766a5d40a"]],
    ["4491", [], ["4559ddc4fb5b6823791f1c049841a0c723f01f3cb8bcc5d8628f96f532cee425","ab47dada6e54a3046a5638aee4d96a6ea9f7e5fca1d1e4f4b85b1e0683cdad56"]],
  ] as const) {
    it(id + " with " + (later.join(" and ") || "its own receipt") + " needs all recorded sources intact", () => {
      const original = check(id, [], "", false);
      const active = check(id, [...later]);
      assert.notEqual(active, original);
      for (const digest of digests) assert.ok(active.includes(digest));
      assert.equal(check(id,[...later],"",false),original);
      if (later.length) assert.equal(check(id, []), original);
      for (const changed of [id,...later]) assert.equal(check(id,[...later],changed), original);
      // Nothing beyond the specific body hashes can be changed.
      const mask = (s: string) => s.replace(/'[0-9a-f]{32,64}'/g, "'digest'");
      assert.equal(mask(active), mask(original));
    });
  }
});

describe("4476 host selection after the proposed 4499", () => {
  const file = "4476_telegraph_repeats_and_group_host.sql";
  const later = "4499_telegraph_host_eligibility.sql";
  const plan = (files: string[], source = sqlOf) => planPostconditionAmendments({
    files: [file], applied: new Set(files), amendments: POSTCONDITION_AMENDMENTS, sqlOf: source,
  });
  const original = "1a4fde66146a78c61b8035bdab444c62";
  const installed = "095a3e372b808e6bea158000ecfc09d7";

  it("checks the installed body in both the preflight and final assertions", () => {
    const before = plan([file]), after = plan([file, later]);
    assert.deepEqual(before.refused, []);
    assert.deepEqual(after.refused, []);
    assert.deepEqual(before.blocks.filter(b => b.text.includes(original)).map(b => b.line), [38, 256]);
    assert.deepEqual(after.blocks, before.blocks.map(b => ({ ...b, text: b.text.replace(original, installed) })));
  });

  it("keeps the old checks if either source differs or a receipt is absent", () => {
    for (const changed of [file, later]) {
      const source = (f: string) => sqlOf(f) + (f === changed ? "\n-- unknown" : "");
      for (const result of [plan([file, later], source), plan([file, later].filter(f => f !== changed))]) {
        assert.ok(!result.blocks.some(b => b.text.includes(installed)));
      }
    }
  });
});
