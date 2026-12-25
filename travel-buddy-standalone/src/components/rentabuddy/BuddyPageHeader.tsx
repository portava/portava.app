import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from '../icons/directional.tsx'; import { tr } from '../../i18n/index.ts';
import { color, space, type as t } from '../../theme/tokens.ts';

/** The light header of a Buddy page. It belongs to every state of the page: a person can leave while the page loads, and
 * when it could not be loaded. */
export function BuddyPageHeader({ title, onBack, children }: React.PropsWithChildren<{ title: string; /** A step back inside the page. */ onBack?: () => void }>) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={s.back}
        onPress={onBack ?? (() => router.canGoBack() ? router.back() : router.replace('/(rent-a-buddy)/' as any))}>
        <ArrowLeft size={20} color={color.ink} />
      </Pressable>
      <Text accessibilityRole="header" style={s.title}>{title}</Text>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: color.paper, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  back: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  title: { ...t.heading, color: color.ink, flex: 1 },
});
