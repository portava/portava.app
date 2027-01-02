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
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import {router} from 'expo-router';
import {rabProduct} from '../../../services/rentABuddy.ts';
import { Plus, Sparkles } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { serverAdds } from '../../live/liveApi.ts';
import {
  fetchFreedomWindows, fetchTripOpportunities, fetchBored, acceptOpportunity, writeLine,
  tripClock, tripZoneNote,
  type TripRead, type FreedomView, type OpportunitiesView, type BoredView, type TripExperience,
  boredIdeasWords, boredWindowWords, FREE_TIME_WITHHELD, ideaWords, lengthWords, noFreeTimeMeans, tripSpan,
} from './tripFreeTime.ts';

/** A failed answer is not "nothing", and this says which of the two it is; then the server's own sentence, where it has one for people. */
function notLoaded(call: Extract<TripRead<unknown>, { state: 'failed' }>['call'], what: string, not: string): string {
  const said = serverAdds(call);
  return `${what} could not be loaded. That does not mean ${not}.${said ? ` ${said}` : ''}`;
}

export function TripFreeTimeCard({ tripId }: { tripId: string }) {
  'use no memo'; // its words depend on today
  const [pilot,setPilot]=useState<Record<string,string>>({});
  const [free, setFree] = useState<TripRead<FreedomView> | undefined>(undefined);
  const [opps, setOpps] = useState<TripRead<OpportunitiesView> | undefined>(undefined);
  const [bored, setBored] = useState<TripRead<BoredView> | null>(null), [noneMeans, setNoneMeans] = useState<ReturnType<typeof noFreeTimeMeans>>('unknown'), reading = useRef(0);
  const [asking, setAsking] = useState(false);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    reading.current += 1; setFree(undefined); setOpps(undefined); setBored((b) => (b?.state === 'ok' && !b.value.window && !b.value.nextWindow ? null : b)); // "none" and "we cannot say" were about the reading before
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
    const answer = await fetchBored(tripId), at = reading.current;
    if (answer.state === 'ok' && !answer.value.window && !answer.value.nextWindow) { // it does not say why, so the free time is read again: what stands above may have failed or be old
      const now = await fetchFreedomWindows(tripId);
      if (now.state === 'ok' && at === reading.current) setFree(now); // not over a newer reading
      setNoneMeans(noFreeTimeMeans(now.state === 'ok' ? now.value : null, Date.now()));
    }
    setBored(answer);
    setAsking(false);
  }, [tripId]);

  const add = useCallback(async (e: TripExperience) => {
    if (busy) return;
    setBusy(true);
    const r = await acceptOpportunity(tripId, e.id);
    setBusy(false);
    setAdded((m) => ({ ...m, [e.id]: r.ok ? (r.value.duplicate ? 'Already in your plan.' : 'Added to your plan as tentative.') : writeLine(r, 'We got no answer, so we cannot say whether it was added. Try again. It will not be added twice.') }));
  }, [busy, tripId]);

  if (free?.state === 'off' && opps?.state !== 'ok') return null;

  const zone = (free?.state === 'ok' ? free.value.timezone : null) ?? (bored?.state === 'ok' ? bored.value.timezone : null);
  const hhmm = (iso: string | null | undefined) => tripClock(iso, zone);
  const zoneNote = tripZoneNote(zone), withheld = free?.state === 'ok' ? free.value.withheld : null;
  const byWindow = new Map((opps?.state === 'ok' ? opps.value.windows : []).map((w) => [w.windowId, w]));

  const option = (where: string) => (e: TripExperience) => (
    <View key={e.id} style={s.option} testID={`trip-${where}-option-${e.id}`}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150 }}>
        <Text style={s.optTitle}>{e.name}</Text>
        <Text style={s.meta}>{hhmm(e.arriveAt)} to {hhmm(e.leaveBy)}{e.stayMinutes ? `, ${lengthWords(e.stayMinutes)} there` : ''}</Text>
        {ideaWords(e) ? <Text style={s.meta}>{ideaWords(e)}</Text> : null}
        {added[e.id] ? <Text accessibilityRole="alert" style={s.note} testID={`trip-${where}-option-${e.id}-result`}>{added[e.id]}</Text> : null}
      </View>
      {!added[e.id] || !added[e.id].startsWith('Added') ? (
        <Pressable style={({ pressed }) => [s.add, busy && s.off, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`Add ${e.name} to the plan`} disabled={busy} onPress={() => void add(e)} testID={`trip-${where}-option-${e.id}-add`}><Plus size={18} strokeWidth={2.4} color={brand.ink} /><Text style={s.chipText}>Add to plan</Text></Pressable>
      ) : null}
    </View>
  );

  return (
    <View style={s.wrap} testID="trip-free-time-card">
      <Text accessibilityRole="header" style={s.title}>Free time</Text>

      {free === undefined ? <ActivityIndicator size="small" color={brand.ink} style={s.waiting} testID="trip-free-loading" />
        : free.state === 'failed' ? (
          <View testID="trip-free-failed">
            <Text style={s.error}>{notLoaded(free.call, 'Your free time', 'you have none')}</Text>
            <Pressable accessibilityRole="button" onPress={() => void load()} testID="trip-free-retry" style={s.again}><Text style={s.action}>Try again</Text></Pressable>
          </View>
        ) : free.state === 'ok' ? (
          <>
            {withheld ? <Text style={s.error} testID="trip-free-withheld">{FREE_TIME_WITHHELD}</Text> : free.value.windows.length === 0 ? <Text style={s.detail} testID="trip-free-none">No free time was found between the fixed plans of this trip.</Text> : null}{withheld === 'unread' ? <Pressable accessibilityRole="button" accessibilityLabel="Try again to work out your free time" onPress={() => { setBored(null); void load(); }} testID="trip-free-withheld-retry" style={s.again}><Text style={s.action}>Try again</Text></Pressable> : null}
            {free.value.conflicts.length > 0 ? <Text style={s.error} testID="trip-free-conflicts">{free.value.conflicts.length === 1 ? 'Two things in this plan clash.' : `There are ${free.value.conflicts.length} clashes in this plan.`}{withheld ? '' /* none is shown */ : ' The free time around them may be wrong.'}</Text> : null}
            {zoneNote && free.value.windows.length > 0 ? <Text style={s.meta} testID="trip-free-zone">{zoneNote}</Text> : null}
            {free.value.windows.slice(0, 4).map((w) => {
              const p = byWindow.get(w.id);
              return (
                <View key={w.id} style={s.window} testID={`trip-window-${w.id}`}>
                  {pilot[w.id]&&<Pressable accessibilityRole="button" onPress={()=>router.push(pilot[w.id]==='gap'?{pathname:'/(rent-a-buddy)/marketplace-tools',params:{mode:'gaps',trip:tripId,window:w.id}} as any:'/(rent-a-buddy)/search' as any)} style={s.again}><Text style={s.action}>{pilot[w.id]==='gap'?'Plan a Buddy outing with a fixed return time':'Browse Buddies'}</Text></Pressable>}
                  <Text style={s.span}>{tripSpan(w.beginsAt, w.endsAt, zone)}, {lengthWords(w.durationMinutes)}{w.certified ? '' : ' (estimate)'}</Text>
                  {w.requiredDestination ? <Text style={s.meta}>Be at your next fixed plan by {hhmm(w.requiredDestination.arriveBy)}</Text> : null}
                  {opps?.state === 'ok' && opps.value.suppressed ? null : p ? p.executable.slice(0, 2).map(option('window')) : null}
                </View>
              );
            })}
          </>
        ) : null}

      {opps?.state === 'failed' ? <Text style={s.error} testID="trip-opps-failed">{notLoaded(opps.call, 'Ideas for your free time', 'there are none')}</Text> : null}{opps?.state === 'failed' && free?.state === 'ok' ? <Pressable accessibilityRole="button" accessibilityLabel="Try again to load ideas for your free time" onPress={() => void load()} testID="trip-opps-retry" style={s.again}><Text style={s.action}>Try again</Text></Pressable> : null}
      {opps?.state === 'ok' && opps.value.suppressed ? (
        <Text style={s.detail} testID="trip-opps-suppressed">{opps.value.attentionMode === 'SAFETY_EVENT' ? 'Ideas are on hold until everybody is safe.' : 'Ideas are on hold until the problem on this trip is solved.'}</Text>
      ) : null}

      <Pressable accessibilityRole="button" accessibilityLabel="I'm bored" accessibilityState={{ busy: asking, disabled: asking }} style={({ pressed }) => [s.goBtn, pressed && s.pressed]} disabled={asking} onPress={() => void askBored()} testID="trip-bored">
        {asking ? <ActivityIndicator size="small" color={brand.paper} /> : <Sparkles size={19} strokeWidth={2.3} color={brand.paper} />}<Text style={s.goText}>I'm bored</Text>
      </Pressable>
      {bored?.state === 'failed' ? <Text accessibilityRole="alert" style={s.error} testID="trip-bored-failed">{notLoaded(bored.call, 'Ideas for right now', 'there are none')}</Text> : null}
      {bored?.state === 'off' ? <Text style={s.detail} testID="trip-bored-off">This is not available yet.</Text> : null}
      {bored?.state === 'ok' ? (
        <View testID="trip-bored-answer">
          <Text style={s.detail} testID="trip-bored-window">{boredWindowWords(bored.value, noneMeans)}</Text>
          {bored.value.candidates && !bored.value.candidates.suppressed ? bored.value.candidates.executable.slice(0, 4).map(option('bored')) : null}
          {boredIdeasWords(bored.value) ? <Text style={s.meta} testID="trip-bored-reading">{boredIdeasWords(bored.value)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, marginTop: 14, paddingVertical: 20, paddingHorizontal: 20 },
  title: { ...voice.section, color: brand.ink },
  waiting: { alignSelf: 'flex-start', marginTop: 14 },
  window: { marginTop: 16 },
  span: { ...tripCard.title, fontVariant: ['tabular-nums'] },
  option: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 10, padding: 16, borderRadius: 20, backgroundColor: brand.paper },
  optTitle: tripCard.title,
  detail: { ...tripCard.body, marginTop: 8 },
  meta: tripCard.detail,
  error: { ...tripCard.body, color: brand.strong, marginTop: 8 },
  note: { ...tripCard.detail, color: brand.ink, fontWeight: '600' },
  again: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  action: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
  add: { ...tripCard.button, backgroundColor: brand.soft, paddingHorizontal: 14 },
  chipText: tripCard.buttonText,
  off: { opacity: 0.5 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  goBtn: { ...tripCard.button, alignSelf: 'stretch', minHeight: 52, borderRadius: 26, marginTop: 18, backgroundColor: brand.ink },
  goText: { ...voice.button, color: brand.paper },
});
