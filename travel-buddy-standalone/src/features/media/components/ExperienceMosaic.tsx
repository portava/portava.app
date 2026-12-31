/**
 * ExperienceMosaic — experience projection cards (spec §23).
 *
 * Media organized around real-world experiences (Sunset at My Khe, Beach
 * Festival, Friday Night An Thuong). The first is a poster from edge to edge with
 * its name on the picture. The others follow as collages of up to three pictures,
 * the large one on the left and on the right in turn, with their names below.
 * Each shows coverage (perspectives / contributors) + freshness — coverage
 * is a corroboration signal, not a popularity counter (§25/§46.2).
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import { corner } from '../../../theme/brand.ts';
import { WordsShade } from '../../../components/media/WordsShade.tsx';
import { ZONE_COLOR } from '../state/stateColors.ts';
import { COLUMN, EDGE, GAP, PHOTO_STATES, kit, nameSize, useRoom } from './worldKit.tsx';
import { CachedImage } from '../../../components/CachedImage.tsx';
import type { MediaExperienceProjection, ExperienceState } from '../types/mediaExperience.ts';
import { FreshnessBadge } from './FreshnessBadge.tsx'; import { freshnessClassLabel } from '../state/freshness.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';

export interface ExperienceMosaicProps {
  experiences: MediaExperienceProjection[];
  onOpen?: (experience: MediaExperienceProjection) => void;
}

const STATE_LABEL: Record<ExperienceState, string> = {
  upcoming: 'Upcoming',
  starting: 'Starting',
  building: 'Building',
  peak: 'Peak',
  winding_down: 'Winding down',
  ended: 'Ended',
  typical: 'Typical',
};

/** A state that a place can be in too has the colour it has there. */
const stateColor = (state: ExperienceState) => (ZONE_COLOR as Partial<Record<ExperienceState, string>>)[state] ?? color.onInk;

const coverage = (exp: MediaExperienceProjection) =>
  `${exp.perspectiveCount} ${exp.perspectiveCount === 1 ? 'perspective' : 'perspectives'}${exp.contributorCount > 0 ? ` · ${exp.contributorCount} ${exp.contributorCount === 1 ? 'contributor' : 'contributors'}` : ''}`;

export function ExperienceMosaic({ experiences, onOpen }: ExperienceMosaicProps) {
  const [room, onLayout] = useRoom(), { fontScale, height } = useWindowDimensions();
  const column = Math.min(room, COLUMN), scale = Math.max(1, fontScale);
  return (
    <View style={styles.list} onLayout={onLayout}>
      {experiences.map((exp, at) => {
        const heroes = exp.heroMedia.slice(0, 3), poster = at === 0 && heroes.length > 0;
        const words = (
          <>
            <Text style={[styles.title, sized(nameSize(exp.title, (column - 2 * EDGE) / scale, poster ? 52 : 34, 25))]}>
              {exp.title}
            </Text>
            <View style={styles.facts}>
              {exp.currentState ? <Text style={[styles.state, { color: stateColor(exp.currentState) }]}>{STATE_LABEL[exp.currentState]}</Text> : null}
              <Text style={styles.coverage}>{coverage(exp)}</Text>
              <FreshnessBadge freshness={exp.freshness} />
            </View>
          </>
        );
        return (
          <Pressable disabled={!onOpen}
            key={exp.id}
            style={({ pressed }) => [poster ? [styles.poster, { minHeight: Math.round(Math.max(420, Math.min(room * 1.28, height * 0.66))) }] : kit.inset, pressed && kit.pressed]}
            onPress={onOpen ? () => onOpen(exp) : undefined}
            accessibilityRole="button"
            accessibilityLabel={exp.title} accessibilityValue={spokenValue([exp.currentState && STATE_LABEL[exp.currentState], coverage(exp), freshnessClassLabel(exp.freshness)].filter(Boolean).join(', '))}
          >
            {poster ? (
              <>
                <View style={StyleSheet.absoluteFill}><Hero uri={heroes[0].thumbnailUrl} /></View>
                <View style={styles.posterWords}>
                  <WordsShade colors={PHOTO_STATES} left={2000} right={2000} fade={190} />
                  {words}
                </View>
              </>
            ) : (
              <>
                <Collage uris={heroes.map((m) => m.thumbnailUrl ?? null)} flip={at % 2 === 0} />
                {words}
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const sized = (size: number) => ({ fontSize: size, lineHeight: Math.ceil(size * 1.03), letterSpacing: -0.04 * size });

function Hero({ uri }: { uri: string | null | undefined }) {
  return uri ? <CachedImage source={{ uri }} style={styles.heroImg} resizeMode="cover" fallbackBg={color.mute} />
    : <View style={[styles.heroImg, styles.heroFallback]} />;
}

/** One picture across, two side by side, or a large one beside two. */
function Collage({ uris, flip }: { uris: (string | null)[]; flip: boolean }) {
  const [first = null, ...rest] = uris;
  return (
    <View style={[styles.collage, flip && styles.flipped]}>
      <View style={styles.large}><Hero uri={first} /></View>
      {rest.length > 0 ? (
        <View style={styles.side}>
          {rest.map((uri, i) => <View key={i} style={styles.small}><Hero uri={uri} /></View>)}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 40 },
  heroImg: { width: '100%', height: '100%' },
  heroFallback: { backgroundColor: '#22221E' },
  poster: { width: '100%', overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: '#1B1B18' },
  posterWords: { ...kit.column, paddingHorizontal: EDGE, paddingBottom: 24 },
  collage: { height: 268, flexDirection: 'row', gap: GAP, marginBottom: 14, borderRadius: corner.card, overflow: 'hidden' },
  flipped: { flexDirection: 'row-reverse' },
  large: { flex: 62 },
  side: { flex: 38, gap: GAP },
  small: { flex: 1 },
  title: { color: color.onInk, fontWeight: '900' },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 3, marginTop: 8 },
  state: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.35 },
  coverage: { color: color.onInkMute, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
});
