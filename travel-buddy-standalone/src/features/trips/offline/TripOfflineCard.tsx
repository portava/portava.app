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
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts'; import { countOf, estimated, tripMoment } from '../shared/tripWords.ts';
import { formatISODay } from '../../../lib/dateTime/formatters.ts';
import { errorCopy } from '../../../lib/errorCopy.ts';
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { Download, RefreshCw, CloudOff } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts'; import { TripOfflineTiles, type TripTileSeams } from './TripOfflineTiles.tsx'; // census-trips TR340
import {
  fetchOfflineBundle, storeBundle, loadStoredBundle, loadQueue, replayQueue, revalidateOperation, bundleStaleness, copyNote, plansUnread, resolveOfflineConflict, enqueueOperation,
  type StoredBundle, type QueuedEntry, type ReplayResult,
} from './tripOffline.ts'; import { codeLabel, joinSentences, tr, withStop } from '../../../i18n/index.ts'; import { commaList } from '../../../lib/inLine.ts'; import { shownName } from '../../../lib/location/shownPlace.ts';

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

const CHANGE_WORDS: Record<string, string> = { JOIN_PLAN: tr('tripLive.changeJoinPlan'), LEAVE_PLAN: tr('tripLive.changeLeavePlan'), CANCEL_PLAN: tr('tripLive.changeCancelPlan'), COMPLETE_ACTIVITY: tr('tripLive.changeMarkDone') };
const changeWords = (type: string) => CHANGE_WORDS[type] ?? codeLabel(type.toLowerCase());
const WHY: Record<QueuedEntry['state'], string> = {
  pending: tr('tripLive.sentWhenYouReconnect'), held: tr('tripLive.heldUntilKernel'),
  conflict: tr('tripLive.reviewUpdatedTripBeforeRetrying'), revalidate: tr('tripLive.theServerAsksConfirmAgainstCurrentTrip'),
};
/** What became of the changes that were sent; only what happened is said. */
function sentWords(counts: Partial<Record<string, number>>): string {
  const n = (key: string) => counts[key] ?? 0, again = n('conflicted') + n('revalidate');
  const parts = [
    n('replayed') > 0 ? tr('tripLive.changesSent', { count: n('replayed') }) : '', n('duplicates') > 0 ? tr('tripLive.changesHadArrived', { count: n('duplicates') }) : '',
    again > 0 ? tr('tripLive.changesNeedLook', { count: again }) : '', n('rejected') > 0 ? tr('tripLive.changesNotAccepted', { count: n('rejected') }) : '',
  ].filter(Boolean);
  return parts.length > 0 ? withStop(commaList(parts)) : tr('tripLive.nothingToSend');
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
    catch { setStored(null); setNote(tr('tripLive.storageUnavailable')); }
  }, [tripId, loadStored, queue]);
  useEffect(() => { void load(); }, [load]);

  const refresh = useCallback(async () => {
    setBusy('refresh'); setRefreshed(null); setNote(null);
    try {
      const r = await fetchBundle(tripId);
      if (r.state === 'ok' && plansUnread(r.signed.bundle) && stored && !plansUnread(stored.signed.bundle) && !bundleStaleness(stored.signed.bundle, now(), r.signed.bundle.sourceTripVersion).stale) { setRefreshed(r.signed.bundle.sourceTripVersion); setNote(tr('tripLive.notRefreshedStoredCopyUnchanged', { plansUnread: plansUnread(r.signed.bundle) ?? '' })); } /* it is of the same version, and whole */ else if (r.state === 'ok') { setStored(await store(tripId, r.signed, now())); setRefreshed(r.signed.bundle.sourceTripVersion); setNote(tr('tripLive.offlineCopyRefreshed')); }
      else if (r.state === 'revoked') { setStored(null); setPending([]); setNote(tr('tripLive.accessEndedSavedItineraryRemoved')); }
      else if (r.state === 'off') setNote(tr('tripLive.offlineCopiesNotIssuedHere'));
      else setNote(tr(stored ? 'tripLive.couldNotRefreshStoredCopyIfAny' : 'tripLive.couldNotRefreshOfflineCopy', { detail: errorCopy(r.detail, tr('tripLive.tryAgainLater')) }));
    } catch { setNote(tr('tripLive.couldNotSaveOfflineCopyTraveler')); }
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
      else if (r.state === 'revoked') { setStored(null); setPending([]); setNote(tr('tripLive.accessEndedSavedItineraryRemoved')); }
      else if (r.state === 'unavailable') setNote(tr('tripLive.couldNotReplayNothingDropped', { detail: errorCopy(r.detail, tr('tripLive.tryAgainLater')) }));
      else if (r.state === 'off') setNote(tr('tripLive.replayNotAvailableHereQueueKept'));
    } catch { setNote(tr('tripLive.couldNotVerifyReplayCheckSavedQueue')); }
    finally { setBusy(null); }
  }, [tripId, replay]);

  async function edit(action:()=>Promise<boolean>, success:string) {
    setBusy('edit');
    try {
      const changed=await action();
      setPending(await queue(tripId));
      setLastReplay(null);
      setNote(changed ? success : tr('tripLive.theSavedChangeTripVersionChangedRefresh'));
    } catch { setNote(tr('tripLive.couldNotVerifySavedChangesCheckQueue')); }
    finally { setBusy(null); }
  }

  if (stored === undefined) {
    return <View style={s.wrap} testID="trip-offline-loading"><ActivityIndicator size="small" color={color.signal} style={{ margin: space.lg }} /></View>;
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
        {stored ? <Download size={16} color={staleness?.stale ? color.warn : color.success} /> : <CloudOff size={16} color={color.mute} />}
        <View style={{ flex: 1 }}>
          <Text style={s.title} testID="trip-offline-headline">
            {stored ? (staleness?.stale ? tr('tripLive.offlineCopyIsStale') : plansUnread(stored.signed.bundle) ? tr('tripLive.offlineCopyNotComplete') : tr('tripLive.offlineCopyReady')) : tr('tripLive.noOfflineCopyYet')}
          </Text>
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-summary">
              {tr('tripLive.goodUntilInIt', { time: tripMoment(stored.signed.bundle.expiresAt, null, now()), plans: countOf(c.plans.length, 'plan'), fixedTimes: countOf(c.nextCommitments.length, 'fixed time'), addresses: countOf(c.criticalAddresses.length, 'address'), places: countOf(c.meetingPoints.length, 'meeting place') })}
            </Text>
          ) : (
            <Text style={s.detail}>{tr('tripLive.refreshOnceWhileOnlineKeepPlanAddresses')}</Text>
          )}
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-route">
              {c.selectedRoute
                ? joinSentences(tr('tripLive.routeIsInIt', { stops: countOf(c.selectedRoute.stops.length, 'stop'), travelTimes: countOf(c.selectedRoute.hops.length, 'travel time') }), c.selectedRoute.unplaced.length > 0 && tr('tripLive.plansNotPartOfRoute', { count: c.selectedRoute.unplaced.length }))
                : tr('tripLive.routeNotInIt')}
            </Text>
          ) : null}
          {stored && c ? (
            <Text style={s.detail} testID="trip-offline-windows">
              {c.certifiedContext.freeWindows
                ? tr('tripLive.freeTimeIsInIt', { slots: estimated(countOf(c.certifiedContext.freeWindows.length, 'slot'), c.certifiedContext.freeWindows.every((w) => w.certified)) })
                : tr('tripLive.freeTimeNotInIt')}
            </Text>
          ) : null}
          {stored?.signed.bundle.notCarried?.moreReservations ? <Text style={s.detail} testID="trip-offline-more">{copyNote(stored.signed.bundle.notCarried.moreReservations, tr('tripLive.moreBookingsNotShown'))}</Text> : null}{stored && plansUnread(stored.signed.bundle) ? <Text style={[s.detail, { color: color.warn }]} testID="trip-offline-incomplete">{tr('tripLive.notCompleteRefreshWhileOnline', { plansUnread: plansUnread(stored.signed.bundle) ?? '' })}</Text> : null}{staleness?.stale ? <Text style={[s.detail, { color: color.warn }]} testID="trip-offline-stale">{joinSentences(staleness.because === 'version_behind' ? tr('tripLive.tripChangedSinceCopy') : tr('tripLive.copyTooOld'), tr('tripLive.refreshItWhileOnline'))}</Text> : null}{tileOwner ? <TripOfflineTiles tripId={tileOwner} stored={stored} destination={destination} {...tiles} /> : null}{/* census-trips TR340 */}
        </View>
      </View>

      {stored && c && !staleness?.stale && c.plans.filter(p=>(p.status==='confirmed' || p.status==='active') && p.mayChange!==false).map(plan=>{
        const queued=pending.some(e=>e.op.type==='COMPLETE_ACTIVITY' && e.op.payload.item_id===plan.id);
        return <Pressable key={plan.id} accessibilityRole="button" disabled={busy!==null || queued}
          style={s.button} testID={'trip-offline-complete-'+plan.id}
          onPress={()=>void edit(async()=> (await enqueue(tripId,{type:'COMPLETE_ACTIVITY',
            expectedTripVersion:stored.signed.bundle.sourceTripVersion,payload:{item_id:plan.id,patch:{status:'done'}}})).ok,
            tr('tripLive.completionSavedDeviceReplayWhenConnected'))}>
          <Text style={s.buttonText}>{queued ? tr('tripLive.completionPendingFor', { title: shownName(plan.title) }) : tr('tripLive.queueCompletionFor', { title: shownName(plan.title) })}</Text>
        </Pressable>;
      })}
      {pending.length > 0 ? (
        <View style={s.queue} testID="trip-offline-queue">
          <Text style={s.title}>{pending.some(e=>e.state==='conflict')?tr('tripLive.savedChangeSReview',{count:pending.length}):tr('tripLive.changeSQueuedReconnect',{count:pending.length})}</Text>
          {pending.map((e) => (
            <View key={e.op.operationId} style={s.queueRow} testID={`trip-offline-op-${e.op.operationId}`}>
              <Text style={s.detail}>{joinSentences(withStop(changeWords(e.op.type)), e.note ? errorCopy(e.note, WHY[e.state]) : WHY[e.state])}</Text>
              {e.state === 'conflict' && <View>
                                {(() => {
                  const target=e.op.payload.item_id ?? e.op.payload.plan_id;
                  const item=c?.plans.find(p=>p.id===target);
                  if (refreshed===null || version!==refreshed || staleness?.stale || refreshed < (e.conflictVersion??0) ||
                      refreshed <= (e.op.expectedTripVersion??-1)) {
                    return <Text style={s.detail}>{tr('tripLive.refreshOfflineCopyReviewCurrentTrip')}</Text>;
                  }
                  if (target && (!item || item.status==='done' || item.status==='cancelled' || (item.mayChange===false && e.op.type==='COMPLETE_ACTIVITY'))) {
                    return <Text style={s.detail}>{item?.mayChange===false ? tr('tripLive.noLongerYoursToChange') : tr('tripLive.thisActivityNoLongerAvailableSavedChange')}</Text>;
                  }
                  return <>
                    {item && <Text style={s.detail}>{tr('tripLive.inThePlanNow', { what: commaList([shownName(item.title), item.dayDate ? formatISODay(item.dayDate, { weekday: 'short', month: 'short', day: 'numeric' }) : ''].filter(Boolean)) })}</Text>}
                    <Pressable accessibilityRole="button" disabled={busy!==null} style={s.button}
                      testID={'trip-offline-retry-'+e.op.operationId}
                      onPress={()=>void edit(()=>resolveConflict(tripId,e.op.operationId,refreshed),tr('tripLive.reviewedChangeQueuedReplay'))}>
                      <Text style={s.buttonText}>{tr('tripLive.keepMyChange')}</Text>
                    </Pressable>
                  </>;
                })()}
                <Pressable accessibilityRole="button" disabled={busy!==null} style={s.button}
                  testID={'trip-offline-discard-'+e.op.operationId}
                  onPress={()=>void edit(()=>resolveConflict(tripId,e.op.operationId,'discard'),tr('tripLive.savedChangeDiscarded'))}>
                  <Text style={s.buttonText}>{tr('tripLive.discardSavedChange')}</Text>
                </Pressable>
              </View>}
              {e.state === 'revalidate' && version !== null ? (
                <Pressable disabled={busy!==null} onPress={() => void edit(()=>revalidate(tripId,e.op.operationId,version),tr('tripLive.reviewedChangeQueuedReplay'))} style={s.button} testID={`trip-offline-confirm-${e.op.operationId}`} accessibilityRole="button">
                  <Text style={s.buttonText}>{tr('tripLive.confirmAgainstCurrentTrip')}</Text>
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
            <Text key={x.op.operationId} style={[s.detail, { color: color.warn }]}>{joinSentences(withStop(changeWords(x.op.type)), errorCopy(x.detail ?? '', x.outcome === 'conflict' ? WHY.conflict : tr('tripLive.tripDidNotAcceptIt')))}</Text>
          ))}
        </View>
      ) : null}

      {note ? <Text style={[s.detail, s.pad]} testID="trip-offline-note">{note}</Text> : null}

      <View style={s.buttons}>
        <Pressable onPress={() => void refresh()} disabled={busy !== null} style={s.button} testID="trip-offline-refresh" accessibilityRole="button">
          <RefreshCw size={12} color={color.ink} /><Text style={s.buttonText}>{busy === 'refresh' ? tr('tripLive.refreshing') : tr('tripLive.refreshOfflineCopy')}</Text>
        </Pressable>
        {pending.some((e) => e.state === 'pending' || e.state === 'held') ? (
          <Pressable onPress={() => void doReplay()} disabled={busy !== null} style={s.button} testID="trip-offline-replay" accessibilityRole="button">
            <Text style={s.buttonText}>{busy === 'replay' ? tr('common.sending') : tr('tripLive.replayQueuedChanges')}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden' },
  wrapWarn: { borderColor: color.warn },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  pad: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  queue: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.xs },
  queueRow: { gap: space.xs },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
  button: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  buttonText: { ...t.small, color: color.ink, flexShrink: 1 },
});
