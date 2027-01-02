/**
 * ContributorTrustChips — Media v2 Phase 10 (§25 Creator Popularity vs
 * Intelligence Trust).
 *
 * Where a contributor/perspective is shown, this surfaces the three §25
 * INTELLIGENCE-TRUST dimensions — Contributor Reliability / Place Expertise /
 * Live Accuracy — as calm trust CONTEXT (GET /api/v1/media/contributors/:id/
 * reputation). It is EXPLICITLY NOT a follower/like count, NOT a leaderboard,
 * NOT a vanity metric: the data carries no social field and the caption states
 * the boundary in words ("Intelligence trust · not popularity").
 *
 * FLAG-GATED + DEGRADE (§19/§33/§46): reads `media_request_a_view_enabled`;
 * hidden when off/unknown, so existing screens are untouched. A 404 / empty /
 * error, or an empty reputation (pre-launch, no signal), renders NOTHING — never
 * a hollow "0% trust" row, never a throw.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { color } from '../../../theme/tokens.ts';
import { displayText } from '../../../theme/brand.ts';
import { kit } from './worldKit.tsx';
import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx';
import { REQUEST_A_VIEW_FLAG } from './RequestAViewPrompt.tsx';
import {
  fetchContributorReputation,
  reputationDisplayDimensions,
  REPUTATION_TRUST_CAPTION,
} from '../services/viewRequest.ts';
import type { ContributorReputation, ReputationDimension } from '../types/viewRequest.ts';
import { webState } from '../../../lib/spokenOnWeb.ts';

export interface ContributorTrustChipsProps {
  /** The contributor's user id (a UUID). Required. */
  contributorId: string;
  /** Optional place/subject id to scope the Place-Expertise dimension. */
  subjectId?: string | null;
}

export function ContributorTrustChips({ contributorId, subjectId = null }: ContributorTrustChipsProps) {
  const { isEnabled } = useFeatureFlags();
  const enabled = isEnabled(REQUEST_A_VIEW_FLAG);

  const [reputation, setReputation] = useState<ContributorReputation | null>(null);
  const [explained, setExplained] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !contributorId) {
      setReputation(null);
      return;
    }
    const controller = new AbortController();
    void fetchContributorReputation(contributorId, { subjectId, signal: controller.signal }).then((res) => {
      if (controller.signal.aborted || !mounted.current) return;
      setReputation(res.ok ? res.data : null);
    });
    return () => controller.abort();
  }, [enabled, contributorId, subjectId]);

  const dimensions: ReputationDimension[] = reputationDisplayDimensions(reputation);
  // Nothing extra renders when off / empty / error (§46 calm, no hollow rows).
  if (dimensions.length === 0) return null;

  const Chevron = explained ? ChevronUp : ChevronDown;
  return (
    <View style={s.wrap} accessibilityRole="summary" accessibilityLabel="Intelligence trust context">
      <View style={s.figures}>
        {dimensions.map((d) => (
          <View key={d.key} style={s.column}>
            <Text style={s.figure}>{d.percentLabel}</Text>
            <Text style={s.label}>{d.label}</Text>
          </View>
        ))}
      </View>
      {/* The boundary, stated plainly. This is trust context, not popularity. A tap says what each figure means. */}
      <Pressable style={({ pressed }) => [s.boundary, pressed && kit.pressed]} onPress={() => setExplained((on) => !on)} accessibilityRole="button" accessibilityState={{ expanded: explained }} {...webState({ expanded: explained })}>
        <Text style={s.caption}>{REPUTATION_TRUST_CAPTION}</Text>
        <Chevron size={18} color={color.onInkMute} strokeWidth={2.4} />
      </Pressable>
      {explained ? dimensions.map((d) => (
        <Text key={d.key} style={s.desc}><Text style={s.descName}>{d.label}. </Text>{d.description}</Text>
      )) : null}
    </View>
  );
}

// It stands on the ink of the perspective viewer, without a box of its own.
const s = StyleSheet.create({
  wrap: { gap: 6 },
  figures: { flexDirection: 'row', gap: 12 },
  column: { flex: 1, minWidth: 0 },
  figure: { ...displayText(27), color: color.onInk, fontVariant: ['tabular-nums'] },
  label: { color: color.onInkMute, fontSize: 13, lineHeight: 17, fontWeight: '600' },
  boundary: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  caption: { color: color.onInkMute, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  desc: { color: color.onInkMute, fontSize: 15, lineHeight: 21 },
  descName: { color: color.onInk, fontWeight: '700' },
});
