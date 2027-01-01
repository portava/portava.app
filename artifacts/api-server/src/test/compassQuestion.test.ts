/**
 * What the map's Compass understands of a question, and which rows answer it (compass/CompassQuestion.ts, …Match.ts, …Time.ts, …City.ts).
 * No server and no ranking here: compassMapQuestion.test.ts asks the real route.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { asksFor, readQuestion } from "../compass/CompassQuestion.js";
import { cityPattern } from "../compass/CompassQuestionCity.js";
import { clearestFirst, findAnswers, pickAnswers, whatItIs } from "../compass/CompassQuestionMatch.js";
import type { CompassItem } from "../compass/types.js";
import { resolveGeoAlias } from "../lib/canonicalLocations.js";

// Friday, 1 January 2027, 12:00 UTC
const NOW = Date.parse("2027-01-01T12:00:00Z");

interface Cities { /** The register. `[name, kind]` for what is not a city. */ registered?: (string | [string, string])[]; places?: string[]; events?: string[]; gems?: string[]; /** Areas of the city that is asked from. */ areas?: string[]; broken?: boolean; /** Where the cities of the register are, and the places of a city. */ at?: [lat: number, lng: number]; placesAt?: [lat: number, lng: number][] }
/** What the tables know of cities. The filters are applied, for they decide what is found. */
function cities({ registered = [], places = [], events = [], gems = [], areas = [], broken = false, at, placesAt = [] }: Cities = {}) {
  const asked: string[] = [];
  const tables: Record<string, Record<string, any>[]> = {
    canonical_locations: registered.map((one) => { const [name, kind] = typeof one === "string" ? [one, "city"] : one; return { name, kind, search_key: resolveGeoAlias(name), lat: at?.[0] ?? null, lng: at?.[1] ?? null }; }),
    discovery_places: [...places.map((city) => ({ city, neighborhood: "" })), ...placesAt.map(([lat, lng]) => ({ city: "Tokyo", neighborhood: "", lat, lng })), ...areas.map((neighborhood) => ({ city: "Rome", neighborhood }))],
    events: events.map((city) => ({ city })), hidden_gems: gems.map((city) => ({ city })),
  };
  const db: any = { from: (table: string) => {
    asked.push(table);
    let rows = tables[table]!;
    const b: any = {
      select: () => b, eq: (column: string, value: string) => { if (column === "search_key") rows = rows.filter((row) => row[column] === value); return b; }, or: () => b,
      not: (column: string) => { if (column === "lat") rows = rows.filter((row) => row["lat"] != null); return b; },
      in: (column: string, values: string[]) => { if (rows.some((row) => column in row)) rows = rows.filter((row) => values.includes(row[column]!)); return b; },
      filter: (column: string, operator: string, value: string) => { assert.equal(operator, "imatch"); const held = new RegExp(value, "i"); rows = rows.filter((row) => held.test(row[column]!)); return b; },
      limit: async () => (broken ? { data: null, error: { message: "unreadable" } } : { data: rows, error: null }),
    };
    return b;
  } };
  return { db, asked };
}
const KNOWN = { registered: ["Tokyo", "Nice", "Bar"], places: ["Fort Lauderdale", "Tokyo"] };
const read = (text: string, { city = "Rome", mayChooseCity = true, tzOffsetMinutes = 0, db = cities(KNOWN).db, unread = new Set<string>(), now = NOW }: any = {}) =>
  readQuestion(db, text, { city, mayChooseCity, tzOffsetMinutes, unread, now });

const item = (type: string, title: string, more: Record<string, any> = {}): CompassItem =>
  ({ id: title, type, title, city: "Rome", visibilityScope: "public", ...more, data: { name: title, ...more["data"] } }) as unknown as CompassItem;
const place = (title: string, category = "places", type = "traveler_pick", more: Record<string, any> = {}) => item("place", title, { category, choiceTags: [type], ...more });
const gem = (title: string, category = "viewpoint") => item("hidden_gem", title, { category });
const event = (title: string, startsAt = "2027-01-01T20:00:00Z", category = "Social", tags: string[] = []) => item("event", title, { category, choiceTags: tags, data: { startsAt } });

const WORLD = [
  place("Ichiran Ramen", "food"), place("Trattoria da Enzo", "food", "restaurant"), place("Noodle House", "food", "traveler_pick", { data: { description: "The best ramen in town" } }),
  place("Zouk", "nightlife"), place("The Red Lion", "nightlife", "bar"), place("Barcelona Grill", "food"), place("Museo Nazionale", "events", "museum"),
  place("Phở Hòa", "food"), place("Kata", "beaches", "beach"), place("Kiyomizu", "places", "temple", { data: { neighborhood: "Higashiyama" } }),
  gem("Orange Garden"), event("Jazz in the park", "2027-01-01T20:00:00Z", "Music"), event("Morning run", "2027-01-03T07:00:00Z", "Sports"), event("Food fair", "2027-01-05T18:00:00Z", "Food & Drinks"),
];
const answers = async (text: string, more = {}) => {
  const question = await read(text, more), { rows, everyWord } = pickAnswers(question, WORLD, (one) => one);
  return { question, titles: rows.map((one) => one.title as string), everyWord };
};

describe("the kinds that a question asks for", () => {
  const kinds: [string, string[]][] = [
    ["Events near me", ["event"]], ["Live events near me", ["event"]], ["what's on tonight?", ["event"]], ["What is happening this weekend", ["event"]],
    ["Hidden gems nearby", ["hidden_gem"]], ["secret spots", ["hidden_gem"]], ["something off the beaten path", ["hidden_gem"]],
    ["nice places", ["place", "hidden_gem"]], ["events and hidden gems", ["event", "hidden_gem"]],
  ];
  for (const [text, wanted] of kinds) it(text, async () => {
    const question = await read(text);
    assert.deepEqual((["event", "place", "hidden_gem"] as const).filter((kind) => asksFor(question, kind)).sort(), [...wanted].sort());
    assert.ok(pickAnswers(question, WORLD, (one) => one).rows.every((one) => wanted.includes(one.type)));
  });

  it("a question without a kind, a word or a time is answered by everything", async () => {
    for (const text of ["What should I do?", "Show me something fun", "recommend something"]) {
      const { titles, everyWord } = await answers(text);
      assert.equal(titles.length, WORLD.length, text);
      assert.equal(everyWord, true);
    }
  });

  it("Buddies, people and trips get no row, and are named", async () => {
    for (const [text, never] of [["Find a Buddy", "buddy"], ["a buddy for hiking", "buddy"], ["local guide", "buddy"], ["Where are my friends?", "people"], ["Trips this weekend", "trip"]] as const) {
      const { question, titles } = await answers(text);
      assert.deepEqual([question.neverOnMap, titles], [[never], []], text);
    }
  });

  it("but a person in a question for something else does not empty it", async () => {
    assert.deepEqual((await answers("bars with my friends")).titles, ["The Red Lion", "Zouk"]);
    assert.ok((await answers("where do travelers eat")).titles.includes("Trattoria da Enzo"));
  });
});

describe("the words of a question", () => {
  it("finds a word in the name first, then in the text, and nothing else", async () => {
    assert.deepEqual(await answers("ramen").then(({ titles, everyWord }) => [titles, everyWord]), [["Ichiran Ramen", "Noodle House"], true]);
  });
  it("finds the kind of a venue before the category that it belongs to, and no name that only begins alike", async () => {
    assert.deepEqual((await answers("bars")).titles, ["The Red Lion", "Zouk"]);
  });
  it("does not mind accents, capitals, number or a known slip", async () => {
    assert.deepEqual((await answers("PHO")).titles, ["Phở Hòa"]);
    assert.deepEqual((await answers("museums")).titles, ["Museo Nazionale"]);
    assert.ok((await answers("restaurnt")).titles.includes("Trattoria da Enzo"));
    assert.deepEqual((await answers("Beaches near me")).titles, ["Kata"]);
  });
  it("one thing and several are the same word, also for awkward ones", async () => {
    for (const [asked, held] of [["houses", "house"], ["house", "houses"], ["movies", "movie"], ["galleries", "gallery"], ["buses", "bus"], ["churches", "church"], ["surfing", "surf"], ["hiking", "hike"]] as const) {
      assert.equal(pickAnswers(await read(asked), [place(held)], (one) => one).rows.length, 1, `${asked} / ${held}`);
    }
  });
  it("finds a word in a script without spaces", async () => {
    assert.equal(pickAnswers(await read("ラーメン"), [place("一蘭ラーメン渋谷"), place("東京タワー")], (one) => one).rows.length, 1);
  });
  it("gives nothing when nothing has the word", async () => assert.deepEqual((await answers("planetarium")).titles, []));
  it("a dish that no row names brings the places to eat, as the closest and not as a match", async () => {
    const sushi = await answers("sushi");
    assert.deepEqual([sushi.titles.sort(), sushi.everyWord], [["Barcelona Grill", "Ichiran Ramen", "Noodle House", "Phở Hòa", "Trattoria da Enzo"], false]);
    assert.deepEqual((await answers("breakfast")).everyWord, false, "not every restaurant serves it");
    assert.deepEqual((await answers("ramen")).titles, ["Ichiran Ramen", "Noodle House"], "and where a row names it, only such rows");
    assert.deepEqual(await answers("sushi or temples").then(({ titles, everyWord }) => [titles, everyWord]), [["Kiyomizu"], false]);
  });
  it("of two things that are asked for, either answers; one that has no answer is not claimed", async () => {
    assert.deepEqual((await answers("ramen or temples")).titles.sort(), ["Ichiran Ramen", "Kiyomizu", "Noodle House"]);
    assert.equal((await answers("ramen or temples")).everyWord, true);
    assert.deepEqual(await answers("temples and karaoke").then(({ titles, everyWord }) => [titles, everyWord]), [["Kiyomizu"], false]);
  });
  it("of two words that belong together, rows with both leave no room for rows with one", async () => {
    assert.deepEqual(await answers("higashiyama temple").then(({ titles, everyWord }) => [titles, everyWord]), [["Kiyomizu"], true]);
    const two = [place("Sensoji", "places", "temple"), place("Kiyomizu", "places", "temple", { data: { neighborhood: "Higashiyama" } })];
    assert.deepEqual(pickAnswers(await read("higashiyama temple"), two, (one) => one).rows.map((one) => one.title), ["Kiyomizu"]);
    const closest = await answers("karaoke temple");
    assert.deepEqual([closest.titles, closest.everyWord], [["Kiyomizu"], false]);
  });
  it("a quality, and what comes after near or with, puts a row first and leaves none out", async () => {
    for (const text of ["quiet bars", "bars near the beach", "bars with a terrace", "bars near my hotel"]) {
      assert.deepEqual(await answers(text).then(({ titles, everyWord }) => [titles, everyWord]), [["The Red Lion", "Zouk"], false], text);
    }
    assert.equal((await answers("places for dinner")).titles.includes("Kata"), false, "what is asked for stands after 'for'");
  });
  it("what is not wanted is left out, and no match is claimed", async () => {
    const world = [place("Mar Seafood", "food"), place("Trattoria", "food"), place("Goa Club", "nightlife"), place("The Red Lion", "nightlife", "bar"), place("MAAT", "places", "museum"), place("Kiyomizu", "places", "temple"), gem("Garden"), event("Fado")];
    const left = async (text: string) => { const { rows, everyWord } = pickAnswers(await read(text), world, (one) => one); return [rows.map((one) => one.title), everyWord]; };
    const but = (...gone: string[]) => world.map((one) => one.title).filter((title) => !gone.includes(title as string)).sort(), sorted = async (text: string) => ((await left(text))[0] as string[]).sort();
    for (const text of ["restaurants no seafood", "restaurants but not seafood", "restaurants without seafood", "restaurants except seafood"]) assert.deepEqual(await left(text), [["Trattoria"], false], text);
    for (const text of ["anything but museums", "no museums", "not a museum", "I don't want museums"]) assert.deepEqual([await sorted(text), (await left(text))[1]], [but("MAAT"), false], text);
    for (const text of ["not interested in museums", "I'm not in the mood for museums", "I don't want to go to museums"]) assert.deepEqual(await sorted(text), but("MAAT"), text);
    for (const text of ["no museums or temples", "no museums and temples"]) assert.deepEqual(await sorted(text), but("MAAT", "Kiyomizu"), text);
    assert.deepEqual(await sorted("no museums, temples or bars"), but("MAAT", "Kiyomizu", "The Red Lion", "Goa Club"), "a list with commas is refused as a whole");
    assert.deepEqual(await sorted("no temples, show me museums or bars"), ["Goa Club", "MAAT", "The Red Lion"], "and a new wish after the comma is none of it");
    assert.deepEqual((await left("no museums, temples"))[0], ["Kiyomizu"]);
    assert.deepEqual((await left("bars but not clubs"))[0], ["The Red Lion"], "a bar is no club, though both are nightlife");
    assert.deepEqual((await left("not clubs but museums"))[0], ["MAAT"]);
    assert.deepEqual(await sorted("no events"), but("Fado"));
    assert.equal(asksFor(await read("no events"), "event"), false);
  });
  it("not in an area: the others, and no match is claimed", async () => {
    const at = (title: string, neighborhood: string) => place(title, "food", "restaurant", { data: { neighborhood } }), world = [at("Casa", "Ermita"), at("Mesa", "Malate")];
    for (const text of ["restaurants not in Ermita", "restaurants but not in Ermita", "restaurants not near Ermita"]) {
      const { rows, everyWord } = pickAnswers(await read(text, { db: cities({ ...KNOWN, areas: ["Ermita", "Malate"] }).db }), world, (one) => one);
      assert.deepEqual([rows.map((one) => one.title), everyWord], [["Mesa"], false], text);
    }
    assert.deepEqual(await read("ramen not in Tokyo").then(({ city, cityNamed, unknownPlace }) => [city, cityNamed, unknownPlace]), ["Rome", false, null], "a city that is refused is not where it looks");
    assert.equal((await read("ramen not in Porto")).unknownPlace, null);
  });
  it("two things that are asked for take turns, and everything does by its kind", async () => {
    const many = (count: number, one: (n: number) => CompassItem) => Array.from({ length: count }, (_, n) => one(n)), tagOf = (one: CompassItem) => (one.choiceTags as string[] | undefined)?.[0];
    const world = [...many(30, (n) => place(`Museum ${n}`, "places", "museum")), ...many(30, (n) => place(`Trattoria ${n}`, "food", "restaurant")), ...many(5, (n) => event(`Night ${n}`)), ...many(5, (n) => gem(`View ${n}`))];
    const first = async (text: string) => pickAnswers(await read(text), world, (one) => one).rows.slice(0, 6).map((one) => `${one.type} ${tagOf(one) ?? ""}`.trim());
    assert.deepEqual(new Set(await first("museums and restaurants")), new Set(["place museum", "place restaurant"]));
    assert.deepEqual((await first("what should I do?")).slice(0, 3).sort(), ["event", "hidden_gem", "place museum"]);
    const question = await read("museums and restaurants"), kept = clearestFirst(findAnswers(question, world, (one) => one), 10);
    assert.equal(kept.filter((one) => tagOf(one) === "restaurant").length, 5, "also where there is a limit");
  });
  it("and what only looks like a no is none", async () => {
    for (const text of ["Why don't we try ramen", "I don't know any good ramen here", "don't you have any ramen", "We're looking for ramen", "We'd like ramen", "We'd go for ramen", "wed like ramen", "I'll take ramen", "no plans yet, ramen", "I'm flying to Rome, ramen", "first time in Rome, ramen please"]) {
      const { question, titles, everyWord } = await answers(text);
      assert.deepEqual([titles, question.when, everyWord], [["Ichiran Ramen", "Noodle House"], null, true], text);
    }
    assert.ok((await answers("We are on a trip, where can we eat")).question.neverOnMap.length === 0);
    assert.equal((await answers("I have no dinner plans")).titles[0], "Trattoria da Enzo");
    for (const text of ["I don't know where to eat", "why not ramen", "I can't find ramen", "don't miss ramen", "nothing but ramen", "no idea, ramen", "ramen, not expensive", "No 1 ramen"]) {
      assert.ok((await answers(text)).titles.includes("Ichiran Ramen"), text);
    }
    assert.deepEqual((await answers("bars not far from the beach")).titles, ["The Red Lion", "Zouk"]);
  });
  it("shows are something to see, and 'show me' is not", async () => {
    const world = [place("Trattoria", "food"), event("Comedy show"), place("Teatro Nazionale", "places", "theatre")];
    const found = async (text: string) => pickAnswers(await read(text), world, (one) => one).rows.map((one) => one.title).sort();
    for (const text of ["shows tonight", "what shows are on tonight", "live shows", "a show"]) assert.deepEqual(await found(text), ["Comedy show", "Teatro Nazionale"], text);
    assert.deepEqual(await found("show me restaurants"), ["Trattoria"]);
  });
  it("a quality that is refused takes nothing else with it", async () => {
    const food = (await answers("restaurants")).titles;
    for (const text of ["not too expensive restaurants", "not expensive restaurants", "not touristy restaurants", "not expensive or crowded restaurants", "restaurants not expensive or crowded", "no fancy restaurants", "restaurants but no fancy bars", "not a fancy restaurant"]) {
      assert.deepEqual(await answers(text).then(({ titles, everyWord }) => [titles, everyWord]), [food, false], text);
    }
    assert.deepEqual((await answers("not too crowded beach")).titles, ["Kata"]);
    assert.deepEqual((await answers("not expensive ramen")).titles, ["Ichiran Ramen", "Noodle House"]);
    assert.equal((await read("not busy crowded bars")).parts[0]!.extras.length, 0, "the second quality is not wanted either");
    assert.equal((await answers("I don't want touristy places")).titles.includes("Kata"), true);
    for (const text of ["no ramen restaurants", "restaurants without ramen"]) assert.deepEqual((await answers(text)).titles, ["Trattoria da Enzo", "Barcelona Grill", "Phở Hòa"], text);
    assert.equal((await answers("no ramen")).titles.includes("Ichiran Ramen"), false);
    const none = (await answers("no restaurants")).titles;
    assert.deepEqual([none.includes("Ichiran Ramen"), none.includes("Zouk")], [false, true], "nor what its category says it is");
    assert.deepEqual((await answers("bars but not clubs")).titles, ["The Red Lion", "Zouk"], "which a word that is asked for decides");
  });
  it("what somebody does not eat or drink is not wanted, and a question with a no in it is none", async () => {
    for (const text of ["I don't drink, what can I do?", "I can't drink", "something for people who never drink"]) assert.equal((await answers(text)).titles.includes("The Red Lion"), false, text);
    assert.equal((await answers("I can't eat ramen")).titles.includes("Ichiran Ramen"), false);
    for (const text of ["aren't there any bars?", "are there no bars here"]) assert.deepEqual((await answers(text)).titles, ["The Red Lion", "Zouk"], text);
    assert.deepEqual((await answers("no ramen and show me bars")).titles, ["The Red Lion", "Zouk"]);
  });
  it("a coffee shop is a cafe and no shop, and a shop is one", async () => {
    const rows = [place("Fuglen", "food", "cafe"), place("Isetan", "places", "mall"), place("Ichiran", "food", "ramen")], first = async (text: string) => pickAnswers(await read(text), rows, (one) => one);
    for (const [text, title] of [["coffee shop", "Fuglen"], ["coffee shops near me", "Fuglen"], ["ramen shop", "Ichiran"], ["ramen house", "Ichiran"], ["shops", "Isetan"]] as const) {
      const { rows: found, everyWord } = await first(text);
      assert.deepEqual([found.map((one) => one.title), everyWord], [[title], true], text);
    }
  });
  it("where it is, and what it should have, holds for both of two things", async () => {
    const at = (title: string, neighborhood: string, type: string) => place(title, type === "restaurant" ? "food" : "places", type, { data: { neighborhood } });
    const rows = [at("Cafe Ysabel", "San Juan", "restaurant"), at("Rizal", "Ermita", "park"), at("La Mesa", "Novaliches", "park"), at("Casa Roces", "Ermita", "restaurant")];
    const there = async (text: string) => { const { rows: found, everyWord } = pickAnswers(await read(text, { db: cities({ areas: ["Ermita", "San Juan"] }).db }), rows, (one) => one); return [found.map((one) => one.title).sort(), everyWord]; };
    assert.deepEqual(await there("restaurants and parks in Ermita"), [["Casa Roces", "Rizal"], true]);
    assert.deepEqual(await there("parks in Ermita or San Juan"), [["Rizal"], false]);
    assert.deepEqual(await there("restaurants in Ermita or San Juan"), [["Cafe Ysabel", "Casa Roces"], true]);
    assert.deepEqual(await there("parks? restaurants in San Juan"), [["Cafe Ysabel", "La Mesa", "Rizal"], true]);
    assert.equal((await read("restaurants in Ermita or Nowhere", { db: cities({ areas: ["Ermita"] }).db })).unchecked, true);
  });
  it("a quality by itself belongs to the wish beside it", async () => {
    assert.deepEqual((await answers("cheap and quiet restaurants")).titles, (await answers("restaurants")).titles);
    assert.deepEqual((await answers("bars, quiet")).titles, ["The Red Lion", "Zouk"]);
  });
  it("what comes after near or for leaves no gem and no event out", async () => {
    for (const text of ["hidden gems near the river", "hidden gems for couples", "hidden gems with a view of the river"]) assert.deepEqual(await answers(text).then(({ titles, everyWord }) => [titles, everyWord]), [["Orange Garden"], false], text);
    for (const text of ["relaxing places", "photo spots", "unique things to do", "where to take the kids", "best place for a date", "locals favourites"]) {
      const { titles, everyWord } = await answers(text);
      assert.deepEqual([titles.length > 5, everyWord], [true, false], text);
    }
    assert.equal((await answers("events for kids")).titles.length, 3);
    const zoo = place("City Zoo", "activities", "zoo"), kids = pickAnswers(await read("something to do with kids"), [...WORLD, zoo], (one) => one);
    assert.deepEqual([kids.rows[0], kids.rows.length > 5, kids.everyWord], [zoo, true, false], "what is made for them comes first, and the rest is only the closest");
    assert.deepEqual((await answers("family friendly restaurant")).titles.slice(0, 1), ["Trattoria da Enzo"]);
    assert.deepEqual(await answers("events with music").then(({ titles, everyWord }) => [titles, everyWord]), [["Jazz in the park"], true]);
    assert.ok((await answers("places for dinner")).titles.every((title) => !["Zouk", "Kata"].includes(title)));
    assert.deepEqual(pickAnswers(await read("places for dinner"), [place("Kata", "beaches")], (one) => one).rows, [], "a beach is not even the closest");
    assert.deepEqual((await answers("hidden castles")).titles, [], "and a word that says what it is has to be found");
  });
  it("the thing itself comes before a name that only says which", async () => {
    const rows = [place("Lumphini Muay Thai Stadium", "places", "stadium"), place("Jay Fai", "food", "restaurant"), place("Museum of Fine Arts", "events", "museum")], found = async (text: string) => pickAnswers(await read(text), rows, (one) => one);
    for (const text of ["thai food", "thai curry", "fine dining"]) assert.deepEqual(await found(text).then(({ rows: all, everyWord }) => [all.map((one) => one.title), everyWord]), [["Jay Fai"], false], text);
    assert.deepEqual(await found("muay thai").then(({ rows: all, everyWord }) => [all.map((one) => one.title), everyWord]), [["Lumphini Muay Thai Stadium"], true]);
  });
  it("a bay is no beach", async () => {
    const world = [place("Gardens by the Bay", "activities", "attraction"), place("Bay Gym", "activities", "gym"), place("Kata", "beaches"), gem("White Cove", "beach")];
    assert.deepEqual(pickAnswers(await read("beaches"), world, (one) => one).rows.map((one) => one.title).sort(), ["Kata", "White Cove"]);
  });
  it("a word that only sounds alike is no match", async () => {
    const rows = [place("Rizal Park", "places", "park"), place("Tonkotsu", "food", "ramen", { data: { description: "Large bowls by the train, fresh fish" } })];
    for (const text of ["parking", "where can I find parking", "bowling", "fishing", "training"]) assert.deepEqual(pickAnswers(await read(text), rows, (one) => one).rows, [], text);
  });
  it("sights are sights: no mall, no market and no restaurant with a garden", async () => {
    const rows = [
      place("SM Seaside", "places", "mall"), place("Ubud Art Market", "places", "market"), place("Grand Hotel", "places", "hotel"), place("Cafe Ysabel", "food", "restaurant", { data: { description: "In a garden setting" } }),
      place("Thai Garden Kitchen", "food", "restaurant"), place("Tops", "activities", "viewpoint"), place("Sirao", "activities", "garden"), place("Heritage Centre", "events", "museum"), place("Fort San Pedro"), gem("Busay"),
    ];
    const { rows: found, everyWord } = pickAnswers(await read("Sights to see"), rows, (one) => one);
    assert.deepEqual([found.map((one) => one.title).sort(), everyWord], [["Busay", "Fort San Pedro", "Heritage Centre", "Sirao", "Tops"], true]);
  });
  it("what only comes with it is not it: no cooking workshop for a drink, no rock concert for comedy", async () => {
    const rows = [event("Ramen Workshop", undefined, "Food & Drinks"), event("Indie Night", undefined, "Music", ["concert"]), event("Sunset Yoga", undefined, "Wellness"), event("Football watch", undefined, "Social", ["party"]), place("Sky", "nightlife", "bar")];
    const found = async (text: string) => pickAnswers(await read(text), rows, (one) => one).rows.map((one) => one.title);
    for (const [text, titles] of [["go for a drink", ["Sky"]], ["comedy", []], ["theatre", []], ["massage", []], ["where can I dance", ["Sky"]], ["shows", ["Indie Night"]], ["wellness", ["Sunset Yoga"]], ["food events", ["Ramen Workshop"]]] as [string, string[]][]) assert.deepEqual(await found(text), titles, text);
  });
  it("walking about is no wish that a name has to have", async () => {
    for (const text of ["places to hang out", "where to relax", "best place to work", "nice place to sit", "things to do in the rain"]) assert.ok((await answers(text)).titles.length > 5, text);
    assert.deepEqual((await answers("bars within walking distance")).titles, ["The Red Lion", "Zouk"]);
  });
  it("a long question about a large city does not hold up the server", async () => {
    const wishes = "sightseeing hiking markets shopping viewpoint nature music family beaches museums temples gardens".split(" "), blurb = "An old place near the river with a view of the town and its bridges, loved by everybody who lives here ".repeat(2);
    const rows = Array.from({ length: 2_000 }, (_, n) => place(`Spot ${n}`, "places", "traveler_pick", { data: { description: blurb } }));
    const question = await read(Array.from({ length: 6 }, (_, n) => wishes.slice(n).concat(wishes.slice(0, n)).slice(0, 8).join(" ")).join(", ").slice(0, 400));
    const began = performance.now();
    findAnswers(question, rows, (one) => one);
    assert.ok(performance.now() - began < 1_000, "it took seconds when each pair of words was compared anew");
  });
  it("never claims what it could not read", async () => {
    assert.equal((await answers("🍜")).everyWord, false);
    assert.equal((await answers(`ramen ${"abcdefghijkl".split("").map((letter) => letter.repeat(6)).join(" ")}`)).everyWord, false);
    assert.equal((await answers("ramen ramen ramen ramen ramen ramen ramen ramen ramen")).everyWord, true, "said often is said once");
  });
});

describe("the time that a question names", () => {
  /** "2027-01-01T12:00 – 2027-01-02T00:00", in UTC. */
  const when = async (text: string, tzOffsetMinutes = 0, now = NOW, more = {}) => {
    const { when: spans } = await read(text, { tzOffsetMinutes, now, ...more }), minute = (at: number) => new Date(at).toISOString().slice(0, 16);
    return spans && spans.map(({ from, to }) => `${minute(from)} – ${minute(to)}`);
  };
  it("reads it on the clock of the phone", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    assert.deepEqual(await when("events today"), ["2027-01-01T12:00 – 2027-01-02T00:00"]);
    assert.deepEqual(await when("events tonight"), ["2027-01-01T18:00 – 2027-01-02T00:00"]);
    assert.deepEqual(await when("events this evening", 540), ["2027-01-01T12:00 – 2027-01-01T15:00"]);
    assert.deepEqual(await when("events tomorrow", -300), ["2027-01-02T05:00 – 2027-01-03T05:00"]);
    assert.deepEqual(await when("events on the weekend"), ["2027-01-02T00:00 – 2027-01-04T00:00"]);
    assert.deepEqual(await when("events next weekend"), ["2027-01-09T00:00 – 2027-01-11T00:00"]);
    assert.deepEqual(await when("events this week"), ["2027-01-01T12:00 – 2027-01-04T00:00"]);
    assert.equal(await when("events"), null);
  });
  it("knows a day and a month by name, and the next one when this one is over", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    assert.deepEqual(await when("events this month"), ["2027-01-01T12:00 – 2027-02-01T00:00"]);
    assert.deepEqual(await when("events next month", 60), ["2027-01-31T23:00 – 2027-02-28T23:00"]);
    for (const text of ["events in February", "February events", "events this february"]) assert.deepEqual(await when(text), ["2027-02-01T00:00 – 2027-03-01T00:00"], text);
    for (const text of ["events on 5 January", "events on January 5th", "events on the 5th of jan"]) assert.deepEqual(await when(text), ["2027-01-05T00:00 – 2027-01-06T00:00"], text);
    assert.deepEqual(await when("events on 30 December", 0, NOW), ["2027-12-30T00:00 – 2027-12-31T00:00"]);
    assert.deepEqual(await when("events in May"), ["2027-05-01T00:00 – 2027-06-01T00:00"]);
    assert.equal(await when("what may I see"), null, "may is also another word");
    assert.deepEqual(await when("events in December", 0, Date.parse("2027-12-10T12:00:00Z")), ["2027-12-10T12:00 – 2028-01-01T00:00"]);
  });
  it("does not lose it in Today's and Tonight's, and takes several at once", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    for (const text of ["Today's events", "Today’s events"]) assert.deepEqual(await when(text), await when("events today"), text);
    assert.deepEqual(await when("Tonight's events"), await when("events tonight"));
    assert.deepEqual(await when("this weekend's events"), await when("events this weekend"));
    assert.deepEqual(await when("events today and tomorrow"), ["2027-01-01T12:00 – 2027-01-02T00:00", "2027-01-02T00:00 – 2027-01-03T00:00"]);
    assert.equal((await when("events on friday, saturday or sunday"))?.length, 3);
  });
  it("from one day to another is one time, also when it has begun", async () => {
    const weekend = ["2027-01-01T12:00 – 2027-01-04T00:00"], days = ["2027-01-03T00:00 – 2027-01-08T00:00"];
    for (const text of ["events friday to sunday", "events Fri-Sun", "events from Friday until Sunday", "events between friday and sunday"]) assert.deepEqual(await when(text), weekend, text);
    for (const text of ["events Jan 3 to Jan 7", "events 3-7 January", "events from 3 to 7 January", "events Jan 3-7", "events January 3rd – 7th", "events 3rd to 7th", "events between the 3rd and the 7th", "events between 3 and 7 January"]) assert.deepEqual(await when(text), days, text);
    const saturday = Date.parse("2027-01-02T12:00:00Z"), fifth = Date.parse("2027-01-05T12:00:00Z");
    assert.deepEqual(await when("events friday to sunday", 0, saturday), ["2027-01-02T12:00 – 2027-01-04T00:00"]);
    for (const text of ["events Jan 3 to Jan 7", "events 3-7 January"]) assert.deepEqual(await when(text, 0, fifth), ["2027-01-05T12:00 – 2027-01-08T00:00"], text);
    for (const text of ["events 7 to 3 January", "events January 7 to January 3"]) assert.deepEqual([await when(text), (await read(text)).unchecked], [null, true], text);
  });
  it("up to a day, and from one on", async () => {
    assert.deepEqual(await when("events until Sunday"), ["2027-01-01T12:00 – 2027-01-04T00:00"]);
    assert.deepEqual(await when("events before Tuesday"), ["2027-01-01T12:00 – 2027-01-05T00:00"]);
    for (const [text, from] of [["events after Sunday", "2027-01-04T00:00"], ["events from Tuesday", "2027-01-05T00:00"]] as const) assert.ok((await when(text))?.[0]?.startsWith(`${from} – 202`), text);
    assert.deepEqual(await when("events until march"), ["2027-01-01T12:00 – 2027-04-01T00:00"]);
  });
  it("counts days, and knows one by its number", async () => {
    for (const text of ["events the day after tomorrow", "events in two days", "events on the 3rd", "what's on the 3rd", "events on Sunday the 3rd", "events on Sunday, 3 January"]) assert.deepEqual(await when(text), ["2027-01-03T00:00 – 2027-01-04T00:00"], text);
    assert.deepEqual(await when("events in the next 3 days"), ["2027-01-01T12:00 – 2027-01-05T00:00"]);
    assert.deepEqual(await when("events next friday"), ["2027-01-08T00:00 – 2027-01-09T00:00"], "said on a Friday");
    assert.deepEqual(await when("events next sunday"), ["2027-01-03T00:00 – 2027-01-04T00:00"]);
    assert.deepEqual(await when("events on the 31st", 0, Date.parse("2027-02-10T12:00:00Z")), ["2027-03-31T00:00 – 2027-04-01T00:00"]);
    assert.deepEqual([await when("events on 31 February"), (await read("events on 31 February")).unchecked], [null, true]);
    assert.deepEqual(await when("events in January 2028"), ["2028-01-01T00:00 – 2028-02-01T00:00"]);
  });
  it("is asked for an event with every way to say what's on", async () => {
    for (const [text, same] of [["what's on this weekend", "events this weekend"], ["what's going on this weekend", "events this weekend"], ["what's on 5 January", "events on 5 January"], ["whats on friday", "events on friday"]] as const) {
      const question = await read(text);
      assert.deepEqual([await when(text), asksFor(question, "event"), asksFor(question, "place"), question.parts[0]!.words.length], [await when(same), true, false, 0], text);
    }
    assert.equal(asksFor(await read("what's on the menu"), "place"), true);
  });
  it("some words only look like a time", async () => {
    for (const text of ["Sun Moon Lake", "somewhere in the sun", "Mar del Plata", "the 9th floor bar", "one or two bars"]) assert.equal(await when(text), null, text);
    assert.deepEqual((await answers("night markets on friday")).question.parts[0]!.words.length, 1);
  });
  it("is the one of the city that is asked about, whatever the phone says", async () => {
    const tokyo = cities({ registered: ["Tokyo"], places: ["Tokyo"], at: [35.68, 139.76] }).db, angeles = -480;
    assert.deepEqual(await when("events tomorrow in Tokyo", angeles, NOW, { db: tokyo }), ["2027-01-01T15:00 – 2027-01-02T15:00"]);
    assert.deepEqual(await when("events tomorrow", angeles, NOW, { db: tokyo, city: "Tokyo" }), ["2027-01-01T15:00 – 2027-01-02T15:00"], "also when only the map stands there");
    assert.deepEqual(await when("events tomorrow in Tokyo", angeles, NOW, { db: cities(KNOWN).db }), ["2027-01-02T08:00 – 2027-01-03T08:00"], "and the phone's when nobody knows that of the city");
    assert.deepEqual(await when("events tomorrow in Tokyo", angeles, NOW, { db: cities({ registered: ["Tokyo"], at: [0, 0], placesAt: [[35.6, 139.7], [51.5, -0.1], [35.7, 139.8]] }).db }), ["2027-01-01T15:00 – 2027-01-02T15:00"], "one place that stands wrong does not decide");
    const york = cities({ registered: ["New York"], places: ["New York"], at: [40.7, -74] }).db;
    assert.deepEqual(await when("events on 5 July in New York", 0, NOW, { db: york }), ["2027-07-05T04:00 – 2027-07-06T04:00"], "with the clock of that day");
    const { db, asked } = cities(KNOWN);
    await read("places tomorrow", { db });
    assert.deepEqual(asked, [], "only an event is at a time");
  });
  it("a day that is refused is taken out, and one inside a longer time is only that day", async () => {
    const days = async (text: string) => (await read(text)).when!.map(({ from, to }) => [new Date(from).toISOString().slice(5, 10), Math.round((to - from) / 86_400_000)]);
    assert.deepEqual(await days("events this weekend but not Sunday"), [["01-02", 1]]);
    assert.deepEqual(await days("events not today but tomorrow"), [["01-02", 1]]);
    assert.deepEqual((await days("events not on Sunday")).map(([from]) => from), ["01-01", "01-04"]);
    for (const text of ["events Friday next week", "events next week on Friday"]) assert.deepEqual(await days(text), [["01-08", 1]], text);
    assert.deepEqual((await days("events on Saturdays in February".replace("Saturdays", "a Saturday"))).map(([from]) => from).sort(), ["02-06", "02-13", "02-20", "02-27"]);
    assert.deepEqual((await days("events not before 8 January"))[0]![0], "01-08");
  });
  it("one that it saw and did not understand is not claimed", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    for (const text of ["events in two weeks", "events at 8pm", "events after 20:30", "events friday and saturday night", "events when we arrive"]) assert.equal((await read(text)).unchecked, true, text);
    for (const text of ["events tonight", "events this month", "events on 5 January"]) assert.equal((await read(text)).unchecked, false, text);
    assert.ok((await answers("events at 8pm")).titles.length > 0, "and the hour is no word that has to be in a name");
  });
  it("a meal is what is asked for, also when it says the hour", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const food = ["Barcelona Grill", "Ichiran Ramen", "Noodle House", "Phở Hòa", "Trattoria da Enzo"];
    for (const text of ["brunch on Sunday", "Sunday brunch", "where should I go for dinner on Friday?", "where can I go for lunch on Saturday near the beach"]) {
      assert.deepEqual((await answers(text)).titles.filter((title) => title !== "Food fair").sort(), food, text);
    }
    assert.deepEqual((await answers("bars after dinner on Friday")).titles, ["The Red Lion", "Zouk"]);
  });
  it("an event that is on is an answer, and for 'right now' the first one", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const party = item("event", "Street party", { data: { startsAt: "2027-01-01T11:00:00Z", endsAt: "2027-01-01T14:00:00Z" } }), later = event("Later");
    const gone = item("event", "Gone", { data: { startsAt: "2027-01-01T08:00:00Z", endsAt: "2027-01-01T10:00:00Z" } });
    const found = async (text: string) => { const { rows, everyWord } = pickAnswers(await read(text), [later, gone, party], (one) => one); return [rows.map((one) => one.title), everyWord]; };
    assert.deepEqual(await found("events today"), [["Later", "Street party"], true]);
    for (const text of ["what's happening right now", "Live events near me"]) assert.deepEqual(await found(text), [["Street party", "Later"], false], text);
    assert.deepEqual(await found("events tomorrow"), [[], false]);
    const untilTwo = item("event", "Until two", { data: { startsAt: "2027-01-01T11:00:00Z", endsAt: "2027-01-02T02:00:00Z" } });
    assert.deepEqual(pickAnswers(await read("events tomorrow"), [untilTwo], (one) => one).rows, [], "it ends tomorrow, and it is no event of tomorrow");
  });
  it("one that goes on for days counts on each of them, and a party until two in the morning only on its evening", async () => {
    const long = item("event", "Light festival", { category: "Art", choiceTags: [], data: { startsAt: "2026-12-30T10:00:00Z", endsAt: "2027-01-05T22:00:00Z" } });
    const fair = item("event", "Book fair", { category: "Art", choiceTags: [], data: { startsAt: "2027-01-02T09:00:00Z", endsAt: "2027-01-04T18:00:00Z" } });
    const party = item("event", "Party", { category: "Social", choiceTags: [], data: { startsAt: "2027-01-01T20:00:00Z", endsAt: "2027-01-02T02:00:00Z" } });
    const at = async (text: string) => pickAnswers(await read(text), [long, fair, party], (one) => one).rows.map((one) => one.title).sort();
    assert.deepEqual(await at("events tonight"), ["Light festival", "Party"]);
    assert.deepEqual(await at("events tomorrow"), ["Book fair", "Light festival"]);
    assert.deepEqual(await at("events on Sunday"), ["Book fair", "Light festival"]);
    assert.deepEqual(await at("events on 8 January"), []);
  });
  it("only the events of that time answer, and places are not left out by it", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    assert.deepEqual((await answers("events tonight")).titles, ["Jazz in the park"]);
    assert.deepEqual((await answers("bars tonight")).titles, ["The Red Lion", "Zouk"]);
    const open = (await answers("something to do tomorrow")).titles;
    assert.equal(open.includes("Jazz in the park"), false);
    assert.ok(open.includes("Kata"));
    assert.equal((await answers("something to do tonight")).titles[0], "Jazz in the park", "what is on at that time comes first");
  });
});

describe("the city that a question names", () => {
  const where = async (text: string, more = {}) => { const { question, titles } = await answers(text, more); return [question.city, question.cityNamed, titles.length > 0]; };
  it("looks there, and the name is no word to look for", async () => {
    for (const text of ["ramen in Tokyo", "Tokyo ramen", "ramen in tokyo tonight", "best ramen in Tokyo, please"]) assert.deepEqual(await where(text), ["Tokyo", true, true], text);
    assert.deepEqual(await where("Tokyo"), ["Tokyo", true, true]);
    assert.deepEqual(await where("events in Fort Lauderdale"), ["Fort Lauderdale", true, true]);
    assert.deepEqual(await where("Kyoto temples", { db: cities({ registered: ["Kyoto"] }).db }), ["Kyoto", true, true], "a city that is registered and has no places yet");
    assert.deepEqual(await where("Tokyo's best ramen"), ["Tokyo", true, true]);
  });
  it("also one with an everyday word in its name, before the wish and after it", async () => {
    const db = cities({ registered: ["New York", "York", "Cape Town", "Hoi An", "Miami", "Miami Beach"], places: ["New York", "Miami"] }).db;
    for (const [text, city] of [["New York ramen", "New York"], ["ramen New York", "New York"], ["Cape Town restaurants", "Cape Town"], ["Hoi An restaurants", "Hoi An"], ["Miami Beach restaurants", "Miami Beach"], ["restaurants in Miami", "Miami"]] as const) {
      assert.deepEqual(await where(text, { db }), [city, true, true], text);
    }
    const long = `${"something very nice to eat near the old market and the river ".repeat(5)} Tokyo`;
    assert.equal((await where(long))[0], "Tokyo", "and a long question does not lose it");
  });
  it("a wish in another script beside the name stays a wish", async () => {
    const world = [place("一蘭ラーメン渋谷", "food"), place("Womb", "nightlife")];
    for (const text of ["ラーメン Tokyo", "Tokyo ラーメン", "ラーメン in Tokyo"]) {
      const question = await read(text);
      assert.deepEqual([question.city, pickAnswers(question, world, (one) => one).rows.map((one) => one.title)], ["Tokyo", ["一蘭ラーメン渋谷"]], text);
    }
  });
  it("one that has only events or only gems is known as well", async () => {
    for (const more of [{ events: ["Porto"] }, { gems: ["Porto"] }]) assert.deepEqual(await where("events in Porto", { db: cities(more).db }), ["Porto", true, true]);
  });
  it("an area is no city: it stays a word", async () => {
    const temple = ["Rome", false, true];
    assert.deepEqual(await where("temples in Higashiyama", { db: cities({ registered: [["Higashiyama", "neighborhood"]] }).db }), temple);
    assert.deepEqual(await where("temples in Higashiyama", { db: cities({ registered: [["Higashiyama", "district"]] }).db }), temple);
    assert.deepEqual(await where("temples in Higashiyama", { db: cities({ registered: ["Higashiyama"], areas: ["Higashiyama"] }).db }), temple, "also when the register calls it a city");
  });
  it("names the place that it does not know, and tells a question that may be nothing but a name", async () => {
    const told = async (text: string, more = {}) => { const { unknownPlace, onlyUnknownWords } = await read(text, more); return [unknownPlace, onlyUnknownWords]; };
    assert.deepEqual(await told("events in Porto"), ["Porto", false]);
    assert.deepEqual(await told("ramen in the Mandaue area"), ["Mandaue", false]);
    assert.deepEqual(await told("Mandaue"), [null, true]);
    for (const text of ["spa", "temple", "bar", "Bars tonight", "Sights to see", "karaoke", "What should I do?", "quiet", "Find a Buddy", "no museums"]) assert.deepEqual(await told(text), [null, false], text);
    for (const text of ["bars near the beach", "ramen in Tokyo", "bars near me"]) assert.equal((await told(text))[0], null, text);
    assert.deepEqual(await told("ramen in Trastevere", { db: cities({ areas: ["Trastevere"] }).db }), [null, false], "it is an area of this city");
  });
  it("takes no verb and no everyday word for a place that it does not know", async () => {
    const unknown = async (text: string) => (await read(text)).unknownPlace;
    for (const text of ["places to hang out tonight", "where to relax", "things to do in the rain", "hidden gems near the river", "where can I go to read", "somewhere to ponder", "best of the best", "bars in the center"]) assert.equal(await unknown(text), null, text);
    for (const [text, name] of [["events in Porto", "Porto"], ["ramen in the Mandaue area", "Mandaue"], ["visiting Porto", "Porto"], ["trip to Porto", "Porto"], ["bars in Porto, not expensive", "Porto"], ["bars in Porto or museums", "Porto"]] as const) assert.equal(await unknown(text), name, text);
  });
  it("the country behind it is no wish", async () => {
    for (const text of ["ramen in Tokyo, Japan", "ramen in Tokyo Japan", "ramen in Rome, Italy", "ramen in Rome"]) assert.deepEqual(await answers(text).then(({ titles, everyWord }) => [titles, everyWord]), [["Ichiran Ramen", "Noodle House"], true], text);
    assert.equal((await answers("ramen in Tokyo, Osaka")).everyWord, false);
  });
  it("nor is the state, or the city that somebody comes from", async () => {
    const db = () => cities({ registered: ["Tokyo", "Osaka", "Kyoto", "Miami"] }).db;
    const of = async (text: string) => { const question = await read(text, { db: db() }); return [question.city, question.parts.map((part) => part.words.map((word) => word.own.whole[0]).join(" ")).join()]; };
    for (const text of ["ramen in Miami, Florida", "ramen in Miami, FL", "ramen in Miami FL"]) assert.deepEqual(await of(text), ["Miami", "ramen"], text);
    assert.deepEqual(await of("I'm from Osaka, ramen in Tokyo"), ["Tokyo", "ramen"]);
    assert.deepEqual(await of("going from Osaka to Kyoto, ramen"), ["Kyoto", "ramen"]);
    assert.deepEqual(await of("flying from Rome to Tokyo tomorrow, ramen"), ["Tokyo", "ramen"]);
    assert.deepEqual(await of("ramen from Osaka"), ["Osaka", "ramen"]);
  });
  it("finds a city by its own name, also when this cannot be written back from its key", () => {
    for (const name of ["Gießen", "Ærøskøbing", "Xi'an", "İzmir", "St. Gallen", "Washington, D.C.", "Đà Nẵng", "a.b(c)*"]) assert.match(name, new RegExp(cityPattern([name])!, "i"), name);
    assert.match("IZMIR", new RegExp(cityPattern(["İzmir"])!, "i"));
    assert.match("İzmir", new RegExp(cityPattern(["izmir"])!, "i"));
    assert.match("Washington, D.C.", new RegExp(cityPattern(["washington d c"])!, "i"));
  });
  it("asks with an address that is not endless, and leaves out the least likely names", async () => {
    const names = Array.from({ length: 60 }, (_, n) => `aeiou aeiou aeiou ${"abcdefgh"[n % 8]}${"ijklmnop"[Math.floor(n / 8)]}`), pattern = cityPattern(["Tokyo", ...names])!;
    assert.ok(encodeURIComponent(pattern).length < 6_000, String(encodeURIComponent(pattern).length));
    assert.match("Tōkyō", new RegExp(pattern, "i"));
  });
  it("finds a city in every spelling, and no other", () => {
    const finds = (name: string, held: string) => new RegExp(cityPattern([name])!, "i").test(held);
    for (const [name, held] of [["Cebu City", "Cebu"], ["Cebu", "Cebu City"], ["Da Nang", "Đà Nẵng"], ["Đà Nẵng", "DANANG"], ["Ho Chi Minh City", "Hồ Chí Minh"], ["Ho Chi Minh City", "Sài Gòn"], ["Medellin", "Medellín"], ["NYC", "New York City"], ["St. John's", "St Johns"]] as const) {
      assert.equal(finds(name, held), resolveGeoAlias(name) === resolveGeoAlias(held), `${name} / ${held}`);
    }
    for (const [name, held] of [["Cebu", "Cebuano"], ["York", "New York"], ["Cebu", "Mandaue, Cebu"], ["Bali", "Balikpapan"]] as const) assert.equal(finds(name, held), false, `${name} / ${held}`);
    assert.equal(cityPattern(["東京"]), null);
    assert.equal(new RegExp(cityPattern(["a.b(c)*"])!, "i").test("a b c"), true, "nothing that is typed is a pattern");
  });
  it("the city it is asked from needs no read", async () => {
    const { db, asked } = cities();
    assert.deepEqual(await where("ramen in Rome", { db }), ["Rome", true, true]);
    assert.deepEqual(asked, []);
  });
  it("a word that means something else is no city, unless it can only be one", async () => {
    assert.deepEqual(await where("bar"), ["Rome", false, true]);
    assert.deepEqual(await where("nice places"), ["Rome", false, true]);
    assert.deepEqual(await where("events in Nice"), ["Nice", true, true]);
    assert.deepEqual(await where("Nara dreamland ramen", { db: cities({ registered: ["Nara"] }).db }), ["Rome", false, true]);
  });
  it("a traveler who switched chosen cities off is not taken elsewhere", async () => {
    const { question, everyWord } = await answers("ramen in Tokyo", { mayChooseCity: false });
    assert.deepEqual([question.city, question.cityNamed, everyWord], ["Rome", false, false]);
  });
  it("cities that could not be read are told", async () => {
    const unread = new Set<string>();
    await read("karaoke in Tokyo", { db: cities({ broken: true }).db, unread });
    assert.deepEqual([...unread], ["cities"]);
  });
});

describe("a limit and the line under a name", () => {
  it("a limit leaves out the least clear rows", async () => {
    assert.equal(clearestFirst(findAnswers(await read("ramen"), [...WORLD].reverse(), (one) => one))[0]?.title, "Ichiran Ramen");
  });
  it("and keeps as many that have a place as others that have none", async () => {
    const without = Array.from({ length: 5 }, (_, n) => place(`Ramen ${n}`, "food")), placed = place("Noodle bar", "food", undefined, { data: { description: "ramen", lat: 1, lng: 2 } });
    assert.deepEqual(clearestFirst(findAnswers(await read("ramen"), [...without, placed], (one) => one), 2).map((one) => one.title), ["Ramen 0", "Ramen 1", "Noodle bar"]);
  });
  it("goes by what was found while the rows were read, also in a text that is not served", async () => {
    const question = await read("waterfall"), held = gem("Old mill");
    assert.deepEqual(pickAnswers(question, [held], (one) => one).rows, []);
    findAnswers(question, [held], (one) => one, () => ["A small waterfall behind it"]);
    assert.deepEqual(pickAnswers(question, [held], (one) => one).rows, [held]);
  });
  it("says what a row is, and calls no place a hidden gem", () => {
    assert.deepEqual([place("a", "food", "hawker centre"), place("a", "nightlife"), place("a"), place("a", "places", "hidden_gem"), gem("a"), event("a"), event("a", undefined, "event")].map(whatItIs),
      ["Hawker centre", "Nightlife", "Place", "Place", "Hidden gem", "Event, Social", "Event"]);
  });
});
