/**
 * lib/rentBuddyMeetingPlace.ts without a database: when an insert may be sent a
 * second time, and that the place and the notes come apart as they went in. What
 * is stored and what both people are shown is db/rentBuddyMeetingPlace.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddyMeetingPlace.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bookingPlace, chosenMeetingPlace, insertWithMeetingPlace, notesWithMeetingPlace } from "../lib/rentBuddyMeetingPlace.js";

const noColumn = (column: string) => ({ code: "PGRST204", message: `Could not find the '${column}' column of 'rent_buddy_bookings' in the schema cache` });
/** Sends one booking to a table that answers with `errors`, one for each try. */
async function send(place: string | null, notes: string | null, ...errors: unknown[]) {
  const rows: object[] = [];
  const reply = await insertWithMeetingPlace(place, notes, async (kept) => { rows.push(kept); return { error: errors[rows.length - 1] ?? null }; });
  return { rows, error: reply.error };
}

describe("inserting a booking with its place", () => {
  it("sends it once when the column is there", async () => {
    assert.deepEqual(await send("Rossio", "Hello"), { rows: [{ rab_meeting_label: "Rossio", notes: "Hello" }], error: null });
  });

  it("sends it again, with the place in the notes, only when that column is missing", async () => {
    const again = [{ rab_meeting_label: "Rossio", notes: "Hello" }, { notes: "Public meeting place: Rossio\nHello" }];
    assert.deepEqual(await send("Rossio", "Hello", noColumn("rab_meeting_label")), { rows: again, error: null });
    const postgres = { code: "42703", message: 'column "rab_meeting_label" of relation "rent_buddy_bookings" does not exist' };
    assert.deepEqual(await send("Rossio", "Hello", postgres), { rows: again, error: null });
  });

  it("does not repeat a booking that was refused for another reason", async () => {
    for (const error of [noColumn("reviewed_total_minor"), { code: "23505", message: "duplicate key" }, { code: "P0001", message: "booking_terms_changed" }, { message: "fetch failed" }]) {
      const sent = await send("Rossio", "Hello", error);
      assert.deepEqual([sent.rows.length, sent.error], [1, error]);
    }
  });

  it("leaves the label alone for an exact appointment, which has its own", async () => {
    assert.deepEqual((await send(null, "Hello")).rows, [{ notes: "Hello" }]);
    assert.deepEqual((await send(null, null)).rows, [{ notes: null }]);
  });
});

describe("reading the place of a booking", () => {
  it("takes the place and the notes apart again", () => {
    for (const notes of ["Hello", "Two\nlines", "Public meeting place: is what I would like", null]) {
      assert.deepEqual(bookingPlace({ rab_meeting_label: null, notes: notesWithMeetingPlace("Rossio", notes) }), { meetingPlace: "Rossio", notes });
      assert.deepEqual(bookingPlace({ rab_meeting_label: "Rossio", notes }), { meetingPlace: "Rossio", notes });
    }
  });

  it("names no place when there is none", () => {
    for (const notes of ["Hello", "We meet at a Public meeting place: Rossio", null]) {
      const read = bookingPlace({ notes });
      assert.deepEqual([read, "meetingPlace" in read], [{ notes }, false]);
    }
    for (const nothing of [undefined, null, "", " \n ", "\0", 7, { type: "public" }]) assert.equal(chosenMeetingPlace(nothing), null);
  });
});
