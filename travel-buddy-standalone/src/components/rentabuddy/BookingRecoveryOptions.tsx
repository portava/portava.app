import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import {
  bookingErrorCopy,
  getRecoveryOptions,
  type BuddyBooking,
  type RecoveryOptions,
} from '../../services/rentABuddy.ts';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { OfferRow, PAD, Words } from './BookingKit.tsx';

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
            ? 'We could not check who is available right now. Please try again in a moment.'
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
        setError('We could not check the details of this booking. Please try again.');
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
      if (mounted.current) setError('The offers could not be loaded. Please try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <View style={styles.panel}>
      <SettingsButton
        label={busy
          ? 'Checking availability…'
          : active
            ? 'Compare replacement Buddies'
            : 'Review available offers'}
        busy={busy}
        disabled={busy}
        onPress={lookup}
      />
      {!!error && <Words as="strong" accessibilityRole="alert">{error}</Words>}
      {result && active && (
        <Words>
          Your current Buddy is still confirmed. The {booking.durationH} {booking.durationH === 1 ? 'hour' : 'hours'} you booked{' '}
          {booking.durationH === 1 ? 'ends' : 'end'} {finishLabel}.
        </Words>
      )}
      {result && !result.options.length && <Words>{active ? 'No other Buddy fits this booking right now.' : booking.status === 'requested' ? 'No other Buddy fits this booking right now. Your request stays as it is.' : 'No Buddy fits this booking right now.'}</Words>}
      {result?.options.map((option) => {
        const total = 'USD ' + (option.totalMinor / 100).toFixed(2);
        const difference = option.totalMinor - (booking.totalMinor ?? Math.round(booking.totalUsd * 100));
        const comparison =
          difference === 0
            ? 'same price'
            : 'USD ' + (Math.abs(difference) / 100).toFixed(2) + (difference > 0 ? ' more' : ' less');
        const label = option.name + ' · ' + total + ' · ' + comparison;
        if (active) return <Words as="strong" key={option.buddyId}>{label}</Words>;
        return (
          <OfferRow
            key={option.buddyId}
            label={`${label} · Review offer`}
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
          />
        );
      })}
    </View>
  );
}
const styles = { panel: { paddingHorizontal: PAD, marginTop: 28, gap: 12 } } as const;
