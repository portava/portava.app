/**
 * countUserTrips — owner-without-trip_members-row regression
 *
 * Guards against undercounting trips for owners who have no corresponding
 * row in trip_members (e.g. trips created before automatic owner-row
 * insertion was in place).
 *
 * Run: node --import tsx/esm --test src/test/tripCountsOwnerFallback.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { countUserTrips } from "../domain/trips/services/tripCounts.js";

const OWNER_ID   = "user-owner-no-membership-row";
const MEMBER_ID  = "user-member-with-membership-row";
const TRIP_ID_1  = "trip-00000000-0000-4000-8000-000000000001";
const TRIP_ID_2  = "trip-00000000-0000-4000-8000-000000000002";
const TRIP_ID_3  = "trip-00000000-0000-4000-8000-000000000003";

/**
 * Builds a minimal fake Supabase client that responds to the three queries
 * countUserTrips issues:
 *   1. trip_members  → filtered by user_id + role != invited
 *   2. trips         → filtered by owner_id
 *   3. trips (count) → filtered by .in("id", [...]) + not("status", null)
 */
function makeClient(opts: {
  memberRows: { trip_id: string; permissions?: unknown }[];
  ownerRows:  { id: string }[];
  activeTrips: { id: string; status?: string; end_date?: string; timezone?: string }[];
}) {
  function buildChain(table: string): any {
    const state: Record<string, any> = { table };

    const chain: any = {
      select(cols: string, options?: any) {
        state.cols    = cols;
        state.options = options;
        return chain;
      },
      eq(col: string, val: any)  { state[col] = val; return chain; },
      neq(col: string, val: any) { state[`neq_${col}`] = val; return chain; },
      not(col: string, _op: string, _val?: any) { state[`not_${col}`] = true; return chain; },
      in(col: string, vals: any[]) { state[`in_${col}`] = vals; return chain; },

      // Resolves the query
      then(resolve: (v: any) => void) {
        let result: any;

        if (table === "trip_members") {
          // Query (1): memberships for user
          const rows = opts.memberRows.filter(
            (r) => !state.neq_role // if neq("role","invited") is set, pass all since our fakes aren't 'invited'
          );
          result = { data: opts.memberRows, error: null };
        } else if (table === "trips" && state.in_id === undefined) {
          // Query (2): ownership lookup — trips.owner_id = userId
          if (state.owner_id === OWNER_ID) {
            result = { data: opts.ownerRows, error: null };
          } else {
            result = { data: [], error: null };
          }
        } else {
          // Query (3): count active trips from union set
          const inIds: string[] = state.in_id ?? [];
          const active = opts.activeTrips.filter((t) => inIds.includes(t.id) && (state.neq_status === undefined || t.status !== state.neq_status));
          const countVal = state.options?.head === true ? active.length : active.length;
          result = { count: countVal, data: active, error: null };
        }

        return Promise.resolve(result).then(resolve);
      },
    };
    return chain;
  }

  return {
    from: (table: string) => buildChain(table),
  };
}

describe("countUserTrips — owner without trip_members row", () => {
  it("counts the trip when the owner has no trip_members row", async () => {
    // Owner created TRIP_ID_1 but has no trip_members row for it.
    const sc = makeClient({
      memberRows:  [],                          // no trip_members row for owner
      ownerRows:   [{ id: TRIP_ID_1 }],         // owner_id = OWNER_ID on the trip
      activeTrips: [{ id: TRIP_ID_1 }],         // trip exists with non-null status
    });

    const result = await countUserTrips(sc, OWNER_ID);
    assert.equal(result.count, 1, "owner trip must be counted even without a trip_members row");
  });

  it("does not double-count a trip when the owner also has a trip_members row", async () => {
    // Owner has both an owner_id entry AND a trip_members row (normal case).
    const sc = makeClient({
      memberRows:  [{ trip_id: TRIP_ID_1 }],
      ownerRows:   [{ id: TRIP_ID_1 }],
      activeTrips: [{ id: TRIP_ID_1 }],
    });

    const result = await countUserTrips(sc, OWNER_ID);
    assert.equal(result.count, 1, "union dedup must not double-count when both rows exist");
  });

  it("counts trips from both ownership and membership, deduped", async () => {
    // TRIP_ID_1: owner only (no trip_members row)
    // TRIP_ID_2: member only (has trip_members row, different owner)
    // TRIP_ID_3: both owner + member row
    const sc = makeClient({
      memberRows:  [{ trip_id: TRIP_ID_2 }, { trip_id: TRIP_ID_3 }],
      ownerRows:   [{ id: TRIP_ID_1 },      { id: TRIP_ID_3 }],
      activeTrips: [{ id: TRIP_ID_1 }, { id: TRIP_ID_2 }, { id: TRIP_ID_3 }],
    });

    const result = await countUserTrips(sc, OWNER_ID);
    assert.equal(result.count, 3, "should count 3 distinct trips (1 owner-only, 1 member-only, 1 both)");
  });

  it("excludes trips with null status even if the owner has no trip_members row", async () => {
    // TRIP_ID_1: owner only, but status is null (draft/deleted)
    const sc = makeClient({
      memberRows:  [],
      ownerRows:   [{ id: TRIP_ID_1 }],
      activeTrips: [],                          // TRIP_ID_1 not in activeTrips (null status)
    });

    const result = await countUserTrips(sc, OWNER_ID);
    assert.equal(result.count, 0, "trips with null status must not be counted");
  });

  it("returns 0 when the user has no trips at all", async () => {
    const sc = makeClient({
      memberRows:  [],
      ownerRows:   [],
      activeTrips: [],
    });

    const result = await countUserTrips(sc, OWNER_ID);
    assert.equal(result.count, 0, "user with no trips must return count 0");
  });
});

describe("countUserTrips — the same trips as GET /trips/me lists", () => {
  it("does not count a deleted or archived trip, for its owner and for its crew", async () => {
    const trips = [{ id: TRIP_ID_1, status: "archived" }, { id: TRIP_ID_2, status: "planning" }];
    const owner = await countUserTrips(makeClient({ memberRows: [], ownerRows: [{ id: TRIP_ID_1 }, { id: TRIP_ID_2 }], activeTrips: trips }), OWNER_ID);
    assert.equal(owner.count, 1);
    const crew = await countUserTrips(makeClient({ memberRows: [{ trip_id: TRIP_ID_1 }, { trip_id: TRIP_ID_2 }], ownerRows: [], activeTrips: trips }), MEMBER_ID);
    assert.equal(crew.count, 1);
  });

  it("counts the kept record of a trip that is over, and not that of a trip that is open again", async () => {
    const record = { access: "retained_record_only" };
    const sc = makeClient({
      memberRows: [{ trip_id: TRIP_ID_1, permissions: record }, { trip_id: TRIP_ID_2, permissions: record }],
      ownerRows: [],
      activeTrips: [{ id: TRIP_ID_1, status: "completed", end_date: "2020-01-02" }, { id: TRIP_ID_2, status: "planning", end_date: "2999-01-02" }],
    });
    assert.equal((await countUserTrips(sc, MEMBER_ID)).count, 1);
  });

  it("says the number is unknown when a kept record cannot be checked", async () => {
    const base = makeClient({ memberRows: [{ trip_id: TRIP_ID_1, permissions: { access: "retained_record_only" } }], ownerRows: [], activeTrips: [] });
    const sc = { from: (table: string) => {
      const chain = base.from(table);
      if (table !== "trips") return chain;
      const then = chain.then;
      let byId = false;
      const within = chain.in;
      chain.in = (...a: [string, string[]]) => { byId = true; return within(...a); };
      chain.then = (resolve: (v: unknown) => void) => byId ? Promise.resolve({ data: null, error: { message: "down" } }).then(resolve) : then(resolve);
      return chain;
    } };
    const result = await countUserTrips(sc, MEMBER_ID);
    assert.equal(result.count, null);
    assert.equal(result.unavailable, true);
  });
});
