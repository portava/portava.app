/**
 * Draws the questions and notices of Alert.alert in a browser (lib/webAlert.ts).
 * It is mounted once, at the root. On a phone it draws nothing: there Alert.alert
 * is the phone's own.
 */
import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type AlertButton, type ViewStyle } from 'react-native';
import { useReducedMotionSetting } from '../features/wall/hooks/useReducedMotionSetting.ts';
import { answerWebAlert, currentWebAlert, onWebAlertChange, type WebAlertQuestion } from '../lib/webAlert.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { radius } from '../theme/tokens.ts';
import { DANGER, DANGER_GROUND, choice } from './ui/formKit.tsx';

export function WebAlertHost() {
  const question = useSyncExternalStore(onWebAlertChange, currentWebAlert, () => null);
  return question ? <Question key={question.id} question={question} /> : null;
}

const label = (button: AlertButton) => button.text || (button.style === 'cancel' ? 'Cancel' : 'OK');

/**
 * Ink is for the one plain answer of a question, or the "OK" of a notice. Of several plain answers none stands out:
 * they are choices. What takes something away is red on pale red, so it is seen and does not invite.
 */
function look(button: AlertButton, buttons: readonly AlertButton[]) {
  if (button.style === 'destructive') return { ground: s.red, words: s.redText };
  // At the end of a list "Cancel" is no choice like the others, so it has no ground of its own there.
  if (button.style === 'cancel') return { ground: buttons.length > 2 && button === buttons.at(-1) ? s.bare : s.soft, words: null };
  return buttons.filter(({ style }) => !style || style === 'default').length === 1 ? { ground: s.ink, words: s.inkText } : { ground: s.soft, words: null };
}

function Question({ question }: { question: WebAlertQuestion }) {
  const { title, message, buttons, options } = question;
  const id = useId();
  const card = useRef<View>(null);
  const cancel = buttons.findIndex((button) => button.style === 'cancel');
  // Enter pressed without reading must not be an act that was asked about: the focus starts on the
  // cancel button, or on the one button of a notice. With neither it starts on the question itself,
  // and so it does for somebody who is typing: their next space or Enter is not an answer.
  const [typing] = useState(() => Boolean(document.activeElement?.matches(TEXT_FIELD)));
  const start = typing ? -1 : cancel >= 0 ? cancel : buttons.length === 1 && buttons[0].style !== 'destructive' ? 0 : -1;
  const first = useRef<View>(null);
  const [shown, setShown] = useState(false);
  const still = useReducedMotionSetting();

  const choose = (button: AlertButton) => answerWebAlert(question, () => button.onPress?.());
  const dismiss = () => answerWebAlert(question, options.onDismiss);

  /** A question that has no cancel button, and may not be dismissed, waits for one of its buttons. */
  const escape = () => {
    if (cancel >= 0) choose(buttons[cancel]);
    else if (options.cancelable) dismiss();
    else if (buttons.length === 1) choose(buttons[0]);
  };
  const escapeNow = useRef(escape);
  escapeNow.current = escape;

  useEffect(() => keepFocusInside(card.current as unknown as HTMLElement | null, () => escapeNow.current()), []);
  // Only after the Modal has taken over the focus from a sheet below. That sheet takes it back until
  // then, and the Modal's own first choice is the first thing in it that can have the focus.
  useEffect(() => { if (shown) (first.current ?? card.current)?.focus(); }, [shown]);

  const names = { 'aria-labelledby': title ? `${id}-title` : undefined, 'aria-describedby': message ? `${id}-message` : undefined };
  const sideBySide = buttons.length === 2;
  return (
    // onShow comes after the Modal has noted what had the focus, so it gives the focus back there.
    // Escape is answered in keepFocusInside: the Modal hears it only while it thinks that it is on top.
    <Modal visible transparent animationType="none" onShow={() => setShown(true)} {...names}>
      <View style={s.screen}>
        {/* Not a control that can have the focus: the keyboard has Escape for it. */}
        <View testID="web-alert-backdrop" style={[s.shade, !still && arrival.shade]} {...{ onClick: options.cancelable ? dismiss : undefined }} />
        <View ref={card} tabIndex={-1} style={[s.card, arrival.noRing, !still && arrival.card]} testID="web-alert">
          <ScrollView style={s.words} contentContainerStyle={s.wordsInner}>
            {title ? <Text id={`${id}-title`} accessibilityRole="header" style={s.title}>{title}</Text> : null}
            {message ? <Text id={`${id}-message`} style={s.message}>{message}</Text> : null}
          </ScrollView>
          <ScrollView style={[s.buttons, buttons.length > 2 ? s.list : s.fixed]} contentContainerStyle={[s.buttonsInner, sideBySide && s.sideBySide]}>
            {buttons.map((button, i) => {
              const { ground, words } = look(button, buttons);
              return (
                <Pressable key={i} ref={i === start ? first : undefined} accessibilityRole="button"
                  onPress={() => choose(button)} style={({ pressed }) => [s.button, ground, sideBySide && s.half, arrival.ring, pressed && choice.pressed]}>
                  <Text style={[s.buttonText, words]}>{label(button)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const TEXT_FIELD = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

/** For so long after a question was drawn, a press was still meant for what was there before. */
export const QUIET_MS = 400;

/**
 * The sheet from which a question was asked is often still closing. When it is gone
 * it gives the focus back to the screen below, and the Modal here would then move it
 * to its first or its LAST button, which can be the act itself. So the focus goes back
 * to what had it here, and Tab goes round the buttons.
 *
 * A sheet that was still sliding in when the question was asked believes, once it has
 * arrived, that it lies on top, and takes the focus and Escape. The question covers it,
 * so both stay here. Only a sheet that was opened after the question keeps its own.
 * The Modal also takes the role "dialog" away from the question then, so it is put back.
 *
 * Only a press that began on this question answers it, and none in the first moment: the
 * second click of a double click on the question before would press what lies in the same
 * place now, and a key can be held from before. The browser counts the clicks of a double
 * click in `detail`; a click without a count is made by a key, which is looked at itself,
 * or by a screen reader, and that one was meant.
 */
function keepFocusInside(card: HTMLElement | null, escape: () => void): () => void {
  if (!card) return () => {};
  const drawn = performance.now();
  const early = () => performance.now() - drawn < QUIET_MS;
  let clickBegan = false;
  let keyBegan: string | null = null;
  const screen = card.parentElement!;
  const dialog = card.closest('[aria-modal="true"]')!;
  const keepRole = () => { if (dialog.getAttribute('role') !== 'dialog') dialog.setAttribute('role', 'dialog'); };
  let had: HTMLElement = card;
  const lies = (other: Element) => Boolean(card.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
  const onFocus = (event: FocusEvent) => {
    const now = event.target as HTMLElement;
    if (card.contains(now)) { had = now; return; }
    const other = now.closest?.('[aria-modal="true"]');
    if (other && lies(other)) return;
    had.focus();
  };
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || Array.from(document.querySelectorAll('[aria-modal="true"]')).some(lies)) return;
    event.stopPropagation();
    if (keyBegan === 'Escape') escape();
  };
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    if (event.detail === 1) clickBegan = true;
    if (!clickBegan || early()) event.stopPropagation();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.type === 'keydown' && !event.repeat) keyBegan = early() ? null : event.key;
    if ((event.key !== 'Enter' && event.key !== ' ') || keyBegan === event.key || !card.contains(event.target as Node)) return;
    event.preventDefault(); // so the browser makes no click of it
    event.stopPropagation();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const all = Array.from(card.querySelectorAll<HTMLElement>('[role="button"]'));
    const at = all.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    all[event.shiftKey ? (at <= 0 ? all.length : at) - 1 : (at + 1) % all.length].focus();
  };
  keepRole();
  const role = new MutationObserver(keepRole);
  role.observe(dialog, { attributes: true, attributeFilter: ['role'] });
  screen.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  document.addEventListener('focus', onFocus, true);
  window.addEventListener('keyup', onEscape, true);
  card.addEventListener('keydown', onKeyDown);
  return () => {
    role.disconnect();
    screen.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    document.removeEventListener('focus', onFocus, true);
    window.removeEventListener('keyup', onEscape, true);
    card.removeEventListener('keydown', onKeyDown);
  };
}

/** The least height of a button here, the gap between two of them, and the room around the words and the buttons. */
const BUTTON = 52, GAP = 10, EDGE = 22;

const s = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  shade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.56)' },
  card: {
    width: '100%', maxWidth: 420, maxHeight: '100%', backgroundColor: brand.paper, borderRadius: corner.card, overflow: 'hidden',
    boxShadow: '0 18px 48px rgba(20,20,22,0.3)',
  },
  words: { flexGrow: 0, flexShrink: 1 },
  // In a low window a list of choices gives way before the words do, down to three rows, and scrolls.
  list: { flexShrink: 100, minHeight: 3 * (BUTTON + GAP) },
  fixed: { flexShrink: 0 },
  wordsInner: { paddingHorizontal: EDGE, paddingTop: 26, paddingBottom: 14, gap: 10 },
  title: { ...voice.section, color: brand.ink },
  message: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.ink },
  buttons: { flexGrow: 0 },
  buttonsInner: { paddingHorizontal: EDGE, paddingTop: 8, paddingBottom: EDGE, gap: GAP },
  // Two answers stand beside each other as long as each keeps its words in one line, and one under the other when not.
  sideBySide: { flexDirection: 'row', flexWrap: 'wrap' },
  half: { flexGrow: 1, flexShrink: 1, minWidth: '46%', maxWidth: '100%' },
  button: { minHeight: BUTTON, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: 20, paddingVertical: 14 },
  soft: { backgroundColor: brand.soft },
  bare: { backgroundColor: 'transparent' },
  ink: { backgroundColor: brand.ink },
  red: { backgroundColor: DANGER_GROUND },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },
  inkText: { color: brand.paper },
  redText: { color: DANGER },
});

/**
 * What only a browser knows. The window comes up in a moment that nobody waits for: the buttons can be pressed and have
 * the focus from the start. The ring of the focus is the browser's own, in ink; the window itself has none, since the
 * focus lies there only when there is no answer to begin with.
 */
const arrival = StyleSheet.create({
  shade: { animationKeyframes: { from: { opacity: 0 }, to: { opacity: 1 } }, animationDuration: '160ms' },
  card: {
    animationKeyframes: { from: { opacity: 0, transform: 'translateY(10px) scale(0.97)' }, to: { opacity: 1, transform: 'none' } },
    animationDuration: '190ms', animationTimingFunction: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  },
  noRing: { outlineStyle: 'none' },
  ring: { outlineColor: brand.ink, outlineOffset: 2, outlineWidth: 2 },
} as unknown as Record<'shade' | 'card' | 'noRing' | 'ring', ViewStyle>);
