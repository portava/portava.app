import React from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, SlidersHorizontal, AlertCircle, RefreshCw } from 'lucide-react-native';
import { brand, displayText, voice } from '../theme/brand.ts';
import { color, space, radius, type as t, shadow, icon, layout, avatar } from '../theme/tokens.ts';
import { TicketShape } from './ui/Ticket.tsx';
import { webState } from '../lib/spokenOnWeb.ts';

/**
 * Travel Buddy shared primitives. New/incomplete sections use these so every
 * surface shares the same cards, headers, chips, buttons, and states. Existing
 * stable screens migrate gradually — these don't force a refactor.
 *
 * All primitives are token-driven (radius/space/shadow/color) so the whole app
 * normalizes by editing tokens, not each screen.
 */

/* ── Page shell: safe-area top + optional desktop max-width centering ── */
export function TravelPageShell({
  children, scroll = true, padded = false, style,
}: { children: React.ReactNode; scroll?: boolean; padded?: boolean; style?: ViewStyle }) {
  const insets = useSafeAreaInsets();
  const inner = (
    <View style={[{ width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' }, padded && { paddingHorizontal: space.lg }, style]}>
      {children}
    </View>
  );
  if (!scroll) {
    return <View style={[shell.base, { paddingTop: insets.top }]}>{inner}</View>;
  }
  return (
    <ScrollView style={shell.base} contentContainerStyle={{ paddingTop: insets.top, paddingBottom: space.xxxl }} showsVerticalScrollIndicator={false}>
      {inner}
    </ScrollView>
  );
}

/* ── Section header: title + optional "View all" action ── */
export function TravelSectionHeader({
  title, actionLabel = 'View all', onAction, kicker,
}: { title: string; actionLabel?: string; onAction?: () => void; kicker?: string }) {
  return (
    <View style={sh.row}>
      <View style={{ flex: 1 }}>
        {kicker ? <Text style={sh.kicker}>{kicker}</Text> : null}
        <Text style={sh.title}>{title}</Text>
      </View>
      {onAction && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [sh.action, pressed && { opacity: layout.pressedOpacity }]} onPress={onAction} hitSlop={layout.hitSlop}>
          <Text style={sh.actionText}>{actionLabel}</Text>
          <ChevronRight size={icon.s14} color={color.signal} />
        </Pressable>
      )}
    </View>
  );
}

/* ── Card: standard rounded surface with border + soft shadow ── */
export function TravelCard({ children, style, onPress, padded = true }: { children: React.ReactNode; style?: ViewStyle; onPress?: () => void; padded?: boolean }) {
  const body = <View style={[card.base, padded && { padding: space.lg }, style]}>{children}</View>;
  if (onPress) {
    return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => pressed && { opacity: layout.pressedOpacity }}>{body}</Pressable>;
  }
  return body;
}

/* ── Chip / pill: filter + tag, with active state ── */
export function TravelChip({ label, active, onPress, icon: leading }: { label: string; active?: boolean; onPress?: () => void; icon?: React.ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [chip.base, active && chip.active, pressed && pressedLook]}
      accessibilityRole="button"
      accessibilityState={active === undefined ? undefined : { selected: active }} {...webState(active === undefined ? undefined : { selected: active })}
    >
      {leading}
      <Text style={[chip.text, active && chip.textActive]}>{label}</Text>
    </Pressable>
  );
}

/* ── Buttons: primary (orange), secondary (ink), ghost (soft ground) ── */
export function TravelButton({
  label, onPress, variant = 'primary', icon: leading, full, disabled,
}: { label: string; onPress?: () => void; variant?: 'primary' | 'secondary' | 'ghost'; icon?: React.ReactNode; full?: boolean; disabled?: boolean }) {
  const v = btn[variant];
  return (
    <Pressable
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [btn.base, v.box, full && btn.full, disabled && { opacity: 0.45 }, pressed && pressedLook]}
      accessibilityRole="button"
    >
      {/* The icon takes the colour of the words, whatever colour its caller drew it in. */}
      {React.isValidElement<{ color?: string }>(leading) ? React.cloneElement(leading, { color: v.text.color }) : leading}
      <Text style={[btn.text, v.text]}>{label}</Text>
    </Pressable>
  );
}

/* ── Icon button: circular ── */
export function TravelIconButton({ icon: glyph, onPress, accessibilityLabel }: { icon: React.ReactNode; onPress?: () => void; accessibilityLabel?: string }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [ib.box, pressed && { opacity: layout.pressedOpacity }]}
      hitSlop={layout.hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {glyph}
    </Pressable>
  );
}

/* ── Filter button with active count badge ── */
export function TravelFilterButton({ count = 0, onPress, label = 'Filter' }: { count?: number; onPress?: () => void; label?: string }) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [fb.box, pressed && { opacity: layout.pressedOpacity }]} onPress={onPress} hitSlop={layout.hitSlop}>
      <SlidersHorizontal size={icon.s18} color={color.ink} />
      <Text style={fb.text}>{label}</Text>
      {count > 0 && <View style={fb.badge}><Text style={fb.badgeText}>{count}</Text></View>}
    </Pressable>
  );
}

/* ── States: empty / loading / error ── */
export function TravelEmptyState({ title, sub, action, onAction }: { title: string; sub?: string; action?: string; onAction?: () => void }) {
  return (
    <View style={st.empty}>
      <Text style={st.emptyTitle}>{title}</Text>
      {sub ? <Text style={st.emptySub}>{sub}</Text> : null}
      {action && onAction ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action} style={({ pressed }) => [st.emptyBtn, st.emptyBtnGo, pressed && pressedLook]} onPress={onAction}>
          <Text style={[st.emptyBtnText, st.emptyBtnGoText]}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function TravelLoadingState({ label }: { label?: string }) {
  return (
    <View style={st.center}>
      <ActivityIndicator color={color.signal} />
      {label ? <Text style={st.loadingText}>{label}</Text> : null}
    </View>
  );
}

export function TravelErrorState({ title = 'Something went wrong', sub, onRetry }: { title?: string; sub?: string; onRetry?: () => void }) {
  return (
    <View style={st.empty}>
      <View style={st.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
        <View><AlertCircle size={28} strokeWidth={2.1} color={brand.accent} /></View>
      </View>
      <Text style={st.emptyTitle}>{title}</Text>
      {sub ? <Text style={st.emptySub}>{sub}</Text> : null}
      {onRetry ? (
        <Pressable accessibilityRole="button" style={({ pressed }) => [st.emptyBtn, pressed && pressedLook]} onPress={onRetry}>
          <RefreshCw size={18} strokeWidth={2.3} color={brand.paper} />
          <Text style={st.emptyBtnText}>Try again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/* ── Horizontal scroll strip ── */
export function HorizontalScrollStrip({ children, gap = space.md }: { children: React.ReactNode; gap?: number }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[strip.row, { gap }]}>
      {children}
    </ScrollView>
  );
}

const pressedLook = { transform: [{ scale: 0.975 }], opacity: 0.88 };

const shell = StyleSheet.create({
  base: { flex: 1, backgroundColor: color.paper },
});

const sh = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, marginTop: space.xl, marginBottom: space.md },
  kicker: { fontSize: 10, color: brand.strong, letterSpacing: 1.4, fontWeight: '700', marginBottom: 2 },
  title: { ...t.title, color: color.ink, fontSize: 20 },
  action: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2 },
  actionText: { ...t.small, color: brand.strong, fontWeight: '700' },
});

const card = StyleSheet.create({
  base: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card },
});

const chip = StyleSheet.create({
  base: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 22, backgroundColor: brand.soft },
  active: { backgroundColor: brand.ink },
  text: { ...voice.button, fontSize: 15, color: brand.ink, flexShrink: 1 },
  textActive: { color: brand.paper },
});

const btnBase = { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 22, paddingVertical: 14, minHeight: 54, borderRadius: 27 } as ViewStyle;
const btn = {
  base: btnBase,
  text: { ...voice.button, flexShrink: 1, textAlign: 'center' as const }, full: { width: '100%', flexShrink: 1 } as ViewStyle, // the whole width when alone, equal parts side by side; in a column `flex: 1` leaves a phone no height for the label
  primary: { box: { backgroundColor: brand.orange } as ViewStyle, text: { color: brand.ink } },
  secondary: { box: { backgroundColor: brand.ink } as ViewStyle, text: { color: brand.paper } },
  ghost: { box: { backgroundColor: brand.soft } as ViewStyle, text: { color: brand.ink } },
};

const ib = StyleSheet.create({
  box: { width: avatar.s42, height: avatar.s42, borderRadius: avatar.s42 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised },
});

const fb = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, height: 42, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  text: { ...t.bodyStrong, color: color.ink },
  badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeText: { ...t.stamp, color: color.onInk, fontVariant: ['tabular-nums'] },
});

const st = StyleSheet.create({
  // The words start at the left like every headline of the app; in a wide page the block stands in the middle.
  empty: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 24, paddingVertical: 32, alignItems: 'flex-start', gap: 10 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  emptyTitle: { ...displayText(30), lineHeight: 33, color: brand.ink },
  emptySub: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 54, borderRadius: 27, paddingHorizontal: 26, paddingVertical: 14, marginTop: 12, backgroundColor: brand.ink },
  emptyBtnGo: { backgroundColor: brand.orange },
  emptyBtnText: { ...voice.button, color: brand.paper, flexShrink: 1 },
  emptyBtnGoText: { color: brand.ink },
  center: { padding: space.xxl, alignItems: 'center', gap: space.md },
  loadingText: { ...t.small, color: color.mute },
});

const strip = StyleSheet.create({
  row: { paddingHorizontal: space.lg, paddingVertical: space.sm },
});
