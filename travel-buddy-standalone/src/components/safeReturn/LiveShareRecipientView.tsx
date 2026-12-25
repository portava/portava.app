/**
 * LiveShareRecipientView — trusted contact's view (TRUST-F10), mounted by app/safe-return/[shareId].tsx.
 * Shows approximate area and expiration countdown; refreshes every minute while active.
 * Exact GPS is never shown here. A failed read is "try again", never "ended" (lib/liveShareRecipient.ts).
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, ScrollView,
} from 'react-native';
import { MapPin, Clock, MessageCircle, RefreshCw } from 'lucide-react-native';
import { areaAgeCopy, classifyRecipientResponse, type RecipientOutcome } from '../../lib/liveShareRecipient.ts'; import { moment, pause, timeGrant, timeLeftMs, type TimeGrant } from '../../lib/liveShareTime.ts';
import { fetchOwnedApi, type OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { formatTime, formatSpan, formatCountdown as countdownText, tr } from '../../i18n/index.ts';

interface Props {
  shareId: string;
  onMessage?: (userName: string) => void; /** Opens the share that replaced this one. */ onOpenShare?: (shareId: string) => void;
}

/** For more than 0 seconds; the end has a sentence of its own. */
function formatCountdown(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? countdownText(m, 'minute', s) : formatSpan(s, 'second');
}

async function fetchRecipientView(shareId: string, context: OwnedApiContext): Promise<RecipientOutcome & {temporary?: boolean}> {
  try {
    const res = await fetchOwnedApi(`/api/safe-return/live-share/${encodeURIComponent(shareId)}`, context);
    const data = await res.json().catch(() => null);
    const outcome = classifyRecipientResponse(res.status, data);
    if (outcome.kind !== 'ok') return {
      ...outcome, temporary: res.status === 503 && data?.error === 'degraded_unavailable',
    };
    const s = outcome.share;
    if (s.shareId !== shareId || typeof s.sharingUserName !== 'string' ||
        typeof s.approximateArea !== 'string') return classifyRecipientResponse(null, null);
    if (s.status === 'stopped' || s.status === 'expired') return ended();
    const timed = typeof s.expiresAt === 'string' && Number.isFinite(Date.parse(s.expiresAt)) &&
      (s.secondsRemaining === undefined || Number.isSafeInteger(s.secondsRemaining) && s.secondsRemaining! >= 0);
    const unlimited = s.expiresAt === null && (s.secondsRemaining ?? null) === null;
    if (s.status !== 'active' || (!timed && !unlimited)) return classifyRecipientResponse(null, null);
    return outcome;
  } catch (error) {
    const temporary = error instanceof Error && // fetchOwnedApi says that the time ran out in the person's language, with this same text
      (error.message === tr('ui.requestTimedOutTryAgain') || /^(offline|network request failed|failed to fetch)$/i.test(error.message));
    return {...classifyRecipientResponse(null, null), temporary};
  }
}

function ended(): RecipientOutcome {
  return {kind:'ended', message:tr('safety.theLocationNoLongerAvailable')};
}

const REFRESH_MS = 60_000; const END_WAIT_MS = 2_000, END_QUESTIONS = 3; // our countdown ends a little before the server's, which must see the end as well

function clockTime(ms: number): string {
  return formatTime(ms, { hour: '2-digit', minute: '2-digit' });
}

export function LiveShareRecipientView(props: Props) {
  const scope = usePrivateSurfaceKey();
  return <RecipientView key={JSON.stringify([scope, props.shareId])} {...props} />;
}

function RecipientView({ shareId, onMessage, onOpenShare }: Props) {
  const [outcome, setOutcome] = useState<RecipientOutcome | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [secs, setSecs] = useState<number | null>(null);
  const open = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const grant = useRef<TimeGrant | null>(null); const endQuestions = useRef(0);

  const retire = useCallback((result: RecipientOutcome | null) => {
    pending.current?.abort();
    pending.current = null;
    grant.current = null;
    setRefreshing(false);
    setRefreshFailed(false);
    setSecs(null);
    setOutcome(result);
  }, []);

  const load = useCallback(async (silent: boolean, afterEnd = false): Promise<void> => {
    if (!open.current || pending.current) return; if (silent && timeLeftMs(grant.current) <= 0) { retire(null); return load(false, true); } // e.g. the phone slept
    const request = pending.current = new AbortController(); if (!silent && !afterEnd) endQuestions.current = 0;
    if (afterEnd && !await waitOutEnd(request, pending, endQuestions, retire)) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner) {
      retire({kind:'error', message:tr('safety.pleaseSignAgainViewLiveShare')});
      return;
    }
    if (silent) setRefreshing(true);
    else setOutcome(null);
    const asked = moment();
    const result = await fetchRecipientView(shareId, {owner, signal:request.signal});
    if (pending.current !== request || !open.current) return;
    pending.current = null;
    if (!owner.isCurrent()) { retire(null); return; }
    // TM-SR-03 permits a labelled last area during a temporary outage.
    // A refusal, a different viewer or an expired grant discards it.
    if (silent && result.kind === 'error' && result.temporary &&
        timeLeftMs(grant.current) > 0) {
      setRefreshing(false);
      setRefreshFailed(true);
      return;
    }
    if (result.kind !== 'ok') { retire(result); return; }
    // The newest answer counts, also after the previous one ran out: the server checked the share again.
    const next = timeGrant(result.share, asked), left = timeLeftMs(next);
    if (left <= 0) { retire(null); return load(false, true); }
    if (left > END_WAIT_MS * END_QUESTIONS) endQuestions.current = 0;
    grant.current = next;
    setRefreshFailed(false);
    setSecs(next === null ? null : Math.ceil(left / 1000));
    setRefreshing(false);
    setOutcome(result);
    setUpdatedAt(Date.now());
  }, [shareId, retire]);

  usePrivateFocusEffect(useCallback(() => {
    open.current = true;
    void load(false);
    return () => { open.current = false; retire(null); };
  }, [load, retire]));

  const active = outcome?.kind === 'ok';
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => { void load(true); }, REFRESH_MS);
    return () => clearInterval(iv);
  }, [active, load]);

  useEffect(() => {
    if (!active || grant.current === null) return;
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      if (grant.current === null) return;
      const left = timeLeftMs(grant.current);
      if (left <= 0) { retire(null); void load(false, true); return; }
      setSecs(Math.ceil(left / 1000));
      timer = setTimeout(tick, Math.min(left, 1000));
    }
    tick();
    return () => clearTimeout(timer);
  }, [active, outcome, retire, load]);

  if (!outcome) {
    return (
      <View style={styles.center} testID="live-share-loading">
        <ActivityIndicator color={color.deep} />
        <Text style={styles.loadingText}>{tr('safety.loadingShareDetails')}</Text>
      </View>
    );
  }

  if (outcome.kind !== 'ok') {
    return (
      <View style={styles.center} testID={`live-share-${outcome.kind}`}>
        <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {outcome.kind === 'ended' ? tr('safety.thisLiveShareHasEnded', { message: outcome.message }) : outcome.message}
        </Text>
        {outcome.kind === 'error' && (
          <Pressable style={styles.retryBtn} onPress={() => load(false)} accessibilityRole="button" accessibilityLabel={tr('common.retry')}>
            <Text style={styles.retryText}>{tr('common.retry')}</Text>
          </Pressable>
        )}{outcome.kind === 'ended' && outcome.newerShareId && onOpenShare && <Pressable style={styles.retryBtn} onPress={() => onOpenShare(outcome.newerShareId!)} accessibilityRole="button" accessibilityLabel={tr('safety.openTheCurrentShare')}><Text style={styles.retryText}>{tr('safety.openTheCurrentShare')}</Text></Pressable>}
      </View>
    );
  }

  const share = outcome.share;
  // The countdown advances from the server's remaining seconds. Use the same
  // clock for the observation so a slow phone cannot make an old city look live.
  const observationNow = share.expiresAt && typeof share.secondsRemaining === 'number' && secs !== null
    ? Date.parse(share.expiresAt) - secs * 1000
    : Date.now();
  const age = areaAgeCopy(share, observationNow);
  return (
    <ScrollView contentContainerStyle={styles.root} testID="live-share-view">
      <View style={styles.card}>
        <View style={styles.iconRow}>
          <MapPin size={28} color={color.deep} />
        </View>

        <Text style={styles.userName}>{share.sharingUserName}</Text>
        <Text style={styles.label}>{tr('safety.isSharingTheirApproximateLocation')}</Text>

        <View style={styles.areaBox}>
          <MapPin size={14} color={color.mute} />
          <Text style={styles.areaText}>{share.approximateArea}</Text>
        </View>
        {age && <Text style={styles.label} testID="live-share-area-age">{age}</Text>}

        <View style={styles.countdownRow}>
          <Clock size={14} color={color.deep} />
          <Text style={styles.countdown}>{secs === null ? tr('safety.sharingUntilTheyStop') : secs <= 0 ? tr('safety.scheduledEndReached') : tr('safety.endsIn', { countdown: formatCountdown(secs) })}</Text>
        </View>

        <Pressable style={styles.refreshRow} onPress={() => { void load(true); }}
          disabled={refreshing} accessibilityRole="button" accessibilityLabel={refreshFailed ? tr('safety.refreshShowingAreaFrom', { clockTime: clockTime(updatedAt) }) : tr('common.refresh')}
          accessibilityState={{disabled:refreshing, busy:refreshing}}>
          {refreshing ? <ActivityIndicator size="small" color={color.deep} /> : <RefreshCw size={13} color={color.deep} />}
          <Text style={styles.refreshText}>{refreshFailed
            ? tr('safety.couldntRefreshShowingAreaFrom', { clockTime: clockTime(updatedAt) })
            : tr('safety.updatedRefresh', { clockTime: clockTime(updatedAt) })}</Text>
        </Pressable>

        {onMessage && (
          <Pressable accessibilityRole="button" style={styles.messageBtn} onPress={() => onMessage(share.sharingUserName)}>
            <MessageCircle size={16} color="#fff" />
            <Text style={styles.messageBtnText}>{tr('safety.message', { sharingUserName: share.sharingUserName })}</Text>
          </Pressable>
        )}

        <Text style={styles.privacyNote}>
          {tr('safety.onlyApproximateAreaSharedExactGpsNever')}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  loadingText: { ...t.small, color: color.mute, marginTop: space.md },
  errorText: { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn: { paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: color.deep, borderRadius: radius.pill },
  retryText: { ...t.small, color: color.onInk, fontWeight: '700' },
  root: { padding: space.lg },
  card: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, padding: space.xl, alignItems: 'center', gap: space.md,
  },
  iconRow: { marginBottom: space.sm },
  userName: { ...t.bodyStrong, color: color.ink, fontSize: 18 },
  label: { ...t.small, color: color.mute, fontSize: 13 },
  areaBox: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#EAF2F4', borderRadius: radius.pill,
    paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  areaText: { ...t.bodyStrong, color: color.deep, fontSize: 14 },
  countdownRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  countdown: { ...t.bodyStrong, color: color.deep, fontSize: 14, flexShrink: 1 },
  refreshRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.xs },
  refreshText: { ...t.small, color: color.deep, flexShrink: 1 },
  messageBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.deep, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  messageBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 14, flexShrink: 1 },
  privacyNote: { ...t.small, color: color.mute, fontSize: 11, textAlign: 'center', lineHeight: 16 },
});

/**
 * The time is over and the area is gone. Waits until the server must see the end too: only then can it name a newer
 * share. False when the view was left meanwhile, or when it was asked often enough and Retry is offered instead.
 */
async function waitOutEnd(request: AbortController, pending: React.RefObject<AbortController | null>,
  endQuestions: React.RefObject<number>, retire: (result: RecipientOutcome | null) => void): Promise<boolean> {
  if (++endQuestions.current > END_QUESTIONS) { retire(classifyRecipientResponse(null, null)); return false; }
  await pause(END_WAIT_MS, request.signal);
  return pending.current === request;
}
