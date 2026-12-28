/** Every reason for which the server refuses the review of a Buddy booking is told as what it is, never as "something went wrong, try again". */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bookingErrorCopy } from '../rentABuddyBookingErrors.ts';

const server = readFileSync(fileURLToPath(new URL('../../../../artifacts/api-server/src/routes/rentABuddy.ts', import.meta.url).href), 'utf8');
const generic = bookingErrorCopy('db_error');
// The booking is gone or somebody else's, or the app sent no rating, which the form does not let happen.
const GENERAL = ['forbidden', 'invalid_payload', 'not_found'];

describe('a refused review of a Buddy booking', () => {
  it('is told in its own words', () => {
    const start = server.indexOf('router.post("/rent-a-buddy/bookings/:bookingId/review",'), end = server.indexOf('\nrouter.', start + 10);
    assert.ok(start > 0 && end > start);
    const codes = [...new Set([...server.slice(start, end).matchAll(/error: ?"([a-z_]+)"/g)].map((m) => m[1]!)), 'precondition_unavailable', 'feature_disabled'];
    assert.ok(codes.includes('verified_segment_required') && codes.includes('already_reviewed'), codes.join());
    assert.deepEqual(codes.filter((code) => !GENERAL.includes(code) && bookingErrorCopy(code) === generic), []);
  });

  it('invites another try only where it can help', () => {
    for (const code of ['verified_segment_required', 'already_reviewed']) assert.doesNotMatch(bookingErrorCopy(code), /try again|our side/i, code);
    assert.match(bookingErrorCopy('review_not_anonymous'), /who wrote the review.*Nothing was saved.*Public/);
    assert.match(bookingErrorCopy('precondition_unavailable'), /nothing was changed\. Please try again/);
  });

  it('CONTROL: a screen that can say what could not be read keeps its own sentence', () => {
    assert.equal(bookingErrorCopy('precondition_unavailable', 'The refund could not be read.'), 'The refund could not be read.');
    assert.equal(bookingErrorCopy('db_error'), generic);
  });
});
