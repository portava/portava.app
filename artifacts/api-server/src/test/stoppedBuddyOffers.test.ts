/**
 * A Buddy whose offer was stopped (by a critical report, by the word check, by an administrator, or who was never
 * accepted) is recommended and shown to nobody new, and cannot be booked. A critical report and the word check leave
 * `status` at 'active', so whoever asked only that kept offering them.
 *
 * The same holds for a Buddy whose account is closed: a ban leaves the offer itself untouched.
 *
 * The Buddy, administrators and whoever has booked them still see the page.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readBuddyMapPins } from "../lib/buddyMapRead.js"; import { appointmentTerms, requestDigest } from "../services/rentBuddy/AppointmentMatcher.js";
import { at, day, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Row, type Routes } from "./helpers/readersWorld.js";

const ANNA = person(1), BEN = person(2), GUEST = person(3), STAFF = person(4), REVIEWER = person(5);
const OFFER = idOf("b", 1), PACKAGE = idOf("b", 2), BOOKING = idOf("b", 3), DAY = idOf("b", 4), REQUEST = idOf("c", 40);
const WORDS = "The nights nobody talks about";

const STOPPED: Record<string, Row> = {
  "stopped for safety": { admin_status: "disabled", risk_hold: true },
  "held": { risk_hold: true },
  "suspended": { status: "suspended", admin_status: "disabled" },
  "never accepted": { status: "rejected", admin_status: "limited" },
};

/** What stands on the account of a Buddy whose offer is still live. */
const CLOSED: Record<string, Row> = {
  "banned": { user_account_states: [{ state: "banned", expires_at: null }] },
  "suspended": { user_account_states: [{ state: "suspended", expires_at: at(48) }] },
  "deactivated": { account_status: "deactivated" },
};

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["compass", "rentABuddy", "rentABuddyMarketplace", "rentABuddySpec", "pulse"]); });
after(() => routes.close());

function world(offer: Row = {}): void {
  w = readersWorld({ anna: ANNA, ben: BEN, guest: GUEST, staff: STAFF }, ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "rent_buddy_enabled", "RENT_BUDDY_PACKAGES_ENABLED"]);
  w.profile(STAFF).role = "admin";
  w.add("user_location_state", ...[BEN, GUEST].map((user_id) => ({ user_id, city: "Oslo", country: "Norway", source: "gps", permission_status: "granted", manual_city: null, manual_country: null, last_known_at: at(-0.2), lat: 59.92, lng: 10.73 })));
  const row = {
    id: OFFER, user_id: ANNA, display_name: "Anna in Oslo", tagline: WORDS, bio: WORDS, languages: ["en"], city: "Oslo", country: "Norway", categories: ["city_guide"],
    hourly_rate_usd: 30, status: "active", admin_status: "active", risk_hold: false, verified: true, verified_at: "2026-01-02T00:00:00Z", verification_status: "verified",
    average_rating: 5, review_count: 3, completed_count: 3, gallery_urls: [], cover_photo_url: null, vibe_tags: [], safety_badges: [], buddy_level: "new", category_approvals: {},
    featured: false, available_now: true, meetup_base_lat: 59.92, meetup_base_lng: 10.73, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", profiles: { id: ANNA, created_at: "2025-01-01T00:00:00Z", verification_level: "id" }, ...offer,
  };
  w.add("rent_buddy_profiles", row);
  w.add("rent_buddy_saved", ...[BEN, GUEST].map((user_id) => ({ user_id, buddy_id: OFFER, notes: null, created_at: at(-9), updated_at: at(-9), buddy: row, rent_buddy_profiles: row })));
  w.add("rent_buddy_requests", { id: REQUEST, traveler_id: BEN, status: "open" });
  w.add("rent_buddy_offers", { id: idOf("c", 41), request_id: REQUEST, buddy_profile_id: OFFER, buddy_user_id: ANNA, message: "Any evening", status: "pending", expires_at: at(20), created_at: at(-9), buddy: row });
  const { admin_status: _admin, risk_hold: _hold, ...older } = row; // the older table knows neither, and its row stays 'active'
  w.add("buddy_profiles", { ...older, status: "active" });
  w.add("rent_buddy_packages", { id: PACKAGE, buddy_id: OFFER, title: WORDS, description: "By the river", category: "city_guide", duration_h: 3, price_usd: 90, max_group: 1, is_active: true, admin_review_status: "approved", created_at: at(-9), buddy: row, stops: [] });
  w.add("rent_buddy_addons", { id: idOf("b", 5), buddy_id: OFFER, title: WORDS, description: "Twenty pictures", price_usd: 15, is_active: true, admin_approved: true, created_at: at(-9) });
  w.add("buddy_services", { id: idOf("b", 6), buddy_id: OFFER, title: WORDS, category: "city_guide", is_active: true, approved: true, created_at: at(-9) });
  w.add("rent_buddy_availability", { id: DAY, buddy_id: OFFER, date: day(3), is_available: true, time_slots: ["18:00"], notes: "after the clinic" });
  w.add("buddy_availability_exceptions", { id: idOf("b", 7), buddy_id: OFFER, exception_date: day(4), end_date: day(5), exception_type: "vacation", reason: null, created_at: at(-9), updated_at: at(-9) });
  w.add("rent_buddy_reviews", { id: idOf("b", 8), booking_id: idOf("b", 9), reviewer_id: REVIEWER, reviewee_id: ANNA, role: "traveler", is_public: true, rating: 5, body: WORDS, photos: [], blind_until: at(-9), moderation_status: "approved", created_at: at(-9), updated_at: at(-9) });
  w.add("rent_buddy_bookings", { id: BOOKING, buddy_id: OFFER, traveler_id: GUEST, package_id: PACKAGE, status: "confirmed", booking_date: day(2), city: "Oslo", category: "city_guide", created_at: at(-50) });
}

const IDS: Record<string, string> = { anna: ANNA, ben: BEN, guest: GUEST, staff: STAFF };
const get = (who: string | null, path: string) => routes.call(who, path);
/** What each place gives: true when it offers or describes Anna. */
const PLACES: Record<string, (who: string | null) => Promise<boolean>> = {
  "the list": async (who) => (await get(who, "/api/buddies?city=Oslo")).text.includes(OFFER),
  "search": async (who) => (await routes.call(who, "/api/rent-a-buddy/search", "POST", { city: "Oslo" })).text.includes(OFFER),
  "the page": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}`)).text.includes(WORDS),
  "by person": async (who) => (await get(who, `/api/rent-a-buddy/by-user/${ANNA}`)).text.includes(WORDS),
  "days": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/availability`)).text.includes(DAY),
  "blocked days": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/blocked-dates`)).text.includes("vacation"),
  "reviews": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/reviews`)).text.includes(WORDS),
  "services": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/services`)).text.includes(WORDS),
};
const SIGNED_IN: typeof PLACES = {
  ...PLACES,
  "packages": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/packages`)).text.includes(WORDS),
  "one package": async (who) => (await get(who, `/api/rent-a-buddy/packages/${PACKAGE}`)).text.includes(WORDS),
  "add-ons": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/addons`)).text.includes(WORDS),
  "exceptions": async (who) => (await get(who, `/api/rent-a-buddy/buddies/${OFFER}/availability-exceptions`)).text.includes("vacation"),
  "book again": async (who) => (await routes.call(who, `/api/rent-a-buddy/buddies/${OFFER}/book-again`, "POST", {})).status === 200,
  "saved": async (who) => (await get(who, "/api/rent-a-buddy/saved")).text.includes(OFFER),
  "saved, with notes": async (who) => (await get(who, "/api/rent-a-buddy/me/saved-buddies")).text.includes("Anna in Oslo"),
  "available now": async (who) => (await get(who, "/api/rent-a-buddy/available-now?city=Oslo")).text.includes(OFFER),
  "the best of a city": async (who) => (await get(who, "/api/rent-a-buddy/cities/Oslo/top")).text.includes(OFFER),
  "the shelves": async (who) => (await get(who, "/api/rent-a-buddy/sections?city=Oslo")).text.includes(OFFER),
  "the match": async (who) => (await routes.call(who, "/api/rent-a-buddy/match", "POST", { city: "Oslo" })).text.includes(OFFER),
  "an answer to a request": async (who) => (await get(who, `/api/rent-a-buddy/requests/${REQUEST}/offers`)).text.includes("Anna in Oslo"),
  "the map": async (who) => {
    const blocked = new Set((w.tables.blocks ?? []).flatMap((b) => [b.blocker_id as string, b.blocked_id as string]));
    const read = await readBuddyMapPins(w.client, IDS[who!]!, { lat: 59.92, lng: 10.73, radiusKm: 5, blockedSet: blocked });
    return read.ok && read.pins.some((pin) => pin.id === OFFER);
  },
  "Compass": async (who) => (await get(who, "/api/compass/feed")).text.includes(ANNA),
  "the start page of Compass": async (who) => (await get(who, "/api/compass/frontload")).text.includes(WORDS),
};
async function given(who: string | null, places = who ? SIGNED_IN : PLACES): Promise<string[]> {
  const out: string[] = [];
  for (const [name, ask] of Object.entries(places)) if (await ask(who)) out.push(name);
  return out;
}

describe("a Buddy's offer that was stopped", () => {
  it("a live offer is in every place (control)", async () => {
    world();
    assert.deepEqual(await given("ben"), Object.keys(SIGNED_IN));
    assert.deepEqual(await given(null), Object.keys(PLACES));
  });

  for (const [name, state] of Object.entries(STOPPED)) {
    it(`${name}: no place offers or describes it to anybody new`, async () => {
      world(state);
      assert.deepEqual(await given("ben"), []);
      assert.deepEqual(await given(null), []);
    });
  }

  for (const [name, account] of Object.entries(CLOSED)) {
    it(`${name}: the account closes the offer in every place (roadmap 291)`, async () => {
      world();
      Object.assign(w.profile(ANNA), account);
      assert.deepEqual(await given("ben"), []);
      assert.deepEqual(await given(null), []);
      const list = (await get("ben", "/api/buddies?city=Oslo")).body, search = (await routes.call("ben", "/api/rent-a-buddy/search", "POST", { city: "Oslo" })).body;
      assert.deepEqual([list.total, search.total], [0, 0], "nor does the number tell of them");
      for (const who of ["staff", "guest"]) assert.ok(await PLACES["the page"]!(who), `${who} keeps the page`);
      assert.ok(await SIGNED_IN["one package"]!("guest"), "the package they booked");
      assert.equal(await SIGNED_IN["book again"]!("guest"), false, "but not again");
    });
  }

  for (const [name, close] of Object.entries({
    "the date of birth": () => { w.profile(ANNA).date_of_birth = day(-15 * 366); },
    "an identity check": () => { w.add("identity_verifications", { id: idOf("c", 70), user_id: ANNA, provider: "mock", provider_mode: "local_mock", status: "verified", is_over_18: false, created_at: at(-9), verified_at: at(-9) }); },
  })) it(`under 18 by ${name}: no place offers them to anybody new`, async () => {
    world(); close();
    assert.deepEqual(await given("ben"), []);
    assert.deepEqual(await given(null), []);
    for (const who of ["anna", "staff", "guest"]) assert.ok(await PLACES["the page"]!(who), `${who} keeps the page`);
    assert.equal(await SIGNED_IN["book again"]!("guest"), false, "but not again");
  });

  it("an unknown date of birth, and an 18th birthday, close nothing", async () => {
    const today = new Date(), birthday = `${today.getUTCFullYear() - 18}-${today.toISOString().slice(5, 10).replace("02-29", "02-28")}`;
    for (const date_of_birth of [null, birthday]) {
      world(); Object.assign(w.profile(ANNA), { date_of_birth });
      assert.deepEqual(await given("ben"), Object.keys(SIGNED_IN), String(date_of_birth));
    }
  });

  it("an age that cannot be checked is an error, not an open offer", async () => {
    world(); w.readErrors.identity_verifications = { code: "57014", message: "canceling statement due to statement timeout" };
    for (const [method, path, body] of [["GET", "/api/buddies?city=Oslo"], ["POST", "/api/rent-a-buddy/search", { city: "Oslo" }], ["GET", `/api/rent-a-buddy/buddies/${OFFER}`]] as [string, string, unknown?][]) {
      const answer = await routes.call("ben", path, method, body);
      assert.deepEqual([answer.status, answer.text.includes("Anna in Oslo")], [503, false], path);
    }
    assert.equal(await SIGNED_IN.Compass!("ben"), false); assert.equal(await SIGNED_IN["the start page of Compass"]!("ben"), false);
  });

  it("while Rent a Buddy is switched off no place offers anybody", async () => {
    world(); w.tables.feature_flags!.find((one) => one.flag === "rent_buddy_enabled")!.enabled = false;
    assert.deepEqual(await given("ben", Object.fromEntries(Object.entries(SIGNED_IN).filter(([place]) => /Compass|map|shelves|best|available now|match|search|list/.test(place)))), []);
  });

  it("a suspension that is over closes nothing", async () => {
    world();
    Object.assign(w.profile(ANNA), { user_account_states: [{ state: "suspended", expires_at: at(-1) }] });
    assert.deepEqual(await given("ben"), Object.keys(SIGNED_IN));
  });

  it("an account that cannot be read is an error, not a Buddy who is gone or is open (roadmap 291)", async () => {
    world();
    w.readErrors[`profiles in.(${ANNA})`] = { code: "57014", message: "canceling statement due to statement timeout" };
    const asked: [string, string, unknown?][] = [
      ["GET", "/api/buddies?city=Oslo"], ["POST", "/api/rent-a-buddy/search", { city: "Oslo" }], ["GET", `/api/rent-a-buddy/buddies/${OFFER}`],
      ["GET", `/api/rent-a-buddy/by-user/${ANNA}`], ["GET", `/api/rent-a-buddy/buddies/${OFFER}/packages`],
      ["GET", "/api/rent-a-buddy/saved"], ["GET", "/api/rent-a-buddy/me/saved-buddies"], ["GET", `/api/rent-a-buddy/requests/${REQUEST}/offers`],
    ];
    for (const [method, path, body] of asked) {
      const answer = await routes.call("ben", path, method, body);
      assert.equal(answer.status, 503, path);
      assert.ok(!answer.text.includes("Anna in Oslo"), path);
    }
    assert.equal((await readBuddyMapPins(w.client, BEN, { lat: 59.92, lng: 10.73, radiusKm: 5, blockedSet: new Set() })).ok, false, "the map");
    assert.ok(await PLACES["the page"]!("guest"), "whoever booked them keeps the page");
    assert.ok(await PLACES["the page"]!("anna"), "and the Buddy");
  });

  it("the Buddy, an administrator and whoever booked them still see the page", async () => {
    world(STOPPED["stopped for safety"]);
    for (const who of ["anna", "staff", "guest"]) assert.ok(await PLACES["the page"]!(who), who);
    assert.ok(await SIGNED_IN["one package"]!("guest"), "the package they booked");
    assert.equal(await SIGNED_IN["book again"]!("guest"), false, "but not again");
  });

  it("nor can it be booked through one of its packages", async () => {
    const book = () => routes.call("ben", `/api/rent-a-buddy/packages/${PACKAGE}/book`, "POST", { bookingDate: day(5), groupSize: 1, paymentMode: "full_in_app" });
    for (const state of Object.values(STOPPED)) {
      world(state);
      w.add("identity_verifications", ...[ANNA, BEN].map((user_id, n) => ({ id: idOf("c", n), user_id, provider: "mock", provider_mode: "local_mock", status: "verified", is_over_18: true, selfie_match: true, document_country: "NO", verified_at: at(-99), expires_at: at(9999), created_at: at(-99) })));
      const { status, body } = await book();
      assert.deepEqual([status, body?.message], [400, "Buddy is not available."]);
      assert.equal(w.tables.rent_buddy_bookings!.length, 1, "nothing stored");
    }
  });

  for (const [door, path, asked] of [
    ["a package", `/api/rent-a-buddy/packages/${PACKAGE}/book`, { bookingDate: day(7), groupSize: 1, paymentMode: "full_in_app" }],
    ["a request", `/api/rent-a-buddy/buddies/${OFFER}/request`, { bookingDate: day(7), durationH: 3, city: "Oslo", category: "city_guide", groupSize: 1, paymentMode: "full_in_app" }],
  ] as const) it(`nor can a Buddy be booked by ${door} whose account is closed, or could not be read (roadmap 291)`, async () => {
    const booking = async (account: Row, broken = false) => {
      world({ category_approvals: { city_guide: true } });
      Object.assign(w.profile(ANNA), account);
      for (const who of [ANNA, BEN]) w.profile(who).verification_level = "id_verified";
      w.add("identity_verifications", ...[ANNA, BEN].map((user_id, n) => ({ id: idOf("c", n), user_id, provider: "mock", provider_mode: "local_mock", status: "verified", is_over_18: true, selfie_match: true, document_country: "NO", verified_at: at(-99), expires_at: at(9999), created_at: at(-99) })));
      w.add("rent_buddy_city_rollouts", { id: idOf("c", 30), city: "Oslo", country: "Norway", status: "public_mvp" });
      w.add("payment_parties", { id: idOf("c", 31), profile_id: ANNA });
      w.add("rent_buddy_payment_recipients", { party_id: idOf("c", 31), provider: "fake", recipient_ref: "fake_acct_anna", country: "NO", settlement_currency: "NOK", onboarding: "verified", charges_enabled: true, payouts_enabled: true, requirements_due: [], provider_updated_at: null });
      if (broken) w.readErrors[`profiles in.(${ANNA})`] = { code: "57014", message: "canceling statement due to statement timeout" };
      const { status, body } = await routes.call("ben", path, "POST", asked);
      return [status, body?.error, w.tables.rent_buddy_bookings!.length];
    };
    assert.deepEqual(await booking({}), [201, undefined, 2], "an open account is booked (control)");
    for (const [name, account] of Object.entries(CLOSED)) assert.deepEqual(await booking(account), [403, "buddy_unavailable", 1], name);
    assert.deepEqual(await booking({}, true), [503, "degraded_unavailable", 1]);
  });

  it("a Buddy is not offered a colleague whose account is closed, for an introduction (roadmap 291)", async () => {
    const colleagues = async (account: Row, broken = false) => {
      world({ categories: ["city_guide"] });
      Object.assign(w.profile(ANNA), account);
      const asking = idOf("c", 50), booking = idOf("c", 51); // the third person is a Buddy here, whom Ben has booked
      w.add("rent_buddy_profiles", { id: asking, user_id: GUEST, display_name: "Gus", city: "Oslo", country: "Norway", categories: ["city_guide"], status: "active", admin_status: "active", risk_hold: false });
      w.add("rent_buddy_bookings", { id: booking, buddy_id: asking, traveler_id: BEN, status: "confirmed" });
      w.add("rab_referral_requests", { id: idOf("c", 52), booking_id: booking, market: "Oslo", service: "city_guide", active: true });
      const db = w.client as any, rpc = db.rpc;
      db.rpc = (name: string, ...rest: any[]) => name === "rab_provider_scope" ? Promise.resolve({ data: true, error: null }) : rpc(name, ...rest);
      if (broken) w.readErrors[`profiles in.(${ANNA})`] = { code: "57014", message: "canceling statement due to statement timeout" };
      const { status, body } = await routes.call("guest", `/api/rent-a-buddy/products/colleagues?booking=${booking}`);
      return [status, body?.data ?? body?.error];
    };
    assert.deepEqual(await colleagues({}), [200, [{ id: OFFER, name: "Anna in Oslo" }]], "an open account is offered (control)");
    for (const [name, account] of Object.entries(CLOSED)) assert.deepEqual(await colleagues(account), [200, []], name);
    assert.deepEqual(await colleagues({}, true), [503, "temporarily_unavailable"]);
  });

  it("an exact appointment, a later time and a followed alert name no Buddy whose account is closed (roadmap 291)", async () => {
    const start = Math.floor(Date.now() / 1000) + 86_400, watch = idOf("c", 60);
    const terms = appointmentTerms.parse({ market: "Oslo", service: "city_guide", place_id: "quay", start, end: start + 3600, party: 1, radius_m: 500, currency: "USD" }), later = { ...terms, start: start + 7200, end: start + 10800 };
    const digest = requestDigest(terms), candidate = {
      id: OFFER, provider_version: 1, provider_expires: start, market: "Oslo", services: ["city_guide"], place_label: "The quay", time_zone: "UTC", place_id: "quay", market_open: true, account_ok: true, pair_ok: true,
      verified: true, covers_place: true, capacity: 2, distance_m: 100, availability_layers: [[[start, start + 10800]]], busy: [], quote_minor: 5000, currency: "USD",
    };
    const asked: [string, string, unknown?][] = [
      ["POST", "/api/rent-a-buddy/match", { appointment: terms }], ["POST", "/api/rent-a-buddy/appointments/later-times", { buddyId: OFFER, original: digest, sourceVersion: 4 }],
      ["GET", `/api/rent-a-buddy/appointments/slot-alert/${watch}`],
    ];
    const answers = async (account: Row, broken = false) => {
      world();
      Object.assign(w.profile(ANNA), account);
      w.add("rab_slot_watches", { id: watch, viewer_id: BEN, buddy_id: OFFER, digest, starts_at: at(24) });
      for (const item of [terms, later]) w.add("rab_inventory_batches", { viewer_id: BEN, terms_digest: requestDigest(item), terms: item, "terms->>market": "Oslo", "terms->>service": "city_guide", "terms->>place_id": "quay", expires_at: start });
      w.functions.rab_read_inventory = ({ p_digest }) => ({ data: { terms: p_digest === digest ? terms : later, sourceVersion: 4, issuedAt: 1, expiresAt: start, candidates: [candidate] }, error: null });
      if (broken) w.readErrors[`profiles in.(${ANNA})`] = { code: "57014", message: "canceling statement due to statement timeout" };
      const out: [number, boolean][] = [];
      for (const [method, path, body] of asked) { const { status, body: said } = await routes.call("ben", path, method, body); out.push([status, JSON.stringify(said?.results ?? said?.options ?? said?.match ?? []).includes(OFFER)]); }
      return out;
    };
    assert.deepEqual(await answers({}), [[200, true], [200, true], [200, true]], "an open account (control)");
    for (const [name, account] of Object.entries(CLOSED)) assert.deepEqual(await answers(account), [[200, false], [200, false], [404, false]], name);
    assert.deepEqual(await answers({}, true), [[503, false], [503, false], [503, false]], "not read is not \"nobody\"");
  });

  it("the search by name leaves out whoever's account is closed, as a Buddy and as a traveler (roadmap 291)", async () => {
    const { dispatchSearch } = await import("../lib/inputAssistance/searchCandidates.js");
    const found = async (type: "buddies" | "travelers", account: Row) => {
      world({ categories: ["city"] });
      Object.assign(w.profile(ANNA), { buddy_verified_at: "2026-01-02T00:00:00Z" }, account);
      return (await dispatchSearch(w.client, "anna", BEN, new Set(), new Set(), type, 0, 10)).map((hit) => hit.id);
    };
    for (const type of ["buddies", "travelers"] as const) {
      assert.deepEqual(await found(type, {}), [ANNA], `${type}: found (control)`);
      for (const [name, account] of Object.entries(CLOSED)) assert.deepEqual(await found(type, account), [], `${type}: ${name}`);
      world({ categories: ["city"] });
      w.profile(ANNA).buddy_verified_at = "2026-01-02T00:00:00Z";
      w.readErrors[`profiles in.(${ANNA})`] = { code: "57014", message: "canceling statement due to statement timeout" };
      await assert.rejects(dispatchSearch(w.client, "anna", BEN, new Set(), new Set(), type, 0, 10), /could not be read/, `${type}: not read is not "nobody"`);
    }
  });

  it("a package nobody approved, or that is switched off, is read by its Buddy alone", async () => {
    for (const change of [{ admin_review_status: "pending" }, { admin_review_status: "disabled", is_active: false }]) {
      world();
      Object.assign(w.tables.rent_buddy_packages![0]!, change);
      assert.equal((await get("ben", `/api/rent-a-buddy/packages/${PACKAGE}`)).status, 404);
      assert.equal((await get("anna", `/api/rent-a-buddy/packages/${PACKAGE}`)).status, 200);
    }
  });

  it("a block parts the two in every place, whoever set it", async () => {
    for (const [from, to] of [[ANNA, BEN], [BEN, ANNA]] as const) {
      world();
      w.block(from, to);
      assert.deepEqual(await given("ben"), []);
    }
    const list = (await get("ben", "/api/buddies?city=Oslo")).body;
    assert.deepEqual([list.total, list.buddies.length], [0, 0], "nor does the number tell of them");
  });

  it("an offer that could not be read is an error, not a page without a Buddy", async () => {
    world();
    w.readErrors.blocks = { code: "57014", message: "canceling statement due to statement timeout" };
    for (const path of ["buddies?city=Oslo", `rent-a-buddy/buddies/${OFFER}`, `rent-a-buddy/buddies/${OFFER}/packages`, `rent-a-buddy/buddies/${OFFER}/reviews`]) {
      assert.equal((await get("ben", `/api/${path}`)).status, 503, path);
    }
  });

  it("the page keeps the Buddy's own note on a day, and who reviewed them under which booking, to those it concerns", async () => {
    world();
    const seen = await get("ben", `/api/rent-a-buddy/buddies/${OFFER}`);
    assert.ok(!seen.text.includes("after the clinic"));
    assert.ok(!seen.text.includes(REVIEWER) && !seen.text.includes(idOf("b", 9)));
    assert.ok((await get("anna", `/api/rent-a-buddy/buddies/${OFFER}`)).text.includes("after the clinic"), "their own");
  });

  it("Compass names one Buddy once in its section for Buddies", async () => {
    world();
    const sections = (await get("ben", "/api/compass/feed")).body.sections as any[];
    const buddies = sections.find((s) => [s.name, s.section, s.key, s.id].includes("rent_a_buddy"));
    assert.ok(buddies, "the section is there");
    assert.equal(JSON.stringify(buddies).split(`"id":"${ANNA}"`).length - 1, 1);
  });
});
