/**
 * CandidateInbox — §7's candidate inbox, at the top of the owner's timeline
 * (census-highlights-memories H18/H19/H23/H24).
 *
 * Memories the system thinks happened — photos taken close together on a trip
 * — are SUGGESTIONS, private to the owner, and become Memories only when the
 * owner keeps them. Nothing runs on its own: the owner asks ("Find memories
 * from a trip"), reviews, and keeps or dismisses each one. A kept suggestion
 * becomes a private Memory with its photos; a dismissed one is never suggested
 * again.
 *
 * HONEST STATES. Storage not deployed (the server says feature_disabled) →
 * nothing is shown: there is nothing to offer, which is not a failure. A read
 * that FAILED → "Could not check" with Try again — never "no suggestions".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, Alert, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Sparkles } from 'lucide-react-native';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { MemoryCover } from '../../../components/ui/MemoryCover.tsx';
import { color, space, radius, type as t } from '../../../theme/tokens.ts';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { listMyTrips, type TripRow } from '../../../services/trips.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';
import {
  listMemoryCandidates, detectMemoryCandidates, confirmMemoryCandidate, rejectMemoryCandidate,
  type MemoryCandidate, type CandidatesFailure,
} from './memoryCandidatesApi.ts'; import { formatDate, formatTime, joinDateTime, placeWithCountry, tr as trText, joinSentences } from '../../../i18n/index.ts';

type State =
  | { s: 'loading' }
  | { s: 'hidden' }
  | { s: 'error'; message: string }
  | { s: 'ok'; candidates: MemoryCandidate[] };

type Trips = { s: 'closed' } | { s: 'loading' } | { s: 'error' } | { s: 'ok'; trips: TripRow[] };

function range(c: MemoryCandidate): string {
  const d = (iso: string) => formatDate(iso, { month: 'short', day: 'numeric', year: 'numeric' });
  const tm = (iso: string) => formatTime(iso, { hour: 'numeric', minute: '2-digit' });
  return joinDateTime(d(c.startedAt), c.endedAt ? `${tm(c.startedAt)}–${tm(c.endedAt)}` : tm(c.startedAt));
}

export function CandidateInbox({ access }: { access: MemoryDetailAccess }) {
  const [state, setState] = useState<State>({ s: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [trips, setTrips] = useState<Trips>({ s: 'closed' });
  const [found, setFound] = useState<string | null>(null);
  // A REF, not state: two taps in one frame both see `busy === null` in a
  // state closure, and both would send. The ref is set synchronously.
  const inFlight = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!access.isCurrent()) return;
    setState({ s: 'loading' });
    const r = await listMemoryCandidates(access);
    if (!access.isCurrent()) return;
    if (r.ok) setState({ s: 'ok', candidates: r.candidates });
    else if (r.kind === 'not_deployed') setState({ s: 'hidden' });
    else setState({ s: 'error', message: errorCopy(r.message, trText('memories.yourSuggestionsCouldNotLoadedRight')) });
  }, [access]);

  useEffect(() => { void load(); }, [load]);

  const openTrips = useCallback(async () => {
    if (inFlight.current || !access.isCurrent()) return;
    setTrips({ s: 'loading' });
    try {
      const all = await listMyTrips(access);
      if (!access.isCurrent()) return;
      setTrips({ s: 'ok', trips: all.filter((tr) => tr.startDate && tr.endDate) });
    } catch {
      if (!access.isCurrent()) return;
      setTrips({ s: 'error' });
    }
  }, [access]);

  const retire = useCallback((failure: CandidatesFailure, id?: string) => {
    if (failure.kind === 'not_deployed') setState({ s: 'hidden' });
    else if (failure.kind === 'access_lost') {
      setState({ s: 'error', message: errorCopy(failure.message, trText('memories.yourSuggestionsCouldNotLoadedRight')) });
      setTrips({ s: 'closed' });
      setFound(null);
    } else if (failure.kind === 'not_found' || failure.kind === 'conflict') {
      if (id) setState(prev => prev.s === 'ok' ? { ...prev, candidates: prev.candidates.filter(x => x.id !== id) } : prev);
      else setTrips({ s: 'closed' });
    }
  }, []);

  const detect = useCallback(async (tripId: string) => {
    if (inFlight.current || !access.isCurrent()) return;
    inFlight.current = `detect:${tripId}`;
    setBusy(`detect:${tripId}`);
    const r = await detectMemoryCandidates(tripId, access);
    if (!access.isCurrent()) return;
    inFlight.current = null;
    setBusy(null);
    if (!r.ok) { retire(r); Alert.alert(trText('memories.couldNotLookThroughTrip'), errorCopy(r.message, trText('common.pleaseTryAgain'))); return; }
    setTrips({ s: 'closed' });
    const fresh = r.report.candidates.filter((c) => c.created).length;
    const undated = r.report.capturesWithoutTime;
    setFound(joinSentences(fresh === 0 ? trText('memories.noNewSuggestionsFromThatTrip') : trText('memories.newSuggestionsFromThatTrip', { count: fresh }), undated > 0 && trText('memories.photosHaveNoCaptureTimeCouldNot', { count: undated })));
    await load();
  }, [load, access, retire]);

  const keep = useCallback(async (c: MemoryCandidate) => {
    if (inFlight.current || !access.isCurrent()) return;
    inFlight.current = c.id;
    setBusy(c.id);
    const r = await confirmMemoryCandidate(c.id, null, undefined, access);
    if (!access.isCurrent()) return;
    inFlight.current = null;
    setBusy(null);
    if (!r.ok) { retire(r, c.id); Alert.alert(trText('memories.couldNotKeepThis'), errorCopy(r.message, trText('common.pleaseTryAgain'), UNCONFIRMED_CHANGE)); return; }
    setState(prev => prev.s === 'ok' ? { ...prev, candidates: prev.candidates.filter(x => x.id !== c.id) } : prev);
    router.push(`/memory/${r.memoryId}` as never);
  }, [access, retire]);

  const dismiss = useCallback(async (c: MemoryCandidate) => {
    if (inFlight.current || !access.isCurrent()) return;
    inFlight.current = c.id;
    setBusy(c.id);
    const r = await rejectMemoryCandidate(c.id, access);
    if (!access.isCurrent()) return;
    inFlight.current = null;
    setBusy(null);
    if (!r.ok) { retire(r, c.id); Alert.alert(trText('memories.couldNotDismissThis'), errorCopy(r.message, trText('common.pleaseTryAgain'), UNCONFIRMED_CHANGE)); return; }
    setState((prev) => (prev.s === 'ok' ? { s: 'ok', candidates: prev.candidates.filter((x) => x.id !== c.id) } : prev));
  }, [access, retire]);

  if (state.s === 'hidden') return null;
  if (state.s === 'loading') return <View style={s.wrap} testID="candidates-loading"><ActivityIndicator size="small" color={color.signal} /></View>;
  if (state.s === 'error') {
    return (
      <View style={s.wrap} testID="candidates-error">
        <Text style={s.note}>{trText('memories.couldNotCheckMemorySuggestions', { message: state.message })}</Text>
        <Pressable onPress={load} testID="candidates-retry" accessibilityRole="button" accessibilityLabel={trText('common.tryAgain')}>
          <Text style={s.link}>{trText('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={s.wrap} testID="candidates">
      <View style={s.headRow}>
        <Sparkles size={16} color={color.deep} />
        <Text style={s.heading}>{trText('memories.memoriesToReview')}</Text>
      </View>
      <Text style={s.note}>{trText('memories.onlySeeTheseNothingBecomesMemoryUntil')}</Text>
      {state.candidates.map((c) => (
        <View key={c.id} style={s.card} testID={`candidate-${c.id}`}>
          <Text style={s.body}>{range(c)}</Text>
          {c.state === 'interrupted' ? <Text style={s.note} testID={`candidate-interrupted-${c.id}`}>{trText('memories.youKeptDidNotFinishSavingKeep')}</Text> : null}
          <Text style={s.note}>{trText('memories.photos2', { count: c.captureCount, value: placeWithCountry(c.city, c.country) || trText('memories.placeNotKnown') })}</Text>
          {c.previewUrls.length > 0 ? (
            <View style={s.previews}>
              {c.previewUrls.map((u) => <MemoryCover key={u} uri={u} style={s.thumb} small><CachedImage source={{ uri: u }} style={s.thumb} resizeMode="cover" /></MemoryCover>)}
            </View>
          ) : null}
          <View style={s.row}>
            <Pressable style={s.primary} onPress={() => { void keep(c); }} disabled={busy !== null} testID={`candidate-keep-${c.id}`} accessibilityRole="button" accessibilityLabel={trText('memories.keepAsAMemory')}>
              {busy === c.id ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={s.primaryText}>{trText('memories.keep')}</Text>}
            </Pressable>
            <Pressable style={s.secondary} onPress={() => { void dismiss(c); }} disabled={busy !== null} testID={`candidate-dismiss-${c.id}`} accessibilityRole="button" accessibilityLabel={trText('memories.dismissThisSuggestion')}>
              <Text style={s.secondaryText}>{trText('common.dismiss')}</Text>
            </Pressable>
          </View>
        </View>
      ))}
      {found ? <Text style={s.note} testID="candidates-found">{found}</Text> : null}
      {trips.s === 'closed' ? (
        <Pressable onPress={() => { void openTrips(); }} disabled={busy !== null} testID="candidates-find" accessibilityRole="button">
          <Text style={s.link}>{trText('memories.findMemoriesFromTrip')}</Text>
        </Pressable>
      ) : trips.s === 'loading' ? (
        <ActivityIndicator size="small" color={color.signal} />
      ) : trips.s === 'error' ? (
        <View testID="candidates-trips-error">
          <Text style={s.note}>{trText('memories.yourTripsCouldNotLoaded')}</Text>
          <Pressable onPress={() => { void openTrips(); }} accessibilityRole="button"><Text style={s.link}>{trText('common.tryAgain')}</Text></Pressable>
        </View>
      ) : trips.trips.length === 0 ? (
        <Text style={s.note} testID="candidates-no-trips">{trText('memories.youHaveNoTripsDatesLookThrough')}</Text>
      ) : (
        <View testID="candidates-trips">
          {trips.trips.map((tr) => (
            <Pressable key={tr.id} onPress={() => { void detect(tr.id); }} disabled={busy !== null} testID={`candidates-trip-${tr.id}`} accessibilityRole="button">
              <Text style={s.link}>{busy === `detect:${tr.id}` ? trText('memories.looking') : tr.title}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingBottom: space.md, marginBottom: space.md, borderBottomWidth: 1, borderColor: color.haze, gap: space.xs, paddingHorizontal: space.lg, paddingTop: space.sm },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  heading: { ...(t.bodyStrong as object), color: color.ink },
  note: { ...(t.small as object), color: color.mute },
  link: { ...(t.small as object), color: color.deep, fontWeight: '600', textDecorationLine: 'underline', marginTop: space.xs },
  body: { ...(t.body as object), color: color.ink },
  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.xs, marginTop: space.sm },
  previews: { flexDirection: 'row', gap: space.xs },
  thumb: { width: 56, height: 56, borderRadius: radius.sm, backgroundColor: color.haze },
  row: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  primary: { backgroundColor: color.deep, borderRadius: radius.pill, paddingVertical: space.xs + 2, paddingHorizontal: space.lg },
  primaryText: { ...(t.small as object), color: color.onInk, fontWeight: '700' },
  secondary: { borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, paddingVertical: space.xs + 2, paddingHorizontal: space.lg },
  secondaryText: { ...(t.small as object), color: color.ink, fontWeight: '600' },
});
