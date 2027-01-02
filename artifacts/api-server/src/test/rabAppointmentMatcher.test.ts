import type { SupabaseClient } from "@supabase/supabase-js";
import { checkoutOptions, deliverSlotAlerts, exactMatches, appointmentProof, laterBuddyTimes, recoveryOffers } from "../services/rentBuddy/AppointmentInventory.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import {
  baseDistanceMetres,
  appointmentTerms,
  candidateFacts,
  rankAppointment,
  requestDigest,
} from "../services/rentBuddy/AppointmentMatcher.js";
import { civilAppointment } from "../services/rentBuddy/AppointmentClock.js";

const terms = appointmentTerms.parse({
  market: "Hanoi",
  service: "food",
  place_id: "market",
  start: 4600,
  end: 8200,
  party: 2,
  radius_m: 2000,
  currency: "VND",
  preferred: { "skill:food": 5, "lang:en": 5, "pref:walk": 5 },
});
const linh = candidateFacts.parse({
  id: "00000000-0000-4000-8000-000000000001",
  market: "Hanoi",
  services: ["food"],
  place_label: "Market",
  time_zone: "Asia/Ho_Chi_Minh",
  place_id: "market",
  market_open: true,
  account_ok: true,
  pair_ok: true,
  verified: true,
  covers_place: true,
  capacity: 2,
  distance_m: 2000,
  availability_layers: [
    [
      [4600, 6400],
      [6400, 8200],
    ],
  ],
  busy: [[8200, 9500]],
  attributes: { "skill:food": 5, "lang:en": 5, "pref:walk": 5 },
  global_transport: { clearances: ["car"], seats: { car: 2 } },
  appointment_transport: { clearances: ["car"], seats: { car: 2 } },
  eta_s: 1800,
  eta_as_of: 1000,
  completed: 12,
  failures: 1,
  quote_minor: 500000,
  currency: "VND",
});
const minh = {
  ...linh,
  id: "00000000-0000-4000-8000-000000000002",
  attributes: { ...linh.attributes, "skill:food": 3 },
  eta_s: 2700,
  completed: 0,
  failures: 0,
  quote_minor: 400000,
};
it("reproduces the master food walk, comparable price orders and firm party budget", () => {
  const bao = {
    ...linh,
    id: "00000000-0000-4000-8000-000000000003",
    availability_layers: [[[4600, 8199] as [number, number]]],
  };
  const pool = [bao, minh, linh];
  assert.deepEqual(
    rankAppointment(terms, pool, 1000).map((m) => m.scoreBp),
    [9889, 7250],
  );
  assert.equal(rankAppointment(terms, pool, 1000, "price_asc")[0].buddyId, minh.id);
  assert.deepEqual(
    rankAppointment({ ...terms, budget_minor: 450000 }, pool, 1000).map((m) => m.buddyId),
    [minh.id],
  );
  assert.throws(() => rankAppointment(terms, [linh, linh], 1000), /Duplicate/);
});
it("intersects transport evidence and fails closed for unknown conflict calendars or service gaps", () => {
  const ride = { ...terms, required: { "transport:car": 1 } };
  assert.equal(rankAppointment(ride, [linh], 1000).length, 1);
  for (const side of ["global_transport", "appointment_transport"]) {
    for (const facts of [
      { clearances: null, seats: { car: 2 } },
      { clearances: ["car"], seats: {} },
      { clearances: ["car"], seats: { car: 1 } },
      { clearances: [], seats: { car: 5 } },
    ]) {
      assert.deepEqual(rankAppointment(ride, [{ ...linh, [side]: facts }], 1000), []);
    }
  }
  assert.deepEqual(rankAppointment(terms, [{ ...linh, busy: null }], 1000), []);
  assert.deepEqual(
    rankAppointment(
      terms,
      [
        {
          ...linh,
          availability_layers: [
            [
              [4600, 5400],
              [5401, 8200],
            ],
          ],
        },
      ],
      1000,
    ),
    [],
  );
  assert.deepEqual(rankAppointment({ ...terms, require_eta: true }, [{ ...linh, eta_as_of: 99 }], 1000), []);
  assert.deepEqual(rankAppointment(terms, [{ ...linh, eta_s: 3601 }], 1000), []);
});
it("binds the digest to normalized request terms and resolves civil gaps and folds", () => {
  assert.equal(
    requestDigest(terms),
    requestDigest({ ...terms, preferred: { "lang:en": 5, "pref:walk": 5, "skill:food": 5 } }),
  );
  assert.notEqual(requestDigest(terms), requestDigest({ ...terms, party: 3 }));
  assert.equal(civilAppointment("2027-03-14", "02:30", "America/New_York"), null);
  assert.equal(civilAppointment("2027-11-07", "01:30", "America/New_York"), null);
  assert.equal(civilAppointment("2027-11-07", "01:30", "America/New_York", 0), "2027-11-07T05:30:00.000Z");
  assert.equal(civilAppointment("2027-11-07", "01:30", "America/New_York", 1), "2027-11-07T06:30:00.000Z");
});

it("computes ceiling-rounded disclosed-base distances, including the dateline and poles", () => {
  assert.equal(baseDistanceMetres([0, 180], [0, -180]), 0);
  assert.equal(baseDistanceMetres([90, 42], [90, -8]), 0);
  assert.equal(baseDistanceMetres([0, 0], [0, 180]), Math.ceil(Math.PI * 6371008.8));
  assert.equal(baseDistanceMetres([0, 0], [0, 0.001]), 112);
  assert.throws(() => baseDistanceMetres([91, 0], [0, 0]), RangeError);
});
it("sorts a known zero priority above unknown and keeps incomparable prices last in both directions", () => {
  const missing = { ...minh, attributes: {}, quote_minor: 1, currency: "USD" };
  const zero = { ...linh, attributes: { "skill:food": 0 } };
  assert.equal(rankAppointment(terms, [missing, zero], 1000, "priority", "skill:food")[0].buddyId, zero.id);
  for (const sort of ["price_asc", "price_desc"] as const)
    assert.equal(rankAppointment(terms, [missing, zero], 1000, sort)[0].buddyId, zero.id);
  const duplicated = {
    ...terms,
    required: { "transport:car": 1 },
    preferred: { ...terms.preferred, "transport:car": 5 },
  };
  assert.equal(
    rankAppointment(duplicated, [linh], 1000)[0].scoreBp,
    rankAppointment(terms, [linh], 1000)[0].scoreBp,
  );
});

it("holds page ordering at decision time and refuses a changed eligible pool", async (t) => {
  let time = 1000;
  t.mock.method(Date, "now", () => time * 1000);
  const candidates = [linh, minh];
  const db = {
    rpc: async () => ({
      data: { sourceVersion: 3, issuedAt: 990, expiresAt: 1700, terms, candidates },
      error: null,
    }), from: accountsOf(),
  } as unknown as SupabaseClient;
  const q = { appointment: terms, limit: 1, sourceVersion: 3 };
  const first = await exactMatches(db, linh.id, q);
  assert.equal(first.status, 200);
  const page = { ...q, offset: 1, snapshot: first.body.snapshot };
  time++;
  const second = await exactMatches(db, linh.id, page);
  assert.equal(second.status, 200);
  assert.equal(second.body.results?.[0].buddyId, minh.id);
  assert.equal(second.body.asOf, 1000);
  candidates.pop();
  assert.equal((await exactMatches(db, linh.id, page)).status, 409);
});
it("missing scoped passenger evidence preserves walking eligibility and excludes a required ride", () => {
  const legacy = candidateFacts.parse({
    ...linh,
    appointment_transport: undefined,
    attributes: null,
    busy: [],
  });
  assert.equal(rankAppointment(terms, [legacy], 1000).length, 1);
  assert.deepEqual(rankAppointment({ ...terms, required: { "transport:car": 1 } }, [legacy], 1000), []);
});

it("applies both transport scopes to discovery and checkout across clearances and seat counts", async (t) => {
  t.mock.method(Date, "now", () => 1_000_000);
  for (const mode of ["car", "motorbike"] as const) {
    const request = { ...terms, required: { ["transport:" + mode]: 1 } };
    const digest = requestDigest(request);
    for (const globalAllowed of [null, false, true]) {
      for (const localAllowed of [null, false, true]) {
        for (const globalSeats of [undefined, 1, 2]) {
          for (const localSeats of [undefined, 1, 2]) {
            const transport = (allowed: boolean | null, seats: number | undefined) => ({
              clearances: allowed === null ? null : allowed ? [mode] : [],
              seats: seats === undefined ? {} : { [mode]: seats },
            });
            const candidate = {
              ...linh,
              provider_version: 1,
              provider_expires: 4600,
              global_transport: transport(globalAllowed, globalSeats),
              appointment_transport: transport(localAllowed, localSeats),
            };
            const db = {
              rpc: async () => ({
                error: null,
                data: {
                  terms: request,
                  candidates: [candidate],
                  sourceVersion: 1,
                  issuedAt: 900,
                  expiresAt: 4600,
                },
              }),
            } as unknown as SupabaseClient;
            const expected =
              globalAllowed === true && localAllowed === true && globalSeats === 2 && localSeats === 2;
            assert.equal(rankAppointment(request, [candidate], 1000).length, Number(expected));
            assert.equal(Boolean(await appointmentProof(db, minh.id, digest, candidate.id)), expected);
          }
        }
      }
    }
  }
});

it("expires checkout proof when a future ETA becomes known and excludes a late arrival", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now * 1000);
  const candidate = { ...linh, provider_version: 1, provider_expires: 6000, eta_as_of: 1010, eta_s: 3600 };
  const db = {
    rpc: async () => ({
      data: { sourceVersion: 1, issuedAt: 900, expiresAt: 6000, terms, candidates: [candidate] },
      error: null,
    }),
  } as unknown as SupabaseClient;
  const proof = () => appointmentProof(db, minh.id, requestDigest(terms), candidate.id);
  const before = await proof();
  assert.ok(before);
  assert.equal(before.match.arrivalKnown, false);
  assert.equal(before.validUntil, 1010);
  now = 1010;
  assert.equal(await proof(), null);
  candidate.eta_s = 30;
  assert.equal((await proof())?.match.arrivalKnown, true);
  candidate.provider_expires = now;
  assert.equal(await proof(), null);
});

it("finds later verified times for the named Buddy without widening the original request", async t => {
  t.mock.method(Date, "now", () => 1000_000);
  const original = requestDigest(terms);
  const later = { ...terms, start: 12000, end: 15600 };
  const candidate = { ...linh, availability_layers: [[[12000,15600]]], provider_version: 1, provider_expires: 1800 };
  const wider = { ...later, radius_m: terms.radius_m + 1 };
  const short = { ...later, end: later.end - 1 };
  const rows = [terms, wider, short, later].map(item => ({ terms: item, terms_digest: requestDigest(item) }));
  let active = true, failRead = false;
  const query = {
    eq(key: string, value: string) {
      if (key === 'viewer_id') assert.equal(value, minh.id);
      return this;
    },
    gt() { return this; }, order() { return this; }, select() { return this; },
    limit: async () => ({ data: rows, error: null }),
  };
  const db = {
    from: accountsOf({}, () => query),
    rpc: async (_name: string, args: {p_viewer: string; p_digest: string}) => {
      assert.equal(args.p_viewer, minh.id);
      if (args.p_digest === original) return { data: { terms, candidates: [], sourceVersion: active ? 1 : 2, issuedAt: 100, expiresAt: 4000 } };
      assert.equal(args.p_digest, requestDigest(later));
      return { data: { terms: later, candidates: [candidate], sourceVersion: 8, issuedAt: 100, expiresAt: 4000 }, error: failRead ? Error('unavailable') : null };
    },
  } as unknown as SupabaseClient;
  const search = () => laterBuddyTimes(db, minh.id, { buddyId: linh.id, original, sourceVersion: 1 });
  const answer = await search();
  assert.equal(answer?.next, null);
  assert.deepEqual(answer?.options.map(option => [option.request.termsDigest,option.request.sourceVersion,
    option.match.buddyId,option.match.quoteMinor,option.validUntil]), [[requestDigest(later),8,linh.id,500000,1800]]);
  candidate.provider_expires = 1000;
  assert.deepEqual((await search())?.options, []);
  failRead = true;
  await assert.rejects(search, /unavailable/);
  active = false;
  assert.equal(await search(), null);
});

it("checks an exact slot against current eligibility before issuing its alert",async t=>{
  t.mock.method(Date,"now",()=>1000_000);
  const candidate={...linh,provider_version:3,provider_expires:1800};
  const digest=requestDigest(terms);
  let present=false;
  const notified:unknown[]=[];
  const db={rpc:async(name:string,args:any)=>{
    if(name==="rab_due_slot_watches") return {data:[{id:"watch",viewer_id:minh.id,buddy_id:linh.id,digest}]};
    if(name==="rab_read_inventory"){
      assert.deepEqual(args,{p_viewer:minh.id,p_digest:digest});
      return {data:{terms,candidates:present?[candidate]:[],sourceVersion:8,issuedAt:100,expiresAt:4000}};
    }
    assert.equal(name,"rab_notify_slot"); notified.push(args); return {data:true};
  },from:accountsOf()} as unknown as SupabaseClient;
  await deliverSlotAlerts(db);assert.equal(notified.length,0);
  present=true;await deliverSlotAlerts(db);
  assert.deepEqual(notified,[{p_watch:"watch",p_source:8,p_provider:3,p_until:1800}]);
});

/** The tables behind an offer: whose it is, that person's account, and whether they are closed for Rent a Buddy. A Buddy who is not named here is open. */
function accountsOf(accounts: Record<string, object | "unreadable"> = {}, others?: (table: string) => unknown, read = { offers: true }) {
  const personOf = (offer: string) => "person " + offer;
  return (table: string) => {
    if (table === "identity_verifications") { const none = { select: () => none, in: () => none, order: () => none, limit: async () => ({ data: [], error: null }) }; return none; }
    if (table !== "rent_buddy_profiles" && table !== "profiles" && table !== "rent_buddy_user_limits") return others?.(table);
    return { select: () => ({ in: async (_column: string, ids: string[]) => {
      if (table === "rent_buddy_profiles") return read.offers ? { data: ids.map((id) => ({ id, user_id: personOf(id) })), error: null } : { data: null, error: Error("no answer") };
      if (table === "rent_buddy_user_limits") return { data: Object.entries(accounts).filter(([offer, account]) => (account as any).limited && ids.includes(personOf(offer))).map(([offer]) => ({ user_id: personOf(offer), rent_buddy_disabled: false, buddy_disabled: true })), error: null };
      if (ids.some((id) => Object.entries(accounts).some(([offer, account]) => account === "unreadable" && personOf(offer) === id))) return { data: null, error: Error("no answer") };
      return { data: ids.map((id) => ({ id, account_status: "active", user_account_states: [], ...(Object.entries(accounts).find(([offer]) => personOf(offer) === id)?.[1] as object) })), error: null };
    } }) };
  };
}

const CLOSED: Record<string, object> = {
  banned: { user_account_states: [{ state: "banned", expires_at: null }] },
  suspended: { user_account_states: [{ state: "suspended", expires_at: "2099-01-01T00:00:00Z" }] },
  "deactivated, which is also what a request for deletion does": { account_status: "deactivated" },
  "being deleted": { account_status: "pending_deletion" },
  "closed by an administrator for Rent a Buddy alone": { limited: true },
  "that of somebody under 18 by the date of birth": { date_of_birth: `${new Date().getFullYear() - 12}-01-01` },
};
const OVER = { user_account_states: [{ state: "suspended", expires_at: "1970-01-01T00:00:01Z" }] };
/** Linh and Minh are free for the same appointment, now and a little later. Everything but the accounts is as it should be. */
function pool(accounts: Record<string, object | "unreadable"> = {}, read = { offers: true }) {
  const usd = { ...terms, currency: "USD" }, later = { ...usd, start: 12000, end: 15600 }, digest = requestDigest(usd);
  const facts = { provider_version: 3, provider_expires: 1800, currency: "USD", quote_minor: 500000, availability_layers: [[[4600, 8200], [12000, 15600]]] };
  const candidates = [linh, minh].map((c) => ({ ...c, ...facts })), notified: string[] = [];
  const batches = { select() { return this; }, eq() { return this; }, gt() { return this; }, order() { return this; },
    limit: async () => ({ data: [usd, later].map((item) => ({ terms: item, terms_digest: requestDigest(item) })), error: null }) };
  const inventory = (asked: string) => ({ terms: asked === digest ? usd : later, candidates, sourceVersion: 8, issuedAt: 100, expiresAt: 4000 });
  const db = { from: accountsOf(accounts, () => batches, read), rpc: async (name: string, args: any) => {
    if (name === "rab_due_slot_watches") return { data: [linh, minh].map((c) => ({ id: c.id, viewer_id: "traveler", buddy_id: c.id, digest })) };
    if (name === "rab_recovery_snapshot") return { data: { currentOfferId: "offer", mode: "open", termsDigest: digest, zone: linh.time_zone, meetingLabel: linh.place_label, inventory: inventory(digest) } };
    if (name === "rab_read_inventory") return { data: inventory(args.p_digest) };
    assert.equal(name, "rab_notify_slot"); notified.push(args.p_watch); return { data: true };
  } } as unknown as SupabaseClient;
  return {
    match: async (more = {}) => { const { status, body } = await exactMatches(db, "traveler", { appointment: usd, ...more }) as any; return { status, body, found: body.results?.map((m: any) => m.buddyId).sort() }; },
    later: async (buddyId: string) => (await laterBuddyTimes(db, "traveler", { buddyId, original: digest, sourceVersion: 8 }))?.options.length,
    alerts: async () => { await deliverSlotAlerts(db); return notified; },
    checkout: async (buddyId: string) => (await checkoutOptions(db, "traveler", { buddyId, market: "Hanoi", service: "food", meetingPlace: "Market", start: 4600, end: 8200, party: 2, zone: null, totalMinor: 500000 })).length,
    replacements: async () => ((await recoveryOffers(db, "traveler", "offer")).body as any).options.map((o: any) => o.buddyId).sort(),
  };
}

it("a Buddy whose suspension is over is matched, and told of, like any other", async (t) => {
  t.mock.method(Date, "now", () => 1000_000);
  const both = [linh.id, minh.id], open = pool({ [linh.id]: OVER });
  const all = await open.match();
  assert.deepEqual([all.status, all.found, all.body.total], [200, both, 2]);
  assert.equal(await open.later(linh.id), 1);
  assert.equal(await open.checkout(linh.id), 2);
  assert.deepEqual(await open.alerts(), both);
  assert.deepEqual(await open.replacements(), both);
});
for (const [name, account] of Object.entries(CLOSED)) it(`a Buddy whose account is ${name}: no match, later time, alert, checkout or replacement`, async (t) => {
  t.mock.method(Date, "now", () => 1000_000);
  const closed = pool({ [linh.id]: account });
  const left = await closed.match();
  assert.deepEqual([left.status, left.found, left.body.total], [200, [minh.id], 1], "nor does the number tell of them");
  assert.deepEqual([await closed.later(linh.id), await closed.later(minh.id)], [0, 1]);
  assert.deepEqual([await closed.checkout(linh.id), await closed.checkout(minh.id)], [0, 2]);
  assert.deepEqual(await closed.alerts(), [minh.id]);
  assert.deepEqual(await closed.replacements(), [minh.id]);
});
it("an account closed between two pages changes the list, so the second page is asked for anew", async (t) => {
  t.mock.method(Date, "now", () => 1000_000);
  const accounts: Record<string, object> = {}, changing = pool(accounts), first = await changing.match({ limit: 1 });
  accounts[minh.id] = CLOSED.banned!;
  assert.equal((await changing.match({ limit: 1, offset: 1, snapshot: first.body.snapshot })).status, 409);
});
for (const [name, unread] of Object.entries({ "whose offer it is": () => pool({}, { offers: false }), "the accounts": () => pool({ [linh.id]: "unreadable" }) })) it(`${name} cannot be read: an error, not "nobody is free" and not a Buddy`, async (t) => {
  t.mock.method(Date, "now", () => 1000_000);
  const answer = await unread().match();
  assert.deepEqual([answer.status, answer.body], [503, { error: "inventory_unavailable" }]);
  await assert.rejects(unread().later(linh.id), /could not be read/);
  await assert.rejects(unread().checkout(linh.id), /could not be read/);
  await assert.rejects(unread().replacements(), /could not be read/);
});
it("a Buddy whose account cannot be read is not told of, and holds up nobody else's alert", async (t) => {
  t.mock.method(Date, "now", () => 1000_000);
  assert.deepEqual(await pool({ [linh.id]: "unreadable" }).alerts(), [minh.id]);
});
