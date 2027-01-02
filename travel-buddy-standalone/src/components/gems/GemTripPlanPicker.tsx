/**
 * GemTripPlanPicker — add a hidden gem to one of my trips' PLAN.
 * TM-social, PLAT-F37.
 *
 * POST /api/hidden-gems/:id/plan (routes/hiddenGems.ts) writes a
 * trip_plan_items row — the itinerary the trip's crew sees. That is a
 * different thing from the trip WISHLIST (TripWishlistPicker, a saved-places
 * list), which is what "Add to Plan" used to open; the wishlist stays one tap
 * away at the foot of this sheet.
 *
 * Every outcome is the server's, reported as it is:
 *   201            → "Added"
 *   409 duplicate  → "Already in plan" (the end state the user asked for)
 *   403            → this trip's plan is not yours to edit
 *   404            → the trip or gem is gone / hidden gems are off
 *   anything else  → "Couldn't add", and the row can be tried again.
 * A failed trips read is "couldn't load your trips" with a retry, never "you
 * have no trips" (listMyTrips throws for exactly this reason).
 *
 * Location: the server decides what coordinates the plan row carries
 * (resolveGemCoords), so a protected gem is never revealed by this sheet.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Pressable, ScrollView, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Check, CircleAlert, Luggage, WifiOff } from 'lucide-react-native';
import { listMyTrips, type TripRow } from '../../services/trips.ts';
import { addGemToPlan } from '../../services/hiddenGems.ts';
import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, SheetSkeleton, sheetLook } from '../ui/SheetParts.tsx';
import { brand } from '../../theme/brand.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

export type GemPlanOutcome = 'added' | 'duplicate' | 'forbidden' | 'not_found' | 'failed';

/** Map a thrown apiFetch error (status + code attached) to an outcome. */
export function gemPlanOutcomeFromError(e: unknown): GemPlanOutcome {
  const err = (e ?? {}) as { status?: unknown; code?: unknown };
  if (err.status === 409 || err.code === 'duplicate') return 'duplicate';
  if (err.status === 403 || err.code === 'forbidden') return 'forbidden';
  if (err.status === 404 || err.code === 'not_found' || err.code === 'feature_disabled') return 'not_found';
  return 'failed';
}

const OUTCOME_COPY: Record<GemPlanOutcome, string> = {
  added: 'Added to plan',
  duplicate: 'Already in plan',
  forbidden: "You can't edit this trip's plan",
  not_found: 'This trip or gem is no longer available',
  failed: "Couldn't add. Tap to try again",
};

interface Props {
  gemId: string;
  gemName: string;
  visible: boolean;
  onClose: () => void;
  /** Opens the trip WISHLIST picker instead. */
  onOpenWishlist?: () => void;
}

type TripsLoad = { state: 'loading' } | { state: 'error' } | { state: 'ok'; trips: TripRow[] };

export function GemTripPlanPicker({ gemId, gemName, visible, onClose, onOpenWishlist }: Props) {
  const [trips, setTrips] = useState<TripsLoad>({ state: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, GemPlanOutcome>>({});

  const load = useCallback(async () => {
    setTrips({ state: 'loading' });
    try {
      const rows = await listMyTrips();
      // Only trips still ahead or under way are worth planning into.
      setTrips({ state: 'ok', trips: rows.filter((r) => r.status !== 'cancelled' && r.status !== 'completed') });
    } catch {
      setTrips({ state: 'error' });
    }
  }, []);

  useEffect(() => { if (visible) { setOutcomes({}); void load(); } }, [visible, load]);

  async function pick(trip: TripRow) {
    if (busy) return;
    const prev = outcomes[trip.id];
    if (prev === 'added' || prev === 'duplicate' || prev === 'forbidden' || prev === 'not_found') return;
    setBusy(trip.id);
    let outcome: GemPlanOutcome;
    try {
      const res = await addGemToPlan(gemId, trip.id);
      outcome = res?.ok ? 'added' : 'failed';
    } catch (e) {
      outcome = gemPlanOutcomeFromError(e);
    }
    setBusy(null);
    setOutcomes((o) => ({ ...o, [trip.id]: outcome }));
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} tabIndex={-1} />
        <View style={sheetLook.page} testID="gem-plan-picker">
          <SheetHandle />
          <SheetHeader title="Add to a trip plan" subtitle={gemName} onClose={onClose} />

          {trips.state === 'loading' ? (
            <View testID="gem-plan-loading"><SheetSkeleton rows={3} round={false} label="Loading your trips" /></View>
          ) : trips.state === 'error' ? (
            <>
              <SheetMessage icon={WifiOff} failed title="Couldn't load your trips." />
              <SheetFoot><SheetButton tone="ink" label="Try again" onPress={() => { void load(); }} testID="gem-plan-retry" /></SheetFoot>
            </>
          ) : trips.trips.length === 0 ? (
            <SheetMessage icon={Luggage} title="You have no upcoming trips to plan into." />
          ) : (
            <ScrollView style={s.list}>
              {trips.trips.map((trip) => {
                const outcome = outcomes[trip.id];
                const done = outcome === 'added' || outcome === 'duplicate';
                const name = trip.title || trip.destinationCity, where = [trip.destinationCity, trip.destinationCountry].filter(Boolean).join(', ');
                return (
                  <SheetRow
                    key={trip.id}
                    icon={Luggage}
                    label={name} labelLines={2}
                    sub={outcome ? OUTCOME_COPY[outcome] : where}
                    onPress={() => { void pick(trip); }}
                    disabled={busy !== null} busy={busy === trip.id}
                    accessibilityLabel={`Add to ${name}`} accessibilityValue={spokenValue(outcome ? OUTCOME_COPY[outcome] : where)} accessibilityState={{ busy: busy === trip.id, disabled: busy !== null }}
                    testID={`gem-plan-trip-${trip.id}`}
                    trailing={outcome ? (
                      <View testID={`gem-plan-outcome-${trip.id}`}>
                        {done ? <Check size={24} color={brand.ink} strokeWidth={2.6} /> : <CircleAlert size={24} color={brand.orange} strokeWidth={2.3} />}
                      </View>
                    ) : null}
                  />
                );
              })}
            </ScrollView>
          )}

          {onOpenWishlist ? (
            <SheetFoot><SheetButton tone="quiet" label="Save to a trip wishlist instead" onPress={onOpenWishlist} testID="gem-plan-wishlist" /></SheetFoot>
          ) : null}
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({ list: { maxHeight: 360 } });
