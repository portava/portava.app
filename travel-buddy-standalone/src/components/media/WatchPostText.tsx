/**
 * The text of a post over its video on Watch. Closed it keeps one or two lines, and a tap opens all of it. Open it stands
 * in the room between the bars and what lies below it (`room`, counted in watchWords.ts) and scrolls inside of that from
 * its first word on. "Show less" stays below it and closes it again.
 *
 * Whoever drags the text moves the text, and not the list of the videos it lies on:
 *   - Android: the scroll view of the gesture handler takes the drag before the list can. `nestedScrollEnabled` would hand
 *     what is left of a drag at the end of the text to the list, and a list of pages stops between two videos then.
 *   - iPhone: a text that is at its end hands the drag on to the list. `onTouching` tells the list to stand still meanwhile.
 *   - Browser: `overscrollBehavior`. The text takes the focus when it is opened, so that the arrow keys move it.
 * The layer that stops the video and opens "Route It" lies below the words and hears nothing of a touch on them.
 */
import React, { useEffect, useId, useRef } from 'react';
import { Platform, Pressable, ScrollView as PlainScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { ScrollView as GestureScrollView } from 'react-native-gesture-handler';
import { webState } from '../../lib/spokenOnWeb.ts';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';
import { LESS_GAP } from './watchWords.ts';

const WEB = Platform.OS === 'web', ScrollView = WEB ? PlainScrollView : GestureScrollView;

export interface WatchPostTextProps {
  text: string;
  /** How many lines it keeps while it is closed. With none, "Show more" stands there alone. */
  lines: number;
  /** Whether words are missing then, or "unmeasured" as long as nobody knows how high all of it is. */
  cut: boolean | 'unmeasured';
  open: boolean;
  /** How high it may be while it is open, and whether it has more words than that shows. */
  room: number;
  scrolls: boolean;
  onOpen: (open: boolean) => void;
  /** How high all of it is. */
  onHeight: (height: number) => void;
  /** Another number wants it measured anew. */
  round?: number;
  /** A finger is on an open text that can be scrolled. */
  onTouching?: (touching: boolean) => void;
  look: { words: StyleProp<TextStyle>; more: StyleProp<TextStyle> };
}

export function WatchPostText({ text, lines, cut, open, room, scrolls, onOpen, onHeight, round, onTouching, look }: WatchPostTextProps) {
  const words = useRef<Text>(null), page = useRef<View>(null), button = useRef<View>(null), id = useId();
  // Only a person who opened or closed it is taken along. A text that closes with its video leaves everybody where they are.
  const asked = useRef(false);
  const turn = (now: boolean) => { asked.current = true; onOpen(now); };
  useEffect(() => {
    if (!asked.current) return undefined;
    asked.current = false;
    if (WEB) {
      ((open ? page.current : button.current) as unknown as HTMLElement | null)?.focus?.({ preventScroll: true });
      return undefined;
    }
    // What is new has to be on the screen first.
    const timer = setTimeout(() => moveAccessibilityFocusTo(open ? words.current : button.current), 350);
    return () => clearTimeout(timer);
  }, [open]);
  // The list may move again, also where the text goes away under the finger.
  useEffect(() => (open && scrolls && onTouching ? () => onTouching(false) : undefined), [open, scrolls, onTouching]);

  if (open) {
    const touch = (touching: boolean) => (scrolls ? () => onTouching?.(touching) : undefined);
    return (
      <View style={s.open} testID="watch-text">
        <ScrollView
          ref={page as never} testID="watch-text-page" style={[s.page, { maxHeight: room }, WEB && s.keeps]}
          nestedScrollEnabled={false} keyboardShouldPersistTaps="handled" indicatorStyle="white" persistentScrollbar
          onTouchStart={touch(true)} onTouchEnd={touch(false)} onTouchCancel={touch(false)}
          {...(WEB ? { tabIndex: 0, role: 'group', 'aria-labelledby': id } as object : null)}
        >
          <Text key={round} ref={words} nativeID={id} style={look.words} onLayout={({ nativeEvent }) => onHeight(nativeEvent.layout.height)}>{text}</Text>
        </ScrollView>
        <Pressable ref={button} onPress={() => turn(false)} accessibilityRole="button" accessibilityState={{ expanded: true }} {...webState({ expanded: true })} hitSlop={MORE_TOUCH} style={s.less}>
          <Text style={look.more}>Show less</Text>
        </Pressable>
      </View>
    );
  }

  const all = cut === 'unmeasured' ? (
    // Drawn once, unseen, only to learn how high all of it is.
    <Text key={round} style={[look.words, s.unseen]} aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden pointerEvents="none"
      onLayout={({ nativeEvent }) => onHeight(nativeEvent.layout.height)}>{text}</Text>
  ) : null;
  // All of it stands there: there is nothing to open.
  if (cut === false) return <View style={s.text} testID="watch-text"><Text ref={words} style={look.words}>{text}</Text></View>;
  const more = cut === true || text.length > 80;
  return (
    <View style={s.text} testID="watch-text">
      <Pressable ref={button} onPress={() => turn(true)} accessibilityRole="button" accessibilityLabel={lines > 0 ? undefined : `${text} Show more`} accessibilityState={{ expanded: false }} {...webState({ expanded: false })} hitSlop={lines > 0 ? 4 : MORE_TOUCH} style={s.closed}>
        {lines > 0 ? <Text style={look.words} numberOfLines={lines}>{text}</Text> : null}
        {more || lines === 0 ? <Text style={look.more}>Show more</Text> : null}
      </Pressable>
      {all}
    </View>
  );
}

/** "Show more" and "Show less" are 20 high, and 44 to press where they stand alone. */
const MORE_TOUCH = { top: 8, bottom: 16, left: 8, right: 16 };

const s = StyleSheet.create({
  text: { gap: 1 },
  open: { gap: LESS_GAP },
  closed: { gap: 1 },
  page: { flexGrow: 0, flexShrink: 1 },
  /** At its end the text keeps the wheel and the finger, and the next video stays where it is. */
  keeps: { overscrollBehavior: 'contain' } as object,
  less: { alignSelf: 'flex-start' },
  unseen: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
});
