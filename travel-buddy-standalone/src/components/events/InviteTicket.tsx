/** An invitation as a ticket: who asks and to what above the tear line, the answers on the stub. */
import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ChevronRight, MapPin } from 'lucide-react-native';
import { brand, corner, displayText } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { InkFace } from './InkFace.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { PAGE_EDGE } from './EventKit.tsx';
import { nameSize } from './eventWords.ts';

interface InviteTicketProps {
  /** The person who asks. Without one the line is left out. */
  from?: { user: React.ComponentProps<typeof InkFace>['user']; avatarUrl?: string | null; name: string } | null;
  /** The words after the name: "invited you to an event". */
  line: string;
  title?: string;
  when?: string | null;
  place?: string | null;
  onOpen?: () => void;
  role?: 'button' | 'link';
  /** The answers. */
  children: React.ReactNode;
  testID?: string;
}

export function InviteTicket({ from, line, title, when, place, onOpen, role = 'button', children, testID }: InviteTicketProps) {
  const { width, fontScale } = useWindowDimensions();
  // Beside the name stand the arrow and its distance. Enlarged system text must not break a word of it.
  const size = (title && nameSize(title, Math.min(width, 720) - 2 * PAGE_EDGE - 2 * 20 - 34, 34)) || 26;
  return (
    <View style={s.ticket} testID={testID}>
      <View style={s.body}>
        {from ? (
          <View style={s.from}>
            <InkFace uri={from.avatarUrl ?? ''} user={from.user} size={avatar.s44} />
            <Text style={s.fromText}><Text style={s.fromName}>{from.name}</Text>{' '}{line}</Text>
          </View>
        ) : null}
        {title ? (
          <Pressable accessibilityRole={role} onPress={onOpen} style={({ pressed }) => [s.event, pressed && s.pressed]}>
            <View style={s.titleRow}>
              <Text style={[displayText(size / Math.max(1, fontScale)), s.title]} numberOfLines={4}>{title}</Text>
              <ChevronRight size={24} color={brand.paper} strokeWidth={2.3} />
            </View>
            {when ? <Text style={s.when}>{when}</Text> : null}
            {place ? (
              <View style={s.place}>
                <MapPin size={18} color={brand.onInk} strokeWidth={2.2} />
                <Text style={s.placeText} numberOfLines={2}>{place}</Text>
              </View>
            ) : null}
          </Pressable>
        ) : null}
      </View>
      <TicketTear ground={brand.paper} line="#5A5A62" />
      <View style={s.stub}>{children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  ticket: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  body: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6, gap: 18 },
  from: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  fromText: { flex: 1, fontSize: 16, lineHeight: 21, letterSpacing: -0.25, color: brand.onInk },
  fromName: { fontWeight: '800', color: brand.paper },
  event: { gap: 7 },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginBottom: 2 },
  title: { color: brand.paper, flex: 1 },
  when: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper, fontVariant: ['tabular-nums'] },
  place: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  placeText: { flex: 1, fontSize: 16, lineHeight: 21, letterSpacing: -0.25, color: brand.onInk },
  stub: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 18, gap: 12 },
});

export const answerRow = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  wide: { flexGrow: 1, flexBasis: 120 },
  third: { flexGrow: 1, flexBasis: 74, paddingHorizontal: 8 },
});
