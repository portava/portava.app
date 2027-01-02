/** The parts of a Telegraph page that is not a conversation: its head, its panels, its buttons and its choices. */
import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, View, type AccessibilityValue, type StyleProp, type SwitchProps, type ViewStyle } from 'react-native';
import { ArrowLeft, Check, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText } from '../../../theme/brand.ts';
import { icon } from '../../../theme/tokens.ts';
import { useTelegraphPalette, useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { FrontStatusBar } from '../../../components/ui/FrontStatusBar.tsx';
import { pressedLook, say } from './look.ts';
import { RoundButton } from './RoundButton.tsx'; import { WebSwitchStyle, webSwitch } from '../../../components/ui/webSwitch.tsx'; import { webState } from '../../../lib/spokenOnWeb.ts';

/** The app is paper and its clock is dark. Telegraph follows the phone's scheme, and on its dark pages that clock could not be read. */
export function TelegraphClock() {
  return useTelegraphPalette().scheme === 'dark' ? <FrontStatusBar style="light" /> : null;
}

/** The way back and the name of the page, large and calm. */
export function PageHead({ title, onBack }: { title: string; onBack: () => void }) {
  const { palette, styles: s } = useTelegraphTheme(makePageLook);
  return (
    <View style={s.head}>
      <TelegraphClock />
      <RoundButton accessibilityLabel="Back" onPress={onBack}><ArrowLeft size={21} strokeWidth={2.3} color={palette.recvText} /></RoundButton>
      <Text accessibilityRole="header" style={s.pageTitle}>{title}</Text>
    </View>
  );
}

/** `main` is the one thing to do on the page. `quiet` stands on paper, `raised` on a soft panel. */
export function PageButton({ label, onPress, disabled = false, busy = false, tone = 'quiet', Icon, accessibilityLabel, testID, style }: {
  label: string; onPress: () => void; disabled?: boolean; busy?: boolean; tone?: 'main' | 'quiet' | 'raised' | 'danger';
  Icon?: LucideIcon; accessibilityLabel?: string; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const { palette, styles: s } = useTelegraphTheme(makePageLook);
  const ink = tone === 'main' ? palette.mainOn : tone === 'danger' ? palette.danger : palette.recvText;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled, busy }} {...webState({ busy })} disabled={disabled} onPress={onPress} testID={testID}
      style={({ pressed }) => [s.button, tone === 'main' ? s.main : tone === 'quiet' ? s.quiet : s.raised, disabled && !busy && s.off, pressed && pressedLook, style]}>
      {busy ? <ActivityIndicator size="small" color={ink} /> : Icon ? <Icon size={19} strokeWidth={2.3} color={ink} /> : null}
      <Text style={[s.buttonText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

/** One of several things to choose. The mark is round for one, square for many; the words never carry it. */
export function ChoiceRow({ label, sub, role = 'radio', checked, disabled, onPress, accessibilityLabel, accessibilityValue, onPanel, testID }: {
  label: string; sub?: string | null; role?: 'radio' | 'checkbox'; checked: boolean; disabled?: boolean; onPress: () => void;
  accessibilityLabel?: string; accessibilityValue?: AccessibilityValue; /** The row lies on a soft panel, not on paper. */ onPanel?: boolean; testID?: string;
}) {
  const { palette, styles: s } = useTelegraphTheme(makePageLook);
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? label} accessibilityValue={accessibilityValue ?? spokenValue(sub)} accessibilityState={{ checked, disabled }} {...webState({ checked }, role)}
      disabled={disabled} onPress={onPress} testID={testID}
      style={({ pressed }) => [s.choice, onPanel && s.choiceRaised, checked && s.choiceOn, disabled && !checked && s.off, pressed && pressedLook]}>
      <View style={s.choiceWords}>
        <Text style={s.choiceLabel}>{label}</Text>
        {sub ? <Text style={s.small}>{sub}</Text> : null}
      </View>
      <View style={[s.mark, role === 'checkbox' && s.markSquare, checked && s.markOn]}>
        {checked ? <Check size={14} strokeWidth={3.4} color={palette.mainOn} /> : null}
      </View>
    </Pressable>
  );
}

/** A browser asks for the knob of a switched on Switch by a name of its own, and paints it green without it. */
export const webKnob = (knob: string) => (Platform.OS === 'web' ? { activeThumbColor: knob } : null);

/** An ordinary switch of Telegraph is ink: its orange belongs to safety alone. `onPaper`: the page is paper in both schemes. Its name must hold the words beside it. */
export function InkSwitch({ onPaper, accessibilityLabel, accessibilityState, ...props }: SwitchProps & { accessibilityLabel: string; onPaper?: boolean }) {
  const palette = useTelegraphPalette();
  const dark = palette.scheme === 'dark' && !onPaper;
  const off = dark ? '#4A4A52' : '#D3D4DA';
  const knob = dark && props.value ? palette.mainOn : '#FFFFFF';
  return <><WebSwitchStyle /><Switch accessibilityLabel={accessibilityLabel} accessibilityState={{ checked: !!props.value, disabled: !!props.disabled, ...accessibilityState }} trackColor={{ true: dark ? palette.main : brand.ink, false: off }} ios_backgroundColor={off} thumbColor={knob} {...webKnob(knob)} {...webSwitch} {...props} /></>;
}

export const makePageLook = (p: TelegraphPalette) => StyleSheet.create({
  page: { flex: 1, backgroundColor: p.surface },
  /** On a wide window the page stays a column to read. */
  column: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  head: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 6, gap: 16, alignItems: 'flex-start' },
  pageTitle: { ...displayText(34), color: p.recvText },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 10, gap: 16 },
  panel: { backgroundColor: p.soft, borderRadius: corner.card, padding: 18, gap: 14 },
  heading: { ...say.title, fontSize: 21, lineHeight: 25, color: p.recvText },
  title: { ...say.name, color: p.recvText },
  words: { ...say.body, fontSize: 16, lineHeight: 23, color: p.recvText },
  quietWords: { ...say.body, color: p.mute },
  small: { ...say.small, color: p.mute },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, minHeight: 48 },
  rowWords: { ...say.label, color: p.recvText, flex: 1, minWidth: 0 },
  field: { ...say.words, lineHeight: undefined, minHeight: 54, color: p.recvText, backgroundColor: p.soft, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 14, textAlign: 'auto' },
  fieldRaised: { backgroundColor: p.surfaceRaised },
  button: { minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 22, paddingVertical: 13 },
  main: { minHeight: 54, borderRadius: 27, backgroundColor: p.main },
  quiet: { backgroundColor: p.soft },
  raised: { backgroundColor: p.surfaceRaised },
  off: { opacity: 0.45 },
  buttonText: { ...say.button, fontSize: 16, lineHeight: 20, textAlign: 'center', flexShrink: 1 },
  choice: { minHeight: 56, borderRadius: 20, borderWidth: 2, borderColor: p.soft, backgroundColor: p.soft, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 11 },
  choiceRaised: { backgroundColor: p.surfaceRaised, borderColor: p.surfaceRaised },
  choiceOn: { borderColor: p.main },
  choiceWords: { flex: 1, minWidth: 0, gap: 2 },
  choiceLabel: { ...say.label, color: p.recvText },
  mark: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: p.mute, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  markSquare: { borderRadius: 8 },
  markOn: { backgroundColor: p.main, borderColor: p.main },
  person: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 6 },
  personName: { ...say.name, color: p.recvText, flex: 1, minWidth: 0 },
});
