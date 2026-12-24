import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Button, Linking, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Location from 'expo-location';
import { approachAction, type ApproachGrant, type BuddyBooking } from '../../services/rentABuddy.ts';
import { space, type as typography } from '../../theme/tokens.ts'; import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { elapsedMs, moment, surelyElapsedMs, timeLeftMs, type Moment, type TimeGrant } from '../../lib/liveShareTime.ts';
import { useAccountKey } from '../../hooks/useAccountKey.ts'; import { meetingPlaceText } from '../../lib/rentBuddyPublicZones.ts'; import { appLocale, formatTime, formatDistance, tr } from '../../i18n/index.ts';

const UNAVAILABLE = tr('buddyBooking.approachSharingUnavailableUseAgreed'), DECLINED = tr('buddyBooking.locationPermissionDeclinedUseAgreed');

/** The longest that this app offers a grant for. */
const LONGEST_GRANT_MS = 300_000;

/**
 * The longest that the grant can still run, counted from its answer. An older server does not say how many seconds are
 * left. Portava accepts no position from the future, so by its clock it is at least `measuredAt`, whatever this phone's
 * clock says. Without a position nothing tells its time (`sure` is false): then the longest grant, or what this phone's
 * clock says if that is longer, and a minute more.
 */
function mostLeft({ expiresAt, measuredAt, secondsRemaining }: ApproachGrant): { ms: number; sure: boolean } {
  if (typeof secondsRemaining === 'number') return { ms: secondsRemaining * 1000, sure: true };
  const end = Date.parse(expiresAt ?? ''), measured = Date.parse(measuredAt ?? '');
  if (Number.isFinite(end) && Number.isFinite(measured)) return { ms: end - measured, sure: true };
  return { ms: Math.max(LONGEST_GRANT_MS, Number.isFinite(end) ? end - Date.now() : 0) + 60_000, sure: false };
}

/** Mounted anew for another account and after signing out, so that no position stays. */
export function ApproachPanel(props: { booking: BuddyBooking }) {
  return <Approach key={useAccountKey() ?? 'none'} {...props} />;
}

function Approach({ booking }: { booking: BuddyBooking }) {
  const [grant, setGrant] = useState<ApproachGrant | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [stopping, setStopping] = useState(false); // apart from `busy`: Stop never waits for another action
  const [now, setNow] = useState(Date.now),
    [streaming, setStreaming] = useState(false);
  const watch = useRef<Location.LocationSubscription | null>(null),
    seq = useRef(0), answered = useRef(0), // the newest read that counted
    alive = useRef(true),
    sending = useRef(false);
  const activeGrant = useRef<string | undefined>(undefined);
  const suppressed = useRef<string | undefined>(undefined);
  const lasts = useRef<(TimeGrant & { grant: string; sure: boolean }) | null>(null); // the newest grant, and after how long it is over
  const [stopPending, setStopPending] = useState<{ grant: string; refused?: boolean } | null>(null); // until the server has confirmed it, or shows that this grant is gone, or its own end has passed
  const [seen, setSeen] = useState<{ measuredAt?: string; asked: Moment } | null>(null); // when the position on screen was first asked for
  const acceptView = useCallback((next: ApproachGrant, asked: Moment) => {
    if (next.grant) {
      const old = lasts.current, left = mostLeft(next);
      if (old?.grant !== next.grant || (left.sure && (!old.sure || left.ms < old.ms - surelyElapsedMs(old.asked)))) lasts.current = { grant: next.grant, asked: moment(), ...left };
    }
    if (next.grant && suppressed.current === next.grant) {
      activeGrant.current = undefined;
      setGrant({ state: 'stopped' });
      return;
    }
    activeGrant.current = next.grant;
    setGrant(next);
    setSeen((old) => (old && old.measuredAt === next.measuredAt ? old : { measuredAt: next.measuredAt, asked }));
    if (!['current', 'stale', 'awaiting_position'].includes(next.state)) {
      watch.current?.remove();
      watch.current = null;
      setStreaming(false);
    }
  }, []);
  /** An answer that shows no grant, or another one: the grant whose Stop got no answer runs no longer. */
  const settleStop = useCallback((next: ApproachGrant) => {
    setStopPending((old) => (next.state === 'off' || next.state === 'closed' || (next.grant && next.grant !== old?.grant) ? null : old));
  }, []);
  const refresh = useCallback(async () => {
    const last = lasts.current; // a grant ends by itself, also when nobody can say so
    if (last && surelyElapsedMs(last.asked) >= last.ms) setStopPending((old) => (old?.grant === last.grant ? null : old));
    const n = ++seq.current;
    const asked = moment(), r = await approachAction(booking.id, 'read');
    if (!alive.current || n <= answered.current) return; answered.current = n; // a slow answer still counts, unless a newer one came
    if (r.ok) {
      acceptView(r.data, asked);
      settleStop(r.data);
      setError('');
    } else if (isTemporaryFailure(r) && activeGrant.current && timeLeftMs(lasts.current) > 0) setError(tr('buddyBooking.couldNotRefreshApproachTryingAgain')); // the grant still runs, and a position leaves the screen when it goes stale
    else {
      acceptView({ state: 'off' }, asked);
      setError(UNAVAILABLE);
    }
  }, [booking.id, acceptView, settleStop]);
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
  async function change(action: 'offer' | 'accept' | 'stop', grantId = grant?.grant) {
    if (action === 'stop' ? stopping : busy || stopping) return;
    const setRunning = action === 'stop' ? setStopping : setBusy;
    if (action === 'stop' && grantId) {
      suppressed.current = grantId;
      activeGrant.current = undefined;
      watch.current?.remove();
      watch.current = null;
      setStreaming(false);
      setGrant({ state: 'stopped' });
      setStopPending({ grant: grantId });
    }
    setRunning(true);
    answered.current = ++seq.current;
    const asked = moment();
    const until = Math.min(Date.now() + LONGEST_GRANT_MS, Date.parse(booking.startsAt!) + booking.durationH * 3600000);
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
    if (action === 'stop') { // also away from this screen: a Stop always gets an end, and what it says follows the pending Stop
      setStopping(false);
      setStopPending((old) => (!old || old.grant !== grantId ? old : r.ok ? null : { grant: old.grant, refused: !isTemporaryFailure(r) }));
    }
    if (!alive.current) return; // coming back to the screen makes the buttons usable again
    setRunning(false); // also in the background: nothing else would make them usable on return
    if (AppState.currentState !== 'active') return;
    if (r.ok) {
      acceptView(r.data, asked);
      settleStop(r.data);
      setError('');
    } else if (action === 'stop') return; // said beside Retry
    else if (isTemporaryFailure(r)) setError(tr('buddyBooking.portavaDidNotAnswerTryAgain'));
    else setError(tr('buddyBooking.theAssignmentDeviceChangedRefreshBooking'));
  }
  async function stream() {
    if (busy || stopping || !grant?.grant) return;
    const expected = grant.grant;
    setBusy(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted')
        throw new Error(DECLINED);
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
            const asked = moment(), r = await approachAction(booking.id, 'publish', {
              grant: expected,
              latitude: fix.coords.latitude,
              longitude: fix.coords.longitude,
              accuracy: fix.coords.accuracy,
              measuredAt: new Date(fix.timestamp).toISOString(),
            });
            if (alive.current && activeGrant.current === expected) {
              if (r.ok) acceptView(r.data, asked);
              else if (isTemporaryFailure(r)) setError(tr('buddyBooking.yourPositionCouldNotSentTryingAgain')); // the next fix is sent, or refused
              else {
                watch.current?.remove();
                watch.current = null;
                setStreaming(false);
                setError(tr('buddyBooking.positionUnavailableRefreshGrant'));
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
      if (alive.current) setError(e instanceof Error && (appLocale() === 'en' || e.message === DECLINED) ? e.message : tr('buddyBooking.positionUnavailable')); // the phone gives its reasons in English
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const visible =
    grant?.state === 'current' &&
    grant.validUntil &&
    Date.parse(grant.validUntil) > now &&
    (!seen || elapsedMs(seen.asked) < Date.parse(grant.validUntil) - Date.parse(grant.measuredAt ?? '')) && // whatever the phone's clock says
    grant.latitude != null &&
    grant.longitude != null;
  const receiver = booking.viewerIsTraveler === true;
  return (
    <View style={{ paddingHorizontal: space.lg, gap: space.xs }}>
      <Text style={typography.bodyStrong}>{tr('buddyBooking.meetupApproach')}</Text>
      <Text>{tr('buddyBooking.meetingPoint', { meetingPlace: meetingPlaceText(booking.meetingPlace ?? booking.city) })}</Text>
      {!receiver && (
        <Text>
          {tr('buddyBooking.viewerTravelerShareMeetupUpFiveMinutes', { travelerId: booking.travelerId })
}
        </Text>
      )}
      {error !== '' && !(stopPending && error === UNAVAILABLE) && <Text>{error}</Text>}
      {!receiver && (!grant?.grant || grant.state === 'new_device') && (
        <Button title={tr('buddyBooking.offerLocationSharing')} disabled={busy || stopping} onPress={() => void change('offer')} />
      )}
      {receiver && grant?.state === 'offered' && (
        <Button
          title={tr('buddyBooking.viewBuddysApproachDevice')}
          disabled={busy || stopping}
          onPress={() => void change('accept')}
        />
      )}
      {grant?.state === 'offered' && !receiver && <Text>{tr('buddyBooking.waitingTravelerAccept')}</Text>}
      {grant?.state === 'new_device' && <Text>{tr('buddyBooking.requestFreshGrantDevice')}</Text>}
      {!receiver &&
        grant &&
        ['current', 'stale', 'awaiting_position'].includes(grant.state) &&
        !streaming && (
          <Button title={tr('buddyBooking.shareWhileScreenOpen')} disabled={busy || stopping} onPress={() => void stream()} />
        )}
      {visible && (
        <>
          <Text>
            {tr('buddyBooking.lastUpdatedAccuracy', { time: formatTime(grant!.measuredAt!, { hour: 'numeric', minute: '2-digit', second: '2-digit' }), distance: formatDistance(Math.round(grant!.accuracy!), 'm') })
}
          </Text>
          <Button
            title={tr('buddyBooking.openCurrentPositionMaps')}
            onPress={() =>
              void Linking.openURL(`https://maps.apple.com/?ll=${grant!.latitude},${grant!.longitude}`)
            }
          />
        </>
      )}
      {!visible && grant?.measuredAt && (
        <Text>{tr('buddyBooking.lastUpdateUseMeetingPoint', { time: formatTime(grant.measuredAt, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) })}</Text>
      )}
      {stopPending && !stopping && (
        <Text>{stopPending.refused ? tr('buddyBooking.portavaDidNotAcceptStopSharingMay') : tr('buddyBooking.portavaDidNotAnswerSharingMayStill')}</Text>
      )}
      {stopPending && (
        <Button title={tr('buddyBooking.retryStoppingTheGrant')} disabled={stopping} onPress={() => void change('stop', stopPending.grant)} />
      )}
      {grant?.grant && (
        <Button
          title={tr('buddyBooking.stopApproachSharing')}
          disabled={stopping}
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
