/** The frame of a form in steps: the slim line that shows how far it is, one large question, and the bar with the main button. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Camera, ChevronRight, MapPin, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, fitDisplay } from '../../theme/brand.ts';
import { SettingsSwitch } from '../settings/SettingsUI.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { SwitchMark, choice } from '../ui/formKit.tsx';
import { spokenValue } from '../../lib/spokenValue.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PAGE_EDGE } from './EventKit.tsx';
import { EventPhoto } from './EventPhoto.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** How far the form is. `at` counts from 0. */
export function StepProgress({ at, of, name }: { at: number; of: number; name: string }) {
  return (
    <View style={s.progress}>
      <View style={s.track} aria-hidden><View style={[s.done, { width: `${((at + 1) / of) * 100}%` }]} /></View>
      <View style={s.where}>
        <Text style={s.count}>Step {at + 1} of {of}</Text>
        <Text style={s.name} numberOfLines={1}>{name}</Text>
      </View>
    </View>
  );
}

/** What this step asks. */
export function StepQuestion({ lead, accent, children }: { lead: string; accent: string; children?: React.ReactNode }) {
  const { width, fontScale } = useWindowDimensions();
  return (
    <View style={s.question}>
      <TiltHeading lead={lead} accent={accent} accentColor={brand.strong} size={fitDisplay([lead, accent], Math.min(width, 720) - 2 * PAGE_EDGE, 46, 32) / Math.max(1, fontScale)} />
      {children ? <Text style={s.hint}>{children}</Text> : null}
    </View>
  );
}

/** The bar at the foot, in the flow of the page so that it stands above the keyboard. What stops the form is said right above its buttons. */
export function StepFoot({ bottom, error, children }: { bottom: number; error?: string | null; children: React.ReactNode }) {
  return (
    <View style={[s.foot, { paddingBottom: bottom + 12 }]}>
      <View style={s.footBody}>
        {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{error}</Text> : null}
        <View style={s.footRow}>{children}</View>
      </View>
    </View>
  );
}

/** Something that is on or off, with what it does. */
export function SwitchRow({ title, note, value, onChange, testID }: { title: string; note?: string; value: boolean; onChange: (value: boolean) => void; testID?: string }) {
  return (
    <View style={s.switchRow}>
      <View style={s.switchWords}>
        <Text style={s.switchTitle}>{title}</Text>
        {note ? <Text style={s.switchNote}>{note}</Text> : null}
      </View>
      <SettingsSwitch accessibilityLabel={title} value={value} onValueChange={onChange} testID={testID} />
    </View>
  );
}

/** The same, where the whole row is the switch. */
export function SwitchLine({ title, note, value, onToggle }: { title: string; note?: string; value: boolean; onToggle: () => void }) {
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={title} accessibilityState={{ checked: value }} {...webState({ checked: value }, 'switch')} accessibilityValue={spokenValue(note)} onPress={onToggle} style={({ pressed }) => [s.switchRow, pressed && choice.pressed]}>
      <View style={s.switchWords}>
        <Text style={s.switchTitle}>{title}</Text>
        {note ? <Text style={s.switchNote}>{note}</Text> : null}
      </View>
      <SwitchMark on={value} />
    </Pressable>
  );
}

/** A day or an hour to pick, printed large once it is there. */
export function WhenTile({ icon: Icon, value, empty, label, onPress, wrong }: { icon: LucideIcon; value: string | null; empty: string; label: string; onPress: () => void; wrong?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.when, wrong && s.wrong, pressed && choice.pressed]}>
      <Icon size={22} color={brand.ink} strokeWidth={2.2} />
      <Text style={[s.whenText, !value && s.whenEmpty]} numberOfLines={2}>{value ?? empty}</Text>
    </Pressable>
  );
}

/** Where it is: a search box until a place is picked, and then that place on a picture of its city. */
export function PlaceButton({ name, city, empty, onPress, wrong }: { name: string; city: string; empty: string; onPress: () => void; wrong?: boolean }) {
  if (!name) {
    return (
      <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.placeEmpty, wrong && s.wrong, pressed && choice.pressed]}>
        <MapPin size={24} color={brand.ink} strokeWidth={2.2} />
        <Text style={s.placeAsk}>{empty}</Text>
        <ChevronRight size={22} color={brand.ink} strokeWidth={2.2} />
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress} style={({ pressed }) => [s.place, wrong && s.wrong, pressed && choice.pressed]}>
      <CityPhoto city={city} shade="hero" width={800} height={520} style={s.placePhoto}>
        <View style={s.placeChange}><Text style={s.placeChangeText}>Change</Text></View>
        <Text style={s.placeName}>{name}</Text>
      </CityPhoto>
    </Pressable>
  );
}

/** One line of what is going to be published. */
export function Fact({ icon: Icon, children, lines }: { icon: LucideIcon; children: React.ReactNode; lines?: number }) {
  return (
    <View style={s.fact}>
      <Icon size={21} color={brand.ink} strokeWidth={2.2} />
      <Text style={s.factText} numberOfLines={lines}>{children}</Text>
    </View>
  );
}

/** A remark on what was chosen. */
export function Remark({ icon: Icon, children }: { icon?: LucideIcon; children: React.ReactNode }) {
  return (
    <View style={s.remark}>
      {Icon ? <Icon size={20} color={brand.ink} strokeWidth={2.2} /> : null}
      <View style={s.remarkWords}>{typeof children === 'string' ? <Text style={s.remarkText}>{children}</Text> : children}</View>
    </View>
  );
}
export const remarkText = { fontSize: 15, lineHeight: 21, fontWeight: '500', letterSpacing: -0.2, color: brand.ink } as const;

/** Where the cover goes: the picture that stands in for it, and how to add one. */
export function CoverEmpty({ category, text, note }: { category?: string | null; text: string; note?: string }) {
  return (
    <EventPhoto category={category} shade="even" style={s.coverEmpty} width={600}>
      <Camera size={34} color={brand.paper} strokeWidth={2} />
      <Text style={s.coverText}>{text}</Text>
      {note ? <Text style={s.coverNote}>{note}</Text> : null}
    </EventPhoto>
  );
}

/** Over a cover that is on its way to the server. */
export function CoverBusy() {
  return (
    <View style={s.coverBusy}>
      <ActivityIndicator color={brand.paper} />
      <Text style={s.coverText}>Uploading…</Text>
    </View>
  );
}

const s = StyleSheet.create({
  coverEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 16 },
  coverBusy: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.62)', alignItems: 'center', justifyContent: 'center', gap: 6 },
  coverText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.paper, textAlign: 'center', marginTop: 4 },
  coverNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.paper, textAlign: 'center' },
  progress: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 8, paddingBottom: 10, gap: 10 },
  track: { height: 5, borderRadius: 3, backgroundColor: brand.line, overflow: 'hidden' },
  done: { height: 5, borderRadius: 3, backgroundColor: brand.orange },
  where: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  count: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, fontVariant: ['tabular-nums'] },
  name: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, flexShrink: 1 },
  question: { gap: 8, marginBottom: 4 },
  hint: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.secondary },
  foot: { backgroundColor: brand.paper, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: brand.line },
  footBody: { width: '100%', maxWidth: 688, alignSelf: 'center', gap: 12 },
  footRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  error: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: '#B3261E', paddingHorizontal: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, borderRadius: 22, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 15 },
  switchWords: { flex: 1, gap: 2 },
  switchTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  switchNote: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: '#5D5D64' },
  when: { alignSelf: 'stretch', flexGrow: 1, flexBasis: 130, minHeight: 104, borderRadius: 22, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.soft, padding: 16, justifyContent: 'space-between', gap: 12 },
  wrong: { borderColor: '#B3261E' },
  whenText: { fontSize: 20, lineHeight: 25, fontWeight: '800', letterSpacing: -0.7, color: brand.ink, fontVariant: ['tabular-nums'] },
  whenEmpty: { fontSize: 19, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.secondary },
  place: { borderRadius: corner.tile, overflow: 'hidden' },
  placePhoto: { minHeight: 210, justifyContent: 'space-between', padding: 18, gap: 40 },
  placeName: { ...displayText(31), color: brand.paper },
  placeChange: { alignSelf: 'flex-end', borderRadius: 20, backgroundColor: brand.paper, paddingHorizontal: 16, paddingVertical: 9 },
  placeChangeText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  placeEmpty: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 84, borderRadius: 22, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 14 },
  placeAsk: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.35, color: '#5D5D64' },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 11, borderTopWidth: 1, borderTopColor: brand.line },
  factText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  remark: { flexDirection: 'row', gap: 12, borderRadius: 20, backgroundColor: brand.tint, paddingHorizontal: 18, paddingVertical: 15 },
  remarkWords: { flex: 1, gap: 8 },
  remarkText,
});
