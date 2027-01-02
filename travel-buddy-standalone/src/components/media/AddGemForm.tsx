/**
 * AddGemForm — two-step Add a Gem composer.
 *
 * Step 1 — Media
 *   Pick one photo or video. Types gated by feature flags:
 *     MEDIA_UPLOAD_PHOTO_ENABLED  → images allowed
 *     MEDIA_UPLOAD_VIDEO_ENABLED  → videos allowed
 *
 * Step 2 — Place + details
 *   Required: place name, place type,
 *             city/area, caption, visibility, "depicts selected place" checkbox.
 *   Optional: best time to visit, price level, accessibility, tips,
 *             crowd level, category tags, add to trip.
 *
 * Submit flow:
 *   1. Client validation (all required fields + checkbox)
 *   2. Upload media via useMediaComposer.uploadAll()
 *   3. POST /api/hidden-gems with canonical_place_id + source_confirmation=true
 *   4. Show "Your gem is being prepared" processing state
 */
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Video, ResizeMode } from 'expo-av';
import { Camera, Check, ChevronDown, CloudOff, Gem, MapPin, X, type LucideIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { avatar } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts';
import { Field, FormPage, GoOn, PickChip, Picks } from '../place/FormPage.tsx'; import { PillButton, Words } from '../place/PhotoPage.tsx';
import { DANGER, FieldInput, choice, field } from '../ui/formKit.tsx'; import { TicketShape } from '../ui/Ticket.tsx'; import { TiltHeading } from '../ui/TiltHeading.tsx';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { useMediaComposer } from '../../hooks/useMediaComposer.ts';
import { useMediaPicker } from '../../hooks/useMediaPicker.ts';
import { GlobalPlacePicker } from '../selectors/GlobalPlacePicker.tsx';
import { submitGem, type GemCategory } from '../../services/hiddenGems.ts'; import type { GemSubmissionKeys } from '../../lib/gems/submissionKey.ts';
import { listMyTrips, type TripRow } from '../../services/trips.ts';
import type { Place } from '../../lib/location/placeTypes.ts';
// §16.1 DUPLICATE CHECK (census-media §21) — the same inline merge-or-create step /gems/submit runs.
import { useCreationAssistance } from '../../hooks/useCreationAssistance.ts';
import { CreationAssist, CREATION_FIELD_IDS, type DuplicateCandidate } from '../../platform/input-assistance/index.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const VISIBILITIES = [
  { value: 'public',       label: 'Everyone',  hint: 'Everyone can see this gem.' },
  { value: 'circle_only',  label: 'My circle', hint: "People in your circle can see this gem and that you added it. It can't be shared in a chat." },
  { value: 'private',      label: 'Only me',   hint: 'Only you can see this gem.' },
] as const;

type GemVisibility = typeof VISIBILITIES[number]['value'];

const CATEGORIES: { value: GemCategory; label: string }[] = [
  { value: 'food',         label: 'Food' },
  { value: 'drink',        label: 'Drink' },
  { value: 'nature',       label: 'Nature' },
  { value: 'culture',      label: 'Culture' },
  { value: 'adventure',    label: 'Adventure' },
  { value: 'nightlife',    label: 'Nightlife' },
  { value: 'wellness',     label: 'Wellness' },
  { value: 'local_secret', label: 'Local Secret' },
  { value: 'market',       label: 'Market' },
  { value: 'viewpoint',    label: 'Viewpoint' },
  { value: 'transport',    label: 'Transport' },
  { value: 'other',        label: 'Other' },
];

const PRICE_LEVELS = [
  { value: 'free', label: 'Free' },
  { value: '$',    label: '$' },
  { value: '$$',   label: '$$' },
  { value: '$$$',  label: '$$$' },
  { value: '$$$$', label: '$$$$' },
] as const;

type PriceLevel = typeof PRICE_LEVELS[number]['value'];

const CROWD_LEVELS = [
  { value: 'quiet',    label: 'Quiet' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'busy',     label: 'Busy' },
  { value: 'very_busy',label: 'Very busy' },
] as const;

type CrowdLevel = typeof CROWD_LEVELS[number]['value'];

// ── Types ──────────────────────────────────────────────────────────────────────

type Step = 'media' | 'details' | 'processing' | 'done';

export interface AddGemFormProps {
  onSuccess?: (gemId: string) => void;
  onClose: () => void;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function AddGemForm({ onSuccess, onClose }: AddGemFormProps) {
  const { isEnabled } = useFeatureFlags();

  // Media flags
  const imageEnabled = isEnabled('MEDIA_UPLOAD_ENABLED')
    && isEnabled('MEDIA_UPLOAD_PHOTO_ENABLED');
  const videoEnabled = isEnabled('MEDIA_UPLOAD_ENABLED')
    && isEnabled('MEDIA_UPLOAD_VIDEO_ENABLED');

  // Media composer (hiddenGem policy: 1 item, images+videos gated above)
  const composer = useMediaComposer('hiddenGem');
  const { pickMedia } = useMediaPicker();

  // ── Flow state ──────────────────────────────────────────────────────────────
  const [step, setStep] = useState<Step>('media');
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false); const submissionKeys = useRef<GemSubmissionKeys>(new Map()); // a retry of the same gem keeps its key

  // ── Place state ─────────────────────────────────────────────────────────────
  const [placePickerOpen, setPlacePickerOpen] = useState(false);
  const [selectedPlace, setSelectedPlace] = useState<Place | null>(null);
  const [canonicalPlaceId, setCanonicalPlaceId] = useState<string | null>(null);

  // ── Required fields ─────────────────────────────────────────────────────────
  const [placeName, setPlaceName] = useState('');
  const [cityArea, setCityArea] = useState(''); // declared before the name check, which reads it (§23 G149)
  // §16.1 DUPLICATE CHECK — as the gem is named, likely-existing gems surface and
  // the user can open that gem (and update it there) instead of minting a
  // duplicate. Advisory, never blocking: publishing stays their choice.
  const gemAssist = useCreationAssistance({
    context: 'hidden_gem_name',
    fieldId: CREATION_FIELD_IDS.gemName,
    text: placeName,
    sessionContext: { surface: 'gem_create' },
    draft: { city: cityArea, country: selectedPlace?.country ?? null }, // §23 G149
  });
  const pickExistingGem = useCallback((c: DuplicateCandidate) => {
    if (c.route) router.push(c.route as any);
  }, []);
  const [category, setCategory] = useState<GemCategory>('other');
  const [caption, setCaption] = useState('');
  const [visibility, setVisibility] = useState<GemVisibility>('public');
  const [confirmedDepicts, setConfirmedDepicts] = useState(false);

  // ── Optional fields ─────────────────────────────────────────────────────────
  const [bestTimeToVisit, setBestTimeToVisit] = useState('');
  const [priceLevel, setPriceLevel] = useState<PriceLevel | null>(null);
  const [accessibility, setAccessibility] = useState('');
  const [tips, setTips] = useState('');
  const [crowdLevel, setCrowdLevel] = useState<CrowdLevel | null>(null);

  // ── Trip picker ──────────────────────────────────────────────────────────────
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [activeTrips, setActiveTrips] = useState<TripRow[]>([]);
  const [tripsLoading, setTripsLoading] = useState(false);
  // "No active or upcoming trips found." is a claim about the user's trips.
  // This state is what stops it being made after a read that failed.
  const [tripsError, setTripsError] = useState<string | null>(null);

  /** Best time, price, crowd, access, tips and a trip: there for whoever knows more, and out of the way until then. */
  const [knowsMore, setKnowsMore] = useState(false);

  // ── Errors ──────────────────────────────────────────────────────────────────
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);

  // ── The answer to a save ────────────────────────────────────────────────────
  // It counts only while the form is there, and only for the account that sent it.

  const mounted = useRef(true);
  const completion = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (completion.current !== null) clearTimeout(completion.current);
    };
  }, []);

  // ── Load active trips when entering details step ─────────────────────────────
  useEffect(() => {
    if (step !== 'details') return;
    let cancelled = false;
    setTripsLoading(true);
    setTripsError(null);
    listMyTrips()
      .then((trips) => {
        if (cancelled) return;
        const active = trips.filter(
          (t) => t.status === 'active' || t.status === 'upcoming',
        );
        setActiveTrips(active);
      })
      .catch(() => {
        // Still non-fatal to the gem — attaching to a trip is optional — but
        // the picker may not present the failure as "you have no trips".
        if (!cancelled) { setActiveTrips([]); setTripsError("Couldn't load your trips."); }
      })
      .finally(() => {
        if (!cancelled) setTripsLoading(false);
      });
    return () => { cancelled = true; };
  }, [step]);

  // ── Media picker ─────────────────────────────────────────────────────────────
  async function handlePickGemMedia() {
    const mediaTypes: ('images' | 'videos')[] = [
      ...(imageEnabled ? ['images' as const] : []),
      ...(videoEnabled ? ['videos' as const] : []),
    ];
    const assets = await pickMedia({
      title: 'Add gem media',
      mediaTypes,
      videoMaxDuration: 60,
    });
    if (assets?.[0]) composer.onPickResult(assets[0]);
  }

  // ── Place picker callback ────────────────────────────────────────────────────
  const handlePlaceSelect = useCallback((place: Place) => {
    const incomingName = place.name ?? '';
    const incomingCity = place.city ?? place.displayName ?? '';
    const hasCustomName = placeName.trim().length > 0;
    const hasCustomCity = cityArea.trim().length > 0;

    // Always commit the canonical link and close the picker
    setSelectedPlace(place);
    setCanonicalPlaceId(place.canonicalId ?? place.id ?? null);
    setPlacePickerOpen(false);
    // Clear place-related errors
    setErrors((prev) => {
      const next = { ...prev };
      delete next.place;
      delete next.placeName;
      delete next.cityArea;
      return next;
    });

    if (hasCustomName || hasCustomCity) {
      // User already typed something — ask before overwriting
      Alert.alert(
        'Update place details?',
        `"${incomingName}" is now linked. Replace your text with the linked place's name and city?`,
        [
          { text: 'Keep mine', style: 'cancel' },
          {
            text: 'Use place name',
            onPress: () => {
              setPlaceName(incomingName);
              setCityArea(incomingCity);
            },
          },
        ],
      );
    } else {
      // Fields are blank — pre-fill silently
      setPlaceName(incomingName);
      setCityArea(incomingCity);
    }
  }, [placeName, cityArea]);

  // ── Client validation ────────────────────────────────────────────────────────
  function validate(): boolean {
    const errs: Record<string, string> = {};

    if (composer.items.length === 0) {
      errs.media = 'Add a photo or video of the location.';
    }
    // canonicalPlaceId is optional — users can submit freehand gems without a
    // linked canonical place. When provided it is validated on the backend.
    if (!placeName.trim()) {
      errs.placeName = 'Place name is required.';
    }
    if (!cityArea.trim()) {
      errs.cityArea = 'City or area is required.';
    }
    if (!caption.trim()) {
      errs.caption = 'Caption is required.';
    }
    if (!confirmedDepicts) {
      errs.confirms = 'Please confirm this media actually depicts the selected place.';
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  // ── Media step → details step ─────────────────────────────────────────────
  function handleNextFromMedia() {
    if (composer.items.length === 0) {
      setErrors({ media: 'Add a photo or video first.' });
      return;
    }
    setErrors({});
    setStep('details');
  }

  // ── Submit ────────────────────────────────────────────────────────────────
  async function handleSubmit() {
    if (!validate()) return;
    if (submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setGlobalError(null);

    try {
      const media = composer.primaryItem;
      if (!media || media.uploadErrorKind === 'format_unsupported') return;
      const scope = currentDiscoveryScope();
      // uploadAll handles idle items. Retry only the selected failed item and
      // reuse the completed upload when only publication needs another attempt.
      const result = media.uploadState === 'error'
        ? await composer.retryUpload(media.id)
        : (await composer.uploadAll()).get(media.id);
      if (!mounted.current || !isCurrentDiscoveryScope(scope)) return;
      const imageUrl = media.uploadState === 'done' ? media.uploadedUrl : result?.ok ? result.url : null;
      if (!imageUrl) {
        setGlobalError(errorCopy(result?.message, 'Media upload failed. Please try again.'));
        return;
      }

      // 2. Submit gem
      const gem = await submitGem({
        name: placeName.trim(),
        category,
        city: cityArea.trim(),
        country: selectedPlace?.country ?? undefined,
        neighborhood: selectedPlace?.district ?? undefined,
        description: caption.trim(),
        latitude: selectedPlace?.lat ?? undefined,
        longitude: selectedPlace?.lng ?? undefined,
        vibeTags: [],
        priceRange: priceLevel ?? undefined,
        bestTimeToGo: bestTimeToVisit.trim() || undefined,
        imageUrl,
        // Dedicated "Add a Gem" creation flow fields.
        // canonicalPlaceId is optional — omit it when the user left the place
        // picker blank so the backend doesn't trigger the UUID-required gate.
        ...(canonicalPlaceId ? { canonicalPlaceId } : {}),
        sourceConfirmation: true,
        accessibility: accessibility.trim() || undefined,
        crowdLevel: crowdLevel ?? undefined,
        safetyNotes: tips.trim() || undefined,
        visibility,
        tripId: selectedTripId ?? undefined,
      }, submissionKeys.current);

      if (!mounted.current || !isCurrentDiscoveryScope(scope)) return;

      setStep('processing');

      // Auto-transition to done after a short wait
      completion.current = setTimeout(() => {
        if (!mounted.current || !isCurrentDiscoveryScope(scope)) return;
        setStep('done');
        onSuccess?.(gem.id);
      }, 3000);
    } catch (err: any) {
      setGlobalError(errorCopy(err, 'Could not publish your gem. Please try again.', UNCONFIRMED_CHANGE));
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  const primaryItem = composer.primaryItem;

  // ── Render: media step ────────────────────────────────────────────────────
  if (step === 'media') {
    if (!imageEnabled && !videoEnabled) {
      return (
        <WholeSheet icon={CloudOff} title="Media uploads disabled" words="Media uploads are currently unavailable. Check back later.">
          <PillButton tone="ink" label="Close" onPress={onClose} />
        </WholeSheet>
      );
    }

    return (
      <FormPage
        inSheet at={1} of={2} title="Show the place" onBack={onClose} backLabel="Close Add a Gem" backIcon={X}
        intro="Add a photo or video that actually shows the place you're sharing. This media must depict the location. Illustrative images are not allowed."
        foot={<GoOn label="Add place details" onPress={handleNextFromMedia} disabled={composer.items.length === 0} />}
      >
        {/* Media preview / picker */}
        {primaryItem ? (
          <View style={s.photo}>
            {primaryItem.type === 'video' && !isLoadablePlaybackUri(primaryItem.uri) ? null : primaryItem.type === 'video' ? (
              <Video
                source={{ uri: primaryItem.uri }}
                style={StyleSheet.absoluteFill}
                resizeMode={ResizeMode.COVER}
                shouldPlay
                isLooping
                isMuted
                useNativeControls={false}
              />
            ) : (
              <Image
                source={{ uri: primaryItem.uri }}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
              />
            )}
            <Pressable
              style={({ pressed }) => [s.remove, pressed && choice.pressed]}
              onPress={() => { setGlobalError(null); composer.removeItem(primaryItem.id); }}
              hitSlop={6} accessibilityRole="button" accessibilityLabel={primaryItem.type === 'video' ? 'Remove video' : 'Remove photo'}
            >
              <X size={21} strokeWidth={2.4} color={brand.ink} />
            </Pressable>
            {primaryItem.type === 'video' && primaryItem.duration != null && (
              <View style={s.seconds}><Text style={s.secondsText}>{primaryItem.duration.toFixed(1)}s</Text></View>
            )}
          </View>
        ) : (
          <Pressable accessibilityRole="button" style={({ pressed }) => [s.photo, s.drop, pressed && choice.pressed]} onPress={handlePickGemMedia}>
            <View style={s.mark}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={112} height={78} tilted /></View>
              <View><Camera size={38} strokeWidth={2.1} color={brand.ink} /></View>
            </View>
            <Text style={s.dropTitle}>Take Photo · Choose from Library</Text>
          </Pressable>
        )}

        {errors.media ? (
          <Text accessibilityRole="alert" style={[field.error, s.below]}>{errors.media}</Text>
        ) : (
          <Text style={s.hint}>
            {imageEnabled && videoEnabled
              ? 'Photos or videos (up to 60 s). It must show the actual place.'
              : imageEnabled
              ? 'Photos only. It must show the actual place.'
              : 'Videos only (up to 60 s). It must show the actual place.'}
          </Text>
        )}
      </FormPage>
    );
  }

  // ── Render: processing state ──────────────────────────────────────────────
  if (step === 'processing') {
    return <WholeSheet title="Your gem is being prepared" words="Sit tight, we're processing your media and registering the location." />;
  }
  if (step === 'done') {
    return (
      <WholeSheet icon={Gem} title="Gem submitted!" words="Your gem is now pending review. Once approved, it will appear in the Gems feed.">
        <PillButton tone="main" label="Done" onPress={onClose} />
      </WholeSheet>
    );
  }

  // ── Render: details step ──────────────────────────────────────────────────
  const linkedPlaceLabel = selectedPlace
    ? `${selectedPlace.name}${selectedPlace.city ? `, ${selectedPlace.city}` : ''}` : null;
  // Global error: prefer the item's own upload error over the fallback set by handleSubmit.
  const failedItem = primaryItem?.uploadState === 'error' ? primaryItem : null;
  const displayedError = failedItem?.uploadError ?? globalError;
  return (
    <>
      <FormPage
        inSheet at={2} of={2} title="What makes it special?" onBack={() => setStep('media')} backDisabled={submitting}
        close={{ label: 'Close Add a Gem', onPress: onClose }}
        foot={
          <>
            {displayedError ? (
              <View style={s.failed}>
                <Text accessibilityRole="alert" style={s.failedText}>{displayedError}</Text>
                {!submitting && failedItem?.uploadErrorKind !== 'format_unsupported' ? <PillButton tone="paper" label="Retry" onPress={handleSubmit} /> : null}
              </View>
            ) : null}
            <GoOn label="Publish Gem" onPress={handleSubmit} disabled={submitting} busy={submitting} />
          </>
        }
      >
        {/* ── Required fields ─────────────────────────────────────────── */}

        {/* Place picker — optional canonical link */}
        <Field
          label="Link a known place" note="optional"
          hint={selectedPlace
            ? 'Linked. Contact info, hours and enriched details will appear on the gem.'
            : "Can't find it? Skip this, you can still publish your gem without a link."}
        >
          <View style={[field.box, s.place, selectedPlace && s.placeLinked]}>
            <Pressable
              style={({ pressed }) => [s.placeChoose, pressed && choice.pressed]}
              onPress={() => setPlacePickerOpen(true)}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={linkedPlaceLabel ? `Change linked place, ${linkedPlaceLabel}` : 'Search for a place to link'}
            >
              <MapPin size={21} strokeWidth={2.2} color={selectedPlace ? brand.orange : brand.ink} />
              <Text style={[field.text, s.placeText, selectedPlace ? s.placeTextLinked : field.empty]} numberOfLines={2}>
                {linkedPlaceLabel ?? 'Search for a place'}
              </Text>
              {!selectedPlace && <ChevronDown size={20} strokeWidth={2.2} color={brand.ink} />}
            </Pressable>
            {selectedPlace && (
              <Pressable
                style={({ pressed }) => [s.placeClear, pressed && choice.pressed]}
                disabled={submitting}
                onPress={() => { setSelectedPlace(null); setCanonicalPlaceId(null); }}
                accessibilityRole="button"
                accessibilityLabel="Clear linked place"
              >
                <X size={20} strokeWidth={2.4} color={brand.paper} />
              </Pressable>
            )}
          </View>
        </Field>

        <Field label="Place name" error={errors.placeName}>
          <FieldInput
            wrong={!!errors.placeName}
            value={placeName}
            onChangeText={setPlaceName}
            placeholder="e.g. Warung Nasi Campur Bu Oka" accessibilityLabel="Place name"
            editable={!submitting}
          />
          <CreationAssist
            duplicates={gemAssist.duplicates}
            validation={gemAssist.validation}
            onPickExisting={pickExistingGem} quietColor={brand.secondary}
          />
        </Field>

        <Field label="City or area" error={errors.cityArea}>
          <FieldInput
            wrong={!!errors.cityArea}
            value={cityArea}
            onChangeText={setCityArea}
            placeholder="e.g. Ubud, Bali" accessibilityLabel="City or area"
            editable={!submitting}
          />
        </Field>

        <Field label="Caption" error={errors.caption}>
          <FieldInput
            wrong={!!errors.caption}
            value={caption}
            onChangeText={setCaption}
            placeholder="Describe what makes this place special…" accessibilityLabel="Caption"
            multiline
            numberOfLines={4}
            maxLength={2000}
            editable={!submitting}
          />
        </Field>

        <Field label="Category">
          <Picks>{CATEGORIES.map(({ value, label }) => <PickChip key={value} label={label} on={category === value} onPress={() => setCategory(value)} />)}</Picks>
        </Field>

        <Field label="Visibility" hint={VISIBILITIES.find((v) => v.value === visibility)?.hint}>
          <Picks>{VISIBILITIES.map(({ value, label }) => <PickChip key={value} label={label} on={visibility === value} onPress={() => setVisibility(value)} />)}</Picks>
        </Field>

        {/* ── Optional fields ─────────────────────────────────────────── */}
        {knowsMore ? (
          <View style={s.more}>
            <TiltHeading lead="Optional" accent="details" size={30} />

            <Field label="Best time to visit">
              <FieldInput
                value={bestTimeToVisit}
                onChangeText={setBestTimeToVisit}
                placeholder="e.g. Early morning on weekdays" accessibilityLabel="Best time to visit"
                editable={!submitting}
              />
            </Field>

            <Field label="Price level">
              <Picks>{PRICE_LEVELS.map(({ value, label }) => <PickChip key={value} label={label} on={priceLevel === value} onPress={() => setPriceLevel(priceLevel === value ? null : value)} />)}</Picks>
            </Field>

            <Field label="Crowd level">
              <Picks>{CROWD_LEVELS.map(({ value, label }) => <PickChip key={value} label={label} on={crowdLevel === value} onPress={() => setCrowdLevel(crowdLevel === value ? null : value)} />)}</Picks>
            </Field>

            <Field label="Accessibility notes">
              <FieldInput
                value={accessibility}
                onChangeText={setAccessibility}
                placeholder="e.g. Wheelchair accessible, stairs required…" accessibilityLabel="Accessibility notes"
                editable={!submitting}
              />
            </Field>

            <Field label="Insider tips">
              <FieldInput
                value={tips}
                onChangeText={setTips}
                placeholder="Share what you wish you knew before going…" accessibilityLabel="Insider tips"
                multiline
                numberOfLines={3}
                maxLength={1000}
                editable={!submitting}
              />
            </Field>

            <Field label="Add to a trip" hint="Attach this gem to one of your active trips.">
              {tripsLoading ? (
                <ActivityIndicator size="small" color={brand.ink} style={s.spinner} />
              ) : tripsError ? (
                <Words quiet>{tripsError} You can still post this gem without one.</Words>
              ) : activeTrips.length === 0 ? (
                <Words quiet>No active or upcoming trips found.</Words>
              ) : (
                <Picks>{activeTrips.map((trip) => <PickChip key={trip.id} label={trip.title} on={selectedTripId === trip.id} onPress={() => setSelectedTripId(selectedTripId === trip.id ? null : trip.id)} />)}</Picks>
              )}
            </Field>
          </View>
        ) : (
          <View style={s.moreOffer}>
            <PillButton tone="soft" icon={ChevronDown} label="Add optional details" hint="Best time, price, crowd, access, tips and a trip" onPress={() => setKnowsMore(true)} />
          </View>
        )}

        {/* Depicts confirmation checkbox */}
        <Pressable
          style={({ pressed }) => [s.confirm, errors.confirms && field.wrong, pressed && choice.pressed]}
          onPress={() => {
            setConfirmedDepicts((v) => !v);
            if (errors.confirms) {
              setErrors((prev) => { const n = { ...prev }; delete n.confirms; return n; });
            }
          }}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: confirmedDepicts }} {...webState({ checked: confirmedDepicts }, 'checkbox')}
        >
          <View style={[s.tick, confirmedDepicts && s.tickOn, errors.confirms && !confirmedDepicts && { borderColor: DANGER }]}>
            {confirmedDepicts ? <Check size={18} strokeWidth={3} color={brand.ink} /> : null}
          </View>
          <Text style={s.confirmText}>This media actually depicts the selected place, not a stock photo or unrelated location.</Text>
        </Pressable>
        {errors.confirms ? <Text accessibilityRole="alert" style={[field.error, s.below]}>{errors.confirms}</Text> : null}
      </FormPage>

      {/* Place picker */}
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Select a place"
        usedFor="gem_place"
        onSelect={handlePlaceSelect}
        onClose={() => setPlacePickerOpen(false)}
      />
    </>
  );
}

/** The sheet when there is nothing to fill in: it cannot, it works on it, it is done. Without an icon it is at work. */
function WholeSheet({ icon: Icon, title, words, children }: { icon?: LucideIcon; title: string; words: string; children?: React.ReactNode }) {
  const { bottom } = useSafeAreaInsets(), said = title.split(' '), last = said.pop() ?? '';
  return (
    <View style={[s.whole, { paddingBottom: bottom + 24 }]}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={112} height={78} tilted /></View>
        <View>{Icon ? <Icon size={38} strokeWidth={2.1} color={brand.ink} /> : <ActivityIndicator size="large" color={brand.ink} />}</View>
      </View>
      <View style={s.wholeTitle}><TiltHeading lead={said.join(' ')} accent={last} label={title} size={40} accentColor={brand.strong} /></View>
      <Words>{words}</Words>
      {children ? <View style={s.wholeButton}>{children}</View> : null}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  photo: { marginTop: 22, width: '100%', aspectRatio: 0.95, maxHeight: 400, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  drop: { justifyContent: 'flex-end', padding: 26 },
  mark: { width: 112, height: 78, alignItems: 'center', justifyContent: 'center', marginBottom: 'auto' },
  dropTitle: { ...voice.section, color: brand.ink },
  remove: { position: 'absolute', top: 14, right: 14, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  seconds: { position: 'absolute', bottom: 16, left: 16, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: brand.ink },
  secondsText: { fontSize: 15, lineHeight: 19, fontWeight: '700', color: brand.paper, fontVariant: ['tabular-nums'] },
  hint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 14 },
  below: { marginTop: 12 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  placeLinked: { backgroundColor: brand.ink, paddingRight: 5 },
  placeChoose: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 11 },
  placeText: { flex: 1 },
  placeTextLinked: { color: brand.paper, fontWeight: '700' },
  placeClear: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center' },
  more: { marginTop: 40 },
  moreOffer: { marginTop: 28, alignItems: 'flex-start' },
  spinner: { alignSelf: 'flex-start', marginTop: 4 },
  confirm: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 30, minHeight: 78, borderRadius: corner.ticket, borderWidth: 2, borderColor: 'transparent', paddingHorizontal: 18, paddingVertical: 16, backgroundColor: brand.soft },
  confirmText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  tick: { width: avatar.s28, height: avatar.s28, borderRadius: 9, borderWidth: 2, borderColor: brand.secondary, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  tickOn: { backgroundColor: brand.orange, borderColor: brand.orange },
  failed: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, borderRadius: corner.ticket, padding: 16, backgroundColor: brand.tint },
  failedText: { flexGrow: 1, flexShrink: 1, flexBasis: 180, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  whole: { flex: 1, justifyContent: 'center', width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 40 },
  wholeTitle: { marginTop: 'auto', marginBottom: 12 },
  wholeButton: { marginTop: 26, alignItems: 'flex-start' },
});
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts'; import { webState } from '../../lib/spokenOnWeb.ts'; // 2026-10-24 video playback: the one playback rule
