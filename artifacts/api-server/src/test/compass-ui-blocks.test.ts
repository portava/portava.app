/**
 * Compass Phase 5 — dynamic UI block builder tests.
 *
 * Covers:
 *  A. collectToolCandidates: indexes places / events / circle people from the
 *     tool log, unwraps UGC delimiters.
 *  B. buildUiBlocks: invented ids are dropped; blocks with no valid entities
 *     are dropped entirely (client falls back to plain text).
 *  C. Hydration: validated place ids get coordinates from the DB; DB failure
 *     is non-fatal.
 *  D. Caps: items per block, block count, comparison columns.
 *  E. person_cards: handles validated against circle memberHandles (with or
 *     without the leading @, case-insensitive).
 *
 * Runtime: node:test. Run: node --import tsx/esm --test src/test/compass-ui-blocks.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectToolCandidates,
  buildUiBlocks,
  type CompassUiBlock,
} from "../compass/CompassUiBlocks.js";
import type { ToolExecution } from "../compass/CompassTools.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const PLACE_A = "place-aaaa";
const PLACE_B = "place-bbbb";
const EVENT_A = "event-aaaa";

function toolLog(): ToolExecution[] {
  return [
    {
      name: "search_places",
      arguments: {},
      result: {
        candidates: [
          { id: PLACE_A, name: "<portava:ugc>Cafe Uno</portava:ugc>", category: "food", city: "Cebu", rating: 4.5, verified: true, blurb: "<portava:ugc>Great beans</portava:ugc>" },
          { id: PLACE_B, name: "<portava:ugc>Bar Dos</portava:ugc>", category: "nightlife", city: "Cebu" },
        ],
      },
    },
    {
      name: "search_events",
      arguments: {},
      result: {
        candidates: [
          { id: EVENT_A, title: "<portava:ugc>Beach Meetup</portava:ugc>", city: "Cebu", startsAt: "2026-08-01T10:00:00Z", category: "Hiking" },
        ],
      },
    },
    {
      name: "get_circle_activity",
      arguments: {},
      result: {
        circles: [
          { name: "<portava:ugc>Island Crew</portava:ugc>", memberHandles: ["@maria_travels", "@ben_k"], isOwner: true },
        ],
      },
    },
  ];
}

/** Fake supabase client supporting from().select().in() for coord hydration. */
function fakeClient(rows: any[] | null, fail = false) {
  return {
    from: () => ({
      select: () => ({
        in: async () => (fail ? Promise.reject(new Error("db down")) : { data: rows, error: null }),
      }),
    }),
  } as any;
}

/** Table-aware fake client: rowsByTable maps table name → returned rows. */
function fakeClientByTable(rowsByTable: Record<string, any[]>) {
  return {
    from: (table: string) => ({
      select: () => ({
        in: async () => ({ data: rowsByTable[table] ?? [], error: null }),
      }),
    }),
  } as any;
}

// ── A. Candidate index ────────────────────────────────────────────────────────

describe("collectToolCandidates", () => {
  it("indexes places, events, and circle people with UGC unwrapped", () => {
    const idx = collectToolCandidates(toolLog());
    assert.equal(idx.places.get(PLACE_A)?.name, "Cafe Uno");
    assert.equal(idx.places.get(PLACE_A)?.blurb, "Great beans");
    assert.equal(idx.events.get(EVENT_A)?.title, "Beach Meetup");
    assert.equal(idx.people.get("maria_travels")?.handle, "maria_travels");
    assert.equal(idx.people.get("maria_travels")?.circleName, "Island Crew");
  });

  it("indexes get_place_details results too", () => {
    const idx = collectToolCandidates([
      { name: "get_place_details", arguments: {}, result: { place: { id: "p9", name: "Solo Spot" } } },
    ]);
    assert.equal(idx.places.get("p9")?.name, "Solo Spot");
  });
});

// ── B. Validation ─────────────────────────────────────────────────────────────

describe("buildUiBlocks validation", () => {
  it("drops invented ids and keeps real ones", async () => {
    const blocks = await buildUiBlocks(null, {
      blocks: [{ type: "place_cards", placeIds: [PLACE_A, "invented-id"] }],
    }, toolLog());
    assert.equal(blocks.length, 1);
    const b = blocks[0] as Extract<CompassUiBlock, { type: "place_cards" }>;
    assert.deepEqual(b.places.map((p) => p.id), [PLACE_A]);
  });

  it("drops a block whose entities are all invented", async () => {
    const blocks = await buildUiBlocks(null, {
      blocks: [
        { type: "place_cards", placeIds: ["nope"] },
        { type: "event_cards", eventIds: [EVENT_A] },
      ],
    }, toolLog());
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, "event_cards");
  });

  it("returns [] when payload is null and toolLog is empty (nothing to synthesise)", async () => {
    assert.deepEqual(await buildUiBlocks(null, null, []), []);
  });

  it("synthesises blocks from tool log when payload has no 'blocks' array", async () => {
    // null payload → synthesis runs
    const blocksFromNull = await buildUiBlocks(null, null, toolLog());
    assert.ok(blocksFromNull.length > 0, "expected synthesised blocks for null payload");
    // JSON payload without a blocks key → synthesis runs
    const blocksFromRec = await buildUiBlocks(null, { type: "recommendation" }, toolLog());
    assert.ok(blocksFromRec.length > 0, "expected synthesised blocks for payload without blocks key");
  });

  it("synthesises person_cards from get_circle_activity when no blocks declared", async () => {
    const log: ToolExecution[] = [
      {
        name: "get_circle_activity",
        arguments: {},
        result: {
          circles: [{ name: "Island Crew", memberHandles: ["@alice", "@bob"], isOwner: true }],
        },
      },
    ];
    const blocks = await buildUiBlocks(null, null, log);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, "person_cards");
    const b = blocks[0] as Extract<CompassUiBlock, { type: "person_cards" }>;
    assert.deepEqual(b.people.map((p) => p.handle), ["alice", "bob"]);
  });

  it("synthesises comparison when ≥2 places in tool log and no blocks declared", async () => {
    const log: ToolExecution[] = [
      {
        name: "search_places",
        arguments: {},
        result: {
          candidates: [
            { id: PLACE_A, name: "Cafe Uno", category: "food", city: "Cebu", rating: 4.5 },
            { id: PLACE_B, name: "Bar Dos", category: "nightlife", city: "Cebu", rating: 4.0 },
          ],
        },
      },
    ];
    const blocks = await buildUiBlocks(null, null, log);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, "comparison");
    const b = blocks[0] as Extract<CompassUiBlock, { type: "comparison" }>;
    assert.deepEqual(b.columns, ["Category", "City", "Rating"]);
    assert.equal(b.rows.length, 2);
    assert.equal(b.rows[0].label, "Cafe Uno");
  });

  it("synthesises place_cards when exactly 1 place in tool log and no blocks declared", async () => {
    const log: ToolExecution[] = [
      {
        name: "get_place_details",
        arguments: {},
        result: { place: { id: PLACE_A, name: "Solo Spot", category: "food" } },
      },
    ];
    const blocks = await buildUiBlocks(null, null, log);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, "place_cards");
  });

  it("synthesises event_cards from search_events when no blocks declared", async () => {
    const log: ToolExecution[] = [
      {
        name: "search_events",
        arguments: {},
        result: {
          candidates: [{ id: EVENT_A, title: "Beach Meetup", city: "Cebu", timezone: "Asia/Manila" }],
        },
      },
    ];
    const blocks = await buildUiBlocks(null, null, log);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, "event_cards");
    assert.equal((blocks[0] as any).events[0].timezone, "Asia/Manila"); // the card says the hour on that clock
  });

  it("validates comparison rows against candidates and hydrates labels", async () => {
    const blocks = await buildUiBlocks(null, {
      blocks: [{
        type: "comparison",
        columns: ["Distance", "Vibe"],
        rows: [
          { kind: "place", id: PLACE_A, values: ["1 km", "chill"] },
          { kind: "place", id: "fake", values: ["0 km", "?"] },
          { kind: "event", id: EVENT_A, values: ["2 km", "party"] },
        ],
      }],
    }, toolLog());
    assert.equal(blocks.length, 1);
    const cmp = blocks[0] as Extract<CompassUiBlock, { type: "comparison" }>;
    assert.equal(cmp.rows.length, 2);
    assert.equal(cmp.rows[0].label, "Cafe Uno");
    assert.equal(cmp.rows[1].label, "Beach Meetup");
    assert.equal(cmp.rows[1].kind, "event");
  });
});

// ── C. Hydration ──────────────────────────────────────────────────────────────

describe("buildUiBlocks coordinate hydration", () => {
  it("attaches real DB coordinates to validated places", async () => {
    const sc = fakeClient([{ id: PLACE_A, lat: 10.3, lng: 123.9 }]);
    const blocks = await buildUiBlocks(sc, {
      blocks: [{ type: "map", placeIds: [PLACE_A] }],
    }, toolLog());
    const b = blocks[0] as Extract<CompassUiBlock, { type: "map" }>;
    assert.equal(b.places[0].lat, 10.3);
    assert.equal(b.places[0].lng, 123.9);
  });

  it("DB failure is non-fatal — blocks ship without coordinates", async () => {
    const sc = fakeClient(null, true);
    const blocks = await buildUiBlocks(sc, {
      blocks: [{ type: "place_cards", placeIds: [PLACE_A] }],
    }, toolLog());
    const b = blocks[0] as Extract<CompassUiBlock, { type: "place_cards" }>;
    assert.equal(b.places[0].lat, null);
  });

  it("attaches venue coordinates to comparison event rows when show_exact_location allows", async () => {
    const sc = fakeClientByTable({
      discovery_places: [{ id: PLACE_A, lat: 10.3, lng: 123.9 }],
      events: [{ id: EVENT_A, location_lat: 10.31, location_lng: 123.91, show_exact_location: true }],
    });
    const blocks = await buildUiBlocks(sc, {
      blocks: [{
        type: "comparison",
        columns: ["Vibe"],
        rows: [
          { kind: "place", id: PLACE_A, values: ["chill"] },
          { kind: "event", id: EVENT_A, values: ["party"] },
        ],
      }],
    }, toolLog());
    const cmp = blocks[0] as Extract<CompassUiBlock, { type: "comparison" }>;
    assert.equal(cmp.rows[0].place?.lat, 10.3);
    assert.equal(cmp.rows[1].event?.lat, 10.31);
    assert.equal(cmp.rows[1].event?.lng, 123.91);
  });

  it("attaches venue coordinates to event_cards blocks when show_exact_location allows", async () => {
    const sc = fakeClientByTable({
      events: [{ id: EVENT_A, location_lat: 10.31, location_lng: 123.91, show_exact_location: true }],
    });
    const blocks = await buildUiBlocks(sc, {
      blocks: [{ type: "event_cards", eventIds: [EVENT_A] }],
    }, toolLog());
    const b = blocks[0] as Extract<CompassUiBlock, { type: "event_cards" }>;
    assert.equal(b.events[0].lat, 10.31);
    assert.equal(b.events[0].lng, 123.91);
  });

  it("withholds event_cards coordinates when show_exact_location is false", async () => {
    const sc = fakeClientByTable({
      events: [{ id: EVENT_A, location_lat: 10.31, location_lng: 123.91, show_exact_location: false }],
    });
    const blocks = await buildUiBlocks(sc, {
      blocks: [{ type: "event_cards", eventIds: [EVENT_A] }],
    }, toolLog());
    const b = blocks[0] as Extract<CompassUiBlock, { type: "event_cards" }>;
    assert.equal(b.events[0].lat, null);
    assert.equal(b.events[0].lng, null);
  });

  it("withholds event coordinates when show_exact_location is false", async () => {
    const sc = fakeClientByTable({
      events: [{ id: EVENT_A, location_lat: 10.31, location_lng: 123.91, show_exact_location: false }],
    });
    const blocks = await buildUiBlocks(sc, {
      blocks: [{
        type: "comparison",
        columns: ["Vibe"],
        rows: [{ kind: "event", id: EVENT_A, values: ["party"] }],
      }],
    }, toolLog());
    const cmp = blocks[0] as Extract<CompassUiBlock, { type: "comparison" }>;
    assert.equal(cmp.rows[0].event?.lat, null);
    assert.equal(cmp.rows[0].event?.lng, null);
  });
});

// ── D. Caps ───────────────────────────────────────────────────────────────────

describe("buildUiBlocks caps", () => {
  it("caps blocks at 4 and items at 6", async () => {
    const manyPlaces = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    const log: ToolExecution[] = [
      { name: "search_places", arguments: {}, result: { candidates: manyPlaces } },
    ];
    const blockDecl = { type: "place_cards", placeIds: manyPlaces.map((p) => p.id) };
    const blocks = await buildUiBlocks(null, { blocks: [blockDecl, blockDecl, blockDecl, blockDecl, blockDecl, blockDecl] }, log);
    assert.equal(blocks.length, 4);
    assert.equal((blocks[0] as any).places.length, 6);
  });
});

// ── E. person_cards ───────────────────────────────────────────────────────────

describe("buildUiBlocks person_cards", () => {
  it("accepts handles with or without @, case-insensitive; drops unknowns", async () => {
    const blocks = await buildUiBlocks(null, {
      blocks: [{ type: "person_cards", handles: ["@Maria_Travels", "ben_k", "@stranger"] }],
    }, toolLog());
    const b = blocks[0] as Extract<CompassUiBlock, { type: "person_cards" }>;
    assert.deepEqual(b.people.map((p) => p.handle), ["maria_travels", "ben_k"]);
  });
});

// ── F. Chat recommendation-token enrichment (ask route) ──────────────────────

describe("enrichUiBlocksWithRecommendationTokens", () => {
  const USER = "aaaaaaaa-aaaa-aaaa-aaaa-000000000001";

  async function blocksFixture(): Promise<CompassUiBlock[]> {
    return buildUiBlocks(null, {
      blocks: [
        { type: "place_cards", placeIds: [PLACE_A, PLACE_B] },
        { type: "event_cards", eventIds: [EVENT_A] },
        { type: "map", placeIds: [PLACE_A] },
        {
          type: "comparison",
          columns: ["Vibe"],
          rows: [
            { kind: "place", id: PLACE_A, values: ["cozy"] },
            { kind: "event", id: EVENT_A, values: ["loud"] },
          ],
        },
      ],
    }, toolLog());
  }

  it("attaches a decodable token to every place/event entity across all block types", async () => {
    const { enrichUiBlocksWithRecommendationTokens } = await import("../routes/compass.js");
    const { decodeRecommendationToken } = await import("../compass/CompassExplanationEngine.js");
    const blocks = await blocksFixture();
    enrichUiBlocksWithRecommendationTokens(USER, blocks);
    for (const blk of blocks) {
      if (blk.type === "place_cards" || blk.type === "map") {
        for (const p of blk.places) {
          const d = decodeRecommendationToken(p.recommendationToken!);
          assert.ok(d, "place token must decode");
          assert.equal(d!.userId, USER);
          assert.equal(d!.itemId, p.id);
          assert.equal(d!.itemType, "place");
          assert.equal(d!.sectionName, "compass_chat");
        }
      } else if (blk.type === "event_cards") {
        for (const e of blk.events) {
          const d = decodeRecommendationToken(e.recommendationToken!);
          assert.ok(d);
          assert.equal(d!.itemId, e.id);
          assert.equal(d!.itemType, "event");
        }
      } else if (blk.type === "comparison") {
        for (const r of blk.rows) {
          const entity = r.kind === "event" ? r.event : r.place;
          assert.ok(entity?.recommendationToken, "comparison row entity must carry a token");
        }
      }
    }
  });

  it("registration batch has no duplicate recommendation_ids even when an entity repeats across blocks", async () => {
    const { enrichUiBlocksWithRecommendationTokens } = await import("../routes/compass.js");
    const blocks = await blocksFixture();
    const rows = enrichUiBlocksWithRecommendationTokens(USER, blocks);
    const ids = rows.map((r) => r.recommendation_id);
    assert.equal(new Set(ids).size, ids.length, "no duplicate recommendation_ids in one upsert batch");
    // PLACE_A appears in place_cards, map and comparison — but registers once.
    const placeARows = rows.filter((r) => r.item_id === PLACE_A);
    assert.equal(placeARows.length, 1);
    assert.equal(placeARows[0]!.section_name, "compass_chat");
  });

  it("is a no-op on empty blocks", async () => {
    const { enrichUiBlocksWithRecommendationTokens } = await import("../routes/compass.js");
    assert.deepEqual(enrichUiBlocksWithRecommendationTokens(USER, []), []);
  });
});
