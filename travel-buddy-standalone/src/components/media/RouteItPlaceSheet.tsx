/**
 * RouteItPlaceSheet — bottom sheet opened by swiping right on a Watch video.
 *
 * Shows the video's place info and an "Add to Trip" button that hooks into the
 * existing PlanPickerController flow. Shows a graceful empty state when the
 * video has no location.
 */
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  Image,
  useWindowDimensions,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { MapPin, MapPinOff, X, Navigation } from 'lucide-react-native';
import { avatar, space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { hangLast, nameSize } from '../place/PhotoPage.tsx';
import { PhotoWords } from '../place/PhotoWords.tsx';
import { WordsShade } from './WordsShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { SHEET_PAD, SHEET_WIDTH, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, sheetLook } from '../ui/SheetParts.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { usePlanPicker } from '../PlanPickerController.tsx';
import type { MediaFeedPlace } from '../../types/media.ts';

/** On the even shade of the photograph: with both, the orange word keeps 4.5:1 over the brightest picture there is. */
const WORDS_ON_CITY = ['rgba(20,20,22,0.65)', 'rgba(20,20,22,0.7)'] as const;

const MAPTILER_KEY = process.env.EXPO_PUBLIC_MAPTILER_KEY ?? '';

export interface RouteItPlaceSheetProps {
  visible: boolean;
  place: MediaFeedPlace | null;
  mediaId: string;
  mediaTitle?: string;
  onClose: () => void;
}

export function RouteItPlaceSheet({
  visible,
  place,
  mediaId,
  mediaTitle,
  onClose,
}: RouteItPlaceSheetProps) {
  const { width, fontScale } = useWindowDimensions();
  const { open: openPlanPicker } = usePlanPicker();
  /** The map that did not arrive: its box goes, for the photograph above says the city already. */
  const [mapLost, setMapLost] = useState<string | null>(null);

  const handleAddToTrip = useCallback(() => {
    const locationParts = [place?.name, place?.city].filter(Boolean);
    openPlanPicker({
      id: place?.id ?? mediaId,
      type: 'place',
      title: mediaTitle ?? place?.name ?? 'Video location',
      city: place?.city ?? undefined,
      locationName: locationParts.join(', ') || undefined,
      lat: place?.lat ?? null,
      lng: place?.lng ?? null,
    });
    onClose();
  }, [place, mediaId, mediaTitle, openPlanPicker, onClose]);

  // Real MapTiler static map, only when coordinates are available.
  const map = place && place.lat != null && place.lng != null && MAPTILER_KEY
    ? `https://api.maptiler.com/maps/streets-v2/static/${place.lng},${place.lat},13/320x120.png?key=${MAPTILER_KEY}`
    : null;
  const scale = Math.max(1, Math.min(fontScale, 1.4)), room = Math.min(width, SHEET_WIDTH) - 2 * SHEET_PAD - 4;
  const where = place ? [place.city, place.country].filter(Boolean).join(', ') : '', name = hangLast(place?.name ?? '');

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        {place ? (
          <>
            <ScrollView style={s.body} bounces={false} showsVerticalScrollIndicator={false}>
              <CityPhoto city={where} shade="even" width={900} height={760} style={s.photo}>
                <View style={s.top}>
                  <Navigation size={19} strokeWidth={2.4} color={brand.accent} />
                  <Text accessibilityRole="header" style={s.title}>Route It</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="Close Route It" onPress={onClose} hitSlop={8} style={({ pressed }) => [s.closeBtn, pressed && s.pressed]}>
                    <X size={21} strokeWidth={2.3} color={brand.ink} />
                  </Pressable>
                </View>
                <View style={s.words}>
                  <WordsShade colors={WORDS_ON_CITY} left={SHEET_PAD} right={SHEET_PAD} under={20} fade={120} />
                  <TiltHeading key={place.name} {...name} label={place.name} size={Math.round(nameSize(place.name, room / scale, 56, 3))} color={brand.paper} />
                  {where ? (
                    <View style={s.where}>
                      <MapPin size={18} strokeWidth={2.4} color={brand.accent} />
                      <Text style={s.whereText}>{where}</Text>
                    </View>
                  ) : null}
                  <PhotoWords line={null} city={where} />
                </View>
              </CityPhoto>

              {map && map !== mapLost ? (
                <View style={s.map}>
                  <Image
                    source={{ uri: map }}
                    style={StyleSheet.absoluteFill}
                    resizeMode="cover"
                    onError={() => setMapLost(map)}
                    accessibilityLabel={`Map showing ${place.name}`}
                  />
                  {/* The map is drawn around the place, so its middle is the place. */}
                  <View style={s.pin}>
                    <View style={StyleSheet.absoluteFill}><TicketShape width={48} height={36} tilted /></View>
                    <View><MapPin size={20} strokeWidth={2.4} color={brand.ink} /></View>
                  </View>
                </View>
              ) : null}
            </ScrollView>
            <SheetFoot style={s.foot}>
              <SheetButton icon={Navigation} label="Add to Trip" onPress={handleAddToTrip} />
            </SheetFoot>
          </>
        ) : (
          /* No location state */
          <>
            <SheetHandle />
            <SheetHeader title="Route It" onClose={onClose} closeLabel="Close Route It" />
            <SheetMessage
              icon={MapPinOff}
              title="No location on this video"
              text="The creator hasn't added a place to this video yet."
            />
          </>
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '88%' },
  body: { flexGrow: 0, flexShrink: 1, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },

  photo: {
    minHeight: 320, justifyContent: 'space-between', gap: space.xl,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingHorizontal: SHEET_PAD, paddingTop: 14, paddingBottom: 20,
  },
  /** Over the fade of the shade behind the words. */
  top: { zIndex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, marginRight: -6 },
  title: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  closeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  words: { gap: 6 },
  where: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  whereText: { flexShrink: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },

  map: { height: 132, marginHorizontal: SHEET_PAD, marginTop: space.lg, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  pin: { width: 48, height: 36, alignItems: 'center', justifyContent: 'center' },

  foot: { paddingTop: space.lg },
});
