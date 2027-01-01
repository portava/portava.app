/**
 * MyWorldMemorySection — the §31 / §31.1 "What you did · your travel memory"
 * surface inside the My World lens.
 *
 * OWNER-ONLY, PRIVATE. This renders the viewer's OWN derived memory groupings
 * (Returned to Place · Favorite atmosphere · Night out with Trip Crew · Saved
 * visual inspiration · Experience matched expectation · Visited / Discovered
 * Hidden Gem) and their §31.1 Hidden Gem Memory lines ("You discovered this
 * Gem.", "You visited before it became popular.", …). Every entry the backend
 * hands us is `visibility: 'owner_only'`; this section frames the whole thing as
 * private to the viewer and is NEVER shown for another user's My World.
 *
 * It reads from what the owner did — it writes nothing and reuses the same
 * allow/deny boundary as the memory settings (so anything forgotten / hidden /
 * sensitive never reaches here). It is purely presentational: given an empty
 * memory surface it renders NOTHING (returns null), so the lens degrades to a
 * clean empty state (§33/§39). No precise-location UI, no fake-live (§46.2).
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Lock } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { voice } from '../../../theme/brand.ts';
import { kit } from './worldKit.tsx';
import type { MyWorldMemory } from '../types/myWorld.ts';
import { isMyWorldMemoryEmpty, visibleMemoryGroups } from '../services/mediaProjection.ts';

export interface MyWorldMemorySectionProps {
  memory: MyWorldMemory;
}

const DEFAULT_PRIVACY_NOTE =
  'Built from what you did. It is private to you and never shown on your public profile or anyone else’s My World.';

export function MyWorldMemorySection({ memory }: MyWorldMemorySectionProps) {
  // Degrade cleanly: nothing to remember yet ⇒ render nothing.
  if (isMyWorldMemoryEmpty(memory)) return null;

  const groups = visibleMemoryGroups(memory);
  const gemLines = memory.hiddenGemMemory;

  const privacyNote = memory.notes[0] ?? DEFAULT_PRIVACY_NOTE;

  return (
    <View style={styles.section} accessibilityLabel="Your travel memory, private to you">
      <View style={styles.headerRow}>
        <Text style={styles.title} accessibilityRole="header">
          Your travel memory
        </Text>
        <View style={styles.privatePill}>
          <Lock size={15} color={color.onInk} strokeWidth={2.4} />
          <Text style={styles.privatePillText}>Private to you</Text>
        </View>
      </View>
      <Text style={styles.subtitle}>{privacyNote}</Text>

      {groups.map((g) => (
        <View key={g.group} style={styles.group}>
          <Text style={styles.groupLabel}>{g.label}</Text>
          {g.description ? <Text style={styles.groupDesc}>{g.description}</Text> : null}
          {g.entries.map((e) => (
            <View key={e.id} style={styles.entryRow}>
              <Text style={styles.entryText}>{e.detail ?? e.title}</Text>
            </View>
          ))}
        </View>
      ))}

      {gemLines.length > 0 ? (
        <View style={styles.group}>
          <Text style={styles.groupLabel}>Hidden Gem Memory</Text>
          <Text style={styles.groupDesc}>Your private history with the Gems you found and kept.</Text>
          {gemLines.map((line, i) => (
            <View key={`${line.gemId}:${line.kind}:${i}`} style={styles.entryRow}>
              <Text style={styles.entryText}>
                {line.label}
                {line.gemName ? <Text style={styles.gemName}> {line.gemName}</Text> : null}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <Text style={styles.footer}>
        Only you can see this. Nothing here is written to a public feed. It is read from your own activity.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { ...kit.inset, gap: 22 },
  headerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 6 },
  title: { ...kit.partTitle, flexShrink: 1 },
  privatePill: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  privatePillText: { color: color.onInk, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { ...kit.line, marginTop: -14 },
  group: { gap: 4 },
  groupLabel: { color: color.onInkMute, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3 },
  groupDesc: { color: color.faint, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 },
  // What they did is the story, so it is what stands large.
  entryRow: { marginTop: 5 },
  entryText: { ...voice.card, color: color.onInk },
  gemName: { color: color.onInkMute },
  footer: { color: color.faint, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 },
});
