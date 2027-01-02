/**
 * Safety History screen — private, shows the user's own Safe Return sessions.
 * Accessible from Settings → Safety → Safe Return history.
 * The Safe Return reminders open it too, so the person's open timer stands above the history with its buttons.
 * `setup=1` opens the setup at once, for a person sent here by a call for help.
 */
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import {
  View, Text, ScrollView, StyleSheet, Pressable,
  ActivityIndicator, RefreshControl, useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Shield, CheckCircle, AlertCircle, ChevronDown, ChevronUp, Clock, Lock, X, type LucideIcon } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { brand, corner, displayText, voice } from '../src/theme/brand.ts';
import { color } from '../src/theme/tokens';
import { SafetyButton, SafetyNotice, safety } from '../src/components/safeReturn/safetyKit.tsx';
import { webState } from '../src/lib/spokenOnWeb.ts';
import { mayStartSafeReturn } from '../src/lib/mayStartSafeReturn.ts'; import { nothingRecorded } from '../src/lib/nothingRecorded.ts';
import { getHistory, type SafeReturnSession, type SafeReturnSessionEvents } from '../src/services/safeReturn';
import { SafeReturnSetupSheet } from '../src/components/safeReturn/SafeReturnSetupSheet';
import { OwnSafeReturnTimer } from '../src/components/safeReturn/OwnSafeReturnTimer';
import { useTimerReadOnReturn, useTripSafeReturn } from '../src/features/trips/planning/useTripSafeReturn';
import { useSession } from '../src/context/SessionContext';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';

// ── Status display map ────────────────────────────────────────────────────────

const STATUS_ICON: Record<string, LucideIcon> = {
  safe:      CheckCircle,
  active:    Clock,
  missed:    AlertCircle,
  cancelled: X,
  pending:   Clock,
};

/** A missed check-in is the one that has to be found again: ink on orange. Everything else is a word beside its icon. */
const STATUS_COLOR: Record<string, string> = { safe: color.success };

const STATUS_LABEL: Record<string, string> = {
  safe:      'Returned safe',
  active:    'Active',
  missed:    'Missed check-in',
  cancelled: 'Cancelled',
  pending:   'Not started',
};

/** "check-in" does not come apart at the end of a line. */
const unbroken = (words: string) => words.replace('-', '\u2011');

/** The names of the setup (SafeReturnSetupSheet), so that a person finds here what they chose there. */
const ESCALATION_LABEL: Record<number, string> = {
  0: 'Notify me only',
  1: 'Alert Trusted Circle',
  2: 'Alert + Share location',
  3: 'Full escalation',
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString([], {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  });
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDuration(session: SafeReturnSession): string | null {
  if (!session.timerStartAt || !session.closedAt) return null;
  const ms = new Date(session.closedAt).getTime() - new Date(session.timerStartAt).getTime();
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}

// ── Session row ───────────────────────────────────────────────────────────────

function EventBadges({ events }: { events: SafeReturnSessionEvents }) {
  const items: Array<{ label: string; value: number }> = [
    { label: 'Alerts sent', value: events.alertsSent },
    { label: 'Missed', value: events.missedCount },
    { label: events.liveShareStarted === 1 ? 'Live share' : 'Live shares', value: events.liveShareStarted },
  ].filter((i) => i.value > 0);

  if (items.length === 0) return null;
  return (
    <View style={styles.eventBadgeRow}>
      {items.map((item) => (
        <View key={item.label} style={styles.eventBadge}>
          <Text style={styles.eventBadgeCount}>{item.value}</Text>
          <Text style={styles.eventBadgeLabel}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

function SessionRow({ session }: { session: SafeReturnSession }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = STATUS_ICON[session.status] ?? Clock;
  const missed = session.status === 'missed', iconColor = STATUS_COLOR[session.status] ?? brand.ink;
  const statusLabel = unbroken(STATUS_LABEL[session.status] ?? session.status);
  const duration = formatDuration(session), { width, fontScale } = useWindowDimensions();
  // Without the room for it beside the status, the duration stands under the day.
  const beside = width / fontScale >= 350, length = duration ? <Text style={styles.duration}>{duration}</Text> : null;

  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} style={({ pressed }) => [styles.row, pressed && safety.pressed]} onPress={() => setExpanded((v) => !v)}>
      <View style={styles.rowHeader}>
        <View style={[styles.mark, missed && styles.markMissed]}>
          <Icon size={26} strokeWidth={2.3} color={iconColor} />
        </View>
        <View style={styles.fill}>
          <Text style={safety.title}>{statusLabel}</Text>
          <Text style={safety.quiet}>{formatDate(session.createdAt)}</Text>
          {beside ? null : length}
        </View>
        {beside ? length : null}
        {expanded ? <ChevronUp size={21} strokeWidth={2.4} color={brand.ink} /> : <ChevronDown size={21} strokeWidth={2.4} color={brand.ink} />}
      </View>

      {session.events ? <EventBadges events={session.events} /> :
        <Text style={safety.quiet}>The alerts of this timer could not be loaded</Text>}

      {expanded && (
        <View style={styles.detail}>
          {session.timerStartAt && (
            <Text style={safety.body}>
              Started: {formatTime(session.timerStartAt)}
              {session.closedAt ? `, ended: ${formatTime(session.closedAt)}` : ''}
            </Text>
          )}
          <Text style={safety.body}>
            For a missed check-in: {ESCALATION_LABEL[session.escalationLevel] ?? `Level ${session.escalationLevel}`}
          </Text>
          {session.trustedCircleEnabled && (
            <Text style={safety.body}>Trusted Circle alerts enabled</Text>
          )}
          {session.liveShareEnabled && (
            <Text style={safety.body}>Approximate location sharing enabled</Text>
          )}
          {session.notifyHostEnabled && (
            <Text style={safety.body}>Trip host notifications enabled</Text>
          )}
          {session.triggerReason && (
            <Text style={safety.body}>Reason: {session.triggerReason}</Text>
          )}
          {session.emergencyNote && (
            <Text style={safety.body}>Note: {session.emergencyNote}</Text>
          )}
          {session.events && session.events.alertsSent === 0 && session.events.missedCount === 0 && session.events.liveShareStarted === 0 && (
            <Text style={safety.body}>{nothingRecorded(session.status)}</Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function SafetyHistoryScreen() {
  const { isAuthed, configured, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  const params = useLocalSearchParams<{ setup?: string }>();
  // Kept above the history, which starts over when the session changes.
  const [setupRequested, setSetupRequested] = useState(params.setup === '1');
  const endSetupRequest = useCallback(() => setSetupRequested(false), []);
  // Leaving the route ends the request. A new session or a pause in the background does not.
  useFocusEffect(useCallback(() => endSetupRequest, [endSetupRequest]));
  // The timer is read on its own, by the login. The history below starts over when Discovery changes.
  const timer = useTripSafeReturn(configured && isAuthed ? userId : null, null);
  const { refresh: refreshTimer } = timer;
  useTimerReadOnReturn(refreshTimer);
  if (!configured || !isAuthed || !userId) {
    return (
      <View style={styles.root}>
        <AppHeader variant="detail" quiet title="Safe Return History" onBack={() => returnToPreviousScreen('/')} />
        <View style={styles.center}>
          <Text style={safety.headline}>Sign in to view your Safe Return history</Text>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.root}>
      <AppHeader variant="detail" quiet title="Safe Return History" onBack={() => returnToPreviousScreen('/')} />
      <OwnSafeReturnTimer timer={timer} />
      <PrivateHistory key={JSON.stringify([scope, userId])} userId={userId} answers={timer.answers} onTimerCheck={refreshTimer} mayStart={mayStartSafeReturn(timer)}
        setupRequested={setupRequested} onSetupRequestEnded={endSetupRequest} />
    </View>
  );
}

function PrivateHistory({ userId, answers, onTimerCheck, mayStart, setupRequested, onSetupRequestEnded }: {
  userId: string;
  /** Goes up with every answer to the person's timer, here or on another page, which changes its row here. */
  answers: number;
  onTimerCheck: () => void;
  /** It is known that no timer runs. */
  mayStart: boolean;
  setupRequested: boolean; onSetupRequestEnded: () => void;
}) {
  const navBarScrollHandler = useNavBarScrollHandler();
  const [sessions, setSessions] = useState<SafeReturnSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [setupVisible, setSetupVisible] = useState(false);
  // The history could not be read (503 / network). It used to arrive as an empty list and the traveller was
  // told "No Safe Return history yet" — a claim about their record that a failed read cannot make.
  const [loadFailed, setLoadFailed] = useState(false);

  const request = useRef<AbortController | null>(null);
  const focused = useRef(false);
  const load = useCallback(async (refresh = false) => {
    if (!focused.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (refresh) setRefreshing(true);
    else setLoading(true);
    const result = await getHistory(50, userId, controller.signal);
    if (controller.signal.aborted || !focused.current) return;
    setRefreshing(false);
    setLoading(false);
    if (result.unavailable) {
      if (result.discard) {
        setSessions([]);
        setSetupVisible(false);
      }
      setLoadFailed(true);
      return;
    }
    setLoadFailed(false);
    setSessions(result.sessions);
    setFeatureEnabled(result.featureEnabled !== false);
    if (result.featureEnabled === false) {
      // For good: a return from the background would otherwise open a form that cannot be used.
      onSetupRequestEnded();
      setSetupVisible(false);
    }
  }, [userId, onSetupRequestEnded]);

  usePrivateFocusEffect(useCallback(() => {
    focused.current = true;
    void load();
    return () => {
      focused.current = false;
      request.current?.abort();
      setLoading(true);
      setSetupVisible(false);
      setSessions([]);
      setFeatureEnabled(true);
    };
  }, [load]));

  const seenAnswers = useRef(answers);
  useEffect(() => {
    if (seenAnswers.current === answers) return;
    seenAnswers.current = answers;
    void load(true);
  }, [answers, load]);

  const onRefresh = useCallback(() => { onTimerCheck(); return load(true); }, [load, onTimerCheck]);

  const handleSetupClose = useCallback(() => { onSetupRequestEnded(); setSetupVisible(false); }, [onSetupRequestEnded]);
  const handleSetupStarted = useCallback(() => { handleSetupClose(); onTimerCheck(); void load(); }, [handleSetupClose, onTimerCheck, load]);

  return (
    <View style={styles.history}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={brand.ink} />
        </View>
      ) : !featureEnabled ? (
        <View style={styles.center}>
          <Shield size={44} strokeWidth={2.1} color={brand.ink} />
          <Text style={safety.headline}>Safe Return isn't available yet</Text>
          <Text style={safety.body}>
            Safe Return lets you set a check-in timer when you head out solo. If you miss it, your Trusted Circle gets
            alerted automatically. Safe Return cannot be used yet.
          </Text>
        </View>
      ) : loadFailed && sessions.length === 0 ? (
        <View style={styles.center} testID="safety-history-unavailable">
          <AlertCircle size={44} strokeWidth={2.1} color={brand.ink} />
          <Text style={safety.headline}>Couldn't load your Safe Return history</Text>
          <Text style={safety.body}>
            Please try again when you have a connection.
          </Text>
          <SafetyButton tone="ink" style={styles.start} label="Try again" onPress={() => { void load(); }} />
        </View>
      ) : sessions.length === 0 ? (
        <View style={styles.center}>
          <Shield size={44} strokeWidth={2.1} color={brand.ink} />
          <Text style={safety.headline}>No Safe Return history yet</Text>
          <Text style={safety.body}>
            Safe Return lets you set a check-in timer for when you go out on your own. Each timer you start is
            then listed here. Only you can see this list.
          </Text>
          <SafetyButton tone="ink" style={styles.start} icon={Shield} label="Start Safe Return" onPress={() => setSetupVisible(true)} />
        </View>
      ) : (
        <ScrollView
          testID="safety-history-list"
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} colors={[brand.orange]} />}
          showsVerticalScrollIndicator={false}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
        >
          {loadFailed ? (
            <SafetyNotice alarm polite>Couldn't refresh: this is the history from before.</SafetyNotice>
          ) : null}

          {/* Where the timer stands while one runs. */}
          {mayStart ? <SafetyButton tone="soft" icon={Shield} label="Start Safe Return" onPress={() => setSetupVisible(true)} /> : null}

          {/* Summary chips */}
          <View style={styles.summaryRow}>
            {(['safe', 'missed', 'cancelled'] as const).map((status) => {
              const count = sessions.filter((s) => s.status === status).length;
              if (count === 0) return null;
              return (
                <View key={status} style={[styles.summary, status === 'missed' && styles.summaryMissed]}>
                  <Text style={[styles.summaryCount, status === 'missed' && styles.inkWords]}>{count}</Text>
                  <Text style={[styles.summaryLabel, status === 'missed' && styles.inkWords]}>{unbroken(STATUS_LABEL[status])}</Text>
                </View>
              );
            })}
          </View>

          {/* Before the rows: with fifty of them nobody would find it after the last one. */}
          <View style={styles.privacy}>
            <Lock size={22} strokeWidth={2.3} color={brand.ink} />
            <Text style={[safety.body, styles.fill]}>
              Only you can see this history. Sessions older than 90 days are automatically removed.
            </Text>
          </View>
          {sessions.map((s) => <SessionRow key={s.id} session={s} />)}
          <NavBarFiller />
        </ScrollView>
      )}

      <SafeReturnSetupSheet
        visible={(setupRequested && featureEnabled) || (setupVisible && !loading)}
        onClose={handleSetupClose}
        onStarted={handleSetupStarted}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  fill: { flex: 1 },
  history: { flex: 1 },
  center: { ...StyleSheet.flatten(safety.column), flex: 1, justifyContent: 'center', padding: 24, gap: 14 },
  start: { marginTop: 10 },
  list: { ...StyleSheet.flatten(safety.column), paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40, gap: 12 },
  inkWords: { color: brand.ink },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 6 },
  summary: { flexGrow: 1, flexBasis: 96, minHeight: 112, justifyContent: 'space-between', backgroundColor: brand.ink, borderRadius: corner.tile, paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  summaryMissed: { backgroundColor: brand.orange },
  summaryCount: { ...displayText(46), color: brand.paper },
  summaryLabel: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  row: { backgroundColor: brand.soft, borderRadius: corner.card, padding: 18, gap: 12 },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  mark: { minWidth: 26, alignItems: 'center', justifyContent: 'center' },
  markMissed: { backgroundColor: brand.orange, borderRadius: 16, padding: 9 },
  duration: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  detail: { paddingTop: 14, borderTopWidth: 1, borderTopColor: '#DFE0E5', gap: 6 },
  eventBadgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  eventBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.paper },
  eventBadgeCount: { fontSize: 17, lineHeight: 21, fontWeight: '900', letterSpacing: -0.4, color: brand.ink },
  eventBadgeLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  privacy: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 10 },
});
