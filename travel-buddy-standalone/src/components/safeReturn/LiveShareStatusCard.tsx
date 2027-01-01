/**
 * LiveShareStatusCard — user's own view (they are sharing)
 * Shows expiration countdown and "Stop sharing" button.
 * No exact GPS is shown (approximate area only).
 */
import React, { useState, useEffect, useRef } from 'react';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { webState } from '../../lib/spokenOnWeb.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { getSenderShares, stopLiveShare, type SenderPage } from '../../services/safeReturn.ts';

import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { seenByContactsCopy } from '../../lib/liveShareRecipient.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';

interface Props {
  shareId: string;
  sessionId: string;
  expiresAt: string | null;
  recipientName?: string | null;
  onStopped?: () => void;
  onRecheck?: () => void;
  ordinal?: number;
  startedAt?: string;
}

function useCountdown(expiresAt: string | null): string {
  const [display, setDisplay] = useState('');
  useEffect(() => {
    function tick() {
      if (!expiresAt) { setDisplay(''); return; }
      const ms = new Date(expiresAt).getTime() - Date.now();
      if (ms <= 0) { setDisplay('Expired'); return; }
      const m = Math.floor(ms / 60_000);
      const s = Math.floor((ms % 60_000) / 1000);
      setDisplay(`${m}m ${String(s).padStart(2, '0')}s`);
    }
    tick();
    if (!expiresAt) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return display;
}

export function LiveShareStatusCard(props: Props) {
  const scope = usePrivateSurfaceKey();
  return <ShareStatus key={JSON.stringify([scope,props.sessionId,props.shareId])} {...props} />;
}

// Mounted only for the focused timer. Keep pages independent so a lost stop
// on a later page can be reconciled without discarding earlier stop controls.
export function SessionShares({ sessionId, after, offset = 0 }: { sessionId: string; after?: string; offset?: number }) {
  const [page, setPage] = useState<SenderPage | null>(null);
  const [reading, setReading] = useState(true);
  const [more, setMore] = useState(false);
  const read = useRef<AbortController | null>(null);
  const stopped = useRef(new Set<string>());

  const refresh = React.useCallback(async () => {
    read.current?.abort();
    const request = new AbortController();
    read.current = request;
    setReading(true);
    const owner = captureMessagingOwnerRequest();
    const result = owner ? await getSenderShares(sessionId, {owner, signal:request.signal}, after) : null;
    if (request.signal.aborted) return;
    setPage(result && owner?.isCurrent() ? result : null);
    setReading(false);
  }, [sessionId, after]);
  React.useLayoutEffect(() => {
    void refresh();
    return () => read.current?.abort();
  }, [refresh]);

  const rows = page?.shares.filter(row => !stopped.current.has(row.id));
  return (
    <View>
      {!after && !!rows?.length && page?.seen && <Text style={styles.seen}>{seenByContactsCopy(page.seen, Date.now())}</Text>}
      {rows?.map((row, index) => (
        <ShareStatus key={row.id} sessionId={sessionId} shareId={row.id}
          recipientName={row.recipientName} expiresAt={row.expiresAt}
          startedAt={row.startedAt} ordinal={offset + index + 1}
          onRecheck={refresh} onStopped={() => {
            stopped.current.add(row.id);
            setPage(current => current && {...current, shares:current.shares.filter(s => s.id !== row.id)});
          }} />
      ))}
      {reading && <ActivityIndicator accessible accessibilityLabel="Checking location shares" color={brand.ink} />}
      {!reading && !page && (
        <View style={styles.unread}>
          <Text accessibilityRole="alert" style={styles.warn}>Could not check who can see your area. Sharing may still be active.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Retry shares" style={({ pressed }) => [styles.action, pressed && styles.pressed]} onPress={refresh}>
            <Text style={styles.actionText}>Retry shares</Text>
          </Pressable>
        </View>
      )}
      {page?.next && (more
        ? <SessionShares key={page.next} sessionId={sessionId} after={page.next} offset={offset + (rows?.length ?? 0)} />
        : <Pressable accessibilityRole="button" accessibilityLabel="More shares" style={({ pressed }) => [styles.action, pressed && styles.pressed]} onPress={() => setMore(true)}>
            <Text style={styles.actionText}>More shares</Text>
          </Pressable>
      )}
    </View>
  );
}

function ShareStatus({ shareId, sessionId, expiresAt, recipientName, onStopped, onRecheck, ordinal, startedAt }: Props) {
  const [stopping, setStopping] = useState(false);
  const countdown = useCountdown(expiresAt);

  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);
  React.useLayoutEffect(() => () => { revision.current++; }, []);

  function handleStop() {
    if (pending.current) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner) { setFailed(true); return; }
    const ticket = ++revision.current;
    const isCurrent = () => revision.current === ticket && owner.isCurrent();
    Alert.alert('Stop sharing?', 'This will end this location share.', [
      { text: 'Keep sharing', style: 'cancel' },
      {
        text: 'Stop sharing', style: 'destructive',
        onPress: async () => {
          if (!isCurrent() || pending.current) return;
          pending.current = true;
          setStopping(true);
          setFailed(false);
          const result = await stopLiveShare(sessionId, shareId, { owner, isCurrent });
          if (!isCurrent()) return;
          revision.current++;
          pending.current = false;
          setStopping(false);
          if (result.ok) onStopped?.();
          else { setFailed(true); onRecheck?.(); }
        },
      },
    ]);
  }

  return (
    <View style={styles.card}>
      <View style={styles.left}>
        <MapPin size={24} strokeWidth={2.3} color={brand.ink} />
        <View style={{flex:1}}>
          <Text style={styles.label}>{ordinal ? `Location share ${ordinal}` : 'Sharing approximate area'}</Text>
          {startedAt && <Text style={styles.sub}>Started {dayTime(startedAt)}</Text>}
          {recipientName ? (
            <Text style={styles.sub}>with {recipientName}</Text>
          ) : null}
          {failed && <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.warn}>Could not confirm the stop. This share may still be active. Try again.</Text>}
        </View>
      </View>
      <View style={styles.foot}>
        {countdown ? (
          <Text style={styles.countdown}>{countdown === 'Expired' ? 'Scheduled end reached' : `Stops in ${countdown}`}</Text>
        ) : null}
        {/* In words: a cross alone could as well close the card and leave the share running. */}
        <Pressable accessibilityRole="button" accessibilityLabel={ordinal ? `Stop sharing · ${ordinal}${recipientName ? ' · ' + recipientName : ''}` : 'Stop sharing'} accessibilityState={{busy:stopping,disabled:stopping}} {...webState({ busy: stopping })} style={({ pressed }) => [styles.action, styles.stop, pressed && styles.pressed]} hitSlop={4} onPress={handleStop} disabled={stopping}>
          {stopping ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={styles.actionText}>Stop sharing</Text>}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  action: { minHeight: 48, borderRadius: 24, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10, marginTop: 10, backgroundColor: brand.ink },
  actionText: { ...voice.button, color: brand.paper },
  unread: { gap: 2, borderRadius: corner.tile, padding: 18, backgroundColor: brand.tint },
  card: { gap: 14, borderRadius: corner.tile, padding: 18, marginVertical: 5, backgroundColor: brand.tint },
  left: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  stop: { flexGrow: 1, marginTop: 0 },
  label: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.ink },
  sub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: '#55555C' },
  warn: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  seen: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginBottom: 6 },
  countdown: { flexGrow: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, fontVariant: ['tabular-nums'] },
});
