/**
 * IntelModalScaffold — shared chrome for the Intelligence Gathering modal
 * screens (Quick Signal, Venue sheet, Moment, Trail, Claim actions).
 *
 * A slim header (title + optional subtitle + close), safe-area aware. The screen
 * itself belongs to the question it asks: `big` puts the title there, as its
 * headline, for the screens that have no question of their own.
 */
import React from 'react';
import { View, Text, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { router } from 'expo-router';
import { avatar, space, radius, layout } from '../../theme/tokens.ts';
import { brand, displayWidth } from '../../theme/brand.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';

export interface IntelModalScaffoldProps {
  title: string;
  subtitle?: string;
  /** The title is the headline of the screen, and its last word hangs. */
  big?: boolean;
  children: React.ReactNode;
  /** Rendered pinned under the scroll (e.g. a primary action / Done button). */
  footer?: React.ReactNode;
  onClose?: () => void;
  scroll?: boolean;
}

export function IntelModalScaffold({
  title,
  subtitle,
  big,
  children,
  footer,
  onClose,
  scroll = true,
}: IntelModalScaffoldProps) {
  const insets = useSafeAreaInsets(), top = Platform.OS === 'ios' && router.canGoBack() ? 0 : insets.top; // an iPhone sheet begins below the clock
  const close = onClose ?? (() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as any)));

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: Math.max(top + space.sm, 24) }]}>
        <View style={{ flex: 1 }}>
          {big ? null : <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{title}</Text>}
          {subtitle && !big ? <Text style={styles.subtitle} numberOfLines={2}>{subtitle}</Text> : null}
        </View>
        <Pressable
          onPress={close}
          hitSlop={layout.hitSlop}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
        >
          <X size={22} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      </View>

      {scroll ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxl }]}
          keyboardShouldPersistTaps="handled"
        >
          {big ? <IntelHeadline words={title} note={subtitle} /> : null}
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.content, { flex: 1 }]}>{big ? <IntelHeadline words={title} note={subtitle} /> : null}{children}</View>
      )}

      {footer ? (
        <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>{footer}</View>
      ) : null}
    </View>
  );
}

/** A question, or the name of a screen, as large as its longest line allows. The last word hangs. */
export function IntelHeadline({ words, note }: { words: string; note?: string }) {
  const { width, fontScale } = useWindowDimensions();
  const cut = words.lastIndexOf(' ');
  const lead = cut > 0 ? words.slice(0, cut) : undefined, last = words.slice(cut + 1);
  // The lead may take two lines, so only its longest word has to fit; the hanging word never breaks.
  const longest = Math.max(displayWidth(last), ...(lead ?? '').split(' ').map(displayWidth), displayWidth(lead ?? '') / 1.7);
  const room = Math.min(width, layout.maxWidth) - 2 * space.xl;
  const size = Math.max(30, Math.min(50, Math.floor(room / longest / Math.max(1, fontScale))));
  return (
    <View>
      <TiltHeading lead={lead} accent={last} size={size} accentColor={brand.strong} />
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xl, paddingBottom: space.sm, gap: space.md, maxWidth: layout.maxWidth, width: '100%', alignSelf: 'center' },
  title: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  subtitle: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  note: { fontSize: 18, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary },
  closeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.85 },
  content: { paddingHorizontal: space.xl, paddingTop: space.lg, gap: space.xl, maxWidth: layout.maxWidth, width: '100%', alignSelf: 'center' },
  footer: { paddingHorizontal: space.xl, paddingTop: space.md, backgroundColor: brand.paper, maxWidth: layout.maxWidth, width: '100%', alignSelf: 'center' },
});
