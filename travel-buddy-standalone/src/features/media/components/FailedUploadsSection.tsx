/**
 * FailedUploadsSection — the owner's failed uploads, each with Retry, inside
 * the My World lens (testing-mode WP-17, flow MED-F25).
 *
 * OWNER-ONLY: the server lists the caller's own assets. HONEST STATES: while
 * loading, and when the owner has no failed uploads, it renders nothing (the
 * lens is not about failures); a failed read says it could not check, with
 * Retry — it never implies "no failures". When the server says a retry cannot
 * be queued now, the section says so and offers no button that would be
 * refused. A retried upload leaves the list only after the server queued it.
 */
import React, { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { OwnedApiContext } from '../../../services/ownedApiRequest.ts';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import { WorldAction, kit } from './worldKit.tsx';
import {
  fetchFailedUploads, retryFailedUpload, retryErrorCopy,
  type FailedUpload,
} from '../../../services/mediaUploadRetry.ts'; import { dayOnly } from '../../../lib/dateTime/dayTime.ts';

type Load =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; items: FailedUpload[]; retryAvailable: boolean };

function when(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dayOnly(d);
}

export function FailedUploadsSection() {
  const key = usePrivateSurfaceKey();
  return <OwnerUploads key={key} />;
}

function OwnerUploads() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const [queued, setQueued] = useState(0);
  const active = useRef<OwnedApiContext | null>(null);
  const pending = useRef(false);
  const reload = useCallback(async () => {
    const context = active.current;
    if (!context?.isCurrent?.() || pending.current) return;
    pending.current = true;
    setLoad({ state: 'loading' });
    const r = await fetchFailedUploads(context);
    if (!context.isCurrent()) return;
    pending.current = false;
    setLoad(r.ok ? { state: 'ready', items: r.data.items, retryAvailable: r.data.retryAvailable } : { state: 'error' });
  }, []);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    if (!owner) return () => {};
    const controller = new AbortController();
    const context = { owner, signal: controller.signal, isCurrent: () => owner.isCurrent() && !controller.signal.aborted };
    active.current = context;
    void reload();
    return () => {
      controller.abort();
      active.current = null;
      pending.current = false;
      setBusy(null);
      setQueued(0);
      setNotice(null);
      setLoad({ state: 'loading' });
    };
  }, [reload]));

  const retry = async (item: FailedUpload) => {
    const context = active.current;
    if (!context?.isCurrent?.() || pending.current || load.state !== 'ready' || !load.retryAvailable) return;
    pending.current = true;
    setBusy(item.id);
    setNotice(null);
    const r = await retryFailedUpload(item.id, context);
    if (!context.isCurrent()) return;
    pending.current = false;
    setBusy(null);
    if (!r.ok) { setNotice({ id: item.id, text: retryErrorCopy(r.error) }); return; }
    setQueued((n) => n + 1);
    setLoad((prev) => (prev.state === 'ready' ? { ...prev, items: prev.items.filter((i) => i.id !== item.id) } : prev));
  };

  if (!active.current?.isCurrent?.() || load.state === 'loading') return null;
  if (load.state === 'error') {
    return (
      <View style={styles.section} testID="failed-uploads-error">
        <Text style={styles.body}>Couldn&apos;t check for failed uploads right now.</Text>
        <WorldAction title="Try again" style={styles.action} onPress={() => void reload()} accessibilityLabel="Check failed uploads again" />
      </View>
    );
  }
  if (load.items.length === 0) {
    return queued > 0 ? (
      <View style={styles.section} testID="failed-uploads-queued">
        <Text style={styles.body}>Queued for processing again. It will appear in your world when it is ready.</Text>
      </View>
    ) : null;
  }
  return (
    <View style={styles.section} testID="failed-uploads">
      <Text style={styles.title} accessibilityRole="header">{load.items.length === 1 ? '1 upload failed' : `${load.items.length} uploads failed`}</Text>
      <Text style={styles.body}>
        {load.retryAvailable
          ? 'Processing did not finish for these. Retry to process them again.'
          : 'Processing did not finish for these. Retrying is not available right now. They are kept, not lost.'}
      </Text>
      {load.items.map((item) => (
        <View key={item.id} style={styles.row} testID={`failed-upload-${item.id}`}>
          <Text style={styles.rowText}>{item.mediaType === 'video' ? 'Video' : 'Photo'}{when(item.createdAt) ? ` · ${when(item.createdAt)}` : ''}</Text>
          {load.retryAvailable ? (
            busy === item.id ? <ActivityIndicator accessible color={color.onInk} accessibilityLabel="Requesting upload retry" accessibilityState={{ busy: true }} /> : (
              <WorldAction title="Retry" disabled={busy !== null} accessibilityState={{ disabled: busy !== null }} onPress={() => void retry(item)} accessibilityLabel="Retry this upload" testID={`failed-upload-retry-${item.id}`} />
            )
          ) : null}
          {notice?.id === item.id ? <Text accessibilityRole="alert" style={styles.notice} testID={`failed-upload-notice-${item.id}`}>{notice.text}</Text> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { ...kit.inset, gap: 8 },
  title: { ...kit.partTitle },
  body: { ...kit.line },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 14, rowGap: 6, marginTop: 6 },
  rowText: { color: color.onInk, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, flex: 1 },
  action: { alignSelf: 'flex-start', marginTop: 4 },
  notice: { color: color.warn, fontSize: 15, lineHeight: 20, fontWeight: '600', width: '100%' },
});

export default FailedUploadsSection;
