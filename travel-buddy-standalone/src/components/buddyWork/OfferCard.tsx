import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pencil, Trash2 } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { Big, PAD, Words } from '../rentabuddy/BookingKit.tsx';
import { ServicePhoto } from './WorkKit.tsx';

/** Something a Buddy offers, a package or an extra, with its price in large print and the two things to do with it. */
export function OfferCard({ service, title, facts, price, status, live, children, onEdit, onDelete }: React.PropsWithChildren<{
  /** A package shows its kind of service. An extra belongs to any of them and shows none. */ service?: string;
  title: string; facts?: string; price: string; status: string; /** Travellers can see it. */ live: boolean; onEdit: () => void; onDelete: () => void;
}>) {
  const pill = <View style={[s.pill, live ? s.pillLive : service ? null : s.pillPaper]}><Text style={s.pillText}>{status}</Text></View>;
  return (
    <View style={s.card}>
      {service ? (
        <View style={s.photo}>
          <ServicePhoto service={service} style={StyleSheet.absoluteFill} />
          {pill}
          <View>
            <Text style={s.title}>{title}</Text>
            {facts ? <Text style={s.facts}>{facts}</Text> : null}
          </View>
        </View>
      ) : null}
      <View style={s.body}>
        {service ? null : <Text style={[s.title, s.titlePlain]}>{title}</Text>}
        <View style={s.priceRow}>
          <Big most={42} inset={2 * PAD + 40} style={s.price}>{price}</Big>
          {service ? null : pill}
        </View>
        {React.Children.map(children, (line) => (typeof line === 'string' ? <Words>{line}</Words> : line))}
        <View style={s.actions}>
          <SettingsButton tone="ink" icon={Pencil} label="Edit" accessibilityLabel={`Edit ${title}`} onPress={onEdit} style={s.edit} />
          <SettingsButton tone="paper" icon={Trash2} label="Delete" accessibilityLabel={`Delete ${title}`} onPress={onDelete} style={s.remove} />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  photo: { minHeight: 216, justifyContent: 'space-between', gap: 40, padding: 16, backgroundColor: brand.ink },
  title: { ...voice.section, color: brand.paper },
  titlePlain: { color: brand.ink },
  facts: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  pill: { alignSelf: 'flex-start', minHeight: 34, justifyContent: 'center', borderRadius: 17, paddingHorizontal: 15, paddingVertical: 5, backgroundColor: brand.paper },
  pillLive: { backgroundColor: brand.orange },
  pillPaper: { backgroundColor: brand.paper },
  pillText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  body: { padding: 18, gap: 10 },
  price: { color: brand.ink, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  edit: { flexGrow: 2, flexBasis: 130 },
  remove: { flexGrow: 1, flexBasis: 120 },
});
