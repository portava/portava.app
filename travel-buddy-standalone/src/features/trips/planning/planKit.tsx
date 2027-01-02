/**
 * What the cards about a trip's plan ask with and answer with.
 *
 * The panels, titles and rows of the trip's page come from `shared/tripLook`. Beside them these cards share questions,
 * large choices, fields and the line that says what became of a press.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import { AlertTriangle, CheckCircle2, CloudOff, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';
import { SIDE, tripCard } from '../shared/tripLook.tsx';

/** The edge of a field and of a switch that is off: 3:1 on white and on the soft panel. */
const EDGE = '#85858D';

export const planCard = {
  ...tripCard,
  /** The name of a group of panels, straight on the page. */
  group: { ...voice.section, color: brand.ink, paddingHorizontal: SIDE, paddingBottom: 2 },
  /** One panel of such a group. */
  panel: { marginHorizontal: SIDE, marginTop: 12, padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  lead: { ...voice.card, color: brand.ink },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  question: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, marginTop: 20 },
  input: {
    fontSize: 16, letterSpacing: -0.2, minHeight: 54, color: brand.ink, borderWidth: 1, borderColor: EDGE,
    borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14, marginTop: 14, backgroundColor: brand.paper,
  },
} as const satisfies Record<string, ViewStyle | TextStyle>;

/** The top of a panel: an icon and a strong name, or a name alone. */
export function PanelLead({ icon: Icon, title, tone = brand.ink, header = true }: { icon?: LucideIcon; title: string; tone?: string; header?: boolean }) {
  return (
    <View style={k.lead}>
      {Icon ? <Icon size={25} strokeWidth={2.1} color={tone} /> : null}
      <Text accessibilityRole={header ? 'header' : undefined} style={[planCard.lead, k.leadText]}>{title}</Text>
    </View>
  );
}

/** One of several answers. The chosen one is ink, so that it does not depend on a tint. */
export function Choice({ label, on, onPress, testID, disabled, accessibilityLabel }: {
  label: string; on: boolean; onPress: () => void; testID?: string; disabled?: boolean; accessibilityLabel?: string;
}) {
  return (
    <Pressable
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ selected: on, ...(disabled === undefined ? null : { disabled }) }} aria-pressed={on}
      style={({ pressed }) => [k.choice, on && k.choiceOn, disabled && k.off, pressed && k.pressed]}
    >
      <Text style={[k.choiceText, on && k.onInk]}>{label}</Text>
    </Pressable>
  );
}

/** A row of choices that wraps. */
export function Choices({ children }: { children: React.ReactNode }) {
  return <View style={planCard.choices}>{children}</View>;
}

/** `ink` sends or begins something, `paper` is every other way on. The one orange button of a view belongs to its page. */
export function PlanButton({ label, onPress, icon: Icon, tone = 'paper', wide, busy, disabled, testID, accessibilityLabel, style }: {
  label: string; onPress: () => void; icon?: LucideIcon; tone?: 'ink' | 'paper' | 'soft'; /** As wide as its panel. */ wide?: boolean;
  busy?: boolean; disabled?: boolean; testID?: string; accessibilityLabel?: string; style?: StyleProp<ViewStyle>;
}) {
  const ink = tone === 'ink' ? brand.paper : brand.ink;
  return (
    <Pressable
      onPress={onPress} disabled={disabled} testID={testID}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled, ...(busy === undefined ? null : { busy }) }}
      style={({ pressed }) => [k.button, k[tone], wide && k.wide, disabled && !busy && k.off, pressed && k.pressed, style]}
    >
      {busy ? <ActivityIndicator size="small" color={ink} /> : Icon ? <Icon size={19} strokeWidth={2.3} color={ink} /> : null}
      <Text style={[k.buttonText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

/** A field on a soft panel. */
export function PlanField({ style, ...input }: TextInputProps) {
  return <TextInput placeholderTextColor={brand.secondary} {...input} style={[planCard.input, style]} />;
}

/** What became of it: kept, or not. */
export function Outcome({ kept, children, testID, alert }: { kept?: boolean; children: React.ReactNode; testID?: string; alert?: boolean }) {
  const Icon = kept ? CheckCircle2 : AlertTriangle;
  return (
    <View style={k.outcome}>
      <Icon size={20} strokeWidth={2.3} color={kept ? color.success : brand.strong} style={k.outcomeIcon} />
      <Text testID={testID} accessibilityRole={alert ? 'alert' : undefined} style={[k.outcomeText, { color: kept ? color.success : brand.strong }]}>{children}</Text>
    </View>
  );
}

/** A card whose answer could not be had. It stays, and says so: a card that is gone reads like a card with nothing to report. */
export function PlanOutage({ title, detail, onRetry, retryLabel = 'Try again', retryA11y, retryTestID, testID, alert }: {
  title: string; detail?: string; onRetry?: () => void; retryLabel?: string; retryA11y?: string; retryTestID?: string; testID?: string; alert?: boolean;
}) {
  return (
    <View style={planCard.panel} testID={testID}>
      <View style={k.lead}>
        <CloudOff size={25} strokeWidth={2.1} color={brand.ink} />
        <Text accessibilityRole={alert ? 'alert' : undefined} style={[planCard.lead, k.leadText]}>{title}</Text>
      </View>
      {detail ? <Text style={[planCard.body, k.outageText]}>{detail}</Text> : null}
      {onRetry ? <PlanButton label={retryLabel} onPress={onRetry} testID={retryTestID} accessibilityLabel={retryA11y} style={k.retry} /> : null}
    </View>
  );
}

const k = StyleSheet.create({
  lead: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  leadText: { flex: 1 },
  choice: { maxWidth: '100%', minHeight: 48, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, justifyContent: 'center', backgroundColor: brand.paper },
  choiceOn: { backgroundColor: brand.ink },
  choiceText: { ...voice.button, color: brand.ink },
  onInk: { color: brand.paper },
  button: {
    alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    minHeight: 48, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 12,
  },
  ink: { backgroundColor: brand.ink },
  paper: { backgroundColor: brand.paper },
  soft: { backgroundColor: brand.soft },
  wide: { alignSelf: 'stretch', minHeight: 54, borderRadius: 27 },
  buttonText: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },
  outcome: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginTop: 14 },
  outcomeIcon: { marginTop: 1 },
  outcomeText: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2 },
  outageText: { marginTop: 8 },
  retry: { marginTop: 16 },
});
