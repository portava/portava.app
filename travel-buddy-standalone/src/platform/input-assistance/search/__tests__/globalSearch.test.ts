/**
 * Phase 3 (Global Search) — gateway ⇄ grouped-row mapping (§13, §43).
 *
 * Pure logic — no React/network — runs under the node:test runner. The
 * discovery types are `type`-only imports, so nothing here loads Supabase.
 */
import { test } from 'node:test';
import { resolveRoute } from '../../../../components/search/searchRoute.ts';
import assert from 'node:assert/strict';

import {
  mapSuggestionsToGroups,
  getSubmitQuery,
  isResolvableRow,
  findSuggestionForRow,
  QUERY_GROUP_TYPE,
} from '../globalSearch.ts';
import type { InputSuggestion } from '../../types/inputSuggestion.ts';
import type { SuggestGroup } from '../../../../services/discovery.ts';

function sug(over: Partial<InputSuggestion> = {}): InputSuggestion {
  return {
    id: over.id ?? Math.random().toString(36).slice(2),
    type: over.type ?? 'entity',
    context: over.context ?? 'global_search',
    label: over.label ?? 'Sky Bar',
    source: over.source ?? 'canonical',
    policyVersion: over.policyVersion ?? 'input-2026-08',
    ...over,
  };
}

function allRows(groups: SuggestGroup[]) {
  return groups.flatMap((g) => g.items);
}

// ── mapping ─────────────────────────────────────────────────────────────────

test('maps entity suggestions into typed groups the panel renders', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ label: 'Sky36', subtitle: 'Da Nang', entityType: 'place', entityId: 'place_sky36' }),
      sug({ label: '@skylar', subtitle: 'Traveler', entityType: 'user', entityId: 'user_skylar' }),
      sug({ label: 'Hidden Rooftop', subtitle: 'Son Tra', entityType: 'hidden_gem', entityId: 'gem_hr' }),
    ],
    'sky',
  );

  const byType = Object.fromEntries(groups.map((g) => [g.type, g]));
  assert.ok(byType.places, 'has a places group');
  assert.equal(byType.places.label, 'Places');
  assert.equal(byType.places.items[0].title, 'Sky36');
  assert.equal(byType.places.items[0].subtitle, 'Da Nang');
  // Place route is synthesised in the backend convention resolveRoute understands.
  assert.equal(byType.places.items[0].destinationRoute, '/place/place_sky36');

  assert.ok(byType.travelers, 'has a people group');
  assert.equal(byType.travelers.label, 'People');
  assert.equal(byType.travelers.items[0].destinationRoute, '/passport/user_skylar');

  assert.ok(byType.hidden_gems, 'has a hidden gems group');
  assert.equal(byType.hidden_gems.items[0].destinationRoute, '/hidden-gem/gem_hr');
});

test('prefers a gateway-provided UI-ready destination.route over the synthesised one', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({
        label: 'Da Nang',
        entityType: 'city',
        entityId: 'city_da_nang',
        destination: { route: '/destination/da-nang?country=Vietnam', entityType: 'city' },
      }),
    ],
    'da',
  );
  assert.equal(groups[0].items[0].destinationRoute, '/destination/da-nang?country=Vietnam');
});

test('derives entity identity from an open_entity action when top-level ids are absent', () => {
  const groups = mapSuggestionsToGroups(
    [sug({ label: 'Bangkok', type: 'action', action: { type: 'open_entity', entityType: 'city', entityId: 'city_bkk' } })],
    'bang',
  );
  assert.equal(groups[0].type, 'cities');
  assert.equal(groups[0].items[0].destinationRoute, '/city/city_bkk');
});

// ── "SEARCH FOR …" query completions (§13) ───────────────────────────────────

test('query completions become a trailing "Search for" group carrying submitQuery', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ label: 'Sky36', entityType: 'place', entityId: 'place_sky36' }),
      sug({ id: 'c1', type: 'completion', label: 'sky nightlife' }),
      sug({ id: 'c2', type: 'completion', label: 'sky bars near me', action: { type: 'submit_search', query: 'sky bars near me' } }),
    ],
    'sky',
  );

  // Entity groups sort before the query group (§9 canonical-first).
  assert.equal(groups[groups.length - 1].type, QUERY_GROUP_TYPE);
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE)!;
  assert.equal(q.label, 'Search for');
  assert.equal(q.items.length, 2);
  assert.equal(q.items[0].title, 'sky nightlife');
  assert.equal(getSubmitQuery(q.items[0]), 'sky nightlife');
  assert.equal(getSubmitQuery(q.items[1]), 'sky bars near me');
  // Query rows never carry a route — they submit, not open.
  assert.equal(q.items[0].destinationRoute, null);
});

test('drops a completion that just repeats the typed query (avoids duplicating the always-first row)', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ id: 'c1', type: 'completion', label: 'Sky' }), // == typed "sky" after folding
      sug({ id: 'c2', type: 'completion', label: 'sky nightlife' }),
    ],
    'sky',
  );
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE);
  assert.ok(q);
  assert.deepEqual(q!.items.map((i) => getSubmitQuery(i)), ['sky nightlife']);
});

test('treats a recent/personalized search string (no entity) as a submit row', () => {
  const groups = mapSuggestionsToGroups(
    [sug({ id: 'r1', type: 'recent', label: 'rooftop bars', replacementText: 'rooftop bars' })],
    'roof',
  );
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE)!;
  assert.equal(getSubmitQuery(q.items[0]), 'rooftop bars');
});

test('G229: the server\'s previous-successful-search row (recent + submit_search) is a "Search for" row that runs THAT search', () => {
  // The exact shape lib/inputAssistance/previousQueries.ts serves.
  const groups = mapSuggestionsToGroups(
    [sug({ id: 'global_search:previous_query:rooftop bars bangkok', type: 'recent', source: 'recent', label: 'rooftop bars bangkok',
      replacementText: 'rooftop bars bangkok', action: { type: 'submit_search', query: 'rooftop bars bangkok' }, reason: 'You searched this before' })],
    'roof',
  );
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE)!;
  assert.equal(q.items.length, 1);
  assert.equal(q.items[0]!.title, 'rooftop bars bangkok');
  assert.equal(getSubmitQuery(q.items[0]!), 'rooftop bars bangkok');
});

// ── no-dead-rows invariant (§13) ─────────────────────────────────────────────

test('NO DEAD ROWS: every emitted row resolves to an entity route OR a submit query', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ label: 'Sky36', entityType: 'place', entityId: 'place_sky36' }),
      sug({ label: '@skylar', entityType: 'user', entityId: 'user_skylar' }),
      sug({ id: 'c1', type: 'completion', label: 'sky nightlife' }),
      // Dead candidate: no route, no query, no entity id → must be dropped.
      sug({ id: 'x1', type: 'entity', label: '', entityType: 'place' }),
      // Dead candidate: action with no submit query and no resolvable entity.
      sug({ id: 'x2', type: 'action', label: 'Do a thing', action: { type: 'drop_pin' } }),
    ],
    'sky',
  );

  const rows = allRows(groups);
  assert.ok(rows.length >= 3, 'the resolvable rows survive');
  for (const row of rows) {
    assert.ok(
      isResolvableRow(row),
      `row "${row.title}" (${row.type}) must be resolvable (route or submitQuery)`,
    );
  }
  // The two dead candidates never made it into any group.
  assert.equal(rows.some((r) => r.id === 'x1' || r.id === 'x2'), false);
});

// ── degrade path (§38) ────────────────────────────────────────────────────────

test('DEGRADE: empty suggestions → empty groups (hook then keeps the legacy list, no throw)', () => {
  assert.deepEqual(mapSuggestionsToGroups([], 'sky'), []);
  // @ts-expect-error — defensively tolerant of a nullish list (never throws).
  assert.deepEqual(mapSuggestionsToGroups(undefined, 'sky'), []);
});

test('DEGRADE: an all-dead-rows response yields no groups, so the caller falls back', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ id: 'x1', type: 'entity', label: 'No identity' }), // no entityId → no route
      sug({ id: 'x2', type: 'action', label: 'Pin', action: { type: 'drop_pin' } }),
    ],
    'sky',
  );
  assert.deepEqual(groups, []);
});

test('does not throw on malformed / partial suggestions', () => {
  assert.doesNotThrow(() => {
    mapSuggestionsToGroups(
      [
        // Missing subtitle/reason/destination — all optional.
        sug({ label: 'Trip to Hue', entityType: 'trip', entityId: 't1' }),
        // Completion with only a label.
        sug({ type: 'completion', label: 'hue food' }),
      ],
      '',
    );
  });
});

// ── ordering + helpers ────────────────────────────────────────────────────────

test('orders entity groups canonical-first with the query group always last', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ id: 'q', type: 'completion', label: 'paris nightlife' }),
      sug({ label: 'A Place', entityType: 'place', entityId: 'p1' }),
      sug({ label: 'Paris', entityType: 'city', entityId: 'c1' }),
    ],
    'par',
  );
  assert.deepEqual(groups.map((g) => g.type), ['cities', 'places', QUERY_GROUP_TYPE]);
});

test('getSubmitQuery returns null for entity rows and the query for completion rows', () => {
  const groups = mapSuggestionsToGroups(
    [
      sug({ label: 'Paris', entityType: 'city', entityId: 'c1' }),
      sug({ type: 'completion', label: 'paris cafes' }),
    ],
    'par',
  );
  const city = groups.find((g) => g.type === 'cities')!.items[0];
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE)!.items[0];
  assert.equal(getSubmitQuery(city), null);
  assert.equal(getSubmitQuery(q), 'paris cafes');
});

// ── §21 smart actions are lifted to the action lane, NOT the search groups ─────

test('an add_to_trip row is NOT rendered as a city entity row (it dispatches, not navigates)', () => {
  // The gateway's add_to_trip row carries a /city route + city identity, which
  // would otherwise mis-map to a "cities" entity row that navigates to the city
  // page. It must be skipped here so the action-chip lane owns it.
  const groups = mapSuggestionsToGroups(
    [
      sug({ label: 'Bangkok', entityType: 'city', entityId: 'c_real' }), // a real city entity
      sug({
        id: 'add',
        type: 'action',
        label: 'Add Bangkok to your trip',
        entityType: 'city',
        entityId: 'c_bkk',
        subtitle: 'Thailand',
        action: { type: 'add_to_trip', entityId: 'c_bkk' },
        destination: { route: '/city/bangkok', entityType: 'city', entityId: 'c_bkk' },
      }),
    ],
    'bang',
  );
  const allIds = allRows(groups).map((r) => r.id);
  assert.equal(allIds.includes('add'), false, 'the add_to_trip row is not in any search group');
  assert.equal(allIds.includes('c_real'), true, 'the real city entity still renders');
  // Only the real city entity group survives — no duplicate "cities" row for the action.
  const cities = groups.find((g) => g.type === 'cities');
  assert.equal(cities!.items.length, 1);
});

// ── staged / sequenced rows render in order (§18 sequence) ────────────────────

test('sequenced stage rows (submit_search) render as ordered "Search for" rows', () => {
  // buildSequencedRows emits one submit_search row per stage, in order; the
  // mapper must preserve that order within the query group.
  const groups = mapSuggestionsToGroups(
    [
      sug({ id: 's1', type: 'action', label: '1. Dinner', action: { type: 'submit_search', query: 'dinner' } }),
      sug({ id: 's2', type: 'action', label: '2. Nightlife', action: { type: 'submit_search', query: 'nightlife' } }),
      sug({ id: 's3', type: 'action', label: '3. Late-night food', action: { type: 'submit_search', query: 'late night food' } }),
    ],
    'dinner then drinks then food',
  );
  const q = groups.find((g) => g.type === QUERY_GROUP_TYPE)!;
  assert.deepEqual(q.items.map((i) => getSubmitQuery(i)), ['dinner', 'nightlife', 'late night food']);
  assert.deepEqual(q.items.map((i) => i.title), ['1. Dinner', '2. Nightlife', '3. Late-night food']);
});

// ── §35 round-trip: a mapped row must lead back to its originating suggestion ──
//
// The search screen's pick handler receives a `UnifiedSearchResult`, which drops
// `entityType`. Without this round-trip an accepted global_search row cannot be
// recorded as selection memory — the defect the re-audit found on this surface.

test('findSuggestionForRow recovers the originating suggestion for an entity row', () => {
  const s = sug({ label: 'Bangkok', entityType: 'city', entityId: 'city_bangkok' });
  const rows = allRows(mapSuggestionsToGroups([s], 'bang'));
  const entityRow = rows.find((r) => r.title === 'Bangkok');
  assert.ok(entityRow, 'the entity row must be mapped');
  assert.equal(findSuggestionForRow([s], entityRow!), s);
});

test('findSuggestionForRow recovers the originating suggestion for a query-completion row', () => {
  const s = sug({
    id: 'gs:completion:rooftop bars',
    type: 'completion',
    label: 'Search "rooftop bars"',
    action: { type: 'submit_search', query: 'rooftop bars' },
  });
  const rows = allRows(mapSuggestionsToGroups([s], 'roof'));
  const queryRow = rows.find((r) => getSubmitQuery(r) === 'rooftop bars');
  assert.ok(queryRow, 'the completion row must be mapped');
  assert.equal(findSuggestionForRow([s], queryRow!), s);
});

test('findSuggestionForRow returns null for a row that did not come from the gateway', () => {
  const s = sug({ label: 'Bangkok', entityType: 'city', entityId: 'city_bangkok' });
  assert.equal(findSuggestionForRow([s], { id: 'legacy-row-42' }), null);
  assert.equal(findSuggestionForRow([s], { id: '' }), null);
  assert.equal(findSuggestionForRow([s], null), null);
  assert.equal(findSuggestionForRow(null, { id: 'city_bangkok' }), null);
});

// PR-D2-11 (lead ruling 2026-10-08, census G82): an experience row lands in the
// group the panel labels "Experiences", as a resolvable submit row carrying its
// scoped query — even when that query repeats the typed text.
test('PR-D2-11: an experience row is a submit row under "Experiences", never "Search for"', () => {
  const exp = sug({
    id: 'global_search:semantic:experience', type: 'action', label: 'Rooftop Bar · tonight', source: 'local',
    action: { type: 'submit_search', query: 'rooftop bar tonight' }, structuredValue: { kind: 'experience', category: 'rooftop_bar' },
  });
  for (const typed of ['rooftop nightlife tonight', 'rooftop bar tonight']) {
    const groups = mapSuggestionsToGroups([exp], typed);
    assert.deepEqual(groups.map((g) => [g.type, g.label]), [['events', 'Experiences']], typed);
    const row = groups[0]!.items[0]!;
    assert.equal(getSubmitQuery(row), 'rooftop bar tonight');
    assert.ok(isResolvableRow(row));
    assert.equal(findSuggestionForRow([exp], row), exp);
  }
  // Without the marker the same row is an ordinary "Search for" completion.
  const plain = sug({ ...exp, structuredValue: { category: 'rooftop_bar' } });
  assert.deepEqual(mapSuggestionsToGroups([plain], 'x').map((g) => g.type), [QUERY_GROUP_TYPE]);
});

// ── Country guides from Search: input assistance keeps the country kind ───────
test('a country suggestion carries the server code through to the guide route; a city of the same name does not', () => {
  const mk = (id: string, entityType: 'country' | 'city', route: string, countryCode?: string): InputSuggestion => ({
    id, type: 'entity', context: 'global_search', label: 'Singapore', entityType, entityId: id,
    action: { type: 'open_entity', entityType, entityId: id },
    destination: { route, entityType, entityId: id, ...(countryCode ? { countryCode } : {}) },
  } as InputSuggestion);
  const groups = mapSuggestionsToGroups([
    mk('country:singapore', 'country', '/country/singapore', 'SG'),
    mk('city:singapore', 'city', '/city/singapore'),
  ], 'sing');
  const items = groups.flatMap((g) => g.items);
  const c = items.find((i) => i.type === 'countries')!;
  const city = items.find((i) => i.type === 'cities')!;
  assert.deepEqual(c.metadata, { source: 'registry', countryCode: 'SG' });
  assert.equal(resolveRoute(c), '/destination/singapore?kind=country&cc=SG&country=Singapore');
  assert.equal(resolveRoute(city), '/destination/singapore');
});

test('a country suggestion with a missing or malformed code gets no code key (never a guess)', () => {
  for (const code of [undefined, 'Singapore', 'S', '12']) {
    const groups = mapSuggestionsToGroups([{
      id: 'country:singapore', type: 'entity', context: 'global_search', label: 'Singapore', entityType: 'country', entityId: 'singapore',
      action: { type: 'open_entity', entityType: 'country', entityId: 'singapore' },
      destination: { route: '/country/singapore', entityType: 'country', ...(code ? { countryCode: code } : {}) },
    } as InputSuggestion], 'sing');
    const c = groups.flatMap((g) => g.items)[0];
    assert.equal(c.metadata, null, String(code));
    assert.equal(resolveRoute(c), '/destination/singapore?kind=country&country=Singapore');
  }
});

test('a plan needs its parent trip route, the item ID alone cannot open the trip', () => {
  const plan = sug({ label: 'Sky trip', entityType: 'plan', entityId: 'item-1' });
  assert.equal(allRows(mapSuggestionsToGroups([plan], 'sky')).length, 0);
  const [row] = allRows(mapSuggestionsToGroups([
    { ...plan, destination: { route: '/trip/trip-1/plan', entityType: 'plan', entityId: 'item-1' } },
  ], 'sky'));
  assert.equal(resolveRoute(row), '/plan/trip-1');
});

test('a buddy suggestion without a handle resolves through the user profile', () => {
  const [row] = allRows(mapSuggestionsToGroups([
    sug({ label: 'Sky', entityType: 'buddy', entityId: 'user-1' }),
  ], 'sky'));
  assert.equal(resolveRoute(row), '/u/user-1');
});
