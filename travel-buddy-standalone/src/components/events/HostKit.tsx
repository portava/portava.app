/** What the host's tools are drawn with: rows of people, notes and buttons on one ink panel. */
import React from 'react';
import { Pressable, StyleSheet, Text, View, type PressableProps, type ViewProps } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { PillButton } from './EventKit.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** A step up from the ink panel: fields, quiet buttons. */
export const RAISED = brand.inkLine;
/** Something that failed or takes something away, on ink: 9:1, on a raised button 7:1. */
export const FAULT_ON_INK = '#FFB4A6';

/** One person: the picture, the name with a second line, and what can be done with them. */
export function HostRow({ picture, name, line, tail, children, ...rest }: ViewProps & { picture?: React.ReactNode; name: React.ReactNode; line?: React.ReactNode; tail?: React.ReactNode }) {
  return (
    <View style={s.row} {...rest}>
      <View style={s.rowTop}>
        {picture}
        <View style={s.words}>{name}{line}</View>
        {tail}
      </View>
      {children}
    </View>
  );
}

interface ActionProps extends Omit<PressableProps, 'children' | 'style'> { label: string; icon: LucideIcon; tone?: 'quiet' | 'danger' | 'on' }

/** A small button with an icon and its word. `on` is a choice that holds. */
export function HostAction({ label, icon: Icon, tone = 'quiet', disabled, ...rest }: ActionProps) {
  const words = tone === 'on' ? brand.ink : tone === 'danger' ? FAULT_ON_INK : brand.paper;
  return (
    <Pressable accessibilityRole="button" disabled={disabled} style={({ pressed }) => [s.action, tone === 'on' && s.actionOn, disabled && s.off, pressed && s.pressed]} {...rest} {...webState(rest.accessibilityState)}>
      <Icon size={17} color={words} strokeWidth={2.4} />
      <Text style={[s.actionText, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

/** The row of small buttons under a person. */
export function HostActions({ children }: { children: React.ReactNode }) {
  return <View style={s.actions}>{children}</View>;
}

/** The place of a list that is being read. */
export function HostWaiting({ testID }: { testID?: string }) {
  return (
    <View style={s.waiting} testID={testID} accessible accessibilityRole="progressbar" accessibilityLabel="Loading">
      {[0, 1, 2].map(at => (
        <View key={at} style={[s.rowTop, { opacity: 1 - at * 0.3 }]}>
          <View style={s.ghostFace} />
          <View style={s.ghostWords}><View style={[s.ghostLine, s.ghostLong]} /><View style={s.ghostLine} /></View>
        </View>
      ))}
    </View>
  );
}

/** Nothing here, or nothing could be read. With `onRetry` it holds the button. */
export function HostMessage({ children, alert, onRetry, retryLabel = 'Retry', retryName, testID }: { children: React.ReactNode; alert?: boolean; onRetry?: () => void; retryLabel?: string; retryName?: string; testID?: string }) {
  return (
    <View style={s.message} testID={testID}>
      <Text {...(alert ? { accessibilityRole: 'alert' as const } : null)} style={s.messageText}>{children}</Text>
      {onRetry ? <PillButton small tone="light" label={retryLabel} accessibilityLabel={retryName ?? retryLabel} onPress={onRetry} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { gap: 12, paddingVertical: 4 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  words: { flex: 1, gap: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  action: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 22, paddingHorizontal: 13, backgroundColor: RAISED },
  actionOn: { backgroundColor: brand.paper },
  actionText: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25 },
  off: { opacity: 0.5 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  waiting: { gap: 18, paddingVertical: 4 },
  ghostFace: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: RAISED },
  ghostWords: { flex: 1, gap: 9 },
  ghostLine: { height: 13, width: '34%', borderRadius: 6, backgroundColor: RAISED },
  ghostLong: { width: '62%' },
  message: { gap: 16, borderRadius: corner.ticket, paddingVertical: 18, alignItems: 'flex-start' },
  messageText: { fontSize: 21, lineHeight: 27, fontWeight: '700', letterSpacing: -0.5, color: brand.paper },
});

/** The words on the ink panel. */
export const hostText = StyleSheet.create({
  name: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.paper, flexShrink: 1 },
  line: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
  note: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.onInk },
  head: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.55, color: brand.paper },
  fault: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: FAULT_ON_INK },
  input: { borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 15, fontSize: 17, letterSpacing: -0.25, color: brand.paper, backgroundColor: RAISED },
});
