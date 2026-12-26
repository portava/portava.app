/**
 * Where the place of a Buddy booking is read from. That it is stored, and that both people
 * get it, is src/test/db/rentBuddyCheckout.db.test.ts, against the real schema.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { migrationContracts } from "../lib/capability/v2MigrationContracts.js";
import { withV2SchemaCapability } from "../lib/capability/v2SchemaCapability.js";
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

  it("is given up only when the database has no column for it, not because the ledger could not be read for a moment", async () => {
    const PLACE = { rab_meeting_label: "Station" }, no = (code: string) => ({ data: null, error: { code, message: "no" } }), yes = { data: { id: "b" }, error: null };
    const stored = async (...answers: any[]) => {
      const asked: object[] = [];
      const r = await insertWithPlace("Station", async (columns) => { asked.push(columns); return answers[asked.length - 1]; });
      return [asked, r.error?.code ?? null];
    };
    assert.deepEqual(await stored(yes), [[PLACE], null]);
    assert.deepEqual(await stored(no("SCHEMA_UNKNOWN"), yes), [[PLACE, PLACE], null], "a moment later it can be read");
    assert.deepEqual(await stored(no("SCHEMA_UNKNOWN"), no("SCHEMA_UNKNOWN"), yes), [[PLACE, PLACE, {}], null], "the booking counts more than the place");
    assert.deepEqual(await stored(no("SCHEMA_MISSING"), yes), [[PLACE, {}], null]);
    assert.deepEqual(await stored(no("23514")), [[PLACE], "23514"], "any other refusal is not answered by leaving the place out");
  });

  it("is not sent to a database that has not had the migration of its column", async () => {
    const [file, checksum] = migrationContracts.find(([, , objects]) => objects.includes("rent_buddy_bookings.rab_meeting_label"))!;
    const send = async (applied: boolean) => {
      const sent: string[] = [];
      const client = withV2SchemaCapability("https://example.test", async (input) => {
        const { pathname } = new URL(String(input));
        sent.push(pathname.split("/").at(-1)!);
        return Response.json(pathname.endsWith("ledger") && applied ? [{ filename: file, checksum }] : []);
      });
      const r = await client("https://example.test/rest/v1/rent_buddy_bookings", { method: "POST", body: JSON.stringify({ city: "Lisbon", rab_meeting_label: "Station" }) });
      return [sent, r.ok];
    };
    assert.equal(file, "4202_rab_quote_consent.sql");
    assert.deepEqual(await send(true), [["schema_migration_ledger", "rent_buddy_bookings"], true]);
    assert.deepEqual(await send(false), [["schema_migration_ledger"], false]);
  });
});
