/**
 * PerspectiveMosaic — spatial mosaic of perspectives for a place/experience
 * (spec §13 CURRENT VIEW / §46 "spatial mosaics instead of repeated stacked
 * cards").
 *
 * Renders the perspective-group chips (Street · Entrance · Rooftops …) plus an
 * unequal mosaic of perspective tiles. A selected group filters the mosaic.
 * Deliberately NOT a single-column vertical feed (§46.2).
 */
import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { color } from '../../../theme/tokens.ts';
import type { MediaProjection } from '../types/media.ts';
import type { PerspectiveGroup } from '../types/perspective.ts';
import { PerspectiveTile } from './PerspectiveTile.tsx';
import { COLUMN, Mosaic, WorldChip, kit } from './worldKit.tsx';

export interface PerspectiveMosaicProps {
  media: MediaProjection[];
  groups?: PerspectiveGroup[];
  onOpen?: (media: MediaProjection) => void;
  /** The page already shows the first of `media` large, above this. It is not repeated under "All". */
  leadShown?: boolean;
}

const ALL_KEY = '__all__';

export function PerspectiveMosaic({ media, groups, onOpen, leadShown = false }: PerspectiveMosaicProps) {
  const [activeGroup, setActiveGroup] = useState<string>(ALL_KEY);

  const labelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups ?? []) map.set(g.key, g.label);
    return map;
  }, [groups]);

  const filtered = useMemo(() => {
    if (activeGroup === ALL_KEY) return leadShown ? media.slice(1) : media;
    return media.filter((m) => (m.perspectiveKey ?? '') === activeGroup);
  }, [media, activeGroup, leadShown]);

  return (
    <View style={styles.wrap}>
      {groups && groups.length > 0 ? (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.scroll}
          contentContainerStyle={kit.chips}
        >
          <WorldChip title="All" count={media.length} selected={activeGroup === ALL_KEY}
            onPress={() => setActiveGroup(ALL_KEY)}
          />
          {groups.map((g) => (
            <WorldChip key={g.key} title={g.label} count={g.count} selected={activeGroup === g.key}
              onPress={() => setActiveGroup(g.key)}
            />
          ))}
        </ScrollView>
      ) : null}

      {filtered.length === 0 ? leadShown && activeGroup === ALL_KEY ? null : (
        <Text style={styles.empty}>No perspectives in this view yet.</Text>
      ) : (
        <Mosaic items={filtered} keyOf={(m, i) => m.id || `m${i}`}>
          {(m, box) => (
            <PerspectiveTile
              media={m}
              perspectiveLabel={m.perspectiveKey ? labelByKey.get(m.perspectiveKey) ?? null : null}
              height={box.height}
              onOpen={onOpen}
            />
          )}
        </Mosaic>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14 },
  scroll: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  empty: { ...kit.inset, color: color.faint, fontSize: 16, lineHeight: 22, paddingVertical: 14 },
});
