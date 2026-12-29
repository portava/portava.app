import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordImpressionDistributionStats } from "../services/ranking/DiscoveryRankingService.js";

test("overlapping pages share two increment slots across clients and release them after failures",
  { timeout: 5000 }, async () => {
    let active = 0, peak = 0;
    const calls: string[] = [];
    const makeClient = () => ({
      async rpc(name: string, params: Record<string, unknown>) {
        peak = Math.max(peak, ++active);
        calls.push([name, params.p_viewer_id, params.p_item_id].join("/"));
        await setImmediate();
        active--;
        if (params.p_item_id === "throw") throw new Error("fake rejection");
        return { error: params.p_item_id === "error" ? { message: "fake failure" } : null };
      },
    }) as unknown as SupabaseClient;
    const viewers = ["first", "second", "third", "fourth"];
    const ids = ["throw", "error", ...Array.from({ length: 50 }, (_, i) => String(i))];
    await Promise.all(viewers.map(viewer =>
      recordImpressionDistributionStats(makeClient(), [...ids, "1", ""], viewer)));
    await recordImpressionDistributionStats(makeClient(), ["final"], "last");
    assert.equal(peak, 2);
    assert.equal(active, 0);
    assert.deepEqual(calls.sort(), [
      ...viewers.flatMap(v => ids.map(id => "increment_distribution_stats/" + v + "/" + id)),
      "increment_distribution_stats/last/final",
    ].sort());
  });
