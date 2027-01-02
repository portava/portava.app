/**
 * TripRegroupCard — TM-live (WP-11) TRIP-F19: §11.3 "Return / regroup" and
 * §10.4 meeting checkpoints on the trip screen. census-trips TR170, TR177.
 *
 *   - "Where should we meet?" asks §14.3 for a meeting point (positions come
 *     through the crew map, every §10 rule first) and shows the recommended
 *     place, its reasoning and who could not be placed.
 *   - "Regroup here" / "Call a regroup" agrees a checkpoint through the kernel.
 *   - Each open checkpoint lists everyone's arrival state; I set mine
 *     (on the way / arrived / running late); the caller or host closes it.
 *
 * Nothing is shown as done until the server says it is: a write the kernel
 * did not take (off in this build, not a participant, not the host) is said
 * by name, and the list is re-read after every write. A failed read of the
 * checkpoints is "couldn't load", never "no checkpoints". Off renders nothing.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { tripMoment } from '../shared/tripWords.ts';
import { failureLine } from '../../live/liveApi.ts';
import {
  fetchCheckpoints, previewMeetingPoint, callRegroup, setArrival, closeCheckpoint, actionKey, refusalLine, ARRIVAL_WORDS,
  type RegroupRead, type MeetingCheckpoint, type MeetingPoint, type ArrivalState,
} from './tripRegroup.ts';

/** "2 arrived · 1 on the way · 1 not yet" — the crew's states without naming anyone's position. */
export function arrivalSummary(cp: MeetingCheckpoint): string {
  const counts = new Map<string, number>();
  for (const p of cp.participants) counts.set(String(p.arrivalState), (counts.get(String(p.arrivalState)) ?? 0) + 1);
  const order = ['arrived', 'en_route', 'late', 'pending', 'no_show'];
  const parts = [...counts.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([k, n]) => `${n} ${ARRIVAL_WORDS[k] ?? k}`);
  return parts.length > 0 ? parts.join(' · ') : 'Nobody is listed for this meeting yet.';
}

const ARRIVAL_CHIPS: Record<string, string> = { en_route: 'On the way', arrived: 'I am here', late: 'Running late' };

export function TripRegroupCard({ tripId, timezone = null }: { tripId: string; /** The trip's zone; the phone's own clock without one. */ timezone?: string | null }) {
  'use no memo'; // its words depend on today
  const [list, setList] = useState<RegroupRead<MeetingCheckpoint[]> | undefined>(undefined);
  const [point, setPoint] = useState<MeetingPoint | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per user action, kept until that action succeeds, so a retry is one kernel command.
  const keys = useRef(new Map<string, string>());
  const keyFor = (action: string) => { const k = keys.current.get(action) ?? actionKey(action); keys.current.set(action, k); return k; };

  const [refreshFailed, setRefreshFailed] = useState(false); const load = useCheckpointList(tripId, setList, setRefreshFailed);
  useEffect(() => { setList(undefined); void load(); }, [load]);

  const run = useCallback(async (action: string, fn: (key: string) => Promise<{ ok: true } | { ok: false; kind: any; reason: string; detail: string }>, done: string) => {
    if (busy) return;
    setBusy(true);
    const r = await fn(keyFor(action));
    setBusy(false);
    if (!r.ok) { setNote(refusalLine(r as any)); return; }
    keys.current.delete(action);
    setNote(done);
    void load();
  }, [busy, load]);

  const suggest = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    const r = await previewMeetingPoint(tripId);
    setBusy(false);
    if (!r.ok) { setNote(refusalLine(r)); setPoint(null); return; }
    setNote(null);
    setPoint(r.value);
  }, [busy, tripId]);

  if (list?.state === 'off') return null;

  return (
    <View style={s.wrap} testID="trip-regroup-card">
      <Text accessibilityRole="header" style={s.title}>Regroup</Text>

      {list === undefined ? <ActivityIndicator size="small" color={brand.ink} style={s.waiting} testID="trip-regroup-loading" />
        : list.state === 'failed' ? (
          <View testID="trip-regroup-failed">
            <Text style={s.error}>{failureLine(list.call, 'the meeting places')}</Text>
            <Pressable accessibilityRole="button" onPress={() => void load()} testID="trip-regroup-retry" style={s.again}><Text style={s.action}>Try again</Text></Pressable>
          </View>
        ) : list.value.length === 0 && !refreshFailed ? <Text style={s.detail} testID="trip-regroup-none">Nobody has called the crew together.</Text>
        : list.value.map((cp) => (
          <View key={cp.id} style={s.checkpoint} testID={`trip-checkpoint-${cp.id}`}>
            <Text style={s.cpTitle}>{cp.label}</Text>
            {cp.meetAt ? <Text style={s.when}>{tripMoment(cp.meetAt, timezone)}</Text> : null}
            {cp.participants.length > 0 ? <Text style={s.detail}>{cp.pendingCount === 0 ? 'Everyone expected is here.' : `${cp.pendingCount} still expected`}</Text> : null}
            <Text style={s.meta} testID={`trip-checkpoint-${cp.id}-states`}>{arrivalSummary(cp)}</Text>
            <View style={s.chips}>
              {(['en_route', 'arrived', 'late'] as ArrivalState[]).map((st) => (
                <Pressable key={st} accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} disabled={busy} testID={`trip-checkpoint-${cp.id}-${st}`}
                  onPress={() => void run(`arrival:${cp.id}:${st}`, (k) => setArrival(tripId, cp.id, st, k), `Marked you as ${ARRIVAL_WORDS[st]}.`)}>
                  <Text style={s.chipText}>{ARRIVAL_CHIPS[st]}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} disabled={busy} testID={`trip-checkpoint-${cp.id}-met`}
                onPress={() => void run(`close:${cp.id}:met`, (k) => closeCheckpoint(tripId, cp.id, 'met', k), 'Closed. Everyone met.')}>
                <Text style={s.chipText}>We met</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} disabled={busy} testID={`trip-checkpoint-${cp.id}-cancel`}
                onPress={() => void run(`close:${cp.id}:cancelled`, (k) => closeCheckpoint(tripId, cp.id, 'cancelled', k), 'Meeting cancelled.')}>
                <Text style={s.chipText}>Cancel it</Text>
              </Pressable>
            </View>
          </View>
        ))}

      {refreshFailed && list?.state === 'ok' ? <View testID="trip-regroup-stale"><Text style={s.error}>Could not refresh the meeting places. They may have changed.</Text><Pressable accessibilityRole="button" onPress={() => void load()} style={s.again}><Text style={s.action}>Try again</Text></Pressable></View> : null}
      {point ? (
        <View style={s.point} testID="trip-meeting-point">
          {point.recommended ? (
            <>
              <Text style={s.cpTitle}>Meet at {point.recommended.name}</Text>
              <Text style={s.meta}>Longest way there: {point.recommended.longestJourneyMinutes} min</Text>
            </>
          ) : <Text style={s.detail} testID="trip-meeting-point-none">No meeting point could be worked out.</Text>}{point.crowdUnread ? <Text style={s.meta} testID="trip-meeting-point-crowd-unread">Some saved places are left out, because we could not check whether it is dangerously crowded there.</Text> : null}
          {point.unplaced.length > 0 ? <Text style={s.meta}>{point.unplaced.length} of the crew {point.unplaced.length === 1 ? 'does' : 'do'} not share a location, so their way was not counted.</Text> : null}
          {point.recommended ? (
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.goBtn, pressed && s.pressed]} disabled={busy} testID="trip-regroup-here"
              onPress={() => void run(`regroup:${point.recommended!.candidateId}`, (k) => callRegroup(tripId, { candidateId: point.recommended!.candidateId, idempotencyKey: k }), `Regroup called at ${point.recommended!.name}.`)}>
              <Text style={s.goText}>Regroup here</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={s.foot}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.callBtn, pressed && s.pressed, busy && s.waits]} disabled={busy} testID="trip-regroup-call"
          onPress={() => void run('regroup:recommended', (k) => callRegroup(tripId, { idempotencyKey: k }), 'Regroup called. The crew can see where to meet.')}>
          <Text style={s.goText}>Call a regroup</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.askBtn, pressed && s.pressed, busy && s.waits]} disabled={busy} onPress={() => void suggest()} testID="trip-meeting-point-ask"><Text style={s.chipText}>Where should we meet?</Text></Pressable>
      </View>
      {note ? <Text style={s.note} testID="trip-regroup-note">{note}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingVertical: 20, paddingHorizontal: 20 },
  title: { ...voice.section, color: brand.ink },
  waiting: { alignSelf: 'flex-start', marginTop: 14 },
  checkpoint: { marginTop: 14, padding: 18, borderRadius: 20, backgroundColor: brand.paper },
  cpTitle: { ...voice.card, color: brand.ink },
  when: { ...voice.card, fontVariant: ['tabular-nums'], color: brand.strong, marginTop: 1 },
  point: { marginTop: 14, padding: 18, borderRadius: 20, backgroundColor: brand.paper },
  detail: { ...tripCard.body, marginTop: 6 },
  meta: tripCard.detail,
  error: { ...tripCard.body, color: brand.strong, marginTop: 8 },
  note: { ...tripCard.body, fontWeight: '600', marginTop: 12 },
  again: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  action: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
  chips: { ...tripCard.buttons, marginTop: 14 },
  chip: { ...tripCard.button, backgroundColor: brand.soft, paddingHorizontal: 14 },
  chipText: tripCard.buttonText,
  foot: { ...tripCard.buttons, marginTop: 16 },
  askBtn: { ...tripCard.button, maxWidth: '100%', minHeight: 50, borderRadius: 25 },
  callBtn: { ...tripCard.button, minHeight: 50, borderRadius: 25, backgroundColor: brand.ink },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  waits: { opacity: 0.6 },
  goBtn: { ...tripCard.button, minHeight: 50, borderRadius: 25, marginTop: 14, backgroundColor: brand.ink },
  goText: { ...tripCard.buttonText, color: brand.paper },
});

/**
 * Reads the checkpoints. When the server cannot be asked for a moment, the list
 * already shown stays (somebody may be on the way to it) and is said to be old;
 * a refusal, or the feature being off, replaces it. Only the newest read counts.
 */
function useCheckpointList(
  tripId: string,
  setList: React.Dispatch<React.SetStateAction<RegroupRead<MeetingCheckpoint[]> | undefined>>,
  setRefreshFailed: (failed: boolean) => void,
) {
  const newest = useRef(0);
  useEffect(() => () => { newest.current++; }, [tripId]);
  return useCallback(async () => {
    const mine = ++newest.current;
    const read = await fetchCheckpoints(tripId);
    if (mine !== newest.current) return;
    const noAnswer = read.state === 'failed' && read.call.kind === 'unavailable';
    setRefreshFailed(noAnswer);
    setList((old) => (noAnswer && old?.state === 'ok' ? old : read));
  }, [tripId, setList, setRefreshFailed]);
}
