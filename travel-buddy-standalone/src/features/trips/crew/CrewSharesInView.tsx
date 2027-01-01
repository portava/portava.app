/**
 * Said where location sharing is turned on again (Settings, Location & Availability): a trip crew share that was only
 * hidden by the pause is in view again until its end. The person may never open that trip, so Stop is here too.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { moment, timeLeftMs } from '../../../lib/liveShareTime.ts';
import type { CrewShareInView } from '../../../services/map.ts';
import { stopShareOn, untilText, whereShared } from './ownShares.ts';

/** `shares`: null when nobody could say whether one is in view. */
export function CrewSharesInView({ shares }: { shares: CrewShareInView[] | null }) {
  if (shares === null) return (
    <Text style={s.text} accessibilityRole="alert">
      Could not check your trip crew shares. One that you started earlier may be visible again. To stop it, open the trip and press Stop sharing in its crew section.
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

  const where = whereShared(share);
  if (stop === 'done') return <Text style={s.text} accessibilityRole="alert">{`Your location share ${where} was stopped.`}</Text>;
  if (over) return null;
  const press = async () => {
    setStop('sent');
    setStop(await stopShareOn(share.tripId) ? 'done' : 'unsure');
  };
  return (
    <View style={s.wrap}>
      <Text style={s.text} accessibilityRole="alert">
        {`The people you chose ${where} can see your location share again until ${untilText(share.expiresAt)}.`}
      </Text>
      {stop === 'unsure' && <Text style={s.text} accessibilityRole="alert">Could not confirm that sharing stopped. It may still be on. Try again.</Text>}
      <Pressable style={({ pressed }) => [s.button, pressed && { opacity: 0.85 }]} accessibilityRole="button" accessibilityLabel={`Stop sharing ${where}`} accessibilityState={{ disabled: stop === 'sent', busy: stop === 'sent' }} disabled={stop === 'sent'} onPress={() => { void press(); }}>
        <Text style={s.buttonText}>{stop === 'sent' ? 'Stopping…' : 'Stop sharing'}</Text>
      </Pressable>
    </View>
  );
}

/** The inset of the settings card that this stands in. */
const INSET = 16;

const s = StyleSheet.create({
  wrap: { paddingBottom: 14 },
  text: { ...tripCard.body, paddingHorizontal: INSET, paddingBottom: 10 },
  button: { marginHorizontal: INSET, minHeight: 52, paddingHorizontal: 20, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', borderRadius: 26, backgroundColor: brand.ink },
  buttonText: { ...voice.button, color: brand.paper },
});
