import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, displayText } from '../../theme/brand.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PAGE_EDGE } from './EventKit.tsx';
import { EventPhoto } from './EventPhoto.tsx';
import { nameParts, nameSize } from './eventWords.ts';

/** The name of an event or a meetup, as large as its room allows, its last word hanging. A name with a word too long for that stands still. */
export function HangingName({ name, room, most = 62, lines = 4, color = brand.paper, accentColor = brand.accent }: {
  name: string; room: number; most?: number; lines?: number; color?: string; accentColor?: string;
}) {
  const { fontScale } = useWindowDimensions();
  const drawn = nameSize(name, room, most, lines);
  if (drawn === null) {
    return <Text accessibilityRole="header" style={[displayText(30 / Math.max(1, fontScale)), { color }]}>{name}</Text>;
  }
  // The print is as large as its room already. Enlarged system text would only push it off the page.
  return <TiltHeading key={name} {...nameParts(name)} label={name} size={drawn / Math.max(1, fontScale)} color={color} accentColor={accentColor} />;
}

interface EventHeroProps {
  name: string;
  coverUrl?: string | null;
  category?: string | null;
  /** The round buttons, under the clock. */
  bar: React.ReactNode;
  /** Stands in for the photograph: a video has controls of its own, so the name comes below it. */
  video?: React.ReactNode;
  /** Between the photograph and the words. */
  layer?: React.ReactNode;
  /** Under the name. */
  children?: React.ReactNode;
}

/** The top of an event's page: its photograph under the clock, the buttons, its name. */
export function EventHero({ name, coverUrl, category, bar, video, layer, children }: EventHeroProps) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth);
  const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
  const room = Math.min(width, 720) - 2 * PAGE_EDGE;
  const buttons = <View style={[s.bar, { paddingTop: insets.top + 10 }]}>{bar}</View>;
  const words = <View style={s.words}><HangingName name={name} room={room} most={width > 500 ? 76 : 62} />{children}</View>;
  if (video) {
    return (
      <View style={s.ink} onLayout={onLayout}>
        <View>{video}<View style={s.over} pointerEvents="box-none">{buttons}</View></View>
        {words}
      </View>
    );
  }
  return (
    <EventPhoto coverUrl={coverUrl} category={category} shade="hero" width={Math.min(width, 720)} style={{ minHeight: Math.max(380, Math.min(600, height * 0.6)) }}>
      <View style={StyleSheet.absoluteFill} onLayout={onLayout} pointerEvents="none">{layer}</View>
      {buttons}
      <View style={s.air} />
      {words}
    </EventPhoto>
  );
}

const s = StyleSheet.create({
  ink: { backgroundColor: brand.ink },
  over: { position: 'absolute', top: 0, left: 0, right: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  air: { flex: 1, minHeight: 90 },
  words: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 20, paddingBottom: 16, gap: 10 },
});
