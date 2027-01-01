/**
 * For a request the server would file a second time (it has no key that makes a repeat the same request). When no reply
 * came, the button stays shut until what the server holds has been read, and the app never sends it again by itself.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import type { SentFound } from '../../services/rentABuddy.ts';
import { findLate } from '../../services/rentABuddyBookingErrors.ts';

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

/** `what` names it in the middle of a sentence: "booking request". `sure`: it was sent, so the form is not needed again. */
export function SentCheckNotice({ check, what, onOpen }: { check: SentCheck; what: string; onOpen?: (id: string, sure: boolean) => void }) {
  const { state } = check;
  if (!state) return null;
  const said = {
    checking: `Rumazi did not answer. Checking whether your ${what} was sent. This can take a moment…`,
    unread: `Your ${what} may or may not have been sent, and that could not be checked. Check again before you send another.`,
    absent: `Rumazi does not have your ${what}. You can send it again.`,
    sent: `Your ${what} was sent. You do not need to send it again.`,
    like: `It is not known whether your ${what} was sent. Rumazi has one that looks like it, but that may be an earlier one. Open it and look before you send another.`,
  }[state.is];
  return (
    <View style={s.wrap} testID="sent-check">
      <Text accessibilityRole="alert" style={s.text}>{said}</Text>
      {state.is === 'unread' && <Pressable accessibilityRole="button" onPress={check.again} style={({ pressed }) => [s.button, pressed && s.pressed]}><Text style={s.label}>Check again</Text></Pressable>}
      {(state.is === 'sent' || state.is === 'like') && onOpen && <Pressable accessibilityRole="button" onPress={() => onOpen(state.id, state.is === 'sent')} style={({ pressed }) => [s.button, pressed && s.pressed]}><Text style={s.label}>Open it</Text></Pressable>}
      {state.is === 'like' && <Pressable accessibilityRole="button" onPress={check.clear} style={({ pressed }) => [s.button, pressed && s.pressed]}><Text style={s.label}>Let me send another one</Text></Pressable>}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 8, borderRadius: 20, padding: 16, backgroundColor: brand.tint },
  text: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.ink },
  label: { ...voice.button, fontSize: 15, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
