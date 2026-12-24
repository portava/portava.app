/**
 * Said where location sharing is turned on again (Settings, Location & Availability): a trip crew share that was only
 * hidden by the pause is in view again until its end. The person may never open that trip, so Stop is here too.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { moment, timeLeftMs } from '../../../lib/liveShareTime.ts';
import type { CrewShareInView } from '../../../services/map.ts';
import { stopShareOn, untilText } from './ownShares.ts'; import { tr } from '../../../i18n/index.ts';

/** `shares`: null when nobody could say whether one is in view. */
export function CrewSharesInView({ shares }: { shares: CrewShareInView[] | null }) {
  if (shares === null) return (
    <Text style={s.text} accessibilityRole="alert">
      {tr('tripLive.couldNotCheckTripCrewSharesOne')}
    </Text>
  );
  return <>{shares.map(share => <Share key={share.tripId + share.expiresAt} share={share} />)}</>;
}

function Share({ share }: { share: CrewShareInView }) {
  'use no memo'; const [stop, setStop] = useState<'no' | 'sent' | 'unsure' | 'done'>('no');
  const [over, setOver] = useState(false);
  const [asked] = useState(moment);
  useEffect(() => {
    const left = timeLeftMs({ asked, ms: share.secondsRemaining * 1000 });
    const timer = setTimeout(() => setOver(true), Math.min(Math.max(left, 0), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [asked, share.secondsRemaining]);

  const trip = share.tripTitle, until = untilText(share.expiresAt);
  if (stop === 'done') return <Text style={s.text} accessibilityRole="alert">{trip ? tr('tripLive.shareStoppedOnTrip', { trip }) : tr('tripLive.shareStoppedOnOneTrip')}</Text>;
  if (over) return null;
  const press = async () => {
    setStop('sent');
    setStop(await stopShareOn(share.tripId) ? 'done' : 'unsure');
  };
  return (
    <View style={s.wrap}>
      <Text style={s.text} accessibilityRole="alert">
        {trip ? tr('tripLive.shareSeenAgainOnTrip', { trip, until }) : tr('tripLive.shareSeenAgainOnOneTrip', { until })}
      </Text>
      {stop === 'unsure' && <Text style={s.text} accessibilityRole="alert">{tr('tripLive.couldNotConfirmSharingStoppedMayStill')}</Text>}
      <Pressable style={s.button} accessibilityRole="button" accessibilityLabel={trip ? tr('tripLive.stopSharingOnTrip', { trip }) : tr('tripLive.stopSharingOnOneTrip')} disabled={stop === 'sent'} onPress={() => { void press(); }}>
        <Text style={s.buttonText}>{stop === 'sent' ? tr('tripLive.stopping') : tr('tripLive.stopSharing')}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { paddingBottom: space.md },
  text: { ...t.small, color: color.ink, paddingHorizontal: space.lg, paddingBottom: space.sm },
  button: { marginHorizontal: space.lg, paddingVertical: 10, alignItems: 'center', borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.md },
  buttonText: { ...t.small, fontWeight: '800', color: color.signalStrong },
});
