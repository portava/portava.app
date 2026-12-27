/**
 * GET /locations/popular needs no account. So a town may stand there only when
 * enough people let everybody see that they have something to do with it: the
 * home of one person, a town that somebody hides, or the place of a post that
 * is not public must not show up in it.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/popularCitiesPrivacy.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getPopularCities, SEED_CITIES } from "../lib/popularCities.js";
import { PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;
const ENOUGH = PRIVACY_THRESHOLD_V1.minUniqueActors;
const TOWN = "Testhaven";
const NOW = new Date().toISOString();

/** A database that applies the filters it is sent. The town registry is absent, so the names come back as they are. */
function database(tables: Tables, broken: readonly string[] = []) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let columns = "";
    const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return query; };
    const answer = () => {
      if (table === "canonical_locations") return { data: null, error: { code: "42P01", message: 'relation "canonical_locations" does not exist' } };
      if (broken.includes(table)) return { data: null, error: { code: "57014", message: `${table} could not be read` } };
      // As PostgREST: only what was asked for, and the rows of an embed always as a list.
      const asked = columns.replace(/!\w+\([^)]*\)/g, "").split(",").map((c) => c.trim());
      return { data: rows.map((r) => Object.fromEntries(asked.map((c) => [c, r[c] ?? (c === "user_account_states" ? [] : null)]))), error: null };
    };
    const query: any = {
      select: (names: string) => { columns = names; return query; },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      neq: (c: string, v: unknown) => keep((r) => r[c] != null && r[c] !== v),
      is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      not: (c: string, how: string, v: unknown) => keep((r) => how === "in" ? r[c] != null && !String(v).includes(`"${r[c]}"`) : (r[c] ?? null) !== v),
      gt: (c: string, v: any) => keep((r) => r[c] > v),
      gte: (c: string, v: any) => keep((r) => r[c] >= v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      or: (text: string) => {
        const names = text.split(",").map((part) => { assert.match(part, /\.not\.is\.null$/); return part.replace(".not.is.null", ""); });
        return keep((r) => names.some((c) => r[c] != null));
      },
      contains: () => query,
      order: () => query,
      limit: (n: number) => { rows = rows.slice(0, n); return query; },
      then: (done: any, failed: any) => Promise.resolve(answer()).then(done, failed),
    };
    return query;
  };
  return { from } as any;
}

const person = (n: number, over: Row = {}): Row => ({
  id: `person-${n}`, account_status: "active", is_private: false, passport_visibility: "public",
  user_account_states: [], current_city: null, home_city: null, home_country: null, ...over,
});
const people = (count: number, over: Row = {}): Row[] => Array.from({ length: count }, (_, n) => person(n, over));
const post = (n: number, over: Row = {}): Row => ({
  id: `post-${n}`, author_id: `person-${n}`, location_city: TOWN, location_country: null, like_count: 0, comment_count: 0, created_at: NOW,
  location_privacy_mode: "city_only", visibility: "public", status: "active", post_status: "published", deleted_at: null, ...over,
});
const each = (count: number, row: (n: number, over: Row) => Row, over: Row = {}): Row[] => Array.from({ length: count }, (_, n) => row(n, over));

let bucket = 0; // an answer is kept for a while, for each region
async function popular(tables: Tables, broken?: readonly string[]) {
  return getPopularCities(database(tables, broken), { limit: 20, lat: -60 + bucket++ / 10, lng: -150 });
}
const listed = async (tables: Tables, broken?: readonly string[]) => (await popular(tables, broken)).some((place) => place.name === TOWN);

describe("a town needs enough people before everybody is told of it", () => {
  it("the home of one person is not told, nor where they are", async () => {
    assert.equal(await listed({ profiles: people(1, { home_city: TOWN }) }), false);
    assert.equal(await listed({ profiles: people(1, { current_city: TOWN }) }), false);
  });

  it("one person too few is too few, and enough are enough", async () => {
    assert.equal(await listed({ profiles: people(ENOUGH - 1, { current_city: TOWN }) }), false);
    assert.equal(await listed({ profiles: people(ENOUGH, { current_city: TOWN }) }), true);
  });

  it("many posts, trips and events of one person are still one person", async () => {
    const mine = { author_id: "person-0", owner_id: "person-0", host_id: "person-0" };
    const trip = () => ({ ...mine, destination_city: TOWN, visibility: "public", show_destination_city: true, created_at: NOW });
    const event = () => ({ ...mine, city: TOWN, visibility: "public", state: "open", created_at: NOW });
    assert.equal(await listed({ profiles: people(1, { home_city: TOWN, current_city: TOWN }), posts: each(40, post, mine), trips: each(40, trip), events: each(40, event) }), false);
  });

  it("people are counted over all kinds together", async () => {
    const half = Math.floor(ENOUGH / 2);
    const all = [...people(half), ...Array.from({ length: ENOUGH - half }, (_, n) => person(half + n, { current_city: TOWN }))];
    assert.equal(await listed({ profiles: all, posts: each(half, post) }), true);
    assert.equal(await listed({ profiles: all, posts: each(half - 1, post) }), false);
  });

  it("a place of the catalogue counts for its savers", async () => {
    const place = (saved_count: number) => ({ city: TOWN, saved_count, status: "active" });
    assert.equal(await listed({ discovery_places: [place(1), place(ENOUGH - 1)] }), false);
    assert.equal(await listed({ discovery_places: [place(ENOUGH)] }), true);
    assert.equal(await listed({ discovery_places: [{ ...place(ENOUGH), status: "hidden" }] }), false);
  });

  it("different towns in another alphabet are not one town", async () => {
    const towns = people(ENOUGH).map((one, n) => ({ ...one, current_city: `東京${"市".repeat(n)}` }));
    const names = (await popular({ profiles: towns })).map((place) => place.name);
    assert.deepEqual(names.filter((name) => name.startsWith("東京")), []);
    assert.ok((await popular({ profiles: people(ENOUGH, { current_city: "東京" }) })).some((place) => place.name === "東京"));
  });

  it("different words in signs or wide letters are not one town, and a town in wide letters is the town", async () => {
    const wide = (text: string) => text.replace(/[!-~]/g, (sign) => String.fromCharCode(sign.charCodeAt(0) + 0xfee0));
    for (const word of [(n: number) => "🌴".repeat(n + 1), (n: number) => "!".repeat(n + 1), (n: number) => wide(`Home${"x".repeat(n)}`), (n: number) => wide(`Home${"x".repeat(n)}`) + " 1"]) {
      const said = people(ENOUGH).map((one, n) => ({ ...one, current_city: word(n) })), words = new Set(said.map((one) => one.current_city));
      assert.deepEqual((await popular({ profiles: said })).filter((place) => words.has(place.name)), []);
    }
    const both = people(ENOUGH, { current_city: TOWN });
    both[ENOUGH - 1]!.current_city = wide(TOWN);
    assert.equal(await listed({ profiles: both }), true);
  });

  it("one person who writes the town in wide letters or with signs around it does not change how it is shown to everybody", async () => {
    const wide = (text: string) => text.replace(/[!-~]/g, (sign) => String.fromCharCode(sign.charCodeAt(0) + 0xfee0));
    const byName = async (profiles: Row[]) => (await popular({ profiles })).sort((a, b) => a.name.localeCompare(b.name)); // popular() asks from another place each time
    for (const town of ["Osaka", "Barcelona", "'s-Hertogenbosch"]) {
      const plain = await byName(people(ENOUGH + 1, { current_city: town }));
      assert.ok(plain.some((place) => place.name.startsWith(town)), town);
      for (const odd of [wide(town), `${town}!!!!`, `🌴 ${town} 🌴`]) for (const first of [true, false]) {
        const said = people(ENOUGH + 1, { current_city: town });
        said[first ? 0 : ENOUGH]!.current_city = odd;
        assert.deepEqual(await byName(said), plain, odd);
      }
    }
  });

  it("a country that is only signs is not told as the country of the town", async () => {
    const homes = people(ENOUGH, { home_city: TOWN });
    homes[0]!.home_country = "🌴🌴";
    const [town] = (await popular({ profiles: homes })).filter((place) => place.name === TOWN);
    assert.equal(town!.country, null);
  });
});

describe("only what a person lets everybody see is counted", () => {
  /** Enough people, one of whom is different. */
  const withOne = (town: Row, over: Row) => [...people(ENOUGH - 1, town), person(ENOUGH - 1, { ...town, ...over })];
  const closed: Record<string, Row> = {
    "a private account": { is_private: true },
    "a private passport": { passport_visibility: "private" },
    "an account for followers only": { passport_visibility: "followers_only" },
    "a deactivated account": { account_status: "deactivated" },
    "an account on its way out": { account_status: "pending_deletion" },
    "a banned account": { user_account_states: [{ state: "banned", expires_at: null }] },
    "a suspended account": { user_account_states: [{ state: "suspended", expires_at: "2999-01-01T00:00:00Z" }] },
  };
  for (const [who, over] of Object.entries(closed)) {
    it(`${who} does not count, with its town or with its posts`, async () => {
      assert.equal(await listed({ profiles: withOne({ current_city: TOWN }, over) }), false);
      assert.equal(await listed({ profiles: withOne({ home_city: TOWN }, over) }), false);
      assert.equal(await listed({ profiles: withOne({}, over), posts: each(ENOUGH, post) }), false);
    });
  }

  it("a suspension that is over does not matter any more", async () => {
    assert.equal(await listed({ profiles: withOne({ current_city: TOWN }, { user_account_states: [{ state: "suspended", expires_at: "2020-01-01T00:00:00Z" }] }) }), true);
  });

  it("a current town that is hidden does not count, and a home that is hidden with its country does not either", async () => {
    const last = `person-${ENOUGH - 1}`;
    const choice = (over: Row) => [{ user_id: last, profile_visibility: "public", show_current_city: true, show_home_country: true, ...over }];
    const here = people(ENOUGH, { current_city: TOWN }), home = people(ENOUGH, { home_city: TOWN });
    assert.equal(await listed({ profiles: here, profile_privacy_settings: choice({}) }), true);
    assert.equal(await listed({ profiles: here, profile_privacy_settings: choice({ show_current_city: false }) }), false);
    assert.equal(await listed({ profiles: home, profile_privacy_settings: choice({ show_current_city: false }) }), true);
    assert.equal(await listed({ profiles: home, profile_privacy_settings: choice({ show_home_country: false }) }), false);
    assert.equal(await listed({ profiles: here, profile_privacy_settings: choice({ profile_visibility: "private" }) }), false);
  });

  it("only public posts that are up count", async () => {
    const profiles = people(ENOUGH);
    assert.equal(await listed({ profiles, posts: each(ENOUGH, post) }), true);
    for (const over of [{ visibility: "private" }, { visibility: "followers_only" }, { visibility: "trip_only" }, { status: "hidden" }, { status: "deleted" },
      { deleted_at: NOW }, { post_status: "pending_location_exit" }, { location_privacy_mode: "hidden" }]) {
      assert.equal(await listed({ profiles, posts: [...each(ENOUGH - 1, post), post(ENOUGH - 1, over)] }), false, JSON.stringify(over));
    }
  });

  it("an event that is only a draft, or was cancelled or archived, does not count", async () => {
    const event = (n: number, over: Row) => ({ host_id: `person-${n}`, city: TOWN, visibility: "public", state: "open", created_at: NOW, ...over });
    const profiles = people(ENOUGH);
    assert.equal(await listed({ profiles, events: each(ENOUGH, event) }), true);
    for (const state of ["draft", "cancelled", "archived"]) {
      assert.equal(await listed({ profiles, events: [...each(ENOUGH - 1, event), event(ENOUGH - 1, { state })] }), false, state);
    }
  });
});

describe("what cannot be read never makes the list longer", () => {
  const tables: Tables = { profiles: people(ENOUGH, { current_city: TOWN }), posts: each(ENOUGH, post) };
  const seeds = new Set(SEED_CITIES.map((city) => city.name));
  for (const broken of ["profile_privacy_settings", "profiles"]) {
    it(`without ${broken} only the fixed list is left, and it is not empty`, async () => {
      assert.equal(await listed(tables), true);
      const places = await popular(tables, [broken]);
      assert.deepEqual(places.filter((place) => !seeds.has(place.name)), []);
      assert.equal(places.length, SEED_CITIES.length);
    });
  }

  it("the answer keeps its shape", async () => {
    const [town] = (await popular(tables)).filter((place) => place.name === TOWN);
    assert.deepEqual(Object.keys(town!).sort(), ["activityScore", "canonicalId", "city", "country", "countryCode", "displayName", "district", "id", "lat", "lng", "name", "region", "source", "timezone", "type"]);
  });
});
