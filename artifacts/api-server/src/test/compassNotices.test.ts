/**
 * The five notice switches of the Compass Preferences page, from the saved
 * choice to the push that leaves for the provider: the real scheduler pass,
 * producer, service, router and engine over an in-memory database.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NOTICE_KINDS, compassPreferencesPatchSchema, type NoticeKind } from "../lib/compassChoices.js";
import { COMPASS_NOTICES_FLAG, noticeEventType } from "../lib/compassNoticeSwitches.js";
import { runCompassNoticeSweep } from "../lib/compassNoticeScheduler.js";
import { _clearMapTravelersCache } from "../lib/mapTravelers.js";
import { _setTestFetch } from "../lib/push.js";
import { tellOnePerson } from "../compass/CompassNoticeProducer.js";
import { evaluateNotification } from "../compass/CompassNotificationEngine.js";
import { saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { gateRefusesNow } from "../lib/pushRetrySafety.js";
import { NotificationDigestService } from "../services/notifications/NotificationDigestService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import type { NoticesDb, Row } from "./helpers/noticesDb.js";
import { ANA, BEN, DAY, EVENT, GUIDE, HOST, HOUR, LISTING, ME, at, id, lisbon as world, zoneAtHour } from "./helpers/noticesWorld.js";

let db: NoticesDb;
let pushed: Row[];
beforeEach(() => {
  db = world(); pushed = [];
  _setTestFetch((async (_url: unknown, init: { body: string }) => {
    const sent = JSON.parse(init.body) as Row[];
    pushed.push(...sent);
    return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok" })) }), { status: 200 });
  }) as unknown as typeof fetch);
  invalidateFlagsCache(); _clearMapTravelersCache();
});
afterEach(() => _setTestFetch(null));

const kindsPushed = () => pushed.map((p) => String(p.data.eventType).replace("compass.notice.", ""));
const stored = () => db.tables.notifications ?? [];
const sweep = async () => { _clearMapTravelersCache(); invalidateFlagsCache(); await runCompassNoticeSweep(db as any); };
const save = async (body: object, user = ME) => assert.equal((await saveCompassPreferences(db as any, user, compassPreferencesPatchSchema.parse(body))).error, null);
const notices = (on: Partial<Record<NoticeKind, boolean>>) => save({ notification_preferences: on });
const only = (kind: NoticeKind) => notices(Object.fromEntries(NOTICE_KINDS.map((k) => [k, k === kind])));
/** Everything told so far moves back in time. */
const later = (ms: number) => { for (const n of stored()) n.created_at = new Date(Date.parse(n.created_at) - ms).toISOString(); };
/** What a person hears over a week, one pass every 13 hours. */
const week = async () => { for (let pass = 0; pass < 8; pass++) { await sweep(); later(13 * HOUR); } return [...new Set(kindsPushed())].sort(); };
const flag = (name: string) => db.tables.feature_flags!.find((f) => f.flag === name)!;
const mine = (table: string) => db.tables[table]!.find((r) => r.user_id === ME)!;

const OPENS: Record<NoticeKind, RegExp> = {
  new_recommendation: /^\/\(tabs\)\/discovery\?compassPlaceId=0{8}-/, nearby_traveler: /^\/map\?entry=compass$/, trending_city: /^\/trending\?destination=Lisbon$/,
  buddy_available: new RegExp(`^/\\(rent-a-buddy\\)/buddy/${LISTING}$`), event_match: new RegExp(`^/event/${EVENT}$`),
};

describe("each switch and its own notice", () => {
  for (const kind of NOTICE_KINDS) {
    it(`${kind}: on, off and on again`, async () => {
      await only(kind);
      await sweep(); await sweep();
      assert.deepEqual(kindsPushed(), [kind], "on: exactly one");
      assert.equal(stored().length, 1);
      assert.match(pushed[0]!.data.actionUrl, OPENS[kind]);
      assert.doesNotMatch(JSON.stringify(pushed), /Secret|38\.7|-9\.1/, "names nobody, no event title, no position");

      db = world(); pushed = [];
      await notices({ [kind]: false });
      assert.deepEqual(await week(), NOTICE_KINDS.filter((k) => k !== kind).sort(), "off: only the others");
      assert.equal(stored().some((n) => n.event_type === noticeEventType(kind)), false, "and none in the list");
      pushed = [];
      await only(kind); await sweep();
      assert.deepEqual(kindsPushed(), [kind], "on again");
    });

    it(`${kind}: switched off between storing and sending`, async () => {
      const make = () => new NotificationService(db as any).create({ userId: ME, eventType: noticeEventType(kind), params: { city: "Lisbon", id: "x", name: "x", interest: "x", count: "2" } });
      const row = await make();
      assert.ok(row);
      await notices({ [kind]: false });
      await new NotificationRouter(db as any).route(row);
      assert.deepEqual(pushed, []);
      assert.equal(await gateRefusesNow(db as any, ME, { user_id: ME, category: "compass", event_type: row.eventType }, { data: { eventType: row.eventType } }) !== null, true, "nor by a retry");
      assert.equal(await make(), null, "nor stored again");
      await notices({ [kind]: true });
      db.unreadable.add("compass_user_preferences");
      await new NotificationRouter(db as any).route(row);
      assert.deepEqual(pushed, [], "nor while the choice cannot be read");
      await assert.rejects(gateRefusesNow(db as any, ME, { user_id: ME, category: "compass", event_type: row.eventType }, { data: { eventType: row.eventType } }), /could not read/);
      db.unreadable.clear();
      await new NotificationRouter(db as any).route(row);
      assert.deepEqual(kindsPushed(), [kind]);
    });
  }
});

describe("the older notices of these kinds", () => {
  const OLD = [["compass.recommendation", "new_recommendation", "compass"], ["location.nearby_traveler", "nearby_traveler", "location"]] as const;
  for (const [eventType, kind, category] of OLD) {
    it(`${eventType} needs no flag and obeys ${kind}`, async () => {
      flag(COMPASS_NOTICES_FLAG).enabled = false;
      const make = (sourceId: string) => new NotificationService(db as any).create({ userId: ME, eventType, params: { recommendation: "Go", tripId: "t" }, sourceType: "s", sourceId });
      await notices(Object.fromEntries(NOTICE_KINDS.filter((k) => k !== kind).map((k) => [k, false])));
      assert.ok(await make("1"), "the other switches do not matter");
      await notices({ [kind]: false });
      assert.equal(await make("2"), null);
      assert.equal(stored().length, 1);

      // A digest of yesterday does not tell it after all.
      later(DAY);
      const sums = () => stored().filter((n) => n.source_type === "digest").length;
      if (category === "compass") {
        await new NotificationDigestService(db as any).sendDailyDigest(ME);
        assert.equal(sums(), 0);
        await notices({ [kind]: true });
        await new NotificationDigestService(db as any).sendDailyDigest(ME);
        assert.equal(sums(), 1);
      }
    });
  }

  it("a notice of another kind is not asked about", async () => {
    await notices(Object.fromEntries(NOTICE_KINDS.map((k) => [k, false])));
    db.unreadable.add("compass_user_preferences");
    assert.ok(await new NotificationService(db as any).create({ userId: ME, eventType: "trip.reminder", title: "T", body: "B", category: "trips" }));
  });
});

/** The untouched world does speak; without this a silence below would prove nothing. */
const speaks = async (kind?: NoticeKind) => {
  if (kind) await only(kind);
  await sweep();
  assert.equal(pushed.length, 1);
  db = world(); pushed = [];
  if (kind) await only(kind);
};

describe("nobody is told", () => {
  beforeEach(() => speaks());
  const silent = async (why: string) => { assert.deepEqual(await week(), [], why); assert.deepEqual(stored(), [], why); };

  it("while the flag is absent, off or unreadable", async () => {
    flag(COMPASS_NOTICES_FLAG).enabled = false; await silent("off");
    db.tables.feature_flags = db.tables.feature_flags!.filter((f) => f.flag !== COMPASS_NOTICES_FLAG); await silent("absent");
    assert.deepEqual(await tellOnePerson(db as any, ME), { sent: null, why: "switched_off" }, "nor by a caller that did not ask the flag");
    db = world(); db.unreadable.add("feature_flags"); await silent("unreadable");
  });

  for (const table of ["compass_user_preferences", "compass_settings", "notification_preferences", "notification_category_preferences", "notifications", "user_location_state", "blocks", "user_mutes", "notification_devices"]) {
    it(`while ${table} cannot be read`, async () => { db.unreadable.add(table); await silent(table); });
  }

  const offs: [string, () => void][] = [
    ["Compass is off", () => { mine("compass_user_preferences").compass_enabled = false; }],
    ["smart notifications are off", () => { db.tables.compass_settings = [{ user_id: ME, allow_smart_notifications: false }]; }],
    ["push is off", () => { mine("notification_preferences").push_enabled = false; }],
    ["the Compass category is off", () => { db.tables.notification_category_preferences = [{ user_id: ME, category: "compass", in_app_enabled: true, push_enabled: false }]; }],
    ["it is their quiet time", () => { Object.assign(mine("notification_preferences"), { quiet_hours_enabled: true, quiet_start: "11:00", quiet_end: "14:00" }); }],
    ["it is night where they are", () => { mine("notification_preferences").timezone = zoneAtHour(3); }],
    ["the account is not active", () => { db.tables.profiles!.find((p) => p.id === ME)!.account_status = "deactivated"; }],
    ["a Safe Return runs", () => { db.tables.safe_return_sessions = [{ id: id(9), user_id: ME, status: "active" }]; }],
  ];
  for (const [when, make] of offs) it(`when ${when}`, async () => { make(); await silent(when); });

  it("quiet hours count in the person's own zone", async () => {
    Object.assign(mine("notification_preferences"), { quiet_hours_enabled: true, quiet_start: "22:00", quiet_end: "08:00" });
    await sweep();
    assert.equal(pushed.length, 1, "noon is not quiet");
  });
});

describe("the limits", () => {
  it("two a day, four hours apart, one of a kind", async () => {
    await sweep(); await sweep();
    assert.equal(pushed.length, 1);
    later(3 * HOUR); await sweep();
    assert.equal(pushed.length, 1, "too soon");
    later(2 * HOUR); await sweep();
    assert.equal(pushed.length, 2);
    later(5 * HOUR); await sweep(); later(5 * HOUR); await sweep();
    assert.equal(pushed.length, 2, "two in 24 hours");
    assert.equal(new Set(kindsPushed()).size, 2);
  });

  it("the same item never comes twice", async () => {
    await only("event_match");
    await sweep(); later(2 * DAY); await sweep(); later(30 * DAY); await sweep();
    assert.equal(pushed.length, 1);
  });

  it("two processes that meet at one person tell them once", async () => {
    const both = await Promise.all([tellOnePerson(db as any, ME), tellOnePerson(db as any, ME)]);
    assert.equal(both.filter((o) => o.sent).length, 1);
    assert.equal(pushed.length, 1);
    assert.equal(stored().length, 1);
  });
});

describe("travelers nearby", () => {
  beforeEach(() => only("nearby_traveler"));
  const heard = async () => { await sweep(); return pushed[0]?.body as string | undefined; };

  it("counts those who share an interest, by number only", async () => {
    assert.equal(await heard(), "3 travelers around Lisbon are into food too. See the map.");
  });

  const leavesOut: [string, () => unknown][] = [
    ["whom I blocked", () => { db.tables.blocks = [{ id: "1", blocker_id: ME, blocked_id: ANA }]; }],
    ["who blocked me", () => { db.tables.blocks = [{ id: "1", blocker_id: ANA, blocked_id: ME }]; }],
    ["whom I muted", () => { db.tables.user_mutes = [{ muter_id: ME, muted_id: ANA }]; }],
    ["who paused sharing", () => { db.tables.location_preferences = [{ user_id: ANA, location_mode: "nearby", sharing_paused: true }]; }],
    ["who is not shown in Nearby", () => save({ visibility_sub_controls: { show_in_nearby: false } }, ANA)],
    ["who chose private", () => { db.tables.compass_user_preferences!.push({ user_id: ANA, location_privacy_mode: "private" }); }],
    ["with a private account", () => { db.tables.profiles!.find((p) => p.id === ANA)!.is_private = true; }],
    ["not verified, for somebody who wants verified people only", async () => { await save({ verified_users_only: true }); db.tables.profiles!.find((p) => p.id === ANA)!.verified = false; }],
  ];
  for (const [who, make] of leavesOut) it(`leaves out one ${who}`, async () => {
    await make();
    assert.equal(await heard(), "2 travelers around Lisbon are into food too. See the map.");
  });

  it("says nothing about a single person", async () => {
    db.tables.blocks = [ANA, BEN].map((one, i) => ({ id: String(i), blocker_id: one, blocked_id: ME }));
    assert.equal(await heard(), undefined);
  });
});

describe("a buddy", () => {
  beforeEach(() => speaks("buddy_available"));
  const listing = () => db.tables.rent_buddy_profiles![0]!;
  const nones: [string, () => unknown][] = [
    ["Rent a Buddy is off", () => { flag("rent_buddy_enabled").enabled = false; }],
    ["the buddy does not want to be found", () => save({ rent_buddy_discoverable: false }, GUIDE)],
    ["the listing is not approved", () => { listing().admin_status = "pending"; }],
    ["the listing is held", () => { listing().risk_hold = true; }],
    ["an administrator closed the buddy", () => { db.tables.rent_buddy_user_limits = [{ user_id: GUIDE, rent_buddy_disabled: true, buddy_disabled: false }]; }],
    ["whether the buddy is closed cannot be read", () => { db.unreadable.add("rent_buddy_user_limits"); }],
    ["there is no free day this week", () => { db.tables.rent_buddy_availability![0]!.date = at(20 * DAY).slice(0, 10); }],
    ["the buddy is suspended", () => { db.tables.profiles!.find((p) => p.id === GUIDE)!.user_account_states = [{ state: "suspended", expires_at: null }]; }],
    ["I want no buddy suggestions", () => { db.tables.compass_settings = [{ user_id: ME, show_buddy_recommendations: false }]; }],
    ["I want public meetups only", () => save({ public_meetups_only: true })],
    ["we blocked each other", () => { db.tables.blocks = [{ id: "1", blocker_id: GUIDE, blocked_id: ME }]; }],
  ];
  for (const [when, make] of nones) it(`none when ${when}`, async () => { await make(); await sweep(); assert.deepEqual(pushed, []); });
});

describe("an event", () => {
  beforeEach(() => speaks("event_match"));
  const event = () => db.tables.events![0]!;
  const nones: [string, () => unknown][] = [
    ["it is not public", () => { event().visibility = "invite_only"; }],
    ["its host does not want it recommended", () => save({ visibility_sub_controls: { recommend_events: false } }, HOST)],
    ["I answered it already", () => { db.tables.event_rsvps = [{ event_id: EVENT, user_id: ME, status: "going" }]; }],
    ["it is in another city", () => { event().city = "Porto"; }],
    ["it is about something else", () => { event().category = "sports"; }],
    ["it is only for verified people and I am not", () => { event().verified_only = true; db.tables.profiles!.find((p) => p.id === ME)!.verified = false; }],
    ["the host blocked me", () => { db.tables.blocks = [{ id: "1", blocker_id: HOST, blocked_id: ME }]; }],
  ];
  for (const [when, make] of nones) it(`none when ${when}`, async () => { await make(); await sweep(); assert.deepEqual(pushed, []); });
});

describe("what a person hid, muted or avoids", () => {
  it("is not suggested by any of the five", async () => {
    await save({ hidden_categories: ["Food"] });
    assert.deepEqual(await week(), []);
    db = world(); await save({ muted_hashtags: ["#food"] });
    assert.deepEqual(await week(), []);
  });

  it("no alcohol and no clubs stop nightlife; a budget style stops that style", async () => {
    const nightlife = () => { db.tables.events![0]!.category = "nightlife"; mine("compass_user_preferences").interests = ["nightlife"]; };
    await only("event_match"); nightlife();
    await save({ avoid_styles: ["clubs"] }); await sweep();
    assert.deepEqual(pushed, []);
    await save({ avoid_styles: [], exclude_budget_styles: ["luxury"] }); db.tables.events![0]!.tags = ["luxury"]; await sweep();
    assert.deepEqual(pushed, []);
    await save({ exclude_budget_styles: ["budget"] }); await sweep();
    assert.equal(pushed.length, 1);
  });

  it("the engine reads the two lists apart", async () => {
    const outcome = async (category: string, data: Row = {}, type: "discovery" | "booking_update" = "discovery") =>
      (await evaluateNotification(db as any, ME, { type, title: "T", body: "B", category, data })).outcome;
    await save({ avoid_styles: ["alcohol"], exclude_budget_styles: ["luxury"], hidden_categories: ["beach"] });
    assert.equal(await outcome("nightlife"), "suppressed_ignored_category");
    assert.equal(await outcome("food", { budgetStyle: "luxury" }), "suppressed_ignored_category");
    assert.equal(await outcome("beach"), "suppressed_category_muted");
    assert.equal(await outcome("beach", {}, "booking_update"), "sent", "a hidden interest costs nobody a booking notice");
    assert.equal(await outcome("luxury", {}, "booking_update"), "sent", "a budget style is not a category");
  });
});

describe("a round of everybody", () => {
  it("takes clearly less than half a day, however many phones there are, and asks nobody twice in it", async () => {
    db.tables.compass_user_preferences = [];
    for (const phones of [20, 900, 9_000]) {
      const asked = new Map<string, number>(), from = db.from;
      db.tables.notification_devices = Array.from({ length: phones }, (_, n) => ({ user_id: id(100_000 + n), push_token: `t${n}` }));
      let most = 0;
      db.from = (table: string) => {
        const b = from(table);
        // The first thing that is read of a person is where they are asked.
        if (table !== "notification_devices") { const eq = b.eq; b.eq = (key: string, value: string) => { if (key === "user_id" && !seen.has(value)) { seen.add(value); asked.set(value, (asked.get(value) ?? 0) + 1); } return eq(key, value); }; }
        return b;
      };
      let seen = new Set<string>();
      // Half an hour between passes: 24 are twelve hours; 18 are nine.
      for (let pass = 0; pass < 18; pass++) { seen = new Set(); await sweep(); most = Math.max(most, seen.size); }
      db.from = from;
      assert.equal(asked.size, phones, `${phones} phones`);
      assert.ok(most <= Math.max(300, Math.ceil(phones / 16) + 300), `${phones} phones: ${most} in one pass`);
    }
  });
});
