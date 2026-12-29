import assert from "node:assert/strict";
import { test } from "node:test";
import { logger } from "../lib/logger.js";
import { setImmediate } from "node:timers/promises";
import { emitFeedSlotAnalytics } from "../services/ranking/FeedSlotAllocator.js";
import { buildUnifiedStamps, getUnifiedStampCount } from "../services/passport/UnifiedStampService.js";

function emit(n: number, insert: (batch: any[]) => Promise<unknown>) {
  const items = Array.from({ length: n }, (_, i) => ({
    itemId: String(i), itemType: "post", eligibilityPassed: true, components: {},
  }));
  return emitFeedSlotAnalytics(items as any, items as any, "discovery", "viewer", null,
    { from: (name: string) => { assert.equal(name, "rank_events"); return { insert }; } } as any);
}

test("Discovery emits one analytics row per slot in bounded, sequential requests", async () => {
  const batches: any[][] = [];
  const feed = emit(260, async batch => {
    batches.push(batch);
    return { error: null };
  });
  assert.equal(batches.length, 1);
  await setImmediate();
  assert.deepEqual(batches.map(b => b.length), [128, 128, 4]);
  assert.deepEqual(batches.flat().map(r => r.item_id), feed.map(r => r.itemId));
  assert.ok(batches.flat().every(r => r.outcome === "analytics" && r.user_id === "viewer"));
  assert.equal(batches[0][6].event_type, "ranking_item_exploration_selected");
  assert.deepEqual(Object.keys(batches[0][0]).sort(), [
    "content_type", "event_type", "item_id", "outcome", "served_at", "session_id", "surface", "user_id",
  ]);
});

test("a rejected slot does not silence its valid neighbors", async () => {
  const accepted: string[] = [];
  emit(8, async batch => {
    if (batch.some(r => r.item_id === "2")) return { error: { code: "23514" } };
    accepted.push(...batch.map(r => r.item_id));
    return { error: null };
  });
  await setImmediate();
  assert.deepEqual(accepted, ["0", "1", "3", "4", "5", "6", "7"]);
});

test("an uncertain insert is never replayed", async t => {
  const warn = t.mock.method(logger, "warn", () => {});
  let sends = 0;
  emit(80, async () => { sends++; throw new Error("timeout"); });
  emit(80, async () => { sends++; return { error: { code: "57014" } }; });
  await setImmediate();
  assert.equal(sends, 2);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments), [
    ["Discovery slot analytics insert outcome unknown"],
    ["Discovery slot analytics insert failed"],
  ]);
});

test("totals and yearbook preserve deduplication without requesting image bytes", async () => {
  const columns: string[] = [];
  const stamps = [{ id: "s1", catalog_id: "cat", source_type: "system", stamp_definition_id: "d" }];
  const db = {
    from(name: string) {
      const q = {
        select(fields: string) { if (name === "universal_stamp_catalog") columns.push(fields); return q; },
        eq() { return q; }, in() { return q; },
        then(resolve: (r: any) => void) {
          const data = name === "user_stamps" ? stamps :
            name === "passport_stamps" ? [{ catalog_id: "cat" }] :
            name === "universal_stamp_catalog" ? [{ id: "cat", stamp_artwork_versions: { public_url: "image.png" } }] : [];
          resolve({ data, error: null });
        },
      };
      return q;
    },
  };
  const full = await buildUnifiedStamps(db, "owner");
  const light = await buildUnifiedStamps(db, "owner", { includeArtwork: false });
  assert.equal(full.readFailed || light.readFailed, false);
  assert.equal(full.count, 1);
  assert.equal(full.stamps[0].artworkUrl, "image.png");
  assert.equal(light.stamps[0].artworkUrl, null);
  assert.deepEqual(light.breakdown, full.breakdown);
  assert.equal(await getUnifiedStampCount(db, "owner"), full.count);
  assert.match(columns[0], /fk_catalog_active_version/);
  assert.deepEqual(columns.slice(1), ["id, city, country", "id, city, country"]);
});
