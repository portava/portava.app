/** Pulse: the server repeats the bare handle as the name of an author who shows none; the card must read "@handle". */
import { pulsePostToFeedItem, type PulsePost } from '../pulse.ts';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';

// NOTE: intentionally exhaustive — requireActual would start the real auth client.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null }));

const authorOf = (author: { name: string | null; username: string | null } | null) => pulsePostToFeedItem({
  id: 'p1', authorId: 'u1', author: author && { id: 'u1', avatarUrl: null, ...author }, content: 'Rain', mediaUrls: [], media: [],
  createdAt: '2026-12-01T00:00:00Z', visibility: 'public', tags: [], hashtagUsages: [],
} as unknown as PulsePost).author!;

it.each([
  [{ name: 'lab_ana', username: 'lab_ana' }, '@lab_ana', null],
  [{ name: null, username: 'lab_ana' }, '@lab_ana', null],
  [{ name: 'Ana Reis', username: 'lab_ana' }, 'Ana Reis', '@lab_ana'],
  [null, 'Traveler', null],
])('an author %j is "%s" with the second line %j', (author, first, second) => {
  const shown = authorOf(author);
  expect(shown.name).toBe(first);
  expect(primaryIdentityText(shown)).toBe(first);
  expect(secondaryIdentityText(shown)).toBe(second);
});
