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
import { ChevronRight, ImagePlus } from 'lucide-react-native';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { MemoryCover } from '../../../components/ui/MemoryCover.tsx';
import { brand } from '../../../theme/brand.ts';
import { aspect } from '../../../theme/tokens.ts';
import { album } from '../albumLook.ts';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { listMyTrips, type TripRow } from '../../../services/trips.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';
import {
  listMemoryCandidates, detectMemoryCandidates, confirmMemoryCandidate, rejectMemoryCandidate,
  type MemoryCandidate, type CandidatesFailure,
} from './memoryCandidatesApi.ts';

type State =
  | { s: 'loading' }
  | { s: 'hidden' }
  | { s: 'error'; message: string }
  | { s: 'ok'; candidates: MemoryCandidate[] };

type Trips = { s: 'closed' } | { s: 'loading' } | { s: 'error' } | { s: 'ok'; trips: TripRow[] };

function range(c: MemoryCandidate): string {
  const d = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const tm = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return c.endedAt ? `${d(c.startedAt)}, ${tm(c.startedAt)} to ${tm(c.endedAt)}` : `${d(c.startedAt)}, ${tm(c.startedAt)}`;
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
    else setState({ s: 'error', message: errorCopy(r.message, 'Your suggestions could not be loaded right now.') });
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
      setState({ s: 'error', message: errorCopy(failure.message, 'Your suggestions could not be loaded right now.') });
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
    if (!r.ok) { retire(r); Alert.alert('Could not look through that trip', errorCopy(r.message, 'Please try again.')); return; }
    setTrips({ s: 'closed' });
    const fresh = r.report.candidates.filter((c) => c.created).length;
    const undated = r.report.capturesWithoutTime;
    setFound(`${fresh === 0 ? 'No new suggestions' : `${fresh} new suggestion${fresh === 1 ? '' : 's'}`} from that trip.${undated > 0 ? ` ${undated} photo${undated === 1 ? ' has' : 's have'} no capture time and could not be placed.` : ''}`);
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
    if (!r.ok) { retire(r, c.id); Alert.alert('Could not keep this', errorCopy(r.message, 'Please try again.', UNCONFIRMED_CHANGE)); return; }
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
    if (!r.ok) { retire(r, c.id); Alert.alert('Could not dismiss this', errorCopy(r.message, 'Please try again.', UNCONFIRMED_CHANGE)); return; }
    setState((prev) => (prev.s === 'ok' ? { s: 'ok', candidates: prev.candidates.filter((x) => x.id !== c.id) } : prev));
  }, [access, retire]);

  if (state.s === 'hidden') return null;
  if (state.s === 'loading') return <View style={[album.panel, s.loading]} testID="candidates-loading"><ActivityIndicator size="small" color={brand.ink} /></View>;
  if (state.s === 'error') {
    return (
      <View style={album.panel} testID="candidates-error">
        <Text style={album.text}>Could not check for memory suggestions. {state.message}</Text>
        <Pressable onPress={load} testID="candidates-retry" accessibilityRole="button" accessibilityLabel="Try again" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]}>
          <Text style={[album.buttonText, album.onInk]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={album.panel} testID="candidates">
      <Text accessibilityRole="header" style={album.title}>Memories to review</Text>
      <Text style={album.quiet}>Only you see these. Nothing becomes a Memory until you keep it.</Text>
      {state.candidates.map((c) => (
        <View key={c.id} style={s.card} testID={`candidate-${c.id}`}>
          {c.previewUrls.length > 0 ? (
            <View style={s.previews}>
              {c.previewUrls.map((u) => <View key={u} style={s.thumb}><MemoryCover uri={u} style={StyleSheet.absoluteFill} small><CachedImage source={{ uri: u }} style={StyleSheet.absoluteFill} resizeMode="cover" /></MemoryCover></View>)}
            </View>
          ) : null}
          <View>
            <Text style={album.strong}>{range(c)}</Text>
            <Text style={album.quiet}>{[c.city, c.country].filter(Boolean).join(', ') || 'Place not known'} · {c.captureCount} photo{c.captureCount === 1 ? '' : 's'}</Text>
          </View>
          {c.state === 'interrupted' ? <Text style={album.text} testID={`candidate-interrupted-${c.id}`}>You kept this and it did not finish saving. Keep finishes it.</Text> : null}
          <View style={album.buttons}>
            <Pressable style={({ pressed }) => [album.button, album.main, s.keep, busy !== null && busy !== c.id && album.off, pressed && album.pressed]} onPress={() => { void keep(c); }} disabled={busy !== null} testID={`candidate-keep-${c.id}`} accessibilityRole="button" accessibilityLabel="Keep as a Memory" accessibilityState={{ busy: busy === c.id }}>
              {busy === c.id ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={album.buttonText}>Keep</Text>}
            </Pressable>
            <Pressable style={({ pressed }) => [album.button, album.soft, busy !== null && album.off, pressed && album.pressed]} onPress={() => { void dismiss(c); }} disabled={busy !== null} testID={`candidate-dismiss-${c.id}`} accessibilityRole="button" accessibilityLabel="Dismiss this suggestion">
              <Text style={album.buttonText}>Dismiss</Text>
            </Pressable>
          </View>
        </View>
      ))}
      {found ? <Text style={album.text} testID="candidates-found">{found}</Text> : null}
      {trips.s === 'closed' ? (
        <Pressable onPress={() => { void openTrips(); }} disabled={busy !== null} testID="candidates-find" accessibilityRole="button" style={({ pressed }) => [album.button, album.own, album.ink, busy !== null && album.off, pressed && album.pressed]}>
          <ImagePlus size={19} color={brand.paper} strokeWidth={2.3} />
          <Text style={[album.buttonText, album.onInk]}>Find memories from a trip</Text>
        </Pressable>
      ) : trips.s === 'loading' ? (
        <ActivityIndicator size="small" color={brand.ink} style={s.waiting} />
      ) : trips.s === 'error' ? (
        <View testID="candidates-trips-error" style={s.answer}>
          <Text style={album.text}>Your trips could not be loaded.</Text>
          <Pressable onPress={() => { void openTrips(); }} accessibilityRole="button" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]}><Text style={[album.buttonText, album.onInk]}>Try again</Text></Pressable>
        </View>
      ) : trips.trips.length === 0 ? (
        <Text style={album.text} testID="candidates-no-trips">You have no trips with dates to look through.</Text>
      ) : (
        <View testID="candidates-trips">
          {trips.trips.map((tr) => (
            <Pressable key={tr.id} onPress={() => { void detect(tr.id); }} disabled={busy !== null} testID={`candidates-trip-${tr.id}`} accessibilityRole="button" style={({ pressed }) => [album.row, pressed && album.pressed]}>
              <Text style={[album.strong, s.tripName]}>{busy === `detect:${tr.id}` ? 'Looking…' : tr.title}</Text>
              <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  loading: { minHeight: 96, alignItems: 'center', justifyContent: 'center' },
  waiting: { alignSelf: 'flex-start', marginVertical: 12 },
  answer: { gap: 10 },
  card: { borderRadius: 20, padding: 16, gap: 12, marginTop: 4, backgroundColor: brand.paper },
  previews: { flexDirection: 'row', gap: 8 },
  thumb: { flex: 1, maxWidth: 150, aspectRatio: aspect.square, borderRadius: 18, overflow: 'hidden', backgroundColor: brand.soft },
  keep: { flexGrow: 1 },
  tripName: { flex: 1 },
});
