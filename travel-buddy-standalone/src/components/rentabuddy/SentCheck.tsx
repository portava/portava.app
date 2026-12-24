/**
 * For a request the server would file a second time (it has no key that makes a repeat the same request). When no reply
 * came, the button stays shut until what the server holds has been read, and the app never sends it again by itself.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { color, space, type as typography } from '../../theme/tokens.ts';
import type { SentFound } from '../../services/rentABuddy.ts';
import { findLate } from '../../services/rentABuddyBookingErrors.ts'; import { tr } from '../../i18n/index.ts';

/** `like`: the server has one that may be this one or an earlier one. The person looks; it is never called sent. */
type SentState = { is: 'checking' | 'unread' | 'absent' } | { is: 'sent'; id: string; form: string } | { is: 'like'; id: string };
export type FindSent = () => Promise<SentFound>;
export interface SentCheck { state: SentState | null; locked: boolean; look: (find: FindSent) => Promise<void>; again: () => void; clear: () => void }

/** `form` is what would be sent now, as text. "Sent" is said only of the form that was sent: another one is another request. */
export function useSentCheck(form = ''): SentCheck {
  const [found, setState] = useState<SentState | null>(null);
  const last = useRef<{ find: FindSent; form: string; gaveUpAt: number } | null>(null), turn = useRef(0);
  useEffect(() => () => { turn.current += 1; }, []);
  const run = useCallback(async (asked: { find: FindSent; form: string; gaveUpAt: number }) => {
    const mine = ++turn.current;
    last.current = asked;
    setState({ is: 'checking' });
    const id = await findLate(asked.find, asked.gaveUpAt, () => mine === turn.current).catch(() => undefined);
    if (mine !== turn.current) return;
    setState(id === undefined ? { is: 'unread' } : id === null ? { is: 'absent' } : typeof id === 'string' ? { is: 'sent', id, form: asked.form } : { is: 'like', id: id.like });
  }, []);
  const look = useCallback((find: FindSent) => run({ find, form, gaveUpAt: Date.now() }), [run, form]);
  const again = useCallback(() => { if (last.current) void run(last.current); }, [run]);
  const clear = useCallback(() => { turn.current += 1; setState(null); }, []);
  const state = found?.is === 'sent' && found.form !== form ? null : found;
  return { state, locked: state !== null && state.is !== 'absent', look, again, clear };
}

/** `what` says what was sent; WHAT has the words for the middle of a sentence. `sure`: it was sent, so the form is not needed again. */
export function SentCheckNotice({ check, what: kind, onOpen }: { check: SentCheck; what: keyof typeof WHAT; onOpen?: (id: string, sure: boolean) => void }) {
  const { state } = check, what = WHAT[kind];
  if (!state) return null;
  const said = {
    checking: tr('buddyBooking.portavaDidNotAnswerCheckingWhetherSent', { what }),
    unread: tr('buddyBooking.yourMayMayNotHaveBeenSent', { what }),
    absent: tr('buddyBooking.portavaDoesNotHaveCanSendAgain', { what }),
    sent: tr('buddyBooking.yourSentDoNotNeedSendAgain', { what }),
    like: tr('buddyBooking.itNotKnownWhetherSentPortavaHas', { what }),
  }[state.is];
  return (
    <View style={s.wrap} testID="sent-check">
      <Text accessibilityRole="alert" style={s.text}>{said}</Text>
      {state.is === 'unread' && <Pressable accessibilityRole="button" onPress={check.again} style={s.button}><Text style={s.label}>{tr('buddyBooking.checkAgain')}</Text></Pressable>}
      {(state.is === 'sent' || state.is === 'like') && onOpen && <Pressable accessibilityRole="button" onPress={() => onOpen(state.id, state.is === 'sent')} style={s.button}><Text style={s.label}>{tr('buddyBooking.openIt')}</Text></Pressable>}
      {state.is === 'like' && <Pressable accessibilityRole="button" onPress={check.clear} style={s.button}><Text style={s.label}>{tr('buddyBooking.letMeSendAnotherOne')}</Text></Pressable>}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: space.xs },
  text: { ...typography.small, color: color.ink },
  button: { paddingVertical: space.sm },
  label: { ...typography.bodyStrong, color: color.deep },
});

const WHAT = { 'booking request': tr('buddyBooking.sentBookingRequest'), request: tr('buddyBooking.sentRequest'), offer: tr('buddyBooking.sentOffer') } as const;
