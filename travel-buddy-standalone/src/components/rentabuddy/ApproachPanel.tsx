import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Button, Linking, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Location from 'expo-location';
import { approachAction, type ApproachGrant, type BuddyBooking } from '../../services/rentABuddy.ts';
import { space, type as typography } from '../../theme/tokens.ts'; import { isTemporaryFailure } from '../../lib/refreshFailure.ts';

export function ApproachPanel({ booking }: { booking: BuddyBooking }) {
  const [grant, setGrant] = useState<ApproachGrant | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now),
    [streaming, setStreaming] = useState(false);
  const watch = useRef<Location.LocationSubscription | null>(null),
    seq = useRef(0), answered = useRef(0), grantEnds = useRef(0), // the newest read that counted; when the grant on screen ends
    alive = useRef(true),
    sending = useRef(false);
  const activeGrant = useRef<string | undefined>(undefined);
  const suppressed = useRef<string | undefined>(undefined);
  const [stopPending, setStopPending] = useState<string | null>(null);
  const acceptView = useCallback((next: ApproachGrant) => {
    if (next.grant && suppressed.current === next.grant) {
      activeGrant.current = undefined;
      setGrant({ state: 'stopped' });
      return;
    }
    activeGrant.current = next.grant; grantEnds.current = Date.parse(next.expiresAt ?? '');
    setGrant(next);
    if (!['current', 'stale', 'awaiting_position'].includes(next.state)) {
      watch.current?.remove();
      watch.current = null;
      setStreaming(false);
    }
  }, []);
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    const r = await approachAction(booking.id, 'read');
    if (!alive.current || n <= answered.current) return; answered.current = n; // a slow answer still counts, unless a newer one came
    if (r.ok) {
      acceptView(r.data);
      setError('');
    } else if (isTemporaryFailure(r) && activeGrant.current && grantEnds.current > Date.now()) setError('Could not refresh the approach. Trying again.'); // the grant still runs, and a position leaves the screen when it goes stale
    else {
      acceptView({ state: 'off' });
      setError('Approach sharing is unavailable. Use the agreed meeting point.');
    }
  }, [booking.id, acceptView]);
  useFocusEffect(
    useCallback(() => {
      alive.current = true;
      setGrant(null);
      setBusy(false);
      setStreaming(false);
      void refresh();
      const timer = setInterval(() => {
        setNow(Date.now());
        if (AppState.currentState === 'active') void refresh();
      }, 3000);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          void refresh();
          return;
        }
        answered.current = ++seq.current;
        activeGrant.current = undefined;
        watch.current?.remove();
        watch.current = null;
        setStreaming(false);
        setGrant(null);
      });
      return () => {
        alive.current = false;
        activeGrant.current = undefined;
        answered.current = ++seq.current;
        watch.current?.remove();
        watch.current = null;
        clearInterval(timer);
        sub.remove();
      };
    }, [refresh]),
  );
  useEffect(() => {
    if (!grant?.validUntil || grant.state !== 'current') return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, Date.parse(grant.validUntil) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [grant?.validUntil, grant?.state]);
  async function change(action: 'offer' | 'accept' | 'stop') {
    if (busy) return;
    const grantId = action === 'stop' ? (stopPending ?? grant?.grant) : grant?.grant;
    if (action === 'stop' && grantId) {
      suppressed.current = grantId;
      activeGrant.current = undefined;
      watch.current?.remove();
      watch.current = null;
      setStreaming(false);
      setGrant({ state: 'stopped' });
      setStopPending(grantId);
    }
    setBusy(true);
    answered.current = ++seq.current;
    const until = Math.min(Date.now() + 300000, Date.parse(booking.startsAt!) + booking.durationH * 3600000);
    const r = await approachAction(booking.id, action, {
      grant: grantId ?? null,
      ...(action === 'offer'
        ? {
            viewer: booking.travelerId,
            purpose: 'meetup',
            expiresAt: new Date(until).toISOString(),
            staleSeconds: 30,
          }
        : {}),
    });
    if (alive.current && AppState.currentState === 'active') {
      if (r.ok) {
        acceptView(r.data);
        if (action === 'stop') setStopPending(null);
      } else setError('The assignment or device changed. Refresh the booking.');
      setBusy(false);
    }
  }
  async function stream() {
    if (busy || !grant?.grant) return;
    const expected = grant.grant;
    setBusy(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted')
        throw new Error('Location permission was declined. Use the agreed meeting point.');
      const subscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.Balanced, timeInterval: 5000, distanceInterval: 2 },
        async (fix) => {
          if (
            !alive.current ||
            AppState.currentState !== 'active' ||
            activeGrant.current !== expected ||
            sending.current ||
            fix.coords.accuracy == null
          )
            return;
          sending.current = true;
          try {
            const r = await approachAction(booking.id, 'publish', {
              grant: expected,
              latitude: fix.coords.latitude,
              longitude: fix.coords.longitude,
              accuracy: fix.coords.accuracy,
              measuredAt: new Date(fix.timestamp).toISOString(),
            });
            if (alive.current && activeGrant.current === expected) {
              if (r.ok) acceptView(r.data);
              else if (isTemporaryFailure(r)) setError('Your position could not be sent. Trying again.'); // the next fix is sent, or refused
              else {
                watch.current?.remove();
                watch.current = null;
                setStreaming(false);
                setError('Position unavailable. Refresh the grant.');
              }
            }
          } finally {
            sending.current = false;
          }
        },
      );
      if (!alive.current || AppState.currentState !== 'active' || activeGrant.current !== expected) {
        subscription.remove();
        return;
      }
      watch.current = subscription;
      setStreaming(true);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Position unavailable.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const visible =
    grant?.state === 'current' &&
    grant.validUntil &&
    Date.parse(grant.validUntil) > now &&
    grant.latitude != null &&
    grant.longitude != null;
  const receiver = booking.viewerIsTraveler === true;
  return (
    <View style={{ paddingHorizontal: space.lg, gap: space.xs }}>
      <Text style={typography.bodyStrong}>Meetup approach</Text>
      <Text>Meeting point · {booking.meetingPlace ?? booking.city}</Text>
      {!receiver && (
        <Text>
          Viewer · traveler {booking.travelerId}. Share for this meetup for up to five minutes. Positions
          expire after 30 seconds.
        </Text>
      )}
      {error !== '' && <Text>{error}</Text>}
      {!receiver && (!grant?.grant || grant.state === 'new_device') && (
        <Button title="Offer location sharing" disabled={busy} onPress={() => void change('offer')} />
      )}
      {receiver && grant?.state === 'offered' && (
        <Button
          title="View this Buddy’s approach on this device"
          disabled={busy}
          onPress={() => void change('accept')}
        />
      )}
      {grant?.state === 'offered' && !receiver && <Text>Waiting for the traveler to accept.</Text>}
      {grant?.state === 'new_device' && <Text>Request a fresh grant for this device.</Text>}
      {!receiver &&
        grant &&
        ['current', 'stale', 'awaiting_position'].includes(grant.state) &&
        !streaming && (
          <Button title="Share while this screen is open" disabled={busy} onPress={() => void stream()} />
        )}
      {visible && (
        <>
          <Text>
            Last updated {new Date(grant!.measuredAt!).toLocaleTimeString()} · accuracy{' '}
            {Math.round(grant!.accuracy!)} m
          </Text>
          <Button
            title="Open current position in Maps"
            onPress={() =>
              void Linking.openURL(`https://maps.apple.com/?ll=${grant!.latitude},${grant!.longitude}`)
            }
          />
        </>
      )}
      {!visible && grant?.measuredAt && (
        <Text>Last update {new Date(grant.measuredAt).toLocaleTimeString()}. Use the meeting point.</Text>
      )}
      {stopPending && (
        <Button title="Retry stopping the grant" disabled={busy} onPress={() => void change('stop')} />
      )}
      {grant?.grant && (
        <Button
          title="Stop approach sharing"
          disabled={busy}
          onPress={() => {
            watch.current?.remove();
            watch.current = null;
            setStreaming(false);
            void change('stop');
          }}
        />
      )}
    </View>
  );
}
