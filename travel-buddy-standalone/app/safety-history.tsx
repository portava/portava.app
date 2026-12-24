/**
 * Safety History screen — private, shows the user's own Safe Return sessions.
 * Accessible from Settings → Safety → Safe Return history.
 * The Safe Return reminders open it too, so the person's open timer stands above the history with its buttons.
 * `setup=1` opens the setup at once, for a person sent here by a call for help.
 */
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import {
  View, Text, ScrollView, StyleSheet, Pressable,
  ActivityIndicator, RefreshControl,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Shield, CheckCircle, AlertCircle, Clock, X } from 'lucide-react-native'; import { ChevronLeft } from '../src/components/icons/directional';
import { AppHeader } from '../src/components/ui/AppHeader';
import { color, space, radius, type as t, avatar } from '../src/theme/tokens';
import { getHistory, type SafeReturnSession, type SafeReturnSessionEvents } from '../src/services/safeReturn';
import { SafeReturnSetupSheet } from '../src/components/safeReturn/SafeReturnSetupSheet';
import { OwnSafeReturnTimer } from '../src/components/safeReturn/OwnSafeReturnTimer';
import { useTimerReadOnReturn, useTripSafeReturn } from '../src/features/trips/planning/useTripSafeReturn';
import { useSession } from '../src/context/SessionContext';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse'; import { formatDate as dateText, formatTime as timeText, formatSpan, formatHoursMinutes, tr } from '../src/i18n/index.ts';

// ── Status display map ────────────────────────────────────────────────────────

const STATUS_ICON: Record<string, React.ElementType> = {
  safe:      CheckCircle,
  active:    Clock,
  missed:    AlertCircle,
  cancelled: X,
  pending:   Clock,
};

const STATUS_COLOR: Record<string, string> = {
  safe:      color.success,
  active:    color.deep,
  missed:    '#F5A623',
  cancelled: color.mute,
  pending:   color.mute,
};

const STATUS_LABEL: Record<string, string> = {
  safe:      tr('safety.returnedSafe'),
  active:    tr('safety.active'),
  missed:    tr('safety.missedCheckIn'),
  cancelled: tr('safety.cancelled'),
  pending:   tr('safety.pending'),
};

const ESCALATION_LABEL: Record<number, string> = {
  0: tr('safety.notifyMeOnly'),
  1: tr('safety.trustedCircleAlert'),
  2: tr('safety.tcAlertLocationShare'),
  3: tr('safety.fullEscalation'),
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  return dateText(iso, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  });
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  return timeText(iso, { hour: '2-digit', minute: '2-digit' });
}

function formatDuration(session: SafeReturnSession): string | null {
  if (!session.timerStartAt || !session.closedAt) return null;
  const ms = new Date(session.closedAt).getTime() - new Date(session.timerStartAt).getTime();
  const m = Math.floor(ms / 60_000);
  if (m < 60) return formatSpan(m, 'minute');
  return formatHoursMinutes(Math.floor(m / 60), m % 60);
}

// ── Session row ───────────────────────────────────────────────────────────────

function EventBadges({ events }: { events: SafeReturnSessionEvents }) {
  const items: Array<{ label: string; value: number; color: string }> = [
    { label: tr('safety.alertsSent'), value: events.alertsSent, color: '#F5A623' },
    { label: tr('safety.missed'), value: events.missedCount, color: color.signal },
    { label: tr('safety.liveShare'), value: events.liveShareStarted, color: color.deep },
  ].filter((i) => i.value > 0);

  if (items.length === 0) return null;
  return (
    <View style={styles.eventBadgeRow}>
      {items.map((item) => (
        <View key={item.label} style={[styles.eventBadge, { borderColor: item.color + '40' }]}>
          <Text style={[styles.eventBadgeCount, { color: item.color }]}>{item.value}</Text>
          <Text style={styles.eventBadgeLabel}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

function SessionRow({ session }: { session: SafeReturnSession }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = STATUS_ICON[session.status] ?? Clock;
  const iconColor = STATUS_COLOR[session.status] ?? color.mute;
  const statusLabel = STATUS_LABEL[session.status] ?? session.status;
  const duration = formatDuration(session);

  return (
    <Pressable style={styles.row} onPress={() => setExpanded((v) => !v)}>
      <View style={styles.rowHeader}>
        <View style={[styles.iconWrap, { backgroundColor: iconColor + '18' }]}>
          <Icon size={16} color={iconColor} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.statusLabel, { color: iconColor }]}>{statusLabel}</Text>
          <Text style={styles.dateLabel}>{formatDate(session.createdAt)}</Text>
        </View>
        {duration ? <Text style={styles.duration}>{duration}</Text> : null}
      </View>

      {session.events ? <EventBadges events={session.events} /> :
        <Text style={styles.detailLine}>{tr('safety.eventCountsUnavailable')}</Text>}

      {expanded && (
        <View style={styles.detail}>
          {session.timerStartAt && (
            <Text style={styles.detailLine}>
              {session.closedAt ? tr('safety.startedEnded', { time: formatTime(session.timerStartAt) ?? '', time2: formatTime(session.closedAt) ?? '' }) : tr('safety.started2', { time: formatTime(session.timerStartAt) ?? '' })
}
            </Text>
          )}
          <Text style={styles.detailLine}>
            {tr('safety.escalation', { escalationLabel: ESCALATION_LABEL[session.escalationLevel] ?? tr('safety.level', { escalationLevel: session.escalationLevel }) })}
          </Text>
          {session.trustedCircleEnabled && (
            <Text style={styles.detailLine}>{tr('safety.trustedCircleAlertsEnabled')}</Text>
          )}
          {session.liveShareEnabled && (
            <Text style={styles.detailLine}>{tr('safety.approximateLocationSharingEnabled')}</Text>
          )}
          {session.notifyHostEnabled && (
            <Text style={styles.detailLine}>{tr('safety.tripHostNotificationsEnabled')}</Text>
          )}
          {session.triggerReason && (
            <Text style={styles.detailLine}>{tr('safety.reason', { triggerReason: session.triggerReason })}</Text>
          )}
          {session.emergencyNote && (
            <Text style={styles.detailLine}>{tr('safety.note', { emergencyNote: session.emergencyNote })}</Text>
          )}
          {session.events && session.events.alertsSent === 0 && session.events.missedCount === 0 && session.events.liveShareStarted === 0 && (
            <Text style={styles.detailLine}>{tr('safety.noAlertsEscalationsRecorded')}</Text>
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
        <AppHeader variant="detail" title={tr('safety.safeReturnHistory')} onBack={router.back} />
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>{tr('safety.signViewSafeReturnHistory')}</Text>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.root}>
      <AppHeader variant="detail" title={tr('safety.safeReturnHistory')} onBack={router.back} />
      <OwnSafeReturnTimer timer={timer} />
      <PrivateHistory key={JSON.stringify([scope, userId])} userId={userId} answers={timer.answers} onTimerCheck={refreshTimer}
        setupRequested={setupRequested} onSetupRequestEnded={endSetupRequest} />
    </View>
  );
}

function PrivateHistory({ userId, answers, onTimerCheck, setupRequested, onSetupRequestEnded }: {
  userId: string;
  /** Goes up with every answer to the person's timer, here or on another page, which changes its row here. */
  answers: number;
  onTimerCheck: () => void;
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
          <ActivityIndicator color={color.deep} />
        </View>
      ) : !featureEnabled ? (
        <View style={styles.center}>
          <Shield size={36} color={color.mute} />
          <Text style={styles.emptyTitle}>{tr('safety.safeReturnIsntAvailableYet')}</Text>
          <Text style={styles.emptyBody}>
            {tr('safety.safeReturnLetsSetCheckTimerWhen')
}
          </Text>
        </View>
      ) : loadFailed && sessions.length === 0 ? (
        <View style={styles.center} testID="safety-history-unavailable">
          <AlertCircle size={36} color={color.mute} />
          <Text style={styles.emptyTitle}>{tr('safety.couldntLoadSafeReturnHistory')}</Text>
          <Text style={styles.emptyBody}>
            {tr('safety.pleaseTryAgainWhenHaveConnection')}
          </Text>
          <Pressable style={styles.startBtn} accessibilityRole="button" onPress={() => { void load(); }}>
            <Text style={styles.startBtnText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : sessions.length === 0 ? (
        <View style={styles.center}>
          <Shield size={36} color={color.mute} />
          <Text style={styles.emptyTitle}>{tr('safety.noSafeReturnHistoryYet')}</Text>
          <Text style={styles.emptyBody}>
            {tr('safety.safeReturnLetsSetCheckTimerWhen2')
}
          </Text>
          <Pressable style={styles.startBtn} onPress={() => setSetupVisible(true)}>
            <Text style={styles.startBtnText}>{tr('safety.startSafeReturn')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          testID="safety-history-list"
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.deep} />}
          showsVerticalScrollIndicator={false}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
        >
          <Text style={styles.privacy}>
            {tr('safety.onlyCanSeeHistorySessionsOlderThan')}
          </Text>
          {loadFailed ? (
            <Text style={styles.emptyBody}>{tr('safety.couldntRefreshHistoryFromBefore')}</Text>
          ) : null}

          {/* Summary chips */}
          <View style={styles.summaryRow}>
            {(['safe', 'missed', 'cancelled'] as const).map((status) => {
              const count = sessions.filter((s) => s.status === status).length;
              if (count === 0) return null;
              return (
                <View key={status} style={[styles.summaryChip, { borderColor: STATUS_COLOR[status] + '40' }]}>
                  <Text style={[styles.summaryCount, { color: STATUS_COLOR[status] }]}>{count}</Text>
                  <Text style={styles.summaryLabel}>{STATUS_LABEL[status]}</Text>
                </View>
              );
            })}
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
  root: { flex: 1, backgroundColor: color.paper },
  history: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  emptyTitle: { ...t.bodyStrong, color: color.ink, fontSize: 16, marginTop: space.md, textAlign: 'center' },
  emptyBody: { ...t.small, color: color.mute, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: space.sm },
  list: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm, paddingBottom: 40 },
  privacy: {
    ...t.small, color: '#2D6A4F', fontSize: 11, lineHeight: 17,
    backgroundColor: '#F0F7F4', borderRadius: radius.md, padding: space.md,
    marginBottom: space.sm,
  },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  summaryChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    borderWidth: 1, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 5,
    backgroundColor: color.paperRaised,
  },
  summaryCount: { ...t.bodyStrong, fontSize: 14 },
  summaryLabel: { ...t.small, color: color.mute, fontSize: 11 },
  row: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  rowHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  iconWrap: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center' },
  statusLabel: { ...t.bodyStrong, fontSize: 13 },
  dateLabel: { ...t.small, color: color.mute, fontSize: 11 },
  duration: { ...t.small, color: color.mute, fontSize: 11 },
  detail: { marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.haze, gap: 4 },
  detailLine: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 18 },
  eventBadgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  eventBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    borderWidth: 1, borderRadius: radius.pill,
    paddingHorizontal: 8, paddingVertical: 3,
    backgroundColor: color.paper,
  },
  eventBadgeCount: { ...t.bodyStrong, fontSize: 12 },
  eventBadgeLabel: { ...t.small, color: color.mute, fontSize: 11 },
  startBtn: {
    marginTop: space.lg,
    backgroundColor: color.deep,
    borderRadius: radius.md,
    paddingHorizontal: space.xl,
    paddingVertical: 12,
  },
  startBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 15 },
});
