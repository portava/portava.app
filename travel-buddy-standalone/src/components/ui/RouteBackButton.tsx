import React from 'react';
import { Platform, Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';

type ReturnRoute = '/' | '/reminders' | '/(tabs)/passport' | '/(tabs)/messages'
  | '/(tabs)/media' | '/(tabs)/discovery' | '/(tabs)/events' | ParentPage;

export function returnToPreviousScreen(fallback: ReturnRoute) {
  if (router.canGoBack()) router.back();
  else router.replace(fallback as never);
}

/** `bar`: in the phone's own title bar. iOS 26 draws a glass capsule there, for 36 points; ours in it was cut off, and hung too low. */
export function RouteBackButton({ fallback, dark = false, bar = false }: { fallback: ReturnRoute; dark?: boolean; bar?: boolean }) {
  const tint = dark ? color.onInk : color.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={bar ? 4 : undefined}
      style={({ pressed }) => [styles.button, bar ? styles.bar : dark ? styles.dark : styles.light, pressed && styles.pressed]}
      onPress={() => returnToPreviousScreen(fallback)}>
      <ChevronLeft size={22} color={tint} />
      <Text style={[styles.label, { color: tint }]}>Back</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingRight: 12, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' },
  light: { backgroundColor: color.paperRaised, borderRadius: 22, paddingLeft: 6 },
  dark: { marginLeft: 10 },
  bar: { minHeight: 36, paddingLeft: 4, paddingRight: 8, alignSelf: 'center' },
  label: { fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.65 },
});

export function mediaReturnHeader(title: string) {
  return {
    title, headerShown: true, headerBackVisible: false,
    headerLeft: () => <RouteBackButton bar fallback="/(tabs)/media" />,
  };
}

/** Pages that others belong to. Each has a way back of its own. */
type ParentPage = '/(tabs)/trips' | '/settings' | '/saved' | '/stamps' | '/gems' | '/meetups' | '/trails' | '/compass-preferences'
  | '/memory/timeline' | '/profile/analytics' | '/profile/edit/location' | '/profile/edit/connected'
  | `/post/${string}` | `/memory/${string}` | `/trip/${string}`
  | '/admin/console' | '/admin/stamps' | '/admin/portava-posts' | '/admin/trust-reviews' | '/admin/content-reports'
  | '/(rent-a-buddy)/' | '/(rent-a-buddy)/admin' | '/(rent-a-buddy)/become' | '/(rent-a-buddy)/marketplace' | '/(rent-a-buddy)/my-bookings'
  | '/(rent-a-buddy)/buddy-dashboard' | '/(rent-a-buddy)/buddy-dashboard/requests-inbox';

/**
 * For a page with the system's header. That header draws its own Back only while a page lies below, so a page that a
 * notice or a link opened first had none. On the web any `headerLeft` takes the place of its Back.
 */
export const backWhenAlone = (fallback: ReturnRoute) => ({ canGoBack }: { canGoBack?: boolean }) =>
  (canGoBack && Platform.OS !== 'web' ? null : <RouteBackButton bar fallback={fallback} />);
