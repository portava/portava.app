/**
 * Where the place of a Buddy booking is read from. That it is stored, and that both people
 * get it, is src/test/db/rentBuddyCheckout.db.test.ts, against the real schema.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { insertWithPlace, layoverNotes, placeIn, placeOf } from "../lib/rentBuddyMeetingPlace.js";

describe("the place of a booking", () => {
  it("of a layover is the first line of its notes, and only the server writes that line", () => {
    const layover = (notes: string | null) => placeOf({ category: "layover", notes });
    assert.equal(layover(layoverNotes("Arrivals hall, by the clock", "I land at ten.\nCall me.")), "Arrivals hall, by the clock");
    assert.equal(layover(layoverNotes("Arrivals hall", undefined)), "Arrivals hall");
    assert.deepEqual([layover(null), layover("I land at ten."), layover("Hello\nPublic meeting place: my flat")], [undefined, undefined, undefined]);
    // In any other booking the notes are the traveller's own words. They did not pass the check for a private place.
    assert.equal(placeOf({ category: "city", notes: "Public meeting place: my flat\n" }), undefined);
  });

  it("is the stored one before anything else, and unknown when there is none", () => {
    assert.equal(placeOf({ rab_meeting_label: "Station", category: "layover", notes: layoverNotes("Arrivals hall", "") }), "Station");
    assert.equal(placeOf({ rab_meeting_label: null, category: "city", notes: null }), undefined);
    assert.equal(placeOf({}), undefined);
  });

  it("is a name: an empty one, or only a kind of place, is none, and nothing is asked of the column for it", async () => {
    assert.deepEqual([placeIn("  Station "), placeIn("  "), placeIn({ type: "public" }), placeIn(undefined)], ["Station", null, null, null]);
    const asked: object[] = [];
    await insertWithPlace(null, async (columns) => { asked.push(columns); return { data: null, error: null }; });
    assert.deepEqual(asked, [{}]);
  });
});
