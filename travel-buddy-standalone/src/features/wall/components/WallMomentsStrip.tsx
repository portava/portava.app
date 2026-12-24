/**
 * WallMomentsStrip — TM-live (WP-11) WALL-F13: server-built live moments on
 * the Wall, under the Live For You strip.
 *
 * It asks GET /wall/moments about the places the Live strip is showing (the
 * viewer-relevant live set) and renders the moments the Attention Engine placed
 * on the Wall or would notify about, newest change first, each with its truth
 * class — a moment is a reading of a change, never a statement about people.
 *
 * Every non-answer says what it is:
 *   - no live places to ask about  → nothing (there is nothing a moment could be about)
 *   - moments off in this build    → nothing (the flag-off behaviour)
 *   - the request failed           → "Couldn't check what changed" + Try again
 *   - Live intelligence closed     → says changes can't be checked right now
 *   - some places refused          → "N places couldn't be checked"
 *   - looked, nothing changed      → says exactly that, for the places it looked at
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, AppState } from 'react-native';
import { router } from 'expo-router';
import { Activity } from 'lucide-react-native';

import { color, space, radius, type as t } from '../../../theme/tokens.ts';
import { failureLine } from '../../live/liveApi.ts';
import { fetchWallMoments, shownMoments, truthWord, type MomentsRead } from '../services/wallMoments.ts'; import { codeText, formatAgo, justNow, tr } from '../../../i18n/index.ts';

interface Props {
  /** The Live For You items: their subjects are the places asked about, their names label the moments. */
  liveItems: { subjectId: string; subject?: { name?: string | null } | null }[];
  /** Test seam — the real service by default. */
  load?: typeof fetchWallMoments;
}

function ago(iso: string): string {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return '';
  return m < 1 ? justNow() : m < 60 ? formatAgo(m, 'minute', 'short') : formatAgo(Math.round(m / 60), 'hour', 'short');
}

export function WallMomentsStrip({ liveItems, load = fetchWallMoments }: Props) {
  'use no memo'; const subjectIds = useMemo(() => Array.from(new Set(liveItems.map((i) => i.subjectId).filter(Boolean))).sort(), [liveItems]);
  const key = subjectIds.join(',');
  const names = useMemo(() => new Map(liveItems.map((i) => [i.subjectId, i.subject?.name ?? null])), [liveItems]);
  const [read, setRead] = useState<MomentsRead | undefined>(undefined);
  const [now, setNow] = useState(Date.now);
  const seen = useRef<Set<string>>(new Set());
  // census-wall §19: the places asked about change under this strip whenever the
  // Live strip refreshes. Only the newest request may land; a slower answer about
  // places no longer shown must not overwrite it.
  const generation = useRef(0);

  const run = useCallback(async () => {
    if (key.length === 0) return;
    const mine = ++generation.current;
    setRead(undefined);
    const r = await load(key.split(','), Array.from(seen.current)).catch((): MomentsRead => ({
      state: 'unavailable', call: { kind: 'unavailable', status: null, detail: tr('trips.couldNotCheckChangesTryAgain') },
    }));
    if (mine !== generation.current) return;
    setRead(r);
  }, [key, load]);

  useEffect(() => { void run(); return () => { generation.current += 1; }; }, [run]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') setNow(Date.now()); });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (read?.state !== 'ok') return;
    const future = read.moments.map((m) => Date.parse(m.expiresAt)).filter((at) => at > now);
    if (!future.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(60_000, Math.min(...future) - Date.now())));
    return () => clearTimeout(timer);
  }, [read, now]);
  // Moments shown once are sent back as `seen`, so the Attention Engine does not route the same change again.
  useEffect(() => { if (read?.state === 'ok') for (const m of shownMoments(read.moments).shown) seen.current.add(m.id); }, [read]);

  if (key.length === 0 || read?.state === 'off') return null;

  if (read === undefined) {
    return (
      <View style={s.wrap} testID="wall-moments-loading">
        <ActivityIndicator size="small" color={color.signal} />
      </View>
    );
  }
  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="wall-moments-unavailable">
        <Text style={s.error}>{failureLine(read.call, tr('trips.whatChangedAtThesePlaces'))}</Text>
        <Pressable onPress={() => void run()} testID="wall-moments-retry"><Text style={s.action}>{tr('common.tryAgain')}</Text></Pressable>
      </View>
    );
  }
  if (!read.liveIntelligenceReadable) {
    return (
      <View style={s.wrap} testID="wall-moments-live-closed">
        <Text style={s.sub}>{tr('trips.liveIntelligenceIsntAvailableRightNow')}</Text>
      </View>
    );
  }

  const { shown, held, expired } = shownMoments(read.moments, Math.max(now, Date.now()));
  const refused = read.subjects.filter((x) => x.refusal !== null).length;
  const looked = read.subjects.length - refused;

  return (
    <View style={s.wrap} testID="wall-moments-strip">
      <Text style={s.label}>{tr('trips.whatChangedNearby')}</Text>
      {shown.map((m) => (
        <Pressable key={m.id} style={s.row} onPress={() => router.push(`/place/${m.subject.id}` as never)} testID={`wall-moment-${m.id}`}>
          <Activity size={12} color={color.signal} />
          <View style={{ flex: 1 }}>
            <Text style={s.title} numberOfLines={1}>{names.get(m.subject.id) ?? tr('trips.aPlaceNearYou')}</Text>
            <Text style={s.sub}>{m.reason.text}</Text>
            <Text style={s.meta}>{truthWord(m.truthClass)} · {codeText(m.freshness)} · {ago(m.occurredAt)}</Text>
          </View>
        </Pressable>
      ))}
      {shown.length === 0 && looked > 0 && expired === 0 ? (
        <Text style={s.sub} testID="wall-moments-none">
          {tr('trips.noChangeWorthShowingLivePlacesNear', { count: looked })}
        </Text>
      ) : null}
      {expired > 0 ? <View><Text style={s.meta}>{tr('trips.earlierChangesNoLongerCurrent')}</Text><Pressable onPress={run} accessibilityRole="button"><Text style={s.sub}>{tr('trips.checkAgain')}</Text></Pressable></View> : null}
      {held > 0 ? <Text style={s.meta} testID="wall-moments-held">{tr('trips.quieterChangesNotShownHere', { count: held })}</Text> : null}
      {refused > 0 ? (
        <Text style={s.error} testID="wall-moments-refused">{tr('trips.placesCouldntCheckedNotSameNothingChanging', { count: refused })}</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, gap: space.xs },
  label: { ...t.stamp, color: color.mute, letterSpacing: 0.5 },
  row: { flexDirection: 'row', gap: space.sm, paddingVertical: space.xs },
  title: { ...t.bodyStrong, color: color.ink },
  sub: { ...t.small, color: color.mute },
  meta: { ...t.stamp, color: color.mute },
  error: { ...t.small, color: color.warn },
  action: { ...t.stamp, color: color.deep, fontWeight: '600' },
});
