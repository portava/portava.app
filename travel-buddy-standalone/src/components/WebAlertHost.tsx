/**
 * Draws the questions and notices of Alert.alert in a browser (lib/webAlert.ts).
 * It is mounted once, at the root. On a phone it draws nothing: there Alert.alert
 * is the phone's own.
 */
import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type AlertButton } from 'react-native';
import { answerWebAlert, currentWebAlert, onWebAlertChange, type WebAlertQuestion } from '../lib/webAlert.ts';
import { color, radius, space, type as t } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

export function WebAlertHost() {
  const question = useSyncExternalStore(onWebAlertChange, currentWebAlert, () => null);
  return question ? <Question key={question.id} question={question} /> : null;
}

const label = (button: AlertButton) => button.text || (button.style === 'cancel' ? tr('common.cancel') : tr('common.ok'));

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
          <ScrollView style={[s.buttons, buttons.length > 2 ? s.list : s.fixed]} contentContainerStyle={sideBySide && s.sideBySide}>
            {buttons.map((button, i) => (
              <Pressable key={i} ref={i === start ? first : undefined} accessibilityRole="button"
                onPress={() => choose(button)} style={[s.button, sideBySide && s.half]}>
                <Text style={[s.buttonText, button.style === 'cancel' && s.cancel, button.style === 'destructive' && s.destructive]}>{label(button)}</Text>
              </Pressable>
            ))}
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

const s = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg, backgroundColor: 'rgba(0,0,0,0.45)' },
  card: { width: '100%', maxWidth: 400, maxHeight: '90%', backgroundColor: color.paperRaised, borderRadius: radius.lg, overflow: 'hidden' },
  words: { flexGrow: 0, flexShrink: 1 },
  // In a low window a list of choices gives way before the words do, down to three rows, and scrolls.
  list: { flexShrink: 100, minHeight: 3 * 48 },
  fixed: { flexShrink: 0 },
  wordsInner: { padding: space.lg, gap: space.sm },
  title: { ...t.heading, color: color.ink },
  message: { ...t.body, color: color.ink, ...{ unicodeBidi: 'plaintext' } }, // a question in two languages: each paragraph runs its own way, as on a phone
  buttons: { flexGrow: 0, borderTopWidth: 1, borderTopColor: color.haze },
  sideBySide: { flexDirection: 'row' },
  half: { flex: 1 },
  button: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.sm },
  buttonText: { ...t.bodyStrong, color: color.deep, textAlign: 'center' },
  cancel: { color: color.ink, fontWeight: '400' },
  destructive: { color: '#B71C1C' },
});
