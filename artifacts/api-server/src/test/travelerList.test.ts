import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";

async function project(permissions: Record<string, boolean> = {}) {
  const reads: string[] = [];
  let resolved = 0;
  const db = {
    from(table: string) {
      reads.push(table);
      const chain: any = new Proxy({}, {
        get(_, key) {
          if (key === "then") return (resolve: any) => resolve({ data: null, error: { message: "unavailable" } });
          return () => chain;
        },
      });
      return chain;
    },
  };
  const card = await buildConsumerProjection(db as any, "discovery_card", "owner", "viewer", {
    profileRow: {
      id: "owner", handle: "traveler", name: "Hidden", display_name: "Hidden",
      show_profile_picture_publicly: false, avatar_url: "private", verified: true,
    } as any,
    resolveViewerContext: async (_db, owner, viewer) => {
      assert.deepEqual([owner, viewer], ["owner", "viewer"]);
      resolved++;
      return { context: "public", permissions } as any;
    },
  }, "identityOnly");
  assert.equal(resolved, 1);
  return { reads, card };
}

test("traveler rows check visibility and omit the full Passport workload", async () => {
  const { reads, card } = await project();
  assert.deepEqual(card, { identity: { handle: "traveler", name: null, avatarUrl: null, verified: true } });
  assert.ok(reads.includes("profile_privacy_settings"));
  assert.ok(reads.length <= 3, reads.join(", "));
  for (const table of ["trips", "trip_members", "quick_availability_status", "trust_profiles", "user_stamps"]) {
    assert.ok(!reads.includes(table), table);
  }
});

test("blocked and unavailable people produce no traveler row", async () => {
  assert.equal((await project({ isBlocked: true })).card, null);
  assert.equal((await project({ isUnavailable: true })).card, null);
});
