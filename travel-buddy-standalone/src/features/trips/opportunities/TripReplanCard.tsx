/**
 * TripReplanCard — TM-live (WP-11) TRIP-F21, part two: §11.3 "Replan today",
 * §12.1 simulatePlan, §9.4 impact preview, and §16 Trip Pulse. census-trips
 * TR196, TR209.
 *
 *   - "Replan today" asks for a candidate diff. It NEVER changes the plan: the
 *     card says so, lists each proposed move / cancel / add with the server's
 *     reason, and offers two read-only checks per change — Simulate (is the
 *     schedule it implies feasible?) and Impact (who and what it touches).
 *   - "Send as proposals" is the only write: shared changes become proposals
 *     the crew votes on (CREATE_PROPOSAL, kernel only). The server's own word
 *     on what it created or skipped is shown.
 *   - Trip Pulse: how many signals the server kept for this trip, and which of
 *     its sources could not be read — an unread source is named, never
 *     silently a quiet trip.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { Shuffle } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { dot } from '../../../theme/tokens.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { failureLine } from '../../live/liveApi.ts';
import {
  replanToday, simulateChange, previewChange, fetchTripPulse, changeOf, writeLine,
  tripMoment, tripZoneNote, unreadWords, replanWords, entryWords, DECISION_WORDS,
  type TripRead, type TripWrite, type ReplanView, type ReplanEntry, type TripPulseView,
} from './tripFreeTime.ts';
import { countOf } from '../shared/tripWords.ts';
import { DatePickerField } from '../../../components/DatePickerField';
import { formatISODay } from '../../../lib/dateTime/formatters.ts';

const OP_WORDS: Record<string, string> = { move: 'Move', cancel: 'Cancel', add: 'Add', keep: 'Keep' };

export function TripReplanCard({ tripId }: { tripId: string }) {
  const [pulse, setPulse] = useState<TripRead<TripPulseView> | undefined>(undefined);
  const [plan, setPlan] = useState<TripWrite<ReplanView> | null>(null);
  const [day,setDay]=useState('');
  const [alternateDay,setAlternateDay]=useState('');
  const [alternate,setAlternate]=useState<{planId:string;day:string}|undefined>();
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const loadPulse = useCallback(async () => { setPulse(undefined); setPulse(await fetchTripPulse(tripId)); }, [tripId]);
  useEffect(() => { void loadPulse(); }, [loadPulse]);

  const replan = useCallback(async () => {
    if (busy) return;
    setBusy(true); setChecks({}); setSent(null);
    setAlternate(undefined);setAlternateDay('');setPlan(await replanToday(tripId,day?{day}:{}));
    setBusy(false);
  }, [busy, tripId, day]);

  async function compareDate(planId:string) {
    if(busy || !plan?.ok)return;
    const choice={planId,day:alternateDay};
    setBusy(true);setChecks({});setSent(null);setAlternate(choice);
    try {setPlan(await replanToday(tripId,{day:plan.value.day,alternate:choice}));} finally {setBusy(false);}
  }

  const check = useCallback(async (i: number, e: ReplanEntry, what: 'simulate' | 'impact') => {
    const change = changeOf(e), zone = plan?.ok ? plan.value.timezone : null;
    if (!change) return;
    const key = `${i}:${what}`;
    setChecks((c) => ({ ...c, [key]: '…' }));
    if (what === 'simulate') {
      const r = await simulateChange(tripId, change, zone);
      setChecks((c) => ({ ...c, [key]: r.ok ? `${r.value.feasibility === 'FEASIBLE' ? 'This works with the rest of the plan.' : r.value.feasibility === 'INFEASIBLE' ? `This does not work: it clashes with ${countOf(r.value.conflicts, 'other thing')} on the plan.` : 'We cannot tell whether this works.'}${[...r.value.safety, ...r.value.unread].map((line) => `\n${line}`).join('')}` : writeLine(r) }));
    } else {
      const r = await previewChange(tripId, change, zone);
      setChecks((c) => ({ ...c, [key]: r.ok ? `${r.value.summary}${r.value.bookingsAtRisk > 0 ? ` ${countOf(r.value.bookingsAtRisk, 'booking')} may be lost.` : ''} ${DECISION_WORDS[r.value.decisionRule] ?? DECISION_WORDS.host}${[...r.value.safety, ...r.value.unread].map((line) => `\n${line}`).join('')}` : writeLine(r) }));
    }
  }, [tripId, plan]);

  const propose = useCallback(async () => {
    if (busy || !plan?.ok) return;
    setBusy(true);
    const r = await replanToday(tripId, { createProposals: true,day:plan.value.day,reviewToken:plan.value.reviewToken,...(alternate?{alternate}:{}) });
    setBusy(false);
    if (!r.ok) { setSent(writeLine(r, 'We got no answer, so we cannot say whether the proposals were sent. Open this trip again and look under "Open votes" before you send them once more.')); return; }
    if (r.value.skipped) { setSent('Nothing was sent to the crew. Sending proposals from here is not available yet.'); return; }
    const made = r.value.created.filter((c) => c.proposalId).length;
    const refused = r.value.created.filter((c) => !c.proposalId);
    setSent(`${made} proposal${made === 1 ? '' : 's'} sent to the crew${refused.length ? `; ${refused.length} could not be sent. Review the day again, then send the rest` : ''}.`);
  }, [busy, tripId,plan,alternate]);

  // Pulse and replan sit behind the same operational gate: off means this card has nothing to offer.
  if (pulse?.state === 'off') return null;

  return (
    <View testID="trip-replan-card">
      {(
        <View testID="trip-pulse" style={s.pulse}>
          <Text accessibilityRole="header" style={s.title}>Trip pulse</Text>
          {pulse === undefined ? <ActivityIndicator size="small" color={brand.ink} style={s.waiting} />
            : pulse.state === 'failed' ? (
              <View testID="trip-pulse-failed">
                <Text style={s.error}>{failureLine(pulse.call, 'the trip pulse', 'nothing changed')}</Text>
                <Pressable accessibilityRole="button" onPress={() => void loadPulse()} testID="trip-pulse-retry" style={s.again}><Text style={s.action}>Try again</Text></Pressable>
              </View>
            ) : (
              <>
                <Text style={s.detail} testID="trip-pulse-counts">{pulse.value.signals === 0 ? 'Nothing new around your trip right now.' : pulse.value.news.length > 0 ? 'New around your trip:' : `${countOf(pulse.value.signals, 'thing')} changed around your trip.`}</Text>
                {pulse.value.news.map((line) => <View key={line} style={s.news}><View style={s.newsDot} /><Text style={s.newsText}>{line}</Text></View>)}
                {pulse.value.unreadSources.length > 0 ? <Text style={s.error} testID="trip-pulse-unread">We could not check {pulse.value.unreadSources.join(', ')}, so something may be missing here.</Text> : null}
              </>
            )}
        </View>
      )}

      <View style={s.wrap}>
      <Text accessibilityRole="header" style={s.title}>Replan today</Text>
      <Text style={s.meta}>A suggestion only. Nothing in your plan changes unless the crew accepts a proposal.</Text>
      <DatePickerField style={s.day} label="Day to replan" value={day} disabled={busy} placeholder="Another day (today if left empty)" onChange={(v) => { setDay(v); setPlan(null); setChecks({}); setSent(null); }} />
      <Pressable accessibilityRole="button" accessibilityLabel={day ? 'Review this day' : 'Replan today'} accessibilityState={{ busy, disabled: busy }} style={({ pressed }) => [s.goBtn, busy && s.off, pressed && s.pressed]} disabled={busy} onPress={() => void replan()} testID="trip-replan">{busy && !plan ? <ActivityIndicator size="small" color={brand.paper} /> : <Shuffle size={19} strokeWidth={2.3} color={brand.paper} />}<Text style={s.goText}>{day?'Review this day':'Replan today'}</Text></Pressable>
      {plan && !plan.ok ? <Text style={s.error} testID="trip-replan-failed">{writeLine(plan)}</Text> : null}
      {plan?.ok ? (
        <View testID="trip-replan-diff">
          <Text style={s.detail} testID="trip-replan-summary">{replanWords(plan.value)}</Text>
          {tripZoneNote(plan.value.timezone) ? <Text style={s.meta} testID="trip-replan-zone">{tripZoneNote(plan.value.timezone)}</Text> : null}
          {plan.value.entries.some((e) => e.planId) ? <DatePickerField style={s.day} label="Compare with another day" value={alternateDay} disabled={busy} placeholder="Compare with another day" onChange={setAlternateDay} /> : null}
          {!!alternateDay && plan.value.entries.filter(e=>e.planId).map(e=><Pressable key={e.planId} accessibilityRole="button" disabled={busy} onPress={()=>void compareDate(e.planId!)} style={s.again}><Text style={s.action}>Try {e.title ?? 'this plan'} on {formatISODay(alternateDay, undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</Text></Pressable>)}
          {alternate && plan.value.entries.filter(e=>e.planId===alternate.planId && e.op==='keep').map(e=><Text key={e.planId} style={s.meta}>{entryWords(e) || 'No other time was found on that day'}.</Text>)}
          {plan.value.unread.length > 0 ? <Text style={s.error} testID="trip-replan-unread">{unreadWords(plan.value.unread).join(' ')}</Text> : null}
          {plan.value.entries.map((e, i) => (e.op === 'keep' ? null : (
            <View key={`${e.op}-${e.planId ?? e.experienceId ?? i}`} style={s.entry} testID={`trip-replan-entry-${i}`}>
              <Text style={s.optTitle}>{OP_WORDS[e.op] ?? e.op} {e.title ?? 'a plan'}{e.to?.startsAt ? ` to ${tripMoment(e.to.startsAt, plan.value.timezone, plan.value.day)}` : ''}</Text>
              <Text style={s.meta}>{[entryWords(e), e.sharedMutation ? 'The crew decides' : ''].filter(Boolean).join('. ')}.</Text>
              <View style={s.chips}>
                <Pressable accessibilityRole="button" style={s.chip} onPress={() => void check(i, e, 'simulate')} testID={`trip-replan-entry-${i}-simulate`}><Text style={s.chipText}>Does it work?</Text></Pressable>
                <Pressable accessibilityRole="button" style={s.chip} onPress={() => void check(i, e, 'impact')} testID={`trip-replan-entry-${i}-impact`}><Text style={s.chipText}>What does it touch?</Text></Pressable>
              </View>
              {checks[`${i}:simulate`] ? <Text style={s.note} testID={`trip-replan-entry-${i}-simulation`}>{checks[`${i}:simulate`]}</Text> : null}
              {checks[`${i}:impact`] ? <Text style={s.note} testID={`trip-replan-entry-${i}-impact-result`}>{checks[`${i}:impact`]}</Text> : null}
            </View>
          )))}
          {plan.value.proposals > 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Send ${countOf(plan.value.proposals, 'proposal')} to the crew`} accessibilityState={{ busy, disabled: busy }} style={({ pressed }) => [s.goBtn, busy && s.off, pressed && s.pressed]} disabled={busy} onPress={() => void propose()} testID="trip-replan-propose">
              <Text style={s.goText}>Send {countOf(plan.value.proposals, 'proposal')} to the crew</Text>
            </Pressable>
          ) : null}
          {sent ? <Text style={s.note} testID="trip-replan-sent">{sent}</Text> : null}
        </View>
      ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pulse: { paddingHorizontal: 20, marginTop: 30 },
  wrap: { ...tripCard.wrap, marginTop: 26, paddingVertical: 20, paddingHorizontal: 20 },
  title: { ...voice.section, color: brand.ink },
  waiting: { alignSelf: 'flex-start', marginTop: 14 },
  /** The field has the colour of this card, so on it a field is white. */
  day: { marginTop: 14, backgroundColor: brand.paper },
  news: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 10 },
  newsDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.orange, marginTop: 7 },
  newsText: { ...tripCard.body, flex: 1, fontWeight: '600' },
  entry: { marginTop: 10, padding: 16, borderRadius: 20, backgroundColor: brand.paper },
  optTitle: tripCard.title,
  detail: { ...tripCard.body, marginTop: 8 },
  meta: { ...tripCard.detail, marginTop: 6 },
  error: { ...tripCard.body, color: brand.strong, marginTop: 8 },
  note: { ...tripCard.body, fontWeight: '600', marginTop: 10 },
  again: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  action: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
  chips: tripCard.buttons,
  chip: { ...tripCard.button, backgroundColor: brand.soft, paddingHorizontal: 14 },
  chipText: tripCard.buttonText,
  off: { opacity: 0.5 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  goBtn: { ...tripCard.button, alignSelf: 'stretch', minHeight: 52, borderRadius: 26, marginTop: 14, backgroundColor: brand.ink },
  goText: { ...voice.button, color: brand.paper, flexShrink: 1, textAlign: 'center' },
});
