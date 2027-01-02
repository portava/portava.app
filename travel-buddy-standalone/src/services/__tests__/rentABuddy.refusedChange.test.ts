/** A change that cannot be made whatever is suggested is not told as a matter of the day. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { changeNotice, changeRefusedCopy } from '../rentABuddyBookingErrors.ts';

const textOf = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url).href), 'utf8');
const told = (error: string) => changeNotice({ ok: false, error, httpStatus: 409 }, "That didn't go through", changeRefusedCopy(error, 'Could not send your suggestion.'))[1];

it('only a day that the Buddy has blocked is answered with "Suggest another day"', () => {
  assert.match(told('buddy_unavailable'), /on that day.*Suggest another day/);
  assert.doesNotMatch(told('booking_party_unavailable'), /day|suggest|try again/i);
  assert.match(told('booking_party_unavailable'), /can't be changed at the moment.*still cancel it/);
});

it('the server has a code of its own for a closed page or account', () => {
  const routes = textOf('../../../../artifacts/api-server/src/routes/rentABuddy.ts');
  const check = routes.slice(routes.indexOf('async function changeMayBeMade('));
  assert.match(check, /error: "booking_party_unavailable"/);
  assert.doesNotMatch(check.slice(0, check.indexOf('\n}\n')), /error: "buddy_unavailable"/);
});

it("the list of the Buddy's requests says it in the same words", () => {
  const list = textOf('../../../app/(rent-a-buddy)/buddy-dashboard/requests.tsx');
  assert.match(list, /bookingErrorCopy\(res\.error, changeRefusedCopy\(res\.error, 'Could not send suggestion\.'\)\)/);
});
