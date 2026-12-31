/**
 * ChangingNowCard — a "Changing Now" card on the NOW dashboard (§4.1/§20/§22).
 *
 * A picture of a place whose current state is shifting, its name written on it, with a state label and the way it is
 * going, a freshness label, and a "Why this?" affordance (§47). Distinct from a feed post: no creator-first stacking,
 * no like/heart hierarchy (§46.2). The first of them is the lead of the page (`lead`), as wide as the screen.
 *
 * Media is rendered through CachedImage (signed-URL hydration + designed
 * fallback) so a private-bucket reference never renders a blank box.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { HelpCircle } from 'lucide-react-native';
import { color, radius, typography } from '../../../theme/tokens.ts';
import { corner, displayText, voice } from '../../../theme/brand.ts';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { WordsShade } from '../../../components/media/WordsShade.tsx';
import type { ChangingNowItem } from '../types/mediaContext.ts';
import type { NowCover } from '../hooks/useNowCovers.ts';
import { codeWords } from '../../../lib/codeWords.ts';
import { relativeAgeLabel } from '../state/freshness.ts';
import { zoneStateLabel } from '../state/cityPulse.ts';
import { StateMark } from './StateMark.tsx';
import { COLUMN, EDGE, PHOTO_STATES, nameSize } from './worldKit.tsx';
import { FreshnessBadge } from './FreshnessBadge.tsx'; import { spokenValue } from '../../../lib/spokenValue.ts';

export interface ChangingNowCardProps {
  item: ChangingNowItem;
  onPress?: (item: ChangingNowItem) => void;
  onWhyThis?: (item: ChangingNowItem) => void;
  /** The size of the picture. It fills the box it is given. */
  width?: number;
  height?: number;
  /** The server's cover of this place, where the card itself came without a picture. */
  cover?: NowCover | null;
  /** The first of the page: no corners, and the headline of the page above its name. */
  lead?: React.ReactNode;
  /** The room that the controls floating over the lead take away at its head. */
  top?: number;
}

export function ChangingNowCard({ item, onPress, onWhyThis, width = 260, height = 300, cover = null, lead, top = 0 }: ChangingNowCardProps) {
  // The state mark appears ONLY when a gated live claim resolved a state; with
  // none, the card carries just its title/subtitle/freshness — never a
  // fabricated "Peak/Building" badge (§46/§46.2).
  const stateText = item.state != null ? zoneStateLabel(item.state) : null;
  const hero = item.heroMedia?.[0] ?? null;
  const own = hero?.thumbnailUrl ?? null, picture = own ?? cover?.uri ?? null;
  // The cover of a place can be older than what is said of the place, so it says how old it is.
  const taken = !own && cover ? relativeAgeLabel(cover.ageMinutes) : null;
  const { fontScale } = useWindowDimensions();
  const isLead = lead !== undefined;
  const size = nameSize(item.title, (width - 28) / Math.max(1, fontScale), 30);
  // The server's word for the crowd, unless it is the word of the state again.
  const said = codeWords(item.subtitle), line = said && said.toLowerCase() !== stateText?.toLowerCase() ? said : null;
  // The headline is no part of the button: it is a heading of its own, and stands in the room the words leave above them.
  // That room is a box and no padding: a browser tells of a new size of the content only.
  const [headline, setHeadline] = useState(0), [words, setWords] = useState(0);
  // With large print the words of the lead need more than its height. It grows with them, and stays a picture above them.
  const tall = isLead ? Math.max(height, top + headline + words + 104) : height;
  return (
    <View style={[styles.card, { width, height: tall }, !isLead && styles.rounded]}>
      <Pressable
        style={({ pressed }) => [styles.press, pressed && styles.cardPressed]}
        onPress={onPress ? () => onPress(item) : undefined}
        accessibilityRole={onPress ? "button" : undefined}
        disabled={!onPress}
        accessibilityLabel={[item.title, stateText, item.uncertaintyLabel].filter(Boolean).join(', ')} accessibilityValue={spokenValue([said, taken && `Picture taken ${taken}`].filter(Boolean).join(', '))}
      >
        <View style={StyleSheet.absoluteFill}>
          {picture ? (
            <CachedImage source={{ uri: picture }} style={styles.heroImg} resizeMode="cover" fallbackBg={color.mute} />
          ) : (
            <View style={[styles.heroImg, styles.heroFallback]} />
          )}
        </View>
        <View style={[styles.words, isLead ? styles.leadWords : styles.tileWords]}>
          <WordsShade colors={PHOTO_STATES} left={isLead ? 2000 : 0} right={isLead ? 2000 : 0} fade={isLead ? 200 : 70} />
          <View style={{ height: headline ? headline + 14 : 0 }} />
          <View style={styles.names} onLayout={(event) => setWords(event.nativeEvent.layout.height)}>
            <Text style={[isLead ? styles.leadTitle : displayText(size), styles.title]} numberOfLines={isLead ? 2 : 3}>{item.title}</Text>
            {line ? <Text style={styles.subtitle} numberOfLines={2}>{line}</Text> : null}
            {/* §18: a changing-now card is a world zone with a live claim — exactly
                where reports can materially disagree. The line shows exactly when
                the server's zone consensus says so (census-media §26, MD152). */}
            {item.uncertaintyLabel ? (
              <Text style={styles.uncertainty} accessibilityRole="alert" testID={`changing-uncertainty-${item.id}`}>
                {item.uncertaintyLabel}
              </Text>
            ) : null}
            <View style={[styles.marks, isLead && item.whyThis ? { paddingRight: 118 * Math.max(1, fontScale) } : null]}>
              {item.state != null ? <StateMark state={item.state} trend={item.trend} /> : null}
              <FreshnessBadge freshness={item.freshness} label={item.freshnessLabel} />
              {taken ? <Text style={styles.taken}>Picture taken {taken}</Text> : null}
            </View>
          </View>
        </View>
      </Pressable>
      {isLead ? (
        <View style={[styles.headline, { bottom: words + LEAD_FOOT + 14 }]} pointerEvents="none" onLayout={(event) => setHeadline(event.nativeEvent.layout.height)}>
          {lead}
        </View>
      ) : null}
      {item.whyThis && onWhyThis ? (
        <Pressable
          style={({ pressed }) => [styles.whyBtn, isLead ? [styles.whyLead, { right: Math.max(0, (width - COLUMN) / 2) + 12 }] : styles.whyTile, pressed && styles.cardPressed]}
          onPress={() => onWhyThis(item)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Why am I seeing this?"
        >
          <HelpCircle size={17} color={color.onInk} strokeWidth={2.3} />
          {isLead || width >= 200 ? <Text style={styles.whyText}>Why this?</Text> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

/** Under the last words of the lead. */
const LEAD_FOOT = 26;

const styles = StyleSheet.create({
  card: { overflow: 'hidden', backgroundColor: '#1B1B18' },
  rounded: { borderRadius: corner.tile },
  press: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', overflow: 'hidden' },
  cardPressed: { opacity: 0.85 },
  heroImg: { width: '100%', height: '100%' },
  heroFallback: { backgroundColor: '#22221E' },
  words: { width: '100%' },
  names: { gap: 2 },
  tileWords: { paddingHorizontal: 14, paddingBottom: 14 },
  leadWords: { maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingBottom: LEAD_FOOT },
  headline: { position: 'absolute', left: 0, right: 0 },
  title: { color: color.onInk },
  leadTitle: { ...voice.section },
  subtitle: { color: color.onInkMute, fontSize: 15, fontWeight: '500', lineHeight: 20 },
  marks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 3, marginTop: 6 },
  taken: { color: color.onInkMute, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  whyBtn: { position: 'absolute', minHeight: 40, minWidth: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: radius.pill, backgroundColor: 'rgba(20,20,22,0.62)' },
  whyTile: { top: 10, right: 10 },
  whyLead: { bottom: 22, paddingHorizontal: 13 },
  whyText: { color: color.onInk, fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2 },
  uncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn, marginTop: 6 },
});
