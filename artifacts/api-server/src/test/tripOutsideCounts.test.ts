/**
 * Numbers, notices and labels that are made from the people on a trip. Who was
 * only invited is stored with the status `accepted` and the role `invited`, and
 * the record of a trip that ended is an accepted row too. Neither makes a budget
 * larger, a trip a crew, a post readable, a notice go out, a removed person
 * present, or somebody who walks alone accompanied.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/tripOutsideCounts.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { day, freshWorld, openDoors, person, seatRow, thing, tripRow, RECORD, type Doors, type Row } from "./helpers/tripDoorsWorld.js";
import { buildMyWorldMemory } from "../services/media/MyWorldMemoryService.js";
import { processTagging } from "../services/tagging/TaggingService.js";
import { CURRENT_CONSENT_VERSION } from "../lib/circleAccessGuard.js";

const PEOPLE = { host: person(1), crew: person(2), invited: person(3), record: person(4), stranger: person(5) };
type Who = keyof typeof PEOPLE;
const POST = thing(60), LINK = thing(61), ITEM = thing(62);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/tripBudgetIntel", "routes/circle", "routes/trips-expansion", "routes/safeReturn"]); });
after(() => doors.close());

/** A trip of the host with these other people on it. */
function world(...others: Who[]) {
  const w = freshWorld(PEOPLE);
  const trip = tripRow({ owner_id: PEOPLE.host, title: "Harvest in Kyoto", status: "active", start_date: day(-1), end_date: day(10) });
  w.tables.trips = [trip];
  w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), ...others.map((who) => seatRow(trip, PEOPLE[who], who === "invited" ? "invited" : "member", who === "record" ? { permissions: RECORD } : {}))];
  for (const flag of ["budget_intelligence_enabled", "circle_enabled", "find_your_circle_enabled", "FIND_YOUR_CIRCLE_ENABLED", "safe_return_enabled"]) w.tables.feature_flags!.push({ flag, enabled: true });
  for (const t of ["price_baselines", "circle_visibility_settings", "circle_settings", "circle_context_settings", "circle_disabled_contexts", "circle_audit_events", "notifications", "notification_preferences", "push_tokens",
    "notification_queue", "tags", "trip_invite_links", "trip_activity_log", "trip_plan_items", "geo_zones", "user_location_state", "trip_private_anchor_shares", "trip_plan_item_audience", "hidden_gems", "post_saves"]) w.tables[t] ??= [];
  return { w, trip };
}
type World = ReturnType<typeof world>;

describe("what a trip costs", () => {
  const party = async ({ trip }: World) => {
    const r = await doors.ask("host", `/trips/${trip.id}/cost-estimate`);
    assert.equal(r.status, 200, r.text);
    return r.body.partySize;
  };
  it("is for the people who travel, and not for who holds only a record or was invited", async () => {
    assert.equal(await party(world("crew")), 2);
    assert.equal(await party(world("crew", "record")), 2, "a record");
    assert.equal(await party(world("crew", "invited")), 2, "an invitation");
  });
});

describe("a night out with the trip's crew", () => {
  const nights = async ({ w, trip }: World, who: Who) => {
    w.tables.posts = [{ id: POST, author_id: PEOPLE[who], trip_id: trip.id, category: "bar", location_city: "Kyoto", location_name: "Lantern bar", created_at: "2026-01-02T00:00:00Z", status: "active", post_status: "published" }];
    const m = await buildMyWorldMemory(w.client, PEOPLE[who]);
    return m.groups.find((g) => g.group === "night_out_with_trip_crew")!.entries.length;
  };
  it("needs somebody else on the trip", async () => {
    assert.equal(await nights(world("crew"), "host"), 1);
    assert.equal(await nights(world(), "host"), 0);
    assert.equal(await nights(world("invited"), "host"), 0, "one invitation makes no crew");
  });
  it("is of whoever is on the trip, and not of who was only invited", async () => {
    assert.equal(await nights(world("crew", "invited"), "crew"), 1);
    assert.equal(await nights(world("crew", "invited"), "invited"), 0);
  });
  it("counts the record of a trip while that trip is over, and not once it goes on again", async () => {
    const over = (at: World) => { Object.assign(at.trip, { status: "completed", start_date: day(-9), end_date: day(-3) }); return at; };
    assert.equal(await nights(over(world("record")), "host"), 1, "they were on that trip together");
    assert.equal(await nights(over(world("record")), "record"), 1);
    assert.equal(await nights(world("record"), "host"), 0, "the trip got new dates and the host is alone on it");
    assert.equal(await nights(world("crew", "record"), "record"), 0, "whoever has only the record is not on it");
    assert.equal(await nights(world("crew", "record"), "host"), 1);
  });
});

describe("somebody named in a post for the trip only", () => {
  it("hears of it when they are on the trip, and not when they were only invited or hold its record", async () => {
    const { w, trip } = world("crew", "invited", "record");
    for (const p of w.tables.profiles!) p.tag_permission = "everyone";
    w.tables.posts = [{ id: POST, author_id: PEOPLE.host, trip_id: trip.id, visibility: "trip_only", status: "active", post_status: "published" }];
    const told = async () => (await processTagging({ db: w.client, authorId: PEOPLE.host, sourceType: "post", sourceId: POST, content: "Dinner with @crew @invited @record @stranger" })).sort();
    assert.deepEqual(await told(), [PEOPLE.crew]);
    w.tables.posts[0]!.visibility = "public"; w.tables.tags = [];
    assert.deepEqual(await told(), [PEOPLE.crew, PEOPLE.invited, PEOPLE.record, PEOPLE.stranger].sort(), "control: all of them can be named");
  });
});

describe("the notice that somebody shares in the circle, or paused", () => {
  const DOORS = {
    "circle.sharing_enabled": (who: Who) => doors.ask(who, "/circle/settings", { globalEnabled: true, consentVersion: CURRENT_CONSENT_VERSION }, "PATCH"),
    "circle.sharing_paused": (who: Who) => doors.ask(who, "/circle/pause-all", {}),
  };
  /** Who a notice is written for, once the answer is out and nothing more is written for a while. */
  const told = async ({ w }: World, who: Who, event: keyof typeof DOORS) => {
    const written: Row[] = [], client = w.client as any, rpc = client.rpc.bind(client);
    client.rpc = (name: string, args: Row) => {
      if (name !== "notification_insert_unless_duplicate") return rpc(name, args);
      written.push(args.p_row);
      return Promise.resolve({ data: null, error: { code: "57014", message: "this suite stores no notice" } });
    };
    const r = await DOORS[event](who);
    assert.equal(r.status, 200, r.text);
    for (let i = 0; who === "crew" && written.length === 0 && i < 500; i++) await new Promise((done) => setTimeout(done, 20)); // a slow machine is no silence
    for (let quiet = 0, seen = 0; quiet < 10; quiet++) {
      await new Promise((done) => setTimeout(done, 20));
      if (written.length !== seen) { seen = written.length; quiet = 0; }
    }
    return [...new Set(written.map((n) => `${(Object.keys(PEOPLE) as Who[]).find((name) => n.user_id === PEOPLE[name])}: ${n.type ?? n.event_type}`))].sort();
  };
  for (const event of Object.keys(DOORS) as (keyof typeof DOORS)[]) {
    it(`${event}: of somebody on the trip goes to the others on it`, async () => {
      assert.deepEqual(await told(world("crew", "invited", "record"), "crew", event), [`host: ${event}`]);
    });
    for (const who of ["invited", "record"] as const) it(`${event}: of ${who === "invited" ? "who was only invited" : "who holds only the record"} goes to nobody`, async () => {
      assert.deepEqual(await told(world("crew", "invited", "record"), who, event), []);
    });
  }
});

describe("who came by an invite link", () => {
  it("is marked as gone when they were removed, also after they were invited again", async () => {
    const { w, trip } = world("crew", "invited");
    w.tables.trip_invite_links = [{ id: LINK, trip_id: trip.id, token: "sample", use_count: 3, max_uses: null, expires_at: null, created_at: "2026-01-01T00:00:00Z", revoked_at: null }];
    w.tables.trip_activity_log = (["crew", "invited", "stranger"] as const).map((who) => ({ trip_id: trip.id, actor_id: PEOPLE[who], event_type: "joined_via_invite_link", metadata: { linkId: LINK } }));
    const r = await doors.ask("host", `/trips/${trip.id}/invite-links`);
    assert.equal(r.status, 200, r.text);
    const removed = Object.fromEntries(r.body[0].joiners.map((j: Row) => [(Object.keys(PEOPLE) as Who[]).find((who) => PEOPLE[who] === j.id), j.removed]));
    assert.deepEqual(removed, { crew: false, invited: true, stranger: true });
  });
});

describe("the way home from a plan", () => {
  const reasons = async ({ w, trip }: World): Promise<string[]> => {
    const start = day(1);
    w.tables.trip_plan_items = [{ id: ITEM, trip_id: trip.id, category: "activity", title: "Walk", location_name: "Chapel", lat: 35.01, lng: 135.76, creator_id: PEOPLE.host, location_is_private: false, privacy_scope: "crew",
      status: "confirmed", source_type: null, source_id: null, day_date: start, starts_at: `${start}T10:00:00Z`, ends_at: `${start}T11:00:00Z`, removed_at: null, lock_type: null, sort_order: 1 }];
    const r = await doors.ask("host", `/me/safe-return/suggest/${ITEM}`);
    assert.equal(r.status, 200, r.text);
    return r.body.reasons;
  };
  it("counts somebody as alone although others were invited", async () => {
    assert.ok((await reasons(world())).includes("solo_activity"));
    assert.ok((await reasons(world("invited"))).includes("solo_activity"), "an invitation is no company");
    assert.ok(!(await reasons(world("crew"))).includes("solo_activity"));
  });
});
