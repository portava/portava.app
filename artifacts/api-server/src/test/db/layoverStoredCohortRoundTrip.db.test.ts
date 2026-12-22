/**
 * The stored-decision cohort on REAL PostgreSQL (the pressed chain, every
 * migration replayed): written by the application's own decision writer,
 * collected back through the storage path in pages by a SEPARATE PROCESS,
 * frozen, verified and replayed — and every way that read can go wrong,
 * reproduced against the real store (layover-certification R-2; census-layover
 * L241's historical half). Synthetic travellers only; the database is a clone
 * dropped on close.
 *
 * Run: LOCAL_DB_URL=… node --import tsx/esm --test src/test/db/layoverStoredCohortRoundTrip.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb } from "./pressedLayoverDb.js";
import { openCohortDatabase, openLeasedCohortReader, seedCohort, writeCohortDecisions, type StepOutcome } from "./layoverStoredCohortDb.js";
import { COHORT_SESSIONS, COHORT_WINDOW, ROUTE_WINDOW, resolvedSteps, sessionIdOf, travellerIdOf } from "../fixtures/layoverStoredCohortSpec.js";
import {
  collectStoredCohort,
  freezeCohort,
  readSessionOwners,
  replayCohort,
  verifyFrozenCohort,
  type CohortRow,
  type FrozenCohort,
} from "../../services/layover/replay/layoverStoredCohort.js";
import { certifySessionFeasibility } from "../../services/airport/LayoverFeasibility.js";
import { LAYOVER_ENGINE_VERSION } from "../../services/airport/LayoverSafetyEngine.js";
import { persistDecision } from "../../services/layover/LayoverDecisionStore.js";
import { explainSnapshot, replaySessionDecisions } from "../../services/layover/LayoverDecisionService.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(HERE, "../../..");
const KEYS = ["S01-tpe-6h-ladder", "S02-late-arrival", "S03-shortened-departure", "S07-traffic-delay", "S12-exact-cutoffs", "S14a-shared-flight", "S14b-shared-flight", "S15-second-session-same-traveller"];
const SESSIONS = COHORT_SESSIONS.filter((s) => KEYS.includes(s.key));
const EXPECTED_ROWS = SESSIONS.reduce((n, s) => n + s.steps.length, 0);
const writer = { certify: certifySessionFeasibility as never, persist: persistDecision as never };
const sid = (key: string) => sessionIdOf(COHORT_SESSIONS.find((s) => s.key === key)!);

/** A client whose `n`th row page loses all but `keep` rows: a truncated read on the real store. */
function truncating(client: any, page: number, keep: number) {
  let n = 0;
  return {
    from(t: string) {
      const qb = client.from(t);
      return {
        select(c: string, o?: { head?: boolean }) {
          const b = qb.select(c, o);
          if (o?.head) return b;
          const then = b.then.bind(b);
          b.then = (res: (v: any) => unknown, rej: (e: unknown) => unknown) => then((v: any) => { n += 1; return res(n === page && Array.isArray(v.data) ? { ...v, data: v.data.slice(0, keep) } : v); }, rej);
          return b;
        },
      };
    },
  } as any;
}

describe("stored Layover decisions — written, collected in another process, frozen, replayed", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let outcomes: StepOutcome[];
  let tmp: string;

  before(async () => {
    tmp = mkdtempSync(path.join(process.env["TMPDIR"] ?? tmpdir(), "layover-stored-cohort-"));
    db = await openPressedLayoverDb();
    await db.setFlags({ layover_decision_persistence_enabled: true, layover_canonical_snapshot_enabled: false });
    await seedCohort(db, SESSIONS);
    await db.setFlags({ layover_canonical_snapshot_enabled: true });
    outcomes = await writeCohortDecisions(db, SESSIONS, writer);
  });
  after(async () => { await db?.close(); rmSync(tmp, { recursive: true, force: true }); });

  it("the application's writer stored every decision, through the compare-and-swap", async () => {
    assert.equal(outcomes.length, EXPECTED_ROWS);
    assert.deepEqual([...new Set(outcomes.map((o) => o.state))], ["recorded"], JSON.stringify(outcomes.filter((o) => o.state !== "recorded")));
    const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.layover_certified_computations");
    assert.equal(n, EXPECTED_ROWS);
    const [{ n: stated }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.layover_certified_computations WHERE expected_active_version IS NOT NULL");
    assert.equal(stated, EXPECTED_ROWS, "every write stated its active-snapshot expectation (3873)");
  });

  it("collects the whole cohort in pages, in the store's own order, ties across page boundaries included", async () => {
    const r = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 4, expectedRows: EXPECTED_ROWS });
    assert.ok(r.ok, r.ok ? "" : `${r.reason}: ${r.detail}`);
    assert.equal(r.pages, Math.ceil(EXPECTED_ROWS / 4));
    const direct = await db.query<{ snapshot_id: string; computed_at: string }>("SELECT snapshot_id, computed_at::text FROM public.layover_certified_computations ORDER BY computed_at, snapshot_id");
    assert.deepEqual(r.rows.map((x) => x.snapshot_id), direct.map((x) => x.snapshot_id));
    let inside = 0;
    for (let b = 4; b < r.rows.length; b += 4) if (r.rows[b - 1]!.computed_at === r.rows[b]!.computed_at) inside += 1;
    assert.ok(inside >= 1, "the fixture must put at least one page boundary inside a tied instant");
  });

  it("the reusable database is closed to standalone writers and readers without the parent lease", async () => {
    await assert.rejects(openCohortDatabase(db.databaseUrl!), /opens only/);
    await assert.rejects(openLeasedCohortReader(db.databaseUrl!, 0), /Missing cohort lease owner/);
    await assert.rejects(openLeasedCohortReader(db.databaseUrl!, 2147483647), /No active parent cohort lease/);
  });

  it("a SEPARATE PROCESS reads the same rows back, freezes them, and the freeze verifies here", async () => {
    const [{ owner }] = await db.query<{ owner: number }>("SELECT pg_backend_pid() AS owner");
    const out = path.join(tmp, "frozen.json");
    const script = path.join(tmp, "reader.mts"); // .mts: the temp dir has no package.json, and the reader uses top-level await
    writeFileSync(script, `
      import { writeFileSync } from "node:fs";
      import { openLeasedCohortReader } from ${JSON.stringify(path.join(HERE, "layoverStoredCohortDb.ts"))};
      import { collectStoredCohort, freezeCohort } from ${JSON.stringify(path.join(API_DIR, "src/services/layover/replay/layoverStoredCohort.ts"))};
      import { COHORT_WINDOW } from ${JSON.stringify(path.join(API_DIR, "src/test/fixtures/layoverStoredCohortSpec.ts"))};
      const db = await openLeasedCohortReader(process.env.COHORT_DB_URL, Number(process.env.COHORT_OWNER));
      const r = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 3, expectedRows: Number(process.env.EXPECTED_ROWS) });
      await db.close();
      if (!r.ok) { console.error(r.reason, r.detail); process.exit(3); }
      writeFileSync(${JSON.stringify(out)}, JSON.stringify(freezeCohort(r.rows, { origin: "synthetic-lab", label: "child", writerRevision: "parent", readerRevision: "child", collectedAt: new Date().toISOString(), scope: { ...COHORT_WINDOW, sessionCount: null }, pageSize: 3, pages: r.pages, rowCountAtStart: r.total, rowCountAtEnd: r.rows.length })));
      console.log("child pid", process.pid, "rows", r.rows.length, "pages", r.pages);
    `);
    const child = spawnSync(process.execPath, ["--import", "tsx/esm", script], { cwd: API_DIR, encoding: "utf8", env: { ...process.env, COHORT_DB_URL: db.databaseUrl!, COHORT_OWNER: String(owner), EXPECTED_ROWS: String(EXPECTED_ROWS) } });
    assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
    assert.match(child.stdout, /child pid \d+ rows \d+ pages \d+/);
    assert.notEqual(Number(/child pid (\d+)/.exec(child.stdout)![1]), process.pid);
    const frozen = JSON.parse(readFileSync(out, "utf8")) as FrozenCohort;
    assert.deepEqual(verifyFrozenCohort(frozen, { rows: EXPECTED_ROWS, byEngineVersion: { [LAYOVER_ENGINE_VERSION]: EXPECTED_ROWS } }), []);
    const here = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 5 });
    assert.ok(here.ok);
    const mine = freezeCohort(here.rows, frozen.provenance);
    assert.deepEqual(mine.rows.map((r) => r.sha256), frozen.rows.map((r) => r.sha256), "another process, another page size, the same rows byte for byte");
  });

  it("every row replays under its own engine and belongs to its session's owner", async () => {
    const r = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 7 });
    assert.ok(r.ok);
    const owners = await readSessionOwners(db.client, r.rows.map((x) => x.session_id));
    assert.ok(owners.ok);
    const replay = replayCohort(r.rows, owners.owners);
    assert.equal(replay.summary.matched, EXPECTED_ROWS);
    assert.deepEqual(replay.ownerViolations, []);
    for (const row of r.rows) assert.equal(row.user_id, travellerIdOf(SESSIONS.find((s) => sessionIdOf(s) === row.session_id)!.traveller));
  });

  it("an older decision stays explainable after newer disruptions, and only in its own session", async () => {
    const s03 = sid("S03-shortened-departure");
    const rows = await db.query<{ snapshot_id: string; verdict: string; hard_return_time: string }>(`SELECT snapshot_id, verdict, hard_return_time::text FROM public.layover_certified_computations WHERE session_id = '${s03}' ORDER BY computed_at`);
    assert.equal(rows.length, 4);
    const oldest = await explainSnapshot(db.client, s03, rows[0]!.snapshot_id);
    assert.ok(oldest.ok, oldest.ok ? "" : oldest.reason);
    if (oldest.ok) {
      assert.equal(oldest.explanation.decision.result.verdict, rows[0]!.verdict);
      assert.equal(Date.parse(oldest.explanation.decision.result.hardReturnTime), Date.parse(rows[0]!.hard_return_time));
      assert.notEqual(rows[0]!.hard_return_time, rows[3]!.hard_return_time, "the session's later decisions moved the deadline");
    }
    const elsewhere = await explainSnapshot(db.client, sid("S02-late-arrival"), rows[0]!.snapshot_id);
    assert.equal(elsewhere.ok ? "ok" : elsewhere.reason, "not_found", "a snapshot is not explained under another session");
    const missing = await explainSnapshot(db.client, s03, "snap:" + "0".repeat(32));
    assert.equal(missing.ok ? "ok" : missing.reason, "not_found");
  });

  it("the session replay refuses an engine that is not running, and replays its own", async () => {
    const s01 = sid("S01-tpe-6h-ladder");
    const own = await replaySessionDecisions(db.client, s01, LAYOVER_ENGINE_VERSION);
    assert.ok(own.ok && own.summary.matched === 4 && own.summary.mismatched === 0);
    const other = await replaySessionDecisions(db.client, s01, "2026.09.22-1");
    assert.equal(other.ok ? "replayed" : other.reason, "engine_version_not_running");
  });

  it("through RLS a traveller reads their own decisions and none of anyone else's", async () => {
    const all = await db.query<{ snapshot_id: string; user_id: string }>("SELECT snapshot_id, user_id::text FROM public.layover_certified_computations");
    await db.exec("GRANT SELECT ON public.layover_certified_computations TO authenticated"); // the row policy behind the rights 4399 took
    for (const t of ["traveller-01", "traveller-14", "traveller-15"]) {
      const id = travellerIdOf(t);
      const { data, error } = await db.userClient(id).from("layover_certified_computations").select("snapshot_id,user_id").in("snapshot_id", all.map((r) => r.snapshot_id));
      assert.equal(error, null);
      assert.deepEqual((data as Array<{ snapshot_id: string }>).map((r) => r.snapshot_id).sort(), all.filter((r) => r.user_id === id).map((r) => r.snapshot_id).sort(), t);
    }
  });

  it("an empty window and a filter that admits nothing are refused, not passed", async () => {
    const empty = await collectStoredCohort(db.client, ROUTE_WINDOW, { pageSize: 4 });
    assert.equal(empty.ok ? "ok" : empty.reason, "empty_cohort");
    const filtered = await collectStoredCohort(db.client, { ...COHORT_WINDOW, sessionIds: [sessionIdOf(COHORT_SESSIONS.find((s) => s.key === "S13a-2h-domestic")!)] }, { pageSize: 4 });
    assert.equal(filtered.ok ? "ok" : filtered.reason, "empty_cohort");
  });

  it("a truncated page, an unavailable store and a failed read are refused on the real store", async () => {
    const short = await collectStoredCohort(truncating(db.client, 2, 1), COHORT_WINDOW, { pageSize: 4 });
    assert.equal(short.ok ? "ok" : short.reason, "short_page");
    db.bridge.faults.push((req) => (req.target === "layover_certified_computations" ? { status: 404, body: { code: "PGRST205", message: "Could not find the table 'public.layover_certified_computations' in the schema cache" } } : null));
    try {
      const gone = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 4 });
      assert.equal(gone.ok ? "ok" : gone.reason, "storage_unavailable");
    } finally { db.bridge.faults.length = 0; }
    let n = 0;
    db.bridge.faults.push((req) => (req.target === "layover_certified_computations" && ++n === 3 ? { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } } : null));
    try {
      const failed = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 4 });
      assert.equal(failed.ok ? "ok" : failed.reason, "read_failed");
      if (!failed.ok) assert.equal(failed.pages, 2);
    } finally { db.bridge.faults.length = 0; }
  });

  it("an interrupted collection is refused; a decision written mid-collection is a count drift", async () => {
    const stopped = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 4, beforePage: (p) => { if (p === 3) throw new Error("operator stopped the export"); } });
    assert.equal(stopped.ok ? "ok" : stopped.reason, "interrupted");
    if (!stopped.ok) assert.equal(stopped.collected, 8);
    const s01 = COHORT_SESSIONS.find((s) => s.key === "S01-tpe-6h-ladder")!;
    const last = resolvedSteps(s01).at(-1)!;
    const drift = await collectStoredCohort(db.client, COHORT_WINDOW, {
      pageSize: 4,
      beforePage: async (p) => {
        if (p !== 2) return;
        const record = certifySessionFeasibility(last.airport, { id: sessionIdOf(s01), ...last.session } as never, { nowMs: last.step.nowMs + 60_000, entry: last.entry as never });
        const w = await persistDecision(db.client, travellerIdOf(s01.traveller), sessionIdOf(s01), record);
        assert.ok(w.ok && w.state === "recorded", JSON.stringify(w));
      },
    });
    assert.equal(drift.ok ? "ok" : drift.reason, "count_drift");
    const after = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 4, expectedRows: EXPECTED_ROWS });
    assert.equal(after.ok ? "ok" : after.reason, "expected_count_mismatch", "the frozen row count no longer matches the store");
  });

  it("a stored row whose decision was altered in the store does not replay (UPDATE is refused, so the edit is simulated on the read)", async () => {
    const r = await collectStoredCohort(db.client, COHORT_WINDOW, { pageSize: 50 });
    assert.ok(r.ok);
    const rows = r.rows.map((x, i) => (i === 0 ? ({ ...x, usable_minutes: (x.usable_minutes as number) + 30 } as CohortRow) : x));
    assert.equal(replayCohort(rows, null).summary.mismatched, 1);
    await assert.rejects(db.exec(`UPDATE public.layover_certified_computations SET usable_minutes = usable_minutes + 30 WHERE snapshot_id = '${r.rows[0]!.snapshot_id}'`), /immutable|3896|not allowed|cannot/i);
  });
});
