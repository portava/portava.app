/**
 * PERF-005: callers that miss a remembered flag row, or the promoted-scope list,
 * at the same moment wait for one read — and never for longer than a bound, never
 * for a read begun before a flag write, and never receive another caller's error.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=x \
 *      node --import tsx/esm --test src/test/sharedMissReads.test.ts
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getFlagRow, isFlagEnabled, isKillSwitchEngaged, readFlagState } from "../lib/featureFlags.js";
import {
  _hotPathCacheContentsForTest, _markHotPathCacheableForTest, _resetHotPathCachesForTest, invalidateFeatureFlagCache,
} from "../lib/hotPathCache.js";
import { _clearPromotedScopeCache, readLiveClaims } from "../lib/liveClaimRead.js";
import { SHARED_MISS_WAIT_MS, SharedMisses } from "../lib/sharedMiss.js";

const tick = () => new Promise<void>((r) => setImmediate(r));
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Held { answer: (v: unknown) => void; fail: (e: unknown) => void }

/** Every flag read is HELD until the test answers it, so simultaneous callers truly overlap. */
function heldFlags(opts: { remembered?: boolean } = {}) {
  const reads: Held[] = [];
  const b: any = {
    select: () => b, eq: () => b,
    maybeSingle: () => new Promise((answer, fail) => { reads.push({ answer, fail }); }),
  };
  const sc = { from: () => b };
  if (opts.remembered !== false) _markHotPathCacheableForTest(sc);
  return { sc, reads };
}
const row = (enabled: boolean) => ({ data: { enabled }, error: null });
const ERROR = { data: null, error: { message: "connection refused", code: "08006" } };

beforeEach(() => { _resetHotPathCachesForTest(); _clearPromotedScopeCache(); });

describe("flag rows — simultaneous misses", () => {
  it("twenty callers, three different readers, one read; each applies its own polarity", async () => {
    const { sc, reads } = heldFlags();
    const on = Array.from({ length: 18 }, () => isFlagEnabled(sc, "f"));
    const kill = isKillSwitchEngaged(sc, "f");
    const state = readFlagState(sc, "f");
    await tick();
    assert.equal(reads.length, 1);
    reads[0]!.answer(row(true));
    assert.deepEqual(await Promise.all(on), Array(18).fill(true));
    assert.equal(await kill, true);
    assert.equal(await state, "on");
    assert.equal(reads.length, 1);
  });

  it("an absent row is an answer too: one read", async () => {
    const { sc, reads } = heldFlags();
    const all = [isKillSwitchEngaged(sc, "f"), isKillSwitchEngaged(sc, "f")];
    await tick();
    reads[0]!.answer({ data: null, error: null });
    assert.deepEqual(await Promise.all(all), [false, false]);
    assert.equal(reads.length, 1);
  });

  it("different flags, and different columns of one flag, do not wait for each other", async () => {
    const { sc, reads } = heldFlags();
    const all = [isFlagEnabled(sc, "a"), isFlagEnabled(sc, "b"), getFlagRow(sc, "a")];
    await tick();
    assert.equal(reads.length, 3);
    reads.forEach((r) => r.answer({ data: { enabled: true, metadata: null }, error: null }));
    await Promise.all(all);
  });

  it("each caller gets its own copy of the row", async () => {
    const { sc, reads } = heldFlags();
    const all = Promise.all([getFlagRow(sc, "f"), getFlagRow(sc, "f"), getFlagRow(sc, "f")]);
    await tick();
    reads[0]!.answer({ data: { enabled: true, metadata: { mode: "legacy" } }, error: null });
    const [a, b, c] = await all;
    (a!.metadata as any).mode = "changed"; (b!.metadata as any).mode = "changed";
    assert.equal((c!.metadata as any).mode, "legacy");
    assert.equal(((await getFlagRow(sc, "f"))!.metadata as any).mode, "legacy");
    assert.equal(reads.length, 1);
  });

  for (const how of ["errors", "throws"] as const) {
    it(`the shared read ${how}: every waiter reads for itself and is answered by its OWN read`, async () => {
      const { sc, reads } = heldFlags();
      const all = [isKillSwitchEngaged(sc, "f"), isKillSwitchEngaged(sc, "f"), isKillSwitchEngaged(sc, "f")];
      await tick();
      assert.equal(reads.length, 1);
      if (how === "errors") reads[0]!.answer(ERROR); else reads[0]!.fail(new Error("fetch failed"));
      assert.equal(await all[0], true, "the caller whose read failed engages");
      await tick();
      assert.equal(reads.length, 3, "one read of its own for each waiter");
      assert.deepEqual(_hotPathCacheContentsForTest().flagKeys, [], "a failure was remembered");
      reads[1]!.answer(row(false)); reads[2]!.answer(ERROR);
      assert.equal(await all[1], false, "a waiter whose own read succeeds is not engaged by someone else's failure");
      assert.equal(await all[2], true, "a waiter whose own read fails still engages");
    });
  }

  it("a caller that asks after a flag write does not wait for a read begun before it, nor is answered from it", async () => {
    const { sc, reads } = heldFlags();
    const before = isFlagEnabled(sc, "f");
    await tick();
    invalidateFeatureFlagCache();
    const after = isFlagEnabled(sc, "f");
    await tick();
    assert.equal(reads.length, 2, "the later caller waited for the earlier read");
    reads[1]!.answer(row(false));
    assert.equal(await after, false);
    reads[0]!.answer(row(true)); // the state from before the write, arriving last
    assert.equal(await before, true);
    assert.equal(await isFlagEnabled(sc, "f"), false, "the overtaken answer was remembered");
    assert.equal(reads.length, 2);
  });

  it("a waiter already waiting when the write lands reads again rather than take the overtaken answer", async () => {
    const { sc, reads } = heldFlags();
    const first = isFlagEnabled(sc, "f"), waiter = isFlagEnabled(sc, "f");
    await tick();
    invalidateFeatureFlagCache();
    reads[0]!.answer(row(true));
    await first; await tick();
    assert.equal(reads.length, 2);
    reads[1]!.answer(row(false));
    assert.equal(await waiter, false);
    assert.equal(await isFlagEnabled(sc, "f"), false);
    assert.equal(reads.length, 2, "the waiter's own read, begun after the write, was not remembered");
  });

  it("several waiters behind one hung read all read at the bound: they do not queue behind each other", async () => {
    const { sc, reads } = heldFlags();
    void isFlagEnabled(sc, "f");
    const waiters = Array.from({ length: 4 }, () => isFlagEnabled(sc, "f"));
    await later(SHARED_MISS_WAIT_MS + 150); // under two bounds
    assert.equal(reads.length, 5, "a waiter that had waited once is waiting again");
    reads.slice(1).forEach((x) => x.answer(row(true)));
    assert.deepEqual(await Promise.all(waiters), [true, true, true, true]);
  });

  it("a read that hangs costs a waiter the bound, and nobody after it waits for that read", async () => {
    const { sc, reads } = heldFlags();
    void isFlagEnabled(sc, "f");
    const waiter = isFlagEnabled(sc, "f");
    await later(SHARED_MISS_WAIT_MS - 100);
    assert.equal(reads.length, 1, "the waiter gave up early");
    await later(250);
    assert.equal(reads.length, 2, "the waiter is still waiting for a read that hangs");
    reads[1]!.answer(row(true));
    assert.equal(await waiter, true);
    assert.equal(await isFlagEnabled(sc, "f"), true);
    assert.equal(reads.length, 2);
  });

  it("a client that is not remembered reads through every time, and starts its read at once", async () => {
    const { sc, reads } = heldFlags({ remembered: false });
    const all = [isFlagEnabled(sc, "f"), isFlagEnabled(sc, "f")];
    assert.equal(reads.length, 2, "the read no longer starts on the caller's own tick");
    reads.forEach((r) => r.answer(row(true)));
    await Promise.all(all);
  });
});

describe("the promoted-scope list — simultaneous misses", () => {
  const NOW = new Date("2026-09-28T12:00:00.000Z");
  const SUBJECT = "11111111-1111-4111-8111-111111111111";
  const GOOD = { data: [{ scope_key: "z1|crowd.level", expires_at: "2026-09-28T12:30:00.000Z", withdrawn_at: null }], error: null };
  const snapshot = {
    id: "snap-1", zone_id: "z1", claim_type: "crowd.level", value: { level: "busy" }, confidence: 0.95, source_count: 12,
    observed_at: "2026-09-28T11:50:00.000Z", expires_at: "2026-09-28T13:00:00.000Z", privacy_eligible: true,
    conflict_state: "none", source_class: "firsthand_unverified", computed_at: "2026-09-28T11:55:00.000Z",
  };
  function heldScopes() {
    const reads: Held[] = [];
    const sc = {
      from(table: string) {
        let flag = "";
        const q: any = {
          select: () => q, gt: () => q, in: () => q,
          eq: (_c: string, v: string) => { flag = v; return q; },
          maybeSingle: async () => row(flag !== "disable_intel_live_labels"),
          then: (ok: any, no: any) => (table === "intel_live_promoted_scopes"
            ? new Promise((answer, fail) => { reads.push({ answer, fail }); })
            : Promise.resolve({ data: [snapshot], error: null })).then(ok, no),
        };
        return q;
      },
    };
    return { sc, reads };
  }
  const ask = (sc: any, now = NOW) => readLiveClaims(sc, SUBJECT, { now });

  it("ten callers, one read, the same claims", async () => {
    const { sc, reads } = heldScopes();
    const all = Array.from({ length: 10 }, () => ask(sc));
    await tick();
    assert.equal(reads.length, 1);
    reads[0]!.answer(GOOD);
    const claims = await Promise.all(all);
    assert.ok(claims[0]!.length > 0, "the fixture serves no claim, so this proves nothing");
    for (const c of claims) assert.deepStrictEqual(c, claims[0]);
    assert.equal(reads.length, 1);
  });

  it("the active set is still derived at each caller's own clock", async () => {
    const { sc, reads } = heldScopes();
    const early = ask(sc);
    const late = ask(sc, new Date("2026-09-28T12:30:00.000Z"));
    await tick();
    reads[0]!.answer(GOOD);
    await tick();
    reads[1]?.answer(GOOD); // 30 minutes on, the memory has lapsed for the later caller: its own read
    assert.ok((await early).length > 0);
    assert.equal((await late).length, 0, "a scope past its horizon was served");
  });

  for (const how of ["errors", "throws"] as const) {
    it(`the shared read ${how}: each waiter reads for itself`, async () => {
      const { sc, reads } = heldScopes();
      const all = [ask(sc), ask(sc), ask(sc)];
      await tick();
      assert.equal(reads.length, 1);
      if (how === "errors") reads[0]!.answer({ data: null, error: { message: "unreadable" } }); else reads[0]!.fail(new Error("hang up"));
      assert.equal((await all[0]!).length, 0, "nothing may be served on an unreadable allowlist");
      await tick();
      assert.equal(reads.length, 3);
      reads[1]!.answer(GOOD); reads[2]!.answer(GOOD);
      assert.ok((await all[1]!).length > 0 && (await all[2]!).length > 0, "one caller's failure became another's answer");
    });
  }

  it("a caller the memory can answer does not wait for somebody else's read", async () => {
    const { sc, reads } = heldScopes();
    const first = ask(sc);
    await tick(); reads[0]!.answer(GOOD); await first;
    void ask(sc, new Date(NOW.getTime() + 60_000)); // lapsed at this caller's clock: a read, held
    await tick();
    assert.equal(reads.length, 2);
    let served = 0;
    void ask(sc).then((c) => { served = c.length; });
    await later(20);
    assert.ok(served > 0, "a remembered answer waited for a read it did not need");
    assert.equal(reads.length, 2);
  });

  it("clearing the memory also lets go of the read in flight", async () => {
    const { sc, reads } = heldScopes();
    void ask(sc);
    await tick();
    _clearPromotedScopeCache();
    void ask(sc);
    await tick();
    assert.equal(reads.length, 2, "a caller after the clear waits for a read begun before it");
  });

  it("a read that hangs costs a waiter the bound", async () => {
    const { sc, reads } = heldScopes();
    void ask(sc);
    const waiter = ask(sc);
    await later(SHARED_MISS_WAIT_MS + 150);
    assert.equal(reads.length, 2);
    void ask(sc);
    await tick();
    assert.equal(reads.length, 3, "a later caller is still queueing behind the read that hangs");
    reads[1]!.answer(GOOD);
    assert.ok((await waiter).length > 0);
  });
});

describe("SharedMisses — what it holds", () => {
  it("one entry per read in flight, none after it settles either way", async () => {
    const m = new SharedMisses();
    let end!: () => void;
    const good = m.lead("a", () => new Promise<void>((r) => { end = r; }));
    const bad = m.lead("b", async () => { throw new Error("x"); });
    assert.equal(m.size, 2);
    await assert.rejects(bad, /x/);
    assert.equal(m.size, 1);
    end(); await good;
    assert.equal(m.size, 0);
    assert.equal(m.wait("a"), null);
  });

  it("an older read that settles late does not remove the newer one", async () => {
    const m = new SharedMisses();
    let endOld!: () => void, endNew!: () => void;
    const old = m.lead("a", () => new Promise<void>((r) => { endOld = r; }));
    const fresh = m.lead("a", () => new Promise<void>((r) => { endNew = r; }));
    endOld(); await old;
    assert.equal(m.size, 1);
    endNew(); await fresh;
    assert.equal(m.size, 0);
  });

  it("a wait that runs out on an older read does not remove the newer one", async () => {
    const m = new SharedMisses();
    void m.lead("a", () => new Promise<void>(() => {}));
    const wait = m.wait("a")!;
    void m.lead("a", () => new Promise<void>(() => {}));
    await wait;
    assert.equal(m.size, 1, "the newer read can no longer be waited for");
  });

  it("a wait that ends early leaves no timer behind", async () => {
    const timers = () => process.getActiveResourcesInfo().filter((x) => x === "Timeout").length;
    const m = new SharedMisses();
    let end!: () => void;
    const read = m.lead("a", () => new Promise<void>((r) => { end = r; }));
    const before = timers();
    const wait = m.wait("a")!;
    assert.equal(timers(), before + 1);
    end(); await read; await wait;
    assert.equal(timers(), before);
  });
});
