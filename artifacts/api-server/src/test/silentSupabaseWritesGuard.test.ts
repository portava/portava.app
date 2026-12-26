/**
 * checkSilentSupabaseWrites — unit tests for the silent-write guard.
 *
 * The guard's claim: an empty (or comment-only) catch around an awaited
 * supabase WRITE (.insert/.update/.upsert/.delete/.rpc) is dead code, because
 * supabase-js resolves rather than throws on a DB error — so the failure is
 * silently discarded. These fixtures pin every decision the scanner makes.
 *
 * Run: node --import tsx/esm --test src/test/silentSupabaseWritesGuard.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  findSilentSupabaseWrites,
  compareToBaseline,
  sanitize,
  scanTree,
  BASELINE_PATH,
  ESCAPE_HATCH,
} from "../scripts/checkSilentSupabaseWrites.js";

const F = "fixture.ts";

describe("findSilentSupabaseWrites — try/catch shape", () => {
  it("flags an empty catch around an awaited insert", () => {
    const src = `
      async function f(sc: any) {
        try {
          await sc.from("t").insert({ a: 1 });
        } catch {}
      }`;
    const v = findSilentSupabaseWrites(src, F);
    assert.equal(v.length, 1);
    assert.equal(v[0].shape, "try-catch");
  });

  it("flags a comment-only catch (comments are not handling)", () => {
    const src = `
      async function f(sc: any) {
        try {
          await sc.rpc("do_thing", { x: 1 });
        } catch {
          // non-fatal
        }
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 1);
  });

  it("does NOT flag a catch containing real handling (a log call)", () => {
    const src = `
      async function f(sc: any) {
        try {
          await sc.from("t").update({ a: 1 }).eq("id", "x");
        } catch (err) {
          logger.warn({ err }, "update failed");
        }
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });

  it(`does NOT flag an empty catch carrying the "${ESCAPE_HATCH}" escape hatch`, () => {
    const src = `
      async function f(sc: any) {
        try {
          await sc.from("t").delete().eq("id", "x");
        } catch {
          // ${ESCAPE_HATCH}: intentional fire-and-forget cleanup
        }
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });

  it("does NOT flag an empty catch whose try body has no supabase write (read-only)", () => {
    const src = `
      async function f(sc: any) {
        try {
          const { data } = await sc.from("t").select("id").eq("id", "x");
          JSON.parse(String(data));
        } catch {}
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });

  it("does NOT implicate the outer catch for a write inside a handled nested try", () => {
    const src = `
      async function f(sc: any) {
        try {
          try {
            await sc.from("t").insert({ a: 1 });
          } catch (err) {
            logger.warn({ err }, "handled");
          }
          JSON.parse("{}");
        } catch {}
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });

  it("is not fooled by braces or 'catch' inside string literals", () => {
    const src = `
      async function f(sc: any) {
        try {
          const s = "} catch {} { try {";
          await sc.from("t").insert({ a: s });
        } catch {}
      }`;
    const v = findSilentSupabaseWrites(src, F);
    assert.equal(v.length, 1, "the real empty catch is still flagged");
  });
});

describe("findSilentSupabaseWrites — promise .catch shape", () => {
  it("flags .catch(() => {}) on a supabase write chain", () => {
    const src = `
      function f(sc: any) {
        sc.from("t").insert({ a: 1 }).then(() => {}).catch(() => {});
      }`;
    const v = findSilentSupabaseWrites(src, F);
    assert.equal(v.length, 1);
    assert.equal(v[0].shape, "promise-catch");
  });

  it("does NOT flag .catch(() => {}) on a non-supabase chain", () => {
    const src = `
      function f() {
        fetch("https://x").then(() => {}).catch(() => {});
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });

  it("does NOT flag a .catch with a real handler body", () => {
    const src = `
      function f(sc: any) {
        sc.from("t").insert({ a: 1 }).catch((e: any) => { logger.warn({ e }, "x"); });
      }`;
    assert.equal(findSilentSupabaseWrites(src, F).length, 0);
  });
});

describe("findSilentSupabaseWrites — dropped insertInAppNotice error", () => {
  const shapes = (body: string) =>
    findSilentSupabaseWrites(`async function f(sc: any) {\n${body}\n}`, F).map((v) => v.shape);

  it("flags every way of calling it without reading the error", () => {
    for (const body of [
      `await insertInAppNotice(sc, { a: 1 });`,
      `void insertInAppNotice(sc, { a: 1 });`,
      // The exact form 20a200819 left in routes/events.ts.
      `await Promise.allSettled(rows.map((r: any) => insertInAppNotice(sc, { a: r.id })));`,
      `await insertInAppNotice(sc, { a: 1 }).then(() => {});`,
      `await insertInAppNotice(sc, { a: 1 }).then(({ error }) => {});`,
      `const { error } = await insertInAppNotice(sc, { a: 1 });`,
      `const { error: lost } = await insertInAppNotice(sc, { a: 1 }); log({ error: 1 });`,
      `{ const { error } = await insertInAppNotice(sc, { a: 1 }); } const { error } = await other(); if (error) log(error);`,
    ]) assert.deepEqual(shapes(body), ["dropped-notice"], body);
  });

  it("does NOT flag a call whose error is read, or one with the escape hatch", () => {
    for (const body of [
      `const { error } = await insertInAppNotice(sc, { a: 1 }); if (error) logger.warn({ err: error }, "x");`,
      `const { error: notifyErr } = await insertInAppNotice(sc, { a: 1 }); if (notifyErr) logger.warn({ err: notifyErr }, "x");`,
      `await insertInAppNotice(sc, { a: 1 }).then(({ error }) => { if (error) logger.warn({ err: error }, "x"); });`,
      `// ${ESCAPE_HATCH}: a test double\n await insertInAppNotice(sc, { a: 1 });`,
    ]) assert.deepEqual(shapes(body), [], body);
  });

  it("does NOT flag the helper's own declaration", () => {
    assert.deepEqual(findSilentSupabaseWrites(
      `export async function insertInAppNotice(db: any, row: any) { return db.from("notifications").insert(row); }`, F), []);
  });

  it("the review prompt in routes/events.ts fails the guard again if its log line goes", () => {
    const src = readFileSync(new URL("../routes/events.ts", import.meta.url), "utf8");
    const dropped = (s: string) => findSilentSupabaseWrites(s, F).filter((v) => v.shape === "dropped-notice").length;
    const cut = src.replace(/\.then\(\(\{ error \}\) => \{ if \(error\) req\.log\?\.warn\([^\n]*review prompt: in-app notice not stored"\); \}\)/, "");
    assert.notEqual(cut, src, "the log line is gone from routes/events.ts");
    assert.deepEqual([dropped(src), dropped(cut)], [0, 1]);
  });
});

describe("compareToBaseline — ratchet semantics", () => {
  const v = (file: string, line: number) =>
    ({ file, line, shape: "try-catch" as const, call: "await sc.from(t).insert(" });

  it("a file at its baselined count passes; above it, the excess is NEW", () => {
    const found = [v("a.ts", 1), v("a.ts", 2), v("b.ts", 3)];
    const { newViolations, staleEntries } = compareToBaseline(found, { "a.ts": 2, "b.ts": 1 });
    assert.equal(newViolations.length, 0);
    assert.equal(staleEntries.length, 0);

    const grown = compareToBaseline([...found, v("a.ts", 9)], { "a.ts": 2, "b.ts": 1 });
    assert.equal(grown.newViolations.length, 1, "one above baseline = one NEW");
  });

  it("an unbaselined file's violations are all NEW", () => {
    const { newViolations } = compareToBaseline([v("c.ts", 5)], {});
    assert.equal(newViolations.length, 1);
  });

  it("a fixed site makes its baseline entry stale (must be lowered)", () => {
    const { staleEntries } = compareToBaseline([v("a.ts", 1)], { "a.ts": 2 });
    assert.deepEqual(staleEntries, [{ file: "a.ts", baselined: 2, found: 1 }]);
  });
});

describe("sanitize", () => {
  it("blanks strings and comments but preserves length and newlines", () => {
    const src = `const a = "x{y}"; // } catch {\n/* try { */ const b = 1;`;
    const out = sanitize(src);
    assert.equal(out.length, src.length);
    assert.equal(out.split("\n").length, src.split("\n").length);
    assert.ok(!out.includes("x{y}"), "string contents blanked");
    assert.ok(!out.includes("catch"), "comment contents blanked");
    assert.ok(out.includes("const b = 1"), "code preserved");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// ENFORCEMENT — the fixtures above prove the SCANNER works; this proves the
// REPOSITORY is clean, which is a different claim and the one CI was missing.
// ══════════════════════════════════════════════════════════════════════════════
//
// `check:silent-supabase-writes` is invoked by scripts/run-all-checks.sh, which
// reaches CI only through the api-server `check:all` step in live-db.yml. That
// job needs Supabase credentials, contends for a shared CI database, and is the
// tier that goes missing from a rollup when runs are cancelled or slot-starved.
// Its ten static siblings — check:schema-references, check:enum-literals,
// check:writerless-reads and the rest — run in ci.yml's credential-free
// `api-server-static` job instead, where nothing can starve them.
//
// So this guard was the only one of the family whose enforcement depended on a
// database being reachable, for a question that never needed one: it reads .ts
// files off disk. These two cases move it into `pnpm test`, which runs in the
// credential-free tests job. Nothing in the workflow changes, and the guard now
// fails in a tier that cannot be starved.
//
// Mirrors "the committed baseline matches the tree exactly, in both directions"
// in silentSupabaseReadsGuard.test.ts — same property, same wording, so the two
// halves of the family stay legible as one idea.
describe("the guard is enforced, not merely tested", () => {
  const baseline = () =>
    JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>;

  it("the committed baseline matches the tree exactly, in both directions", () => {
    const { newViolations, staleEntries } = compareToBaseline(scanTree(), baseline());
    assert.deepEqual(
      newViolations.map((v) => `${v.file}:${v.line}`), [],
      "NEW silent supabase write(s). supabase-js RESOLVES on a DB error, so an " +
      "empty catch around an awaited write discards the failure. Destructure " +
      "{ error } and handle it, or annotate the site `// resolves-not-throws-ok:`.",
    );
    assert.deepEqual(
      staleEntries, [],
      "STALE baseline entries — a site was fixed without lowering its count. " +
      "The ratchet is shrink-only; leaving the count high re-admits the defect.",
    );
  });

  it("the subject has not vanished — 12 file entries, 14 sites", () => {
    // A scan that finds nothing passes `newViolations: []` trivially. The stale
    // check already catches a fully broken walk (all 12 entries would read as
    // stale), but not a walk that silently loses SOME of the tree. Pinning both
    // totals means a scanner that quietly stops seeing files fails here rather
    // than reporting a clean repository.
    //
    // These numbers are shrink-only, like the baseline itself. Lowering a
    // baseline count because a site was genuinely fixed is expected — update
    // both numbers in the same commit, and never raise either.
    const b = baseline();
    assert.equal(Object.keys(b).length, 12, "baseline file entries");
    assert.equal(Object.values(b).reduce((a, n) => a + n, 0), 14, "baselined sites");
    assert.equal(scanTree().length, 14, "sites actually found in the tree");
  });
});
