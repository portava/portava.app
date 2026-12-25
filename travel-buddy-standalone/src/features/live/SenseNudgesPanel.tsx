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
import { Bell, RefreshCw } from 'lucide-react-native';

import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { normalizeNotificationRoute } from '../../lib/notificationRoute.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, type DiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { failureLine } from './liveApi.ts';
import { fetchSenseNudges, runSenseCheck, checkSummary, partialLine, sourceNames, SUPPRESSION_WORDS, type SenseCheck, type SenseNudge, type SenseRead } from './senseNudges.ts'; import { codeText, formatAgo, tr, errorText, titleThen } from '../../i18n/index.ts'; import { shownCode } from '../../lib/shownCode.ts';

interface Props {
  /** Test seams — the real service by default. */
  load?: typeof fetchSenseNudges;
  check?: typeof runSenseCheck;
}

function when(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60_000);
  if (m < 60) return formatAgo(Math.max(1, m), 'minute', 'short');
  const h = Math.round(m / 60);
  return h < 24 ? formatAgo(h, 'hour', 'short') : formatAgo(Math.round(h / 24), 'day', 'short');
}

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
      read = { state: 'unavailable', call: { kind: 'unavailable', status: null, detail: errorText(e, tr('common.networkError')) } };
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
      r = { state: 'unavailable', call: { kind: 'unavailable', status: null, detail: errorText(e, tr('common.networkError')) } };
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
        <Text style={s.label}>{tr('intel.recentNudges')}</Text>
        <Pressable style={s.checkBtn} onPress={() => void checkNow()} disabled={checking} testID="sense-check-now" accessibilityRole="button" accessibilityState={{ disabled: checking, busy: checking }}>
          {checking ? <ActivityIndicator size="small" color={color.signal} /> : <RefreshCw size={12} color={color.signal} />}
          <Text style={s.checkText}>{tr('intel.checkNow')}</Text>
        </Pressable>
      </View>

      {last?.state === 'ok' ? (
        <View testID="sense-check-result">
          <Text style={s.detail}>{checkSummary(last.value)}</Text>
          {last.value.suppressed.map((x, i) => (
            <Text key={`${x.type}-${i}`} style={s.sub}>{'• '}{tr('intel.heldBack2', { type: codeText(x.type), suppressionWord: SUPPRESSION_WORDS[x.reason] ?? shownCode(x.reason) })}</Text>
          ))}
          {last.value.failedSources.length > 0 ? (
            <Text style={s.error} testID="sense-check-partial">{partialLine(last.value)}</Text>
          ) : null}
        </View>
      ) : last?.state === 'unavailable' ? (
        <View testID="sense-check-failed">
          <Text style={s.error}>{failureLine(last.call, tr('intel.theSenseCheck'))}</Text>
          {last.failedSources && last.failedSources.length > 0 ? (
            <Text style={s.sub}>{tr('intel.couldntRun', { sourceNames: sourceNames(last.failedSources) })}</Text>
          ) : null}
          <Pressable onPress={() => void checkNow()} disabled={checking} testID="sense-check-retry" accessibilityRole="button">
            <Text style={s.checkText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : null}

      {list === undefined ? (
        <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.sm }} testID="sense-nudges-loading" />
      ) : list.read.state === 'unavailable' ? (
        <View testID="sense-nudges-unavailable">
          <Text style={s.error}>{failureLine(list.read.call, tr('intel.yourNudges'))}</Text>
          <Pressable onPress={() => void reload()} testID="sense-nudges-retry" accessibilityRole="button"><Text style={s.checkText}>{tr('common.tryAgain')}</Text></Pressable>
        </View>
      ) : list.read.state === 'ok' && list.read.value.length === 0 ? (
        <Text style={s.sub} testID="sense-nudges-empty">{tr('intel.senseHasntSentNudgeLast7Days')}</Text>
      ) : list.read.state === 'ok' ? (
        list.read.value.map((n) => {
          const route = normalizeNotificationRoute(n.actionUrl);
          const body = (
            <>
              <Bell size={12} color={color.deep} />
              <View style={{ flex: 1 }}>
                <Text style={s.title}>{n.title}</Text>
                <Text style={s.sub}>{n.body}</Text>
                <Text style={s.meta}>{codeText(n.category)} · {when(n.createdAt)}</Text>
                {route ? null : <Text style={s.meta} testID={`sense-nudge-${n.id}-inert`}>{tr('intel.thisNudgeHasNoScreenOpen')}</Text>}
              </View>
            </>
          );
          if (!route) return <View key={n.id} style={s.nudge} testID={`sense-nudge-${n.id}`}>{body}</View>;
          return (
            <Pressable
              key={n.id}
              style={s.nudge}
              testID={`sense-nudge-${n.id}`}
              accessibilityRole="button"
              accessibilityLabel={titleThen(n.title, n.body)}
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
  wrap: { marginTop: space.md, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze, gap: space.xs },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { ...t.bodyStrong, color: color.ink },
  checkBtn: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  checkText: { ...t.stamp, color: color.signal, fontWeight: '600' },
  detail: { ...t.small, color: color.ink },
  sub: { ...t.small, color: color.mute },
  meta: { ...t.stamp, color: color.faint },
  error: { ...t.small, color: color.warn },
  title: { ...t.bodyStrong, color: color.ink },
  nudge: { flexDirection: 'row', gap: space.sm, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.haze },
});
