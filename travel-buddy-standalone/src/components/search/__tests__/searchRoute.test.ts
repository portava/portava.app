/**
 * Search result → screen. Every route resolveRoute returns must be a screen
 * the app has: the server sends /trip/:id/plan for plans and /language/:x,
 * /interest/:x, /vibe/:x for its static lists, and none of those exist, so
 * tapping such a result opened "This screen doesn't exist".
 *
 * Run: node --import tsx --test src/components/search/__tests__/searchRoute.test.ts
 */
import { test } from 'node:test';
import { URL } from 'node:url';
import assert from 'node:assert/strict'; import { existsSync } from 'node:fs';
import { resolveRoute, taxonomySearchTerm, parseDestinationParams, normaliseCountryCode } from '../searchRoute.ts';
import type { UnifiedSearchResult } from '../../../services/discovery.ts';

function row(type: string, destinationRoute: string | null, title = 'Title'): UnifiedSearchResult {
  return {
    id: `${type}-1`, type, title, subtitle: null, avatarUrl: null, imageUrl: null,
    fallbackInitials: null, locationPreview: null, matchedReason: null, actionState: null,
    privacyState: null, accessState: { canAccess: true }, destinationRoute, metadata: null,
    createdAt: null, startsAt: null,
  };
}

test('a plan opens app/plan/[id] with the trip id, not /trip/:id/plan', () => {
  assert.equal(resolveRoute(row('plans', '/trip/7f1c/plan')), '/plan/7f1c');
  assert.equal(resolveRoute(row('plans', '/trip/7f1c/plan/')), '/plan/7f1c');
});

test('a trip still opens the trip screen', () => {
  assert.equal(resolveRoute(row('trips', '/trip/7f1c')), '/trip/7f1c');
});

test('language, interest and vibe rows search for their word', () => {
  assert.equal(resolveRoute(row('languages', '/language/spanish', 'Spanish')), '/search?q=Spanish');
  assert.equal(resolveRoute(row('interests', '/interest/street%20food', 'Street food')), '/search?q=Street%20food');
  assert.equal(resolveRoute(row('vibes', '/vibe/chill', 'Chill')), '/search?q=Chill');
});

test('taxonomySearchTerm uses the title, else the decoded slug, and is null for entities', () => {
  assert.equal(taxonomySearchTerm(row('languages', '/language/spanish', 'Spanish')), 'Spanish');
  assert.equal(taxonomySearchTerm(row('interests', '/interest/street%20food', '  ')), 'street food');
  assert.equal(taxonomySearchTerm(row('posts', '/post/abc')), null);
  assert.equal(taxonomySearchTerm(row('trips', '/trip/abc/plan')), null);
  assert.equal(taxonomySearchTerm(row('languages', null)), null);
});

test('search resolves profile handles and preserves other supported routes', () => {
  assert.equal(resolveRoute(row('hidden_gems', '/hidden-gem/g1')), '/gems/g1');
  assert.equal(resolveRoute(row('stamps', '/stamps/first-flight')), '/stamps');
  const legacy = row('circles', '/circle/c9');
  assert.equal(resolveRoute(legacy), null);
  assert.equal(resolveRoute({ ...legacy, metadata: { ownerId: 'u9' } }), '/u/u9');
  assert.equal(resolveRoute(row('circles', '/u/u9')), '/u/u9');
  assert.equal(resolveRoute(row('buddies', '/passport/ana')), '/u/ana');
  assert.equal(resolveRoute(row('posts', '/post/p1')), '/post/p1');
  assert.equal(resolveRoute(row('posts', null)), null);
});

// ── Country guides from Search ────────────────────────────────────────────────
function country(title: string, slug: string, code: unknown): UnifiedSearchResult {
  return { ...row('countries', `/country/${slug}`, title), metadata: { lat: null, lng: null, source: 'registry', countryCode: code } };
}

test('a country keeps its kind and authoritative code; the same-named city does not collide with it', () => {
  assert.equal(resolveRoute(country('Singapore', 'singapore', 'SG')), '/destination/singapore?kind=country&cc=SG&country=Singapore');
  assert.equal(resolveRoute(country('Iceland', 'iceland', 'IS')), '/destination/iceland?kind=country&cc=IS&country=Iceland');
  const city = { ...row('cities', '/city/singapore', 'Singapore'), subtitle: 'Singapore' };
  assert.equal(resolveRoute(city), '/destination/singapore?country=Singapore', 'the city link is exactly what it was');
  assert.notEqual(resolveRoute(country('Singapore', 'singapore', 'SG')), resolveRoute(city));
});

test('a country row with no usable code is still a country, with no code — never a guess from its label', () => {
  for (const bad of [null, undefined, '', 'Philippines', 'PHL', 'P', ['PH'], 7]) {
    const r = resolveRoute(country('Philippines', 'philippines', bad));
    assert.equal(r, '/destination/philippines?kind=country&country=Philippines', String(bad));
  }
  assert.equal(normaliseCountryCode(' ph '), 'PH');
});

test('legacy, malformed, repeated and unknown params stay a city page; only kind=country makes a country page', () => {
  assert.deepEqual(parseDestinationParams({ slug: 'lisbon', country: 'Portugal' }), { kind: 'city', slug: 'lisbon', name: 'Lisbon', country: 'Portugal' });
  assert.deepEqual(parseDestinationParams({ slug: 'da-nang' }), { kind: 'city', slug: 'da-nang', name: 'Da Nang', country: null });
  for (const kind of ['Country', 'countries', 'city', '', ['country', 'country'], 'country ']) {
    const t = parseDestinationParams({ slug: 'iceland', kind, cc: 'IS' });
    if (kind === 'country ') assert.equal(t.kind, 'country', 'surrounding whitespace is trimmed');
    else assert.equal(t.kind, 'city', JSON.stringify(kind));
  }
  assert.deepEqual(parseDestinationParams({ slug: 'iceland', kind: 'country', cc: 'is', country: 'Iceland' }), { kind: 'country', slug: 'iceland', name: 'Iceland', countryCode: 'IS' });
  assert.equal((parseDestinationParams({ slug: 'iceland', kind: 'country', cc: 'Iceland' }) as any).countryCode, null);
  assert.equal((parseDestinationParams({ slug: 'iceland', kind: 'country', cc: ['IS'] }) as any).countryCode, null);
  assert.equal(parseDestinationParams({ slug: 'côte-d%27ivoire', kind: 'country', cc: 'CI', country: "Côte d'Ivoire" }).name, "Côte d'Ivoire");
  assert.equal(parseDestinationParams({ slug: ['a', 'b'] }).slug, '', 'a repeated slug is not guessed');
  assert.equal(parseDestinationParams({}).name, 'Destination');
});

test('a catalogue stamp opens the Stamps screen; only an earned stamp id opens /stamp/:id', () => {
  const earned = '0a1b2c3d-1111-4222-8333-444455556666';
  for (const slug of ['first-flight', 'x', `${earned}-x`, `${earned}/edit`]) {
    assert.equal(resolveRoute(row('stamps', `/stamps/${slug}`)), '/stamps', slug);
  }
  assert.equal(resolveRoute(row('stamps', `/stamps/${earned}`)), `/stamp/${earned}`);
  assert.ok(existsSync(new URL('../../../../app/stamps.tsx', import.meta.url)), 'the destination screen exists');
});
