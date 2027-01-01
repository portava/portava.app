import {noteDiscoveryViewer} from '../../../../services/discoveryViewerScope.ts';
beforeEach(()=>noteDiscoveryViewer('u:fixture'));
/**
 * TripOfflineCard — §18 reaching a screen. census-trips TR334, TR421, TR432.
 *
 *   - no copy yet: says so and offers the refresh
 *   - a stored copy: version, expiry and contents; stale is drawn as stale, in the server's words
 *   - the queue: pending changes listed; a revalidate-marked one offers confirmation when the version is known
 *   - a replay reports the server's counts and never drops a failed replay
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, waitFor, fireEvent } from '@testing-library/react-native';
import { brand } from '../../../../theme/brand.ts';

import { TripOfflineCard } from '../TripOfflineCard.tsx';
import type { StoredBundle, QueuedEntry, ReplayResult, SignedBundle } from '../tripOffline.ts';

const TRIP_ID = 'trip-offline-test';
const NOW = Date.parse('2026-09-13T12:00:00Z');
function signed(over: Partial<SignedBundle['bundle']> = {}): SignedBundle {
  return {
    bundle: {
      bundleSchemaVersion: 1, tripId: TRIP_ID, sourceTripVersion: 7, generatedAt: '2026-09-13T10:00:00.000Z', expiresAt: '2026-09-14T10:00:00.000Z',
      contents: {
        nextCommitments: [], activePlan: null,
        plans: [{ id: 'p1', title: 'Louvre', status: 'confirmed', dayDate: '2026-09-13', startsAt: null, endsAt: null, locationName: null }],
        meetingPoints: [], criticalAddresses: [{ kind: 'reservation', id: 'r1', title: 'Hotel', address: '1 rue X', at: null }],
        selectedRoute: null,
        certifiedContext: { sourceTripVersion: 7, certifiedAt: '2026-09-13T10:00:00.000Z', reading: 'x', freeWindows: null, windowsDecisionId: null, windowsReading: 'trip_operational_projections_enabled is off: not read for this bundle' },
      },
      notCarried: { selectedRoute: 'trip_operational_projections_enabled is off: not read for this bundle' }, ...over,
    },
    signature: 'a'.repeat(64), algorithm: 'hmac-sha256',
  };
}
const stored = (over: Partial<SignedBundle['bundle']> = {}): StoredBundle => ({ signed: signed(over), storedAt: '2026-09-13T10:00:01.000Z' });
const entry = (id: string, type: string, state: QueuedEntry['state'] = 'pending', note: string | null = null): QueuedEntry => ({ op: { operationId: id, tripId: TRIP_ID, expectedTripVersion: 7, type, payload: {}, clientOccurredAt: '2026-09-13T11:00:00.000Z', idempotencyKey: `k-${id}` }, state, note });

function seams(o: { stored?: StoredBundle | null; queue?: QueuedEntry[]; replay?: ReplayResult } = {}) {
  return {
    loadStored: jest.fn(async () => o.stored ?? null),
    queue: jest.fn(async () => o.queue ?? []),
    fetchBundle: jest.fn(async () => ({ state: 'ok' as const, signed: signed({ sourceTripVersion: 8 }) })),
    store: jest.fn(async (_t: string, s: SignedBundle) => ({ signed: s, storedAt: '2026-09-13T12:00:00.000Z' })),
    replay: jest.fn(async () => o.replay ?? ({ state: 'nothing_queued' as const })),
    revalidate: jest.fn(async () => true),
  };
}

describe('TripOfflineCard', () => {
  it('queues a completion with the reviewed item and version, never implies it is complete',async()=>{
    const enqueue=jest.fn(async()=>({ok:true as const,entry:entry('c','COMPLETE_ACTIVITY')}));
    const view=await render(<TripOfflineCard tripId={TRIP_ID} now={()=>NOW} {...seams({stored:stored()})} enqueue={enqueue}/>);
    fireEvent.press(await view.findByTestId('trip-offline-complete-p1'));
    await view.findByText('Saved on this device. Send it when you are online.');
    expect(enqueue).toHaveBeenCalledWith(TRIP_ID,{type:'COMPLETE_ACTIVITY',expectedTripVersion:7,payload:{item_id:'p1',patch:{status:'done'}}});
  });
  const plans=(...over:Array<{id:string;mayChange?:boolean}>)=>({contents:{...signed().bundle.contents,plans:over.map(o=>({...signed().bundle.contents.plans[0]!,title:o.id,...o}))}});
  it('offers the completion of a plan that was given a new time, and of none that is over',async()=>{
    const view=await render(<TripOfflineCard tripId={TRIP_ID} now={()=>NOW} {...seams({stored:stored(plans(...['moved','done','cancelled'].map(status=>({id:status,status}))))})}/>);
    await view.findByTestId('trip-offline-card');
    expect(view.getAllByText(/^Mark as done: /).map(x=>[x.props.children].flat().join(''))).toEqual(['Mark as done: moved']);
  });
  it('offers no completion of a plan that is not this person\'s to change; the others as before',async()=>{
    const view=await render(<TripOfflineCard tripId={TRIP_ID} now={()=>NOW} {...seams({stored:stored(plans({id:'theirs',mayChange:false},{id:'left',mayChange:true},{id:'open'}))})}/>);
    await view.findByTestId('trip-offline-card');
    expect(view.getAllByText(/^Mark as done: /).map(x=>[x.props.children].flat().join(''))).toEqual(['Mark as done: left','Mark as done: open']);
  });
  it('does not offer to queue a saved completion again once the plan is not this person\'s to change; it can be discarded',async()=>{
    const conflict={...entry('a','COMPLETE_ACTIVITY','conflict','version changed'),conflictVersion:8};
    conflict.op.payload={item_id:'p1',patch:{status:'done'}};
    const join={...entry('b','JOIN_PLAN','conflict','version changed'),conflictVersion:8};
    join.op.payload={plan_id:'p1'};
    const props={...seams({stored:stored(),queue:[conflict,join]}),fetchBundle:jest.fn(async()=>({state:'ok' as const,signed:signed({sourceTripVersion:8,...plans({id:'p1',mayChange:false})})}))};
    const view=await render(<TripOfflineCard tripId={TRIP_ID} now={()=>NOW} {...props}/>);
    fireEvent.press(await view.findByTestId('trip-offline-refresh'));
    await view.findByTestId('trip-offline-retry-b'); // joining somebody's plan does not change it
    expect(view.queryByTestId('trip-offline-retry-a')).toBeNull();
    expect(view.getByText('This is no longer yours to change, so your change cannot be sent.')).toBeTruthy();
    expect(view.getByTestId('trip-offline-discard-a')).toBeTruthy();
  });
  it('requires a fresh read to retry a conflict after restart but permits local discard',async()=>{
    const conflict={...entry('a','COMPLETE_ACTIVITY','conflict','version changed'),conflictVersion:8};
    conflict.op.payload={item_id:'p1',patch:{status:'done'}};
    const resolveConflict=jest.fn(async()=>true);
    const props=seams({stored:stored(),queue:[conflict]});
    const view=await render(<TripOfflineCard tripId={TRIP_ID} now={()=>NOW} {...props} resolveConflict={resolveConflict}/>);
    await view.findByText('Mark something as done. The trip has changed in the meantime. Look at it again first.');
    expect(view.queryByTestId('trip-offline-retry-a')).toBeNull();
    expect(view.queryByTestId('trip-offline-replay')).toBeNull();
    expect(view.getByTestId('trip-offline-discard-a')).toBeTruthy();
    fireEvent.press(view.getByTestId('trip-offline-refresh'));
    const keep=await view.findByTestId('trip-offline-retry-a');
    // The changes stand on white: the two answers have to be seen as buttons there.
    for (const button of [keep,view.getByTestId('trip-offline-discard-a')]) expect(StyleSheet.flatten(button.props.style).backgroundColor).toBe(brand.soft);
    expect(StyleSheet.flatten(view.getByTestId('trip-offline-queue').props.style).backgroundColor).toBe(brand.paper);
    fireEvent.press(keep);
    await waitFor(()=>expect(resolveConflict).toHaveBeenCalledWith(TRIP_ID,'a',8));
    expect(props.replay).not.toHaveBeenCalled();
  });
  it('with no copy, says so and refreshes into a stored copy on request', async () => {
    const s = seams();
    const { findByTestId, getByText } = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...s} />);
    await findByTestId('trip-offline-card');
    expect(getByText('No offline copy yet')).toBeTruthy();
    fireEvent.press(await findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(s.store).toHaveBeenCalled());
    await waitFor(() => expect(getByText('Offline copy ready')).toBeTruthy());
    expect(getByText(/^Saved .*\. Good until .*\. In it: 1 plan, 0 fixed times, 1 address, 0 meeting places\.$/)).toBeTruthy();
  });
  it('says when the copy was saved, with its day once that is not today, and does not promise anything of one that ran out', async () => {
    const old = NOW + 3 * 24 * 60 * 60 * 1000;
    const view = await render(<TripOfflineCard tripId={TRIP_ID} now={() => old} {...seams({ stored: stored() })} />);
    await view.findByTestId('trip-offline-stale');
    expect(view.getByText(/^Saved Sun 13 Sep, .* It was good until Mon 14 Sep, .*\. In it: /)).toBeTruthy();
    expect(view.queryByText(/Good until/)).toBeNull();
  });
  it('says what the offline copy carries of the route and the free windows, and says plainly when it carries neither', async () => {
    const bare = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...seams({ stored: stored() })} />);
    await bare.findByTestId('trip-offline-card');
    expect(bare.getByTestId('trip-offline-route').props.children).toBe('Your route is not in it.');
    expect(bare.getByTestId('trip-offline-windows').props.children).toBe('Your free time is not in it.');
    expect(bare.queryByText(/_enabled|bundle|version/)).toBeNull(); // why, in the server's words, is for a developer

    const carried = stored({
      contents: {
        ...signed().bundle.contents,
        selectedRoute: {
          decisionId: 'd1', partySize: 2, disclosure: 'straight-line bound',
          stops: [
            { planItemId: 'p1', title: 'Louvre', startsAt: null, endsAt: null, locationName: null },
            { planItemId: 'p2', title: 'Seine', startsAt: null, endsAt: null, locationName: null },
          ],
          hops: [{ from: 'p1', to: 'p2', departAt: '2026-09-13T11:00:00.000Z', boundMinutes: 18, expectedMinutes: 24, unknownReason: null, arrivalAtBound: null, expectedArrivalAt: null, band: 'SHOULDER' }],
          unplaced: [{ planItemId: 'p3', reason: 'NO_TIME' }],
        },
        certifiedContext: {
          sourceTripVersion: 7, certifiedAt: '2026-09-13T10:00:00.000Z', reading: 'x',
          freeWindows: [{ id: 'w1', beginsAt: 'a', endsAt: 'b', durationMinutes: 90, certified: false, confidence: 'MEDIUM', participants: [], afterCommitmentId: null, beforeCommitmentId: null, reservedMinutes: null }],
          windowsDecisionId: 'd2', windowsReading: 'not routed',
        },
      },
    });
    const full = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...seams({ stored: carried })} />);
    await full.findByTestId('trip-offline-card');
    expect(full.getByTestId('trip-offline-route').props.children).toBe('Your route is in it: 2 stops, 1 travel time. 1 plan without a time or a place is not part of the route.');
    expect(full.getByTestId('trip-offline-windows').props.children).toBe('Your free time is in it: 1 slot (estimate).');

    // An empty list may also mean that the server kept the free time back, so it is not told as "none".
    const inner = carried.signed.bundle.contents;
    const empty = { ...carried, signed: { ...carried.signed, bundle: { ...carried.signed.bundle, contents: { ...inner, certifiedContext: { ...inner.certifiedContext, freeWindows: [] } } } } };
    await full.unmount();
    const without = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...seams({ stored: empty as typeof carried })} />);
    expect((await without.findByTestId('trip-offline-windows')).props.children).toBe('No free time is in it. That does not mean that you have none.');
  });

  it('a stale copy is drawn as stale, says why, and is still shown', async () => {
    const s = seams({ stored: stored() });
    const { findByTestId, getByText } = await render(<TripOfflineCard tripId={TRIP_ID} currentTripVersion={9} now={() => NOW} {...s} />);
    await findByTestId('trip-offline-stale');
    expect(getByText('Offline copy is out of date')).toBeTruthy();
    expect(getByText('The trip has changed since this copy was saved. Refresh it while online.')).toBeTruthy();
    expect(getByText(/In it: 1 plan, 0 fixed times, 1 address, 0 meeting places\./)).toBeTruthy();
  });
  it('lists the queue, offers confirmation for a revalidate-marked change when the version is known, and reports a replay\'s counts', async () => {
    const replay: ReplayResult = { state: 'replayed', currentVersion: 9, counts: { replayed: 1, duplicates: 0, conflicted: 1, rejected: 0, revalidate: 1 }, settled: [{ op: entry('c', 'JOIN_PLAN').op, outcome: 'conflict', reasonCode: 'TRIP_VERSION_CONFLICT', detail: 'the trip moved on' }], remaining: [entry('b', 'CANCEL_PLAN', 'revalidate', 'confirm against version 9')], reading: null };
    const s = seams({ stored: stored(), queue: [entry('a', 'JOIN_PLAN'), entry('b', 'CANCEL_PLAN', 'revalidate', 'confirm against version 9'), entry('c', 'JOIN_PLAN')], replay });
    const { findByTestId, getByText, queryByTestId } = await render(<TripOfflineCard tripId={TRIP_ID} currentTripVersion={9} now={() => NOW} {...s} />);
    await findByTestId('trip-offline-queue');
    expect(getByText('3 saved changes to send')).toBeTruthy();
    expect(getByText('Cancel a plan. Check that you still want this.')).toBeTruthy();
    fireEvent.press(await findByTestId('trip-offline-replay'));
    await findByTestId('trip-offline-replay-result');
    expect(getByText('1 sent, 2 need another look.')).toBeTruthy();
    expect(getByText('Join a plan. The trip has changed in the meantime. Look at it again first.')).toBeTruthy();
    expect(getByText('1 saved change to send')).toBeTruthy();
    fireEvent.press(await findByTestId('trip-offline-confirm-b'));
    await waitFor(() => expect(s.revalidate).toHaveBeenCalledWith(TRIP_ID, 'b', 9));
    expect(queryByTestId('trip-offline-loading')).toBeNull();
  });
  it('a failed replay says nothing was dropped', async () => {
    const s = seams({ queue: [entry('a', 'JOIN_PLAN')], replay: { state: 'unavailable', detail: 'offline' } });
    const { findByTestId, getByText } = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...s} />);
    fireEvent.press(await findByTestId('trip-offline-replay'));
    await findByTestId('trip-offline-note');
    expect(getByText('Your changes could not be sent. They are still saved here. Check your connection and try again.')).toBeTruthy();
    expect(getByText('1 saved change to send')).toBeTruthy();
  });
});

// ── census-trips TR340: §18.1 "cached map tiles where permitted" ─────────────
describe('TripOfflineCard — the offline map of the trip area (TR340)', () => {
  const PARIS = { lat: 48.8566, lng: 2.3522 };
  const withPoints = (): SignedBundle => signed({ sourceTripVersion: 8, contents: { ...signed().bundle.contents, meetingPoints: [{ id: 'm1', label: 'Fountain', lat: 48.86, lng: 2.33, meetAt: null, purpose: 'regroup', myArrivalState: null }] } });
  function tileSeams(o: { allowed?: boolean; outcome?: any; status?: any } = {}) {
    return {
      cacheTiles: jest.fn(async () => o.outcome ?? ({ state: 'cached' as const, scope: `trip:${TRIP_ID}` })),
      tileStatus: jest.fn(async () => o.status ?? ({ state: 'none' as const })),
      mediaAllowed: jest.fn(async () => o.allowed ?? true),
    };
  }

  it('does NOT download on mount; it reads how far the trip\'s pack has got', async () => {
    const t = tileSeams({ status: { state: 'complete' } });
    const r = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} destination={PARIS} tiles={t} {...seams({ stored: stored() })} />);
    expect((await r.findByTestId('trip-offline-tiles')).props.children).toMatch(/saved for offline use/);
    expect(t.cacheTiles).not.toHaveBeenCalled();
    expect(t.tileStatus).toHaveBeenCalledWith('u%3Afixture:'+TRIP_ID);
  });

  it('a refresh packs the trip area: the destination and the NEW copy\'s meeting points, with the device\'s data-saver answer', async () => {
    const t = tileSeams({ status: { state: 'none' } });
    const s = { ...seams({ stored: stored() }), fetchBundle: jest.fn(async () => ({ state: 'ok' as const, signed: withPoints() })) };
    const r = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} destination={PARIS} tiles={t} {...s} />);
    await r.findByTestId('trip-offline-card');
    t.tileStatus.mockResolvedValue({ state: 'downloading', percentage: 37 } as any);
    await fireEvent.press(await r.findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(t.cacheTiles).toHaveBeenCalledTimes(1));
    expect(t.cacheTiles).toHaveBeenCalledWith('u%3Afixture:'+TRIP_ID, { destination: PARIS, meetingPoints: withPoints().bundle.contents.meetingPoints }, { mediaAllowed: true });
    await waitFor(() => expect(r.getByTestId('trip-offline-tiles').props.children).toMatch(/37%/));
  });

  it('where NOT permitted, the card says why — and the offline copy itself is unaffected', async () => {
    const t = tileSeams({ allowed: false, outcome: { state: 'not_permitted', reason: 'data_saver' } });
    const s = seams({ stored: stored() });
    const r = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} destination={PARIS} tiles={t} {...s} />);
    await r.findByTestId('trip-offline-card');
    await fireEvent.press(await r.findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(r.getByTestId('trip-offline-tiles').props.children).toMatch(/data saver is on/));
    expect(t.cacheTiles).toHaveBeenCalledWith('u%3Afixture:'+TRIP_ID, expect.anything(), { mediaAllowed: false });
    expect(r.getByText('Offline copy ready')).toBeTruthy();
  });

  it('a trip with no destination coordinates passes none (the pack is refused as having no area, not centred on null island)', async () => {
    const t = tileSeams();
    const s = seams({ stored: stored() });
    const r = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} destination={{ lat: null, lng: null }} tiles={t} {...s} />);
    await r.findByTestId('trip-offline-card');
    await fireEvent.press(await r.findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(t.cacheTiles).toHaveBeenCalled());
    expect((t.cacheTiles.mock.calls[0] as any[])[1].destination).toBeNull();
  });
});

describe('TR340 — the device data-saver setting decides, with no seam', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const asyncStorageModule = require('@react-native-async-storage/async-storage');
  const AsyncStorage = asyncStorageModule.default ?? asyncStorageModule;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readDataSaverSetting } = require('../../../telegraph/hooks/useDataSaver.ts');
  beforeEach(async () => { await AsyncStorage.clear(); });

  it('reads the same device setting the Telegraph data-saver writes; unreadable or absent is off', async () => {
    expect(await readDataSaverSetting()).toBe('off');
    await AsyncStorage.setItem('telegraph:dataSaver:v1', 'on');
    expect(await readDataSaverSetting()).toBe('on');
    // Once, and not restored: the storage mock's getItem is itself a jest.fn, and mockRestore() would strip it.
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage gone'));
    expect(await readDataSaverSetting()).toBe('off');
    expect(await readDataSaverSetting()).toBe('on');
  });

  it('with data saver ON and no mediaAllowed seam, the refresh asks for NO tiles', async () => {
    await AsyncStorage.setItem('telegraph:dataSaver:v1', 'on');
    const cacheTiles = jest.fn(async () => ({ state: 'not_permitted' as const, reason: 'data_saver' as const }));
    const tileStatus = jest.fn(async () => ({ state: 'none' as const }));
    const r = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} destination={{ lat: 48.85, lng: 2.35 }} tiles={{ cacheTiles, tileStatus }} {...seams({ stored: stored() })} />);
    await r.findByTestId('trip-offline-card');
    await fireEvent.press(await r.findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(cacheTiles).toHaveBeenCalled());
    expect((cacheTiles.mock.calls[0] as any[])[2]).toEqual({ mediaAllowed: false });
  });
});

it('does not offer completion from the old copy after the server advances on replay',async()=>{
  const pending=entry('a','COMPLETE_ACTIVITY');
  pending.op.payload={item_id:'p1',patch:{status:'done'}};
  const props=seams({stored:stored(),queue:[pending],replay:{
    state:'replayed',currentVersion:8,counts:{replayed:1},remaining:[],reading:null,
    settled:[{op:pending.op,outcome:'replayed',reasonCode:null,detail:null}],
  }});
  const view=await render(<TripOfflineCard tripId={TRIP_ID} currentTripVersion={7} now={()=>NOW} {...props}/>);
  await fireEvent.press(await view.findByTestId('trip-offline-replay'));
  await view.findByTestId('trip-offline-replay-result');
  expect(view.queryByTestId('trip-offline-complete-p1')).toBeNull();
  expect(view.getByTestId('trip-offline-stale')).toBeTruthy();
});

describe('a copy for which it could not be checked what was shared', () => {
  const words = 'what was shared with you could not all be checked, so a plan may be missing or be shown only as "Private plan"';
  const partial = (version: number) => signed({ sourceTripVersion: version, notCarried: { selectedRoute: 'x', plans: words } });
  const refreshWith = async (at: StoredBundle | null, version: number) => {
    const s = { ...seams({ stored: at }), fetchBundle: jest.fn(async () => ({ state: 'ok' as const, signed: partial(version) })) };
    const view = await render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...s} />);
    await fireEvent.press(await view.findByTestId('trip-offline-refresh'));
    await waitFor(() => expect(view.getByTestId('trip-offline-note')).toBeTruthy());
    return { s, view };
  };
  it('is kept when there is nothing better, and never called ready', async () => {
    const older = { signed: partial(8), storedAt: '2026-09-13T10:00:01.000Z' }; // no more complete than the new one
    for (const at of [null, stored(), stored({ expiresAt: '2026-09-13T11:00:00.000Z' }), older]) {
      const { s, view } = await refreshWith(at, 8);
      expect(s.store).toHaveBeenCalledTimes(1);
      expect(view.getByTestId('trip-offline-headline').props.children).toBe('Offline copy is not complete');
      expect(view.getByTestId('trip-offline-incomplete')).toBeTruthy();
      expect(view.queryByText('Offline copy ready')).toBeNull();
      await view.unmount();
    }
  });
  it('does not take the place of a whole copy of the same version', async () => {
    const { s, view } = await refreshWith(stored(), 7);
    expect(s.store).not.toHaveBeenCalled();
    expect(view.getByTestId('trip-offline-note').props.children).toBe(`Not refreshed: ${words}. The stored copy is unchanged.`);
    expect(view.getByTestId('trip-offline-headline').props.children).toBe('Offline copy ready');
    expect(view.queryByTestId('trip-offline-incomplete')).toBeNull();
  });
  it('says that bookings of others are left out, which is no fault of the copy, and that they could not be checked, which is one', async () => {
    const card = async (notCarried: Record<string, string>) => render(<TripOfflineCard tripId={TRIP_ID} now={() => NOW} {...seams({ stored: stored({ notCarried: { selectedRoute: 'x', ...notCarried } }) })} />);
    const more = await card({ moreReservations: 'There are more.' });
    expect((await more.findByTestId('trip-offline-more')).props.children).toBe('There are more.');
    expect(more.getByTestId('trip-offline-headline').props.children).toBe('Offline copy ready');
    const unchecked = await card({ reservations: 'not checked' });
    expect((await unchecked.findByTestId('trip-offline-headline')).props.children).toBe('Offline copy is not complete');
    expect(unchecked.queryByTestId('trip-offline-more')).toBeNull();
  });
});
