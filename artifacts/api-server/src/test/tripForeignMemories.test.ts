/**
 * A memory may name a trip only when its maker is on that trip, and the
 * assistant's answers about a trip tell only memories of people who are on it or
 * were. Rows stored before this rule are left out by the read itself. A memory
 * of somebody who left was made while they were on the trip, so it stays. The
 * graph of what people experienced says "during this trip" by the same rule, and
 * also of somebody the organizer took off the trip: that deletes their row, and
 * the closed place in the trip's chat still says that they were there. The
 * assistant tells their memories no more when it is asked about the trip.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripForeignMemories.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { executeMemoryCompassTool } from "../compass/MemoryCompassTools.js";
import { buildGraphFromSources, reconcileEdgeSupport } from "../compass/CompassGraphEngine.js";

const PEOPLE = { host: person(1), crew: person(2), invited: person(3), stranger: person(4), record: person(5), left: person(6), removed: person(7), declined: person(8),
  /** Taken off by the organizer: no row is left. */ takenOff: person(9), /** Left, and invited back: until they answer, the row is an invitation. */ askedBack: person(10) };
type Who = keyof typeof PEOPLE;
let doors: Doors;
before(async () => { doors = await openDoors(["routes/memories"]); });
after(() => doors.close());

function world() {
  const w = freshWorld(PEOPLE);
  for (const t of ["memories", "memory_tags", "memory_items", "circle_memberships", "memory_resurfacing_preferences"]) w.tables[t] ??= [];
  const trip = tripRow({ owner_id: PEOPLE.host, visibility: "public", title: "Lima", destination_city: "Lima", status: "active", start_date: day(-1), end_date: day(12) });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew), seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.record, "member", { permissions: RECORD }),
    seatRow(trip, PEOPLE.left, "member", { status: "left" }), seatRow(trip, PEOPLE.removed, "member", { status: "removed" }), seatRow(trip, PEOPLE.declined, "member", { status: "declined" }),
    seatRow(trip, PEOPLE.askedBack, "invited", { status: "invited" })];
  w.tables.message_threads = [{ id: thing(50), thread_type: "trip", trip_id: trip.id }];
  w.tables.message_thread_members = [["host", null], ["crew", null], ["takenOff", "2026-01-03T00:00:00Z"], ["askedBack", "2026-01-03T00:00:00Z"]]
    .map(([who, left_at]) => ({ thread_id: thing(50), user_id: PEOPLE[who as Who], role: "member", joined_at: "2026-01-01T00:00:00Z", left_at }));
  return { w, trip };
}
type World = ReturnType<typeof world>;

describe("a new memory that names a trip", () => {
  const make = async ({ w }: World, who: Who, body: Row) => {
    const r = await doors.ask(who, "/memories", { title: "The pier", visibility: "public", ...body });
    return { status: r.status, text: r.text, stored: w.tables.memories! };
  };
  for (const who of ["host", "crew"] as const) it(`${who}: is stored with the trip`, async () => {
    const at = world(), r = await make(at, who, { tripId: at.trip.id });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.stored[0]!.trip_id, at.trip.id);
  });
  for (const who of ["stranger", "invited", "record", "left"] as const) it(`${who}: is refused, for every audience, and nothing is stored`, async () => {
    for (const visibility of ["public", "friends_only", "only_me"]) {
      const at = world(), r = await make(at, who, { tripId: at.trip.id, visibility });
      assert.equal(r.status, 403, `${visibility}: ${r.status} ${r.text}`);
      assert.deepEqual(r.stored, []);
    }
  });
  it("record: once the trip has ended, whoever has its record keeps their own memory of it, as its page offers them", async () => {
    const at = world();
    Object.assign(at.trip, { status: "completed", start_date: day(-9), end_date: day(-3) });
    const r = await make(at, "record", { tripId: at.trip.id, visibility: "friends_only" });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.stored[0]!.trip_id, at.trip.id);
    for (const who of ["stranger", "invited", "left"] as const) assert.equal((await make(at, who, { tripId: at.trip.id })).status, 403, who);
  });
  it("a trip that does not exist is answered the same, and a memory without a trip is nobody's concern", async () => {
    assert.equal((await make(world(), "stranger", { tripId: thing(999) })).status, 403);
    assert.equal((await make(world(), "stranger", {})).status, 201);
  });
  it("when it cannot be read who is on the trip, nothing is stored", async () => {
    const at = world();
    at.w.readErrors.trip_members = { code: "57014", message: "canceling statement due to statement timeout" };
    const r = await make(at, "crew", { tripId: at.trip.id });
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(r.stored, []);
  });
});

const memory = (at: World, who: Who, n: number, over: Row = {}): Row => ({
  id: thing(100 + n), owner_id: PEOPLE[who], title: `Pier of ${who}`, caption: null, state: "published", visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
  trip_id: at.trip.id, event_id: null, place_id: null, canonical_location_id: null, location_city: null, location_country: null,
  starts_at: `${day(-1)}T10:00:00Z`, ends_at: null, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", ...over,
});
const told = async (at: World, reader: Who, tool: string, args: Row = {}): Promise<string[]> => {
  const r = await executeMemoryCompassTool(at.w.client, PEOPLE[reader], tool, { tripId: at.trip.id, ...args }) as { memories?: Row[] };
  assert.ok(Array.isArray(r.memories), JSON.stringify(r));
  return Object.keys(PEOPLE).filter((who) => JSON.stringify(r.memories).includes(`Pier of ${who}`));
};
const EVER_ON_IT = ["host", "crew", "record", "left", "removed"];

describe("the assistant, asked about a trip", () => {
  it("tells the stored memories of people who are on it or were, and of nobody else", async () => {
    const at = world();
    at.w.tables.memories = (Object.keys(PEOPLE) as Who[]).map((who, n) => memory(at, who, n));
    for (const reader of ["host", "crew"] as const) assert.deepEqual(await told(at, reader, "memory_get_trip_memories"), EVER_ON_IT, reader);
  });
  it("however many others name the trip, those of its people are found", async () => {
    const at = world();
    at.w.tables.memories = [...Array.from({ length: 250 }, (_, n) => memory(at, "stranger", 100 + n)), memory(at, "crew", 1, { starts_at: `${day(0)}T10:00:00Z` })];
    assert.deepEqual(await told(at, "host", "memory_get_trip_memories"), ["crew"]);
  });
  it("a trip with more people than fit into one read is told whole, in order", async () => {
    const at = world();
    for (let n = 0; n < 400; n++) at.w.tables.trip_members!.push(seatRow(at.trip, person(1000 + n)));
    at.w.tables.memories = [memory(at, "crew", 1, { starts_at: `${day(1)}T10:00:00Z` }), memory(at, "host", 2)];
    const r = await executeMemoryCompassTool(at.w.client, PEOPLE.host, "memory_get_trip_memories", { tripId: at.trip.id }) as { memories: Row[] };
    assert.deepEqual(r.memories.map((m) => m.memory_id), [thing(102), thing(101)], JSON.stringify(r));
  });
  it("a search in the trip leaves out what a stranger tagged the reader in, and keeps the reader's own", async () => {
    const at = world();
    at.w.tables.memories = [memory(at, "stranger", 1), memory(at, "left", 2), memory(at, "crew", 3)];
    at.w.tables.memory_tags = [1, 2].map((n) => ({ memory_id: thing(100 + n), tagged_user_id: PEOPLE.crew, status: "pending" }));
    assert.deepEqual(await told(at, "crew", "memory_search", { query: "pier" }), ["crew", "left"]);
    assert.deepEqual(await told(at, "crew", "memory_search", { query: "pier", tripId: undefined }), ["crew", "stranger", "left"], "without a trip in the question they stay in the reader's history");
  });
  it("a search in the trip is refused when its people cannot be read, unless all of it is the reader's own", async () => {
    const at = world();
    at.w.readErrors.trip_members = { code: "57014", message: "canceling statement due to statement timeout" };
    at.w.tables.memories = [memory(at, "crew", 3)];
    assert.deepEqual(await told(at, "crew", "memory_search", { query: "pier" }), ["crew"]);
    at.w.tables.memories.push(memory(at, "host", 1));
    at.w.tables.memory_tags = [{ memory_id: thing(101), tagged_user_id: PEOPLE.crew, status: "approved" }];
    const r = await executeMemoryCompassTool(at.w.client, PEOPLE.crew, "memory_search", { query: "pier", tripId: at.trip.id }) as Row;
    assert.equal(r.authorized, false, JSON.stringify(r));
  });
});

describe("the graph of what people experienced", () => {
  const EVERYBODY = Object.keys(PEOPLE) as Who[], DURING = [...EVER_ON_IT, "takenOff", "askedBack"];
  const graphWorld = () => {
    const at = world();
    at.w.tables.memories = EVERYBODY.map((who, n) => memory(at, who, n, { location_city: "Lima" }));
    Object.assign(at.w.tables, { compass_graph_nodes: [], compass_graph_edges: [], memory_corrections: [], memory_controls: [] });
    return at;
  };
  const whose = (key: string) => EVERYBODY[Number(key.slice(-3)) - 100]!;
  const edges = (at: World, type: string) => at.w.tables.compass_graph_edges!.filter((e) => e.edge_type === type && e.src_type === "experience").map((e) => whose(e.src_key)).sort();
  const withTrip = (at: World) => at.w.tables.compass_graph_nodes!.filter((n) => n.node_type === "experience" && n.attrs.has_trip).map((n) => whose(n.node_key)).sort();
  const sorted = (who: readonly string[]) => [...who].sort();

  it("a memory happened during a trip only when its maker is on it or was; it keeps its city either way", async () => {
    const at = graphWorld();
    await buildGraphFromSources(at.w.client);
    assert.deepEqual(edges(at, "in_city"), sorted(EVERYBODY));
    assert.deepEqual({ during: edges(at, "during_trip"), named: withTrip(at) }, { during: sorted(DURING), named: sorted(DURING) });
  });
  it("such an edge from before is taken off, and those of the trip's people stay", async () => {
    const at = graphWorld();
    await buildGraphFromSources(at.w.client);
    at.w.tables.compass_graph_edges = EVERYBODY.map((who, n) => ({ id: thing(300 + n), src_type: "experience", src_key: thing(100 + n), dst_type: "trip", dst_key: at.trip.id, edge_type: "during_trip", weight: 1 }));
    const report = await reconcileEdgeSupport(at.w.client, { decay: null });
    assert.equal(report.undecided, 0, JSON.stringify(report));
    assert.deepEqual(edges(at, "during_trip"), sorted(DURING));
  });
  it("a place in the chat of another trip says nothing of this one", async () => {
    const at = graphWorld();
    at.w.tables.message_threads!.push({ id: thing(51), thread_type: "trip", trip_id: thing(2) }, { id: thing(52), thread_type: "group", trip_id: null });
    for (const id of [thing(51), thing(52)]) at.w.tables.message_thread_members!.push({ thread_id: id, user_id: PEOPLE.stranger, role: "member", joined_at: "2026-01-01T00:00:00Z", left_at: null });
    await buildGraphFromSources(at.w.client);
    assert.deepEqual(edges(at, "during_trip"), sorted(DURING));
  });
  it("while it cannot be read who is on the trip, nothing is written of any memory and nothing is taken off", async () => {
    for (const table of ["trip_members", "trips", "message_threads", "message_thread_members"]) {
      const at = graphWorld();
      at.w.readErrors[table] = { code: "57014", message: "canceling statement due to statement timeout" };
      await buildGraphFromSources(at.w.client);
      assert.deepEqual(edges(at, "in_city"), [], table);
      at.w.tables.compass_graph_edges = [{ id: thing(300), src_type: "experience", src_key: thing(103), dst_type: "trip", dst_key: at.trip.id, edge_type: "during_trip", weight: 1 }];
      await reconcileEdgeSupport(at.w.client, { decay: null });
      assert.deepEqual(edges(at, "during_trip"), ["stranger"], table);
    }
  });
  it("however many people name however many trips, each is asked about their own", async () => {
    const at = graphWorld(), many = 130;
    at.w.tables.memories = [];
    for (let n = 0; n < many; n++) {
      const trip = tripRow({ id: thing(1000 + n), owner_id: PEOPLE.host, destination_city: "Lima" });
      at.w.tables.trips!.push(trip);
      at.w.tables.trip_members!.push(seatRow(trip, person(2000 + n)));
      at.w.tables.memories!.push(memory(at, "crew", 100 + n, { id: thing(100_000 + n), owner_id: person(2000 + n), trip_id: trip.id, location_city: "Lima" }), // on it
        memory(at, "crew", 100 + n, { id: thing(200_000 + n), owner_id: person(2000 + n), trip_id: thing(1000 + ((n + 1) % many)), location_city: "Lima" })); // on another one
    }
    await buildGraphFromSources(at.w.client);
    const during = at.w.tables.compass_graph_edges!.filter((e) => e.edge_type === "during_trip").map((e) => e.src_key).sort();
    assert.deepEqual(during, Array.from({ length: many }, (_, n) => thing(100_000 + n)));
  });
});
