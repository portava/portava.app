import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Linking,
  TextInput,
  Modal,
  ActivityIndicator,
  Platform,
} from 'react-native'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../ui/ClockRoom.tsx';
import { showAlert } from '../../lib/showAlert.ts';
import { currentWebAlert } from '../../lib/webAlert.ts';
import { endSafeReturnCheck } from '../safeReturn/useSafeReturnSetup.ts';
import { KeyboardSafeView } from '../ui/KeyboardSafeView.tsx';
import { MapPin, ExternalLink, Edit2, X, Check, Search } from 'lucide-react-native';
import type { MeetingPoint } from '../../services/circle.ts';
import { postMeetingPoint, patchMeetingPoint } from '../../services/circle.ts';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import type { Place } from '../../lib/location/placeTypes.ts';
import { color, radius, type as t, avatar } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

interface Props {
  meetingPoint: MeetingPoint | null;
  contextType: 'trip' | 'event';
  contextId: string;
  onUpdate: (mp: MeetingPoint) => void;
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
      showAlert(tr('circle.couldNotOpenMaps'), tr('circle.pleaseOpenMapsAppManually')),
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
        showAlert(tr('circle.notAllowed'), tr('circle.onlyHostCanUpdateMeetingPoint'));
        setEditOpen(false);
      } else {
        showAlert(tr('circle.couldNotSave'), tr('common.pleaseTryAgain'));
      }
    } catch {
      showAlert(tr('circle.couldNotSave'), tr('common.networkErrorPleaseTryAgain'));
    } finally {
      setSaving(false);
    }
  }

  const destination =
    meetingPoint && (meetingPoint.venueLabel || meetingPoint.approximateLabel);
  const sheetTitle = meetingPoint ? tr('circle.updateMeetingPoint') : tr('circle.setMeetingPoint');

  return (
    <>
      <View style={s.card}>
        <View style={s.iconWrap}>
          <MapPin size={18} color="#F57F17" />
        </View>
        <View style={s.body}>
          <Text style={s.heading}>{tr('circle.meetingPoint')}</Text>
          {meetingPoint ? (
            <>
              {meetingPoint.venueLabel ? (
                <Text style={s.venueName}>{meetingPoint.venueLabel}</Text>
              ) : null}
              {meetingPoint.approximateLabel ? (
                <Text style={s.areaLabel}>{meetingPoint.approximateLabel}</Text>
              ) : null}
              {meetingPoint.description ? (
                <Text style={s.description}>{meetingPoint.description}</Text>
              ) : null}
            </>
          ) : (
            <Text style={s.noMeeting}>{tr('circle.noMeetingPointSetYet')}</Text>
          )}
        </View>
        <View style={s.actions}>
          {destination ? (
            <Pressable
              style={s.actionBtn}
              onPress={openDirections}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={tr('circle.directionsTo', { destination })}
            >
              <ExternalLink size={16} color={color.signal} aria-hidden />
            </Pressable>
          ) : null}
          {showUpdateAction ? (
            <Pressable
              style={s.actionBtn}
              onPress={openEdit}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={sheetTitle}
            >
              <Edit2 size={16} color={color.mute} aria-hidden />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Host edit sheet */}
      <Modal
        visible={editOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setEditOpen(false)}
      ><ClockRoom sheet />
        <KeyboardSafeView offset={insets.top}>
          <View style={m.header}>
            <Pressable
              onPress={() => setEditOpen(false)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={tr('circle.closeMeetingPointEditor')}
            >
              <X size={22} color={color.ink} aria-hidden />
            </Pressable>
            <Text style={m.title}>{sheetTitle}</Text>
            <Pressable
              ref={saveButton}
              onPress={handleSave}
              disabled={saving || !editOpen} // until the sheet is gone: a second press would save again
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={tr('circle.saveMeetingPoint')}
              aria-busy={saving} // accessibilityState does not reach a browser
            >
              {saving ? (
                <ActivityIndicator size="small" color={color.signal} aria-hidden />
              ) : (
                <Check size={22} color={color.signal} aria-hidden />
              )}
            </Pressable>
          </View>

          <View style={m.body}>
            {/* Venue search — tapping opens GlobalPlacePicker */}
            <View style={m.field}>
              <Text style={m.fieldLabel}>{tr('circle.venue')}</Text>
              <Pressable
                style={m.searchRow}
                disabled={saving}
                onPress={() => setPlacePickerOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={editState.venueLabel ? tr('circle.changeVenue', { venueLabel: editState.venueLabel }) : tr('circle.searchForAVenue')}
              >
                <Search size={15} color={color.mute} aria-hidden />
                <Text
                  style={[m.searchText, !editState.venueLabel && m.searchPlaceholder]}
                  numberOfLines={1}
                >
                  {editState.venueLabel || tr('circle.searchForAVenue2')}
                </Text>
              </Pressable>
              {editState.lat !== null && editState.lng !== null && (
                <Text style={m.coordHint}>{tr('circle.coordinatesSavedDirectionsWillOpenExact')}</Text>
              )}
            </View>

            <View style={m.field}>
              <Text style={m.fieldLabel}>{tr('circle.areaOrLandmarkOptional')}</Text>
              <TextInput
                style={m.input}
                value={editState.approximateLabel}
                onChangeText={(v) => setEditState((p) => ({ ...p, approximateLabel: v }))}
                placeholder={tr('circle.eGMakatiCbdNearFountain')}
                placeholderTextColor={color.faint}
              />
            </View>
            <View style={m.field}>
              <Text style={m.fieldLabel}>{tr('circle.notesOptional')}</Text>
              <TextInput
                style={[m.input, m.textarea]}
                value={editState.description}
                onChangeText={(v) => setEditState((p) => ({ ...p, description: v }))}
                placeholder={tr('circle.extraDirectionsOrContext')}
                placeholderTextColor={color.faint}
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
            title={tr('circle.searchMeetingPointVenue')}
            allowGPS={false}
            placeholder={tr('circle.searchBarCafeLandmark')}
            usedFor="circle_meeting_point"
          />
        )}
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: '#FFFDE7',
    borderRadius: radius.md,
    padding: 14,
    marginHorizontal: 16,
    borderWidth: 1,
    borderColor: '#FFF176',
  },
  iconWrap: {
    width: avatar.s36, height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    backgroundColor: '#FFF8E1',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  body: { flex: 1, gap: 2 },
  heading: {
    ...t.small,
    color: '#F57F17',
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  venueName: { ...t.body, fontWeight: '600', color: color.ink },
  areaLabel: { ...t.small, color: color.mute },
  description: { ...t.small, color: color.mute },
  noMeeting: { ...t.small, color: color.faint, fontStyle: 'italic' },
  actions: { flexDirection: 'row', gap: 4, paddingTop: 4 },
  actionBtn: { padding: 4 },
});

const m = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderColor: color.haze,
  },
  title: { ...t.body, fontWeight: '700', color: color.ink, flexShrink: 1 },
  body: { gap: 20, padding: 16 },
  field: { gap: 6 },
  fieldLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: color.signal,
    borderRadius: radius.md,
    padding: 12,
    backgroundColor: '#fff',
  },
  searchText: { ...t.body, color: color.ink, flex: 1 },
  searchPlaceholder: { color: color.faint },
  coordHint: { ...t.small, color: '#2E7D32', marginTop: 2 },
  input: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: 12,
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    backgroundColor: '#fff',
  },
  textarea: { height: 80, textAlignVertical: 'top' },
});
