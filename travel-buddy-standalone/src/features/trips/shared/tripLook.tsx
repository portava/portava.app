/**
 * The look of everything on a trip's page.
 *
 * The page carries some thirty cards of as many features. They share one set of styles, so that they read as one trip and
 * not as thirty boxes: a quiet panel without an edge (`tripCard`), the same panel in ink for what matters right now
 * (`tripCardInk`), and rows straight on the page (`open`). A card spreads the set into its own StyleSheet and adds what
 * only it needs.
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { CityPhoto } from '../../../components/ui/CityPhoto.tsx';
import type { SceneName } from '../../../lib/visuals/cityPhotos.ts';

/** The margin at both sides of the page. */
export const SIDE = 20;

type Set = Record<string, ViewStyle | TextStyle>;

const row = { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingHorizontal: 20, paddingVertical: 12 } as const;
const button = {
  alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  minHeight: 44, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10,
} as const;

export const tripCard = {
  /** A card with more air says paddingVertical and paddingHorizontal: `padding` alone loses to the one here. */
  wrap: { marginHorizontal: SIDE, marginTop: 12, paddingVertical: 10, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  /** Rows straight on the page, under a heading of their own. */
  open: { marginHorizontal: 0, marginTop: 20, paddingVertical: 0, borderRadius: 0, backgroundColor: 'transparent' },
  /** Something is wrong, or needs an answer. */
  wrapAlarm: { backgroundColor: brand.tint },
  row,
  pad: { paddingHorizontal: 20, paddingVertical: 8 },
  heading: { ...voice.card, color: brand.ink, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  detail: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, marginTop: 3 },
  link: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.strong },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12 },
  button: { ...button, backgroundColor: brand.paper },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flexShrink: 1 },
  buttonInk: { backgroundColor: brand.ink },
  buttonInkText: { color: brand.paper },
  buttonMain: { backgroundColor: brand.orange },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  /** Between two rows of a panel. */
  rule: { borderTopWidth: 1, borderTopColor: brand.line },
} as const satisfies Set;

/** The same on ink. `ink` is for the one panel of a chapter that is about this moment. */
export const tripCardInk = {
  ...tripCard,
  wrap: { ...tripCard.wrap, backgroundColor: brand.ink },
  wrapAlarm: { backgroundColor: brand.dark },
  heading: { ...tripCard.heading, color: brand.paper },
  title: { ...tripCard.title, color: brand.paper },
  body: { ...tripCard.body, color: brand.paper },
  detail: { ...tripCard.detail, color: brand.onInk },
  link: { ...tripCard.link, color: brand.accent },
  button: { ...button, backgroundColor: brand.inkLine },
  buttonText: { ...tripCard.buttonText, color: brand.paper },
  rule: { borderTopWidth: 1, borderTopColor: brand.inkLine },
} as const satisfies Set;

/** A switch, with the same colours as in the settings. A browser would draw its thumb green. */
export const switchLook = {
  trackColor: { true: brand.orange, false: '#85858D' }, ios_backgroundColor: '#85858D',
  ...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : null),
};

/** A chapter of the trip: its name in the largest print of the page after the name of the trip. */
export function Chapter({ title, note, children }: {
  title: string;
  /** One quiet line under it. */
  note?: string | null;
  /** At its right: the one action of the chapter. */
  children?: React.ReactNode;
}) {
  return (
    <View style={s.chapter}>
      <View style={s.words}>
        <Text accessibilityRole="header" style={s.name}>{title}</Text>
        {note ? <Text style={s.note}>{note}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** A chapter that opens on a photograph. Its actions lie on the picture. */
export function PhotoChapter({ title, note, city, scene, children }: {
  title: string; note?: string | null; city?: string | null; scene?: SceneName; children?: React.ReactNode;
}) {
  return (
    <View style={s.photoRoom}>
      <CityPhoto city={city} scene={scene} shade="foot" width={900} height={640} style={s.photo}>
        <Text accessibilityRole="header" style={[s.name, s.onPhoto]}>{title}</Text>
        {note ? <Text style={[s.note, s.noteOnPhoto]}>{note}</Text> : null}
        {children ? <View style={s.photoActions}>{children}</View> : null}
      </CityPhoto>
    </View>
  );
}

/** A way to somewhere else: an icon, what it is, one line about it. */
export function TripRow({ icon: Icon, title, detail, last, children, style, ...press }: Omit<PressableProps, 'children' | 'style'> & {
  icon: LucideIcon; title: string; detail?: string | null; /** No line below it. */ last?: boolean; /** In the place of the arrow. */ children?: React.ReactNode; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable accessibilityRole="button" {...press} style={({ pressed }) => [s.way, !last && s.wayLine, press.disabled && { opacity: 0.6 }, style, pressed && s.pressed]}>
      <Icon size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={s.wayWords}>
        <Text style={tripCard.title}>{title}</Text>
        {detail ? <Text style={tripCard.detail}>{detail}</Text> : null}
      </View>
      {children ?? <ChevronRight size={22} strokeWidth={2.2} color={brand.secondary} />}
    </Pressable>
  );
}

/**
 * The place of a card whose answer is on its way. It stands still: a dozen of them can be waiting at once, and a page on
 * which everything pulses says that something is wrong.
 */
export function CardWaiting({ testID, label, style }: { testID?: string; /** Said by a screen reader, where one is needed. */ label?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[tripCard.wrap, s.waiting, style]} testID={testID}
      {...(label ? { accessible: true, accessibilityRole: 'progressbar' as const, accessibilityLabel: label } : null)}>
      <View style={[s.bar, { width: '44%', height: 20 }]} />
      <View style={[s.bar, { width: '78%' }]} />
    </View>
  );
}

const s = StyleSheet.create({
  chapter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12, paddingHorizontal: SIDE, marginTop: 52, marginBottom: 4 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  name: { ...displayText(40), color: brand.ink },
  note: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, marginTop: 6 },
  photoRoom: { marginTop: 52, paddingHorizontal: 12 },
  photo: { borderRadius: corner.card + 4, minHeight: 250, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 96, paddingBottom: 20 },
  onPhoto: { color: brand.paper },
  noteOnPhoto: { color: brand.paper },
  photoActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  way: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 68, marginHorizontal: SIDE, paddingVertical: 14 },
  wayLine: { borderBottomWidth: 1, borderBottomColor: brand.line },
  wayWords: { flex: 1 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  waiting: { paddingHorizontal: 20, paddingVertical: 22, gap: 12 },
  bar: { height: 14, borderRadius: 7, backgroundColor: brand.line },
});
