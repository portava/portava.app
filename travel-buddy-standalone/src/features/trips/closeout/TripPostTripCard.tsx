/**
 * TripPostTripCard — §20 after the trip, on screen (TRIP-F22, WP-10).
 *
 * The viewer's memory candidates, each with the row it comes from, and what
 * the trip adds to their Passport. "Keep as memory" hands the candidate's own
 * draft to POST /memories as a DRAFT (WP10-D6): the traveller opens and
 * publishes it; nothing is published on a projection's say-so. Candidates a
 * memory already answers are shown as kept. The inputs the projections could
 * not read are counted, so a short list is never mistaken for a complete one.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { router } from 'expo-router';
import { Sparkles, Stamp, CloudOff, CheckCircle2 } from 'lucide-react-native';

import { color } from '../../../theme/tokens.ts';
import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting, tripCard } from '../shared/tripLook.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import type { ApiRead } from '../shared/tripApi.ts';
import {
  fetchMemoryCandidates, fetchPassportPreview, candidateStatus, unreadLine, draftToMemoryInput, passportLine,
  type TripMemoryProjection, type TripPassportProjection, type MemoryCandidate, type KeepMemoryInput,
} from './tripPostTrip.ts';

type KeepResult = { ok: true; memoryId: string | null } | { ok: false; message: string };
type Keeper = (input: KeepMemoryInput) => Promise<KeepResult>;

async function keepWithMemories(input: KeepMemoryInput): Promise<KeepResult> {
  const { createMemory } = await import('../../../services/memories.ts');
  const r = await createMemory(input);
  return r.ok ? { ok: true, memoryId: (r.memory as { id?: string } | undefined)?.id ?? null } : { ok: false, message: r.message };
}

/** Without an answer nobody knows whether it was saved. A second try carries the same operationId. */
const NO_ANSWER = 'We could not confirm that this was saved. Check your connection and try again.';
const notKept = (message: string) => { const said = errorCopy(message, 'Try again.', NO_ANSWER); return said === NO_ANSWER ? said : `Not saved. ${said}`; };

interface Props {
  tripId: string; /** Where the trip takes place, "Asia/Tokyo": a moment is shown on that clock. */ zone?: string | null;
  /** Test seams. */
  loadMemory?: typeof fetchMemoryCandidates;
  loadPassport?: typeof fetchPassportPreview;
  keep?: Keeper;
}

const KIND_LABEL: Record<string, string> = {
  place_visited: 'Place you went', activity_completed: 'Something you did', regroup_met: 'Where the crew met up', people: 'Who you travelled with', stamp: 'Stamp earned',
};

/**
 * The day something happened. A plan with only a day comes as the last second of that day in UTC (TripCloseoutService),
 * or as the day alone: that is the day itself, on every clock, and no moment. A real moment is named by the clock of the
 * trip, and by the phone's while that is not known.
 */
export function dayOf(occurredAt: string, zone?: string | null): string {
  const only = /^(\d{4}-\d{2}-\d{2})(?:T23:59:59(?:\.0+)?(?:Z|\+00(?::?00)?))?$/.exec(occurredAt.trim())?.[1];
  const at = new Date(only ? `${only}T00:00:00Z` : occurredAt);
  if (!Number.isFinite(at.getTime())) return '';
  const on = (timeZone?: string) => at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(timeZone ? { timeZone } : {}) });
  if (only) return on('UTC');
  try { return on(zone ?? undefined); } catch { return on(); /* a zone that this phone does not know */ }
}

export function TripPostTripCard({ tripId, zone = null, loadMemory = fetchMemoryCandidates, loadPassport = fetchPassportPreview, keep = keepWithMemories }: Props) {
  const [mem, setMem] = useState<ApiRead<TripMemoryProjection> | undefined>(undefined);
  const [pass, setPass] = useState<ApiRead<TripPassportProjection> | undefined>(undefined);
  const [kept, setKept] = useState<Record<string, KeepResult | 'pending'>>({});

  const run = useCallback(async () => {
    setMem(undefined); setPass(undefined);
    const [m, p] = await Promise.all([
      loadMemory(tripId).catch((e: any) => ({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }) as ApiRead<TripMemoryProjection>),
      loadPassport(tripId).catch((e: any) => ({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }) as ApiRead<TripPassportProjection>),
    ]);
    setMem(m); setPass(p);
  }, [tripId, loadMemory, loadPassport]);
  useEffect(() => { void run(); }, [run]);

  const onKeep = useCallback(async (c: MemoryCandidate) => {
    const input = draftToMemoryInput(c);
    if (!input) return;
    setKept((k) => ({ ...k, [c.id]: 'pending' }));
    let r: KeepResult;
    try { r = await keep(input); } catch (e: any) { r = { ok: false, message: String(e?.message ?? 'unexpected error') }; }
    setKept((k) => ({ ...k, [c.id]: r }));
  }, [keep]);

  if (mem === undefined || pass === undefined) {
    return <CardWaiting testID="trip-posttrip-loading" />;
  }
  if (mem.state === 'off' && pass.state === 'off') return null;

  return (
    <View style={s.wrap} testID="trip-posttrip-card">
      <Text accessibilityRole="header" style={s.heading}>After the trip</Text>

      {pass.state === 'ok' ? (
        <View style={s.row} testID="trip-posttrip-passport">
          <Stamp size={22} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>Your Passport</Text>
            <Text style={s.detail}>{passportLine(pass.data)}</Text>
            {pass.data.cities.length > 0 ? <Text style={s.detail}>{pass.data.cities.join(', ')}</Text> : null}
          </View>
        </View>
      ) : pass.state === 'unavailable' ? (
        <View style={s.row} testID="trip-posttrip-passport-unavailable">
          <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1 }}><Text style={[s.detail, { marginTop: 0 }]}>Couldn&apos;t load what this trip adds to your Passport.</Text>{mem.state === 'unavailable' ? null /* one button below loads both */ : <Pressable onPress={() => void run()} style={({ pressed }) => [s.button, pressed && s.pressed]} testID="trip-posttrip-passport-retry" accessibilityRole="button" accessibilityLabel="Try again to load your Passport"><Text style={s.buttonText}>Try again</Text></Pressable>}</View>
        </View>
      ) : null}

      {mem.state === 'unavailable' ? (
        <View style={s.row} testID="trip-posttrip-memory-unavailable">
          <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1 }}>
            <Text style={s.detail}>Couldn&apos;t load what you could keep from this trip as a memory. That isn&apos;t the same as having nothing to keep. {errorCopy(mem.detail, '')}</Text>
            <Pressable onPress={() => void run()} style={({ pressed }) => [s.button, pressed && s.pressed]} testID="trip-posttrip-retry" accessibilityRole="button"><Text style={s.buttonText}>Try again</Text></Pressable>
          </View>
        </View>
      ) : mem.state === 'ok' ? (
        <View>
          {mem.data.candidates.length === 0 ? (
            <Text style={[s.detail, s.pad]} testID="trip-posttrip-empty">Nothing from this trip to turn into a memory yet.</Text>
          ) : mem.data.candidates.map((c) => {
            const st = candidateStatus(c);
            const k = kept[c.id];
            return (
              <View key={c.id} style={s.row} testID={`trip-posttrip-candidate-${c.id}`}>
                <Sparkles size={22} strokeWidth={2.2} color={brand.ink} />
                <View style={{ flex: 1 }}>
                  <Text style={s.title}>{c.title}</Text>
                  <Text style={s.detail}>{[KIND_LABEL[c.kind] ?? c.kind, c.occurredAt ? dayOf(c.occurredAt, zone) : ''].filter(Boolean).join(', ')}</Text>
                  {st === 'kept' ? (
                    <Pressable onPress={() => router.push(`/memory/${c.realized!.memoryId}` as any)} testID={`trip-posttrip-open-${c.id}`} accessibilityRole="link" style={s.again}>
                      <Text style={s.link}>Kept as a memory{c.realized!.mediaCount > 0 ? `, ${c.realized!.mediaCount} item${c.realized!.mediaCount === 1 ? '' : 's'}` : ''}. Open</Text>
                    </Pressable>
                  ) : st === 'keepable' ? (
                    k === 'pending' ? <ActivityIndicator accessible accessibilityLabel="Keeping as a memory" size="small" color={brand.ink} style={{ alignSelf: 'flex-start', marginTop: 14 }} />
                    : k && k.ok ? (
                      <View style={s.inline} testID={`trip-posttrip-kept-${c.id}`}>
                        <CheckCircle2 size={19} strokeWidth={2.2} color={color.success} />
                        <Text style={[s.detail, { marginTop: 0, color: color.success }]}>Saved as a draft memory</Text>
                        {k.memoryId ? <Pressable onPress={() => router.push(`/memory/${k.memoryId}` as any)} accessibilityRole="link" hitSlop={12}><Text style={s.link}>Open</Text></Pressable> : null}
                      </View>
                    ) : (
                      <View>
                        <Pressable onPress={() => void onKeep(c)} style={({ pressed }) => [s.button, pressed && s.pressed]} testID={`trip-posttrip-keep-${c.id}`} accessibilityRole="button">
                          <Text style={s.buttonText}>{k && !k.ok ? 'Try again' : 'Keep as memory'}</Text>
                        </Pressable>
                        {k && !k.ok ? <Text accessibilityRole="alert" style={[s.detail, { color: brand.strong }]}>{notKept(k.message)}</Text> : null}
                      </View>
                    )
                  ) : null}
                </View>
              </View>
            );
          })}
          {unreadLine(mem.data.unread) ? <Text style={[s.detail, s.pad]} testID="trip-posttrip-unread">{unreadLine(mem.data.unread)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingVertical: 14 },
  heading: { ...tripCard.heading, ...voice.section },
  row: tripCard.row,
  pad: tripCard.pad,
  title: tripCard.title,
  detail: tripCard.detail,
  link: { ...tripCard.link, color: brand.ink },
  again: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  button: { ...tripCard.button, marginTop: 10 },
  buttonText: tripCard.buttonText,
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  inline: { ...tripCard.inline, marginTop: 10 },
});
