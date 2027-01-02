/**
 * A trip's saved places are a list the whole trip reads. What the trip's own pages make of
 * them (the map, the pulse, the opportunities, the meeting point) follows the gem behind a
 * saved place, and what the crew gets as a whole names public gems only.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemTripIdeas.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildTripOpportunityProjection, _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { crewCopyOf } from "../services/hiddenGems/gemPlanItems.js";
import { makeClient, base } from "./tripHealthProjection.test.js";

type Row = Record<string, any>;
const SUBMITTER = "11111111-1111-1111-1111-111111111111";
const MEMBER = "22222222-2222-2222-2222-222222222222";
const TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const GEM = "10000000-0000-4000-a000-000000000100";
const PLACE = "10000000-0000-4000-a000-000000000300";
const at = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(at("12:00"));

function trip(gem: Row): Record<string, Row[]> {
  const idea = (id: string, place_id: string, place_name: string) => ({ id, trip_id: TRIP, user_id: SUBMITTER, place_id, place_name, place_type: "bar", lat: 48.86, lng: 2.36, notes: null, saved_at: at("08:00") });
  const crowded = (subject_id: string) => ({ subject_id, zone_id: "", privacy_eligible: true, claim_type: "crowd.level", value: { level: "busy" }, confidence: 0.8, observed_at: at("11:59"), expires_at: at("14:00"), evidence_count: 3 });
  return {
    ...base(), intel_live_promoted_scopes: [{ scope_key: "|crowd.level", expires_at: null, withdrawn_at: null }],
    feature_flags: [...base().feature_flags!, ...["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"].map((flag) => ({ flag, enabled: true }))],
    trip_stages: [{ id: "st1", trip_id: TRIP, sequence: 1, starts_at: at("00:00", "12"), ends_at: at("23:59", "15") }],
    hidden_gems: [{ id: GEM, submitted_by: SUBMITTER, visibility: "public", status: "active", moderation_status: "approved", ...gem }],
    trip_saved_places: [idea("gem", GEM, "Quiet cove"), idea("place", PLACE, "Le Bar")], intel_state_snapshots: [crowded(GEM), crowded(PLACE)],
  };
}

let server: Server;
let origin: string;
before(async () => {
  await new Promise<void>((ready) => { server = createServer(app); server.listen(0, "127.0.0.1", () => ready()); });
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${TRIP}`;
});
after(() => { server.close(); });

const TOKEN: Record<string, string> = { [SUBMITTER]: "owner-token", [MEMBER]: "member-token" };
async function call(who: string, tables: Record<string, Row[]>, path: string, method = "GET", unreadable: string[] = []): Promise<{ status: number; body: any }> {
  const client = makeClient(tables, unreadable) as any;
  _setTestClient(client, true); _setTestServiceClient(client);
  const res = await fetch(`${origin}/${path}`, { method, headers: { authorization: `Bearer ${TOKEN[who]}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
  return { status: res.status, body: await res.json() };
}

/** Which of the two ideas a page has for this member. */
const PAGES: Array<[string, (who: string, gem: Row) => Promise<string[]>]> = [
  ["the map", async (who, gem) => {
    const answer = await call(who, trip(gem), "map-projection");
    assert.equal(answer.body.savedIdeas?.status, "ok", JSON.stringify(answer.body.savedIdeas));
    return answer.body.savedIdeas.items.map((i: any) => i.id);
  }],
  ["the pulse", async (who, gem) => {
    const built = await buildTripPulseProjection(makeClient(trip(gem)) as any, TRIP, who, { now: NOW });
    assert.ok(built.ok, JSON.stringify(built));
    return [GEM, PLACE].filter((id) => JSON.stringify(built.projection).includes(id)).map((id) => (id === GEM ? "gem" : "place"));
  }],
];
/** The same for what the server passes on to everybody. */
const FOR_THE_CREW: typeof PAGES = [
  ["the opportunities", async (who, gem) => {
    _resetOpportunityPortfolios();
    const built = await buildTripOpportunityProjection(makeClient(trip(gem)) as any, TRIP, who, { now: NOW });
    assert.ok(built.ok, JSON.stringify(built));
    const text = JSON.stringify(built.projection);
    return [["gem", "Quiet cove"], ["place", "Le Bar"]].filter(([, name]) => text.includes(name!)).map(([id]) => id!);
  }],
  ["the meeting point", async (who, gem) => {
    const answer = await call(who, trip(gem), "meeting-point", "POST");
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return ["gem", "place"].slice(2 - answer.body.candidatesConsidered);
  }],
];

describe("a gem among a trip's saved places", () => {
  for (const [page, ideas] of PAGES) {
    it(`${page}: a public gem for everybody, a private or a withdrawn one for its submitter only`, async () => {
      for (const who of [SUBMITTER, MEMBER]) assert.deepEqual(await ideas(who, {}), ["gem", "place"], "CONTROL");
      for (const gem of [{ visibility: "private" }, { moderation_status: "withdrawn" }, { status: "pending" }]) {
        assert.deepEqual([await ideas(SUBMITTER, gem), await ideas(MEMBER, gem)], [["gem", "place"], ["place"]], JSON.stringify(gem));
      }
    });
  }
  for (const [page, ideas] of FOR_THE_CREW) {
    it(`${page}: a public gem, and no other, not even for its submitter`, async () => {
      for (const who of [SUBMITTER, MEMBER]) {
        assert.deepEqual(await ideas(who, {}), ["gem", "place"], "CONTROL");
        for (const gem of [{ visibility: "private" }, { visibility: "circle_only" }, { status: "hidden" }]) assert.deepEqual(await ideas(who, gem), ["place"], JSON.stringify(gem));
      }
    });
  }
  it("gems that cannot be read: no page says that it has the whole list", async () => {
    const client = () => makeClient(trip({}), ["hidden_gems"]) as any;
    assert.equal((await call(SUBMITTER, trip({}), "map-projection", "GET", ["hidden_gems"])).body.savedIdeas.status, "unread");
    assert.equal((await buildTripPulseProjection(client(), TRIP, SUBMITTER, { now: NOW })).ok, false);
    assert.equal((await buildTripOpportunityProjection(client(), TRIP, SUBMITTER, { now: NOW })).ok, false);
    const meeting = await call(SUBMITTER, trip({}), "meeting-point", "POST", ["hidden_gems"]);
    assert.deepEqual([meeting.body.candidatesConsidered, meeting.body.unread.includes("trip_saved_places")], [0, true], JSON.stringify(meeting.body));
  });
  it("what the server itself adds to the plan: a public gem as a marked copy, an ordinary place as it is, and no gem that is closed or gone", async () => {
    const copy = (placeId: string, gem: Row | null) => crewCopyOf(makeClient({ ...trip(gem ?? {}), ...(gem ? {} : { hidden_gems: [] }) }) as any, placeId);
    const open = await copy(GEM, {});
    assert.ok(typeof open === "object" && open.copyOf !== null && open.copyOf !== GEM, JSON.stringify(open));
    assert.deepEqual(await copy(open.copyOf, {}), open, "the marked id is the same gem");
    assert.deepEqual(await copy(PLACE, {}), { copyOf: null });
    for (const gem of [{ visibility: "private" }, { moderation_status: "withdrawn" }, null]) assert.equal(await copy(open.copyOf, gem), "closed", JSON.stringify(gem));
  });
});
