/**
 * The forms around a booking (asking for a Buddy, the waiting list, a fixed appointment, a review, a refund): one calm
 * column, the city as a photograph, large questions, and the one button of the page in a bar above the keyboard.
 */
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronDown, MapPin, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { FieldLabel, TextField, fieldBox } from '../settings/SettingsUI.tsx';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { widthOf } from '../rentBuddy/widthOf.ts';
import { PAD, column, lastWord, lineSize } from './BookingKit.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** The page: its header, the questions, and the bar at the foot. */
export function FormPage({ header, foot, children }: React.PropsWithChildren<{ header: React.ReactNode; foot?: React.ReactNode }>) {
  const { bottom } = useSafeAreaInsets();
  return (
    <KeyboardSafeScrollView style={s.page}>
      {header}
      <FormScrollView style={s.scroll} contentContainerStyle={[column, s.body, { paddingBottom: (foot ? 0 : bottom) + 36 }]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {children}
      </FormScrollView>
      {foot ? <View style={[s.foot, { paddingBottom: bottom + 12 }]}><View style={[column, s.footIn]}>{foot}</View></View> : null}
    </KeyboardSafeScrollView>
  );
}

/** A question of the form in large print, what it is for, and the way to answer it. */
export function Question({ title, hint, right, children }: React.PropsWithChildren<{ title: string; hint?: string; right?: React.ReactNode }>) {
  return (
    <View style={s.question}>
      <View style={s.titleRow}><Text style={s.title}>{title}</Text>{right}</View>
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
      {children}
    </View>
  );
}

/** One of a few, or several of them. What is chosen is ink. */
export function Choices<T extends string | number>({ options, chosen, onPick, paper }: { options: readonly { key: T; label: string }[]; chosen: T | readonly T[] | null; onPick: (key: T) => void; /** On a soft panel. */ paper?: boolean }) {
  return (
    <View style={s.choices}>
      {options.map(({ key, label }) => {
        const on = Array.isArray(chosen) ? chosen.includes(key) : key === chosen;
        return (
          <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={() => onPick(key)} style={({ pressed }) => [s.choice, paper && s.choicePaper, on && s.choiceOn, pressed && s.pressed]}>
            <Text style={[s.choiceText, on && s.choiceTextOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A field in a panel. `label` stands above it and names it; without one the words before the field ask already. */
export function FieldBox({ label, ...field }: TextInputProps & { label?: string }) {
  const box = <TextField accessibilityLabel={label} {...field} />;
  return label ? <View style={s.field}><FieldLabel>{label}</FieldLabel>{box}</View> : box;
}

/** A field that is answered in a sheet: a day, an hour, a place. */
export function PickField({ icon: Icon, value, empty, onPress, style }: { icon: LucideIcon; value: string | null; empty: string; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [fieldBox, s.pick, pressed && s.pressed, style]}>
      <Icon size={21} strokeWidth={2.2} color={brand.ink} />
      <Text style={[s.pickText, !value && s.pickEmpty]}>{value ?? empty}</Text>
      <ChevronDown size={20} strokeWidth={2.3} color={brand.ink} />
    </Pressable>
  );
}

/** Where it is about: orange until a city is chosen, and the photograph of that city from then on. */
export function CityField({ city, empty, onPress }: { city: string; empty: string; onPress: () => void }) {
  const [width, setWidth] = useState(335);
  const { fontScale } = useWindowDimensions();
  const said = city.trim(), size = lineSize([said || empty], width - 48, fontScale, said ? 48 : 30, 24);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${city || empty}${said ? ', change city' : ''}`} onPress={onPress} onLayout={widthOf(setWidth)} style={({ pressed }) => [s.city, said ? s.cityChosen : null, pressed && s.pressed]}>
      {said ? <CityPhoto city={said} shade="foot" style={StyleSheet.absoluteFill} width={720} height={420} /> : null}
      <View style={[s.cityMark, said ? s.cityMarkOn : null]}><MapPin size={24} strokeWidth={2.3} color={said ? brand.ink : brand.paper} /></View>
      <Text style={[displayText(size), { color: said ? brand.paper : brand.ink }]}>{city || empty}</Text>
    </Pressable>
  );
}

/** The one button of the page. While something is missing it says so in words that can be read. */
export function FootButton({ label, ready, busy, onPress }: { label: string; /** False: it cannot be pressed. */ ready: boolean; busy?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !ready, busy: !!busy }} {...webState({ disabled: !ready, busy: !!busy })} disabled={!ready} onPress={onPress}
      style={({ pressed }) => [s.button, (ready || busy) && s.buttonReady, pressed && s.pressed]}>
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : null}
      <Text style={[s.buttonText, !ready && !busy && s.buttonTextOff]}>{label}</Text>
    </Pressable>
  );
}

/** What came of it: a photograph up to the clock, a headline whose last word hangs, and the way on. */
export function DoneScene({ city, scene, mark, headline, action, onAction, onBack, children }: React.PropsWithChildren<{
  city?: string; scene?: SceneName; /** What has happened, on a small ticket. */ mark: string; headline: string; action: string; onAction: () => void; onBack?: () => void;
}>) {
  const { top, bottom } = useSafeAreaInsets();
  const { width: screen, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(720, screen));
  const { lead, accent } = lastWord(headline);
  // Three words of the lead fit a line of a phone; the rest wraps.
  const size = lineSize([accent, (lead ?? '').split(' ').slice(0, 2).join(' ')], width - 2 * PAD, fontScale, 60, 34);
  return (
    <View style={s.done}>
      <FrontStatusBar style="light" />
      <CityPhoto city={city} scene={scene} shade="hero" style={StyleSheet.absoluteFill} />
      {/* So much is read here that the photograph is held back by one more even shade. */}
      <View style={[StyleSheet.absoluteFill, s.doneShade]} pointerEvents="none" />
      <ScrollView contentContainerStyle={[column, s.doneBody, { paddingTop: top + 8, paddingBottom: bottom + 24 }]} onLayout={(e) => widthOf(setWidth)(e)}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} hitSlop={8} style={({ pressed }) => [s.doneBack, pressed && s.pressed]}>
            <ArrowLeft size={22} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        ) : null}
        <View style={s.doneRoom} />
        <View style={s.mark}><Text style={s.markText}>{mark}</Text></View>
        <TiltHeading lead={lead} accent={accent} size={size} color={brand.paper} accentColor={brand.accent} />
        <View style={s.doneWords}>{children}</View>
        <Pressable accessibilityRole="button" onPress={onAction} style={({ pressed }) => [s.button, s.buttonReady, pressed && s.pressed]}><Text style={s.buttonText}>{action}</Text></Pressable>
      </ScrollView>
    </View>
  );
}

/** The words of a DoneScene. */
export function DoneWords({ children, strong }: React.PropsWithChildren<{ strong?: boolean }>) {
  return <Text style={[s.doneText, strong && s.doneStrong]}>{children}</Text>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  scroll: { flex: 1 },
  body: { paddingHorizontal: PAD, paddingTop: 12, gap: 34 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  foot: {
    paddingTop: 12, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footIn: { paddingHorizontal: PAD, gap: 12 },

  question: { gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...voice.card, color: brand.ink, flexShrink: 1 },
  hint: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: '#5E5E65', marginTop: -6 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { maxWidth: '100%', minHeight: 48, minWidth: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 11, backgroundColor: brand.soft },
  choicePaper: { backgroundColor: brand.paper },
  choiceOn: { backgroundColor: brand.ink },
  choiceText: { textAlign: 'center', fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  choiceTextOn: { color: brand.paper },
  field: { gap: 7 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 58 },
  pickText: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flex: 1 },
  pickEmpty: { fontWeight: '500', color: brand.secondary },

  city: { minHeight: 148, borderRadius: corner.card, padding: 22, gap: 18, justifyContent: 'space-between', overflow: 'hidden', backgroundColor: brand.orange },
  cityChosen: { minHeight: 214, backgroundColor: brand.ink },
  cityMark: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  cityMarkOn: { backgroundColor: brand.paper },

  button: { flexDirection: 'row', gap: 10, minHeight: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 29, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: brand.soft },
  buttonReady: { backgroundColor: brand.orange },
  buttonText: { ...voice.button, fontSize: 17, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  buttonTextOff: { color: '#5E5E65' },

  done: { flex: 1, backgroundColor: brand.ink },
  doneShade: { backgroundColor: 'rgba(20,20,22,0.34)' },
  doneBody: { flexGrow: 1, paddingHorizontal: PAD },
  doneBack: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  doneRoom: { flex: 1, minHeight: 60 },
  mark: { alignSelf: 'flex-start', borderRadius: 17, paddingHorizontal: 15, paddingVertical: 8, marginBottom: 14, backgroundColor: brand.orange },
  markText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  doneWords: { gap: 12, marginTop: 10, marginBottom: 26 },
  doneText: { fontSize: 17, lineHeight: 25, fontWeight: '500', letterSpacing: -0.3, color: brand.paper },
  doneStrong: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.45 },
});
