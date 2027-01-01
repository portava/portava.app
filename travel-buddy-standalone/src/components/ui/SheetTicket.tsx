/**
 * SheetTicket: a trip or an event to choose in a sheet, as the ticket it is. The place in large print, its own name
 * below, and behind the tear what a tap does or did. SheetNewTicket is the way to one that does not exist yet.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type AccessibilityState, type AccessibilityValue } from 'react-native';
import { ArrowRight, Check, Plus, RotateCw } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { webName, webState } from '../../lib/spokenOnWeb.ts';
import { CachedImage } from '../CachedImage.tsx';
import { SHEET_PAD } from './SheetParts.tsx';
import { TicketTear } from './Ticket.tsx';

export interface SheetTicketProps {
  title: string;
  sub?: string | null;
  /** The traveler's own picture of it. */
  cover?: string | null;
  /** `add`: a tap puts it there. `go`: a tap leads on. `done`: it is there. `retry`: it could not be put there. */
  state: 'add' | 'go' | 'done' | 'retry';
  /** What `state` means, in words. */
  note?: string | null;
  /** What went wrong with the last tap, and what to do. */
  failure?: string | null;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  accessibilityState?: AccessibilityState;
  accessibilityValue?: AccessibilityValue;
}

const END = { add: Plus, go: ArrowRight, done: Check, retry: RotateCw } as const;

export function SheetTicket({ title, sub, cover, state, note, failure, busy, disabled, onPress, accessibilityLabel, accessibilityState, accessibilityValue }: SheetTicketProps) {
  const Icon = END[state];
  const done = state === 'done';
  return (
    <Pressable
      style={({ pressed }) => [s.ticket, pressed && s.pressed]} onPress={onPress} disabled={disabled} accessibilityRole="button"
      accessibilityLabel={accessibilityLabel} accessibilityState={accessibilityState} accessibilityValue={accessibilityValue}
      {...webState(accessibilityState)} {...webName(accessibilityLabel, accessibilityValue?.text)}
    >
      {cover ? <CachedImage source={{ uri: cover }} style={s.cover} thumbnailWidth={240} /> : null}
      <View style={[s.words, !!cover && s.beside]}>
        <Text style={s.title} numberOfLines={3}>{title}</Text>
        {sub ? <Text style={s.sub} numberOfLines={1}>{sub}</Text> : null}
        {note ? <Text style={s.note}>{note}</Text> : null}
        {failure ? <Text style={[s.note, s.noteFailed]}>{failure}</Text> : null}
      </View>
      <TicketTear vertical ground={brand.paper} line="rgba(20,20,22,0.32)" size={18} />
      <View style={s.end}>
        {busy ? <ActivityIndicator size="small" color={brand.ink} /> : (
          <View style={[s.mark, done && s.markDone]}><Icon size={21} color={done ? brand.ink : brand.paper} strokeWidth={2.6} /></View>
        )}
      </View>
    </Pressable>
  );
}

export function SheetNewTicket({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [s.fresh, pressed && s.pressed]} onPress={onPress} accessibilityRole="button">
      <View style={s.mark}><Plus size={21} color={brand.paper} strokeWidth={2.6} /></View>
      <Text style={s.freshText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  ticket: { flexDirection: 'row', overflow: 'hidden', minHeight: 84, marginHorizontal: SHEET_PAD, marginBottom: 10, borderRadius: corner.ticket, backgroundColor: brand.tint },
  cover: { width: 64, alignSelf: 'stretch', minHeight: 64, margin: 10, marginRight: 0, borderRadius: 14 },
  words: { flex: 1, justifyContent: 'center', paddingVertical: 14, paddingLeft: 18, paddingRight: 4 },
  beside: { paddingLeft: 14 },
  title: { fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
  sub: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: brand.ink, marginTop: 2 },
  note: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: brand.ink, marginTop: 5 },
  noteFailed: { color: brand.strong },
  end: { width: 66, alignItems: 'center', justifyContent: 'center' },
  mark: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  markDone: { backgroundColor: brand.orange },
  fresh: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, marginHorizontal: SHEET_PAD, paddingHorizontal: 12 },
  freshText: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
});
