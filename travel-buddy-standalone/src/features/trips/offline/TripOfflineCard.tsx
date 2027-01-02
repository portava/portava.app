/**
 * TripOfflineCard — §18 on screen. census-trips TR334 (client half), TR343,
 * TR349, TR421.
 *
 * What is kept for offline use, how old it is and whether it is still the
 * trip's current version; what is queued to replay; and the two actions —
 * refresh the copy, replay the queue — each reported in the server's words.
 * A stale copy is shown AS stale (§18.1: the last certified context beats
 * nothing, as long as it is not drawn as current). An operation the server
 * asks to revalidate stays visible until the traveller confirms it.
 */
import {currentDiscoveryScope} from '../../../services/discoveryViewerScope.ts';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts'; import { countOf, tripMoment } from '../shared/tripWords.ts';
import { formatISODay } from '../../../lib/dateTime/formatters.ts';
import { errorCopy } from '../../../lib/errorCopy.ts';
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Download, RefreshCw, CloudOff } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting, tripCard } from '../shared/tripLook.tsx'; import { TripOfflineTiles, type TripTileSeams } from './TripOfflineTiles.tsx'; // census-trips TR340
import {
  fetchOfflineBundle, storeBundle, loadStoredBundle, loadQueue, replayQueue, revalidateOperation, bundleStaleness, plansUnread, resolveOfflineConflict, enqueueOperation,
  type StoredBundle, type QueuedEntry, type ReplayResult,
} from './tripOffline.ts';

interface Props {
  tripId: string;
  /** The trip's current aggregate version when the screen knows it; null when it does not. */
  currentTripVersion?: number | null;
  now?: () => number;
  /** Test seams — the real functions by default. */
  fetchBundle?: typeof fetchOfflineBundle;
  loadStored?: typeof loadStoredBundle;
  store?: typeof storeBundle;
  queue?: typeof loadQueue;
  replay?: typeof replayQueue;
  resolveConflict?: typeof resolveOfflineConflict;
  enqueue?: typeof enqueueOperation;
  revalidate?: typeof revalidateOperation; /** census-trips TR340: the trip's destination, the centre of the offline map, and the tile seams. */ destination?: { lat: number | null | undefined; lng: number | null | undefined } | null; tiles?: TripTileSeams;
}

const CHANGE_WORDS: Record<string, string> = { JOIN_PLAN: 'Join a plan', LEAVE_PLAN: 'Leave a plan', CANCEL_PLAN: 'Cancel a plan', COMPLETE_ACTIVITY: 'Mark something as done' };
const changeWords = (type: string) => CHANGE_WORDS[type] ?? type[0]!.toUpperCase() + type.slice(1).toLowerCase().replace(/_/g, ' ');
const WHY: Record<QueuedEntry['state'], string> = {
  pending: 'Send it when you are online.', held: 'Sending this is not available yet.',
  conflict: 'The trip has changed in the meantime. Look at it again first.', revalidate: 'Check that you still want this.',
};
/** What became of the changes that were sent; only what happened is said. */
function sentWords(counts: Partial<Record<string, number>>): string {
  const n = (key: string) => counts[key] ?? 0, again = n('conflicted') + n('revalidate');
  const parts = [
    n('replayed') > 0 ? `${n('replayed')} sent` : '', n('duplicates') > 0 ? `${n('duplicates')} had already arrived` : '',
    again > 0 ? `${again} ${again === 1 ? 'needs' : 'need'} another look` : '', n('rejected') > 0 ? `${n('rejected')} not accepted` : '',
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(', ')}.` : 'There was nothing to send.';
}

export function TripOfflineCard(props:Props) {
  const key=usePrivateSurfaceKey();
  return <OfflineTrip key={key+'/'+props.tripId} {...props}/>;
}

function OfflineTrip({
  tripId, resolveConflict = resolveOfflineConflict, enqueue = enqueueOperation, currentTripVersion = null, now = () => Date.now(),
  fetchBundle = fetchOfflineBundle, loadStored = loadStoredBundle, store = storeBundle, queue = loadQueue, replay = replayQueue, revalidate = revalidateOperation, destination = null, tiles,
}: Props) {
  const [stored, setStored] = useState<StoredBundle | null | undefined>(undefined);
  const [pending, setPending] = useState<QueuedEntry[]>([]);
  const [busy, setBusy] = useState<'refresh' | 'replay' | 'edit' | null>(null);
  // A copy read from storage is useful context but cannot renew an old edit.
  const [refreshed, setRefreshed] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [lastReplay, setLastReplay] = useState<ReplayResult | null>(null);

  const load = useCallback(async () => {
    try { setStored(await loadStored(tripId)); setPending(await queue(tripId)); }
    catch { setStored(null); setNote('The offline copy on this device could not be read.'); }
  }, [tripId, loadStored, queue]);
  useEffect(() => { void load(); }, [load]);

  const refresh = useCallback(async () => {
    setBusy('refresh'); setRefreshed(null); setNote(null);
    try {
      const r = await fetchBundle(tripId);
      if (r.state === 'ok' && plansUnread(r.signed.bundle) && stored && !plansUnread(stored.signed.bundle) && !bundleStaleness(stored.signed.bundle, now(), r.signed.bundle.sourceTripVersion).stale) { setRefreshed(r.signed.bundle.sourceTripVersion); setNote(`Not refreshed: ${plansUnread(r.signed.bundle)}. The stored copy is unchanged.`); } /* it is of the same version, and whole */ else if (r.state === 'ok') { setStored(await store(tripId, r.signed, now())); setRefreshed(r.signed.bundle.sourceTripVersion); setNote('Offline copy refreshed.'); }
      else if (r.state === 'revoked') { setStored(null); setPending([]); setNote('Access ended. The saved itinerary was removed.'); }
      else if (r.state === 'off') setNote('Offline copies are not available yet.');
      else setNote(`The offline copy could not be refreshed. ${stored ? 'The one you have is unchanged. ' : ''}${errorCopy(r.detail, 'Try again later.')}`);
    } catch { setNote('The offline copy could not be saved on this device.'); }
    finally { setBusy(null); }
  }, [tripId, fetchBundle, store, now, stored]);

  const doReplay = useCallback(async () => {
    setBusy('replay'); setRefreshed(null); setNote(null);
    try {
      const r = await replay(tripId);
      setLastReplay(r);
      if (r.state === 'replayed') {
        setPending(r.remaining);
        const version=r.currentVersion;
        if (version !== null && Number.isSafeInteger(version))
          setStored(copy=>copy && version>Math.max(copy.replayVersion??0,copy.signed.bundle.sourceTripVersion)
            ? {...copy,replayVersion:version} : copy);
      }
      else if (r.state === 'revoked') { setStored(null); setPending([]); setNote('Access ended. The saved itinerary was removed.'); }
      else if (r.state === 'unavailable') setNote(`Your changes could not be sent. They are still saved here. ${errorCopy(r.detail, 'Try again later.')}`);
      else if (r.state === 'off') setNote('Sending is not available yet. Your changes are still saved here.');
    } catch { setNote('We could not confirm that your changes were sent. Look at the list before you try again.'); }
    finally { setBusy(null); }
  }, [tripId, replay]);

  async function edit(action:()=>Promise<boolean>, success:string) {
    setBusy('edit');
    try {
      const changed=await action();
      setPending(await queue(tripId));
      setLastReplay(null);
      setNote(changed ? success : 'This change or the trip is different now. Refresh, then look at it again.');
    } catch { setNote('We could not confirm this. Look at the list before you try again.'); }
    finally { setBusy(null); }
  }

  if (stored === undefined) {
    return <CardWaiting testID="trip-offline-loading" />;
  }

  const latest = stored?.replayVersion===undefined ? currentTripVersion : Math.max(currentTripVersion??0,stored.replayVersion);
  const staleness = stored ? bundleStaleness(stored.signed.bundle, now(), latest) : null;
  const c = stored?.signed.bundle.contents;
  const version = refreshed!==null && !staleness?.stale ? refreshed :
    latest===currentTripVersion ? currentTripVersion : null;
  const viewer=currentDiscoveryScope().viewer;
  const tileOwner=viewer?.startsWith('u:') ? encodeURIComponent(viewer)+':'+tripId : null;

  return (
    <View style={[s.wrap, staleness?.stale && s.wrapWarn]} testID="trip-offline-card">
      <View style={s.row}>
        {stored ? <Download size={26} strokeWidth={2.1} color={brand.ink} /> : <CloudOff size={26} strokeWidth={2.1} color={brand.ink} />}
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={s.head} testID="trip-offline-headline">
            {stored ? (staleness?.stale ? 'Offline copy is out of date' : plansUnread(stored.signed.bundle) ? 'Offline copy is not complete' : 'Offline copy ready') : 'No offline copy yet'}
          </Text>
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-summary">
              {Number.isFinite(Date.parse(stored.signed.bundle.generatedAt)) ? `Saved ${tripMoment(stored.signed.bundle.generatedAt, null, now())}. ` : ''}{staleness?.because === 'expired' ? 'It was good until' : 'Good until'} {tripMoment(stored.signed.bundle.expiresAt, null, now())}. In it: {countOf(c.plans.length, 'plan')}, {countOf(c.nextCommitments.length, 'fixed time')}, {countOf(c.criticalAddresses.length, 'address', 'addresses')}, {countOf(c.meetingPoints.length, 'meeting place')}.
            </Text>
          ) : (
            <Text style={s.detail}>Refresh once while online to keep the plan, the addresses and the meeting points with you.</Text>
          )}
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-route">
              {c.selectedRoute
                ? `Your route is in it: ${countOf(c.selectedRoute.stops.length, 'stop')}, ${countOf(c.selectedRoute.hops.length, 'travel time')}.${c.selectedRoute.unplaced.length > 0 ? ` ${countOf(c.selectedRoute.unplaced.length, 'plan')} without a time or a place ${c.selectedRoute.unplaced.length === 1 ? 'is' : 'are'} not part of the route.` : ''}`
                : 'Your route is not in it.'}
            </Text>
          ) : null}
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-windows">
              {c.certifiedContext.freeWindows
                ? c.certifiedContext.freeWindows.length === 0 ? 'No free time is in it. That does not mean that you have none.' : `Your free time is in it: ${countOf(c.certifiedContext.freeWindows.length, 'slot')}${c.certifiedContext.freeWindows.some((w) => !w.certified) ? ' (estimate)' : ''}.`
                : 'Your free time is not in it.'}
            </Text>
          ) : null}
          {stored?.signed.bundle.notCarried?.moreReservations ? <Text style={s.detail} testID="trip-offline-more">{stored.signed.bundle.notCarried.moreReservations}</Text> : null}{stored && plansUnread(stored.signed.bundle) ? <Text style={[s.detail, { color: brand.strong }]} testID="trip-offline-incomplete">Not complete: {plansUnread(stored.signed.bundle)}. Refresh it while online.</Text> : null}{staleness?.stale ? <Text style={[s.detail, { color: brand.strong }]} testID="trip-offline-stale">{staleness.because === 'version_behind' ? 'The trip has changed since this copy was saved.' : 'This copy is too old to rely on.'} Refresh it while online.</Text> : null}{tileOwner ? <TripOfflineTiles tripId={tileOwner} stored={stored} destination={destination} {...tiles} /> : null}{/* census-trips TR340 */}
        </View>
      </View>

      {stored && c && !staleness?.stale && c.plans.filter(p=>(p.status==='confirmed' || p.status==='moved' || p.status==='active') && p.mayChange!==false).map(plan=>{
        const queued=pending.some(e=>e.op.type==='COMPLETE_ACTIVITY' && e.op.payload.item_id===plan.id);
        return <Pressable key={plan.id} accessibilityRole="button" disabled={busy!==null || queued}
          style={s.mark} testID={'trip-offline-complete-'+plan.id}
          onPress={()=>void edit(async()=> (await enqueue(tripId,{type:'COMPLETE_ACTIVITY',
            expectedTripVersion:stored.signed.bundle.sourceTripVersion,payload:{item_id:plan.id,patch:{status:'done'}}})).ok,
            'Saved on this device. Send it when you are online.')}>
          <Text style={s.buttonText}>{queued ? 'Waiting to be sent: ' : 'Mark as done: '}{plan.title}</Text>
        </Pressable>;
      })}
      {pending.length > 0 ? (
        <View style={s.queue} testID="trip-offline-queue">
          <Text style={s.title}>{countOf(pending.length, 'saved change')} {pending.some(e=>e.state==='conflict') ? 'to look at' : 'to send'}</Text>
          {pending.map((e) => (
            <View key={e.op.operationId} style={s.queueRow} testID={`trip-offline-op-${e.op.operationId}`}>
              <Text style={s.detail}>{changeWords(e.op.type)}. {e.note ? errorCopy(e.note, WHY[e.state]) : WHY[e.state]}</Text>
              {e.state === 'conflict' && <View>
                                {(() => {
                  const target=e.op.payload.item_id ?? e.op.payload.plan_id;
                  const item=c?.plans.find(p=>p.id===target);
                  if (refreshed===null || version!==refreshed || staleness?.stale || refreshed < (e.conflictVersion??0) ||
                      refreshed <= (e.op.expectedTripVersion??-1)) {
                    return <Text style={s.detail}>Refresh the offline copy to see the trip as it is now.</Text>;
                  }
                  if (target && (!item || item.status==='done' || item.status==='cancelled' || (item.mayChange===false && e.op.type==='COMPLETE_ACTIVITY'))) {
                    return <Text style={s.detail}>{item?.mayChange===false ? 'This is no longer yours to change' : 'This is no longer in the plan'}, so your change cannot be sent.</Text>;
                  }
                  return <>
                    {item && <Text style={s.detail}>In the plan now: {[item.title, item.dayDate ? formatISODay(item.dayDate, undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : ''].filter(Boolean).join(', ')}</Text>}
                    <Pressable accessibilityRole="button" disabled={busy!==null} style={({ pressed }) => [s.button, s.onWhite, pressed && s.pressed]}
                      testID={'trip-offline-retry-'+e.op.operationId}
                      onPress={()=>void edit(()=>resolveConflict(tripId,e.op.operationId,refreshed),'Your change is ready to be sent.')}>
                      <Text style={s.buttonText}>Keep my change</Text>
                    </Pressable>
                  </>;
                })()}
                <Pressable accessibilityRole="button" disabled={busy!==null} style={({ pressed }) => [s.button, s.onWhite, pressed && s.pressed]}
                  testID={'trip-offline-discard-'+e.op.operationId}
                  onPress={()=>void edit(()=>resolveConflict(tripId,e.op.operationId,'discard'),'Your change was dropped.')}>
                  <Text style={s.buttonText}>Drop my change</Text>
                </Pressable>
              </View>}
              {e.state === 'revalidate' && version !== null ? (
                <Pressable disabled={busy!==null} onPress={() => void edit(()=>revalidate(tripId,e.op.operationId,version),'Your change is ready to be sent.')} style={({ pressed }) => [s.button, s.onWhite, pressed && s.pressed]} testID={`trip-offline-confirm-${e.op.operationId}`} accessibilityRole="button">
                  <Text style={s.buttonText}>Yes, still do this</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {lastReplay && lastReplay.state === 'replayed' ? (
        <View style={s.queue} testID="trip-offline-replay-result">
          <Text style={s.detail}>
            {sentWords(lastReplay.counts)}
          </Text>
          {lastReplay.settled.filter((x) => x.outcome === 'conflict' || x.outcome === 'rejected').map((x) => (
            <Text key={x.op.operationId} style={[s.detail, { color: brand.strong }]}>{changeWords(x.op.type)}. {errorCopy(x.detail ?? '', x.outcome === 'conflict' ? WHY.conflict : 'The trip did not accept it.')}</Text>
          ))}
        </View>
      ) : null}

      {note ? <Text style={[s.detail, s.pad]} testID="trip-offline-note">{note}</Text> : null}

      <View style={s.buttons}>
        <Pressable onPress={() => void refresh()} disabled={busy !== null} style={({ pressed }) => [s.button, s.main, busy !== null && { opacity: 0.6 }, pressed && s.pressed]} testID="trip-offline-refresh" accessibilityRole="button">
          <RefreshCw size={18} strokeWidth={2.4} color={brand.paper} /><Text style={[s.buttonText, s.mainText]}>{busy === 'refresh' ? 'Refreshing…' : 'Refresh offline copy'}</Text>
        </Pressable>
        {pending.some((e) => e.state === 'pending' || e.state === 'held') ? (
          <Pressable onPress={() => void doReplay()} disabled={busy !== null} style={({ pressed }) => [s.button, pressed && s.pressed]} testID="trip-offline-replay" accessibilityRole="button">
            <Text style={s.buttonText}>{busy === 'replay' ? 'Sending…' : 'Send my changes'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingVertical: 14 },
  wrapWarn: tripCard.wrapAlarm,
  row: tripCard.row,
  head: { ...voice.card, color: brand.ink },
  title: tripCard.title,
  detail: { ...tripCard.detail, marginTop: 5 },
  pad: { paddingHorizontal: 20, paddingBottom: 8 },
  queue: { marginHorizontal: 12, marginTop: 8, padding: 16, gap: 10, borderRadius: 20, backgroundColor: brand.paper },
  queueRow: { gap: 8 },
  buttons: { ...tripCard.buttons, marginTop: 4, paddingHorizontal: 20, paddingVertical: 8 },
  button: { ...tripCard.button, marginTop: 8 },
  /** The saved changes stand on white, where a white button cannot be seen. */
  onWhite: { backgroundColor: brand.soft },
  buttonText: tripCard.buttonText,
  main: { minHeight: 50, borderRadius: 25, backgroundColor: brand.ink },
  mainText: { color: brand.paper },
  mark: { ...tripCard.button, marginHorizontal: 20, marginTop: 8 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
