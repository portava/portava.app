/**
 * census G135 "reorder plan" — the person picks one of THEIR OWN open Trips and
 * lands on that Trip's edit screen, where the stops are reordered through the
 * existing authorised endpoint. Nothing is written from this sheet.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ChevronRight, X } from 'lucide-react-native';
import { PortavaSheet } from '../../../components/ui/PortavaSheet.tsx';
import { listMyTrips, type TripRow } from '../../../services/trips.ts';
import { selectInvitableTrips } from '../../../features/passport/TripInvitePickerSheet.tsx';
import { brand, displayText, voice } from '../../../theme/brand.ts';
import { avatar } from '../../../theme/tokens.ts';

export interface TripReorderPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  viewerUserId: string | null;
  onPick: (tripId: string) => void;
  loadTrips?: () => Promise<TripRow[]>;
}

export function TripReorderPickerSheet({ visible, onClose, viewerUserId, onPick, loadTrips = listMyTrips }: TripReorderPickerSheetProps) {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    setTrips(null);
    try {
      setTrips(selectInvitableTrips(await loadTrips(), viewerUserId));
    } catch {
      setFailed(true);
      setTrips([]);
    }
  }, [loadTrips, viewerUserId]);

  useEffect(() => { if (visible) void load(); }, [visible, load]);

  return (
    <PortavaSheet visible={visible} onClose={onClose} accessibilityLabel="Reorder a trip" testID="trip-reorder-picker">
      <View style={s.header}>
        <Text style={s.title}>Reorder a trip</Text>
        <Pressable onPress={onClose} style={s.close} accessibilityRole="button" accessibilityLabel="Close">
          <X size={22} color={brand.ink} strokeWidth={2.3} />
        </Pressable>
      </View>
      {trips === null ? (
        <View style={s.center}><ActivityIndicator color={brand.ink} /></View>
      ) : failed ? (
        <Pressable style={s.center} onPress={() => void load()} accessibilityRole="button" testID="trip-reorder-retry">
          <Text style={s.text}>Couldn't load your trips. Tap to retry.</Text>
        </Pressable>
      ) : trips.length === 0 ? (
        <View style={s.center} testID="trip-reorder-empty"><Text style={s.text}>You have no open trips you host.</Text></View>
      ) : (
        <ScrollView style={s.list}>
          {trips.map((tr) => (
            <Pressable key={tr.id} style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={() => onPick(tr.id)} accessibilityRole="button" accessibilityLabel={`Reorder ${tr.title}`} testID={`trip-reorder-row-${tr.id}`}>
              <Text style={s.rowTitle} numberOfLines={2}>{tr.title}</Text>
              <ChevronRight size={22} color={brand.ink} strokeWidth={2.3} />
            </Pressable>
          ))}
        </ScrollView>
      )}
    </PortavaSheet>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingBottom: 10 },
  title: { ...displayText(30), flex: 1, color: brand.ink },
  close: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  center: { paddingVertical: 28, alignItems: 'flex-start' },
  text: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, color: brand.secondary },
  list: { maxHeight: 380 },
  row: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  rowTitle: { ...voice.card, flex: 1, color: brand.ink },
  pressed: { opacity: 0.6 },
});
