import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, recordVisit, publicLink, retention, normalizePreferences, rankSponsored, possibleBooking,
  validDay, quoteAmount, securePage } from '../browserTools.ts';

const now = Date.parse('2026-12-29T10:00:00Z');
const restaurant = 'https://example.org/menu?person=1234#private';

test('no visits or interests by default', () => {
  assert.deepEqual(recordVisit(defaults(), restaurant, 'Restaurant', now), defaults());
});
test('URLs are minimized before storage and invalid destinations cannot be restored', () => {
  assert.equal(publicLink(restaurant), 'https://example.org/menu');
  for (const link of ['data:text/html,bad', 'http://example.org', 'https://user:pass@example.org',
    'https://example.org/login', 'https://example.org/order/123', 'https://example.org/receipt.pdf',
    'https://example.org/booking-confirmation', 'https://example.org/reset/a', 'https://example.org/id/123456',
    'https://example.org/invite/abc', 'https://example.org/%66oo', 'https://127.0.0.1/a']) assert.equal(publicLink(link), null, link);
  assert.equal(securePage('https://rumazi.com/trip/77'), null);
});
test('history deduplicates, expires after 30 days and can be deleted independently', () => {
  const first = recordVisit({ ...defaults(), history: true, ads: true }, restaurant, 'Cafe', now);
  const second = recordVisit(first, 'https://example.org/menu', 'Lunch', now + 1);
  assert.deepEqual(second.visits, [{ url: 'https://example.org/menu', at: now + 1 }]);
  assert.deepEqual(second.interests, { food: now });
  assert.deepEqual(normalizePreferences({ ...second, ads: false }, now + 1).interests, {});
  assert.deepEqual(normalizePreferences({ ...second, history: false }, now + 1).visits, []);
  assert.deepEqual(normalizePreferences(second, now + retention + 1).visits, []);
  assert.deepEqual(normalizePreferences(second, now + retention + 1).interests, {});
});
test('only paid slots move and history is unnecessary for opt-in sponsored ranking', () => {
  const items = [{ label: 'Hotel', promotionLabel: 'Sponsored' }, { label: 'Organic' },
    { label: 'Restaurant', promotionLabel: 'Sponsored' }, { label: 'Cafe', promotionLabel: 'Owner-supplied' }];
  const prefs = recordVisit({ ...defaults(), ads: true }, restaurant, 'Restaurant', now);
  assert.deepEqual(prefs.visits, []);
  assert.deepEqual(rankSponsored(items, prefs, now), [items[2], items[1], items[0], items[3]]);
  assert.deepEqual(rankSponsored(items, defaults(), now), items);
  assert.deepEqual(rankSponsored(items, prefs, now + retention), items);
});
test('trusted origins must match an exact HTTPS origin, never a path or credential', () => {
  assert.deepEqual(normalizePreferences({ trusted: ['https://example.org', 'http://example.org', 'https://example.org/path',
    'https://other:pass@example.org', 'javascript:bad'] }).trusted, ['https://example.org']);
});
test('booking suggestions exclude cancelled, failed and pending reservations', () => {
  assert.equal(possibleBooking('Reservation confirmed', restaurant), true);
  assert.equal(possibleBooking('Ticket', 'https://a.org/booking-confirmation'), true);
  for (const word of ['Cancelled', 'Pending', 'Failed']) assert.equal(possibleBooking(word + ' booking confirmation', restaurant), false);
  assert.equal(possibleBooking('Menu', restaurant), false);
  assert.ok(validDay('2028-02-29'));
  assert.ok(!validDay('2026-02-29'));
});
test('currency estimates require a matching pair and fresh, positive rate', () => {
  const data = { base: 'VND', quote: 'USD', rate: 0.00004, date: '2026-12-28' };
  const quote = (override: object, price = '100000') => quoteAmount({ ...data, ...override }, price, 'VND', 'USD', now);
  assert.deepEqual(quote({}), { total: 4, date: data.date });
  for (const bad of [{ rate: 0 }, { rate: -1 }, { rate: Infinity }, { quote: 'EUR' }, { base: 'THB' },
    { date: '2026-11-01' }, { date: '2027-01-01' }]) assert.equal(quote(bad), null);
  for (const price of ['1,200', '1e5', '-2', '3.456.1', '']) assert.equal(quote({}, price), null);
});

import { visiblePrices } from '../browserTools.ts';
test('recognizes explicit prices without guessing between dollar or yen currencies', () => {
  assert.deepEqual(visiblePrices('Menu 125.000 ₫ or USD 5.25, $5.00 and ¥30, THB 150'), [
    { amount: '125000', currency: 'VND' }, { amount: '5.25', currency: 'USD' }, { amount: '150', currency: 'THB' },
  ]);
});
