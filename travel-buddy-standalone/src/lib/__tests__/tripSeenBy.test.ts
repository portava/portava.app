/** Who can see a trip, in the same words on every page. Run: node --import tsx/esm --test src/lib/__tests__/tripSeenBy.test.ts */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { tripSeenBy } from '../tripSeenBy.ts';

it('says who sees a trip, and never only "Buddies" or "Invite"', () => {
  assert.deepEqual(['public', 'buddies', 'invite', 'private'].map(tripSeenBy), ['Public', 'Buddies only', 'Invite only', 'Private']);
});

it('a value that nobody here knows keeps its own name and is not called private', () => {
  assert.equal(tripSeenBy('followers_only'), 'Followers only');
  assert.equal(tripSeenBy('constructor'), 'Constructor');
  assert.equal(tripSeenBy(null), '');
});
