/**
 * The parts of a card over the map: photo first, the name in large print, then the facts.
 *
 * Three papers, as in the rest of the app. A place, a person, a gem and a trip stand on white. An event is a ticket: ink
 * with an orange button while it is ahead, and orange with ink words while it happens (EventTicket.tsx).
 */
import React, { createContext, useContext } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  BedDouble, CalendarDays, HeartPulse, Landmark, MapPin, Martini, Mountain, Palette, ShoppingBag, TrainFront, Trees,
  Umbrella, Utensils, Wrench, type LucideIcon,
} from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { dot, maxTextScale } from '../../theme/tokens.ts';
import { eventDay } from '../../lib/eventDateTime.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { mapInk } from './mapLook.ts';

export const PAPERS = {
  paper: { ground: brand.paper, edge: brand.paper, words: brand.ink, quiet: brand.secondary, well: brand.soft, main: brand.ink, onMain: brand.paper },
  ink: { ground: mapChrome.surface, edge: mapChrome.hairlineStrong, words: mapInk.words, quiet: mapInk.quiet, well: mapChrome.surfaceInset, main: brand.orange, onMain: brand.ink },
  now: { ground: brand.orange, edge: brand.orange, words: brand.ink, quiet: brand.ink, well: 'rgba(255,255,255,0.24)', main: brand.ink, onMain: brand.paper },
} as const;
export type Paper = keyof typeof PAPERS;

/** Which paper the parts of a card stand on. */
export const CardPaper = createContext<Paper>('paper');
export const usePaper = () => PAPERS[useContext(CardPaper)];

/** The signs of the kinds of place, by the names of utils/placeCategoryFallback.ts. */
const PLACE_SIGN: Record<string, LucideIcon> = {
  'Food & Dining': Utensils, Nightlife: Martini, Activities: Mountain, Events: CalendarDays, Beach: Umbrella, Transport: TrainFront,
  Places: Landmark, 'Arts & Culture': Palette, Outdoors: Trees, Shopping: ShoppingBag, Services: Wrench, Health: HeartPulse,
  Lodging: BedDouble, Park: Trees, Museum: Landmark, Landmark,
};
export const placeSign = (label: string): LucideIcon => PLACE_SIGN[label] ?? MapPin;

/** The side of the picture of a card. */
export const CARD_PICTURE = 88;

/** The picture, whatever is in it. */
export function CardPicture({ children }: { children: React.ReactNode }) {
  return <View style={[s.picture, { backgroundColor: usePaper().well }]}>{children}</View>;
}

/** Nothing to show in the picture: the kind of the thing on a ticket. */
export function CardSign({ icon: Icon }: { icon: LucideIcon }) {
  const p = usePaper();
  return (
    <View style={s.sign}>
      <View style={s.signTicket}><TicketShape width={62} height={44} fill={p.main} tilted /></View>
      <View><Icon size={24} color={p.onMain} strokeWidth={2.2} /></View>
    </View>
  );
}

/** The day of an event without a cover, in heavy figures; null when it has no day. */
export function CardDay({ startsAt, timezone }: { startsAt: string | null | undefined; timezone: string | null | undefined }) {
  const p = usePaper(), day = eventDay(startsAt, timezone, { day: 'numeric' });
  if (!day) return null;
  return (
    <View style={s.sign}>
      <Text style={[s.day, { color: p.words }]} maxFontSizeMultiplier={maxTextScale.tight}>{day}</Text>
      <Text style={[s.month, { color: p.quiet }]} maxFontSizeMultiplier={maxTextScale.tight}>{eventDay(startsAt, timezone, { month: 'short' })}</Text>
    </View>
  );
}

/** The name, what stands below it, and the facts. */
export function CardWords({ name, sub, lines = 1, capital, children }: {
  name: string; sub?: string | null; lines?: number;
  /** The line below the name is a code of the data ("street food"), so it gets capitals. */
  capital?: boolean; children?: React.ReactNode;
}) {
  const p = usePaper();
  return (
    <>
      <Text style={[s.name, { color: p.words }]} numberOfLines={lines}>{name}</Text>
      {sub ? <Text style={[s.sub, capital && s.capital, { color: p.quiet }]} numberOfLines={1}>{sub}</Text> : null}
      {children ? <View style={s.facts}>{children}</View> : null}
    </>
  );
}

/** One fact: a small sign and a bold word. */
export function CardFact({ icon: Icon, tint, dotTint, filled, children }: {
  icon?: LucideIcon; tint?: string; dotTint?: string; filled?: boolean; children: React.ReactNode;
}) {
  const p = usePaper();
  return (
    <View style={s.fact}>
      {Icon ? <Icon size={14} color={tint ?? p.quiet} fill={filled ? tint ?? p.quiet : 'none'} strokeWidth={2.4} /> : null}
      {dotTint ? <View style={[s.dot, { backgroundColor: dotTint }]} /> : null}
      <Text style={[s.factText, { color: p.words }]} numberOfLines={1}>{children}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  picture: { width: CARD_PICTURE, height: CARD_PICTURE, borderRadius: corner.tile - 4, overflow: 'hidden', flexShrink: 0 },
  sign: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  signTicket: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  day: { fontSize: 38, lineHeight: 39, fontWeight: '900', letterSpacing: -2, fontVariant: ['tabular-nums'] },
  month: { fontSize: 14, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2 },
  name: { fontSize: 20, lineHeight: 23, fontWeight: '800', letterSpacing: -0.7 },
  sub: { fontSize: 14, lineHeight: 18, letterSpacing: -0.15, marginTop: 1 },
  capital: { textTransform: 'capitalize' },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 2, marginTop: 3 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', flexShrink: 1 },
  factText: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, flexShrink: 1 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
});
