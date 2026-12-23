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
import { areaAgeCopy, classifyRecipientResponse, type RecipientOutcome } from '../../lib/liveShareRecipient.ts';
import { fetchOwnedApi, type OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';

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
      ...outcome, temporary: res.status === 503 && data?.error === 'degraded_unavailable' && data.shareEnded !== true,
    };
    const s = outcome.share;
    if (s.shareId !== shareId || typeof s.sharingUserName !== 'string' ||
        typeof s.approximateArea !== 'string') return classifyRecipientResponse(null, null);
    if (s.status === 'stopped' || s.status === 'expired') return ended();
    const timed = typeof s.expiresAt === 'string' && Number.isFinite(Date.parse(s.expiresAt)) &&
      s.secondsRemaining !== null && Number.isSafeInteger(s.secondsRemaining) && s.secondsRemaining >= 0;
    const unlimited = s.expiresAt === null && s.secondsRemaining === null;
    if (s.status !== 'active' || (!timed && !unlimited)) return classifyRecipientResponse(null, null);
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

const REFRESH_MS = 60_000;

function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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
  const deadline = useRef<number | null>(null);

  const retire = useCallback((result: RecipientOutcome | null) => {
    pending.current?.abort();
    pending.current = null;
    deadline.current = null;
    setRefreshing(false);
    setRefreshFailed(false);
    setSecs(null);
    setOutcome(result);
  }, []);

  const load = useCallback(async (silent: boolean, last = false): Promise<void> => { // last: the time is over, only a newer share may still be named
    if (!open.current || pending.current) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner) {
      retire({kind:'error', message:'Please sign in again to view this live share.'});
      return;
    }
    const request = new AbortController();
    pending.current = request;
    if (silent) setRefreshing(true);
    else setOutcome(null);
    const started = Date.now();
    const result = await fetchRecipientView(shareId, {owner, signal:request.signal});
    if (pending.current !== request || !open.current) return;
    pending.current = null;
    if (!owner.isCurrent()) { retire(null); return; }
    // TM-SR-03 permits a labelled last area during a temporary outage.
    // A refusal, a different viewer or an expired grant discards it.
    if (silent && result.kind === 'error' && result.temporary &&
        (deadline.current === null || Date.now() < deadline.current)) {
      setRefreshing(false);
      setRefreshFailed(true);
      return;
    }
    if (result.kind !== 'ok') { retire(result); return; } if (last) { retire(ended()); return; }
    setRefreshFailed(false);
    const now = Date.now();
    const { expiresAt, secondsRemaining } = result.share;
    // A delayed refresh cannot extend the time granted to the previous view.
    if (deadline.current !== null && deadline.current <= now) { retire(null); return load(false, true); }
    deadline.current = expiresAt === null || secondsRemaining === null ? null
      : Math.min(Date.parse(expiresAt), started + secondsRemaining * 1000);
    if (deadline.current !== null && deadline.current <= now) { retire(null); return load(false, true); }
    setSecs(deadline.current === null ? null : Math.ceil((deadline.current - now) / 1000));
    setRefreshing(false);
    setOutcome(result);
    setUpdatedAt(now);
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
    if (!active || deadline.current === null) return;
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      if (deadline.current === null) return;
      const left = deadline.current - Date.now();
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
        <Text style={styles.loadingText}>Loading share details…</Text>
      </View>
    );
  }

  if (outcome.kind !== 'ok') {
    return (
      <View style={styles.center} testID={`live-share-${outcome.kind}`}>
        <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {outcome.kind === 'ended' ? `This live share has ended. ${outcome.message}` : outcome.message}
        </Text>
        {outcome.kind === 'error' && (
          <Pressable style={styles.retryBtn} onPress={() => load(false)} accessibilityRole="button" accessibilityLabel="Retry">
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        )}{outcome.kind === 'ended' && outcome.newerShareId && onOpenShare && <Pressable style={styles.retryBtn} onPress={() => onOpenShare(outcome.newerShareId!)} accessibilityRole="button" accessibilityLabel="Open the current share"><Text style={styles.retryText}>Open the current share</Text></Pressable>}
      </View>
    );
  }

  const share = outcome.share;
  const age = areaAgeCopy(share, Date.now());
  return (
    <ScrollView contentContainerStyle={styles.root} testID="live-share-view">
      <View style={styles.card}>
        <View style={styles.iconRow}>
          <MapPin size={28} color={color.deep} />
        </View>

        <Text style={styles.userName}>{share.sharingUserName}</Text>
        <Text style={styles.label}>is sharing their approximate location</Text>

        <View style={styles.areaBox}>
          <MapPin size={14} color={color.mute} />
          <Text style={styles.areaText}>{share.approximateArea}</Text>
        </View>
        {age && <Text style={styles.label} testID="live-share-area-age">{age}</Text>}

        <View style={styles.countdownRow}>
          <Clock size={14} color={color.deep} />
          <Text style={styles.countdown}>{secs === null ? 'Sharing until they stop' : `Ends in ${formatCountdown(secs)}`}</Text>
        </View>

        <Pressable style={styles.refreshRow} onPress={() => { void load(true); }}
          disabled={refreshing} accessibilityRole="button" accessibilityLabel={refreshFailed ? `Refresh. Showing the area from ${clockTime(updatedAt)}` : 'Refresh'}
          accessibilityState={{disabled:refreshing, busy:refreshing}}>
          {refreshing ? <ActivityIndicator size="small" color={color.deep} /> : <RefreshCw size={13} color={color.deep} />}
          <Text style={styles.refreshText}>{refreshFailed
            ? `Couldn't refresh · showing the area from ${clockTime(updatedAt)}`
            : `Updated ${clockTime(updatedAt)} · Refresh`}</Text>
        </Pressable>

        {onMessage && (
          <Pressable accessibilityRole="button" style={styles.messageBtn} onPress={() => onMessage(share.sharingUserName)}>
            <MessageCircle size={16} color="#fff" />
            <Text style={styles.messageBtnText}>Message {share.sharingUserName}</Text>
          </Pressable>
        )}

        <Text style={styles.privacyNote}>
          Only approximate area is shared. Exact GPS is never visible.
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
  countdown: { ...t.bodyStrong, color: color.deep, fontSize: 14 },
  refreshRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.xs },
  refreshText: { ...t.small, color: color.deep },
  messageBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.deep, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  messageBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 14 },
  privacyNote: { ...t.small, color: color.mute, fontSize: 11, textAlign: 'center', lineHeight: 16 },
});
