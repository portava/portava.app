/**
 * Said where location sharing is turned on again (Settings, Location & Availability): a trip crew share that was only
 * hidden by the pause is in view again until its end. The person may never open that trip, so Stop is here too.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { answerWithin } from '../../../lib/answerWithin.ts';
import { moment, timeLeftMs } from '../../../lib/liveShareTime.ts';
import type { CrewShareInView } from '../../../services/map.ts';
import { stopLiveShare } from './tripCrewLocation.ts';
import { recordFor } from './sharingRecord.ts';
import { ANSWER_LIMIT_MS, sendStop } from './useCrewSharing.ts';

/** `shares`: null when nobody could say whether one is in view. */
export function CrewSharesInView({ shares }: { shares: CrewShareInView[] | null }) {
  if (shares === null) return (
    <Text style={s.text} accessibilityRole="alert">
      Could not check your trip crew shares. One that you started earlier may be visible again. To stop it, open the trip and press Stop sharing in its crew section.
    </Text>
  );
  return <>{shares.map(share => <Share key={share.tripId + share.expiresAt} share={share} />)}</>;
}

/** The hour, and the day when it is not today. */
function untilText(expiresAt: string): string {
  const end = new Date(expiresAt), hour = { hour: '2-digit', minute: '2-digit' } as const;
  return end.toDateString() === new Date().toDateString() ? end.toLocaleTimeString([], hour) : end.toLocaleString([], { weekday: 'short', ...hour });
}

function Share({ share }: { share: CrewShareInView }) {
  const [stop, setStop] = useState<'no' | 'sent' | 'unsure' | 'done'>('no');
  const [over, setOver] = useState(false);
  const [asked] = useState(moment);
  useEffect(() => {
    const left = timeLeftMs({ asked, ms: share.secondsRemaining * 1000 });
    const timer = setTimeout(() => setOver(true), Math.min(Math.max(left, 0), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [asked, share.secondsRemaining]);

  const where = share.tripTitle ? `on your trip “${share.tripTitle}”` : 'on one of your trips';
  if (stop === 'done') return <Text style={s.text} accessibilityRole="alert">{`Your location share ${where} was stopped.`}</Text>;
  if (over) return null;
  const press = async () => {
    setStop('sent');
    const record = recordFor(share.tripId); // the trip learns of this Stop too; there is none while nobody is known to be signed in
    const result = record ? await sendStop(share.tripId, record) : await answerWithin(ANSWER_LIMIT_MS, signal => stopLiveShare(share.tripId, signal), null);
    setStop(result?.ok && result.data?.ok === true ? 'done' : 'unsure');
  };
  return (
    <View style={s.wrap}>
      <Text style={s.text} accessibilityRole="alert">
        {`The people you chose ${where} can see your location share again until ${untilText(share.expiresAt)}.`}
      </Text>
      {stop === 'unsure' && <Text style={s.text} accessibilityRole="alert">Could not confirm that sharing stopped. It may still be on. Try again.</Text>}
      <Pressable style={s.button} accessibilityRole="button" accessibilityLabel={`Stop sharing ${where}`} disabled={stop === 'sent'} onPress={() => { void press(); }}>
        <Text style={s.buttonText}>{stop === 'sent' ? 'Stopping…' : 'Stop sharing'}</Text>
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
