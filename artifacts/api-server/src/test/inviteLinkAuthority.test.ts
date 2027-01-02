/**
 * Invite links are worth what their creator may do (domain/trips/policies/inviteLinkAuthority.ts):
 * the preview and accept routes over a fake database, with the order of their answers and what a
 * failed read becomes. The same rule over PostgreSQL is in db/tripInviteAccess.http.db.test.ts.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";

const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const [OWNER, FORMER, CO_HOST, STRANGER, GUEST, TRIP, LINK] = [1, 2, 3, 4, 5, 6, 7].map(id) as [string, string, string, string, string, string, string];
const MADE = "2026-12-01T10:00:00.000000+00:00";

type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let unreadable: Set<string>;
let reads: string[];
let claims: number;
let visitor: string;

const event = (sequence: number, kind: "offer" | "accept", actor: string, offer: string, recorded_at: string): Row => ({
  trip_id: TRIP, sequence, type: `trip.organizer_${kind}`, actor_user_id: actor, recorded_at,
  payload_json: { command_type: "ORGANIZER_HANDOVER", payload: { action: kind, offer } },
});
const at = (row: Row, column: string) => column.split(/->>?/).reduce<any>((value, key) => value?.[key], row);

function query(table: string) {
  let found = [...(tables[table] ?? [])];
  const result = (one: boolean) => {
    reads.push(table);
    if (unreadable.has(table)) return { data: null, error: { message: "connection lost" } };
    return { data: one ? found[0] ?? null : found, error: null };
  };
  const q: any = {
    select: () => q, or: () => q,
    order(column: string, o?: { ascending?: boolean }) {
      found.sort((a, b) => (at(a, column) < at(b, column) ? -1 : 1) * (o?.ascending === false ? -1 : 1)); return q;
    },
    limit(n: number) { found = found.slice(0, n); return q; },
    maybeSingle: async () => result(true),
    single: async () => result(true),
    insert: async (row: Row) => { (tables[table] ??= []).push(row); return { data: null, error: null }; },
    delete: () => { const d: any = { eq: () => d, then: (ok: any) => Promise.resolve({ data: null, error: null }).then(ok) }; return d; },
    then: (ok: any, bad: any) => Promise.resolve(result(false)).then(ok, bad),
  };
  for (const [name, keep] of Object.entries({
    eq: (a: any, b: any) => a === b, is: (a: any, b: any) => (a ?? null) === b, neq: (a: any, b: any) => a !== b,
    gte: (a: any, b: any) => a >= b, gt: (a: any, b: any) => a > b, lt: (a: any, b: any) => a < b, lte: (a: any, b: any) => a <= b,
  })) q[name] = (column: string, value: any) => { found = found.filter((row) => keep(at(row, column), value)); return q; };
  q.in = (column: string, values: any[]) => { found = found.filter((row) => values.includes(at(row, column))); return q; };
  return q;
}

const link = (over: Row = {}): Row => ({ id: LINK, trip_id: TRIP, token: "the-token", created_by: OWNER, max_uses: null,
  use_count: 0, revoked_at: null, expires_at: null, created_at: MADE, ...over });

describe("an invite link admits only for a creator who may invite", () => {
  let server: Server, base: string;
  before(async () => {
    server = createServer(app);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/invite-link/the-token`;
  });
  after(async () => { _setTestClient(null, false); server.closeAllConnections(); await new Promise((done) => server.close(done)); });
  beforeEach(() => {
    tables = {
      trip_invite_links: [link()],
      trips: [{ id: TRIP, owner_id: OWNER, title: "Private trip", destination_city: "Lisbon", visibility: "private", status: "upcoming", max_members: null }],
      trip_members: [
        { trip_id: TRIP, user_id: OWNER, role: "owner", status: "accepted" },
        { trip_id: TRIP, user_id: FORMER, role: "member", status: "accepted" },
        { trip_id: TRIP, user_id: CO_HOST, role: "co_host", status: "accepted" },
      ],
      trip_events: [],
    };
    unreadable = new Set(); reads = []; claims = 0; visitor = GUEST;
    _setTestClient({
      auth: { getUser: async () => ({ data: { user: { id: visitor } }, error: null }) },
      from: query,
      rpc: async (fn: string) => { if (fn === "claim_invite_link_slot_for_user") claims++; return { data: "claimed", error: null }; },
    }, true);
  });

  const ask = async () => {
    const headers = { Authorization: "Bearer guest", "Content-Type": "application/json" };
    const preview = await fetch(`${base}/preview`, { headers });
    const accept = await fetch(`${base}/accept`, { method: "POST", headers, body: "{}" });
    return { status: [preview.status, accept.status], bodies: [await preview.json(), await accept.json()] as Row[] };
  };
  const guestJoined = () => tables["trip_members"]!.some((m) => m["user_id"] === GUEST);
  const refused = async (why: string) => {
    const r = await ask();
    assert.deepEqual(r.status, [403, 403], why);
    for (const body of r.bodies) assert.deepEqual(body, { error: "invite_unavailable", message: "This invite isn't available right now." }, why);
    assert.deepEqual([claims, guestJoined()], [0, false], why);
  };
  const admitted = async (why: string) => {
    const r = await ask();
    assert.deepEqual(r.status, [200, 201], `${why}: ${JSON.stringify(r.bodies)}`);
    assert.deepEqual([claims, guestJoined()], [1, true], why);
  };

  it("the owner's link works, and the event log is not read for it", async () => {
    unreadable.add("trip_events");
    await admitted("owner");
    assert.equal(reads.includes("trip_events"), false);
  });

  it("a link by a stranger, a member or a co-host is refused", async () => {
    for (const creator of [STRANGER, FORMER, CO_HOST]) {
      tables["trip_invite_links"] = [link({ created_by: creator })];
      await refused(creator);
    }
  });

  it("the refusal comes before anything about the trip is said", async () => {
    tables["trip_invite_links"] = [link({ created_by: STRANGER })];
    tables["trips"]![0]!["status"] = "cancelled";
    await refused("an ended trip");
    Object.assign(tables["trips"]![0]!, { status: "upcoming", max_members: 1 });
    await refused("a full trip");
  });

  it("an ended trip has its own reason in both answers, and the words an older app knows", async () => {
    for (const over of [{ status: "cancelled" }, { status: "archived" }, { end_date: "2000-01-01" }]) {
      Object.assign(tables["trips"]![0]!, { status: "upcoming", end_date: null }, over);
      const r = await ask();
      assert.deepEqual(r.status, [410, 410], JSON.stringify(over));
      assert.deepEqual([r.bodies[0]!["error"], r.bodies[0]!["reason"]], ["gone", "trip_inactive"]);
      assert.deepEqual(r.bodies[1], { error: "gone", reason: "trip_inactive", message: "This trip is no longer active" });
    }
    // The link's own end says nothing about the trip.
    Object.assign(tables["trips"]![0]!, { status: "upcoming", end_date: null });
    for (const over of [{ revoked_at: MADE }, { expires_at: MADE }]) {
      tables["trip_invite_links"] = [link(over)];
      for (const body of (await ask()).bodies) assert.deepEqual([body["error"], body["reason"]], ["gone", undefined]);
    }
    assert.deepEqual([claims, guestJoined()], [0, false]);
  });

  it("someone already on the trip gets the trip, and the link is not used", async () => {
    tables["trip_invite_links"] = [link({ created_by: STRANGER })];
    const crew = tables["trip_members"]!.length;
    for (visitor of [OWNER, FORMER, CO_HOST]) {
      const r = await ask();
      assert.deepEqual(r.status, [200, 200], `${visitor}: ${JSON.stringify(r.bodies)}`);
      assert.deepEqual([r.bodies[0]!["alreadyMember"], r.bodies[0]!["tripId"]], [true, TRIP]);
      assert.deepEqual(r.bodies[1], { status: "already_member", tripId: TRIP, idempotent: true });
    }
    assert.deepEqual([claims, tables["trip_members"]!.length], [0, crew]);
  });

  it("an unanswered invitation, an ended membership or a block is not being on the trip", async () => {
    tables["trip_invite_links"] = [link({ created_by: STRANGER })];
    for (const over of [{ status: "invited", role: "member" }, { status: "declined", role: "member" }, { status: "removed", role: "member" }, { status: "accepted", role: "invited" }]) {
      tables["trip_members"]!.push({ trip_id: TRIP, user_id: GUEST, ...over });
      const r = await ask();
      assert.deepEqual(r.status, [403, 403], JSON.stringify(over));
      tables["trip_members"]!.pop();
    }
    visitor = CO_HOST;
    tables["blocks"] = [{ blocker_id: OWNER, blocked_id: CO_HOST }];
    assert.deepEqual((await ask()).status, [404, 404], "as a link that does not exist: another answer would tell the block");
    tables["blocks"] = [];
    unreadable.add("blocks");
    assert.deepEqual((await ask()).status, [404, 404], "a block that cannot be read counts as one, as everywhere");
    unreadable = new Set(["trip_members"]);
    assert.deepEqual((await ask()).status, [503, 503], "a membership that cannot be read is asked again later");
    assert.equal(claims, 0);
  });

  it("a link made before a handover keeps working, and one made after it does not", async () => {
    const before = "2026-11-30T10:00:00.000000+00:00", later = "2026-12-02T10:00:00.000000+00:00";
    tables["trip_invite_links"] = [link({ created_by: FORMER })];
    tables["trip_events"] = [event(4, "offer", FORMER, "x", before), event(5, "accept", OWNER, "x", later)];
    await admitted("made before the handover");

    tables["trip_members"] = tables["trip_members"]!.filter((m) => m["user_id"] !== GUEST);
    claims = 0;
    tables["trip_events"] = [event(4, "offer", FORMER, "x", before), event(5, "accept", OWNER, "x", before)];
    await refused("made after the handover");
    tables["trip_events"] = [event(4, "offer", FORMER, "x", later)];
    await refused("an offer nobody accepted");
  });

  it("the owner at the time is the one who offered the next handover, also when an offer id is used again", async () => {
    const early = "2026-11-30T10:00:00.000000+00:00", later = "2026-12-02T10:00:00.000000+00:00";
    tables["trip_events"] = [
      event(1, "offer", FORMER, "x", early), event(2, "accept", CO_HOST, "x", early),
      event(3, "offer", CO_HOST, "x", early), event(4, "accept", FORMER, "x", later),
      event(5, "offer", FORMER, "y", later), event(6, "accept", OWNER, "y", later),
    ];
    tables["trip_invite_links"] = [link({ created_by: FORMER })];
    await refused("the trip was the co-host's when the link was made");
    tables["trip_invite_links"] = [link({ created_by: CO_HOST })];
    await admitted("the co-host owned the trip when the link was made");
  });

  it("an event log that cannot be read is asked again later, not taken for an answer", async () => {
    tables["trip_invite_links"] = [link({ created_by: FORMER })];
    unreadable.add("trip_events");
    const r = await ask();
    assert.deepEqual(r.status, [503, 503]);
    assert.deepEqual([claims, guestJoined()], [0, false]);
  });

  it("a trip without an owner admits through nobody's link", async () => {
    tables["trips"]![0]!["owner_id"] = null;
    await refused("no owner");
  });
});
