/**
 * memorySurfaceParts: what the two owner-only Compass memory pages share (CompassRemembersScreen, MemoryRecapsScreen):
 * the loading and error-with-retry states, the notice that a part could not be read, and the words of their lists.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { RotateCcw, TriangleAlert } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../../components/ui/ShimmerBox.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import type { MemorySurfaceError } from '../../services/compassMemorySurfaces.ts';

export function MemoryLoading({ label }: { label: string }) {
  return (
    <View style={ms.waiting} accessible accessibilityRole="progressbar" accessibilityState={{ busy: true }} accessibilityLabel={label}>
      {[78, 62, 70].map((width, i) => (
        <View key={i} style={ms.waitingRow}>
          <ShimmerBox width={`${width}%`} height={24} borderRadius={12} />
          <ShimmerBox width="38%" height={15} borderRadius={8} />
        </View>
      ))}
    </View>
  );
}

/** Copy for a failed request. A failure is never shown as an empty surface. */
export function errorCopy(error: MemorySurfaceError, message?: string): string {
  switch (error) {
    case 'network': return 'Check your connection and try again.';
    case 'unauthenticated': return 'Sign in again to see this.';
    case 'not_configured': return 'This build is not connected to the Rumazi server.';
    default: return message ?? 'Rumazi could not load this right now. Please try again.';
  }
}

export function MemoryError({ title, message, onRetry, testID }: { title: string; message: string; onRetry?: () => void; testID?: string }) {
  return (
    <View style={ms.error}>
      <PassportEmpty testID={testID} icon={TriangleAlert} title={title} body={message} action={onRetry ? { label: 'Try again', onPress: onRetry, icon: RotateCcw } : undefined} />
    </View>
  );
}

/** An inline notice that part of a surface could not be read. */
export function UnavailableNotice({ text, onRetry, testID }: { text: string; onRetry?: () => void; testID?: string }) {
  return (
    <View style={ms.notice} testID={testID}>
      <TriangleAlert size={20} color={brand.ink} strokeWidth={2.2} />
      <Text style={ms.noticeText}>{text}</Text>
      {onRetry ? (
        <Pressable onPress={onRetry} hitSlop={6} style={({ pressed }) => [ms.retry, pressed && ms.pressed]} accessibilityRole="button" accessibilityLabel="Try again">
          <Text style={ms.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export const ms = StyleSheet.create({
  waiting: { gap: 20, paddingVertical: 8 },
  waitingRow: { gap: 8 },
  /** PassportEmpty brings its own margin, the page around it another. */
  error: { marginHorizontal: -20, paddingTop: 4 },
  notice: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 16, borderRadius: corner.ticket, backgroundColor: brand.tint, marginBottom: 14 },
  noticeText: { flexGrow: 1, flexShrink: 1, flexBasis: 180, fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: brand.ink },
  retryText: { ...voice.button, color: brand.paper },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  text: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  title: { ...voice.card, color: brand.ink },
  /** What Rumazi worked out, told apart from what the traveler said. */
  inferred: { alignSelf: 'flex-start', borderRadius: 13, paddingHorizontal: 12, paddingVertical: 5, marginTop: 4, backgroundColor: brand.tint, overflow: 'hidden', fontSize: 14.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
});
