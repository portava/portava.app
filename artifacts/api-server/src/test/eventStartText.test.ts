/** What a shared event and a shared meetup say in a chat, and the day on the map: words on the clock of the place, never a database time. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveShareProjections } from "../services/telegraph/shareables.js";
import { eventDayThere, eventStartText, momentText, writtenText } from "../lib/eventStartText.js";
import { normalizeEvent } from "../lib/mapSearch.js";
import { admitCandidate, resolveSharedEvents } from "../services/telegraph/sharedContext.js";

const EV = "33330000-0000-4000-8000-0000000000e1", ME = "44440000-0000-4000-8000-0000000000a1", HOST = "10000000-0000-4000-8000-000000000001", TH = "20000000-0000-4000-8000-000000000001";
const LA = { location_lat: 34.05, location_lng: -118.24 };
const event = (more: object = {}) => ({ id: EV, host_id: HOST, title: "Rooftop music night", city: "Los Angeles", starts_at: "2026-12-27T04:00:00+00:00", state: "open", visibility: "public", cover_url: null, updated_at: null, ...LA, ...more });
const meetup = (more: object = {}) => ({ id: ME, creator_id: HOST, title: "Dinner by the river", location_name: "Han Market", starts_at: "2026-12-26T19:30:00+00:00", status: "confirmed", visibility: "invitees", updated_at: null, ...more });

/** Answers only the columns that were asked for, as the database does. */
function client(db: Record<string, any[]>): any {
  class Q { rows: any[]; one = false; cols: string[] | null = null;
    constructor(t: string) { this.rows = [...(db[t] ?? [])]; }
    select(c?: string) { this.cols = c && c !== "*" ? c.split(",").map((x) => x.trim()) : null; return this; }
    eq(c: string, v: any) { this.rows = this.rows.filter((r) => !(c in r) || r[c] === v); return this; }
    in(c: string, v: any[]) { this.rows = this.rows.filter((r) => v.includes(r[c])); return this; }
    or() { return this; } not() { return this; } is() { return this; } order() { return this; } limit() { return this; } gte() { return this; } lte() { return this; } neq() { return this; } range() { return this; }
    maybeSingle() { this.one = true; return this; } single() { this.one = true; return this; }
    then(ok: any, no: any) {
      const seen = this.rows.map((r) => (this.cols ? Object.fromEntries(this.cols.map((c) => [c, r[c] ?? null])) : r));
      return Promise.resolve({ data: this.one ? seen[0] ?? null : seen, error: null, count: seen.length }).then(ok, no);
    } }
  return { from: (t: string) => new Q(t), rpc: async () => ({ data: null, error: null }) };
}
const line = async (db: Record<string, any[]>, objectType: "EVENT" | "MEETUP", objectId: string) =>
  ((await resolveShareProjections(client(db), HOST, TH, [{ objectType, objectId }]))[0] as any).projection.subtitle;

describe("the start of an event or meetup in words", () => {
  it("a shared event: the day and hour of its place", async () => {
    assert.equal(await line({ events: [event()] }, "EVENT", EV), "Los Angeles · 26 December 2026, 20:00");
    assert.equal(await line({ events: [event({ location_lat: null, location_lng: null })] }, "EVENT", EV), "Los Angeles · 27 December 2026, 04:00 UTC");
    assert.equal(await line({ events: [event({ starts_at: null })] }, "EVENT", EV), "Los Angeles");
  });
  it("a shared meetup: the hour its people chose", async () => {
    assert.equal(await line({ meetups: [meetup()] }, "MEETUP", ME), "Han Market · 26 December 2026, 19:30");
    assert.equal(await line({ meetups: [meetup({ status: "cancelled" })] }, "MEETUP", ME), "Cancelled · Han Market · 26 December 2026, 19:30");
    assert.equal(await line({ meetups: [meetup({ starts_at: null })] }, "MEETUP", ME), "Han Market");
  });
  it("the map's search says the day there", () => {
    const r = normalizeEvent({ ...event(), location_name: "Echo Park" });
    assert.deepEqual([r.preview.subtitle, r.rankingReason], ["Echo Park · 2026-12-26", "starts 2026-12-26"]);
    assert.equal(normalizeEvent({ ...event({ starts_at: null }), location_name: "Echo Park" }).rankingReason, null);
  });
  it("the chat's agenda names the zone of an event", async () => {
    const other = "10000000-0000-4000-8000-000000000002";
    const got = await resolveSharedEvents(client({ events: [event()], event_attendees: [{ event_id: EV, user_id: HOST }, { event_id: EV, user_id: other }] }), HOST, [HOST, other], Date.parse("2026-12-26T20:00:00Z"));
    assert.equal(got.candidates.length, 1, JSON.stringify(got.problems));
    const admitted = admitCandidate(got.candidates[0]!, Date.parse("2026-12-26T20:00:00Z")) as any;
    assert.equal(admitted.item.timezone, "America/Los_Angeles");
    assert.ok(!("location_lat" in admitted.item), "the zone, never the place");
  });
  it("no time, no words; a zone nobody knows is UTC and says so", () => {
    assert.deepEqual([momentText(null, "Asia/Tokyo"), writtenText("soon"), eventStartText({}), eventDayThere({})], [null, null, null, null]);
    assert.equal(momentText("2026-12-27T04:00:00Z", "Mars/Base"), "27 December 2026, 04:00 UTC");
  });
});
