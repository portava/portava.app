/**
 * TripFreeTimeCard — TM-live (WP-11) TRIP-F21, part one: §7.3 freedom windows,
 * §13 opportunities per window, and §11.3 "I'm bored". census-trips TR133,
 * TR186, TR195, TR197.
 *
 *   - Free time: the server's windows (and whether they are certified), with
 *     the options §13 compiled for each; a conflict count when there is one.
 *   - "I'm bored": the window containing now and what can be done in it, or
 *     the server's own sentence for "not free now" / "nothing compiled".
 *   - "Add to plan": ADD_PLAN through the kernel; shown as added only when the
 *     server says so, and refused by name when the kernel is off.
 *
 * Discovery is withheld when the server's §17.2 switch is not NORMAL, in the
 * server's words. A failed or refused projection is "couldn't load", never a
 * free day. Off renders nothing.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import {router} from 'expo-router';
import {rabProduct} from '../../../services/rentABuddy.ts';
import { Clock, Sparkles } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { failureLine } from '../../live/liveApi.ts';
import {
  fetchFreedomWindows, fetchTripOpportunities, fetchBored, acceptOpportunity, writeLine,
  tripClock, tripZoneNote,
  type TripRead, type FreedomView, type OpportunitiesView, type BoredView, type TripExperience,
  boredIdeasWords, boredWindowWords, ideaWords, lengthWords, tripSpan,
} from './tripFreeTime.ts'; import { estimated } from '../shared/tripWords.ts'; import { tr } from '../../../i18n/index.ts'; import { dotted, fromTo } from '../../../lib/inLine.ts';

export function TripFreeTimeCard({ tripId }: { tripId: string }) {
  'use no memo'; // its words depend on today
  const [pilot,setPilot]=useState<Record<string,string>>({});
  const [free, setFree] = useState<TripRead<FreedomView> | undefined>(undefined);
  const [opps, setOpps] = useState<TripRead<OpportunitiesView> | undefined>(undefined);
  const [bored, setBored] = useState<TripRead<BoredView> | null>(null);
  const [asking, setAsking] = useState(false);
  const [added, setAdded] = useState<Record<string, { text: string; /** In the plan now: nothing left to press. */ done: boolean }>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFree(undefined); setOpps(undefined);
    const [f, o] = await Promise.all([fetchFreedomWindows(tripId), fetchTripOpportunities(tripId)]);
    setFree(f); setOpps(o);
  }, [tripId]);
  useEffect(() => { void load(); }, [load]);

  useEffect(()=>{
    let current=true;setPilot({});
    if(free?.state==='ok'&&free.value.windows.length&&opps?.state==='ok'&&!opps.value.suppressed){
      void rabProduct<{windows:{id:string;assignment:{arm:string}}[]}>('gaps?trip='+tripId).then(r=>{
        if(current&&r.ok)setPilot(Object.fromEntries(r.data.data.windows.map(w=>[w.id,w.assignment.arm])));
      });
    }
    return()=>{current=false;};
  },[tripId,free,opps]);

  const askBored = useCallback(async () => {
    setAsking(true);
    setBored(await fetchBored(tripId));
    setAsking(false);
  }, [tripId]);

  const add = useCallback(async (e: TripExperience) => {
    if (busy) return;
    setBusy(true);
    const r = await acceptOpportunity(tripId, e.id);
    setBusy(false);
    setAdded((m) => ({ ...m, [e.id]: { text: r.ok ? (r.value.duplicate ? tr('tripLive.alreadyInYourPlan') : tr('tripLive.addedPlanTentative')) : writeLine(r), done: r.ok && !r.value.duplicate } }));
  }, [busy, tripId]);

  if (free?.state === 'off' && opps?.state !== 'ok') return null;

  const zone = (free?.state === 'ok' ? free.value.timezone : null) ?? (bored?.state === 'ok' ? bored.value.timezone : null);
  const hhmm = (iso: string | null | undefined) => tripClock(iso, zone);
  const zoneNote = tripZoneNote(zone);
  const byWindow = new Map((opps?.state === 'ok' ? opps.value.windows : []).map((w) => [w.windowId, w]));

  const option = (where: string) => (e: TripExperience) => (
    <View key={e.id} style={s.option} testID={`trip-${where}-option-${e.id}`}>
      <View style={{ flex: 1 }}>
        <Text style={s.optTitle}>{e.name}</Text>
        <Text style={s.meta}>{dotted(fromTo(hhmm(e.arriveAt), hhmm(e.leaveBy), '–'), !!e.stayMinutes && tr('tripLive.there', { span: lengthWords(e.stayMinutes) }))}</Text>
        {ideaWords(e) ? <Text style={s.meta}>{ideaWords(e)}</Text> : null}
        {added[e.id] ? <Text style={s.note} testID={`trip-${where}-option-${e.id}-result`}>{added[e.id].text}</Text> : null}
      </View>
      {!added[e.id]?.done ? (
        <Pressable style={s.chip} accessibilityRole="button" accessibilityLabel={tr('tripLive.addIdeaToPlan', { name: e.name })} disabled={busy} onPress={() => void add(e)} testID={`trip-${where}-option-${e.id}-add`}><Text style={s.chipText}>{tr('tripLive.addToPlan')}</Text></Pressable>
      ) : null}
    </View>
  );

  return (
    <View style={s.wrap} testID="trip-free-time-card">
      <View style={s.headRow}><Clock size={16} color={color.deep} /><Text style={s.title}>{tr('tripLive.freeTime')}</Text></View>

      {free === undefined ? <ActivityIndicator size="small" color={color.signal} testID="trip-free-loading" />
        : free.state === 'failed' ? (
          <View testID="trip-free-failed">
            <Text style={s.error}>{failureLine(free.call, tr('tripLive.yourFreeTime'))}</Text>
            <Pressable accessibilityRole="button" onPress={() => void load()} testID="trip-free-retry"><Text style={s.action}>{tr('common.tryAgain')}</Text></Pressable>
          </View>
        ) : free.state === 'ok' ? (
          <>
            {free.value.windows.length === 0 ? <Text style={s.detail} testID="trip-free-none">{tr('tripLive.noFreeWindowsTimeline')}</Text> : null}
            {free.value.conflicts.length > 0 ? <Text style={s.error} testID="trip-free-conflicts">{tr('tripLive.timingConflictsTripFreeTimeAroundThem', { count: free.value.conflicts.length })}</Text> : null}
            {zoneNote && free.value.windows.length > 0 ? <Text style={s.meta} testID="trip-free-zone">{zoneNote}</Text> : null}
            {free.value.windows.slice(0, 4).map((w) => {
              const p = byWindow.get(w.id);
              return (
                <View key={w.id} style={s.window} testID={`trip-window-${w.id}`}>
                  {pilot[w.id]&&<Pressable accessibilityRole="button" onPress={()=>router.push(pilot[w.id]==='gap'?{pathname:'/(rent-a-buddy)/marketplace-tools',params:{mode:'gaps',trip:tripId,window:w.id}} as any:'/(rent-a-buddy)/search' as any)}><Text style={s.action}>{pilot[w.id]==='gap'?tr('tripLive.planBuddyOutingFirmReturn'):tr('tripLive.browseBuddies')}</Text></Pressable>}
                  <Text style={s.optTitle}>{dotted(tripSpan(w.beginsAt, w.endsAt, zone), estimated(lengthWords(w.durationMinutes), w.certified))}</Text>
                  {w.requiredDestination ? <Text style={s.meta}>{tr('tripLive.thenNextCommitment', { hhmm: hhmm(w.requiredDestination.arriveBy) })}</Text> : null}
                  {opps?.state === 'ok' && opps.value.suppressed ? null : p ? p.executable.slice(0, 2).map(option('window')) : null}
                </View>
              );
            })}
          </>
        ) : null}

      {opps?.state === 'failed' ? <Text style={s.error} testID="trip-opps-failed">{failureLine(opps.call, tr('tripLive.optionsForYourFreeTime'))}</Text> : null}
      {opps?.state === 'ok' && opps.value.suppressed ? (
        <Text style={s.detail} testID="trip-opps-suppressed">{opps.value.attentionMode === 'SAFETY_EVENT' ? tr('tripLive.ideasOnHoldSafe') : tr('tripLive.ideasOnHoldProblem')}</Text>
      ) : null}

      <Pressable accessibilityRole="button" style={s.goBtn} disabled={asking} onPress={() => void askBored()} testID="trip-bored">
        <Sparkles size={12} color={color.onInk} /><Text style={s.goText}>{tr('tripLive.imBored')}</Text>
      </Pressable>
      {asking ? <ActivityIndicator size="small" color={color.signal} /> : null}
      {bored?.state === 'failed' ? <Text style={s.error} testID="trip-bored-failed">{failureLine(bored.call, tr('tripLive.whatYouCouldDoNow'))}</Text> : null}
      {bored?.state === 'off' ? <Text style={s.detail} testID="trip-bored-off">{tr('memories.thisNotAvailableYet')}</Text> : null}
      {bored?.state === 'ok' ? (
        <View testID="trip-bored-answer">
          <Text style={s.detail} testID="trip-bored-window">{boredWindowWords(bored.value)}</Text>
          {bored.value.candidates && !bored.value.candidates.suppressed ? bored.value.candidates.executable.slice(0, 4).map(option('bored')) : null}
          {boredIdeasWords(bored.value) ? <Text style={s.meta} testID="trip-bored-reading">{boredIdeasWords(bored.value)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.xs, ...shadow.card },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  title: { ...t.bodyStrong, color: color.ink },
  window: { paddingVertical: space.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze, gap: 2 },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  optTitle: { ...t.bodyStrong, color: color.ink },
  detail: { ...t.small, color: color.ink },
  meta: { ...t.stamp, color: color.mute },
  error: { ...t.small, color: color.warn },
  note: { ...t.small, color: color.deep },
  action: { ...t.stamp, color: color.deep, fontWeight: '600' },
  chip: { paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  chipText: { ...t.stamp, color: color.ink },
  goBtn: { flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-start', marginTop: space.sm, paddingVertical: space.xs, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: color.deep },
  goText: { ...t.stamp, color: color.onInk, fontWeight: '700' },
});
