/**
 * This person's own trip crew shares outside the trip: in words, stopped, and asked about before "Log out".
 */
import { Alert } from 'react-native';
import { answerWithin } from '../../../lib/answerWithin.ts';
import { ownCrewSharesInView, type CrewShareInView } from '../../../services/map.ts';
import { stopLiveShare } from './tripCrewLocation.ts';
import { recordFor, startsToCome } from './sharingRecord.ts';
import { ANSWER_LIMIT_MS, sendStop } from './useCrewSharing.ts'; import { formatDateTime, formatTime, tr } from '../../../i18n/index.ts';

export const sharedUntil = (share: CrewShareInView, until = untilText(share.expiresAt)): string => (share.tripTitle ? tr('tripLive.shareSeenOnTrip', { trip: share.tripTitle, until }) : tr('tripLive.shareSeenOnOneTrip', { until }));

/** The hour, and the day when it is not today. */
export function untilText(expiresAt: string): string {
  const end = new Date(expiresAt), hour = { hour: '2-digit', minute: '2-digit' } as const;
  return end.toDateString() === new Date().toDateString() ? formatTime(end, hour) : formatDateTime(end, { weekday: 'short', ...hour });
}

/** True only when the server confirmed it. */
export async function stopShareOn(tripId: string): Promise<boolean> {
  const record = recordFor(tripId); // the trip learns of this Stop too; there is none while nobody is known to be signed in
  const result = record ? await sendStop(tripId, record) : await answerWithin(ANSWER_LIMIT_MS, signal => stopLiveShare(tripId, signal), null);
  return !!result?.ok && result.data?.ok === true;
}

type Choice = 'cancel' | 'stop' | 'go';
const ask = (title: string, message: string, go: string, canStop = false): Promise<Choice> => new Promise(resolve => {
  Alert.alert(title, message, [
    { text: tr('common.cancel'), style: 'cancel', onPress: () => resolve('cancel') },
    { text: go, style: 'destructive', onPress: () => resolve('go') },
    ...(canStop ? [{ text: tr('tripLive.stopAndLogOut'), onPress: () => resolve('stop') }] : []),
  ], { cancelable: true, onDismiss: () => resolve('cancel') });
});

const RUNS_ON = tr('tripLive.loggingOutDoesNotStopStopLater');
const UNKNOWN = tr('tripLive.ifShareLocationTripCrewLoggingOut');
const TO_COME = tr('tripLive.yourEarlierRequestShareMayStillArrive2');

let checking = false;
/**
 * Asked by every "Log out" that a person presses. A share runs on until its end time after the login has ended, and then
 * nobody can stop it without logging in again, so the person decides first. True: log out now.
 */
export async function mayLogOut(): Promise<boolean> {
  if (checking) return false; // the first press is still being answered
  checking = true;
  const coming = startsToCome(); // before the read, which may miss them
  const shares = await ownCrewSharesInView().finally(() => { checking = false; });
  const trips = [...new Set([...coming, ...(shares ?? []).map(share => share.tripId)])];
  if (shares && !trips.length) return true;

  const choice = await ask(
    shares?.length ? tr('tripLive.youSharingLocation') : coming.length ? tr('tripLive.youMaySharingLocation') : tr('tripLive.couldNotCheckLocationSharing'),
    [
      ...(shares ?? []).map(share => sharedUntil(share)),
      ...(coming.length ? [TO_COME] : []),
      shares ? RUNS_ON : UNKNOWN,
    ].join('\n\n'),
    trips.length ? tr('tripLive.logOutKeepSharing') : tr('tripLive.logOut'),
    trips.length > 0,
  );
  if (choice !== 'stop') return choice === 'go';

  const stopped = await Promise.all(trips.map(stopShareOn));
  if (stopped.every(Boolean) && !startsToCome().length) return true;
  return await ask(tr('tripLive.couldNotConfirmSharingStopped'), tr('tripLive.youMayStillVisible', { runsOn: RUNS_ON }), tr('tripLive.logOutAnyway')) === 'go';
}
