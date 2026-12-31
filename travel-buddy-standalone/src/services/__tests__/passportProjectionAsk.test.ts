/**
 * passportProjectionAsk: when a question about a Passport that got no answer may be put again.
 *
 * What was shown stays for as long as a question waits, and that was never longer than ten seconds. Putting it again
 * must not make it longer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_LIMIT_MS, askAgainAfter, nobodyAnswered, noInCard, noInStatus, readsPageAgain, timeLeft } from '../passportProjectionAsk.ts';

const at = Date.parse('2026-12-31T03:00:00Z');

test('a connection that stays away is asked a few times, and never past the ten seconds', () => {
  const asked = [0];
  for (let now = at, tries = 1; ; tries += 1) {
    const pause = askAgainAfter(at, now, tries);
    if (pause === null) break;
    now += pause;
    asked.push(now - at);
    assert.ok(asked.length < 10, 'it must come to an end');
  }
  assert.deepEqual(asked, [0, 1_500, 4_500, 8_500]);
  assert.equal(ASK_LIMIT_MS, 10_000);
});

test('a question that waited for its whole time is not put again', () => {
  assert.equal(askAgainAfter(at, at + ASK_LIMIT_MS, 1), null);
  assert.equal(askAgainAfter(at, at + ASK_LIMIT_MS + 60_000, 1), null);
  // Too late for an answer to arrive.
  assert.equal(askAgainAfter(at, at + 8_000, 1), null);
});

test('a clock that was moved ends it, and never makes it longer', () => {
  assert.equal(askAgainAfter(at, at - 1, 1), null);
  assert.equal(askAgainAfter(at, at - 3_600_000, 1), null);
  assert.equal(askAgainAfter(NaN, at, 1), null);
});

test('the later question gets only what is left of the time', () => {
  assert.equal(timeLeft(at, at), 10_000);
  assert.equal(timeLeft(at, at + 8_500), 1_500);
  assert.equal(timeLeft(at, at + 20_000), 0);
  assert.equal(timeLeft(at, at - 5_000), 0);
});

test('only a missing answer is one: whatever the phone or the app refused by itself is not', () => {
  assert.equal(nobodyAnswered(new TypeError('Network request failed')), true);
  assert.equal(nobodyAnswered(new TypeError('Failed to fetch')), true);
  assert.equal(nobodyAnswered(new Error('Request timed out. Try again.')), true);
  for (const no of [new Error('API request redirected.'), new Error('This request ended. Reopen the item and try again.'),
    new Error('Request cancelled.'), new Error('Invalid API endpoint.'), new SyntaxError('Unexpected token < in JSON'), null, 'Network request failed']) {
    assert.equal(nobodyAnswered(no), false, String(no));
  }
});

test('a no is an answer about this login or this Passport, never a server that is broken, busy or cannot check', () => {
  assert.deepEqual([200, 400, 408, 429, 500, 502, 503, 504].map(noInStatus), Array(8).fill(null));
  assert.deepEqual([401, 403, 404, 410].map(noInStatus), ['login', 'login', 'gone', 'gone']);
});

test('a card that is closed says why, and a reason nobody knows is the strictest one', () => {
  assert.deepEqual(['blocked', 'private', 'account_unavailable', 'something new', undefined].map((reason) => noInCard({ reason })), ['blocked', 'private', 'gone', 'blocked', 'blocked']);
  assert.equal(noInCard(true), 'blocked');
});

const EVERY = ['blocked', 'private', 'gone', 'login'] as const;
test('every no takes the page away when the Passport had been read before it', () => {
  for (const no of EVERY) for (const answered of [null, ...EVERY]) assert.equal(readsPageAgain({ no, answered, readSince: true }), true, `${no} after ${answered}`);
});

test('the same no is not asked about twice, so the page is not read in circles', () => {
  for (const no of EVERY) assert.equal(readsPageAgain({ no, answered: no, readSince: false }), false, no);
});

test('a block and an account that is gone count at once; a public page may stand beside the other two for good', () => {
  for (const answered of [null, 'private', 'login'] as const) {
    assert.equal(readsPageAgain({ no: 'blocked', answered, readSince: false }), true, 'blocked while it was opened, or after another no');
    assert.equal(readsPageAgain({ no: 'gone', answered, readSince: false }), true);
  }
  assert.equal(readsPageAgain({ no: 'private', answered: null, readSince: false }), false);
  assert.equal(readsPageAgain({ no: 'login', answered: null, readSince: false }), false);
});

test('nothing happens without a no', () => {
  for (const answered of [null, ...EVERY]) for (const readSince of [true, false]) assert.equal(readsPageAgain({ no: null, answered, readSince }), false);
});

test('a sign-in that could not be checked is a missing answer too: the login stays', async () => {
  const { markSignInMissing } = await import('../signInMissing.ts');
  assert.equal(nobodyAnswered(markSignInMissing(new Error('Sign in again to continue.'))), true);
});
