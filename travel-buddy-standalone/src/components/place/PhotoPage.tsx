/**
 * The page of one thing that has a picture: a place, a city, a gem, a trail.
 * The photograph lies under the clock, the name on it is the largest print there is and its last word hangs, the round
 * buttons float, and the one main action stays in reach at the foot. Once the photograph has left, the bar turns white
 * and carries the name in small.
 */
import React, { createContext, useContext, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronRight, type LucideIcon } from 'lucide-react-native';
import { brand, corner, displayWidth, voice } from '../../theme/brand.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';
import { avatar } from '../../theme/tokens.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { CachedImage } from '../CachedImage.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { useHeroClock } from '../trips/PageHero.tsx';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** What stands left and right of every page, and the widest a column gets. */
export const EDGE = 20, COLUMN = 720;

/** The name in two: what holds still, and the last word, which hangs. */
export function hangLast(name: string): { lead?: string; accent: string } {
  const words = name.trim().split(/\s+/);
  const accent = words.pop() ?? '';
  return { lead: words.length ? words.join(' ') : undefined, accent };
}

/** How many lines these words take at this size, broken where a Text breaks them. */
function linesOf(words: string, size: number, width: number): number {
  let lines = 1, used = 0;
  for (const word of words.split(/\s+/)) {
    const wide = displayWidth(word) * size;
    if (used > 0 && used + 0.27 * size + wide > width) { lines += 1; used = wide; } else used += (used > 0 ? 0.27 * size : 0) + wide;
  }
  return lines;
}

/** The largest size at which the longest word fits its line and the name stays within `most` lines. */
export function nameSize(name: string, width: number, max = 66, most = 3, min = 28): number {
  const { lead, accent } = hangLast(name), longest = Math.max(...name.trim().split(/\s+/).map(displayWidth));
  for (let size = max; size > min; size -= 2) {
    if (longest * size <= width && displayWidth(accent) * size <= width && (lead ? linesOf(lead, size, width) : 0) + 1 <= most) return size;
  }
  return min;
}

/** Whether the photograph has left: the round buttons are white on it, and quiet on the white bar. */
const OnPaper = createContext(false);

/** A round button that floats on the photograph. */
export function PhotoButton({ icon: Icon, label, onPress, on, busy, disabled, testID, selected, hint, soft }: {
  icon: LucideIcon; label: string; onPress: () => void;
  /** On a page without a photograph. */
  soft?: boolean;
  /** It holds: saved, followed. */
  on?: boolean; busy?: boolean; disabled?: boolean; testID?: string; selected?: boolean; hint?: string;
}) {
  const paper = useContext(OnPaper) || soft;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: !!disabled, busy: !!busy, ...(selected === undefined ? null : { selected }) }} {...webState({ busy: !!busy })}
      testID={testID} onPress={onPress} disabled={disabled} hitSlop={4}
      style={({ pressed }) => [s.round, paper && s.roundOnPaper, pressed && s.pressed]}>
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Icon size={21} strokeWidth={2.3} color={brand.ink} fill={on ? brand.orange : 'none'} />}
    </Pressable>
  );
}

/** The same round ground for a button that brings its own drawing. */
export function PhotoSlot({ children }: { children: React.ReactNode }) {
  return <View style={[s.round, useContext(OnPaper) && s.roundOnPaper]}>{children}</View>;
}

interface PhotoPageProps {
  /** Stands largest on the photograph, and small in the bar once that has left. */
  name: string;
  /** The picture of the thing itself. Without one: the city's, or a scene, or the ticket of its kind. */
  photo?: string | null;
  /** Drawn in place of `photo`, for more than one picture. */
  pictures?: (width: number, height: number) => React.ReactNode;
  city?: string | null;
  scene?: SceneName;
  /** The mark on the sunset, where there is no picture at all. */
  mark?: LucideIcon;
  /** Small, over the name. */
  above?: React.ReactNode;
  /** Under the name. */
  below?: React.ReactNode;
  /** Round buttons on the right. */
  buttons?: React.ReactNode;
  onBack: () => void; backLabel?: string;
  /** Also told of every scroll. */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** The part of the window the photograph takes. */
  share?: number;
  /** Stays at the foot of the window. */
  foot?: React.ReactNode;
  children?: React.ReactNode;
  scroll?: Omit<ScrollViewProps, 'children' | 'onScroll'> & { testID?: string };
  /** The part that scrolls, for a page with a field in it. */
  Scroller?: React.ComponentType<ScrollViewProps>;
  most?: number;
}

export function PhotoPage({ name, photo, pictures, city, scene, mark: Mark, above, below, buttons, onBack, backLabel = 'Back', onScroll: next, share = 0.6, foot, children, scroll, Scroller = ScrollView, most = 4 }: PhotoPageProps) {
  const { top, bottom } = useSafeAreaInsets(), { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth >= 768 ? windowWidth - 220 : windowWidth);
  const [lost, setLost] = useState<string | null>(null);
  const { onScroll, onHeroLayout, past } = useHeroClock(next, top + BAR);
  const tall = Math.max(400, Math.min(640, height * share)), own = !pictures && photo && photo !== lost ? photo : null;
  // Where the thing has a picture of its own, the city's is not shown under it, nor in its place when it does not load: it would pass for it.
  const elsewhere = !photo && !pictures;
  const scale = Math.max(1, Math.min(fontScale, 1.5)), room = Math.min(width, COLUMN) - 2 * EDGE - 4;
  const { lead, accent } = hangLast(name), size = Math.round(nameSize(name, room / scale, width >= 700 ? 84 : 66, most));
  return (
    <View style={s.page} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <FrontStatusBar style={past ? 'dark' : 'light'} />
      {/* Before the page it lies on: the way back is the first thing a keyboard or a screen reader meets. */}
      <OnPaper.Provider value={past}>
        <View pointerEvents="box-none" style={[s.bar, { paddingTop: top + 6 }, past && s.barPaper]}>
          <View pointerEvents="box-none" style={s.barRow}>
            <PhotoButton icon={ArrowLeft} label={backLabel} onPress={onBack} />
            {past ? <Text style={s.barName} numberOfLines={1} aria-hidden>{name}</Text> : <View style={s.flex} pointerEvents="none" />}
            {buttons}
          </View>
        </View>
      </OnPaper.Provider>
      <Scroller keyboardShouldPersistTaps="handled" {...scroll} style={[s.scroll, Platform.OS === 'web' && ({ scrollPaddingTop: top + BAR } as object) /* the keyboard stops below the bar */, scroll?.style]} scrollEventThrottle={32} onScroll={onScroll}>
        <CityPhoto city={elsewhere ? city : null} scene={elsewhere && !cityPhotoUri(city) ? scene : undefined} shade={own || pictures ? 'none' : 'hero'} width={Math.min(1400, width * 2)} height={tall * 2}
          fallback={Mark ? <View style={s.mark}><View style={StyleSheet.absoluteFill}><TicketShape width={168} height={116} fill={brand.orange} tilted /></View><View><Mark size={56} strokeWidth={2} color={brand.ink} /></View></View> : undefined}
          style={[s.hero, { minHeight: tall }]}>
          {own ? <CachedImage source={{ uri: own }} thumbnailWidth={Math.min(1400, width * 2)} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setLost(own)} /> : null}
          {pictures?.(width, tall)}
          {own || pictures ? <PhotoShade shade="hero" /> : null}
          <View onLayout={onHeroLayout} style={StyleSheet.absoluteFill} pointerEvents="none" />
          <View style={[s.words, { paddingTop: top + BAR + 24 }]} pointerEvents="box-none">
            {above}
            {/* A finger on the name still turns the pictures under it. */}
            <View pointerEvents="none"><TiltHeading key={name} lead={lead} accent={accent} size={size} color={brand.paper} label={name} /></View>
            {below}
          </View>
        </CityPhoto>
        {children}
        <View style={{ height: foot ? 28 : bottom + 40 }} />
      </Scroller>
      {foot ? <View style={[s.foot, { paddingBottom: Math.max(14, bottom + 4) }]}><View style={s.footRow}>{foot}</View></View> : null}
    </View>
  );
}

/** The page before its thing is known: the room its photograph and its name will take. */
export function PhotoPageLoading({ onBack, backLabel = 'Back', share = 0.6, testID, name }: { onBack: () => void; backLabel?: string; share?: number; testID?: string; /** What kind of page it will be. */ name?: string }) {
  const { top } = useSafeAreaInsets(), { height } = useWindowDimensions();
  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      <View style={[s.bar, { paddingTop: top + 6 }]}><View style={s.barRow}><PhotoButton icon={ArrowLeft} label={backLabel} onPress={onBack} />{name ? <Text style={[s.barName, { color: brand.paper }]}>{name}</Text> : null}</View></View>
      <View testID={testID} accessible accessibilityRole="progressbar" accessibilityLabel="Loading" style={s.flex}>
        <View style={[s.hero, s.heroWait, { height: Math.max(400, Math.min(640, height * share)) }]}>
          <View style={s.words}>
            <View style={[s.bone, s.boneOnInk, { width: '34%', height: 20 }]} />
            <View style={[s.bone, s.boneOnInk, { width: '78%', height: 52 }]} />
            <View style={[s.bone, s.boneOnInk, { width: '52%', height: 52 }]} />
          </View>
        </View>
        <View style={[s.column, s.waitFacts]}>
          <View style={[s.bone, { width: 84, height: 46 }]} /><View style={[s.bone, { width: 84, height: 46 }]} /><View style={[s.bone, { width: 84, height: 46 }]} />
        </View>
        <View style={[s.column, { gap: 10, marginTop: 34 }]}>
          <View style={[s.bone, { width: '56%', height: 26 }]} /><View style={s.bone} /><View style={[s.bone, { width: '88%' }]} /><View style={[s.bone, { width: '64%' }]} />
        </View>
      </View>
    </View>
  );
}

/** A thing of its own on the page that leads on: its mark on the ticket of the logo. */
export function TicketCard({ icon: Icon, title, note, onPress, role = 'button', accessibilityLabel, testID, dark, right }: {
  icon: LucideIcon; title: string; note?: string; onPress: () => void; role?: 'button' | 'link'; accessibilityLabel?: string; testID?: string; dark?: boolean; right?: React.ReactNode;
}) {
  const most = useWordGrowth()(title, 21, 200);
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? (note ? `${title}, ${note}` : title)} testID={testID} onPress={onPress} style={({ pressed }) => [s.card, dark && s.cardDark, pressed && s.pressed]}>
      <View style={s.cardMark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={64} height={46} tilted /></View>
        <View><Icon size={25} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      <View style={s.flex}>
        <Text maxFontSizeMultiplier={most} style={[s.cardTitle, dark && { color: brand.paper }]}>{title}</Text>
        {note ? <Text style={[s.rowNote, dark && { color: brand.onInk }]}>{note}</Text> : null}
      </View>
      {right ?? <ChevronRight size={20} strokeWidth={2.2} color={dark ? brand.onInk : brand.secondary} />}
    </Pressable>
  );
}

/** To choose what the part below shows. The chosen one is ink, the others are plain words. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: readonly { key: T; label: string }[]; value: T; onChange: (key: T) => void }) {
  return (
    <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={s.tabs} contentContainerStyle={s.tabRow}>
      {tabs.map(({ key, label }) => (
        <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: key === value }} {...webState({ selected: key === value })} onPress={() => onChange(key)}
          style={({ pressed }) => [s.tab, key === value && s.tabOn, pressed && s.pressed]}>
          <Text style={[s.tabText, key === value && s.tabTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** A button within the page: quieter than the one at the foot. */
export function PillButton({ label, onPress, icon: Icon, tone = 'soft', role = 'button', accessibilityLabel, hint, busy, disabled, testID, note }: {
  label: string; onPress: () => void; icon?: LucideIcon; busy?: boolean; tone?: 'soft' | 'ink' | 'main' | 'paper'; role?: 'button' | 'link'; accessibilityLabel?: string; hint?: string;
  disabled?: boolean; testID?: string; /** Quieter, after the words. */ note?: string;
}) {
  const words = tone === 'ink' ? brand.paper : brand.ink;
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? (note ? `${label}, ${note}` : label)} accessibilityHint={hint} accessibilityState={disabled || busy !== undefined ? { disabled: !!disabled, ...(busy === undefined ? null : { busy }) } : undefined} disabled={disabled} testID={testID} onPress={onPress}
      style={({ pressed }) => [s.pill, tone === 'main' ? s.pillMain : tone === 'paper' ? s.pillPaper : s[tone], disabled && s.off, pressed && s.pressed]}>
      {Icon ? <Icon size={18} strokeWidth={2.3} color={words} /> : null}
      <Text style={[s.pillText, { color: words }]}>{label}</Text>
      {note ? <Text style={[s.pillNote, tone === 'ink' && { color: brand.onInk }]}>{note}</Text> : null}
    </Pressable>
  );
}

/** Large and plain: what a person or the app says about the thing. */
export function Words({ children, quiet, lines, testID }: { children: React.ReactNode; quiet?: boolean; lines?: number; testID?: string }) {
  return <Text style={quiet ? s.quietWords : s.words2} numberOfLines={lines} testID={testID}>{children}</Text>;
}

/** The one action a page is for, and beside it at most one other. */
export function FootButton({ label, onPress, icon: Icon, tone = 'main', role = 'button', accessibilityLabel, busy, disabled, testID, selected }: {
  label: string; onPress: () => void; icon?: LucideIcon; tone?: 'main' | 'ink' | 'soft'; role?: 'button' | 'link'; accessibilityLabel?: string;
  busy?: boolean; disabled?: boolean; testID?: string; selected?: boolean;
}) {
  const words = tone === 'ink' ? brand.paper : brand.ink;
  // On the narrowest phones the second button needs the room of its picture for its words.
  const tight = useWindowDimensions().width < 350 && tone !== 'main';
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled, busy: !!busy, ...(selected === undefined ? null : { selected }) }} {...webState({ busy: !!busy }, role)}
      testID={testID} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [s.action, s[tone], disabled && !busy && s.off, pressed && s.pressed]}>
      {busy ? <ActivityIndicator size="small" color={words} /> : Icon && !tight ? <Icon size={20} strokeWidth={2.4} color={words} /> : null}
      <Text style={[s.actionText, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

/** A part of the page under its heading. */
export function Section({ title, right, children, flush, style, testID }: {
  title?: string; right?: React.ReactNode;
  /** The content goes to the edge of the screen by itself, and in a wide window to the edge of the column. */
  flush?: boolean; children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  return (
    <View style={[s.section, style]} testID={testID}>
      {title ? <View style={[s.column, s.head]}><Text accessibilityRole="header" style={s.title}>{title}</Text>{right}</View> : null}
      {flush ? <View style={s.flush}>{children}</View> : <View style={s.column}>{children}</View>}
    </View>
  );
}

export interface Fact { value: string; label: string; spoken?: string; testID?: string }

/** What decides, in large plain print: is it open, what does it cost, how good is it. Only what is known. */
export function Facts({ facts, children }: { facts: readonly Fact[]; children?: React.ReactNode }) {
  if (facts.length === 0 && !children) return null;
  return (
    <View style={[s.column, s.facts]}>
      {facts.map(fact => (
        <View key={fact.label} accessible accessibilityLabel={fact.spoken ?? `${fact.value}, ${fact.label}`} style={s.fact}>
          <Text testID={fact.testID} style={s.factValue}>{fact.value}</Text>
          <Text style={s.factLabel}>{fact.label}</Text>
        </View>
      ))}
      {children}
    </View>
  );
}

/** One line of the details: strong words, and the way it leads to. */
export function DetailRow({ icon: Icon, title, note, onPress, role = 'button', accessibilityLabel, value, testID, right, children }: {
  icon: LucideIcon; title?: string; note?: string; onPress?: () => void; role?: 'button' | 'link'; accessibilityLabel?: string; value?: string; testID?: string;
  right?: React.ReactNode; children?: React.ReactNode;
}) {
  const body = (
    <>
      <Icon size={22} strokeWidth={2.2} color={brand.ink} style={s.rowIcon} />
      <View style={s.flex}>
        {title ? <Text style={s.rowTitle}>{title}</Text> : null}
        {note ? <Text style={s.rowNote}>{note}</Text> : null}
        {children}
      </View>
      {right}
    </>
  );
  if (!onPress) return <View style={s.row} testID={testID}>{body}</View>;
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel ?? (note ? `${title}, ${note}` : title)} accessibilityValue={spokenValue(value)} testID={testID} onPress={onPress}
      style={({ pressed }) => [s.row, pressed && s.rowPressed]}>
      {body}
    </Pressable>
  );
}

const BAR = 58;

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  scroll: { flex: 1 },
  flex: { flex: 1, minWidth: 0 },
  hero: { borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, justifyContent: 'flex-end' },
  mark: { position: 'absolute', top: '17%', right: 34, width: 168, height: 116, alignItems: 'center', justifyContent: 'center' },
  words: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE + 2, paddingBottom: 26, gap: 10, alignItems: 'flex-start' },
  bar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5, paddingBottom: 8 },
  barPaper: { backgroundColor: brand.paper },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE - 4 },
  barName: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  round: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  roundOnPaper: { backgroundColor: brand.soft },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  foot: { backgroundColor: brand.paper, paddingTop: 10 },
  footRow: { flexDirection: 'row', gap: 10, width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE - 4 },
  action: { flexGrow: 1, flexBasis: 0, minHeight: 58, borderRadius: 29, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  main: { backgroundColor: brand.orange, flexGrow: 1.5 },
  ink: { backgroundColor: brand.ink },
  soft: { backgroundColor: brand.soft },
  off: { opacity: 0.45 },
  actionText: { ...voice.button, fontSize: 17, lineHeight: 22, fontWeight: '800', flexShrink: 1, textAlign: 'center' },

  heroWait: { backgroundColor: brand.ink },
  bone: { height: 17, borderRadius: 9, backgroundColor: brand.soft },
  boneOnInk: { backgroundColor: brand.inkLine, borderRadius: 14 },
  waitFacts: { flexDirection: 'row', gap: 22, paddingTop: 24 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 18, padding: 18, minHeight: 88, borderRadius: corner.card, backgroundColor: brand.soft },
  cardDark: { backgroundColor: brand.ink },
  cardMark: { width: 64, height: 46, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { ...voice.card, color: brand.ink },
  tabs: { flexGrow: 0 },
  // The first tab stands on the edge of the column, also where the window is wider than it.
  tabRow: { flexGrow: 1, gap: 6, paddingHorizontal: EDGE - 2 },
  tab: { minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 16 },
  tabOn: { backgroundColor: brand.ink },
  tabText: { ...voice.button, color: brand.secondary },
  tabTextOn: { color: brand.paper },
  pill: { alignSelf: 'flex-start', minHeight: 48, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', columnGap: 8 },
  pillMain: { backgroundColor: brand.orange },
  pillPaper: { backgroundColor: brand.paper },
  pillText: { ...voice.button, flexShrink: 1 },
  pillNote: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
  words2: { fontSize: 19, lineHeight: 28, letterSpacing: -0.35, color: brand.ink },
  quietWords: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  section: { marginTop: 40, gap: 16 },
  flush: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  column: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE },
  head: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 },
  title: { ...voice.section, color: brand.ink, flexShrink: 1 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 28, rowGap: 14, paddingTop: 24 },
  fact: { gap: 1 },
  factValue: { fontSize: 28, lineHeight: 32, fontWeight: '900', letterSpacing: -1.1, color: brand.ink, fontVariant: ['tabular-nums'] },
  factLabel: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, minHeight: 52, paddingVertical: 13, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: 16 },
  rowPressed: { backgroundColor: brand.soft },
  rowIcon: { marginTop: 1 },
  rowTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  rowNote: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, marginTop: 1 },
});
