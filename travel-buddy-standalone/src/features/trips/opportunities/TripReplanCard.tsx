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
import { View, Text, TextInput, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { Shuffle, Radio } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { failureLine } from '../../live/liveApi.ts';
import {
  replanToday, simulateChange, previewChange, fetchTripPulse, changeOf, writeLine,
  tripClock, tripZoneNote, unreadWords, proposalRefusalWords,
  type TripRead, type TripWrite, type ReplanView, type ReplanEntry, type SimulationView, type TripPulseView,
} from './tripFreeTime.ts'; import { latinDigits, tr, joinSentences } from '../../../i18n/index.ts'; import { shownCode } from '../../../lib/shownCode.ts'; import { ltrInput } from '../../../i18n/direction.ts'; import { commaList, dotted } from '../../../lib/inLine.ts';

const DECIDED_BY: Record<string, string> = { host: tr('tripLive.decidedByHost'), majority: tr('tripLive.decidedByMajority'), unanimous: tr('tripLive.decidedByUnanimous'), anyone: tr('tripLive.decidedByAnyone') };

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
      setChecks((c) => ({ ...c, [key]: r.ok ? [verdict(r.value), ...r.value.safety, ...r.value.unread].join('\n') : writeLine(r) }));
    } else {
      const r = await previewChange(tripId, change, zone);
      setChecks((c) => ({ ...c, [key]: r.ok ? [dotted(r.value.summary, r.value.bookingsAtRisk > 0 && tr('tripLive.bookingsAtRisk', { count: r.value.bookingsAtRisk }), DECIDED_BY[r.value.decisionRule] ?? tr('tripLive.decidedBy', { rule: shownCode(r.value.decisionRule) })), ...r.value.safety, ...r.value.unread].join('\n') : writeLine(r) }));
    }
  }, [tripId, plan]);

  const propose = useCallback(async () => {
    if (busy || !plan?.ok) return;
    setBusy(true);
    const r = await replanToday(tripId, { createProposals: true,day:plan.value.day,reviewToken:plan.value.reviewToken,...(alternate?{alternate}:{}) });
    setBusy(false);
    if (!r.ok) { setSent(writeLine(r)); return; }
    if (r.value.skipped) { setSent(r.value.skipped === 'trip_kernel_enabled is false' ? tr('tripLive.noProposalsKernelOff') : tr('tripLive.noProposalsWereCreated', { skipped: r.value.skipped })); return; }
    const made = r.value.created.filter((c) => c.proposalId).length;
    const refused = r.value.created.filter((c) => !c.proposalId);
    setSent(refused.length ? joinSentences(tr('tripLive.proposalsSentCrewRefused', { count: made, count2: refused.length }), ...proposalRefusalWords(refused.map((c) => c.reason))) : tr('tripLive.proposalsSentCrew', { count: made }));
  }, [busy, tripId,plan,alternate]);

  // Pulse and replan sit behind the same operational gate: off means this card has nothing to offer.
  if (pulse?.state === 'off') return null;

  return (
    <View style={s.wrap} testID="trip-replan-card">
      {(
        <View testID="trip-pulse">
          <View style={s.headRow}><Radio size={16} color={color.deep} /><Text style={s.title}>{tr('tripLive.tripPulse')}</Text></View>
          {pulse === undefined ? <ActivityIndicator size="small" color={color.signal} />
            : pulse.state === 'failed' ? (
              <View testID="trip-pulse-failed">
                <Text style={s.error}>{failureLine(pulse.call, tr('tripLive.theTripPulse'))}</Text>
                <Pressable onPress={() => void loadPulse()} testID="trip-pulse-retry"><Text style={s.action}>{tr('common.tryAgain')}</Text></Pressable>
              </View>
            ) : (
              <>
                <Text style={s.detail} testID="trip-pulse-counts">{tr('tripLive.signalsMatterTripFilteredOut', { count: pulse.value.signals, dropped: pulse.value.dropped })}</Text>
                {pulse.value.unreadSources.length > 0 ? <Text style={s.error} testID="trip-pulse-unread">{tr('tripLive.couldntReadSignalsFromThereMayMissing', { unreadSources: commaList(pulse.value.unreadSources.map(shownCode)) })}</Text> : null}
                {pulse.value.reading ? <Text style={s.meta}>{pulse.value.reading}</Text> : null}
              </>
            )}
        </View>
      )}

      <View style={[s.headRow, { marginTop: space.sm }]}><Shuffle size={16} color={color.deep} /><Text style={s.title}>{tr('tripLive.replanToday')}</Text></View>
      <Text style={s.meta}>{tr('tripLive.aSuggestionOnlyNothingPlanChangesUnless')}</Text>
      <TextInput accessibilityLabel={tr('tripLive.tripDateToReplan')} placeholder={tr('time.dateHint')} style={ltrInput()} value={day} editable={!busy} onChangeText={v=>{setDay(latinDigits(v));setPlan(null);setChecks({});setSent(null);}}/>
      <Pressable style={s.goBtn} disabled={busy || (!!day && !/^\d{4}-\d{2}-\d{2}$/.test(day))} onPress={() => void replan()} testID="trip-replan"><Text style={s.goText}>{day?tr('tripLive.reviewThisDay'):tr('tripLive.replanToday')}</Text></Pressable>
      {busy && !plan ? <ActivityIndicator size="small" color={color.signal} /> : null}
      {plan && !plan.ok ? <Text style={s.error} testID="trip-replan-failed">{writeLine(plan)}</Text> : null}
      {plan?.ok ? (
        <View testID="trip-replan-diff">
          <Text style={s.detail}>{plan.value.summary}</Text>
          {tripZoneNote(plan.value.timezone) ? <Text style={s.meta} testID="trip-replan-zone">{tripZoneNote(plan.value.timezone)}</Text> : null}
          <TextInput accessibilityLabel={tr('tripLive.alternativeServiceDate')} placeholder={tr('tripLive.compareAnotherDateYyyyMmDd')} style={alternateDay ? ltrInput() : undefined} value={alternateDay} editable={!busy}
            onChangeText={(v) => setAlternateDay(latinDigits(v))}/>
          {!!alternateDay && plan.value.entries.filter(e=>e.planId).map(e=><Pressable key={e.planId} disabled={busy} onPress={()=>void compareDate(e.planId!)}><Text style={s.action}>{tr('tripLive.compareOn', { title: e.title ?? '', alternateDay })}</Text></Pressable>)}
          {alternate && plan.value.entries.filter(e=>e.planId===alternate.planId && e.op==='keep').map(e=><Text key={e.planId}>{e.detail}</Text>)}
          {plan.value.unread.length > 0 ? <Text style={s.error} testID="trip-replan-unread">{joinSentences(...unreadWords(plan.value.unread))}</Text> : null}
          {plan.value.entries.map((e, i) => (e.op === 'keep' ? null : (
            <View key={`${e.op}-${e.planId ?? e.experienceId ?? i}`} style={s.entry} testID={`trip-replan-entry-${i}`}>
              <Text style={s.optTitle}>{entryLine(e, plan.value.timezone)}</Text>
              <Text style={s.meta}>{dotted(e.detail, e.sharedMutation && tr('tripLive.theCrewDecides'))}</Text>
              <View style={s.chips}>
                <Pressable style={s.chip} onPress={() => void check(i, e, 'simulate')} testID={`trip-replan-entry-${i}-simulate`}><Text style={s.chipText}>{tr('tripLive.simulate')}</Text></Pressable>
                <Pressable style={s.chip} onPress={() => void check(i, e, 'impact')} testID={`trip-replan-entry-${i}-impact`}><Text style={s.chipText}>{tr('tripLive.impact')}</Text></Pressable>
              </View>
              {checks[`${i}:simulate`] ? <Text style={s.note} testID={`trip-replan-entry-${i}-simulation`}>{checks[`${i}:simulate`]}</Text> : null}
              {checks[`${i}:impact`] ? <Text style={s.note} testID={`trip-replan-entry-${i}-impact-result`}>{checks[`${i}:impact`]}</Text> : null}
            </View>
          )))}
          {plan.value.proposals > 0 ? (
            <Pressable style={s.chip} disabled={busy} onPress={() => void propose()} testID="trip-replan-propose">
              <Text style={s.chipText}>{tr('tripLive.sendAsProposals', { count: plan.value.proposals })}</Text>
            </Pressable>
          ) : null}
          {sent ? <Text style={s.note} testID="trip-replan-sent">{sent}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.xs, ...shadow.card },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  title: { ...t.bodyStrong, color: color.ink },
  entry: { paddingVertical: space.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze, gap: 2 },
  optTitle: { ...t.bodyStrong, color: color.ink },
  detail: { ...t.small, color: color.ink },
  meta: { ...t.stamp, color: color.mute },
  error: { ...t.small, color: color.warn },
  note: { ...t.small, color: color.deep },
  action: { ...t.stamp, color: color.deep, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  chip: { alignSelf: 'flex-start', paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  chipText: { ...t.stamp, color: color.ink },
  goBtn: { alignSelf: 'flex-start', marginTop: space.xs, paddingVertical: space.xs, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: color.deep },
  goText: { ...t.stamp, color: color.onInk, fontWeight: '700' },
});

/** "Move Museum → 15:30", "Cancel Museum". */
function entryLine(e: ReplanEntry, zone: string | null): string {
  const title = e.title ?? tr('tripLive.aPlan');
  const time = e.to?.startsAt ? tripClock(e.to.startsAt, zone) : null;
  switch (e.op) {
    case 'move': return time ? tr('tripLive.replanMoveTo', { title, time }) : tr('tripLive.replanMove', { title });
    case 'add': return time ? tr('tripLive.replanAddAt', { title, time }) : tr('tripLive.replanAdd', { title });
    case 'cancel': return tr('tripLive.replanCancel', { title });
    default: return dotted(shownCode(e.op), title, time);
  }
}

function verdict({ feasibility, conflicts, explanation: [explanation = ''] }: SimulationView): string {
  if (feasibility === 'FEASIBLE') return tr('tripLive.feasible', { explanation });
  return feasibility === 'INFEASIBLE' ? tr('tripLive.notFeasibleConflicts', { count: conflicts, explanation }) : tr('tripLive.cantTell', { explanation });
}
