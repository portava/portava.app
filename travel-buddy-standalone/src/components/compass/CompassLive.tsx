/**
 * CompassLive — Phase 12 live-session surface.
 *
 * A persistent live travel session the user EXPLICITLY starts and stops:
 *   - inactive → a compact "Go Live" row (explicit start; nothing runs before).
 *   - active   → session state (city, current stop, next stop, timing), the
 *                nudges delivered this session, and a prominent End button.
 *   - stopped  → an end-of-session summary card.
 *
 * While active AND this surface is mounted+focused, it polls
 * /api/compass/live/check on an interval — the interval is cleared on stop,
 * blur, and unmount, so there is zero background activity after the session
 * ends. Companion, not surveillance.
 *
 * A check that could not read something says so (census-compass §32): a
 * `partial` answer names the Sense sources (or the Sense settings) the tick
 * could not read — the server sends nothing from those — and a failed check is
 * an error with Try again, never a silent "nothing happening".
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { ChevronRight, Radio, Square, MapPin, Clock, X } from 'lucide-react-native';
import { useFocusEffect } from 'expo-router';
import {
  fetchCompassLiveSession, startCompassLive, stopCompassLive, checkCompassLive,
} from '../../services/compass.ts';
import type { CompassLiveSession, CompassLiveNudge, CompassLiveSummary } from '../../services/compass.ts';
import { subscribeNotificationEvents } from '../../services/notificationEvents.ts';
import { sourceNames } from '../../features/live/senseNudges.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import { webName } from '../../lib/spokenOnWeb.ts';
import { Pill } from './compassLook.tsx';

const CHECK_INTERVAL_MS = 60_000;
const LIVE_EVENT_PREFIX = 'compass.live.';
/** What a session does, before it is started. */
const GO_LIVE = "Timely nudges while you're out, only while a session is on.";

/** What the last live check could not do: read some sources, or run at all. */
type LiveCheckIssue = { kind: 'partial'; failedSources: string[] } | { kind: 'failed'; error: string };

function checkIssueLine(issue: LiveCheckIssue): string {
  if (issue.kind === 'partial') {
    return `The last live check couldn't read: ${sourceNames(issue.failedSources)}. Nothing was sent from those, so this may not be everything.`;
  }
  return `The live check did not work. That does not mean nothing is happening. ${errorCopy(issue.error, '')}`.trim(); // the server's own sentence, never its code
}

/** Append nudges, deduping on type+title so an SSE-driven insert and the same
 *  nudge arriving in a later poll response never render twice. */
function appendNudges(prev: CompassLiveNudge[], incoming: CompassLiveNudge[]): CompassLiveNudge[] {
  const seen = new Set(prev.map((n) => `${n.type}:${n.title}`));
  const fresh = incoming.filter((n) => !seen.has(`${n.type}:${n.title}`));
  return fresh.length === 0 ? prev : [...prev, ...fresh].slice(-6);
}

export function CompassLive({
  refreshNonce = 0,
  onRefreshed,
  raised = false,
}: {
  /** It lies over the lower edge of a photograph: white, with a shadow. */
  raised?: boolean;
  /** Increment to force a re-fetch of live-session state (pull-to-refresh). */
  refreshNonce?: number;
  /** Called when a nonce-triggered refresh settles (success or failure). */
  onRefreshed?: () => void;
} = {}) {
  const [session, setSession] = useState<CompassLiveSession | null>(null);
  const [nudges, setNudges]   = useState<CompassLiveNudge[]>([]);
  const [summary, setSummary] = useState<CompassLiveSummary | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy]       = useState(false);
  const [checkIssue, setCheckIssue] = useState<LiveCheckIssue | null>(null);
  // A start or an end that did not go through. Without words the button looks dead.
  const [refused, setRefused] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
  }, []);

  const runCheck = useCallback(async () => {
    if (!activeRef.current) return;
    const r = await checkCompassLive();
    if (!r.ok) { if (activeRef.current) setCheckIssue({ kind: 'failed', error: r.error ?? 'unknown_error' }); return; }
    if (r.compassEnabled === false) return;
    if (!r.active) { activeRef.current = false; clearTimer(); setSession(null); setCheckIssue(null); return; }
    setCheckIssue(r.failedSources && r.failedSources.length > 0 ? { kind: 'partial', failedSources: r.failedSources } : null);
    if (r.session) setSession(r.session);
    if (r.delivered && r.delivered.length > 0) {
      setNudges((prev) => appendNudges(prev, r.delivered!));
    }
  }, [clearTimer]);

  const armTimer = useCallback(() => {
    clearTimer();
    timer.current = setInterval(() => { runCheck().catch(() => {}); }, CHECK_INTERVAL_MS);
  }, [clearTimer, runCheck]);

  // Resume state on focus; stop all polling on blur/unmount.
  useFocusEffect(useCallback(() => {
    let cancelled = false;
    // Event-driven refresh: when a live-nudge notification arrives over the
    // realtime stream, show it immediately and refresh session context —
    // no wait for the next 60 s poll tick. Ignored entirely (no network,
    // no state) unless a session is active; unsubscribed on blur/unmount.
    const unsubscribe = subscribeNotificationEvents((evt) => {
      if (!activeRef.current) return;
      if (!evt.eventType || !evt.eventType.startsWith(LIVE_EVENT_PREFIX)) return;
      if (evt.title && evt.body) {
        const nudge: CompassLiveNudge = {
          type: evt.eventType.slice(LIVE_EVENT_PREFIX.length),
          title: evt.title,
          body: evt.body,
          actionUrl: evt.actionUrl ?? '',
        };
        setNudges((prev) => appendNudges(prev, [nudge]));
      }
      runCheck().catch(() => {});
    });
    (async () => {
      const r = await fetchCompassLiveSession();
      if (cancelled) return;
      if (!r.ok) return;
      if (r.compassEnabled === false) { setEnabled(false); return; }
      setEnabled(true);
      if (r.active && r.session) {
        setSession(r.session);
        activeRef.current = true;
        armTimer();
        runCheck().catch(() => {});
      }
    })();
    return () => { cancelled = true; activeRef.current = false; clearTimer(); unsubscribe(); };
  }, [armTimer, clearTimer, runCheck]));

  useEffect(() => () => clearTimer(), [clearTimer]);

  // Pull-to-refresh: re-sync live-session state on demand. If a session is
  // active this is a poll-now (same as the interval tick); otherwise it
  // re-fetches session state so a session started elsewhere shows up.
  const onRefreshedRef = useRef(onRefreshed);
  onRefreshedRef.current = onRefreshed;
  useEffect(() => {
    if (refreshNonce <= 0) return;
    let cancelled = false;
    (async () => {
      try {
        if (activeRef.current) {
          await runCheck();
          return;
        }
        const r = await fetchCompassLiveSession();
        if (cancelled || !r.ok) return;
        if (r.compassEnabled === false) { setEnabled(false); return; }
        setEnabled(true);
        if (r.active && r.session) {
          setSession(r.session);
          activeRef.current = true;
          armTimer();
        }
      } catch {
        // best-effort refresh — never crash the surface
      } finally {
        if (!cancelled) onRefreshedRef.current?.();
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  async function onStart() {
    if (busy) return;
    setBusy(true);
    setSummary(null);
    setRefused(null);
    const r = await startCompassLive();
    setBusy(false);
    if (r.ok && r.compassEnabled === false) { setEnabled(false); return; }
    if (!r.ok && r.error === 'network_error') { setRefused("No reply came, so it is not known whether the live session is on. Tap to try again."); return; }
    if (!r.ok || !r.session) { setRefused("Couldn't start the live session. Nothing is running. Tap to try again."); return; }
    setSession(r.session);
    setNudges([]);
    activeRef.current = true;
    armTimer();
  }

  async function onStop() {
    if (busy) return;
    setBusy(true);
    activeRef.current = false;
    clearTimer();
    setRefused(null);
    const r = await stopCompassLive();
    setBusy(false);
    // The live checks from this phone stay off either way: the user asked for the end.
    if (!r.ok) { setRefused("Couldn't end the live session. It may still be on. Try again."); return; }
    setSession(null);
    setNudges([]);
    setCheckIssue(null);
    if (r.summary) setSummary(r.summary);
  }

  if (!enabled) return null;

  // ── End-of-session summary ─────────────────────────────────────────────────
  if (!session && summary) {
    return (
      <View style={[styles.quiet, raised && styles.raised]} testID="live-summary">
        <View style={styles.head}>
          <Text style={styles.title}>Live session ended</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={({ pressed }) => [styles.round, pressed && styles.pressed]} onPress={() => setSummary(null)}>
            <X size={20} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>
        <Text style={styles.summaryLine}>
          {summary.durationMinutes} min{summary.city ? ` in ${summary.city}` : ''} · {summary.stopsReached} stop{summary.stopsReached === 1 ? '' : 's'} reached · {summary.nudgesDelivered} nudge{summary.nudgesDelivered === 1 ? '' : 's'}
        </Text>
      </View>
    );
  }

  // ── Inactive → explicit start control ──────────────────────────────────────
  if (!session) {
    return (
      <Pressable style={({ pressed }) => [styles.quiet, styles.goLiveRow, raised && styles.raised, pressed && styles.pressed]} onPress={onStart} disabled={busy} testID="live-start" accessibilityRole="button" accessibilityLabel="Go Live with Compass" accessibilityValue={spokenValue(refused)} accessibilityHint={GO_LIVE} {...webName('Go Live with Compass', [refused, GO_LIVE].filter(Boolean).join(' '))} accessibilityState={{ busy }}>
        <View style={styles.goLiveMark}><Radio size={22} strokeWidth={2.3} color={brand.ink} /></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Go Live with Compass</Text>
          <Text style={styles.goLiveSub}>{GO_LIVE}</Text>
          {refused ? <Text style={styles.refused} accessibilityLiveRegion="polite" testID="live-refused">{refused}</Text> : null}
        </View>
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />}
      </Pressable>
    );
  }

  // ── Active session ─────────────────────────────────────────────────────────
  const ctx = session.context;
  return (
    <View style={styles.live} testID="live-active">
      <View style={styles.head}>
        <View style={styles.liveDot} />
        <Text style={[styles.title, styles.onInk, { flex: 1 }]}>{ctx.city ? `Live in ${ctx.city}` : 'Live'}</Text>
      </View>

      {ctx.currentStop ? (
        <View style={styles.row}>
          <MapPin size={18} strokeWidth={2.2} color={brand.onInk} />
          <Text style={styles.rowText}>Now: {ctx.currentStop.title}</Text>
        </View>
      ) : null}
      {ctx.nextItem ? (
        <View style={styles.row}>
          <Clock size={18} strokeWidth={2.2} color={brand.onInk} />
          <Text style={styles.rowText}>
            Next: {ctx.nextItem.title}
            {ctx.minutesToNext != null ? ` · in ~${ctx.minutesToNext} min` : ''}
          </Text>
        </View>
      ) : null}
      {!ctx.currentStop && !ctx.nextItem ? (
        <Text style={[styles.rowText, styles.rowAlone]}>No timed plan items right now. Ask Compass for ideas below.</Text>
      ) : null}

      {nudges.map((n, i) => (
        <View key={`${n.type}-${i}`} style={styles.nudge}>
          <Text style={styles.nudgeTitle}>{n.title}</Text>
          <Text style={styles.nudgeBody}>{n.body}</Text>
        </View>
      ))}

      {checkIssue ? (
        <View style={styles.issue} testID="live-check-issue">
          <Text style={styles.issueText} testID="live-check-issue-text">{checkIssueLine(checkIssue)}</Text>
          <Pill label="Try again" tone="onInk" style={styles.issueRetry} onPress={() => { runCheck().catch(() => {}); }} testID="live-check-retry" />
        </View>
      ) : null}

      {refused ? <Text style={styles.issueText} accessibilityLiveRegion="polite" testID="live-refused">{refused}</Text> : null}
      <Pressable style={({ pressed }) => [styles.stopBtn, pressed && styles.pressed]} onPress={onStop} disabled={busy} testID="live-stop" accessibilityRole="button" accessibilityLabel="End live session" accessibilityState={{ disabled: busy, busy }} aria-busy={busy}>
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Square size={14} color={brand.ink} fill={brand.ink} />}
        <Text style={styles.stopText}>End live session</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  quiet:       { backgroundColor: brand.soft, borderRadius: corner.tile, paddingVertical: 16, paddingHorizontal: 18, gap: 6 },
  raised:      { backgroundColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.16, shadowRadius: 22, shadowOffset: { width: 0, height: 10 }, elevation: 8 },
  live:        { backgroundColor: brand.ink, borderRadius: corner.tile, padding: 20, gap: 12 },
  pressed:     { transform: [{ scale: 0.975 }], opacity: 0.88 },
  head:        { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title:       { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.ink, flexShrink: 1 },
  onInk:       { fontSize: 21, lineHeight: 26, color: brand.paper },
  round:       { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, marginLeft: 'auto', marginVertical: -8, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  liveDot:     { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
  row:         { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rowText:     { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, flex: 1 },
  rowAlone:    { flex: 0, fontWeight: '500', color: brand.onInk },
  nudge:       { backgroundColor: brand.inkLine, borderRadius: 18, paddingVertical: 14, paddingHorizontal: 16, gap: 3 },
  nudgeTitle:  { ...voice.button, color: brand.paper },
  nudgeBody:   { fontSize: 15, lineHeight: 21, color: brand.onInk },
  stopBtn:     { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, backgroundColor: brand.paper, borderRadius: 25, paddingVertical: 12, paddingHorizontal: 20, marginTop: 4 },
  stopText:    { ...voice.button, color: brand.ink },
  goLiveRow:   { flexDirection: 'row', alignItems: 'center', gap: 14 },
  goLiveMark:  { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  goLiveSub:   { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 2 },
  summaryLine: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  issue:       { gap: 10 },
  issueText:   { fontSize: 15, lineHeight: 21, fontWeight: '600', color: brand.accent },
  /** On white: the darker orange. */
  refused:     { fontSize: 15, lineHeight: 20, fontWeight: '600', color: brand.strong, marginTop: 6 },
  issueRetry:  { alignSelf: 'flex-start' },
});
