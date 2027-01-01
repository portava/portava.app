/**
 * The personal design of a stamp names the neighborhood. Whoever may not open
 * the passport sees the public stamp without it: in the list of new stamps, in
 * the lists of a town and a country, on the stamp's page and in the showcase.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Row, type Routes } from "./helpers/readersWorld.js";

const ANNA = person(1), BEN = person(2), FRIEND = person(3), HANNA = person(4);
const DESIGN = { light: "day", activity: "camera", district: "Grünerløkka" };

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["stamps", "stampShowcase"]); });
after(() => routes.close());

/** A public stamp with a design, earned in Oslo by a post from there. */
function stampOf(owner: string, n: number): string {
  const id = idOf("b", n), post = idOf("c", n), definition = idOf("d", n);
  const def = { id: definition, slug: "city_explorer", name: "City Explorer", rarity: "common", stamp_type: "location", category: "location", is_active: true };
  w.add("posts", { id: post, user_id: owner, location_privacy_mode: "city" });
  w.add("passport_postcards", { user_id: owner, post_id: post, stamp_eligible: true, stamp_revoked: false });
  w.add("user_stamps", {
    id, user_id: owner, stamp_definition_id: definition, stamp_definitions: def, source_type: "posts", source_id: post, city: "Oslo", country: "Norway",
    earned_at: at(-n), created_at: at(-n), title_override: null, visibility: "public", is_revoked: false, display_on_passport: true, catalog_id: null,
  });
  w.add("passport_stamp_styles", { user_stamp_id: id, style: DESIGN, revision: 1 });
  w.add("user_stamp_showcase", { user_id: owner, user_stamp_id: id, rank: 0 });
  return id;
}

function world(): { anna: string } {
  w = readersWorld({ anna: ANNA, ben: BEN, friend: FRIEND, hanna: HANNA }, ["stamp_system_v2_enabled", "stamp_showcase_enabled"]);
  for (const table of ["profile_privacy_settings", "passport_visibility_preferences", "user_account_states", "blocks", "user_follows", "stamp_catalog"]) w.tables[table] ??= [];
  w.friends(ANNA, FRIEND);
  return { anna: stampOf(ANNA, 1) };
}
const setting = (user_id: string, row: Row) => w.add("profile_privacy_settings", { user_id, profile_visibility: "public", ...row });

const LISTS = ["stamps/recent", "stamps/city/Oslo", "stamps/country/Norway"];
/** For each list: the owners whose stamp is in it, with "+" when the design is too. */
async function lists(who: string): Promise<string[]> {
  const out: string[] = [];
  for (const path of LISTS) {
    const answer = await routes.call(who, `/api/${path}`);
    assert.equal(answer.status, 200, answer.text);
    const named = (answer.body.stamps as Row[]).map((s) => {
      assert.equal(s.city, "Oslo");
      assert.equal(JSON.stringify(s).includes(DESIGN.district), Boolean(s.personalStyle));
      return (s.userId === ANNA ? "anna" : "hanna") + (s.personalStyle ? "+" : "");
    });
    out.push(named.sort().join(" "));
  }
  return [...new Set(out)];
}

const CLOSED = Object.entries<() => void>({
  "a passport for followers": () => { w.profile(ANNA).passport_visibility = "followers_only"; },
  "a passport for friends": () => { w.profile(ANNA).passport_visibility = "friends_only"; },
  "a profile for followers": () => setting(ANNA, { profile_visibility: "followers_only" }),
  "a private profile": () => setting(ANNA, { profile_visibility: "private" }),
});

describe("the personal design of a stamp", () => {
  it("is in the lists while the passport is open to all", async () => {
    world();
    assert.deepEqual(await lists("ben"), ["anna+"]);
  });

  for (const [name, close] of CLOSED) {
    it(`is not in the lists for a stranger with ${name}; the stamp itself stays`, async () => {
      world(); close();
      assert.deepEqual(await lists("ben"), ["anna"]);
      assert.deepEqual(await lists("anna"), ["anna+"], "the owner sees their own");
    });

    it(`is decided for each owner in a mixed list with ${name}`, async () => {
      world(); stampOf(HANNA, 2); close();
      assert.deepEqual(await lists("ben"), ["anna hanna+"]);
    });
  }

  /** Only the question of this rule fails. What the lists and the showcase ask themselves is answered. */
  function failing(table: string, columns: string): void {
    const from = w.client.from.bind(w.client);
    (w.client as any).from = (name: string) => {
      const q: any = from(name);
      if (name !== table) return q;
      const select = q.select.bind(q);
      q.select = (asked: string, ...rest: unknown[]) => asked === columns
        ? { in: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) } : select(asked, ...rest);
      return q;
    };
  }

  it("is withheld when the settings of several owners cannot be read", async () => {
    world(); stampOf(HANNA, 2);
    failing("profile_privacy_settings", "user_id, show_stamps, profile_visibility");
    assert.deepEqual(await lists("ben"), ["anna hanna"]);
  });

  it("is in the showcase of an open passport, and withheld there when the owner cannot be read", async () => {
    const showcase = async () => (await routes.call("ben", "/api/users/anna/stamp-showcase")).body.items.map((s: Row) => [s.city, s.personalStyle?.district ?? null]);
    world();
    assert.deepEqual(await showcase(), [["Oslo", DESIGN.district]]);
    failing("profiles", "id, passport_visibility, is_private, account_status");
    assert.deepEqual(await showcase(), [["Oslo", null]]);
  });

  it("keeps a public stamp but withdraws its neighborhood as soon as the viewer unfollows", async () => {
    const { anna } = world();
    w.profile(ANNA).passport_visibility = "followers_only";
    const readAsBen = async (following: boolean) => {
      assert.deepEqual(await lists("ben"), [following ? "anna+" : "anna"]);
      const detail = await routes.call("ben", `/api/stamps/${anna}`);
      assert.equal(detail.status, following ? 200 : 404);
      assert.equal(detail.text.includes(DESIGN.district), following);
      assert.ok(!detail.text.includes('"styleVersion"'));
    };

    w.follow(BEN, ANNA);
    await readAsBen(true);
    w.tables.user_follows!.length = 0;
    await readAsBen(false);
    assert.deepEqual(await lists("anna"), ["anna+"]);
    w.follow(BEN, ANNA);
    await readAsBen(true);
  });

  it("a friend who may open the passport sees it, a stranger does not, on the stamp's page too", async () => {
    const { anna } = world();
    w.profile(ANNA).passport_visibility = "followers_only";
    assert.deepEqual(await lists("friend"), ["anna+"]);
    const page = async (who: string) => (await routes.call(who, `/api/stamps/${anna}`)).body;
    assert.equal((await page("friend")).stamp.personalStyle?.district, DESIGN.district);
    assert.ok(!JSON.stringify(await page("ben")).includes(DESIGN.district));
  });
});
