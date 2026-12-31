/** Every reason for which the server refuses a new booking is told as what it is, never as "something went wrong, try again". */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applicationNotice, bookingErrorCopy, changeNotice, classifyBookingRefusal, notAvailableNow, wishRefused } from '../rentABuddyBookingErrors.ts';

const server = (file: string) => readFileSync(fileURLToPath(new URL(`../../../../artifacts/api-server/src/routes/${file}`, import.meta.url).href), 'utf8');
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `${from} ... ${to}`);
  return text.slice(start, end);
};
const generic = bookingErrorCopy('db_error');

/** What the request handler and the check of who may book answer with. */
function refusals(): string[] {
  const handler = between(server('rentABuddy.ts'), 'router.post("/rent-a-buddy/bookings",', 'router.get("/rent-a-buddy/bookings",');
  const access = between(server('rentABuddyRollout.ts'), 'code: "globally_paused"', 'code: "beta_access_required"') + 'code: "beta_access_required"';
  // The checks it shares with the other ways to book: the place, the two people, and whether papers can be checked there.
  const shared = between(server('rentABuddy.ts'), 'async function enforceCityRestrictions(', 'router.post("/rent-a-buddy/bookings",');
  const people = between(server('../lib/rentBuddyKycGate.ts'), 'coverage.status === "unsupported"', '};') + between(server('../lib/rentBuddyKycGate.ts'), 'code: "verification_market_unknown"', '};') + between(server('../lib/rentBuddyIdentityEligibility.ts'), 'canJoinPrivatePlans', 'side: "traveler"');
  const codes = new Set([...`${shared}${handler}`.matchAll(/error: ?["']([a-z_]+)["']/g), ...`${access}${people}`.matchAll(/code: ?["']([a-z_]+)["']/g)].map((m) => m[1]!));
  for (const [, code] of handler.matchAll(/error\?\.message===["']([a-z_]+)["']/g)) codes.add(code!);
  return [...codes].sort();
}

// The request itself is broken, the Buddy or the page is gone, or the case never comes up for a traveller: trying again,
// or the general words, are right.
const GENERAL = ['applications_paused', 'forbidden', 'invalid_payload', 'not_found', 'restrictions_unavailable', 'unauthenticated'];

describe('a refused request for a booking', () => {
  it('is told in its own words', () => {
    const codes = refusals();
    assert.ok(codes.length > 40, `only ${codes.length} codes read`);
    const without = codes.filter((code) => !GENERAL.includes(code) && classifyBookingRefusal(code).body === generic);
    assert.deepEqual(without, []);
  });

  it('never says "try again" about a note that must be changed, and says what trying costs', () => {
    const { kind, body } = classifyBookingRefusal('policy_violation');
    assert.equal(kind, 'failure');
    assert.match(body, /Change the note first/);
    assert.match(body, /can limit your account/);
    assert.doesNotMatch(body, /try again/i);
  });

  it('says for a private meeting place what is wrong, and does not call it our fault or ask to try again', () => {
    for (const code of ['invalid_location', 'public_meetup_required']) {
      const checkout = classifyBookingRefusal(code), elsewhere = bookingErrorCopy(code, 'Could not accept booking.');
      assert.equal(checkout.kind, 'failure');
      assert.match(checkout.body, /public place.*Choose another place/); // the form is still open, with the field
      assert.match(elsewhere, /meeting place of this booking isn't public.*new request with a public place/); // no field there
      for (const words of [checkout.body, elsewhere]) assert.doesNotMatch(words, /try again|our side|_/i);
    }
  });

  it('keeps the words of other pages for the same codes', () => {
    assert.equal(bookingErrorCopy('policy_violation', 'Could not save the offer.'), 'Could not save the offer.');
    assert.equal(classifyBookingRefusal('db_error').body, generic);
  });
});

it("a Buddy page that can't be sent for review is not answered with “try again”", () => {
  for (const code of ['admin_hold', 'invalid_state']) {
    const [title, text] = changeNotice({ ok: false, error: code }, 'Could not submit', 'Please try again.');
    assert.equal(title, 'Could not submit');
    assert.match(text, /Buddy page.*nothing was changed/, code);
    assert.doesNotMatch(text, /try again/i, code);
  }
});

describe('a request that names no Buddy yet', () => {
  it('has words for every reason for which the server does not store it', () => {
    const door = between(server('rentABuddy.ts'), 'export async function bookingCouldFollow(', '\n}\n');
    const access = between(server('rentABuddyRollout.ts'), 'code: "globally_paused"', 'code: "beta_access_required"') + 'code: "beta_access_required"';
    const kyc = server('../lib/rentBuddyKycGate.ts');
    const codes = new Set([...door.matchAll(/(?:error: |refuse\(\d+, )"([a-z_]+)"/g), ...`${access}${kyc}`.matchAll(/code: ?"([a-z_]+)"/g)].map((m) => m[1]!));
    for (const later of ['packages_unavailable', 'cash_balance_paused', 'full_payment_required', 'private_meetup_unavailable']) codes.delete(later); // about a package, the payment or the place: chosen with the booking
    for (const more of ['age_requirement', 'age_verification_unavailable', 'restrictions_unavailable', 'verification_unavailable', 'admin_only']) codes.add(more);
    assert.ok(codes.size > 18, `only ${codes.size} codes read: ${[...codes].join(' ')}`);
    const without = [...codes].filter((code) => !['invalid_payload', 'unauthenticated', 'applications_paused', 'db_error'].includes(code) && wishRefused({ error: code }).body.startsWith(generic));
    assert.deepEqual(without, []);
    for (const code of codes) {
      const { title, body } = wishRefused({ error: code });
      assert.equal(title, 'Request not posted');
      assert.doesNotMatch(body, /_|your booking|this booking|this Buddy/, code); // there is no booking and no Buddy yet
    }
  });
  it('tells an emergency stop from "not ready yet"', () => {
    assert.match(wishRefused({ error: 'feature_disabled', gate: 'disable_rab_bookings' }).body, /paused at the moment/);
    assert.match(wishRefused({ error: 'feature_disabled', gate: 'rent_buddy_enabled' }).body, /isn't available yet/);
  });
});

describe('payouts that are not set up', () => {
  it('are named to the Buddy, honestly and without a page that is not there', () => {
    const [title, text] = changeNotice({ ok: false, error: 'payout_setup_required', httpStatus: 403 }, 'Could not update');
    assert.equal(title, 'Could not update');
    assert.match(text, /Travellers can't book you yet, because your payouts aren't set up/);
    assert.match(text, /no page for setting up payouts yet/);
    assert.doesNotMatch(text, /try again|_/i);
    assert.match(bookingErrorCopy('payout_status_unavailable'), /couldn't check.*try again/);
    assert.equal(notAvailableNow('db_error'), null);
  });
  it('are not named to a traveller, who only hears that this Buddy cannot be booked', () => {
    const { body } = classifyBookingRefusal('buddy_unavailable');
    assert.match(body, /can't be booked at the moment.*choose another one/i);
    assert.doesNotMatch(body, /payout|paid|account/i);
  });
});

it('somebody under 18 who applies hears why, and an age that could not be checked is not that', () => {
  assert.match(applicationNotice({ ok: false, error: 'age_requirement', httpStatus: 403 })[1], /aged 18 and over.*not sent/);
  assert.match(applicationNotice({ ok: false, error: 'age_verification_unavailable', httpStatus: 503 })[1], /couldn't check your age.*try again/);
  assert.equal(applicationNotice({ ok: false, error: 'no_answer', transportFailed: true })[0], 'No reply yet');
});
