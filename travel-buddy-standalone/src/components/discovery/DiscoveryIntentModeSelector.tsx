/**
 * DiscoveryIntentModeSelector — Sensing §8's eight intent modes on the
 * Discovery screen. census-discovery §71 (lane P31), rows A05 and DV-42.
 *
 * Sensing §8: "Support intent modes using the same shared intelligence: Right
 * Now, Tonight, Explore, Quiet, Social, High Energy, Nearby, Trip." The chosen
 * mode is sent as `?intentMode=` on GET /discovery (services/discovery.ts); the
 * server's live rank reads it.
 *
 * SHOWN ONLY WHEN THE SERVER REPORTS THE CAPABILITY. The live rank that reads
 * the mode is gated by `discovery_live_rank_enabled` (migration 2850, seeded
 * FALSE). With it off the server ignores the mode, so a selector would be
 * decorative, which DSV2-03 rules out ("UI selection is not merely
 * decorative"). The app already reads server flags through FeatureFlagsContext,
 * which is fail-soft: an unreadable or absent flag is OFF. So capability
 * unknown ⇒ hidden. Whether to show it while 2850 is off is an owner question
 * (census-discovery §71); this is the fail-safe answer until it is decided.
 *
 * NO DEFAULT. Nothing is chosen until the user chooses. Pressing the chosen
 * mode again clears it, which sends today's request. The screen holds the
 * choice in memory for the session; it is not persisted (no spec states a
 * persistence rule).
 *
 * Labels are the spec's mode names verbatim. Owner-overrulable copy.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import {
  DISCOVERY_INTENT_MODES,
  DISCOVERY_INTENT_MODE_LABELS,
  DISCOVERY_LIVE_RANK_FLAG,
  type DiscoveryIntentMode,
} from '../../services/discovery.ts';
import { brand } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

/** True only when the server reports that it ranks on the intent mode. */
export function useDiscoveryIntentModeCapability(): boolean {
  const { isEnabled } = useFeatureFlags();
  return isEnabled(DISCOVERY_LIVE_RANK_FLAG);
}

interface Props {
  /** The chosen mode, or null for none. */
  selected: DiscoveryIntentMode | null;
  /** Called with the mode pressed, or null when the chosen mode is pressed again. */
  onChange: (mode: DiscoveryIntentMode | null) => void;
}

export function DiscoveryIntentModeSelector({ selected, onChange }: Props) {
  const capable = useDiscoveryIntentModeCapability();
  if (!capable) return null;
  return (
    <View style={styles.group}>
      <Text style={styles.title}>In the mood for</Text>
      <View style={styles.row} testID="discovery-intent-mode-selector" accessibilityLabel="Intent mode">
      {DISCOVERY_INTENT_MODES.map((mode) => {
        const active = mode === selected;
        return (
          <Pressable
            key={mode}
            testID={`discovery-intent-mode-${mode}`}
            style={[styles.chip, active && styles.chipActive]}
            onPress={() => onChange(active ? null : mode)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }} {...webState({ selected: active })}
          >
            <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>
              {DISCOVERY_INTENT_MODE_LABELS[mode]}
            </Text>
          </Pressable>
        );
      })}
      </View>
    </View>
  );
}

// The Discovery screen's chips (app/(tabs)/discovery.tsx `chip`), so that the groups read as one panel.
const styles = StyleSheet.create({
  group: { paddingHorizontal: 20, paddingTop: 22, paddingBottom: 10, gap: 10 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, paddingVertical: 10, backgroundColor: brand.soft },
  chipActive: { backgroundColor: brand.ink },
  chipLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  chipLabelActive: { color: brand.paper },
});
