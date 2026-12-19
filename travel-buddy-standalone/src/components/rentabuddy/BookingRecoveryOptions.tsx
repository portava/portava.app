import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import {
  bookingErrorCopy,
  getRecoveryOptions,
  type BuddyBooking,
  type RecoveryOptions,
} from '../../services/rentABuddy.ts';
import { color, space, type as typography } from '../../theme/tokens.ts';

export function BookingRecoveryOptions({
  booking,
  reload,
}: {
  booking: BuddyBooking;
  reload: () => Promise<unknown>;
}) {
  const [result, setResult] = useState<RecoveryOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const active = booking.status === 'scheduled' || booking.status === 'confirmed';
  const start = Date.parse(booking.startsAt ?? '');
  if (
    !booking.viewerIsTraveler ||
    !booking.quoteVersion ||
    !(start > Date.now()) ||
    (!active && !['requested', 'declined', 'expired', 'cancelled_by_buddy'].includes(booking.status))
  )
    return null;

  const finish = new Date(start + booking.durationH * 3_600_000);
  const finishLabel = finish.toLocaleString(undefined, {
    timeZone: booking.timeZone || 'UTC',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });

  async function lookup() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const response = await getRecoveryOptions(booking.id);
      if (!mounted.current) return;
      if (!response.ok) {
        setError(
          response.error === 'inventory_refresh_required'
            ? 'Current availability is unavailable. Check again for updated offers.'
            : bookingErrorCopy(response.error),
        );
        return;
      }
      const next = response.data;
      if (next.currentOfferId !== booking.id) {
        router.replace({
          pathname: '/(rent-a-buddy)/booking/[id]' as any,
          params: { id: next.currentOfferId },
        });
        return;
      }
      if (
        !next.termsDigest ||
        !next.mode ||
        next.generation === undefined ||
        next.quoteVersion === undefined
      ) {
        setError('The current offer details could not be verified. Try again.');
        return;
      }
      if (
        next.quoteVersion !== booking.quoteVersion ||
        next.generation !== booking.generation ||
        next.mode !== (active ? 'preview' : 'review')
      ) {
        await reload();
        return;
      }
      setResult(next);
    } catch {
      if (mounted.current) setError('Available offers could not be loaded. Try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View style={styles.panel}>
      <Pressable accessibilityRole="button" disabled={busy} onPress={lookup} style={styles.button}>
        <Text style={styles.label}>
          {busy
            ? 'Checking availability…'
            : active
              ? 'Compare replacement Buddies'
              : 'Review available offers'}
        </Text>
      </Pressable>
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {result && active && (
        <Text>
          Your current Buddy is still confirmed. The full {booking.durationH}-hour service window ends{' '}
          {finishLabel}.
        </Text>
      )}
      {result && !result.options.length && <Text>No eligible offers are available for these terms.</Text>}
      {result?.options.map((option) => {
        const total = 'USD ' + (option.totalMinor / 100).toFixed(2);
        const difference = option.totalMinor - (booking.totalMinor ?? Math.round(booking.totalUsd * 100));
        const comparison =
          difference === 0
            ? 'same price'
            : 'USD ' + (Math.abs(difference) / 100).toFixed(2) + (difference > 0 ? ' more' : ' less');
        const label = option.name + ' · ' + total + ' · ' + comparison;
        if (active) return <Text key={option.buddyId}>{label}</Text>;
        return (
          <Pressable
            key={option.buddyId}
            accessibilityRole="button"
            style={styles.button}
            onPress={() =>
              router.push({
                pathname: '/(rent-a-buddy)/checkout' as any,
                params: {
                  buddyId: option.buddyId,
                  replacesId: booking.id,
                  exactDigest: result.termsDigest,
                  expectedQuote: String(result.quoteVersion),
                  expectedGeneration: String(result.generation),
                },
              })
            }
          >
            <Text style={styles.label}>{label} · Review offer</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
const styles = StyleSheet.create({
  panel: { paddingHorizontal: space.lg, gap: space.sm },
  button: { paddingVertical: space.sm },
  label: { ...typography.bodyStrong, color: color.deep },
});
