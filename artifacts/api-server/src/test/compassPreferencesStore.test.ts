/** Saving the Compass Preferences page, and reading it back: what is stored, not what the call answered. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { changeStoredList, describePreferences, saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import {
  CLOSED_CHOICES, DEFAULT_CHOICES, compassPreferencesPatchSchema, parseCompassChoices, readCompassChoices, readManyCompassChoices, whoAllows,
} from "../lib/compassChoices.js";
import { makeChoicesDb } from "./helpers/choicesDb.js";

const ME = "00000000-0000-0000-0000-0000000000c1", OTHER = "00000000-0000-0000-0000-0000000000c2";
const row = (more: object = {}) => ({
  user_id: ME, exclude_budget_styles: [], hidden_categories: [], muted_hashtags: [], muted_topics: [], travel_styles: [],
  preferred_languages: [], notification_preferences: {}, visibility_sub_controls: {}, safety_preference: "standard",
  location_privacy_mode: "city_only", delayed_post_default: false, rent_buddy_discoverable: true, min_trust_level: null, public_meetups_only: false, ...more,
});
const world = (more: object = {}) => makeChoicesDb({ compass_user_preferences: [row(more)] });
const patch = (body: object) => compassPreferencesPatchSchema.parse(body);
const save = (db: any, body: object) => saveCompassPreferences(db, ME, patch(body));
const stored = (db: any) => db.tables.compass_user_preferences[0];

describe("two phones at once", () => {
  it("a switch that another phone saves in between stays", async () => {
    for (const column of ["visibility_sub_controls", "notification_preferences"] as const) {
      const [mine, theirs] = column === "visibility_sub_controls" ? ["show_in_nearby", "recommend_crew"] : ["event_match", "trending_city"];
      const db = world();
      let once = true;
      db.beforeUpdate = (table) => { if (once && table === "compass_user_preferences") { once = false; stored(db)[column] = { [theirs]: false }; } };
      assert.equal((await save(db, { [column]: { [mine]: false } })).error, null);
      assert.deepEqual(stored(db)[column], { [theirs]: false, [mine]: false });
    }
  });

  it("two first saves both arrive", async () => {
    const db = makeChoicesDb();
    let once = true;
    db.beforeUpdate = (table) => { if (once && table === "compass_user_preferences") { once = false; db.tables.compass_user_preferences = [row({ visibility_sub_controls: { recommend_events: false } })]; } };
    assert.equal((await save(db, { visibility_sub_controls: { show_in_nearby: false } })).error, null);
    assert.deepEqual(stored(db).visibility_sub_controls, { recommend_events: false, show_in_nearby: false });
  });

  it("one entry of a list changes, whatever was put in meanwhile", async () => {
    const db = world({ hidden_categories: ["food"] });
    let once = true;
    db.beforeUpdate = () => { if (once) { once = false; stored(db).hidden_categories = ["food", "beach"]; } };
    await save(db, { list_changes: { hidden_categories: { add: ["#Night Life"], remove: ["food"] } } });
    assert.deepEqual(stored(db).hidden_categories, ["beach", "night_life"]);
  });

  it("says so when it could not be saved", async () => {
    const db = world();
    let n = 0;
    db.beforeUpdate = () => { stored(db).visibility_sub_controls = { recommend_crew: n++ % 2 === 0 }; };
    assert.ok((await save(db, { visibility_sub_controls: { show_in_nearby: false } })).error);
    const blind = world(); blind.unreadable.add("compass_user_preferences");
    assert.ok((await save(blind, { visibility_sub_controls: { show_in_nearby: false } })).error);
    assert.deepEqual(stored(blind).visibility_sub_controls, {});
  });
});

describe("lists that share one column stay apart", () => {
  it("budget styles never wipe 'no alcohol', and the other way round", async () => {
    const db = world({ exclude_budget_styles: ["alcohol", "luxury"] });
    await save(db, { exclude_budget_styles: ["budget", "any"] });
    assert.deepEqual(stored(db).exclude_budget_styles, ["alcohol", "budget"]);
    await save(db, { avoid_styles: ["clubs"] });
    assert.deepEqual(stored(db).exclude_budget_styles, ["budget", "clubs"]);
    await save(db, { list_changes: { exclude_budget_styles: { remove: ["budget"] }, avoid_styles: { add: ["alcohol"] } } });
    assert.deepEqual(stored(db).exclude_budget_styles, ["clubs", "alcohol"]);
    const shown = parseCompassChoices(stored(db));
    assert.deepEqual([shown.excludedBudgets, shown.avoid], [[], ["alcohol", "clubs"]]);
  });

  it("a topic that was muted into the old second list is shown and can be unmuted; quiet hours stay", async () => {
    const db = world({ muted_hashtags: ["surf"], muted_topics: ["quiet_start:22:00", "Party"] });
    assert.deepEqual(parseCompassChoices(stored(db)).mutedTopics, ["surf", "party"]);
    await save(db, { list_changes: { muted_hashtags: { remove: ["party"] } } });
    assert.deepEqual([stored(db).muted_hashtags, stored(db).muted_topics], [["surf"], ["quiet_start:22:00"]]);
    const kept = world({ muted_hashtags: ["surf"], muted_topics: ["party"] });
    await save(kept, { list_changes: { muted_hashtags: { add: ["food"] } } });
    assert.deepEqual(parseCompassChoices(stored(kept)).mutedTopics, ["surf", "food", "party"]);
    await save(kept, { muted_hashtags: ["surf"] });
    assert.deepEqual(parseCompassChoices(stored(kept)).mutedTopics, ["surf"]);
  });

  it("an entry saved in another spelling is found", async () => {
    const db = world({ hidden_categories: ["Night Life"] });
    await changeStoredList(db as any, ME, "hidden_categories", { remove: ["night_life"] });
    assert.deepEqual(stored(db).hidden_categories, []);
  });
});

describe("one truth", () => {
  it("location: the page writes what the map reads, and shows it", async () => {
    const db = world();
    const shown = async () => ((await describePreferences(db as any, ME, stored(db))) as any).location_privacy_mode;
    const real = () => db.tables.location_preferences?.[0];
    assert.equal(await shown(), "city_only");
    await save(db, { location_privacy_mode: "private" });
    assert.deepEqual([real()?.sharing_paused, await shown()], [true, "private"]);
    await save(db, { location_privacy_mode: "full_sharing" });
    assert.deepEqual([real()?.sharing_paused, real()?.location_mode, await shown()], [false, "nearby", "full_sharing"]);
    await save(db, { location_privacy_mode: "city_only" });
    assert.deepEqual([real()?.location_mode, await shown()], ["city_only", "city_only"]);
  });

  it("location: 'Trusted circle' is not shown as Full sharing, and who chooses Full sharing gets it", async () => {
    // What the page calls Full sharing, by the mode in the location settings. In Trusted circle people nearby see nothing.
    for (const [mode, expected] of [["trusted_circle_live", "city_only"], ["live_during_activity", "full_sharing"], ["nearby", "full_sharing"], ["city_only", "city_only"], ["off", "private"]] as const) {
      const db = world(), real = { user_id: ME, location_mode: mode as string, sharing_paused: false, pulse_visibility: "everyone", discovery_visibility: "everyone" };
      db.tables.location_preferences = [real];
      const shown = async () => ((await describePreferences(db as any, ME, stored(db))) as any).location_privacy_mode;
      assert.equal(await shown(), expected, mode);
      await save(db, { location_privacy_mode: "full_sharing" });
      assert.deepEqual([db.tables.location_preferences[0]!.location_mode, await shown()], [mode === "live_during_activity" ? mode : "nearby", "full_sharing"], mode);
    }
  });

  it("location: a wider choice for Discovery is not in force in 'Trusted circle'; one for posts is", async () => {
    for (const [column, expected] of [["discovery_visibility", "city_only"], ["pulse_visibility", "full_sharing"]] as const) {
      const db = world();
      db.tables.location_preferences = [{ user_id: ME, location_mode: "trusted_circle_live", sharing_paused: false, pulse_visibility: "everyone", discovery_visibility: "everyone", [column]: "neighborhood" }];
      assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, expected, column);
      // Marked or not: who chooses Full sharing is seen nearby from now on.
      await save(db, { location_privacy_mode: "full_sharing" });
      assert.equal(db.tables.location_preferences[0]!.location_mode, "nearby", column);
    }
  });

  it("location: 'City only' takes back what was opened wider for the map or posts, and keeps what is stricter", async () => {
    const db = world(); db.tables.location_preferences = [{ user_id: ME, location_mode: "city_only", sharing_paused: false, pulse_visibility: "venue_tagged", discovery_visibility: "no_location" }];
    assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, "full_sharing");
    await save(db, { location_privacy_mode: "city_only" });
    const real = db.tables.location_preferences[0]!;
    assert.deepEqual([real.pulse_visibility, real.discovery_visibility], ["city_only", "no_location"]);
    assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, "city_only");
  });

  it("location: Exact hidden shows an area in Discovery and hides the place entirely on Pulse", async () => {
    for (const column of ["pulse_visibility", "discovery_visibility"]) {
      const db = world(); db.tables.location_preferences = [{ user_id: ME, location_mode: "city_only", sharing_paused: false, pulse_visibility: "everyone", discovery_visibility: "everyone", [column]: "exact_hidden" }];
      const pulse = column === "pulse_visibility";
      assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, pulse ? "city_only" : "full_sharing", column);
      await save(db, { location_privacy_mode: "city_only" });
      assert.equal(db.tables.location_preferences[0]![column], pulse ? "exact_hidden" : "everyone");
      assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, "city_only", column);
    }
  });

  it("a concurrent pause or Off stops an older Compass save from resuming sharing", async () => {
    for (const choice of ["city_only", "full_sharing"]) {
      for (const stop of [{ sharing_paused: true }, { location_mode: "off" }]) {
        const db = world({ location_privacy_mode: "private" });
        const settings = { user_id: ME, location_mode: "nearby", sharing_paused: false, pulse_visibility: "venue_tagged", discovery_visibility: "neighborhood" };
        const expected = { ...settings, ...stop };
        db.tables.location_preferences = [settings];
        let writes = 0;
        db.beforeUpdate = (table) => {
          if (table === "location_preferences" && ++writes === 2) Object.assign(settings, stop);
        };
        assert.ok((await save(db, { location_privacy_mode: choice })).error);
        assert.deepEqual(settings, expected);
        assert.equal(stored(db).location_privacy_mode, "private");
      }
    }
  });

  it("a newer hide on another device survives a simultaneous City only save", async () => {
    const db = world();
    const settings = { user_id: ME, location_mode: "nearby", sharing_paused: false, pulse_visibility: "venue_tagged", discovery_visibility: "neighborhood" };
    db.tables.location_preferences = [settings];
    let writes = 0;
    db.beforeUpdate = (table) => {
      if (table === "location_preferences" && ++writes === 2) settings.pulse_visibility = settings.discovery_visibility = "nobody";
    };
    assert.equal((await save(db, { location_privacy_mode: "city_only" })).error, null);
    assert.deepEqual([settings.location_mode, settings.pulse_visibility, settings.discovery_visibility], ["city_only", "nobody", "nobody"]);
  });

  it("location: an old 'private' wins, an old 'full sharing' opens nothing, unread is no answer", async () => {
    for (const [mode, expected] of [["private", "private"], ["full_sharing", "city_only"]]) {
      const db = world({ location_privacy_mode: mode });
      assert.equal((await describePreferences(db as any, ME, stored(db)) as any).location_privacy_mode, expected);
    }
    const db = world(); db.unreadable.add("location_preferences");
    assert.equal(await describePreferences(db as any, ME, stored(db)), null);
  });

  it("travel styles: added ones stay off the public profile, removed ones leave it", async () => {
    const db = world(); db.tables.profiles = [{ id: ME, travel_styles: ["solo", "slow"] }];
    const shown = async () => ((await describePreferences(db as any, ME, stored(db))) as any).travel_styles;
    await save(db, { list_changes: { travel_styles: { add: ["group"] } } });
    assert.deepEqual([db.tables.profiles[0]!.travel_styles, await shown()], [["solo", "slow"], ["solo", "slow", "group"]]);
    await save(db, { list_changes: { travel_styles: { remove: ["solo"] } } });
    assert.deepEqual(await shown(), ["slow", "group"]);
    await save(db, { travel_styles: ["group"] });
    assert.deepEqual([db.tables.profiles[0]!.travel_styles, await shown()], [[], ["group"]]);
  });
});

describe("the words of the old welcome card", () => {
  const shown = async (db: any) => ((await describePreferences(db, ME, stored(db))) as any).travel_styles;

  it("are shown as the chips of the page, and can be taken off there", async () => {
    const db = world({ travel_styles: ["groups", "family"] });
    assert.deepEqual(await shown(db), ["group", "family"]);
    await save(db, { list_changes: { travel_styles: { remove: ["group"] } } });
    assert.deepEqual(await shown(db), ["family"]);
    const both = world({ travel_styles: ["mixed"] });
    assert.deepEqual(await shown(both), ["solo", "group"]);
    await save(both, { list_changes: { travel_styles: { remove: ["solo"] } } });
    assert.deepEqual(await shown(both), ["group"]);
  });

  it("are stored as the page's words when an older app sends them", async () => {
    const db = world();
    await save(db, { travel_styles: ["mixed", "slow"] });
    assert.deepEqual(stored(db).travel_styles, ["solo", "group", "slow"]);
  });
});

describe("what is accepted and how it is read", () => {
  it("only known values", () => {
    for (const body of [
      { safety_preference: "relaxed" }, { location_privacy_mode: "hidden" }, { preferred_languages: ["xx"] }, { exclude_budget_styles: ["vip"] },
      { notification_preferences: { sms: true } }, { visibility_sub_controls: { all: true } }, { avoid_styles: ["fun"] }, { list_changes: { profile: {} } },
    ]) assert.equal(compassPreferencesPatchSchema.safeParse(body).success, false, JSON.stringify(body));
    assert.equal(patch({ safety_preference: "strict" }).safety_preference, "very_safe");
  });

  it("no row is the behaviour of before, a failed read is the private answer", async () => {
    const db = makeChoicesDb();
    assert.deepEqual(await readCompassChoices(db as any, ME), { ok: true, choices: DEFAULT_CHOICES });
    assert.deepEqual(parseCompassChoices(row()), DEFAULT_CHOICES); // a row that something else made is no choice either
    assert.equal(parseCompassChoices(row({ safety_preference: "strict" })).safety, "very_safe");
    db.unreadable.add("compass_user_preferences");
    assert.deepEqual(await readCompassChoices(db as any, ME), { ok: false });
    assert.equal(await readManyCompassChoices(db as any, [ME]), null);
    assert.deepEqual(await whoAllows(db as any, [ME], () => true), new Set());
    assert.ok(!CLOSED_CHOICES.buddyDiscoverable && !CLOSED_CHOICES.visibility.show_in_nearby && CLOSED_CHOICES.delayedPosting);
  });

  it("many people: those without a row count as before", async () => {
    const db = world({ visibility_sub_controls: { show_in_nearby: false } });
    assert.deepEqual(await whoAllows(db as any, [ME, OTHER], (c) => c.visibility.show_in_nearby), new Set([OTHER]));
  });
});
