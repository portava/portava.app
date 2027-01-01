import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Linking,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { Modal, DraftChoices, DraftDismiss } from '../ui/Modal.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { showAlert } from '../../lib/showAlert.ts';
import { currentWebAlert } from '../../lib/webAlert.ts';
import { endSafeReturnCheck } from '../safeReturn/useSafeReturnSetup.ts';
import { KeyboardSafeView } from '../ui/KeyboardSafeView.tsx';
import { MapPin, Navigation, Pencil, X, Check, Search } from 'lucide-react-native';
import type { MeetingPoint } from '../../services/circle.ts';
import { getMeetingPoint, postMeetingPoint, patchMeetingPoint } from '../../services/circle.ts';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import type { Place } from '../../lib/location/placeTypes.ts';
import { brand, corner, voice } from '../../theme/brand.ts'; import { TicketTear } from '../ui/Ticket.tsx'; import { field, FieldInput, sheet } from '../ui/formKit.tsx'; import { circle, EDGE } from './circleLook.ts';

interface Props {
  meetingPoint: MeetingPoint | null;
  contextType: 'trip' | 'event';
  contextId: string;
  onUpdate: (mp: MeetingPoint | null) => void;
  showUpdateAction?: boolean;
}

interface EditState {
  venueLabel: string;
  approximateLabel: string;
  description: string;
  /** Coordinates from place-picker selection; null until host picks a venue. */
  lat: number | null;
  lng: number | null;
}

export function MeetingPointCard({
  meetingPoint,
  contextType,
  contextId,
  onUpdate,
  showUpdateAction = false,
}: Props) {
  const insets = useSafeAreaInsets(); const [editOpen, setEditOpen] = useState(false);
  const [placePickerOpen, setPlacePickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editState, setEditState] = useState<EditState>({
    venueLabel: '',
    approximateLabel: '',
    description: '',
    lat: null,
    lng: null,
  });

  // A browser takes the focus from a button that is disabled. After a refused save it has to be back before
  // the notice opens: otherwise it ends up on Close, and the next Enter loses what was typed. When the sheet
  // closes, Save stays disabled and cannot take it.
  const saveButton = useRef<View>(null);
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && !saving && document.activeElement === document.body) saveButton.current?.focus();
  }, [saving]);

  if (!meetingPoint && !showUpdateAction) return null;

  function openEdit() {
    endSafeReturnCheck(); // its form would be lost under this sheet on iOS
    setEditState({
      venueLabel: meetingPoint?.venueLabel ?? '',
      approximateLabel: meetingPoint?.approximateLabel ?? '',
      description: meetingPoint?.description ?? '',
      lat: meetingPoint?.lat ?? null,
      lng: meetingPoint?.lng ?? null,
    });
    setEditOpen(true);
  }

  function handlePlaceSelect(place: Place) {
    setEditState((p) => ({
      ...p,
      venueLabel: place.displayName ?? place.name,
      lat: place.lat,
      lng: place.lng,
    }));
    setPlacePickerOpen(false);
  }

  function openDirections() {
    if (!meetingPoint) return;
    let url: string;
    if (meetingPoint.lat !== null && meetingPoint.lng !== null) {
      // Coordinate-based directions URL — opens routing to the exact venue pin.
      url = `https://maps.google.com/maps?daddr=${meetingPoint.lat},${meetingPoint.lng}`;
    } else {
      // Fallback: text search when coordinates are not yet persisted (V1 DB has no coordinate columns).
      const query = meetingPoint.venueLabel ?? meetingPoint.approximateLabel ?? '';
      if (!query) return;
      url = `https://maps.google.com/?q=${encodeURIComponent(query)}`;
    }
    Linking.openURL(url).catch(() =>
      showAlert('Could not open maps', 'Please open your maps app manually.'),
    );
  }

  async function handleSave() {
    if (currentWebAlert()) return; // an Enter still held in a browser gets here before the notice has the focus
    setSaving(true);
    try {
      const payload = {
        venueLabel: editState.venueLabel.trim() || null,
        approximateLabel: editState.approximateLabel.trim() || null,
        description: editState.description.trim() || null,
      };
      const res = meetingPoint
        ? await patchMeetingPoint(contextType, contextId, payload)
        : await postMeetingPoint(contextType, contextId, payload);

      if (res.ok) {
        // Merge in local coordinates from place-picker (backend V1 cannot persist them yet).
        onUpdate({ ...res.data, lat: editState.lat, lng: editState.lng });
        setEditOpen(false);
      } else if (res.status === 403) {
        showAlert('Not allowed', 'Only the host can update the meeting point.');
        setEditOpen(false);
      } else if (res.status === 409 || res.status === 404) {
        // Changed or removed from somewhere else meanwhile: show what is there now.
        const now = await getMeetingPoint(contextType, contextId);
        if (now.ok) onUpdate(now.data.meetingPoint ?? null);
        showAlert('Not saved', now.ok ? 'The meeting point was just changed. Take a look before you change it again.'
          : 'The meeting point was just changed, and the new one could not be loaded. Refresh this page before you change it again.');
        setEditOpen(false);
      } else {
        showAlert('Could not save', 'Please try again.');
      }
    } catch {
      showAlert('Could not save', 'Network error. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  const destination =
    meetingPoint && (meetingPoint.venueLabel || meetingPoint.approximateLabel);
  const sheetTitle = meetingPoint ? 'Update meeting point' : 'Set meeting point';

  return (
    <>
      {/* Where everybody meets, as a ticket: the place in large print, and what one can do about it on the stub. */}
      <View style={[s.card, !meetingPoint && s.cardUnset]}>
        <View style={s.body}>
          <View style={s.headingRow}>
            <MapPin size={16} strokeWidth={2.4} color={meetingPoint ? brand.accent : brand.ink} aria-hidden />
            <Text style={[s.heading, !meetingPoint && s.onUnset]}>Meeting point</Text>
          </View>
          {meetingPoint ? (
            <>
              {meetingPoint.venueLabel ? (
                <Text style={s.venueName}>{meetingPoint.venueLabel}</Text>
              ) : null}
              {meetingPoint.approximateLabel ? (
                <Text style={meetingPoint.venueLabel ? s.areaLabel : s.venueName}>{meetingPoint.approximateLabel}</Text>
              ) : null}
              {meetingPoint.description ? (
                <Text style={s.areaLabel}>{meetingPoint.description}</Text>
              ) : null}
            </>
          ) : (
            <Text style={s.noMeeting}>No meeting point set yet</Text>
          )}
        </View>
        {destination || showUpdateAction ? <TicketTear ground={brand.paper} line={meetingPoint ? '#4A4A52' : '#C4C5CC'} /> : null}
        {destination || showUpdateAction ? (
          <View style={s.actions}>
            {destination ? (
              <Pressable
                style={({ pressed }) => [s.actionBtn, pressed && circle.pressed]}
                onPress={openDirections}
                accessibilityRole="button"
                accessibilityLabel={`Directions to ${destination}`}
              >
                <Navigation size={18} strokeWidth={2.3} color={brand.paper} aria-hidden />
                <Text style={s.actionText}>Directions</Text>
              </Pressable>
            ) : null}
            {showUpdateAction ? (
              <Pressable
                style={({ pressed }) => [s.actionBtn, pressed && circle.pressed]}
                onPress={openEdit}
                accessibilityRole="button"
                accessibilityLabel={sheetTitle}
              >
                <Pencil size={18} strokeWidth={2.3} color={meetingPoint ? brand.paper : brand.ink} aria-hidden />
                <Text style={[s.actionText, !meetingPoint && s.onUnset]}>{meetingPoint ? 'Update' : sheetTitle}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Host edit sheet */}
      <Modal
        visible={editOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setEditOpen(false)}
      ><ClockRoom sheet /><DraftChoices now={[editState.venueLabel, editState.lat, editState.lng]} />
        <KeyboardSafeView offset={insets.top}>
          <View style={m.header}>
            <DraftDismiss
              onPress={() => setEditOpen(false)}
              style={sheet.close}
              accessibilityRole="button"
              accessibilityLabel="Close meeting point editor"
            >
              <X size={21} strokeWidth={2.3} color={brand.ink} aria-hidden />
            </DraftDismiss>
            <Text style={m.title} accessibilityRole="header">{sheetTitle}</Text>
            <Pressable
              ref={saveButton}
              onPress={handleSave}
              disabled={saving || !editOpen} // until the sheet is gone: a second press would save again
              style={({ pressed }) => [sheet.close, m.save, pressed && circle.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Save meeting point"
              aria-busy={saving} // accessibilityState does not reach a browser
            >
              {saving ? (
                <ActivityIndicator size="small" color={brand.paper} aria-hidden />
              ) : (
                <Check size={22} strokeWidth={2.6} color={brand.paper} aria-hidden />
              )}
            </Pressable>
          </View>

          <View style={m.body}>
            {/* Venue search — tapping opens GlobalPlacePicker */}
            <View style={m.field}>
              <Text style={field.label}>Venue</Text>
              <Pressable
                style={({ pressed }) => [field.box, field.row, pressed && circle.pressed]}
                disabled={saving}
                onPress={() => setPlacePickerOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={editState.venueLabel ? `Change venue, ${editState.venueLabel}` : 'Search for a venue'}
              >
                <Search size={20} strokeWidth={2.2} color={brand.ink} aria-hidden />
                <Text
                  style={[field.text, { flex: 1 }, !editState.venueLabel && field.empty]}
                  numberOfLines={1}
                >
                  {editState.venueLabel || 'Search for a venue…'}
                </Text>
              </Pressable>
              {editState.lat !== null && editState.lng !== null && (
                <View style={m.coordHint}><MapPin size={16} strokeWidth={2.3} color={brand.ink} aria-hidden /><Text style={[field.hint, { flexShrink: 1 }]}>Coordinates saved: directions will open to exact pin.</Text></View>
              )}
            </View>

            <View style={m.field}>
              <Text style={field.label}>Area or landmark (optional)</Text>
              <FieldInput draft
                value={editState.approximateLabel}
                onChangeText={(v) => setEditState((p) => ({ ...p, approximateLabel: v }))}
                placeholder="e.g. Makati CBD, near the fountain" accessibilityLabel="Area or landmark (optional)"
              />
            </View>
            <View style={m.field}>
              <Text style={field.label}>Notes (optional)</Text>
              <FieldInput draft
                value={editState.description}
                onChangeText={(v) => setEditState((p) => ({ ...p, description: v }))}
                placeholder="Extra directions or context…" accessibilityLabel="Notes (optional)"
                multiline
                numberOfLines={3}
              />
            </View>
          </View>
        </KeyboardSafeView>

        {/* Venue search picker. Inside this sheet, and drawn only while open: iOS shows no sheet beside an open one. */}
        {editOpen && placePickerOpen && (
          <GlobalPlacePicker
            visible
            onSelect={handlePlaceSelect}
            onClose={() => setPlacePickerOpen(false)}
            title="Search meeting point venue"
            allowGPS={false}
            placeholder="Search bar, café, landmark…"
            usedFor="circle_meeting_point"
          />
        )}
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: EDGE, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  cardUnset: { backgroundColor: brand.soft },
  body: { gap: 4, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 10 },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  heading: { ...circle.handle, fontWeight: '600', color: brand.onInk },
  venueName: { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.paper },
  areaLabel: { ...circle.words, color: brand.onInk },
  noMeeting: { ...circle.title },
  onUnset: { color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 26, paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10 },
  actionBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionText: { ...voice.button, color: brand.paper },
});

const m = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: EDGE, paddingTop: 16, paddingBottom: 8 },
  title: { ...circle.title, flex: 1, textAlign: 'center' },
  save: { backgroundColor: brand.ink },
  body: { gap: 20, paddingHorizontal: EDGE, paddingTop: 14 },
  field: { gap: 8 },
  coordHint: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
});
