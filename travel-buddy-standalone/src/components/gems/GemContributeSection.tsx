/**
 * GemContributeSection — §16.3 structured gem contributions.
 *
 * Offers the nine structured contribution actions (still here / still worth it /
 * access changed / closed / too crowded / seasonal / harder to reach / better
 * entrance / no longer hidden). Each is an OBSERVATION the visitor shares; the
 * backend guarantees a single one never flips the gem's canonical state, so the
 * copy here frames it as "an update", never a verdict.
 *
 * Posts to POST /hidden-gems/:id/contribute via contributeToGem(). On success
 * the freshly-derived (still community-derived, not flipped) gemState +
 * gemConfidence are handed back to the parent so the visible status can update.
 *
 * Additive: this sits alongside the existing verify-visit / report UI and does
 * not replace them. It reuses the gem-protection model — no precise-location
 * capture, no popularity language.
 */
import React, { useState, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Check, CircleX, DoorOpen, Earth, Footprints, KeyRound, Lock, MapPinCheck, Sun, ThumbsUp, Users, type LucideIcon } from 'lucide-react-native';
import {
  GEM_CONTRIBUTION_ACTIONS,
  type GemContributionType,
  type GemState,
  type GemConfidence,
} from '../../lib/gems/gemStateDisplay.ts';
import { contributeToGem } from '../../services/hiddenGems.ts'; import { brand, corner, voice } from '../../theme/brand.ts';

const MARKS: Record<GemContributionType, LucideIcon> = {
  still_here: MapPinCheck, still_worth_it: ThumbsUp, access_changed: KeyRound, closed: CircleX, too_crowded: Users,
  seasonal: Sun, harder_to_reach: Footprints, better_entrance: DoorOpen, no_longer_hidden: Earth,
};

export interface GemContributeSectionProps {
  gemId: string;
  isAuthed: boolean;
  /** Called after a successful contribution with the re-derived projection. */
  onContributed?: (gemState: GemState | null, gemConfidence: GemConfidence | null) => void;
  /** Set when this section is opened from a media item's action rail (§45 Media → Contribution). */
  originMediaId?: string | null;
}

type SubmitState =
  | { kind: 'idle' }
  | { kind: 'submitting'; type: GemContributionType }
  | { kind: 'done'; type: GemContributionType; already: boolean }
  | { kind: 'error' };

export function GemContributeSection({ gemId, isAuthed, onContributed, originMediaId }: GemContributeSectionProps) {
  const [submit, setSubmit] = useState<SubmitState>({ kind: 'idle' });

  const handlePress = useCallback(async (type: GemContributionType) => {
    if (submit.kind === 'submitting') return;
    setSubmit({ kind: 'submitting', type });
    try {
      const res = await contributeToGem(gemId, type, undefined, { originMediaId });
      setSubmit({ kind: 'done', type, already: res.alreadyObserved });
      onContributed?.(res.gemState, res.gemConfidence);
    } catch {
      setSubmit({ kind: 'error' });
    }
  }, [gemId, submit.kind, onContributed, originMediaId]);

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>Been here recently?</Text>
      <Text style={styles.subtitle}>
        Share what you found. It helps keep this gem accurate. One update is an
        observation, not the final word.
      </Text>

      {!isAuthed ? (
        <View style={styles.signedOut}>
          <Lock size={18} strokeWidth={2.3} color={brand.paper} />
          <Text style={styles.feedback}>Sign in to share an update.</Text>
        </View>
      ) : (
        <>
          <View style={styles.grid}>
            {GEM_CONTRIBUTION_ACTIONS.map((action) => {
              const isThis = submit.kind === 'submitting' && submit.type === action.type;
              const isDoneThis = submit.kind === 'done' && submit.type === action.type;
              const Mark = isDoneThis ? Check : MARKS[action.type], fg = isDoneThis ? brand.ink : brand.paper;
              return (
                <Pressable
                  key={action.type}
                  style={({ pressed }) => [styles.chip, isDoneThis && styles.chipDone, pressed && styles.chipPressed]}
                  onPress={() => handlePress(action.type)}
                  disabled={submit.kind === 'submitting'}
                  accessibilityRole="button"
                  accessibilityLabel={action.description} accessibilityState={{ busy: isThis }}
                >
                  {isThis ? <ActivityIndicator size="small" color={fg} /> : <Mark size={18} strokeWidth={2.3} color={fg} />}
                  <Text style={[styles.chipText, { color: fg }]}>{action.label}</Text>
                </Pressable>
              );
            })}
          </View>

          {submit.kind === 'done' ? (
            <Text style={styles.feedback}>
              {submit.already
                ? "You'd already shared this. Thanks for confirming."
                : 'Thanks, your observation was noted.'}
            </Text>
          ) : null}
          {submit.kind === 'error' ? (
            <Text accessibilityRole="alert" style={[styles.feedback, styles.feedbackError]}>Could not save that just now. Try again.</Text>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // An ink card of its own: it stands on the white gem page and in the dark panel of Roam alike.
  card: { backgroundColor: brand.ink, borderRadius: corner.card, marginHorizontal: 16, padding: 22, gap: 8 },
  title: { ...voice.section, color: brand.paper },
  subtitle: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.onInk, marginBottom: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 23, paddingHorizontal: 16, backgroundColor: brand.inkLine },
  chipDone: { backgroundColor: brand.orange },
  chipPressed: { opacity: 0.8, transform: [{ scale: 0.975 }] },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },
  feedback: { flexShrink: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, marginTop: 6 },
  feedbackError: { color: brand.accent },
  signedOut: { flexDirection: 'row', alignItems: 'center', gap: 9 },
});
