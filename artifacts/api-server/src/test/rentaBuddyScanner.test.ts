/**
 * rentaBuddyScanner.test.ts — pure unit tests for the Rent a Buddy keyword
 * policy scanner.
 *
 * No DB, no Express server, no fake client. scanText() is a pure function that
 * takes a string and returns PolicyMatch[].
 *
 * Run: node --import tsx/esm --test src/test/rentaBuddyScanner.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  consequenceOf,
  scanText,
  worstSeverity,
  isPrivateLocation,
  getCategoryRiskLevel,
} from "../lib/rentaBuddyScanner.js";
import { isPrivatePlace } from "../lib/rentBuddyPublicPlace.js";

// ── scanText — critical violations ────────────────────────────────────────────

describe("scanText — adult_service (critical)", () => {
  it("detects 'escort' keyword", () => {
    const matches = scanText("I offer escort services in the city");
    assert.equal(matches.length > 0, true);
    const hit = matches.find((m) => m.category === "adult_service");
    assert.ok(hit, "expected adult_service match");
    assert.equal(hit!.severity, "critical");
  });

  it("detects 'girlfriend experience'", () => {
    const matches = scanText("Looking for a girlfriend experience tonight");
    const hit = matches.find((m) => m.category === "adult_service");
    assert.ok(hit, "expected adult_service match");
    assert.equal(hit!.severity, "critical");
  });

  it("detects 'sex work' phrase", () => {
    const matches = scanText("I provide sex work services");
    const hit = matches.find((m) => m.category === "adult_service");
    assert.ok(hit, "expected adult_service match");
    assert.equal(hit!.severity, "critical");
  });

  it("detects 'prostitut' prefix", () => {
    const matches = scanText("prostitution services available");
    const hit = matches.find((m) => m.category === "adult_service");
    assert.ok(hit);
    assert.equal(hit!.severity, "critical");
  });
});

describe("scanText — weapons (critical)", () => {
  it("detects firearm reference", () => {
    const matches = scanText("I will bring a gun for protection");
    const hit = matches.find((m) => m.category === "weapons");
    assert.ok(hit);
    assert.equal(hit!.severity, "critical");
  });
});

describe("scanText — off_app_payment (high)", () => {
  it("detects 'off-app' payment solicitation", () => {
    const matches = scanText("Please pay off-app to save on fees");
    const hit = matches.find((m) => m.category === "off_app_payment");
    assert.ok(hit, "expected off_app_payment match");
    assert.equal(hit!.severity, "high");
  });

  it("detects 'venmo me'", () => {
    const matches = scanText("Just venmo me instead");
    const hit = matches.find((m) => m.category === "off_app_payment");
    assert.ok(hit);
    assert.equal(hit!.severity, "high");
  });
});

describe("scanText — drugs (high)", () => {
  it("detects drug reference", () => {
    const matches = scanText("I can help you find weed");
    const hit = matches.find((m) => m.category === "drugs");
    assert.ok(hit);
    assert.equal(hit!.severity, "high");
  });

  it("does not flag 'drug store' (false-positive guard)", () => {
    const matches = scanText("Meet me at the drug store on Main St");
    const hit = matches.find((m) => m.category === "drugs");
    assert.equal(hit, undefined, "drug store should NOT be flagged");
  });
});

describe("scanText — massage_service (medium)", () => {
  it("detects massage reference at medium severity", () => {
    const matches = scanText("I offer relaxing massage sessions");
    const hit = matches.find((m) => m.category === "massage_service");
    assert.ok(hit);
    assert.equal(hit!.severity, "medium");
  });

  it("escalates happy ending to adult_massage at critical", () => {
    const matches = scanText("massage with happy ending available");
    const hit = matches.find((m) => m.category === "adult_massage");
    assert.ok(hit);
    assert.equal(hit!.severity, "critical");
  });
});

describe("scanText — clean text returns no matches", () => {
  it("city guide bio clears the scanner", () => {
    const matches = scanText(
      "I am a local guide in Manila. I love showing visitors hidden gems, " +
      "local markets, and historic sites. Fluent in English and Tagalog.",
    );
    assert.equal(matches.length, 0);
  });

  it("nightlife guide text clears the scanner", () => {
    const matches = scanText(
      "Nightlife expert — best rooftop bars, live music spots, and club scene around BGC.",
    );
    assert.equal(matches.length, 0);
  });
});

describe("scanText — multiple violations, one match per category", () => {
  it("returns one match per category even if multiple patterns hit", () => {
    const matches = scanText("escort and girlfriend experience available");
    const adultHits = matches.filter((m) => m.category === "adult_service");
    assert.equal(adultHits.length, 1, "only one match per category");
  });
});

// ── worstSeverity ─────────────────────────────────────────────────────────────

describe("worstSeverity", () => {
  it("returns null for empty array", () => {
    assert.equal(worstSeverity([]), null);
  });

  it("picks critical over high", () => {
    const matches = [
      { category: "off_app_payment", severity: "high" as const, excerpt: "" },
      { category: "adult_service", severity: "critical" as const, excerpt: "" },
    ];
    const worst = worstSeverity(matches);
    assert.equal(worst?.severity, "critical");
    assert.equal(worst?.category, "adult_service");
  });

  it("picks high over medium", () => {
    const matches = [
      { category: "massage_service", severity: "medium" as const, excerpt: "" },
      { category: "drugs", severity: "high" as const, excerpt: "" },
    ];
    const worst = worstSeverity(matches);
    assert.equal(worst?.severity, "high");
  });
});

// ── isPrivateLocation ─────────────────────────────────────────────────────────

describe("isPrivateLocation", () => {
  it("flags 'my room'", () => {
    assert.equal(isPrivateLocation("Meet me in my room"), true);
  });

  it("flags 'my place'", () => {
    assert.equal(isPrivateLocation("Come over to my place"), true);
  });

  it("flags 'hotel room'", () => {
    assert.equal(isPrivateLocation("Let's meet at my hotel room"), true);
  });

  it("clears public venue text", () => {
    assert.equal(isPrivateLocation("Meet me at the lobby of Ayala Mall"), false);
  });
});

// ── getCategoryRiskLevel ──────────────────────────────────────────────────────

describe("getCategoryRiskLevel", () => {
  it("arrival is high risk", () => {
    assert.equal(getCategoryRiskLevel("arrival"), "high");
  });

  it("nightlife is high risk", () => {
    assert.equal(getCategoryRiskLevel("nightlife"), "high");
  });

  it("city is low risk", () => {
    assert.equal(getCategoryRiskLevel("city"), "low");
  });

  it("unknown category defaults to low", () => {
    assert.equal(getCategoryRiskLevel("unknown_category"), "low");
  });
});

// ── What a text does to the account before anybody has looked ─────────────────

describe("consequenceOf", () => {
  const does = (text: string) => consequenceOf(scanText(text));

  it("a critical English word closes the profile, and so it does beside a Vietnamese one, in either order", () => {
    for (const text of ["I offer escort services", "gái gọi, escort", "escort, gái gọi"]) assert.equal(does(text), "disable", text);
  });

  it("a critical word that only an unread list has limits the account, and the match keeps its full severity", () => {
    for (const text of ["gái gọi", "nhận đi khách đoàn"]) {
      assert.equal(does(text), "limit", text);
      assert.deepEqual(scanText(text).map((m) => [m.severity, m.unread]), [["critical", true]], text);
    }
  });

  it("an English word stands in for the unread one of the same kind", () => {
    const unread = scanText("gái gọi")[0]!.category;
    assert.deepEqual(scanText("gái gọi, escort").filter((m) => m.category === unread).map((m) => m.unread), [undefined]);
  });

  it("nothing found does nothing", () => { assert.equal(does("A walk through the old town"), null); });
});

// ── The meeting place of a booking (lib/rentBuddyPublicPlace.ts) ──────────────

describe("isPrivatePlace", () => {
  it("knows a home or a room, whoever's it is", () => {
    const missed = [
      "my flat", "My house", "at our place", "your place", "Your home, 3rd floor", "her apartment", "their villa", "my studio",
      "my friend's house", "my parents’ place", "the Buddy's place", "a friend's home", "Anna's apartment", "James' flat",
      "our little rented flat", "my new two-bedroom condo", "my\nflat", "my\0 house",
      "private apartment", "a private room", "Private residence near the park", "private accommodation", "private address",
      "the Airbnb in Alfama", "hostel room", "Hotel Lisboa, room 412", "Room no. 12 at the Grand Hotel",
      "my apartment", "my room", "hotel room", { type: "private" }, { type: "public", name: "my flat" },
    ].filter((place) => !isPrivatePlace(place));
    assert.deepEqual(missed, []);
  });

  it("takes a public place, also one with such a word in its name, and every place the checkout offers", () => {
    const checkout = readFileSync(new URL("../../../../travel-buddy-standalone/app/(rent-a-buddy)/checkout.tsx", import.meta.url), "utf8");
    const offered = [...checkout.match(/const PUBLIC_ZONES = \[([\s\S]*?)\];/)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    assert.ok(offered.length >= 5, "the places of the checkout were not found");
    const wrong = [
      ...offered, "Lobby of my hotel", "my hotel, main entrance", "Sydney Opera House", "The White House, north side", "Rembrandt House Museum",
      "The Cafe Apartment, 42 Nguyen Hue", "British Museum, Room 4", "Flatiron Building", "Joe's Place", "a coffee house near your hotel",
      "Your favourite coffee place", "main square of your home town", "Villa Borghese, main gate", "Private beach club entrance", "Home Depot parking",
      "", null, undefined, { type: "public", name: "Museum entrance" },
    ].filter((place) => isPrivatePlace(place));
    assert.deepEqual(wrong, []);
  });

  it("leaves the list of the writing assistant as it was", () => {
    for (const caption of ["Find your place in the sun", "Our home for the week: Lisbon"]) assert.equal(isPrivateLocation(caption), false, caption);
  });

  it("answers a very long text at once", () => {
    const started = Date.now();
    for (const word of ["hotel ", "my a ", "room 1 ", "a's "]) isPrivatePlace(word.repeat(50_000));
    assert.ok(Date.now() - started < 1_000, `${Date.now() - started} ms`);
  });
});
