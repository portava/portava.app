/**
 * A page on which a traveler tells something: a gem, a trail, an application. One question in large print, soft fields
 * with their names above them, and the one button that goes on, which stays above the keyboard.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { choice, field } from '../ui/formKit.tsx';
import { COLUMN, EDGE, hangLast, nameSize, PhotoButton } from './PhotoPage.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

export function FormPage({ title, intro, at, of, onBack, backLabel = 'Back', backTestID, backDisabled, backIcon = ArrowLeft, close, foot, children, inSheet, testID }: {
  /** The question of this step. Its last word hangs. */
  title: string; intro?: string;
  /** Which step of how many, from 1. */
  at?: number; of?: number;
  onBack: () => void; backLabel?: string; backTestID?: string; backDisabled?: boolean; /** A cross where Back closes the whole form. */ backIcon?: LucideIcon;
  /** Leaves the whole form, beside a Back that only leaves the step. */
  close?: { label: string; onPress: () => void };
  /** The button that goes on. */
  foot?: React.ReactNode; children?: React.ReactNode;
  /** Stands in a window that keeps the room of the clock itself. */
  inSheet?: boolean;
  /** Of the part that scrolls. */
  testID?: string;
}) {
  const { top, bottom } = useSafeAreaInsets(), { width, fontScale } = useWindowDimensions();
  const room = Math.min(width >= 768 ? width - 220 : width, COLUMN) - 2 * EDGE - 4, { lead, accent } = hangLast(title);
  return (
    <KeyboardSafeScrollView style={s.page}>
      {inSheet ? null : <FrontStatusBar style="dark" />}
      <View style={[s.bar, { paddingTop: inSheet ? 16 : top + 8 }]}>
        <PhotoButton soft icon={backIcon} label={backLabel} testID={backTestID} onPress={onBack} disabled={backDisabled} />
        {at && of ? (
          <View style={s.steps} accessible accessibilityLabel={`Step ${at} of ${of}`}>
            {Array.from({ length: of }, (_, i) => <View key={i} style={[s.step, i < at && s.stepDone]} />)}
          </View>
        ) : <View style={s.flex} />}
        {close ? <PhotoButton soft icon={X} label={close.label} onPress={close.onPress} /> : at && of ? <Text style={s.count} aria-hidden>{at} of {of}</Text> : null}
      </View>
      <FormScrollView testID={testID} style={s.flex} contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
        <TiltHeading key={title} lead={lead} accent={accent} label={title} size={Math.round(nameSize(title, room / Math.max(1, Math.min(fontScale, 1.4)), 46, 3))} accentColor={brand.strong} />
        {intro ? <Text style={s.intro}>{intro}</Text> : null}
        {children}
      </FormScrollView>
      {foot ? <View style={[s.foot, { paddingBottom: Math.max(14, bottom + 4) }]}>{foot}</View> : null}
    </KeyboardSafeScrollView>
  );
}

/** The button of the foot. */
export function GoOn({ label, onPress, disabled, busy, accessibilityLabel, testID }: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean; accessibilityLabel?: string; testID?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled, busy: !!busy }} testID={testID}
      onPress={onPress} disabled={disabled} style={({ pressed }) => [s.go, disabled && !busy && s.goOff, pressed && choice.pressed]}>
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : null}
      <Text style={[s.goText, disabled && !busy && s.goTextOff]}>{label}</Text>
    </Pressable>
  );
}

/** A field under its name, with a hint or with what is wrong with it. */
export function Field({ label, note, hint, error, children }: { label: string; /** Quieter, after the name: "optional". */ note?: string; hint?: string | null; error?: string | null; children: React.ReactNode }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}{note ? <Text style={s.note}> {note}</Text> : null}</Text>
      {children}
      {error ? <Text accessibilityRole="alert" style={field.error}>{error}</Text> : hint ? <Text style={field.hint}>{hint}</Text> : null}
    </View>
  );
}

/** One of several words to choose from. */
export function PickChip({ label, on, onPress, icon: Icon, accessibilityLabel, disabled, testID, radio }: { /** One of a few, only one of which can be on. */ radio?: boolean; label: string; on: boolean; onPress: () => void; icon?: LucideIcon; accessibilityLabel?: string; disabled?: boolean; testID?: string }) {
  return (
    <Pressable accessibilityRole={radio ? 'radio' : 'button'} accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ ...(radio ? { checked: on } : { selected: on }), ...(disabled ? { disabled } : null) }} {...webState({ ...(radio ? { checked: on } : { selected: on }), ...(disabled ? { disabled } : null) }, radio ? 'radio' : 'button')} disabled={disabled} testID={testID} onPress={onPress}
      style={({ pressed }) => [choice.chip, on && choice.on, disabled && field.off, pressed && choice.pressed]}>
      {Icon ? <Icon size={18} strokeWidth={2.2} color={on ? brand.paper : brand.ink} /> : null}
      <Text style={[choice.text, on && choice.textOn]}>{label}</Text>
    </Pressable>
  );
}

export const Picks = ({ children }: { children: React.ReactNode }) => <View style={choice.row}>{children}</View>;

/** A choice that needs a sentence: who may see the place, for example. */
export function PickRow({ icon: Icon, label, note, on, onPress, accessibilityLabel }: { icon: LucideIcon; label: string; note: string; on: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const words = on ? brand.paper : brand.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? `${label}. ${note}`} accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={onPress} style={({ pressed }) => [s.pick, on && choice.on, pressed && choice.pressed]}>
      <Icon size={24} strokeWidth={2.1} color={words} />
      <View style={s.flex}>
        <Text style={[s.pickName, { color: words }]}>{label}</Text>
        <Text style={[s.pickNote, on && { color: brand.onInk }]}>{note}</Text>
      </View>
      {on ? <Check size={22} strokeWidth={2.8} color={brand.orange} /> : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  page: { backgroundColor: brand.paper },
  flex: { flex: 1, minWidth: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 14, width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE - 4, paddingBottom: 8 },
  steps: { flex: 1, flexDirection: 'row', gap: 5 },
  step: { flex: 1, height: 6, borderRadius: 3, backgroundColor: '#E2E3E8' },
  stepDone: { backgroundColor: brand.orange },
  count: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, fontVariant: ['tabular-nums'] },
  body: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 14, paddingBottom: 36 },
  intro: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: brand.secondary, marginTop: 10 },
  foot: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE - 4, paddingTop: 10, gap: 10, backgroundColor: brand.paper },
  go: { minHeight: 58, borderRadius: 29, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24, paddingVertical: 12, backgroundColor: brand.orange },
  goOff: { backgroundColor: brand.soft },
  goText: { ...voice.button, fontSize: 17, lineHeight: 22, fontWeight: '800', color: brand.ink, textAlign: 'center', flexShrink: 1 },
  goTextOff: { color: brand.secondary },
  field: { marginTop: 24, gap: 9 },
  label: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink },
  note: { fontSize: 15, fontWeight: '500', letterSpacing: -0.2, color: brand.secondary },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 78, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  pickName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45 },
  pickNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 2 },
});
