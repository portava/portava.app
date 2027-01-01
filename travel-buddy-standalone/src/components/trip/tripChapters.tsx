/**
 * The chapters of a trip's page, and the bar that follows a traveler down it.
 *
 * Which chapter comes first depends on where the trip stands: what is still to do before it, this day while it runs, and
 * what it left behind afterwards. The parts of a chapter stay direct children of the page, because the page scrolls to
 * several of them by their own place in it.
 */
import React, { useCallback, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { ChevronLeft, MessageCircle } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';

export type ChapterKey = 'ready' | 'today' | 'plan' | 'place' | 'crew' | 'money' | 'memories' | 'manage';
export type TripStage = 'before' | 'during' | 'after';

const ORDER: Record<TripStage, readonly ChapterKey[]> = {
  before: ['ready', 'today', 'plan', 'place', 'crew', 'money', 'memories', 'manage'],
  during: ['today', 'plan', 'crew', 'place', 'ready', 'money', 'memories', 'manage'],
  after: ['memories', 'money', 'plan', 'place', 'crew', 'today', 'ready', 'manage'],
};

/**
 * The stored status is written with the trip and not again when its first day comes, so the calendar has a say too. What
 * somebody ended is over whatever its dates say, and a draft has not begun.
 */
export function tripStage(displayStatus: string | null | undefined, startDate?: string | null, today?: string | null): TripStage {
  if (displayStatus === 'completed' || displayStatus === 'cancelled' || displayStatus === 'archived') return 'after';
  if (displayStatus === 'active') return 'during';
  return displayStatus !== 'draft' && startDate && today && startDate.slice(0, 10) <= today ? 'during' : 'before';
}

/** What the chapter about this moment is called. */
export const TODAY_NAME: Record<TripStage, string> = { before: 'Next up', during: 'Today', after: 'Ask and change' };

interface Place { y: number; height: number }

/** While the server says that a trip needs attention, the chapter with the call for help opens the page, on a trip that is over too. */
export const chapterOrder = (stage: TripStage, urgent = false): readonly ChapterKey[] =>
  (urgent ? ['today', ...ORDER[stage].filter((key) => key !== 'today')] : ORDER[stage]);

/** Two parts of a chapter, the first one in front or behind. */
export const inTurn = (firstLeads: boolean, first: React.ReactElement, second: React.ReactElement) => (firstLeads ? [first, second] : [second, first]);

/** Where every chapter begins, and which of them have nothing in them: those lose their heading and their place in the bar. */
export function useChapters(stage: TripStage, urgent = false) {
  const starts = useRef<Partial<Record<ChapterKey, Place>>>({});
  const ends = useRef<Partial<Record<ChapterKey, number>>>({});
  const marks = useRef<Partial<Record<`${'start' | 'end'} ${ChapterKey}`, View | null>>>({});
  const [empty, setEmpty] = useState<readonly ChapterKey[]>([]);
  const measure = useCallback((key: ChapterKey) => {
    const start = starts.current[key], end = ends.current[key];
    if (!start || end === undefined) return;
    const nothing = end - (start.y + start.height) < 4;
    setEmpty((now) => (now.includes(key) === nothing ? now : nothing ? [...now, key] : now.filter((one) => one !== key)));
  }, []);
  /**
   * A browser reports a new layout when something changes its size, and not when it is only pushed down. So there the
   * places are read again whenever the page changes its length: the ones in between have moved.
   */
  const settle = useCallback(() => {
    if (Platform.OS !== 'web') return;
    for (const key of ORDER.before) {
      const start = marks.current[`start ${key}`] as unknown as HTMLElement | null | undefined;
      const end = marks.current[`end ${key}`] as unknown as HTMLElement | null | undefined;
      if (typeof start?.offsetTop !== 'number' || typeof end?.offsetTop !== 'number') continue;
      starts.current[key] = { y: start.offsetTop, height: start.offsetHeight };
      ends.current[key] = end.offsetTop;
      measure(key);
    }
  }, [measure]);
  return useMemo(() => ({
    settle,
    markOf: (at: 'start' | 'end', key: ChapterKey) => (view: View | null) => { marks.current[`${at} ${key}`] = view; },
    order: chapterOrder(stage, urgent),
    empty,
    startOf: (key: ChapterKey) => starts.current[key]?.y,
    onStart: (key: ChapterKey) => (event: LayoutChangeEvent) => { const { y, height } = event.nativeEvent.layout; starts.current[key] = { y, height }; measure(key); },
    onEnd: (key: ChapterKey) => (event: LayoutChangeEvent) => { ends.current[key] = event.nativeEvent.layout.y; measure(key); },
  }), [stage, urgent, empty, measure, settle]);
}
export type Chapters = ReturnType<typeof useChapters>;

/** The chapters of the page in the order of its stage. */
export function InOrder({ chapters, parts }: { chapters: Chapters; parts: Record<ChapterKey, { heading: React.ReactNode; body: React.ReactNode }> }) {
  return (
    <>
      {chapters.order.map((key) => (
        <React.Fragment key={key}>
          <View ref={chapters.markOf('start', key)} onLayout={chapters.onStart(key)}>{chapters.empty.includes(key) ? null : parts[key].heading}</View>
          {parts[key].body}
          <View ref={chapters.markOf('end', key)} onLayout={chapters.onEnd(key)} />
        </React.Fragment>
      ))}
    </>
  );
}

export interface TripBarHandle { scrolled: (y: number) => void }

/** How much of the page's upper edge the bar covers, with a little air under it. */
export const tripBarRoom = (clock: number) => clock + 6 + avatar.s44 + 8 + 14;

/**
 * Over the photograph the clock is light and the page has its own buttons. Below it this bar takes over: back, a chapter
 * at a tap, and the chat. It keeps the scroll place to itself, so the page behind it is not drawn again on every move.
 */
export function TripBar({ ref, chapters, names, heroEnd, clock, onBack, onJump, onChat, chatBusy }: {
  ref?: RefObject<TripBarHandle | null>;
  chapters: Chapters;
  names: Record<ChapterKey, string>;
  /** Where the photograph ends. */
  heroEnd: RefObject<number>;
  /** The height of the clock. */
  clock: number;
  onBack: () => void;
  onJump: (key: ChapterKey) => void;
  onChat: () => void;
  chatBusy: boolean;
}) {
  const [past, setPast] = useState(false);
  const [here, setHere] = useState<ChapterKey | null>(null);
  const at = useRef<ChapterKey | null>(null);
  const rail = useRef<ScrollView>(null);
  const chipX = useRef<Partial<Record<ChapterKey, number>>>({});
  const { order, startOf } = chapters;
  useImperativeHandle(ref, () => ({
    scrolled: (y) => {
      setPast(heroEnd.current > 0 && y > heroEnd.current - clock);
      let now: ChapterKey | null = null;
      for (const key of order) { const start = startOf(key); if (start !== undefined && start <= y + clock + 90) now = key; }
      if (now === at.current) return;
      at.current = now;
      setHere(now);
      if (now) rail.current?.scrollTo({ x: Math.max(0, (chipX.current[now] ?? 0) - 16), animated: true });
    },
  }), [clock, heroEnd, order, startOf]);

  return (
    <>
      <FrontStatusBar style={past ? 'dark' : 'light'} />
      {past ? (
        <View style={[s.bar, { paddingTop: clock + 6 }]} testID="trip-bar">
          <View style={s.inner}>
            <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" style={({ pressed }) => [s.round, pressed && s.pressed]}>
              <ChevronLeft size={24} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
            <ScrollView ref={rail} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.rail} contentContainerStyle={s.chips}>
              {order.filter((key) => !chapters.empty.includes(key)).map((key) => (
                <Pressable key={key} accessibilityRole="button" accessibilityLabel={`Go to ${names[key]}`} accessibilityState={{ selected: here === key }} aria-current={here === key ? 'true' : undefined}
                  onPress={() => onJump(key)} onLayout={(event) => { chipX.current[key] = event.nativeEvent.layout.x; }}
                  style={({ pressed }) => [s.chip, here === key && s.chipOn, pressed && s.pressed]}>
                  <Text style={[s.chipText, here === key && s.chipTextOn]} maxFontSizeMultiplier={1.4}>{names[key]}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <Pressable onPress={onChat} disabled={chatBusy} accessibilityRole="button" accessibilityLabel="Open trip chat" accessibilityState={{ busy: chatBusy, disabled: chatBusy }}
              style={({ pressed }) => [s.round, s.chat, pressed && s.pressed]}>
              {chatBusy ? <ActivityIndicator size="small" color={brand.paper} /> : <MessageCircle size={21} strokeWidth={2.3} color={brand.paper} />}
            </Pressable>
          </View>
        </View>
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  bar: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: brand.paper, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: brand.line },
  inner: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, width: '100%', maxWidth: 720, alignSelf: 'center' },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  chat: { backgroundColor: brand.ink },
  rail: { flex: 1 },
  chips: { alignItems: 'center', gap: 2, paddingHorizontal: 4 },
  chip: { minHeight: 44, borderRadius: 22, paddingHorizontal: 14, justifyContent: 'center' },
  chipOn: { backgroundColor: brand.ink },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.secondary },
  chipTextOn: { color: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
