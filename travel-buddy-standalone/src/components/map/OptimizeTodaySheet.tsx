/**
 * OptimizeTodaySheet — the §11 "Optimize Today" proposal.
 *
 * THE RULE THIS COMPONENT ENFORCES
 * ================================
 * Spec §11: "Proposed changes require user acceptance; the map should not
 * silently rewrite the canonical Trip."
 *
 * So this sheet is a *diff viewer with two buttons*, never an applier. It shows
 * what would move, why it would move, and what it would cost — then hands the
 * decision back through `onAccept` / `onDismiss`. It calls neither
 * `acceptProposal` nor `dismissProposal` itself: those return data the CALLER
 * persists, and putting the call in here would put the write one careless
 * refactor away from happening on render.
 *
 * `optimizeToday` already guarantees the proposal is a deep copy, so nothing
 * this component does can reach the caller's stops either.
 *
 * WHY THE RATIONALE IS NOT DECORATION
 * ===================================
 * §11 lists eight factors a proposal may weigh (distance, reservation times,
 * event schedules, live conditions, closing times, crew position, saved ideas,
 * weather). `optimizeToday` cites only the factors that ACTUALLY moved
 * something, so an empty rationale means nothing had a reason to move — and the
 * sheet says exactly that rather than inventing a justification. A reordering
 * the user cannot explain to themselves is one they should not accept.
 *
 * Dark-mode-first per §4, matching AskCompassBar / LivePulseCard chrome so the
 * floating surfaces read as one system.
 */
import React, { useMemo } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  CloudSun,
  Footprints,
  Minus,
  Plus,
  Sparkles,
  Users,
} from 'lucide-react-native';
import { avatar, space, radius } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk } from './mapLook.ts';
import { MAP_SHEET_PAD, MapSheetButton, MapSheetGrip, MapSheetHeader, MapSheetLabel, MapSheetMessage, mapSheet } from './MapSheetParts.tsx';
import { proposalMoves } from '../../features/trips/map/tripMapModel.ts';
import type {
  OptimizeFactor,
  OptimizeProposal,
  ProposalMove,
} from '../../features/trips/map/tripMapModel.ts';

/** One icon per §11 factor, so a rationale line is scannable without reading it. */
const FACTOR_ICON: Record<OptimizeFactor, React.ComponentType<any>> = {
  distance: Footprints,
  reservation_times: Clock,
  event_schedules: Sparkles,
  live_conditions: Sparkles,
  closing_times: Clock,
  crew_position: Users,
  saved_ideas: Plus,
  weather: CloudSun,
};

export interface OptimizeTodaySheetProps {
  /** The proposal to present. `null` renders nothing. */
  proposal: OptimizeProposal | null;
  /**
   * The user accepted. The CALLER calls `acceptProposal(proposal, at)` and
   * persists the result — this component never writes.
   */
  onAccept: (proposal: OptimizeProposal) => void;
  /** The user declined. The canonical ordering stands. */
  onDismiss: (proposal: OptimizeProposal) => void;
  onClose?: () => void;
}

function MoveRow({ move }: { move: ProposalMove }) {
  const moved = move.delta != null && move.delta !== 0;
  const up = move.delta != null && move.delta < 0;

  const Icon = move.added ? Plus : moved ? (up ? ArrowUp : ArrowDown) : Minus;
  /** What moves to the front, or is new, stands out; what stays is quiet. */
  const tint = move.added || (moved && up) ? mapInk.accent : mapInk.quiet;

  return (
    <View style={styles.moveRow}>
      <Text style={[styles.movePos, !move.added && !moved && styles.movePosStill]}>{move.to + 1}</Text>
      <Text style={styles.moveTitle}>
        {move.title}
      </Text>
      <View style={styles.moveDelta}>
        <Icon size={17} color={tint} strokeWidth={2.5} />
        <Text style={[styles.moveDeltaText, { color: tint }]}>
          {move.added
            ? 'Added'
            : moved
              ? `${up ? 'Up' : 'Down'} ${Math.abs(move.delta as number)}`
              : 'Same'}
        </Text>
      </View>
    </View>
  );
}

export function OptimizeTodaySheet({
  proposal,
  onAccept,
  onDismiss,
  onClose,
}: OptimizeTodaySheetProps) {
  const insets = useSafeAreaInsets();
  const moves = useMemo(() => (proposal ? proposalMoves(proposal) : []), [proposal]);

  if (!proposal) return null;

  const { rationale, unchanged, distanceKm, insertions } = proposal;
  const saved = distanceKm.current - distanceKm.proposed;
  const changedCount = moves.filter((m) => m.added || (m.delta != null && m.delta !== 0)).length;

  return (
    <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
      <MapSheetGrip />
      <MapSheetHeader
        title="Optimize today"
        subtitle={unchanged
          ? 'Your plan is already in a good order'
          : `${changedCount} ${changedCount === 1 ? 'change' : 'changes'} proposed`}
        onClose={onClose}
      />

      {unchanged ? (
        <MapSheetMessage
          style={styles.unchanged}
          icon={Check}
          title="Nothing worth moving right now"
          text="Your current order already accounts for what Rumazi can see."
        />
      ) : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollInner}>
          {/* Cost line — the one number that makes the diff worth reading. */}
          <View style={styles.statRow}>
            <View>
              <Text style={mapSheet.text}>Now</Text>
              <Text style={styles.statValue}>{distanceKm.current.toFixed(1)} km</Text>
            </View>
            <View>
              <Text style={mapSheet.text}>Proposed</Text>
              <Text style={styles.statValue}>
                {distanceKm.proposed.toFixed(1)} km
              </Text>
            </View>
            {saved > 0.05 ? (
              <View style={styles.savedChip}>
                <Footprints size={17} color={brand.ink} strokeWidth={2.4} />
                <Text style={styles.savedChipText}>−{saved.toFixed(1)} km</Text>
              </View>
            ) : null}
          </View>

          <MapSheetLabel>Proposed order</MapSheetLabel>
          <View style={mapSheet.group}>
            {moves.map((m) => (
              <MoveRow key={m.stopId} move={m} />
            ))}
          </View>

          <MapSheetLabel>Why</MapSheetLabel>
          {rationale.length === 0 ? (
            // §11: cite only factors that actually moved something. No reason
            // is a real answer, and a more honest one than a generic sentence.
            <Text style={mapSheet.lead}>
              No single factor drove this: the order just shortens the walk.
            </Text>
          ) : (
            <View style={styles.rationale}>
              {rationale.map((line, i) => {
                const Icon = FACTOR_ICON[line.factor] ?? Sparkles;
                return (
                  <View key={`${line.factor}-${i}`} style={styles.rationaleRow}>
                    <View style={styles.rationaleIcon}><Icon size={18} color={mapInk.words} strokeWidth={2.3} /></View>
                    <Text style={[mapSheet.lead, styles.rationaleText]}>{line.text}</Text>
                  </View>
                );
              })}
            </View>
          )}

          {insertions.length > 0 ? (
            <>
              <MapSheetLabel>Added from saved ideas</MapSheetLabel>
              <Text style={mapSheet.lead}>
                {insertions.map((s) => s.title).join(' · ')}
              </Text>
            </>
          ) : null}
        </ScrollView>
      )}

      <View style={styles.actions}>
        <MapSheetButton
          style={styles.btn}
          tone="quiet"
          label="Keep mine"
          onPress={() => onDismiss(proposal)}
          accessibilityLabel="Keep my current plan"
        />
        <MapSheetButton
          style={styles.btn}
          icon={Check}
          label="Accept"
          onPress={() => onAccept(proposal)}
          disabled={unchanged}
          accessibilityLabel="Accept the proposed order"
          accessibilityState={{ disabled: unchanged }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { ...mapSheet.page, zIndex: 40, // in front of the card of nearby places (10), the buttons and the header (30) of the map
    maxHeight: '80%',
  },
  unchanged: { paddingHorizontal: MAP_SHEET_PAD, paddingTop: 6, paddingBottom: 18 },
  scroll: { flexShrink: 1 },
  scrollInner: { paddingHorizontal: MAP_SHEET_PAD, paddingBottom: 20 },

  statRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 26, rowGap: 10 },
  statValue: { fontSize: 27, lineHeight: 32, fontWeight: '900', letterSpacing: -1.3, color: mapInk.words, fontVariant: ['tabular-nums'] },
  savedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto',
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: mapInk.words,
  },
  savedChipText: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },

  moveRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 10, paddingHorizontal: 16 },
  movePos: { minWidth: 26, fontSize: 24, lineHeight: 28, fontWeight: '900', letterSpacing: -1, color: mapInk.words, fontVariant: ['tabular-nums'] },
  movePosStill: { color: mapInk.quiet },
  moveTitle: { ...mapSheet.strong, flex: 1 },
  moveDelta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  moveDeltaText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },

  rationale: { gap: 12 },
  rationaleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rationaleIcon: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  rationaleText: { flex: 1 },

  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingHorizontal: MAP_SHEET_PAD,
    paddingTop: 14,
    borderTopWidth: 1,
    borderColor: mapChrome.hairlineStrong,
  },
  btn: { flexGrow: 1, flexBasis: 130, minHeight: 56 },
});

export default OptimizeTodaySheet;
