/**
 * SenseNudgesPanel — TM-live (WP-11) COMP-F11 on screen, inside Compass
 * preferences' "Compass Sense" section.
 *
 *   - "Check now" asks the server to evaluate the traveller's signals and
 *     deliver what passes its gates, then says what it DELIVERED, what it held
 *     back and why, and which checks could NOT run (census-compass §32) —
 *     never "nothing to nudge you about". A 503 is an error with Try again.
 *   - "Recent nudges" lists what Sense sent in the last 7 days; a tap opens
 *     the surface the nudge points at.
 *   - A failed read or check says it failed, with Try again. Compass off
 *     renders nothing (the section around it is hidden too).
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { ChevronRight, RefreshCw } from 'lucide-react-native';

import { space, radius } from '../../theme/tokens.ts';
import { webName } from '../../lib/spokenOnWeb.ts';
import { brand, corner } from '../../theme/brand.ts';
import { ShimmerBox } from '../../components/ui/ShimmerBox.tsx';
import { normalizeNotificationRoute } from '../../lib/notificationRoute.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, type DiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { failureLine } from './liveApi.ts';
import { fetchSenseNudges, runSenseCheck, checkSummary, partialLine, sourceNames, SUPPRESSION_WORDS, type SenseCheck, type SenseNudge, type SenseRead } from './senseNudges.ts';

interface Props {
  /** Test seams — the real service by default. */
  load?: typeof fetchSenseNudges;
  check?: typeof runSenseCheck;
}

function when(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

interface Op { read: number; check: number; scope: DiscoveryScope }

export function SenseNudgesPanel({ load = fetchSenseNudges, check = runSenseCheck }: Props) {
  const [list, setList] = useState<{ read: SenseRead<SenseNudge[]>; scope: DiscoveryScope } | undefined>(undefined);
  const [last, setLast] = useState<SenseRead<SenseCheck> | null>(null);
  const [checking, setChecking] = useState(false);

  // Request ownership. A result or tap is honoured only while the screen is
  // focused, nothing newer has superseded it, and the signed-in viewer (and
  // visibility epoch) it started under is still the viewer.
  const active = useRef(false);
  const readSeq = useRef(0);
  const checkSeq = useRef(0);
  const busy = useRef(false);
  const loadRef = useRef(load); loadRef.current = load;
  const checkRef = useRef(check); checkRef.current = check;

  const owns = (op: Op, kind: 'read' | 'check') =>
    active.current && (kind === 'read' ? op.read === readSeq.current : op.check === checkSeq.current)
    && isCurrentDiscoveryScope(op.scope);

  /** Everything in flight is stale: reads, checks, and the busy latch. */
  const retire = useCallback(() => {
    readSeq.current++; checkSeq.current++; busy.current = false; setChecking(false);
  }, []);

  const reload = useCallback(async () => {
    if (!active.current) return;
    const op: Op = { read: ++readSeq.current, check: checkSeq.current, scope: currentDiscoveryScope() };
    setList(undefined);
    let read: SenseRead<SenseNudge[]>;
    try { read = await loadRef.current(); } catch (e) {
      read = { state: 'unavailable', call: { kind: 'unavailable', status: null, detail: e instanceof Error ? e.message : 'Network error' } };
    }
    if (!owns(op, 'read')) return;
    if (read.state === 'off') { retire(); setLast(null); }
    setList({ read, scope: op.scope });
  }, [retire]);

  // Focus gives the fresh permitted read; blur, unmount, sign-out and account
  // or visibility changes retire everything and (while focused) re-read for
  // whoever is now the viewer. A retired check never starts that read.
  useFocusEffect(useCallback(() => {
    active.current = true;
    void reload();
    const unsubscribe = onDiscoveryScopeChange(() => {
      retire(); setLast(null); setList(undefined);
      if (active.current) void reload();
    });
    return () => { active.current = false; unsubscribe(); retire(); };
  }, [reload, retire]));

  const checkNow = useCallback(async () => {
    if (busy.current || !active.current) return;
    busy.current = true;
    setChecking(true);
    const op: Op = { read: readSeq.current, check: ++checkSeq.current, scope: currentDiscoveryScope() };
    let r: SenseRead<SenseCheck>;
    try { r = await checkRef.current(); } catch (e) {
      r = { state: 'unavailable', call: { kind: 'unavailable', status: null, detail: e instanceof Error ? e.message : 'Network error' } };
    }
    if (!owns(op, 'check')) return;
    busy.current = false;
    setChecking(false);
    if (r.state === 'off') { retire(); setLast(null); setList({ read: r, scope: op.scope }); return; }
    setLast(r);
    if (r.state === 'ok') void reload();
  }, [reload, retire]);

  if (list?.read.state === 'off' || last?.state === 'off') return null;

  return (
    <View style={s.wrap} testID="sense-nudges-panel">
      <View style={s.headRow}>
        <Text accessibilityRole="header" style={s.label}>Recent nudges</Text>
        <Pressable style={({ pressed }) => [s.button, pressed && s.pressed]} onPress={() => void checkNow()} disabled={checking} testID="sense-check-now" accessibilityRole="button" accessibilityLabel="Check now" accessibilityState={{ disabled: checking, busy: checking }}>
          {checking ? <ActivityIndicator size="small" color={brand.paper} /> : <RefreshCw size={16} strokeWidth={2.4} color={brand.paper} />}
          <Text style={s.buttonText}>Check now</Text>
        </Pressable>
      </View>

      {last?.state === 'ok' ? (
        <View style={s.answer} testID="sense-check-result">
          <Text style={s.detail}>{checkSummary(last.value)}</Text>
          {last.value.suppressed.map((x, i) => (
            <Text key={`${x.type}-${i}`} style={s.sub}>{capital(x.type.replace(/_/g, ' '))} held back: {SUPPRESSION_WORDS[x.reason] ?? x.reason}</Text>
          ))}
          {last.value.failedSources.length > 0 ? (
            <Text style={s.error} testID="sense-check-partial">{partialLine(last.value)}</Text>
          ) : null}
        </View>
      ) : last?.state === 'unavailable' ? (
        <View style={s.answer} testID="sense-check-failed">
          <Text style={s.error}>{failureLine(last.call, 'the Sense check')}</Text>
          {last.failedSources && last.failedSources.length > 0 ? (
            <Text style={s.sub}>{`Couldn't run: ${sourceNames(last.failedSources)}.`}</Text>
          ) : null}
          <Pressable onPress={() => void checkNow()} disabled={checking} testID="sense-check-retry" accessibilityRole="button" style={({ pressed }) => [s.button, pressed && s.pressed]}>
            <Text style={s.buttonText}>Try again</Text>
          </Pressable>
        </View>
      ) : null}

      {list === undefined ? (
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading your nudges" style={s.waiting} testID="sense-nudges-loading">
          <ShimmerBox width="64%" height={18} borderRadius={9} />
          <ShimmerBox width="82%" height={14} borderRadius={7} />
        </View>
      ) : list.read.state === 'unavailable' ? (
        <View style={s.answer} testID="sense-nudges-unavailable">
          <Text style={s.error}>{failureLine(list.read.call, 'your nudges')}</Text>
          <Pressable onPress={() => void reload()} testID="sense-nudges-retry" accessibilityRole="button" style={({ pressed }) => [s.button, pressed && s.pressed]}><Text style={s.buttonText}>Try again</Text></Pressable>
        </View>
      ) : list.read.state === 'ok' && list.read.value.length === 0 ? (
        <Text style={s.sub} testID="sense-nudges-empty">Sense hasn't sent you a nudge in the last 7 days.</Text>
      ) : list.read.state === 'ok' ? (
        list.read.value.map((n) => {
          const route = normalizeNotificationRoute(n.actionUrl);
          const body = (
            <>
              <View style={s.nudgeWords}>
                <Text style={s.title}>{n.title}</Text>
                <Text style={s.sub}>{n.body}</Text>
                <Text style={s.meta}>{n.category.replace(/_/g, ' ')} · {when(n.createdAt)}</Text>
                {route ? null : <Text style={s.meta} testID={`sense-nudge-${n.id}-inert`}>This nudge has no screen to open.</Text>}
              </View>
              {route ? <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} /> : null}
            </>
          );
          if (!route) return <View key={n.id} style={s.nudge} testID={`sense-nudge-${n.id}`}>{body}</View>;
          return (
            <Pressable
              key={n.id}
              style={({ pressed }) => [s.nudge, pressed && s.pressed]}
              testID={`sense-nudge-${n.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${n.title}. ${n.body}`} accessibilityValue={{ text: `${n.category.replace(/_/g, ' ')}, ${when(n.createdAt)}` }} {...webName(`${n.title}. ${n.body}`, `${n.category.replace(/_/g, ' ')}, ${when(n.createdAt)}`)}
              onPress={() => {
                if (!active.current || !isCurrentDiscoveryScope(list.scope)) return;
                router.push(route as never);
              }}
            >
              {body}
            </Pressable>
          );
        })
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.lg, gap: space.md },
  headRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  label: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, flexShrink: 1 },
  button: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, minHeight: 44, borderRadius: radius.pill, backgroundColor: brand.ink, paddingVertical: space.sm, paddingHorizontal: space.lg },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  answer: { gap: space.sm },
  waiting: { gap: space.sm, paddingVertical: space.sm },
  detail: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  sub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  meta: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
  error: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  nudge: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, backgroundColor: brand.paper, borderRadius: 18, paddingVertical: space.md, paddingHorizontal: space.lg },
  nudgeWords: { flex: 1, gap: 2 },
});
