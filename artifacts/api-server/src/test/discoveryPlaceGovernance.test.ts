import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeFakeClient, startRouter, call, type RouterHarness } from './telegraphCertificationHarness.js';
import { _setTestClient, _clearTestClient } from '../lib/http.js';
import reviewsRouter from '../routes/reviews.js';
import collectionsRouter from '../routes/collections.js';
import tagsRouter from '../routes/tags.js';
import hashtagsRouter from '../routes/hashtags.js';
import tripsExpansionRouter from '../routes/trips-expansion.js';
import pulseRouter from '../routes/pulse.js';
import { governDiscoveryPlaces, readDiscoveryPlaceFacts, readPlaceInteractionVisibility } from '../lib/discoveryPlaceGovernance.js';
import { applyGemPrivacy, applyGemPrivacyBatch } from '../services/hiddenGems/HiddenGemPrivacyGuard.js';
import { readMemberGeography, servableMembers } from '../services/trails/TrailService.js';
import { readDiscoveryCandidatesForViewer } from '../lib/discoveryCandidate.js';
import { shareableFor } from '../services/telegraph/shareables.js';
import { filterMapPlaceGovernance } from '../lib/mapPlaceGovernance.js';

const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const canonical = (n: number, extra: Record<string, unknown> = {}) => ({ id: id(n), status: 'active', name: `Place ${n}`, latitude: 38.71, longitude: -9.13, primary_category: 'cafe', ...extra });
const community = (n: number) => ({ id: id(n), status: 'active', name: `Community ${n}`, lat: 38.71, lng: -9.13 });
const member = (n: number) => ({ id: id(n + 100), source_type: 'place', source_id: id(n), contributor_id: null } as any);

describe('Discovery current canonical moderation at public boundaries', () => {
  it('rechecks cached IDs on every call and cannot use a curated shadow after withholding', async () => {
    const db = makeFakeClient({ places: [canonical(1)], discovery_places: [community(1), community(2)] });
    const rows = [`db/${id(1)}`, `db/${id(2)}`, 'osm/node/1'];
    assert.deepEqual((await governDiscoveryPlaces(db, rows, value => value)).rows, rows);
    db._store.places![0]!.moderation_status = 'withheld';
    assert.deepEqual((await governDiscoveryPlaces(db, rows, value => value)).rows, rows.slice(1));
    assert.deepEqual((await readDiscoveryPlaceFacts(db, [id(1), id(2)]))?.map(row => row.id), [id(2)]);
  });
  it('reads canonical coordinates/categories and prefers them to a same-ID community row', async () => {
    const db = makeFakeClient({ places: [canonical(1)], discovery_places: [community(1), community(2)] });
    const rows = await readDiscoveryPlaceFacts(db, [id(1), id(2)]);
    const place = rows!.find(row => row.id === id(1))!;
    assert.equal(place.name, 'Place 1'); assert.equal(place.lat, 38.71); assert.equal(place.category, 'cafe'); assert.equal(place.submitted_by, null);
    assert.equal(rows!.length, 2);
  });
  it('refuses inactive canonical shadows and never fabricates a missing source', async () => {
    const db = makeFakeClient({ places: [canonical(1, { status: 'closed' })], discovery_places: [community(1)] });
    assert.deepEqual(await readDiscoveryPlaceFacts(db, [id(1), id(9)]), []);
    assert.deepEqual(await servableMembers(db, [member(1), member(9)], null), []);
  });
  it('withholds merged aliases when their target is withheld', async () => {
    const db = makeFakeClient({ places: [canonical(1, { merged_into_place_id: id(2) }), canonical(2, { moderation_status: 'withheld' })] });
    assert.deepEqual((await governDiscoveryPlaces(db, [id(1), id(2)], value => value)).rows, []);
  });
  it('withholds alternate community and OSM aliases through both registry relationships', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })],
      discovery_places: [{ ...community(2), canonical_location_id: id(1), osm_id: 'node/1' }],
      external_place_references: [{ provider: 'osm', provider_place_id: 'way/2', place_id: id(1) }] });
    const rows = [`db/${id(2)}`, 'osm/node/1', 'node/1', 'way/2', 'node/3'];
    assert.deepEqual((await governDiscoveryPlaces(db, rows, value => value)).rows, ['node/3']);
    assert.equal(await readPlaceInteractionVisibility(db, id(2)), false);
    db._store.places![0]!.moderation_status = 'visible';
    assert.deepEqual((await governDiscoveryPlaces(db, rows, value => value)).rows, rows);
  });
  it('does not reveal an OSM alias of a held same-ID community shadow', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })], discovery_places: [{ ...community(1), osm_id: 'node/1' }] });
    assert.deepEqual((await governDiscoveryPlaces(db, ['node/1'], value => value)).rows, []);
  });
  it('follows a community UUID through its OSM key even without a canonical_location_id', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })],
      discovery_places: [{ ...community(2), osm_id: 'node/1' }],
      external_place_references: [{ provider: 'osm', provider_place_id: 'node/1', place_id: id(1) }] });
    assert.deepEqual(await governDiscoveryPlaces(db, [id(2)], value => value), { rows: [], readable: true });
    assert.equal(await readPlaceInteractionVisibility(db, id(2)), false);
    db._store.places![0]!.moderation_status = 'visible';
    assert.deepEqual((await governDiscoveryPlaces(db, [id(2)], value => value)).rows, [id(2)]);
  });
  it('does not serve a community UUID when its provider relationship cannot be checked', async () => {
    const db = makeFakeClient({ discovery_places: [{ ...community(2), osm_id: 'node/1' }] },
      { errors: { external_place_references: { code: '57014', message: 'timeout' } } });
    assert.deepEqual(await governDiscoveryPlaces(db, [id(2)], value => value), { rows: [], readable: false });
  });
  it('does not treat unreadable alias mappings as evidence that external places are unlinked', async () => {
    const db = makeFakeClient({}, { errors: { external_place_references: { code: '57014', message: 'timeout' } } });
    assert.deepEqual(await governDiscoveryPlaces(db, ['node/1'], value => value), { readable: false, rows: [] });
  });
  it('reports unreadability while keeping unrelated external results', async () => {
    const db = makeFakeClient({}, { errors: { places: { code: '57014', message: 'timeout' } } });
    assert.deepEqual(await governDiscoveryPlaces(db, [id(1), 'osm/node/1'], value => value), { rows: ['osm/node/1'], readable: false });
    assert.equal(await readDiscoveryPlaceFacts(db, [id(1)]), null);
    const result = await readDiscoveryCandidatesForViewer(db, [{ id: id(1) } as any], null, null);
    assert.deepEqual(result.candidates, []); assert.deepEqual(result.degraded, ['canonical_place_governance']);
  });
  it('reads more than one database batch without silently truncating', async () => {
    const rows = Array.from({ length: 205 }, (_, i) => canonical(i + 1));
    assert.equal((await readDiscoveryPlaceFacts(makeFakeClient({ places: rows }), rows.map(row => row.id)))!.length, 205);
    assert.equal(await readDiscoveryPlaceFacts(makeFakeClient({ places: rows }, { maxRows: 1 }), [id(1), id(2)]), null);
  });
  it('removes withheld place geography and same-ID community coordinate shadows', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })], discovery_places: [community(1)] });
    const result = await readMemberGeography(db, [member(1)]);
    assert.deepEqual(result.cellBySource, {}); assert.equal(result.venueOf.size, 0);
  });
  it('rechecks cached Saved and Memory map pins through their community and provider identities', async () => {
    const db = makeFakeClient({ places: [canonical(1)], discovery_places: [{ ...community(2), osm_id: 'node/1' }],
      external_place_references: [{ provider: 'osm', provider_place_id: 'node/1', place_id: id(1) }] });
    const objects = [
      { id: `saved:dp:${id(2)}`, kind: 'saved_place', payload: { placeId: `db/${id(2)}` } },
      { id: 'saved:raw:node/1', kind: 'saved_place', payload: { placeId: 'node/1' } },
      { id: `memory:${id(10)}`, kind: 'memory', payload: { subjectType: 'place', subjectId: id(2) } },
    ] as any;
    assert.deepEqual((await filterMapPlaceGovernance(db, objects)).objects, objects);
    db._store.places![0]!.moderation_status = 'withheld';
    assert.deepEqual(await filterMapPlaceGovernance(db, objects), { readable: true, objects: [] });
    db._store.places![0]!.moderation_status = 'visible';
    assert.deepEqual((await filterMapPlaceGovernance(db, objects)).objects, objects);
  });
  it('cannot substitute a visible canonical pin ID for a withheld community alias', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' }), canonical(3)],
      discovery_places: [{ ...community(2), canonical_location_id: id(1) }] });
    const objects = [{ id: `saved:dp:${id(2)}`, kind: 'saved_place', payload: { placeId: `db/${id(2)}`, canonicalPlaceId: id(3) } }] as any;
    assert.deepEqual(await filterMapPlaceGovernance(db, objects), { readable: true, objects: [] });
  });
  it('withholds unreadable map aliases without dropping unrelated objects', async () => {
    const db = makeFakeClient({}, { errors: { discovery_places: { message: 'offline' } } });
    const unrelated = { id: 'traveler:1', kind: 'traveler', payload: {} } as any;
    const pin = { id: `memory:${id(10)}`, kind: 'memory', payload: { subjectType: 'place', subjectId: id(2) } } as any;
    assert.deepEqual(await filterMapPlaceGovernance(db, [pin, unrelated]), { readable: false, objects: [unrelated] });
  });
});

describe('Hidden Gems and place activity respect linked-place holds', () => {
  const gem = { id: id(10), canonical_place_id: id(1), visibility: "public", sensitivity_level: 'public', latitude: 38.71, longitude: -9.13 };
  it('removes a linked gem from detail and saved/list responses, including its owner', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })] });
    assert.equal(await applyGemPrivacy(gem, db as any, id(20)), null);
    assert.deepEqual(await applyGemPrivacyBatch([gem], db as any, id(20)), []);
  });
  it('fails an unreadable linked place instead of reporting an empty collection', async () => {
    const db = makeFakeClient({}, { errors: { places: { code: '57014', message: 'timeout' } } });
    await assert.rejects(applyGemPrivacyBatch([gem], db as any, null), /visibility could not be checked/);
    assert.equal(await readPlaceInteractionVisibility(db, id(1)), null);
  });
  it('keeps freehand gems and currently visible canonical gems', async () => {
    const db = makeFakeClient({ places: [canonical(1)] });
    assert.equal((await applyGemPrivacyBatch([gem, { ...gem, id: id(11), canonical_place_id: null }], db as any, null)).length, 2);
  });
  it('refuses reviews/votes through either a canonical ID or a linked gem ID', async () => {
    const db = makeFakeClient({ places: [canonical(1, { moderation_status: 'withheld' })], hidden_gems: [gem] });
    assert.equal(await readPlaceInteractionVisibility(db, id(1)), false);
    assert.equal(await readPlaceInteractionVisibility(db, id(10)), false);
    assert.equal(await readPlaceInteractionVisibility(db, id(12)), true);
  });
});

describe('Reviews/votes HTTP moderation admission and reads', () => {
  let harness: RouterHarness;
  before(async () => { harness = await startRouter(reviewsRouter); });
  after(async () => { _clearTestClient(); await harness.close(); });
  function fixture(unread = false) {
    const db = makeFakeClient({
      profiles: [{ id: id(20), account_status: 'active' }],
      places: [canonical(1, { moderation_status: 'withheld' })],
      discovery_places: [community(1)],
      hidden_gems: [{ id: id(10), canonical_place_id: id(1), visibility: 'public', status: 'active', submitted_by: id(21) }],
      reviews: [{ id: id(30), reviewer_id: id(20), entity_type: 'place', entity_id: id(1), state: 'published' }],
      place_votes: [{ user_id: id(20), entity_type: 'place', entity_id: id(1), vote: 'worth_it' },
        { user_id: id(21), entity_type: 'place', entity_id: id(1), vote: 'worth_it' }],
    }, unread ? { errors: { places: { code: '57014', message: 'timeout' } } } : {});
    _setTestClient(db as never, true); return db;
  }
  for (const target of [1, 10]) {
    it(`withholds review/vote reads for ${target === 1 ? 'canonical' : 'linked gem'} ID`, async () => {
      fixture();
      for (const suffix of ['reviews', 'votes']) assert.equal((await call(harness.base, 'GET', `/places/${id(target)}/${suffix}`, id(20))).status, 404);
    });
    it(`refuses new reviews/votes through ${target === 1 ? 'canonical shadow' : 'linked gem'}`, async () => {
      const db = fixture();
      assert.equal((await call(harness.base, 'POST', '/reviews', id(20), { entityType: 'place', entityId: id(target), rating: 5 })).status, 404);
      assert.equal((await call(harness.base, 'POST', `/places/${id(target)}/votes`, id(20), { vote: 'worth_it', entityType: target === 10 ? 'gem' : 'place' })).status, 404);
      assert.equal(db._observed.inserts.length + db._observed.upserts.length, 0);
    });
  }
  it('keeps a Gem review on its own ID and checks the linked canonical place again on later reads', async () => {
    const db = fixture();
    db._store.places![0]!.moderation_status = 'visible';
    const body = { entityType: 'place', entityId: id(10), rating: 5, body: 'Quiet in the morning' };
    const created = await call(harness.base, 'POST', '/reviews', id(20), body);
    assert.equal(created.status, 201);
    const review = db._store.reviews!.find(row => row.entity_id === id(10));
    assert.equal(review?.reviewer_id, id(20));
    assert.equal(review?.entity_type, 'place');
    assert.equal(db._store.reviews!.filter(row => row.entity_id === id(1)).length, 1);
    const readMine = () => call(harness.base, 'GET', `/reviews/my-review?entityType=place&entityId=${id(10)}`, id(20));
    const mine = await readMine();
    assert.equal(mine.status, 200);
    assert.match(JSON.stringify(mine.body), /Quiet in the morning/);
    db._store.places![0]!.moderation_status = 'withheld';
    assert.equal((await readMine()).status, 404);
    assert.equal(db._store.reviews!.find(row => row.entity_id === id(10)), review);
  });

  for (const over of [{ status: 'pending' }, { status: 'hidden' }, { status: 'merged' }, { visibility: 'private' }, { visibility: 'circle_only' }]) {
    for (const linked of [id(1), null]) {
      it(`a gem somebody may not open takes and shows no reviews or votes: ${JSON.stringify(over)}, ${linked ? 'linked' : 'freehand'}`, async () => {
        const db = fixture();
        db._store.places![0]!.moderation_status = 'visible';
        const gem = db._store.hidden_gems![0]!;
        gem.canonical_place_id = linked;
        const path = `/places/${gem.id}`;
        const all = async () => [
          (await call(harness.base, 'POST', '/reviews', id(20), { entityType: 'place', entityId: gem.id, rating: 5 })).status,
          (await call(harness.base, 'POST', `${path}/votes`, id(20), { vote: 'worth_it', entityType: 'gem' })).status,
          (await call(harness.base, 'GET', `${path}/reviews`, id(20))).status,
          (await call(harness.base, 'GET', `${path}/votes?entityType=gem`, id(20))).status,
        ];
        Object.assign(gem, over);
        assert.deepEqual((await all()).slice(0, 2), [404, 404]);
        // The reads say what they say for an id nobody knows: a refusal would confirm the gem.
        for (const suffix of ['reviews', 'votes?entityType=gem']) {
          const [read, unknown] = [await call(harness.base, 'GET', `${path}/${suffix}`, id(20)), await call(harness.base, 'GET', `/places/${id(999)}/${suffix}`, id(20))];
          assert.deepEqual([read.status, read.body], [unknown.status, unknown.body]);
          assert.equal(unknown.status, 200);
        }
        assert.equal(db._observed.inserts.length + db._observed.upserts.length, 0);
        gem.submitted_by = id(20);
        assert.deepEqual((await all()).slice(2), [200, 200], 'CONTROL: who submitted it still reads its page');
      });
    }
  }

  it('refuses owner edits and my-review reads while a place is held', async () => {
    const db = fixture();
    assert.equal((await call(harness.base, 'PATCH', `/reviews/${id(30)}`, id(20), { rating: 2 })).status, 404);
    assert.equal((await call(harness.base, 'GET', `/reviews/my-review?entityType=place&entityId=${id(1)}`, id(20))).status, 404);
    assert.equal(db._observed.updates.length, 0);
  });
  it('returns a retriable failure when moderation cannot be read', async () => {
    fixture(true);
    assert.equal((await call(harness.base, 'GET', `/places/${id(1)}/reviews`, id(20))).status, 503);
    assert.equal((await call(harness.base, 'POST', '/reviews', id(20), { entityType: 'place', entityId: id(1), rating: 5 })).status, 503);
  });
  it('still erases a held-place vote without revealing the remaining aggregate', async () => {
    const db = fixture();
    const result = await call(harness.base, 'POST', `/places/${id(1)}/votes`, id(20), { vote: null });
    assert.equal(result.status, 200); assert.deepEqual(result.body, { worthItCount: 0, skipItCount: 0, myVote: null });
    assert.deepEqual(db._store.place_votes!.map(row => row.user_id), [id(21)]);
  });
  it('allows public review/vote reads again after restoration', async () => {
    const db = fixture(); db._store.places![0]!.moderation_status = 'visible';
    for (const suffix of ['reviews', 'votes']) assert.equal((await call(harness.base, 'GET', `/places/${id(1)}/${suffix}`, id(20))).status, 200);
  });
  it('maps atomic admission refusal to an unavailable place after a read/write moderation race', async () => {
    const db = makeFakeClient({ profiles: [{ id: id(20), account_status: 'active' }], places: [canonical(1)], discovery_places: [community(1)] },
      { errors: { reviews: { code: 'PT409', message: 'canonical_place_unavailable', ops: ['insert'] },
        place_votes: { code: 'PT409', message: 'canonical_place_unavailable', ops: ['upsert'] } } });
    _setTestClient(db as never, true);
    assert.equal((await call(harness.base, 'POST', '/reviews', id(20), { entityType: 'place', entityId: id(1), rating: 5 })).status, 404);
    assert.equal((await call(harness.base, 'POST', `/places/${id(1)}/votes`, id(20), { vote: 'worth_it' })).status, 404);
    assert.equal(db._store.reviews?.length ?? 0, 0); assert.equal(db._store.place_votes?.length ?? 0, 0);
  });
});


describe('Saved place collection previews use current catalog and moderation', () => {
  let harness: RouterHarness;
  before(async () => { harness = await startRouter(collectionsRouter); });
  after(async () => { _clearTestClient(); await harness.close(); });
  function fixture(extra: Record<string, any[]> = {}, failPolicy = false) {
    const db = makeFakeClient({
      profiles: [{ id: id(20), account_status: 'active' }],
      collections: [{ id: id(30), owner_id: id(20) }],
      collection_items: [{ id: id(40), collection_id: id(30), entity_type: 'place', entity_id: id(2), saved_at: '2026-11-05T00:00:00Z' }],
      places: [canonical(1)],
      discovery_places: [{ ...community(2), osm_id: 'node/1', image_url: 'https://example.test/cover.jpg' }],
      external_place_references: [{ provider: 'osm', provider_place_id: 'node/1', place_id: id(1) }],
      ...extra,
    }, failPolicy ? { errors: { places: { code: '57014', message: 'timeout' } } } : {});
    _setTestClient(db, true); return db;
  }
  async function saved() {
    const response = await call(harness.base, 'GET', `/users/me/collections/${id(30)}/items`, id(20));
    assert.equal(response.status, 200);
    return response.body.items;
  }
  it('withdraws one linked place across Map, guide lists, Telegraph and Saved, then restores it', async () => {
    const gem = {
      id: id(10), name: 'Guide stop', submitted_by: id(20), status: 'active',
      visibility: "public", sensitivity_level: 'public', canonical_place_id: id(1), latitude: 38.71, longitude: -9.13,
    };
    const db = fixture({ hidden_gems: [gem] });
    const card = shareableFor(db as any, 'HIDDEN_GEM', gem.id)!;
    const pins = [{ id: `saved:dp:${id(2)}`, kind: 'saved_place', payload: { placeId: `db/${id(2)}` } }] as any;
    for (const visible of [true, false, true]) {
      db._store.places![0]!.moderation_status = visible ? 'visible' : 'withheld';
      const items = await saved();
      assert.equal(items[0].id, id(40));
      assert.equal(items[0].title, visible ? 'Community 2' : null);
      assert.equal(items[0].coverUrl, visible ? 'https://example.test/cover.jpg' : null);
      assert.deepEqual((await filterMapPlaceGovernance(db, pins)).objects, visible ? pins : []);
      // Public source eligibility applies even to the author. Thread access
      // is checked by the route before these capabilities can be requested.
      for (const viewer of [id(20), id(21), id(22), null]) {
        assert.equal((await applyGemPrivacyBatch([gem], db as any, viewer)).length, Number(visible));
        if (viewer) {
          assert.equal((await card.getCurrentState(viewer)).available, visible);
          assert.equal(Boolean(await card.getSharePreview(viewer)), visible);
          if (!visible) assert.deepEqual(await card.getAvailableActions(viewer, id(30)), []);
        }
      }
    }
    db._store.hidden_gems![0]!.sensitivity_level = 'protected';
    assert.equal(await card.getSharePreview(id(20)), null);
  });
  it('withholds linked Telegraph previews when moderation cannot be read', async () => {
    const db = fixture({ hidden_gems: [{
      id: id(10), name: 'Guide stop', status: 'active', visibility: "public", sensitivity_level: 'public', canonical_place_id: id(1),
    }] }, true);
    const card = shareableFor(db as any, 'HIDDEN_GEM', id(10))!;
    assert.equal((await card.getCurrentState(id(21))).reason, 'unknown');
    assert.equal(await card.getSharePreview(id(21)), null);
    assert.deepEqual(await card.getAvailableActions(id(21), id(30)), []);
  });
  it('keeps a saved row while withholding its place preview, and recovers after restoration', async () => {
    const db = fixture();
    assert.equal((await saved())[0].title, 'Community 2');
    db._store.places![0]!.moderation_status = 'withheld';
    assert.deepEqual((await saved())[0], { id: id(40), entityType: 'place', entityId: id(2), savedAt: '2026-11-05T00:00:00Z', title: null, coverUrl: null, placeId: null, placeKey: null });
    db._store.places![0]!.moderation_status = 'visible';
    assert.equal((await saved())[0].coverUrl, 'https://example.test/cover.jpg');
  });
  it('resolves canonical saved places that have no community duplicate', async () => {
    fixture({ places: [canonical(2)], discovery_places: [] });
    assert.equal((await saved())[0].title, 'Place 2');
  });
  it('keeps saved items without exposing a preview when current policy is unreadable', async () => {
    fixture({}, true);
    const rows = await saved();
    assert.equal(rows.length, 1); assert.equal(rows[0].entityId, id(2));
    assert.equal(rows[0].title, null); assert.equal(rows[0].coverUrl, null);
  });
  it('does not substitute another entity type with the same UUID for an unavailable place', async () => {
    fixture({ places: [canonical(1, { moderation_status: 'withheld' })],
      collection_items: [
        { id: id(40), collection_id: id(30), entity_type: 'place', entity_id: id(2), saved_at: '2026-11-05T00:00:00Z' },
        { id: id(41), collection_id: id(30), entity_type: 'hashtag', entity_id: id(2), saved_at: '2026-11-05T00:00:00Z' },
      ], hashtags: [{ id: id(2), slug: 'publictag', is_blocked: false }],
    });
    const rows = await saved();
    assert.equal(rows.find((row: any) => row.entityType === 'place').title, null);
    const tag = rows.find((row: any) => row.entityType === 'hashtag');
    assert.equal(tag.title, '#publictag');
    assert.equal(tag.hashtagSlug, 'publictag');
    assert.equal(rows.find((row: any) => row.entityType === 'place').placeKey, null);
  });
});


for (const surface of [
  { name: 'tag suggestions', router: tagsRouter, path: '/tags/suggestions?q=community', key: 'suggestions' },
  { name: 'hashtag places', router: hashtagsRouter, path: '/hashtags/travel/feed?tab=places', key: 'items' },
  { name: 'trip nearby places', router: tripsExpansionRouter, path: `/trips/${id(50)}/nearby-places`, key: 'places' },
  { name: 'Pulse place cards', router: pulseRouter, path: '/pulse?city=Lisbon', key: 'placeCards' },
]) {
  describe(`Current place moderation on ${surface.name}`, () => {
    let harness: RouterHarness;
    before(async () => { harness = await startRouter(surface.router); });
    after(async () => { _clearTestClient(); await harness.close(); });
    function fixture(fail = false) {
      const db = makeFakeClient({
        profiles: [{ id: id(20), account_status: 'active' }],
        places: [canonical(1)],
        discovery_places: [{ ...community(2), city: 'Lisbon', osm_id: 'node/1' }],
        external_place_references: [{ provider: 'osm', provider_place_id: 'node/1', place_id: id(1) }],
        hashtags: [{ id: id(30), slug: 'travel', is_blocked: false }],
        hashtag_usage: [{ hashtag_id: id(30), source_type: 'discovery_place', source_id: id(2), created_at: new Date().toISOString() }],
        trips: [{ id: id(50), owner_id: id(20), visibility: 'public', status: 'active', destination_city: 'Lisbon' }],
      }, fail ? { errors: { places: { code: '57014', message: 'timeout' } } } : {});
      _setTestClient(db, true); return db;
    }
    it('serves the active community listing, withholds its provider alias after a hold, and restores it', async () => {
      const db = fixture();
      const read = async () => {
        const response = await call(harness.base, 'GET', surface.path, id(20));
        assert.equal(response.status, 200, JSON.stringify(response.body));
        return response.body[surface.key];
      };
      assert.equal((await read()).length, 1);
      db._store.places![0]!.moderation_status = 'withheld';
      assert.deepEqual(await read(), []);
      db._store.places![0]!.moderation_status = 'visible';
      assert.equal((await read()).length, 1);
    });
    it('never serves a place when its current moderation cannot be read', async () => {
      fixture(true);
      const response = await call(harness.base, 'GET', surface.path, id(20));
      if (surface.name === 'trip nearby places') assert.equal(response.status, 503);
      else { assert.equal(response.status, 200); assert.deepEqual(response.body[surface.key], []); }
    });
  });
}

import postsRouter from '../routes/posts.js';

describe('selected post mentions across publication and a fresh read', () => {
  let posts: RouterHarness, feed: RouterHarness, picker: RouterHarness, hashtags: RouterHarness;
  before(async () => {
    posts = await startRouter(postsRouter);
    feed = await startRouter(pulseRouter);
    picker = await startRouter(tagsRouter);
    hashtags = await startRouter(hashtagsRouter);
  });
  after(async () => { _clearTestClient(); await Promise.all([posts.close(), feed.close(), picker.close(), hashtags.close()]); });
  const content = '🌅 @Harbor 1 by @Community 2';
  const mentions = [
    { type: 'event', id: id(1), startChar: 3, endChar: 12 },
    { type: 'place', id: id(2), startChar: 16, endChar: 28 },
  ];
  function fixture(unavailable?: string, insertOnly = false) {
    const db = makeFakeClient({
      profiles: [20, 21, 22, 23].map(n => ({ id: id(n), account_status: 'active',
        handle: n === 22 ? 'harbor' : n === 23 ? 'community' : 'person' + n, tag_permission: 'anyone' })),
      events: [{ id: id(1), host_id: id(24), title: 'Harbor 1', visibility: 'public', state: 'open' }],
      discovery_places: [{ ...community(2), city: 'Lisbon', place_type: 'cafe', canonical_location_id: id(5) }],
      places: [canonical(5)], blocks: [], posts: [], post_entity_mentions: [], tags: [], notifications: [],
    }, { columnDefaults: { tags: { suppressed: false } }, // 0046_tag_suppression
      errors: unavailable ? { [unavailable]: { code: '57014', message: 'timeout',
        ...(insertOnly ? { ops: ['insert' as const] } : {}) } } : {} });
    _setTestClient(db, true);
    return db;
  }
  const publish = (links: unknown = mentions, text = content) =>
    call(posts.base, 'POST', '/posts', id(20), { content: text, entityMentions: links, addToPassport: false });
  async function refresh(post: string, viewer = id(21)) {
    const response = await call(feed.base, 'GET', '/pulse?city=Lisbon', viewer);
    assert.equal(response.status, 200);
    const item = response.body.posts.find((p: any) => p.id === post);
    assert.ok(item, 'the original post remains readable');
    assert.equal(item.content, content);
    return item.spanTags;
  }
  it('retains selected IDs and UTF-16 offsets and rechecks both audiences on refresh', async () => {
    const db = fixture();
    for (const [index, q] of ['harbor', 'community'].entries()) {
      const r = await call(picker.base, 'GET', '/tags/suggestions?q=' + q, id(20));
      const match = r.body.suggestions.find((s: any) => s.type === mentions[index]!.type);
      assert.equal(match.id, mentions[index]!.id);
      assert.equal('@' + match.name, content.slice(mentions[index]!.startChar, mentions[index]!.endChar));
    }
    const { status, body } = await publish();
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(db._store.post_entity_mentions!.length, 2);
    assert.deepEqual(db._store.tags, []);
    assert.equal(db._store.notifications!.some(n => n.user_id === id(22) || n.user_id === id(23)), false);
    const expected = mentions.map(m => ({ ...m, matchToken: content.slice(m.startChar + 1, m.endChar) }));
    assert.deepEqual(await refresh(body.id), expected);
    db._store.blocks!.push({ blocker_id: id(24), blocked_id: id(21) });
    assert.deepEqual(await refresh(body.id), expected.slice(1));
    assert.deepEqual(await refresh(body.id, id(20)), expected);
    db._store.places![0].moderation_status = 'withheld';
    assert.deepEqual(await refresh(body.id), []);
    db._store.blocks!.length = 0;
    db._store.events![0].state = 'cancelled';
    assert.deepEqual(await refresh(body.id), []);
    db._store.events![0].state = 'open';
    db._store.events![0].title = 'Different title';
    assert.deepEqual(await refresh(body.id), []);
    db._store.places![0].moderation_status = 'visible';
    assert.deepEqual(await refresh(body.id), expected.slice(1));
    const detail = await call(posts.base, 'GET', '/posts/' + body.id, id(21));
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.tags, expected.slice(1));
  });
  it('refuses invented, shifted, repeated, overlapping and stale references before publishing', async () => {
    const db = fixture();
    for (const bad of [[{ ...mentions[0], id: id(7) }], [{ ...mentions[0], type: 'place' }],
      [{ ...mentions[0], startChar: 2 }], [{ ...mentions[0], endChar: 10 }], [mentions[1], mentions[0]],
      [mentions[0], mentions[0]], [...mentions, { ...mentions[1], startChar: 18 }]]) {
      const r = await publish(bad);
      assert.ok([400, 409, 422].includes(r.status), String(r.status));
    }
    db._store.events![0].state = 'draft';
    assert.equal((await publish()).status, 409);
    assert.equal(db._store.posts!.length, 0);
  });
  it('keeps unaffected viewer actions and withholds references on a private location', async () => {
    const db = fixture();
    const { body } = await publish();
    db._store.posts![0].location_privacy_mode = 'hidden';
    assert.deepEqual(await refresh(body.id), []);
    assert.equal((await refresh(body.id, id(20))).length, 2);
  });

  it('does not create a post with unavailable storage and leaves ordinary posts working', async () => {
    const db = fixture('post_entity_mentions');
    const unavailable = await publish();
    assert.equal(unavailable.status, 503);
    assert.equal(db._store.posts!.length, 0);
    assert.equal((await publish([], 'Plain caption')).status, 201);
    assert.equal(db._store.posts!.length, 1);
  });

  it('reports a failed link write without reposting, notifying matching handles or inventing links', async () => {
    const db = fixture('post_entity_mentions', true);
    const response = await publish();
    assert.equal(response.status, 201);
    assert.equal(response.body.entityMentionsSaved, false);
    assert.equal(db._store.posts!.length, 1);
    assert.deepEqual(db._store.tags, []);
    assert.deepEqual(await refresh(response.body.id), []);
  });

  it('loads several selected posts in one batch and keeps unrelated text tags intact', async () => {
    const db = fixture();
    const first = await publish();
    assert.equal(first.body.entityMentionsSaved, true);
    const second = await publish();
    assert.equal(second.status, 201);
    db._observed.selects.length = 0;
    assert.equal((await refresh(first.body.id)).length, 2);
    for (const table of ['post_entity_mentions','events','event_roles','event_rsvps']) {
      assert.equal(db._observed.selects.filter(s => s.table === table).length, 1, table);
    }
    // The first occurrence belongs to the Event. Only the separate typed
    // handle is a profile link, even when the Event is later withdrawn.
    const text = content + ' @harbor';
    const third = await publish(mentions, text);
    assert.equal(third.status, 201);
    const row = db._store.tags!.find(t => t.source_id === third.body.id && t.tagged_user_id === id(22));
    assert.ok(row);
    assert.equal(row.status, 'approved');
    db._store.events![0].state = 'cancelled';
    const r = await call(feed.base, 'GET', '/pulse?city=Lisbon', id(21));
    const spans = r.body.posts.find((p: any) => p.id === third.body.id).spanTags;
    assert.deepEqual(spans.map((s: any) => [s.type, s.startChar]), [['place',16],['user',29]]);
  });

  it('a publication retry cannot reinterpret saved place or event spans as matching user handles', async () => {
    const db = fixture();
    const resend = (entityMentions?: typeof mentions) => call(posts.base, 'POST', '/posts', id(20), {
      composerPublicationOperationId: id(29), content, entityMentions, addToPassport: false,
    });
    const first = await resend(mentions);
    assert.equal(first.body.entityMentionsSaved, true);
    for (const refs of [undefined, mentions.slice(1), mentions.slice(0, 1)]) {
      const reply = await resend(refs);
      assert.equal(reply.status, 201);
      assert.equal(reply.body.id, first.body.id);
      assert.deepEqual(db._store.tags, []);
      assert.deepEqual(db._store.notifications, []);
    }
    assert.equal(db._store.posts!.length, 1);
    assert.equal(db._store.post_entity_mentions!.length, 2);
  });

  it('acknowledges only the original links on publication replay and never reinserts', async () => {
    const db = fixture();
    const resend = (refs = mentions) => call(posts.base, 'POST', '/posts', id(20), {
      composerPublicationOperationId: id(29), content, entityMentions: refs, addToPassport: false,
    });
    const first = await resend();
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.entityMentionsSaved, true);
    const retry = await resend();
    assert.equal(retry.status, 201);
    assert.equal(retry.body.id, first.body.id);
    assert.equal(retry.body.entityMentionsSaved, true);
    const changed = await resend([{ ...mentions[0]!, id: id(4) }, mentions[1]!]);
    assert.equal(changed.body.entityMentionsSaved, false);
    assert.equal(db._store.post_entity_mentions!.length, 2);
    db._store.post_entity_mentions!.pop();
    assert.equal((await resend()).body.entityMentionsSaved, false);
    assert.equal(db._store.posts!.length, 1);
    assert.equal(db._store.post_entity_mentions!.length, 1);
  });

  // D24-1. The first request stops right after the post is stored: every later statement of it is lost.
  for (const stopAt of ['posts', 'tags']) it(`a retry finishes the @user tags of a post cut short after ${stopAt} was written, once`, async () => {
    const db: any = fixture();
    const send = (text = 'Sunset with @person21') => call(posts.base, 'POST', '/posts', id(20), {
      composerPublicationOperationId: id(28), content: text, addToPassport: false,
    });
    const from = db.from; let stopped = false;
    db.from = (table: string) => {
      if (stopped) throw new Error('process stopped');
      const b = from(table);
      if (table === stopAt) { const insert = b.insert; b.insert = (...args: any[]) => { const r = insert(...args); const then = r.then; r.then = (f: any, j: any) => { stopped = true; return then(f, j); }; return r; }; const single = b.single; if (single) b.single = (...a: any[]) => { stopped = true; return single(...a); }; }
      return b;
    };
    await send();
    stopped = false; db.from = from;
    assert.equal(db._store.posts!.length, 1, 'fixture check: the post was stored');
    assert.equal(db._store.tags!.length, stopAt === 'tags' ? 1 : 0, 'fixture check');
    assert.equal(db._store.notifications!.length, 0, 'fixture check');
    for (const attempt of [1, 2]) {
      const retry = await send();
      assert.equal(retry.status, 201, JSON.stringify(retry.body));
      assert.equal(retry.body.id, db._store.posts![0].id);
      assert.equal(db._store.posts!.length, 1);
      assert.deepEqual(db._store.tags!.map((t: any) => [t.source_id, t.tagged_user_id]), [[retry.body.id, id(21)]], `attempt ${attempt}`);
      assert.deepEqual(db._store.notifications!.map((n: any) => [n.user_id, n.event_type]), [[id(21), 'pulse.user_tagged']], `attempt ${attempt}`);
    }
    // A tag the person removed stays removed, and nobody is told again.
    db._store.tags![0].suppressed = true; db._store.notifications!.length = 0;
    await send();
    assert.equal(db._store.tags!.length, 1);
    assert.equal(db._store.notifications!.length, 0);
  });

  // The first request stops after the post is stored and before its links are: both of them, and the person beside them, were sent.
  it('a retry tells the person named beside the links of a post cut short before its links were saved, once, and nobody called like a link', async () => {
    const db: any = fixture(); db._store.delayed_post_location_events = [];
    const text = content + ' with @person21';
    const send = () => call(posts.base, 'POST', '/posts', id(20), { composerPublicationOperationId: id(28), content: text, entityMentions: mentions, addToPassport: false });
    const from = db.from; let stopped = false;
    db.from = (table: string) => {
      if (stopped) throw new Error('process stopped');
      const b = from(table);
      if (table === 'posts') { const insert = b.insert; b.insert = (...args: any[]) => { const r = insert(...args); const single = r.single; r.single = (...a: any[]) => { stopped = true; return single(...a); }; return r; }; }
      return b;
    };
    await send();
    stopped = false; db.from = from;
    assert.deepEqual([db._store.posts!.length, db._store.post_entity_mentions!.length, db._store.tags!.length], [1, 0, 0], 'fixture check: only the post was stored');
    for (const attempt of [1, 2, 3]) {
      const retry = await send();
      assert.deepEqual([retry.status, retry.body.id, retry.body.entityMentionsSaved], [201, db._store.posts![0].id, false]);
      assert.deepEqual(db._store.tags!.map((t: any) => t.tagged_user_id), [id(21)], `attempt ${attempt}`);
      assert.deepEqual(db._store.notifications!.map((n: any) => [n.user_id, n.event_type]), [[id(21), 'pulse.user_tagged']], `attempt ${attempt}`);
    }
  });

  it('a retry without links tells the person when the table of the links does not exist, and nobody when it cannot be read', async () => {
    for (const [code, told] of [['42P01', [id(21)]], ['57014', []]] as const) {
      const db: any = fixture();
      const send = () => call(posts.base, 'POST', '/posts', id(20), { composerPublicationOperationId: id(28), content: 'With @person21', addToPassport: false });
      assert.equal((await send()).status, 201);
      db._store.tags!.length = 0; db._store.notifications!.length = 0; // as if the first request had stopped before it told anybody
      const from = db.from;
      db.from = (table: string) => {
        if (table !== 'post_entity_mentions') return from(table);
        const b: any = new Proxy({}, { get: (_t, key) => key === 'then' ? (done: any) => done({ data: null, count: null, error: { code, message: 'synthetic' } }) : () => b });
        return b;
      };
      assert.equal((await send()).status, 201);
      assert.deepEqual(db._store.notifications!.map((n: any) => n.user_id), told, code);
    }
  });

  it('a retry of a post edited since then tags nobody from the old text', async () => {
    const db: any = fixture();
    const send = () => call(posts.base, 'POST', '/posts', id(20), { composerPublicationOperationId: id(28), content: 'With @person21', addToPassport: false });
    await send();
    db._store.tags!.length = 0; db._store.notifications!.length = 0; db._store.posts![0].content = 'On my own';
    assert.equal((await send()).status, 201);
    assert.deepEqual([db._store.tags!.length, db._store.notifications!.length], [0, 0]);
  });

  it('rechecks linked targets on the post and hashtag feeds and omits unpublished posts', async () => {
    const db = fixture();
    const { body } = await publish();
    db._store.hashtags = [{ id: id(30), slug: 'travel', is_blocked: false }];
    db._store.hashtag_usage = [{ hashtag_id: id(30), source_type: 'post', source_id: body.id, created_at: new Date().toISOString() }];
    const read = async (tab: string) => {
      const r = await call(hashtags.base, 'GET', '/hashtags/travel/feed?tab=' + tab, id(21));
      assert.equal(r.status, 200);
      return r.body.items;
    };
    const detail = await call(posts.base, 'GET', '/posts/' + body.id, id(21));
    assert.equal(detail.status, 200);
    const expected = mentions.map(m => ({ ...m, matchToken: content.slice(m.startChar + 1, m.endChar) }));
    assert.deepEqual(detail.body.tags, expected);
    assert.deepEqual((await read('recent'))[0]?.tags, expected);
    db._store.places![0].moderation_status = 'withheld';
    assert.deepEqual((await read('top'))[0]?.tags, expected.slice(0, 1));
    db._store.posts![0].post_status = 'pending';
    assert.deepEqual(await read('recent'), []);
  });

  it('resolves the current Discovery place by ID and retires it after a hold', async () => {
    const db = fixture();
    const open = () => call(picker.base, 'GET', '/tags/places/' + id(2), id(20));
    const response = await open();
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { id: id(2), name: 'Community 2', city: 'Lisbon', placeType: 'cafe' });
    db._store.places![0].moderation_status = 'withheld';
    assert.equal((await open()).status, 404);
  });
});
