/**
 * SubmitPlaceSheet — lets authenticated users submit a hidden gem or traveler pick
 * for the current city. Calls POST /api/discovery/community via submitCommunityPlace().
 *
 * Coordinates: the server auto-geocodes the place name + city via Nominatim when
 * no lat/lng are supplied. Users can optionally tap "Set exact location" to use
 * GpsLocationCapture (GPS tap or map picker) to override auto-geocoding.
 * Either way, a place with coordinates becomes a gold star pin on the map after
 * the next pull-to-refresh.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, useWindowDimensions,
  type ScrollView, type TextInput,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss, DraftEscapeView } from '../ui/Modal.tsx'; import { ClockRoom } from '../ui/ClockRoom.tsx'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CalendarDays, Check, ChevronDown, ChevronUp, CircleAlert, Gem, Heart, Landmark, MapPin, MapPinCheck, Martini, Mountain, Star, TrainFront, Utensils, Waves, X,
  type LucideIcon,
} from 'lucide-react-native';
import { avatar, color, space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { submitCommunityPlace } from '../../services/discovery.ts';
import { validateCommunityPlace } from '../../lib/discovery/communityPlaceSubmission.ts';
import { GpsLocationCapture } from '../location/GpsLocationCapture.tsx';
import { Field, PickChip, Picks } from '../place/FormPage.tsx';
import { WordsShade } from '../media/WordsShade.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { DANGER, DANGER_GROUND, FieldInput, choice, field } from '../ui/formKit.tsx';
import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { SheetButton, SheetEnd } from '../ui/SheetParts.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { useMediaComposer } from '../../hooks/useMediaComposer.ts';
import { MediaPickerButton } from '../ui/MediaPickerButton.tsx';
import { MediaAttachmentTray } from '../ui/MediaAttachmentTray.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts'; import { webState } from '../../lib/spokenOnWeb.ts';

const CATEGORIES = [
  'hidden_gem', 'food', 'nightlife', 'activities',
  'beaches', 'transport', 'events', 'places',
];

/** The same signs as on the map of Discovery. */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  hidden_gem: Gem, food: Utensils, nightlife: Martini, activities: Mountain,
  beaches: Waves, transport: TrainFront, events: CalendarDays, places: Landmark,
};

const STAR_NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];

const PLACE_TYPES: { key: 'hidden_gem' | 'traveler_pick'; label: string; desc: string; icon: LucideIcon }[] = [
  { key: 'hidden_gem',    label: 'Hidden Gem',     desc: 'A secret spot most tourists miss', icon: Gem },
  { key: 'traveler_pick', label: 'Traveler Pick',  desc: "A favorite you'd recommend to anyone", icon: Heart },
];

/** Where the photograph has left the top of the sheet, and its bar turns white and carries the name. */
const PHOTO_GONE = 150;
/** On the even shade of the photograph: with both, the orange word keeps 3:1 over the brightest picture there is. */
const WORDS_ON_CITY = ['rgba(20,20,22,0.3)', 'rgba(20,20,22,0.5)'] as const;

interface SubmitPlaceSheetProps {
  visible: boolean;
  city: string;
  onClose: () => void;
  onSubmitted?: () => void;
}

export function SubmitPlaceSheet({ visible, city, onClose, onSubmitted }: SubmitPlaceSheetProps) {
  const insets = useSafeAreaInsets();
  const composer = useMediaComposer('communityPlace');
  const [placeType, setPlaceType]       = useState<'hidden_gem' | 'traveler_pick'>('hidden_gem');
  const [name, setName]                 = useState('');
  const [category, setCategory]         = useState('hidden_gem');
  const [neighborhood, setNeighborhood] = useState('');
  const [blurb, setBlurb]               = useState('');
  const [tag, setTag]                   = useState('');
  const [note, setNote]                 = useState('');
  const [rating, setRating]             = useState<number | null>(null);

  const [latText, setLatText]           = useState('');
  const [lngText, setLngText]           = useState('');
  const [showExactLoc, setShowExactLoc] = useState(false);

  const [submitting, setSubmitting]     = useState(false);
  /** What is wrong, and where it is said: under the name, under the city, or above the button. */
  const [error, setError]               = useState<{ at: 'name' | 'city' | 'send'; text: string } | null>(null);
  const [success, setSuccess]           = useState(false);
  const [pinned, setPinned]             = useState(false);
  const [past, setPast]                 = useState(false);
  const list = useRef<ScrollView>(null), nameInput = useRef<TextInput>(null);
  const { fontScale } = useWindowDimensions();

  // A dismissed submission must never replace or close the next draft.
  const generation = useRef(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const invalidate = () => {
    generation.current += 1;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useLayoutEffect(() => {
    if (!visible) {
      setSubmitting(false);
      setSuccess(false);
      setPast(false);
    }
    return invalidate;
  }, [visible]);

  const reset = () => {
    setSubmitting(false);
    setPlaceType('hidden_gem');
    setName('');
    setCategory('hidden_gem');
    setNeighborhood('');
    setBlurb('');
    setTag('');
    setNote('');
    setRating(null);
    setLatText('');
    setLngText('');
    setShowExactLoc(false);
    setError(null);
    setSuccess(false);
    setPinned(false);
    setPast(false);
    composer.clearAll();
  };

  const handleClose = () => {
    invalidate();
    reset();
    onClose();
  };

  const handleSubmit = async () => {
    // Rules live in lib/discovery/communityPlaceSubmission so they can be tested
    // exhaustively — this renderer commits one press-derived update per test
    // file, so five submit attempts would need five component test files.
    const invalid = validateCommunityPlace({ name, city });
    if (invalid) {
      const at = name.trim() ? 'city' : 'name';
      setError({ at, text: invalid });
      // The button stays in reach at the foot, so the field it asks for may be far above.
      if (at === 'name') nameInput.current?.focus(); else list.current?.scrollTo({ y: 0 });
      return;
    }

    const latVal = latText.trim() ? parseFloat(latText.trim()) : null;
    const lngVal = lngText.trim() ? parseFloat(lngText.trim()) : null;

    if (latVal !== null && (isNaN(latVal) || latVal < -90 || latVal > 90)) {
      setError({ at: 'send', text: 'Latitude must be a number between -90 and 90.' });
      return;
    }
    if (lngVal !== null && (isNaN(lngVal) || lngVal < -180 || lngVal > 180)) {
      setError({ at: 'send', text: 'Longitude must be a number between -180 and 180.' });
      return;
    }

    const attempt = ++generation.current;
    setSubmitting(true);
    setError(null);

    // Collect already-uploaded URLs (items that were uploaded in a prior attempt).
    const alreadyUploaded = composer.items
      .filter((i) => i.uploadState === 'done' && i.uploadedUrl)
      .map((i) => i.uploadedUrl!);

    // Upload any remaining idle items and collect new CDN URLs.
    const uploadResults = await composer.uploadAll();
    if (attempt !== generation.current) return;
    const newlyUploaded: string[] = [];
    for (const res of uploadResults.values()) {
      if (res?.ok && res.url) newlyUploaded.push(res.url);
    }

    const photos = [...new Set([...alreadyUploaded, ...newlyUploaded])];

    const result = await submitCommunityPlace({
      city:         city.trim(),
      name:         name.trim(),
      place_type:   placeType,
      category:     category || undefined,
      neighborhood: neighborhood.trim() || undefined,
      blurb:        blurb.trim() || undefined,
      tag:          tag.trim() || undefined,
      note:         note.trim() || undefined,
      rating:       rating,
      lat:          latVal,
      lng:          lngVal,
      photos:       photos.length > 0 ? photos : undefined,
    });

    if (attempt !== generation.current) return;
    setSubmitting(false);

    if (!result.ok) {
      setError({ at: 'send', text: errorCopy(result.error, 'The place was not submitted. Please try again.', UNCONFIRMED_CHANGE) });
      return;
    }

    // The page behind may hide this modal at any moment. Never rely on
    // the delayed close to discard a draft that has already been published.
    reset();
    setPinned(Boolean(result.geocoded) || (latVal !== null && lngVal !== null));
    setSuccess(true);
    closeTimer.current = setTimeout(() => {
      if (attempt === generation.current) handleClose();
    }, 2200);
    onSubmitted?.();
  };

  // As large as the sheet is wide already, so the headlines do not grow with the text size of the phone.
  const large = (size: number) => Math.round(size / Math.max(1, fontScale));

  return (
    <Modal dirty={submitting ? false : undefined}
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    ><ClockRoom sheet /><DraftChoices now={[placeType, category, rating, latText, lngText, composer.items.map((photo) => photo.uri)]} />
      <KeyboardSafeScrollView offset={insets.top}>
        <DraftEscapeView style={styles.container} accessibilityViewIsModal onAccessibilityEscape={handleClose}>
          {/* It lies on the photograph, and on white once that has left. */}
          <View pointerEvents="box-none" style={[styles.bar, past && !success && styles.barPaper]}>
            <View pointerEvents="box-none" style={[styles.column, styles.barRow]}>
              <Text style={styles.barName} numberOfLines={1} aria-hidden>{past && !success ? 'Share a Place' : ''}</Text>
              <DraftDismiss accessibilityRole="button" accessibilityLabel="Close place submission" onPress={handleClose} hitSlop={8}
                style={({ pressed }) => [styles.close, past && !success && styles.closeOnPaper, pressed && choice.pressed]}>
                <X size={21} color={brand.ink} strokeWidth={2.3} />
              </DraftDismiss>
            </View>
          </View>

          {success ? (
            <View style={styles.flex}>
              <CityPhoto city={city} shade="none" width={1000} height={700} style={styles.thanksPhoto}>
                <View style={styles.thanksMark}>
                  <View style={StyleSheet.absoluteFill}><TicketShape width={176} height={122} tilted /></View>
                  {/* In a box of its own: on web a bare drawing lies under the ticket, whatever the order here. */}
                  <View>{pinned ? <MapPinCheck size={58} strokeWidth={2} color={brand.ink} /> : <Check size={58} strokeWidth={2.4} color={brand.ink} />}</View>
                </View>
              </CityPhoto>
              <View style={[styles.column, styles.thanks]}>
                <View accessible accessibilityRole="alert" accessibilityLiveRegion="polite" accessibilityLabel="Thanks for sharing!">
                  <TiltHeading lead="Thanks for" accent="sharing!" size={large(54)} accentColor={brand.strong} />
                </View>
                <Text style={styles.thanksText}>
                  {pinned
                    ? 'Your spot is now live and pinned on the map for other travelers to discover.'
                    : 'Your spot is now live for other travelers to discover. It may appear on the map once we locate it.'}
                </Text>
              </View>
            </View>
          ) : (
            <>
              <FormScrollView ref={list} style={styles.flex} contentContainerStyle={styles.form} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                scrollEventThrottle={32} onScroll={(event) => setPast(event.nativeEvent.contentOffset.y > PHOTO_GONE)}>
                <CityPhoto city={city} shade="even" width={1000} height={700} style={styles.photo}>
                  <View style={[styles.column, styles.photoWords]}>
                    <WordsShade colors={WORDS_ON_CITY} left={2000} right={2000} />
                    <TiltHeading lead="Share a" accent="Place" size={large(58)} color={brand.paper} />
                    <View style={styles.city}>
                      <MapPin size={19} strokeWidth={2.4} color={brand.accent} />
                      <Text style={styles.cityText}>{city.trim() ? <>Adding to <Text style={styles.cityName}>{city}</Text></> : 'No destination yet'}</Text>
                    </View>
                  </View>
                </CityPhoto>

                <View style={styles.column}>
                  {error?.at === 'city' && <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[field.error, styles.cityError]}>{error.text}</Text>}

                  {/* Place type */}
                  <Field label="Type of place">
                    <View style={[styles.types, fontScale > 1.3 && styles.typesStacked]}>
                      {PLACE_TYPES.map((pt) => {
                        const active = placeType === pt.key;
                        return (
                          <Pressable
                            key={pt.key}
                            accessibilityRole="radio"
                            accessibilityLabel={pt.label}
                            accessibilityHint={pt.desc}
                            accessibilityState={{ checked: active }} {...webState({ checked: active }, 'radio')}
                            style={({ pressed }) => [styles.type, fontScale <= 1.3 && styles.flex, active && choice.on, pressed && choice.pressed]}
                            onPress={() => setPlaceType(pt.key)}
                          >
                            <pt.icon size={27} strokeWidth={2.1} color={active ? brand.accent : brand.ink} />
                            <View style={styles.typeWords}>
                              <Text style={[styles.typeName, active && choice.textOn]}>{pt.label}</Text>
                              <Text style={[styles.typeNote, active && choice.smallOn]}>{pt.desc}</Text>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  </Field>

                  {/* Name: the one field that has to be filled in */}
                  <Field label="Name" note="required" error={error?.at === 'name' ? error.text : null} hint="We'll try to locate this on the map automatically.">
                    <FieldInput
                      draft
                      ref={nameInput}
                      wrong={error?.at === 'name'}
                      value={name}
                      onChangeText={(next) => { setName(next); if (error?.at === 'name') setError(null); }}
                      placeholder="e.g. Secret rooftop bar" accessibilityLabel="Name"
                      maxLength={120}
                    />
                  </Field>

                  {/* Exact location: optional, opens in place */}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showExactLoc }} {...webState({ expanded: showExactLoc })}
                    style={({ pressed }) => [styles.exact, pressed && choice.pressed]}
                    onPress={() => setShowExactLoc((v) => !v)}
                  >
                    <MapPin size={20} strokeWidth={2.2} color={brand.ink} />
                    <Text style={styles.exactText}>
                      {showExactLoc ? 'Hide exact location' : 'Set exact location (optional)'}
                    </Text>
                    {showExactLoc
                      ? <ChevronUp size={20} strokeWidth={2.2} color={brand.secondary} />
                      : <ChevronDown size={20} strokeWidth={2.2} color={brand.secondary} />}
                  </Pressable>

                  {/* The map and the photo chooser rest while the place is sent: this sheet closes afterwards, and on
                      iOS closing it under an open one leaves the app without touches. */}
                  {showExactLoc && (
                    <View style={styles.exactOpen} pointerEvents={submitting ? 'none' : 'auto'}>
                      <GpsLocationCapture onLight
                        onCapture={(result) => {
                          if (result) {
                            setLatText(String(result.lat));
                            setLngText(String(result.lng));
                          } else {
                            setLatText('');
                            setLngText('');
                          }
                        }}
                      />
                    </View>
                  )}

                  {/* Category */}
                  <Field label="Category">
                    <Picks>
                      {CATEGORIES.map((cat) => {
                        const words = cat.replace('_', ' ');
                        return (
                          <PickChip
                            key={cat}
                            radio
                            label={words[0]!.toUpperCase() + words.slice(1)}
                            accessibilityLabel={`Category, ${words}`}
                            icon={CATEGORY_ICONS[cat]}
                            on={category === cat}
                            onPress={() => setCategory(cat)}
                          />
                        );
                      })}
                    </Picks>
                  </Field>

                  <View style={styles.more}>
                    <Text accessibilityRole="header" style={styles.moreTitle}>Say more about it</Text>
                    <Text style={styles.moreText}>All of this is optional.</Text>
                  </View>

                  {/* Photos (optional, up to 3) */}
                  <Field label="Photos">
                    {composer.items.length > 0 && (
                      <MediaAttachmentTray composer={composer} />
                    )}
                    {composer.canAddMore && (
                      <MediaPickerButton composer={composer} label="Add photo" disabled={submitting} />
                    )}
                  </Field>

                  {/* Blurb */}
                  <Field label="Description">
                    <FieldInput
                      draft
                      value={blurb}
                      onChangeText={setBlurb}
                      placeholder="What makes this place special?" accessibilityLabel="Description"
                      multiline
                      numberOfLines={3}
                      maxLength={300}
                    />
                  </Field>

                  {/* Note (personal tip) */}
                  <Field label="Personal tip">
                    <FieldInput
                      draft
                      style={styles.tip}
                      value={note}
                      onChangeText={setNote}
                      placeholder="Any insider advice? (e.g. Go at sunset)" accessibilityLabel="Personal tip"
                      multiline
                      numberOfLines={2}
                      maxLength={200}
                    />
                  </Field>

                  {/* Neighborhood */}
                  <Field label="Neighborhood">
                    <FieldInput
                      draft
                      value={neighborhood}
                      onChangeText={setNeighborhood}
                      placeholder="e.g. Montmartre" accessibilityLabel="Neighborhood"
                      maxLength={80}
                    />
                  </Field>

                  {/* Tag */}
                  <Field label="Tag">
                    <FieldInput
                      draft
                      value={tag}
                      onChangeText={setTag}
                      placeholder="e.g. romantic, budget-friendly" accessibilityLabel="Tag"
                      maxLength={40}
                    />
                  </Field>

                  {/* Rating — optional: each value is its own radio; choosing the
                      checked value again clears it, and the control says so. */}
                  <Field label="Your rating">
                    <View style={styles.stars} accessibilityRole="radiogroup" accessibilityLabel="Your rating, optional">
                      {[1, 2, 3, 4, 5].map((star) => {
                        const full = rating != null && star <= rating;
                        return (
                          <Pressable
                            key={star}
                            onPress={() => setRating(rating === star ? null : star)}
                            disabled={submitting}
                            style={({ pressed }) => [styles.star, pressed && choice.pressed]}
                            accessibilityRole="radio"
                            accessibilityLabel={STAR_NAMES[star - 1]}
                            accessibilityState={{ checked: rating === star, disabled: submitting }} {...webState({ checked: rating === star }, 'radio')}
                            accessibilityHint={rating === star ? 'Selected. Activate again to clear your rating.' : undefined}
                          >
                            <Star size={36} strokeWidth={2} color={full ? brand.orange : brand.secondary} fill={full ? brand.orange : 'transparent'} />
                          </Pressable>
                        );
                      })}
                      {rating != null && (
                        <Text style={styles.rated}>{rating}/5</Text>
                      )}
                    </View>
                  </Field>
                </View>
              </FormScrollView>

              <View style={[styles.column, styles.foot]}>
                {error?.at === 'send' && (
                  <View style={styles.failed}>
                    <CircleAlert size={21} strokeWidth={2.3} color={DANGER} />
                    <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.failedText}>{error.text}</Text>
                  </View>
                )}
                <SheetButton label="Submit Place" onPress={handleSubmit} busy={submitting} disabled={submitting} />
              </View>
              <SheetEnd min={space.md} />
            </>
          )}
        </DraftEscapeView>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const EDGE = 20;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: color.paper,
  },
  flex: { flex: 1, minWidth: 0 },
  /** On a tablet or in a browser the form stays a column in the middle. */
  column: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: EDGE },

  bar: { position: 'absolute', zIndex: 2, top: 0, left: 0, right: 0, paddingTop: 12, paddingBottom: 8 },
  barPaper: { backgroundColor: brand.paper },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 14 },
  barName: { flex: 1, minWidth: 0, paddingLeft: EDGE - 14, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  closeOnPaper: { backgroundColor: brand.soft },

  photo: { borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card },
  photoWords: { paddingTop: 34, paddingBottom: 22, gap: 6 },
  city: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  cityText: { flexShrink: 1, fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  cityName: { fontWeight: '800' },
  cityError: { marginTop: space.lg },

  form: { paddingBottom: 36 },
  types: { flexDirection: 'row', gap: 10 },
  typesStacked: { flexDirection: 'column' },
  type: { borderRadius: corner.ticket, backgroundColor: brand.soft, padding: 16, gap: 22 },
  typeWords: { gap: 3 },
  typeName: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  typeNote: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1, color: brand.secondary },

  exact: {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, marginTop: 12,
    borderRadius: 16, backgroundColor: brand.soft, paddingHorizontal: 14, paddingVertical: 12,
  },
  exactText: { ...choice.text, flex: 1, minWidth: 0 },
  exactOpen: { marginTop: space.sm },

  more: { marginTop: 44, gap: 4 },
  moreTitle: { ...voice.section, color: brand.ink },
  moreText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  tip: { minHeight: 96 },

  stars: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginLeft: -6 },
  star: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center' },
  rated: { ...voice.card, color: brand.ink, marginLeft: space.sm, fontVariant: ['tabular-nums'] },

  foot: { paddingTop: 10, gap: 10, backgroundColor: brand.paper },
  failed: { flexDirection: 'row', gap: 10, borderRadius: 16, backgroundColor: DANGER_GROUND, paddingHorizontal: 14, paddingVertical: 12 },
  failedText: { ...field.error, flex: 1, fontSize: 15, lineHeight: 20 },

  thanksPhoto: { height: 300, borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card, alignItems: 'center', justifyContent: 'center' },
  thanksMark: { width: 176, height: 122, alignItems: 'center', justifyContent: 'center' },
  thanks: { paddingTop: space.xxl, gap: 14 },
  thanksText: { fontSize: 18, lineHeight: 26, letterSpacing: -0.35, color: brand.secondary },
});

export default SubmitPlaceSheet;
