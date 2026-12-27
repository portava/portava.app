/**
 * The lists beside a passport tell no more than the passport: the tab of somebody's stamps, their showcase, who
 * admired a stamp, the feeds of new stamps and of a place, a stamp by its id, and whose circles somebody is in.
 *
 * The tab gave every stamp to everybody, also those marked "Only me", with town and time. The showcase asked neither
 * for a block nor whether stamps are shown at all. Nearly all of them forgot the account that is private.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Row, type Routes } from "./helpers/readersWorld.js";

const ANNA = person(1), BEN = person(2), FRIEND = person(3), HANNA = person(4);
const STAMP = idOf("b", 1), DEFINITION = idOf("b", 2);

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["profileTabs", "stamps", "stampShowcase", "stampAdmire"]); });
after(() => routes.close());

function world(): void {
  w = readersWorld({ anna: ANNA, ben: BEN, friend: FRIEND, hanna: HANNA }, ["stamp_system_v2_enabled", "stamp_showcase_enabled", "stamp_admire_enabled", "passport_stamps_enabled"]);
  w.friends(ANNA, FRIEND);
  ["public", "circle_only", "trip_crew", "private"].forEach((visibility, n) => w.add("passport_stamps", {
    id: idOf("c", n), user_id: ANNA, stamp_type: "destination", city: `Town of ${visibility}`, country: "Norway", awarded_at: at(-24 * (n + 1)), created_at: at(-24 * (n + 1)), visibility, source_type: "gps", verification_level: "gps",
  }));
  w.add("user_stamps", {
    id: STAMP, user_id: ANNA, visibility: "public", is_revoked: false, display_on_passport: true, city: "Oslo", country: "Norway", earned_at: at(-30), title_override: "Night market", catalog_id: null,
    source_type: "admin", source_id: null, stamp_definition_id: DEFINITION, stamp_definitions: { slug: "event_participant", name: "Event guest", rarity: "common", stamp_type: "event", category: "event" },
  });
  w.add("user_stamp_showcase", { user_id: ANNA, user_stamp_id: STAMP, rank: 0 });
  for (const table of ["stamp_admires", "profile_privacy_settings", "passport_visibility_preferences", "user_account_states"]) w.tables[table] ??= [];
}
const setting = (user_id: string, row: Row) => w.add("profile_privacy_settings", { user_id, profile_visibility: "public", ...row });

const towns = async (who: string | null) => (await routes.call(who, "/api/users/anna/stamps")).body.items.map((x: any) => x.city.replace("Town of ", ""));
/** The places that show the public stamp "Night market" to this reader. */
async function shownIn(who: string): Promise<string[]> {
  const out: string[] = [];
  for (const [name, path] of Object.entries({
    "its page": `stamps/${STAMP}`, "the showcase": "users/anna/stamp-showcase", "new stamps": "stamps/recent", "stamps of the person": `stamps/user/${ANNA}`, "stamps of the profile": "stamps/profile/anna",
  })) if ((await routes.call(who, `/api/${path}`)).text.includes("Night market")) out.push(name);
  if ((await routes.call(who, `/api/stamps/${STAMP}/admirers`)).status === 200) out.push("who admired it");
  return out;
}
const EVERYWHERE = ["its page", "the showcase", "new stamps", "stamps of the person", "stamps of the profile", "who admired it"];

describe("lists beside a passport", () => {
  it("the tab of stamps keeps the choice made for each stamp", async () => {
    world();
    assert.deepEqual(await towns("anna"), ["public", "circle_only", "trip_crew", "private"]);
    assert.deepEqual(await towns("friend"), ["public", "circle_only"]);
    assert.deepEqual(await towns("ben"), ["public"]);
    assert.deepEqual(await towns(null), ["public"]);
  });

  it("the tab of stamps is closed with the shelf", async () => {
    world();
    w.add("passport_visibility_preferences", { user_id: ANNA, stamps_visible: "private", memories_visible: "public" });
    assert.deepEqual(await towns("ben"), []);
    assert.equal((await towns("anna")).length, 4);
  });

  it("a page of the tab is full although stamps in between are left out", async () => {
    world();
    w.tables.passport_stamps!.find((s) => s.visibility === "private")!.awarded_at = at(-1);
    w.add("passport_stamps", { id: idOf("c", 9), user_id: ANNA, stamp_type: "destination", city: "Town of second", country: "Norway", awarded_at: at(-999), created_at: at(-999), visibility: "public" });
    const first = (await routes.call("ben", "/api/users/anna/stamps?limit=1")).body;
    assert.deepEqual(first.items.map((x: any) => x.city), ["Town of public"]);
    const second = (await routes.call("ben", `/api/users/anna/stamps?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).body;
    assert.deepEqual(second.items.map((x: any) => x.city), ["Town of second"]);
  });

  it("a public stamp is shown in every place (control)", async () => {
    world();
    assert.deepEqual(await shownIn("ben"), EVERYWHERE);
  });

  for (const [name, change] of Object.entries<() => void>({
    "after a block": () => w.block(ANNA, BEN),
    "with \"Show stamps\" off": () => setting(ANNA, { show_stamps: false }),
    "of a private account": () => { w.profile(ANNA).is_private = true; },
    "of a private passport": () => { w.profile(ANNA).passport_visibility = "private"; },
    "of a banned account": () => { const ban = { user_id: ANNA, state: "banned", expires_at: null }; w.add("user_account_states", ban); w.profile(ANNA).user_account_states = [ban]; },
  })) {
    it(`and in none ${name}`, async () => {
      world(); change();
      assert.deepEqual(await shownIn("ben"), []);
      assert.deepEqual(await towns("ben"), []);
    });
  }

  it("a friend still opens the stamps of a private account", async () => {
    world(); w.profile(ANNA).is_private = true;
    assert.deepEqual(await shownIn("friend"), EVERYWHERE.filter((place) => place !== "new stamps"));
  });

  it("the tab of circles names nobody whose own page keeps their friends to themselves", async () => {
    const circles = async (who: string | null) => (await routes.call(who, "/api/users/anna/circles")).body.items.map((x: any) => x.ownerHandle);
    const given = (change: () => void) => { world(); change(); w.add("circle_memberships", { user_id: HANNA, other_id: ANNA, created_at: at(-50), owner: w.profile(HANNA) }); };
    given(() => {});
    assert.deepEqual(await circles("ben"), ["hanna"], "control");
    for (const change of [
      () => { w.profile(HANNA).is_private = true; },
      () => setting(HANNA, { show_friends: false }),
      () => setting(HANNA, { profile_visibility: "private" }),
      () => { w.profile(HANNA).user_account_states = [{ state: "banned", expires_at: null }]; },
    ]) {
      given(change);
      assert.deepEqual(await circles("ben"), []);
      assert.deepEqual(await circles(null), []);
      assert.deepEqual(await circles("anna"), ["hanna"], "who is in a circle still sees it on their own page");
    }
  });
});
