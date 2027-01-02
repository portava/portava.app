/**
 * The inner pages of the passport: everything that lies behind a tap on it (stamps, journeys, the world map, yearbook,
 * recaps, trust, identity, plans). They are the rest of the same book, so each begins with the ink of its cover, one
 * statement about the traveler whose last word hangs, and then the page itself on paper.
 *
 *   BookPage     the page: ink cover under the clock, a round way back that stays in reach, what is on the page, a foot
 *   BookSection  a part of the page under a large heading
 *   BookFacts    counts in the large print of a ticket; only numbers that were read, never made up
 *   BookRow      somewhere to go, or a thing to read, in strong words without a card around it
 *   BookWaiting  the page while it is being read
 *   BookBar      the way back and the name of the page, over ink; BookButton is one more round button in it
 */
import React, { createContext, useContext, useState } from 'react';
import {
  Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View,
  type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { SafeAreaInsetsContext, type EdgeInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronRight, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { lineGrowth } from '../../theme/textRoom.ts';
import { avatar, maxTextScale } from '../../theme/tokens.ts';
import { FormScrollView } from '../../components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../components/ui/KeyboardSafeView.tsx';
import { ShimmerBox } from '../../components/ui/ShimmerBox.tsx';
import { TicketShape } from '../../components/ui/Ticket.tsx';
import { PassportCover } from '../../components/passport/PassportCover.tsx';
import { BOTTOM_BREATHING_ROOM } from '../../hooks/useBottomInset.ts';
import { spokenValue } from '../../lib/spokenValue.ts';

/** A page is a column: on a tablet or in a browser it does not run from edge to edge. */
export const BOOK_COLUMN = 720;
/** The room between the edge of a page and its words. */
export const BOOK_PAD = 20;

// Read as a context and not with useSafeAreaInsets, which throws where nobody measured the phone (a preview, a test).
const Measured = SafeAreaInsetsContext ?? createContext<EdgeInsets | null>(null);
const NONE: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
export const useInsets = () => useContext(Measured) ?? NONE;

const barTop = (inset: number) => (Platform.OS === 'web' ? inset + 12 : inset + 6);
/** What the bar takes at the top of the page, the clock included. */
export const bookBarHeight = (inset: number) => barTop(inset) + avatar.s44 + 8;

/** A round button on ink. In the bar it lies over the cover, and over the page once that has moved up. */
export function BookButton({ icon: Icon, label, onPress, testID, disabled, busy = false, style }: {
  icon: LucideIcon; label: string; onPress: () => void; testID?: string; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      style={({ pressed }) => [s.round, disabled && s.off, pressed && s.pressed, style]} onPress={onPress} disabled={disabled} hitSlop={6}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled, busy }} testID={testID}
    >
      <Icon size={21} color={brand.paper} strokeWidth={2.3} />
    </Pressable>
  );
}

/** Lies over a page that begins with ink. `raised`: the ink has moved up and paper lies under it, so it brings its own. */
export function BookBar({ name, nameTestID, quietName = false, onBack, backLabel = 'Go back', backTestID, backDisabled, closes = false, right, raised }: {
  name: string; onBack: () => void; backLabel?: string; backTestID?: string; right?: React.ReactNode; raised: boolean;
  /** For a page that is known by the name in its bar, which is then its heading. */
  nameTestID?: string;
  /** The page says its name in large print below: the bar shows it once that has moved up. */
  quietName?: boolean;
  /** A form is closed, not left. */
  closes?: boolean;
  backDisabled?: boolean;
}) {
  const insets = useInsets(), width = Math.min(useWindowDimensions().width, 640);
  return (
    <View style={[s.bar, { paddingTop: barTop(insets.top) }, raised && s.barRaised]} pointerEvents="box-none">
      <View style={s.barRow} pointerEvents="box-none">
        <BookButton icon={closes ? X : ArrowLeft} label={backLabel} onPress={onBack} testID={backTestID} disabled={backDisabled} />
        <Text style={[s.barName, quietName && !raised && s.unseen]} numberOfLines={1} maxFontSizeMultiplier={Math.min(maxTextScale.title, lineGrowth(name, 17, width - (right ? 160 : 100)))} testID={nameTestID} accessibilityRole={nameTestID ? 'header' : undefined}>{name}</Text>
        {right}
      </View>
    </View>
  );
}

/** The main action of a page, below what scrolls. */
export function BookFoot({ children }: { children: React.ReactNode }) {
  const insets = useInsets();
  return <View style={[s.foot, { paddingBottom: Math.max(insets.bottom, 14) }]}><View style={s.footRow}>{children}</View></View>;
}

/** Whether the page has been scrolled far enough for the bar to need a ground, and what tells it. `after`: the height of a photo it stands on. */
export function useRaisedBar(onScroll?: ScrollViewProps['onScroll'], after = 12) {
  const [raised, setRaised] = useState(false);
  const moved = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setRaised(event.nativeEvent.contentOffset.y > after);
    onScroll?.(event);
  };
  return { raised, onScroll: moved };
}

interface BookPageProps {
  /** The name of the page, small in its bar. */
  name: string;
  /** The statement on the cover, in two parts: the words that hold still, and the last one, which hangs. */
  lead: string;
  accent: string;
  /** One quiet sentence under it. */
  note?: string | null;
  onBack: () => void;
  backLabel?: string;
  backTestID?: string;
  backDisabled?: boolean;
  /** A form is closed, not left. */
  closes?: boolean;
  /** Buttons at the end of the bar (BookButton). */
  right?: React.ReactNode;
  /** More of the cover: counts, a stamp, a ticket. */
  cover?: React.ReactNode;
  /** How far the page lies over the cover. */
  overlap?: number;
  /** The main action, in reach at the bottom of the screen. */
  foot?: React.ReactNode;
  /** What closes the page instead of plain room, such as NavBarFiller. */
  end?: React.ReactNode;
  scroll?: ScrollViewProps & { ref?: React.Ref<ScrollView> };
  /** The page holds text fields: the one in use stays above the keyboard, and so does the foot. */
  form?: boolean;
  children?: React.ReactNode;
}

export function BookPage({
  name, lead, accent, note, onBack, backLabel = 'Go back', backTestID, backDisabled, closes, right, cover, overlap = 0, foot, end, scroll, form = false, children,
}: BookPageProps) {
  const insets = useInsets();
  // On the cover the bar has no ground of its own, so that the pattern runs on under it.
  const { raised, onScroll } = useRaisedBar(scroll?.onScroll);
  const { ref, contentContainerStyle, ...rest } = scroll ?? {};
  const List = form ? FormScrollView : ScrollView;
  const page = (
    <>
      <List
        ref={ref}
        style={s.root}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        {...rest}
        onScroll={onScroll}
        contentContainerStyle={[s.content, contentContainerStyle]}
      >
        <View style={s.column}>
          <PassportCover
            lead={lead} accent={accent} overlap={overlap} style={overlap ? { paddingBottom: overlap + 24 } : s.cover}
            header={<View style={{ height: bookBarHeight(insets.top) }} />}
          >
            {note ? <Text style={s.note}>{note}</Text> : null}
            {cover}
          </PassportCover>
          {overlap ? <View style={{ marginTop: -overlap }}>{children}</View> : children}
          {end ?? <View style={{ height: BOTTOM_BREATHING_ROOM + (foot ? 0 : insets.bottom) }} />}
        </View>
      </List>
      <BookBar name={name} onBack={onBack} backLabel={backLabel} backTestID={backTestID} backDisabled={backDisabled} closes={closes} right={right} raised={raised} />
      {foot ? <BookFoot>{foot}</BookFoot> : null}
    </>
  );
  return form ? <KeyboardSafeScrollView style={s.root}>{page}</KeyboardSafeScrollView> : <View style={s.root}>{page}</View>;
}

export function BookSection({ title, note, right, children, style, testID }: {
  title?: string; note?: string | null; right?: React.ReactNode; children?: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  return (
    <View style={[s.section, style]} testID={testID}>
      {title ? (
        <View style={s.sectionHead}>
          <Text accessibilityRole="header" style={s.sectionTitle}>{title}</Text>
          {right}
        </View>
      ) : null}
      {note ? <Text style={s.sectionNote}>{note}</Text> : null}
      {children}
    </View>
  );
}

export interface BookFact { value: string | number; label: string; testID?: string }

/** Counts as large print. A fact with nothing to count is left out by the page; this draws what it is given. */
export function BookFacts({ facts, onInk = false, style }: { facts: readonly BookFact[]; onInk?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.facts, style]}>
      {facts.map(({ value, label, testID }) => (
        <View key={label} style={s.fact} accessible accessibilityLabel={`${value} ${label}`} testID={testID}>
          <Text style={[s.factValue, onInk && s.onInk]} maxFontSizeMultiplier={1.5}>{value}</Text>
          <Text style={[s.factLabel, onInk && s.quietOnInk]}>{label}</Text>
        </View>
      ))}
    </View>
  );
}

interface BookRowProps {
  /** An icon on the ticket of the logo, or a mark of the row's own. */
  icon?: LucideIcon;
  mark?: React.ReactNode;
  title: string;
  sub?: string | null;
  /** At the end of the row, in place of the arrow. */
  right?: React.ReactNode;
  /** What `right` says, for a screen reader. */
  rightText?: string;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  titleLines?: number;
}

export function BookRow({ icon: Icon, mark, title, sub, right, rightText, onPress, accessibilityLabel, accessibilityHint, testID, titleLines }: BookRowProps) {
  const inside = (
    <>
      {Icon ? (
        <View style={s.rowMark}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={56} height={42} fill={brand.tint} tilted /></View>
          <View style={s.over}><Icon size={22} color={brand.ink} strokeWidth={2.2} /></View>
        </View>
      ) : mark}
      <View style={s.rowWords}>
        <Text style={s.rowTitle} numberOfLines={titleLines}>{title}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
      </View>
      {right ?? (onPress ? <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} /> : null)}
    </>
  );
  if (!onPress) return <View style={s.row} testID={testID}>{inside}</View>;
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} accessibilityHint={accessibilityHint}
      accessibilityValue={spokenValue([sub, rightText].filter(Boolean).join(', '))}
      onPress={onPress} testID={testID} style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      {inside}
    </Pressable>
  );
}

/** The page while it is being read: the shapes of what will stand there. One sentence for a screen reader. */
export function BookWaiting({ label, rows = 3, tall = 180, testID }: { label: string; rows?: number; tall?: number; testID?: string }) {
  return (
    <View style={s.waiting} accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }} testID={testID}>
      {tall ? <ShimmerBox height={tall} borderRadius={corner.card} /> : null}
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={s.waitingRow}>
          <ShimmerBox width={64} height={64} borderRadius={18} />
          <View style={s.waitingWords}>
            <ShimmerBox width="70%" height={20} borderRadius={10} />
            <ShimmerBox width="45%" height={15} borderRadius={8} />
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  content: { flexGrow: 1 },
  column: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center', flexGrow: 1 },
  cover: { paddingBottom: 26 },
  note: { fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.3, color: '#E4E4E8', paddingHorizontal: 24, marginTop: 10, maxWidth: 520 },
  bar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3, paddingBottom: 8 },
  barRaised: { backgroundColor: brand.ink },
  barRow: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  barName: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.paper },
  unseen: { opacity: 0 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  foot: { backgroundColor: brand.paper, paddingTop: 12, paddingHorizontal: 16 },
  footRow: { width: '100%', maxWidth: BOOK_COLUMN - 32, alignSelf: 'center', gap: 10 },
  section: { paddingHorizontal: BOOK_PAD, marginTop: 34 },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4, marginBottom: 12 },
  sectionTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  sectionNote: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, marginTop: -6, marginBottom: 14 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 14 },
  fact: { minWidth: 56 },
  factValue: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  factLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  onInk: { color: brand.paper },
  quietOnInk: { color: brand.onInk },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 68, paddingVertical: 10 },
  rowMark: { width: 56, height: 42, alignItems: 'center', justifyContent: 'center' },
  over: { zIndex: 1 },
  rowWords: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  rowSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  waiting: { paddingHorizontal: BOOK_PAD, paddingTop: 26, gap: 18 },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  waitingWords: { flex: 1, gap: 9 },
});
