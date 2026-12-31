import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { brand, displayText, displayWidth, voice } from '../theme/brand.ts';
import { avatar, layout } from '../theme/tokens.ts';
import { TiltHeading } from './ui/TiltHeading.tsx';

/** A name somebody wrote, as the headline of its page. Its last word hangs, unless it is a whole sentence: that one stands still. */
export function TiltName({ name, max = 48 }: { name: string; max?: number }) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, layout.maxWidth) - 40);
  const cut = name.trim().lastIndexOf(' '), lead = cut > 0 ? name.trim().slice(0, cut) : undefined, accent = name.trim().slice(cut + 1);
  const size = Math.min(max, Math.floor(width / Math.max(displayWidth(lead ?? ''), displayWidth(accent)) / Math.max(1, fontScale)));
  return (
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {size >= 26 ? <TiltHeading lead={lead} accent={accent} size={size} accentColor={brand.strong} label={name} />
        : <Text accessibilityRole="header" style={s.long}>{name}</Text>}
    </View>
  );
}

/** The top of a list inside Saved: the way back to all of it, the name of the list in large print, and how much is in it. */
export function SavedListHead({ name, count, onBack, backLabel }: { name: string; count?: string | null; onBack: () => void; backLabel: string }) {
  return (
    <View style={s.head}>
      <Pressable accessibilityRole="button" onPress={onBack} style={({ pressed }) => [s.back, pressed && s.pressed]} hitSlop={8} accessibilityLabel={backLabel}>
        <ArrowLeft size={22} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      <TiltName name={name} />
      {count ? <Text style={s.count}>{count}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  head: { width: '100%', maxWidth: layout.maxWidth - 40, alignSelf: 'center', paddingTop: 12, paddingBottom: 12, gap: 6 },
  back: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft, marginBottom: 8 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  long: { ...displayText(26), ...voice.section, color: brand.ink },
  count: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary, fontVariant: ['tabular-nums'] },
});
