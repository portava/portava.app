/**
 * A co-host and a viewer are on the trip. The two roles came after the first
 * two, and several places went on asking for owners and members only: there a
 * co-host was a stranger to the people they travel with. An invitation that
 * nobody answered and the mere record of a trip are no place on it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripEveryRoleCounts.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { canMessage } from "../lib/messagingPermissions.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions.js";
import { fetchRecipientCandidateIds } from "../lib/inputAssistance/socialIdentity.js";
import { readCrewScope } from "../lib/inputAssistance/searchScope.js";

const PEOPLE = { host: person(1), cohost: person(2), member: person(3), viewer: person(4), invited: person(5), record: person(6), stranger: person(7) };
type Who = keyof typeof PEOPLE;
const ON_IT = ["cohost", "viewer", "member"] as const, NOT_ON_IT = ["invited", "record", "stranger"] as const;
const THREAD = thing(50);
let doors: Doors;
before(async () => { doors = await openDoors([]); });
after(() => doors.close());

function world(over: Row = {}) {
  const w = freshWorld(PEOPLE);
  const trip = tripRow({ owner_id: PEOPLE.host, title: "Harvest", status: "active", start_date: day(-1), end_date: day(10), ...over });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.cohost, "co_host"), seatRow(trip, PEOPLE.member), seatRow(trip, PEOPLE.viewer, "viewer"),
    seatRow(trip, PEOPLE.invited, "invited"), seatRow(trip, PEOPLE.record, "member", { permissions: RECORD })];
  // Nobody here follows anybody or has written to anybody: only the trip joins them.
  w.tables.user_message_settings = Object.values(PEOPLE).map((user_id) => ({ user_id, message_privacy: "trip_members", allow_message_requests: false, allow_trip_member_messages: true, allow_circle_member_messages: false }));
  for (const t of ["circle_memberships", "user_restrictions", "rent_buddy_bookings", "message_threads", "message_thread_members"]) w.tables[t] ??= [];
  return { w, trip, client: w.client as any };
}
type World = ReturnType<typeof world>;

/** Whether this place treats `who` as a person of the trip `other` is on. */
type Asks = (who: Who, other: Who, world: World) => Promise<boolean>;
function holds(places: Record<string, Asks>): void {
  for (const [place, asks] of Object.entries(places)) {
    for (const who of ON_IT) {
      const other: Who = who === "member" ? "host" : "member";
      it(`${place}: a ${who} and somebody else on the trip, both ways`, async () => {
        assert.deepEqual([await asks(who, other, world()), await asks(other, who, world())], [true, true]);
      });
    }
    for (const who of NOT_ON_IT) it(`${place}: not ${{ invited: "who was only invited", record: "who holds only the record", stranger: "a stranger" }[who]}, in neither way`, async () => {
      assert.deepEqual([await asks(who, "member", world()), await asks("member", who, world())], [false, false]);
    });
  }
}

describe("people of one trip may write to each other and find each other", () => holds({
  "a message": async (who, other, { client }) => { const v = await canMessage(client, PEOPLE[who], PEOPLE[other]); assert.equal(v.relationship_context.sharedTrip, v.allowed); return v.allowed; },
  "what one may do on a profile": async (who, other, { client }) => (await resolveInteractionPermissions(client, PEOPLE[who], PEOPLE[other])).relationshipLabel === "same_trip",
  "whom to write to": async (who, other, { client }) => (await fetchRecipientCandidateIds(client, PEOPLE[who]))!.has(PEOPLE[other]),
  "the crew to search among": async (who, other, { client }) => (await readCrewScope(client, PEOPLE[who], null, new Set()))!.ids.includes(PEOPLE[other]),
}));
