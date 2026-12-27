/**
 * LiveShareStatusCard — user's own view (they are sharing)
 * Shows expiration countdown and "Stop sharing" button.
 * No exact GPS is shown (approximate area only).
 */
import React, { useState, useEffect, useRef } from 'react';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { MapPin, X } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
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
      {reading && <ActivityIndicator accessible accessibilityLabel="Checking location shares" color={color.deep} />}
      {!reading && !page && (
        <View>
          <Text accessibilityRole="alert" style={styles.sub}>Could not check who can see your area. Sharing may still be active.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Retry shares" style={styles.action} onPress={refresh}>
            <Text style={styles.label}>Retry shares</Text>
          </Pressable>
        </View>
      )}
      {page?.next && (more
        ? <SessionShares key={page.next} sessionId={sessionId} after={page.next} offset={offset + (rows?.length ?? 0)} />
        : <Pressable accessibilityRole="button" accessibilityLabel="More shares" style={styles.action} onPress={() => setMore(true)}>
            <Text style={styles.label}>More shares</Text>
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
        <MapPin size={16} color={color.deep} />
        <View style={{flex:1}}>
          <Text style={styles.label}>{ordinal ? `Location share ${ordinal}` : 'Sharing approximate area'}</Text>
          {startedAt && <Text style={styles.sub}>Started {dayTime(startedAt)}</Text>}
          {recipientName ? (
            <Text style={styles.sub}>with {recipientName}</Text>
          ) : null}
          {failed && <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.sub}>Could not confirm the stop. This share may still be active. Try again.</Text>}
          {countdown ? (
            <Text style={styles.countdown}>{countdown === 'Expired' ? 'Scheduled end reached' : `Stops in ${countdown}`}</Text>
          ) : null}
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={ordinal ? `Stop sharing · ${ordinal}${recipientName ? ' · ' + recipientName : ''}` : 'Stop sharing'} accessibilityState={{busy:stopping,disabled:stopping}} style={styles.stopBtn} onPress={handleStop} disabled={stopping}>
        {stopping ? <ActivityIndicator size="small" color={color.signal} /> : <X size={16} color={color.signal} />}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  action: { minHeight:44, justifyContent:'center', alignItems:'center' },
  card: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#EAF2F4', borderRadius: radius.md,
    borderWidth: 1, borderColor: color.deep + '40',
    padding: space.md, marginVertical: space.sm,
  },
  left: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  label: { ...t.bodyStrong, color: color.deep, fontSize: 13 },
  sub: { ...t.small, color: color.mute, fontSize: 11 },
  seen: { ...t.small, color: color.ink, marginTop: space.sm },
  countdown: { ...t.small, color: color.deep, fontSize: 11, fontWeight: '600' },
  stopBtn: {
    minWidth:44, minHeight:44, alignItems:'center', justifyContent:'center',
    padding: space.sm, backgroundColor: '#FFF0EE',
    borderRadius: radius.md, borderWidth: 1, borderColor: color.signal + '40',
  },
});
