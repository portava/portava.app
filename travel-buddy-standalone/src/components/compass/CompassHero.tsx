/**
 * The question Compass opens with, on a photograph of where the person is. It claims nothing: what is really on comes
 * below it, from the server (CompassHome). Its last word goes by the clock of the greeting there, and by the clock of the
 * phone only until the server has answered: "today?" stood over "Good evening" for somebody whose city has another hour.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** In the evening and at night a person asks about tonight. The hours are those of the server (timeOfDayForHour in compassHome.ts). */
export function askedPart(timeOfDay: string | null | undefined, hour: number): 'today?' | 'tonight?' {
  const late = timeOfDay ? timeOfDay === 'evening' || timeOfDay === 'night' : hour >= 17 || hour < 5;
  return late ? 'tonight?' : 'today?';
}

const LINES = ['What do you', 'feel like'];

export function CompassHero({ city, timeOfDay, title, onLayout }: { city?: string | null; /** Of the greeting below, once the server has answered. */ timeOfDay?: string | null; /** The name of the page, beside its back button. */ title: string; onLayout?: (event: LayoutChangeEvent) => void }) {
  'use no memo'; // the question follows the clock at every drawing
  const { top } = useSafeAreaInsets(), { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const accent = askedPart(timeOfDay, new Date().getHours()), known = !!cityPhotoUri(city);
  const size = Math.round(fitDisplay([...LINES, accent], width - 56, 74) / Math.max(1, Math.min(fontScale, 1.35)));
  return (
    <CityPhoto city={known ? city : null} scene={known ? undefined : accent === 'tonight?' ? 'dinner' : 'road'} shade="hero" width={1000} height={1100}
      style={[s.hero, { minHeight: Math.max(380, Math.min(520, height * 0.56)) }]}>
      <View onLayout={event => { setWidth(event.nativeEvent.layout.width); onLayout?.(event); }} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View style={[s.bar, { paddingTop: top + 8 }]}><Text style={s.name}>{title}</Text></View>
      <View style={s.words}>
        <TiltHeading key={accent} lead={LINES.join('\n')} accent={accent} size={size} color={brand.paper} label={`What do you feel like ${accent}`} />
      </View>
    </CityPhoto>
  );
}

const s = StyleSheet.create({
  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, justifyContent: 'space-between' },
  // Beside the round back button, which stays where it is while the photograph leaves.
  bar: { minHeight: avatar.s48, paddingLeft: 78, paddingRight: 20 },
  name: { ...voice.card, fontSize: 18, lineHeight: avatar.s48, color: brand.paper },
  /** The foot leaves room for the panel that lies over the lower edge. */
  words: { paddingHorizontal: 24, paddingTop: 34, paddingBottom: 66, alignItems: 'flex-start' },
});
