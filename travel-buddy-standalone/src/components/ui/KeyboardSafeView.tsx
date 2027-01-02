/**
 * KeyboardSafeView / KeyboardSafeScrollView — canonical keyboard-avoidance
 * wrappers for the whole app.
 *
 * Every screen or sheet that contains a TextInput should use one of these
 * instead of hand-rolling a KeyboardAvoidingView, so behavior/offset handling
 * stays consistent:
 *
 *   - `KeyboardSafeView` — KeyboardAvoidingView + its own inner ScrollView
 *     (keyboardShouldPersistTaps="handled", no scroll indicator). Use for
 *     simple forms that don't already have a scroll container.
 *
 *   - `KeyboardSafeScrollView` — bare KeyboardAvoidingView wrapper for
 *     screens/sheets that already render their own list (a form: FormScrollView).
 *
 * Both use `behavior="padding"` on iOS and `"height"` on Android, and find their
 * own place on the screen, below whatever header. Only a page sheet has to be named: `offset`.
 * A page that is one long list can use FormScrollView with
 * `automaticallyAdjustKeyboardInsets` instead: it needs no offset.
 *
 * Tapping outside an input dismisses the keyboard, while a button acts on the
 * first touch: the inner ScrollView uses keyboardShouldPersistTaps="handled".
 */
import React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  type HostInstance,
  type KeyboardMetrics,
  type ScrollView,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { FormScrollView } from './FormScrollView.tsx';

const BEHAVIOR = Platform.OS === 'ios' ? 'padding' : 'height';

/** What React Native's wrapper has inside, and its types leave out. */
type Inside = { viewRef: { current: HostInstance | null }; _relativeKeyboardHeight(keyboard: KeyboardMetrics): Promise<number> };
const inside = KeyboardAvoidingView.prototype as unknown as Inside;

/**
 * React Native's wrapper takes its place inside its parent for its place on the screen. With a header above the parent
 * it ended that much behind the keyboard, and the last fields and buttons with it. Here the keyboard is moved up by the
 * same distance, so both count from the parent. (0 is the iPhone's word for a keyboard without a place.)
 */
export class KeyboardRoom extends KeyboardAvoidingView {
  _relativeKeyboardHeight(keyboard: KeyboardMetrics): Promise<number> {
    let parent = 0;
    (this as unknown as Inside).viewRef.current?.measure((_x, y, _width, _height, _pageX, pageY) => { parent = pageY - y; });
    return inside._relativeKeyboardHeight.call(this, keyboard.screenY ? { ...keyboard, screenY: keyboard.screenY - parent } : keyboard);
  }
}

export interface KeyboardSafeScrollViewProps {
  children: React.ReactNode;
  /** In a `Modal` with `presentationStyle="pageSheet"`: `insets.top`. There an iPhone begins the sheet, and places count from its top. Android knows no such sheets. */
  offset?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Bare keyboard-avoiding wrapper — for screens/sheets that already have their
 * own scroll container (ScrollView / FlatList). Defaults to flex: 1.
 *
 * ⚠️  Do NOT nest a plain <ScrollView> as the immediate child of this
 * component — that creates a double-scroll-container anti-pattern. If your
 * screen only needs a single scroll container, use <KeyboardSafeView> instead:
 * it already includes a built-in ScrollView with the correct keyboard settings.
 *
 * This constraint is enforced by scripts/check-ksv-inner-scroll.mjs
 * (run via `pnpm lint:ksv`).
 *
 * `hangsAtBottom`: for a bar that is only as tall as what it holds and hangs at the bottom of the screen. It is lifted
 * from below on both phones: "height" would have to take more from it than it has, and then takes nothing.
 */
export function KeyboardSafeScrollView({
  children,
  offset = 0,
  style,
  hangsAtBottom = false,
  pointerEvents,
}: KeyboardSafeScrollViewProps & { hangsAtBottom?: boolean; /** 'box-none': a tap beside what it holds goes to what lies behind it. */ pointerEvents?: 'box-none' }) {
  return (
    <KeyboardRoom
      behavior={hangsAtBottom ? 'padding' : BEHAVIOR}
      keyboardVerticalOffset={Platform.OS === 'ios' ? offset : 0}
      pointerEvents={hangsAtBottom ? 'box-none' : pointerEvents}
      style={hangsAtBottom ? style : [{ flex: 1 }, style]}
    >
      {children}
    </KeyboardRoom>
  );
}

export interface KeyboardSafeViewProps extends KeyboardSafeScrollViewProps {
  contentContainerStyle?: ScrollViewProps['contentContainerStyle'];
  /** Extra props forwarded to the inner ScrollView. */
  scrollViewProps?: Omit<ScrollViewProps, 'children'>;
  /** Ref forwarded to the inner ScrollView, for programmatic scrolling. */
  scrollViewRef?: React.Ref<ScrollView>;
}

/**
 * Keyboard-avoiding wrapper with a built-in ScrollView, so the focused input
 * (and any submit button below it) can always be scrolled above the keyboard.
 */
export function KeyboardSafeView({
  children,
  offset = 0,
  style,
  contentContainerStyle,
  scrollViewProps,
  scrollViewRef,
}: KeyboardSafeViewProps) {
  return (
    <KeyboardRoom
      behavior={BEHAVIOR}
      keyboardVerticalOffset={Platform.OS === 'ios' ? offset : 0}
      style={[{ flex: 1 }, style]}
    >
      <FormScrollView
        ref={scrollViewRef}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={contentContainerStyle}
        {...scrollViewProps}
      >
        {children}
      </FormScrollView>
    </KeyboardRoom>
  );
}
