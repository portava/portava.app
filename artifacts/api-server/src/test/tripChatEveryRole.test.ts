/**
 * The chat of a trip is for everybody on the trip. Both syncs took only owners
 * and members into it, and nothing else ever writes a place there. So a co-host
 * and a viewer had none, and a member who was made a co-host lost the place they
 * had: the next sync closed it, and a place that is closed like that looks as if
 * the person had left the chat, so it never opened again.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripChatEveryRole.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshWorld, openDoors, person, seatRow, thing, tripRow, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { syncTripChatMembers as fromLib, seatRefused, writeSeats } from "../lib/chatSync.js";
import { syncTripChatMembers as fromService } from "../services/groupChatSync.js";

const PEOPLE = { host: person(1), cohost: person(2), member: person(3), viewer: person(4), invited: person(5), left: person(6), stranger: person(7) };
type Who = keyof typeof PEOPLE;
const THREAD = thing(50);
const ON_THE_TRIP = ["cohost", "host", "member", "viewer"];
let mounted: Doors, second: Doors;
before(async () => { mounted = await openDoors(["routes/messaging"]); second = await openDoors(["routes/groupChat"]); });
after(() => { mounted.close(); second.close(); });

/** `seated`: who already has a place in the chat. */
function world(...seated: Who[]) {
  const w = freshWorld(PEOPLE);
  const trip = tripRow({ owner_id: PEOPLE.host });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.cohost, "co_host"), seatRow(trip, PEOPLE.member), seatRow(trip, PEOPLE.viewer, "viewer"),
    seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.left, "co_host", { status: "left" })];
  w.tables.message_threads = [{ id: THREAD, thread_type: "trip", trip_id: trip.id, circle_owner_id: null, title: "Harvest", status: "active", archived_at: null, created_at: "2026-01-01T00:00:00Z" }];
  w.tables.message_thread_members = seated.map((who) => ({ thread_id: THREAD, user_id: PEOPLE[who], role: who === "host" ? "admin" : "member", joined_at: "2026-01-01T00:00:00Z", left_at: null }));
  for (const t of ["messages", "circle_memberships", "circle_invites"]) w.tables[t] ??= [];
  const inChat = () => w.tables.message_thread_members!.filter((m) => m.left_at === null).map((m) => (Object.keys(PEOPLE) as Who[]).find((who) => PEOPLE[who] === m.user_id)!).sort();
  return { w, trip, inChat, seat: (who: Who): Row => w.tables.message_thread_members!.find((m) => m.user_id === PEOPLE[who])! };
}

describe("the chat of a trip", () => {
  for (const [name, sync] of [
    ["lib/chatSync", (sc: any, trip: string) => fromLib(trip, sc)],
    ["services/groupChatSync", (sc: any, trip: string) => fromService(sc, trip)],
  ] as const) {
    it(`${name}: everybody on the trip gets a place, whatever their role; who was invited or left does not`, async () => {
      const at = world("host");
      assert.equal(await sync(at.w.client, at.trip.id), THREAD);
      assert.deepEqual(at.inChat(), ON_THE_TRIP);
      assert.deepEqual([at.seat("host").role, at.seat("cohost").role, at.seat("viewer").role], ["admin", "member", "member"], "the host alone administers the chat");
    });
    it(`${name}: a member who is made a co-host or a viewer keeps the place they had`, async () => {
      const at = world("host", "cohost", "member", "viewer", "left", "invited");
      assert.equal(await sync(at.w.client, at.trip.id), THREAD);
      assert.deepEqual(at.inChat(), ON_THE_TRIP);
      assert.equal(at.seat("cohost").joined_at, "2026-01-01T00:00:00Z", "and what they may read stays the same");
    });
    it(`${name}: whoever left the chat by themselves stays out of it`, async () => {
      const at = world("host", "cohost");
      at.seat("cohost").left_at = "2026-01-03T00:00:00Z";
      await sync(at.w.client, at.trip.id);
      assert.deepEqual(at.inChat(), ["host", "member", "viewer"]);
    });
  }

  it("recognizes both seat refusals without logging the database message", (t) => {
    const warnings: unknown[][] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
    for (const reason of ["membership", "organizer"]) {
      const message = `Trip chat ${reason} changed: private fixture detail`;
      assert.equal(seatRefused({ code: "P0001", message }, "fixture-trip"), true);
    }
    assert.equal(warnings.length, 2);
    for (const warning of warnings) {
      assert.doesNotMatch(JSON.stringify(warning), /private fixture detail|Trip chat (membership|organizer) changed/);
    }
  });

  // A database with 4329 and without 4443 refuses a co-host and a viewer, and the whole write with them (db/tripChatEveryRole.db.test.ts).
  it("one person the database refuses does not stop the others, and any other error does", async () => {
    const refusal = { code: "P0001", message: "Trip chat membership changed" };
    const write = (error: { code: string; message: string }, refused: string[], asked: string[][] = []) => ({ asked, run: async (people: string[]) => {
      asked.push(people);
      return people.some((p) => refused.includes(p)) ? { data: null, error } : { data: people, error: null };
    } });
    const some = write(refusal, ["cohost", "viewer"]);
    assert.deepEqual(await writeSeats("t", ["host", "cohost", "member", "viewer"], some.run), { data: ["host", "member"], error: null });
    const alone = write(refusal, ["viewer"]);
    assert.deepEqual(await writeSeats("t", ["viewer"], alone.run), { data: [], error: null });
    assert.equal(alone.asked.length, 1, "nobody is asked for twice");
    for (const error of [{ code: "55P03", message: "could not obtain lock on row" }, { code: "P0001", message: "Trip chat is unavailable" }, { code: "", message: "Trip chat membership changed" }]) {
      const down = write(error, ["host"]);
      assert.deepEqual(await writeSeats("t", ["host", "member"], down.run), { data: [], error });
      assert.equal(down.asked.length, 1);
    }
  });

  // The place itself decides in the chat: the second door answers 200 and says `active: false` to somebody without one.
  for (const [name, doors] of [["the door the app uses", () => mounted], ["the second one", () => second]] as const) {
    it(`${name} opens for everybody on the trip, and for nobody else`, async () => {
      for (const who of Object.keys(PEOPLE) as Who[]) {
        const at = world("host");
        const r = await doors().ask(who, `/trips/${at.trip.id}/chat`);
        assert.equal(r.status, ON_THE_TRIP.includes(who) ? 200 : 403, `${who}: ${r.status} ${r.text}`);
      }
    });
  }
});
