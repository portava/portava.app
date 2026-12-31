/**
 * TripStageSpineCard — §5.1's stage spine on screen.
 *
 * WHAT WAS INVISIBLE
 * ==================
 * trip_stages, trip_legs and trip_plan_participants had no reader anywhere
 * until GET /trips/:tripId/structure landed, and no SCREEN until this card. A
 * stage a user cannot be shown is not a stage — the mirror of census-trips'
 * own rule that a table nothing writes satisfies nothing.
 *
 * WHAT IS SHOWN THAT A TIDIER CARD WOULD HIDE
 * ===========================================
 *   ORPHANS. A leg pointing at a stage this trip does not have, or an
 *   attendance row on a plan that is gone, should be impossible — the foreign
 *   keys enforce it. That is exactly why it is displayed when it happens: a
 *   count that should always be zero is worth showing, because the day it is
 *   not, a tidy card would have silently dropped a row.
 *
 *   A STAGE WITH NO TIMES. `startsAt`/`endsAt` are nullable, and a stage with
 *   neither is not a zero-length stage — it is a stage nobody has dated. The
 *   card says "no dates yet" rather than rendering an empty range.
 *
 *   THE PARTY SIZE comes from `goingUserIds`, computed server-side. Counting
 *   `participants.length` here would count `interested` and `maybe` as
 *   attending, which is how transport gets booked for six people who are four.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ArrowDown, CloudOff, AlertTriangle } from 'lucide-react-native';
import { formatISODay } from '../../lib/dateTime/formatters.ts';

import { brand, displayText, voice } from '../../theme/brand.ts';
import { CardWaiting, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { fetchTripStructure, type StructureRead, type TripStructure } from '../../features/trips/planning/tripDecisions.ts';

interface Props {
  tripId: string;
  load?: typeof fetchTripStructure;
}

/** A stage's dates in words. Null dates are said, not rendered as a blank
 *  range — "no dates yet" and "starts and ends at the same unknown instant"
 *  are different, and only the first is true. */
export function stageDates(startsAt: string | null, endsAt: string | null): string {
  const d = (iso: string) => formatISODay(iso, undefined, { month: 'short', day: 'numeric' });
  if (startsAt && endsAt) return `${d(startsAt)} to ${d(endsAt)}`;
  if (startsAt) return `from ${d(startsAt)}`;
  if (endsAt) return `until ${d(endsAt)}`;
  return 'no dates yet';
}

const firstLarge = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).replace(/_/g, ' ');

function StageRow({ stage, structure }: { stage: TripStructure['stages'][number]; structure: TripStructure }) {
  const outbound = stage.legsFrom
    .map((id) => structure.legs.find((l) => l.id === id))
    .filter(Boolean);
  return (
    <View style={s.row} testID={`stage-${stage.id}`}>
      <Text style={s.number}>{stage.sequence}</Text>
      <View style={{ flex: 1 }}>
        <Text style={s.title}>
          {firstLarge(stage.stageType)}
          {stage.state !== 'planned' ? `, ${stage.state}` : ''}
        </Text>
        <Text style={s.detail}>
          {stageDates(stage.startsAt, stage.endsAt)}
          {stage.commitmentIds.length > 0
            ? `. ${stage.commitmentIds.length} commitment${stage.commitmentIds.length === 1 ? '' : 's'}`
            : ''}
        </Text>
        {outbound.map((l) => (
          <View key={l!.id} style={s.legRow}>
            <ArrowDown size={16} strokeWidth={2.4} color={brand.strong} />
            <Text style={[s.detail, { marginTop: 0 }]}>{firstLarge(l!.legType)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function TripStageSpineCard({ tripId, load = fetchTripStructure }: Props) {
  const [read, setRead] = useState<StructureRead | undefined>(undefined);

  const run = useCallback(async () => {
    setRead(undefined);
    try {
      setRead(await load(tripId));
    } catch (e: any) {
      setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') });
    }
  }, [tripId, load]);

  useEffect(() => { void run(); }, [run]);

  if (read === undefined) {
    return (
      <CardWaiting testID="trip-spine-loading" />
    );
  }

  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-spine-unavailable">
        <View style={s.row}>
          <CloudOff size={24} strokeWidth={2.1} color={brand.ink} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>Trip structure unavailable</Text>
            <Text style={s.detail}>
              We couldn&apos;t read this trip&apos;s stages. That isn&apos;t the same as it having none.
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const st = read.structure;
  const orphanCount = st.orphanedLegs.length + st.orphanedCommitments.length + st.orphanedAttendance.length;
  const goingTotal = st.planAttendance.reduce((n, p) => n + p.goingUserIds.length, 0);

  // The board was READ and the trip genuinely has no stages. That is the one
  // honest blank, and it is distinct from `off` and from `unavailable`.
  if (st.stages.length === 0 && st.commitments.length === 0 && orphanCount === 0) return null;

  return (
    <View style={s.wrap} testID="trip-spine-card">
      <Text accessibilityRole="header" style={s.heading}>Stages</Text>

      {st.stages.map((stage) => <StageRow key={stage.id} stage={stage} structure={st} />)}

      {st.stages.length === 0 && st.commitments.length > 0 && (
        // Commitments without stages is a real state, not an error: §5.1's
        // stage_id is nullable. Saying so beats an empty card.
        <Text style={s.detail2}>
          {st.commitments.length} commitment{st.commitments.length === 1 ? '' : 's'} not attached to a stage yet.
        </Text>
      )}

      {goingTotal > 0 && (
        <Text style={s.detail2}>
          {/* §9.1's party — `going` only. Counting participants.length here
              would count `interested` and `maybe` as attending. */}
          {goingTotal} plan attendance{goingTotal === 1 ? '' : 's'} confirmed.
        </Text>
      )}

      {orphanCount > 0 && (
        // Should be impossible; shown BECAUSE it should be impossible.
        <View style={s.row} testID="trip-spine-orphans">
          <AlertTriangle size={24} strokeWidth={2.1} color={brand.strong} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{orphanCount} item{orphanCount === 1 ? '' : 's'} point somewhere missing</Text>
            <Text style={s.detail}>
              This should not be possible. Nothing has been hidden. The affected items are still counted above.
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingVertical: 14 },
  heading: { ...tripCard.heading, ...voice.section },
  row: tripCard.row,
  number: { ...displayText(34), color: brand.strong, minWidth: 34, fontVariant: ['tabular-nums'] },
  legRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  title: tripCard.title,
  detail: tripCard.detail,
  detail2: { ...tripCard.detail, paddingHorizontal: 20, paddingBottom: 8 },
});
