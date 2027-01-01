import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ChevronDown, MapPin } from 'lucide-react-native';
import { brand, corner, displayWidth, fitDisplay, voice } from '../../theme/brand.ts';
import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FlightGlobe } from '../ui/FlightGlobe.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { Heartbeat, type Calm } from './Heartbeat.tsx';
import type { BeatTicketProps } from './BeatTicket.tsx';
import type { Activity } from './cityBeat.ts';

/** Shown in turn until a city is chosen: somewhere to go is easier to picture than to type. */
const DREAMS = ['Tokyo', 'Lisbon', 'Istanbul', 'Cape Town', 'Paris', 'Bali'];
const DREAM_MS = 6500;
/**
 * Words lie on nearly all of this photograph, so its shade begins higher than the one of a picture with a headline at its
 * foot: 4.5:1 for white words at the header and from the line down, 3:1 for the large headline between them.
 */
const SHADE = { colors: ['rgba(20,20,22,0.62)', 'rgba(20,20,22,0.54)', 'rgba(20,20,22,0.7)', 'rgba(20,20,22,0.95)'], locations: [0, 0.14, 0.4, 0.86] } as const;

interface PulseHeroProps extends Pick<BeatTicketProps, 'now' | 'liveSession' | 'citySession' | 'onActionDone'> {
  activeCity: string | null;
  focused: boolean;
  onChooseCity: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  activities: readonly Activity[];
  zone: string | null;
  inSight: boolean;
  calm: Calm | null;
  /** The page header, laid over the photograph. */
  children: React.ReactNode;
}

/** The city, beating: its photograph and its name, and on them the line and the tickets of what is on around this hour. */
export function PulseHero({ activeCity, focused, onChooseCity, onLayout, children, ...beat }: PulseHeroProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const reduced = useReducedMotionSetting();
  const [dream, setDream] = useState(0);
  useEffect(() => {
    if (activeCity || !focused || reduced) return;
    const next = setInterval(() => setDream(at => (at + 1) % DREAMS.length), DREAM_MS);
    return () => clearInterval(next);
  }, [activeCity, focused, reduced]);

  const lead = activeCity ? 'What’s on in' : 'Where to';
  const accent = activeCity ?? 'next?';
  // With larger text on the phone it grows too, but the name of the city stays on its line: a broken word cannot hang.
  const size = Math.round(Math.min(fitDisplay([lead, accent], width - 56, activeCity ? 60 : 82) / Math.max(1, Math.min(fontScale, 1.35)),
    (width - 56) / displayWidth(accent) / Math.max(1, fontScale)));
  return (
    <CityPhoto city={activeCity ?? DREAMS[dream]} shade="none" width={1000} height={1500}
      fallback={<View style={StyleSheet.absoluteFill}><FlightGlobe compact={width < 355} /></View>}
      style={s.hero}>
      <LinearGradient colors={SHADE.colors} locations={SHADE.locations} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View style={StyleSheet.absoluteFill} pointerEvents="none" testID="pulse-hero-size"
        onLayout={event => { setWidth(event.nativeEvent.layout.width); onLayout?.(event); }} />
      {children}
      <View style={s.words}>
        <TiltHeading key={accent} lead={lead} accent={accent} size={size} color={brand.paper}
          label={activeCity ? `What’s on in ${activeCity}` : 'Where to next?'} />
        <Pressable
          style={({ pressed }) => [s.city, !activeCity && s.choose, pressed && s.pressed]}
          accessibilityRole="button"
          accessibilityLabel={activeCity ? 'Change city' : 'Choose a city to see local events'}
          accessibilityValue={spokenValue(activeCity)}
          onPress={onChooseCity}
        >
          <MapPin size={activeCity ? 16 : 18} color={brand.ink} strokeWidth={2.3} />
          <Text style={[s.cityText, activeCity && s.change]}>{activeCity ? 'Change city' : 'Choose a city'}</Text>
          <ChevronDown size={activeCity ? 15 : 17} color={brand.ink} strokeWidth={2.4} />
        </Pressable>
      </View>
      <Heartbeat width={width} {...beat} />
    </CityPhoto>
  );
}

const s = StyleSheet.create({
  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, paddingBottom: 24 },
  words: { paddingHorizontal: 24, paddingTop: 14, gap: 10, alignItems: 'flex-start' },
  city: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 27, maxWidth: '100%',
    paddingHorizontal: 16, paddingVertical: 10, backgroundColor: brand.paper },
  choose: { minHeight: 54, gap: 9, paddingHorizontal: 22, backgroundColor: brand.orange },
  cityText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  change: { fontSize: 15 },
  pressed: { transform: [{ scale: 0.97 }], opacity: 0.88 },
});
