/** What a row of a list of events, meetups or invitations is made of: the photo with its day, and the words beside it. */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Check, ChevronRight, CircleHelp, Star, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import { eventDay } from '../../lib/eventDateTime.ts';
import { CachedImage } from '../CachedImage.tsx';
import { EventPhoto } from './EventPhoto.tsx';

/** What somebody answered, as a mark. The word always stands beside it. */
export const ANSWER_ICON: Record<string, LucideIcon> = { going: Check, maybe: CircleHelp, interested: Star, cant_go: X, not_going: X };
export const ANSWER_WORD: Record<string, string> = { going: 'Going', maybe: 'Maybe', interested: 'Interested', cant_go: "Can't go" };

/** The day in the time of the place, on a small sheet of a calendar. Hidden from screen readers: the row says when in one sentence. */
export function DayBlock({ iso, zone, live, style }: { iso: string | null | undefined; zone: string | null | undefined; live?: boolean; style?: StyleProp<ViewStyle> }) {
  const day = eventDay(iso, zone, { day: 'numeric' });
  if (!day) return null;
  return (
    <View style={[s.block, live && s.blockLive, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text maxFontSizeMultiplier={1.3} style={s.month}>{eventDay(iso, zone, { month: 'short' })}</Text>
      <Text maxFontSizeMultiplier={1.3} style={s.day}>{day}</Text>
    </View>
  );
}

interface RowPhotoProps {
  coverUrl?: string | null;
  category?: string | null;
  startsAt: string | null | undefined;
  timezone?: string | null;
  live?: boolean;
  onPress?: () => void;
  /** Where the cover comes from. It is said only while that cover is the picture shown. */
  source?: React.ReactNode;
}

/** The photo of a row, a tile as tall as the words beside it. Tapping it does what the row does, so it is no stop of its own. */
export function RowPhoto({ coverUrl, category, startsAt, timezone, live, onPress, source }: RowPhotoProps) {
  const [failed, setFailed] = useState<string | null>(null); // this cover is gone; another one gets its own chance
  const cover = coverUrl?.trim() && failed !== coverUrl ? coverUrl : null;
  return (
    <View style={s.photo}>
      {cover ? (
        <CachedImage source={{ uri: cover }} thumbnailWidth={600} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(cover)} />
      ) : <EventPhoto category={category} shade="none" style={StyleSheet.absoluteFill} />}
      {onPress ? <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onPress} /> : null}
      {cover ? source : null}
      <DayBlock iso={startsAt} zone={timezone} live={live} style={s.onPhoto} />
    </View>
  );
}

/** The first line of a row: a dot while it is on, the state in bold, then what kind it is. */
export function RowState({ live, state, kind }: { live?: boolean; state?: string | null; kind?: string | null }) {
  if (!state && !kind) return null;
  return (
    <View style={s.state}>
      {live ? <View style={s.dot} /> : null}
      {state ? <Text style={s.stateWord}>{state}</Text> : null}
      {kind ? <Text style={s.kind} numberOfLines={2}>{kind}</Text> : null}
    </View>
  );
}

/** What the viewer answered, on a pale pill that opens the event. */
export function AnswerPill({ answer, label, onPress }: { answer: string; label: string; onPress: () => void }) {
  const Icon = ANSWER_ICON[answer] ?? Check;
  return (
    <Pressable style={({ pressed }) => [s.answer, pressed && s.pressed]} onPress={onPress} accessibilityRole="button">
      <Icon size={17} color={brand.ink} strokeWidth={2.6} />
      <Text style={s.answerText}>{label}</Text>
      <ChevronRight size={17} color={brand.ink} strokeWidth={2.4} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  photo: { width: 118, minHeight: 154, alignSelf: 'stretch', borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.soft },
  onPhoto: { position: 'absolute', left: 8, top: 8 },
  block: { minWidth: 48, borderRadius: 16, paddingHorizontal: 9, paddingTop: 6, paddingBottom: 5, alignItems: 'center', backgroundColor: brand.paper },
  blockLive: { backgroundColor: brand.orange },
  month: { fontSize: 13, lineHeight: 15, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  day: { fontSize: 25, lineHeight: 27, fontWeight: '900', letterSpacing: -1.1, color: brand.ink, fontVariant: ['tabular-nums'] },
  state: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, flex: 1 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.orange },
  stateWord: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.2, color: brand.ink },
  kind: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  answer: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 22, paddingLeft: 13, paddingRight: 10, backgroundColor: brand.soft },
  answerText: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
});

/** The words of a row. */
export const rowText = StyleSheet.create({
  title: { ...voice.card, fontSize: 20, lineHeight: 24, color: brand.ink },
  when: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, fontVariant: ['tabular-nums'] },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
});
