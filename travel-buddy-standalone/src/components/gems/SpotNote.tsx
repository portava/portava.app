import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';

/** Stands where the map of a gem would, and says why there is none. */
export function SpotNote({ icon: Icon, label, title, body }: { icon: LucideIcon; label?: string | null; title?: string; body?: string }) {
  return (
    <View style={s.card}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={64} height={46} tilted /></View>
        <View><Icon size={25} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      {label ? <Text style={s.label}>{label}</Text> : null}
      {title ? <Text style={s.title}>{title}</Text> : null}
      {body ? <Text style={s.body}>{body}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: brand.ink, borderRadius: corner.card, padding: 24, gap: 6 },
  mark: { width: 64, height: 46, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  label: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.accent },
  title: { ...voice.card, color: brand.paper },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.onInk },
});
