/**
 * LiveShareRecipientView — trusted contact's view (TRUST-F10), mounted by app/safe-return/[shareId].tsx.
 * Shows approximate area and expiration countdown; refreshes every minute while active.
 * Exact GPS is never shown here. A failed read is "try again", never "ended" (lib/liveShareRecipient.ts).
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, ScrollView, useWindowDimensions,
} from 'react-native';
import { MapPin, MapPinOff, MessageCircle, RefreshCw } from 'lucide-react-native';
import { areaAgeCopy, classifyRecipientResponse, type RecipientOutcome } from '../../lib/liveShareRecipient.ts'; import { moment, pause, timeGrant, timeLeftMs, type TimeGrant } from '../../lib/liveShareTime.ts';
import { fetchOwnedApi, type OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { brand, corner, displayText, fitDisplay, voice } from '../../theme/brand.ts'; import { SafetyButton, safety } from './safetyKit.tsx'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webName, webState } from '../../lib/spokenOnWeb.ts';

interface Props {
  shareId: string;
  onMessage?: (userName: string) => void; /** Opens the share that replaced this one. */ onOpenShare?: (shareId: string) => void;
}

function formatCountdown(secs: number): string {
  if (secs <= 0) return 'Expired';
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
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
    if (s.status === 'active' && s.expiresAt === null && (s.secondsRemaining ?? null) === null) return ended(); // Every share has an end time. One without it, from an older server, is over.
    if (s.status !== 'active' || !timed) return classifyRecipientResponse(null, null);
    return outcome;
  } catch (error) {
    const temporary = error instanceof Error &&
      /^(offline|network request failed|failed to fetch|request timed out\. try again\.)$/i.test(error.message);
    return {...classifyRecipientResponse(null, null), temporary};
  }
}

function ended(): RecipientOutcome {
  return {kind:'ended', message:'The location is no longer available.'};
}

const REFRESH_MS = 60_000; const END_WAIT_MS = 2_000, END_QUESTIONS = 3; // our countdown ends a little before the server's, which must see the end as well

function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
      retire({kind:'error', message:'Please sign in again to view this live share.'});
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

  const active = outcome?.kind === 'ok'; const { width, fontScale } = useWindowDimensions();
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
        <ActivityIndicator size="large" color={brand.ink} />
        <Text style={[safety.strong, { textAlign: 'center' }]}>Loading share details…</Text>
      </View>
    );
  }

  if (outcome.kind !== 'ok') {
    return (
      <View style={styles.center} testID={`live-share-${outcome.kind}`}>
        <MapPinOff size={44} strokeWidth={2.1} color={brand.ink} />
        <Text style={styles.answer} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {outcome.kind === 'ended' ? `This live share has ended. ${outcome.message}` : outcome.message}
        </Text>
        {outcome.kind === 'error' && <SafetyButton tone="ink" icon={RefreshCw} label="Retry" onPress={() => load(false)} />}
        {outcome.kind === 'ended' && outcome.newerShareId && onOpenShare && <SafetyButton tone="ink" icon={MapPin} label="Open the current share" onPress={() => onOpenShare(outcome.newerShareId!)} />}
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
  const areaSize = fitDisplay([share.approximateArea.split(/[\s,]+/).reduce((long, word) => word.length > long.length ? word : long, '')], (Math.min(width, 720) - 84) / Math.max(1, fontScale), 60, 28);
  return (
    <ScrollView contentContainerStyle={styles.root} testID="live-share-view">
      {/* Who, where and how old that is, and for how long: the three things a trusted person needs, in that order. */}
      <View style={styles.card}>
        <View style={styles.who}>
          <Text style={styles.userName}>{share.sharingUserName}</Text>
          <Text style={styles.label}>is sharing their approximate location</Text>
        </View>
        <View style={styles.where}>
          <MapPin size={34} strokeWidth={2.3} color={brand.accent} />
          <Text style={[displayText(areaSize), safety.onInk]}>{share.approximateArea}</Text>
          {age && <Text style={styles.age} testID="live-share-area-age">{age}</Text>}
        </View>
        <Text style={styles.countdown}>{secs !== null && `Ends in ${formatCountdown(secs)}`}</Text>
      </View>

      <Pressable style={({ pressed }) => [styles.refresh, refreshFailed && styles.refreshFailed, pressed && safety.pressed]} onPress={() => { void load(true); }}
        disabled={refreshing} accessibilityRole="button" accessibilityLabel={refreshFailed ? `Refresh. Showing the area from ${clockTime(updatedAt)}` : 'Refresh'} accessibilityValue={spokenValue(!refreshFailed && `Updated ${clockTime(updatedAt)}`)}
        accessibilityState={{disabled:refreshing, busy:refreshing}} {...webState({ busy: refreshing })} {...webName('Refresh', !refreshFailed && `Updated ${clockTime(updatedAt)}`)}>
        {refreshing ? <ActivityIndicator size="small" color={brand.ink} /> : <RefreshCw size={22} strokeWidth={2.4} color={brand.ink} />}
        <Text style={styles.refreshText}>{refreshFailed
          ? `Couldn't refresh · showing the area from ${clockTime(updatedAt)}`
          : `Updated ${clockTime(updatedAt)} · Refresh`}</Text>
      </Pressable>

      {onMessage && (
        <SafetyButton tone="ink" icon={MessageCircle} label={`Message ${share.sharingUserName}`} onPress={() => onMessage(share.sharingUserName)} />
      )}

      <Text style={safety.body}>
        Only approximate area is shared. Exact GPS is never visible.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { ...StyleSheet.flatten(safety.column), flex: 1, justifyContent: 'center', padding: 24, gap: 20 },
  answer: { ...voice.section, color: brand.ink },
  root: { ...StyleSheet.flatten(safety.column), paddingHorizontal: 20, paddingTop: 4, paddingBottom: 32, gap: 14 },
  card: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 22, gap: 26 },
  who: { gap: 2 },
  userName: { ...voice.section, color: brand.paper },
  label: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.onInk },
  where: { gap: 10 },
  age: { fontSize: 18, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  countdown: { ...voice.section, color: brand.accent, fontVariant: ['tabular-nums'] },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 62, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 16, backgroundColor: brand.soft },
  refreshFailed: { backgroundColor: brand.orange },
  refreshText: { ...StyleSheet.flatten(safety.strong), flex: 1 },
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
