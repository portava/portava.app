/**
 * Draws the questions and notices of Alert.alert in a browser (lib/webAlert.ts).
 * It is mounted once, at the root. On a phone it draws nothing: there Alert.alert
 * is the phone's own.
 */
import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type AlertButton } from 'react-native';
import { answerWebAlert, currentWebAlert, onWebAlertChange, type WebAlertQuestion } from '../lib/webAlert.ts';
import { color, radius, space, type as t } from '../theme/tokens.ts';

export function WebAlertHost() {
  const question = useSyncExternalStore(onWebAlertChange, currentWebAlert, () => null);
  return question ? <Question key={question.id} question={question} /> : null;
}

const label = (button: AlertButton) => button.text || (button.style === 'cancel' ? 'Cancel' : 'OK');

function Question({ question }: { question: WebAlertQuestion }) {
  const { title, message, buttons, options } = question;
  const id = useId();
  const card = useRef<View>(null);
  const cancel = buttons.findIndex((button) => button.style === 'cancel');
  // Enter pressed without reading must not be an act that was asked about: the focus starts on the
  // cancel button, or on the one button of a notice. With neither it starts on the question itself.
  const start = cancel >= 0 ? cancel : buttons.length === 1 && buttons[0].style !== 'destructive' ? 0 : -1;
  const first = useRef<View>(null);
  const [shown, setShown] = useState(false);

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
        <View testID="web-alert-backdrop" style={StyleSheet.absoluteFill} {...{ onClick: options.cancelable ? dismiss : undefined }} />
        <View ref={card} tabIndex={-1} style={s.card} testID="web-alert">
          <ScrollView style={s.words} contentContainerStyle={s.wordsInner}>
            {title ? <Text id={`${id}-title`} accessibilityRole="header" style={s.title}>{title}</Text> : null}
            {message ? <Text id={`${id}-message`} style={s.message}>{message}</Text> : null}
          </ScrollView>
          <View style={[s.buttons, sideBySide && s.sideBySide]}>
            {buttons.map((button, i) => (
              <Pressable key={i} ref={i === start ? first : undefined} accessibilityRole="button"
                onPress={() => choose(button)} style={[s.button, sideBySide && s.half]}>
                <Text style={[s.buttonText, button.style === 'cancel' && s.cancel, button.style === 'destructive' && s.destructive]}>{label(button)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The sheet from which a question was asked is often still closing. When it is gone
 * it gives the focus back to the screen below, and the Modal here would then move it
 * to its first or its LAST button, which can be the act itself. So the focus goes back
 * to what had it here, and Tab goes round the buttons.
 *
 * A sheet that was still sliding in when the question was asked believes, once it has
 * arrived, that it lies on top, and takes the focus and Escape. The question covers it,
 * so both stay here. Only a sheet that was opened after the question keeps its own.
 */
function keepFocusInside(card: HTMLElement | null, escape: () => void): () => void {
  if (!card) return () => {};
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
    escape();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const all = Array.from(card.querySelectorAll<HTMLElement>('[role="button"]'));
    const at = all.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    all[event.shiftKey ? (at <= 0 ? all.length : at) - 1 : (at + 1) % all.length].focus();
  };
  document.addEventListener('focus', onFocus, true);
  window.addEventListener('keyup', onEscape, true);
  card.addEventListener('keydown', onKeyDown);
  return () => {
    document.removeEventListener('focus', onFocus, true);
    window.removeEventListener('keyup', onEscape, true);
    card.removeEventListener('keydown', onKeyDown);
  };
}

const s = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg, backgroundColor: 'rgba(0,0,0,0.45)' },
  card: { width: '100%', maxWidth: 400, maxHeight: '90%', backgroundColor: color.paperRaised, borderRadius: radius.lg, overflow: 'hidden' },
  words: { flexGrow: 0, flexShrink: 1 },
  wordsInner: { padding: space.lg, gap: space.sm },
  title: { ...t.heading, color: color.ink },
  message: { ...t.body, color: color.ink },
  buttons: { borderTopWidth: 1, borderTopColor: color.haze },
  sideBySide: { flexDirection: 'row' },
  half: { flex: 1 },
  button: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.sm },
  buttonText: { ...t.bodyStrong, color: color.deep, textAlign: 'center' },
  cancel: { color: color.ink, fontWeight: '400' },
  destructive: { color: '#B71C1C' },
});
