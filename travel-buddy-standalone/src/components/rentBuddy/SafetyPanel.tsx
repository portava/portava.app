import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

const SAFETY_ITEMS = [
  {
    q: 'How are Buddies verified?',
    a: 'Our team approves every Buddy before they are listed, but not every Buddy is verified. A profile says Verified or Unverified near the top, and Verified means that our team has marked their ID as confirmed. Before any booking is made, you and the Buddy both have to pass an identity check.',
  },
  {
    q: 'What is the Trust Score?',
    a: 'It sums up how somebody behaves on Rumazi: whether they turn up, how they communicate, and how they treat other people. It does not say that their ID was checked.',
  },
  {
    q: 'Are meetups always in public?',
    a: 'Every meetup has to start in a public place. A booking that names a private home or a private room as the meeting place is turned down. You control where you go at all times.',
  },
  {
    q: 'What if something goes wrong?',
    a: 'Every booking includes in-app reporting to our safety team. In immediate danger, call the local emergency services first. During the meetup you can also share your location with a trusted contact for up to an hour.',
  },
];

/** Everything that keeps a meetup safe, and what the service is not, on one dark ground so that it is read as one promise. */
export function SafetyPanel() {
  const [open, setOpen] = useState<number | null>(null);
  const { fontScale } = useWindowDimensions();
  return (
    <View style={s.panel}>
      <View style={s.badge}>
        <TicketShape width={66} height={46} tilted />
        <View style={s.badgeIcon}><ShieldCheck size={26} color={brand.ink} strokeWidth={2.2} /></View>
      </View>
      <Text accessibilityRole="header" style={[displayText(Math.round(44 / Math.max(1, Math.min(fontScale, 1.35)))), s.title]}>Meeting safely</Text>
      <View style={s.list}>
        {SAFETY_ITEMS.map((item, i) => (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === i }} {...webState({ expanded: open === i })} key={i}
            style={({ pressed }) => [s.item, i > 0 && s.line, pressed && s.pressed]} onPress={() => setOpen(open === i ? null : i)}>
            <View style={s.row}>
              <Text style={s.q}>{item.q}</Text>
              {open === i ? <ChevronUp size={22} strokeWidth={2.2} color={brand.accent} /> : <ChevronDown size={22} strokeWidth={2.2} color={brand.onInk} />}
            </View>
            {open === i && <Text style={s.a}>{item.a}</Text>}
          </Pressable>
        ))}
      </View>

      {/* Legal disclaimer */}
      <View style={s.legal}>
        <Text style={s.legalTitle}>Community Companionship Only</Text>
        <Text style={s.legalText}>
          Rent a Buddy is a local guide and travel companionship service. It is <Text style={s.not}>not</Text> a dating,
          escort, adult-service, romantic, or sexual-service platform. All meetups begin at
          public locations. Both parties are responsible for their own safety and local law compliance.
          {'\n\n'}In a genuine emergency, contact local services immediately (112 / 911 / 999).
        </Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  panel: { backgroundColor: brand.ink, borderRadius: corner.card + 8, paddingHorizontal: 22, paddingTop: 34, paddingBottom: 26 },
  badge: { width: 66, height: 46, alignItems: 'center', justifyContent: 'center', marginBottom: 20, marginLeft: 4 },
  badgeIcon: { position: 'absolute' },
  title: { color: brand.paper },
  list: { marginTop: 14 },
  item: { minHeight: 64, justifyContent: 'center', paddingVertical: 18 },
  line: { borderTopWidth: 1, borderColor: brand.inkLine },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  q: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.paper, flex: 1 },
  a: { fontSize: 16, lineHeight: 24, letterSpacing: -0.2, color: brand.onInk, marginTop: 10 },
  legal: { marginTop: 12, padding: 20, borderRadius: corner.ticket, backgroundColor: '#232327' },
  legalTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, marginBottom: 8 },
  legalText: { fontSize: 14, lineHeight: 21, letterSpacing: -0.1, color: brand.onInk },
  not: { fontWeight: '700', color: brand.paper },
  pressed: { opacity: 0.8 },
});
