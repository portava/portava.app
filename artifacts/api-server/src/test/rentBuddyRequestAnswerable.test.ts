// When a waiting Buddy request stops being answerable. Live Pulse (its card
// rule), the dashboard request list and the dashboard's pending count must all
// use this one boundary, so a card, the list it opens and the number on the
// dashboard agree, before the request sweeper reaches an expired row.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buddyRequestEnd, buddyRequestOpen, buddyRequestAnswerable } from "../lib/rentBuddyBookingStatus.js";

const NOW = Date.parse("2027-03-10T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const H = 3600 * 1000;

describe("buddyRequestEnd", () => {
  it("is the answer deadline when nothing earlier is known", () => {
    assert.equal(buddyRequestEnd({ expires_at: iso(NOW + H) }), iso(NOW + H));
  });
  it("is the reviewed service start when that comes first", () => {
    assert.equal(buddyRequestEnd({ expires_at: iso(NOW + 48 * H), rab_starts_at: iso(NOW + H) }), iso(NOW + H));
  });
  it("is the deadline when that comes before the service start", () => {
    assert.equal(buddyRequestEnd({ expires_at: iso(NOW + H), rab_starts_at: iso(NOW + 5 * H) }), iso(NOW + H));
  });
  it("ends a date-only service once that date has ended everywhere (UTC-12), never by the viewer's zone", () => {
    assert.equal(buddyRequestEnd({ booking_date: "2027-03-09" }), "2027-03-10T12:00:00.000Z");
    assert.equal(buddyRequestEnd({ booking_date: "2027-03-09", expires_at: iso(NOW + 48 * H) }), "2027-03-10T12:00:00.000Z");
  });
  it("prefers the exact service instant over the date", () => {
    assert.equal(buddyRequestEnd({ booking_date: "2027-03-09", rab_starts_at: iso(NOW + H) }), iso(NOW + H));
  });
  it("has no end when no deadline and no service time are known", () => {
    assert.equal(buddyRequestEnd({}), null);
    assert.equal(buddyRequestEnd({ booking_date: "not a date" }), null);
  });
});

describe("buddyRequestOpen: the boundary", () => {
  const row = { expires_at: iso(NOW) };
  it("is open a millisecond before the end", () => assert.equal(buddyRequestOpen(row, NOW - 1), true));
  it("is closed at the end", () => assert.equal(buddyRequestOpen(row, NOW), false));
  it("is closed after the end", () => assert.equal(buddyRequestOpen(row, NOW + 1), false));
  it("stays open with no known end", () => assert.equal(buddyRequestOpen({}, NOW), true));
});

describe("buddyRequestAnswerable", () => {
  const open = { expires_at: iso(NOW + H) };
  it("answers an open unquoted request", () => assert.equal(buddyRequestAnswerable(open, NOW), true));
  it("withholds an expired one before the sweeper runs", () =>
    assert.equal(buddyRequestAnswerable({ expires_at: iso(NOW - H) }, NOW), false));
  it("withholds one whose service has started", () =>
    assert.equal(buddyRequestAnswerable({ ...open, rab_starts_at: iso(NOW - 1) }, NOW), false));
  it("withholds a retired quote", () =>
    assert.equal(buddyRequestAnswerable({ ...open, rab_quote_version: 1, rab_quote_retired: true }, NOW), false));
  it("withholds a quote this Buddy already accepted", () =>
    assert.equal(buddyRequestAnswerable({ ...open, rab_quote_version: 2, rab_accepted_version: 2 }, NOW), false));
  it("answers a newer quote that replaced an accepted earlier one", () =>
    assert.equal(buddyRequestAnswerable({ ...open, rab_quote_version: 3, rab_accepted_version: 2 }, NOW), true));
});
