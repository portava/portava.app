/**
 * The frame of the pages behind Compass: preferences, settings and the two of memories.
 *
 * It has the measures of SettingsScreen and is filled with the same rows. It is a frame of its own because these pages
 * keep clear of a notch at the side as well, and because their back button answers to a testID.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { avatar, radius, space } from '../../theme/tokens.ts';
import { brand, displayWidth, voice } from '../../theme/brand.ts';
import { lineGrowth } from '../../theme/textRoom.ts';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PlainBottomFiller } from '../../hooks/useBottomInset.ts';

/** The column, on a screen wider than a phone. */
const COLUMN = 720;
/** Where the large title has left the page, and the small one in the bar takes over. */
const TITLE_GONE = 64;

export function CompassPage({ title, subtitle, right, children, onBack, backLabel = 'Back', testID, onScroll }: {
  title: string;
  subtitle?: string;
  /** Beside the back button: that something is being saved. */
  right?: React.ReactNode;
  children: React.ReactNode;
  onBack: () => void;
  backLabel?: string;
  testID?: string;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const [scrolled, setScrolled] = useState(false);
  const cut = title.lastIndexOf(' ');
  const lead = cut > 0 ? title.slice(0, cut) : undefined, last = title.slice(cut + 1);
  const room = Math.min(width, COLUMN) - insets.left - insets.right - 2 * space.xl;
  const size = Math.min(42, Math.floor(room / Math.max(displayWidth(lead ?? ''), displayWidth(last)) / Math.max(1, fontScale)));
  return (
    <View testID={testID} style={[s.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[s.bar, scrolled && s.barRaised]}>
        <View style={s.barRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={backLabel} onPress={onBack} testID="back-button" style={({ pressed }) => [s.back, pressed && s.pressed]}>
            <ArrowLeft size={22} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
          <View style={s.barWords}>{scrolled ? <Text style={s.barTitle} numberOfLines={1} maxFontSizeMultiplier={lineGrowth(title, 17, room - (right ? 176 : 112))}>{title}</Text> : null}</View>
          {right}
        </View>
      </View>
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false} scrollEventThrottle={16}
        onScroll={(event) => { setScrolled(event.nativeEvent.contentOffset.y > TITLE_GONE); onScroll?.(event); }}
        contentContainerStyle={s.content}>
        <View>
          <TiltHeading lead={lead} accent={last} size={size} accentColor={brand.strong} />
          {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
        </View>
        {children}
        <PlainBottomFiller />
      </FormScrollView>
    </View>
  );
}

/** The room of rows that are still being read. */
export function RowsWaiting({ label, rows = 4, testID }: { label: string; rows?: number; testID?: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={s.waiting} testID={testID}>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={s.waitingRow}>
          <ShimmerBox width={row % 2 ? '54%' : '68%'} height={18} borderRadius={9} />
          <ShimmerBox width={row % 2 ? '78%' : '86%'} height={14} borderRadius={7} />
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  bar: { paddingHorizontal: space.xl, paddingVertical: space.sm, backgroundColor: brand.paper, borderBottomWidth: 1, borderBottomColor: 'transparent' },
  barRaised: { borderBottomColor: '#DFE0E5' },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, width: '100%', maxWidth: COLUMN - 2 * space.xl, alignSelf: 'center' },
  barWords: { flex: 1 },
  barTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  back: { width: avatar.s48, height: avatar.s48, borderRadius: radius.pill, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  content: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: space.xl, paddingTop: space.sm, paddingBottom: space.xl, gap: space.xxl },
  subtitle: { ...voice.card, fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.2, color: brand.secondary },
  waiting: { padding: space.lg, gap: space.xl },
  waitingRow: { gap: space.sm },
});
