/**
 * AddGemForm — two-step Add a Gem composer.
 *
 * Step 1 — Media
 *   Pick one photo or video. Types gated by feature flags:
 *     MEDIA_UPLOAD_PHOTO_ENABLED  → images allowed
 *     MEDIA_UPLOAD_VIDEO_ENABLED  → videos allowed
 *
 * Step 2 — Place + details
 *   Required: canonical place (GlobalPlacePicker), place name, place type,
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
import {
  View,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  Image,
  ActivityIndicator,
  Switch,
  Alert,
} from 'react-native'; import { FormScrollView } from '../ui/FormScrollView.tsx';
import { Video, ResizeMode } from 'expo-av';
import { X, MapPin, CheckSquare, Square, ChevronDown, Gem, Camera, ImageIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { color, space, radius, type as t, shadow, avatar } from '../../theme/tokens.ts';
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
  { value: 'food',         label: '🍜 Food' },
  { value: 'drink',        label: '🍹 Drink' },
  { value: 'nature',       label: '🌿 Nature' },
  { value: 'culture',      label: '🏛 Culture' },
  { value: 'adventure',    label: '⛰ Adventure' },
  { value: 'nightlife',    label: '🌙 Nightlife' },
  { value: 'wellness',     label: '🧘 Wellness' },
  { value: 'local_secret', label: '🤫 Local Secret' },
  { value: 'market',       label: '🛍 Market' },
  { value: 'viewpoint',    label: '👁 Viewpoint' },
  { value: 'transport',    label: '🚉 Transport' },
  { value: 'other',        label: '✦ Other' },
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
  const insets = useSafeAreaInsets();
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

  // ── Errors ──────────────────────────────────────────────────────────────────
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);

  // ── Processed gem ID (for status polling) ───────────────────────────────────
  const [gemId, setGemId] = useState<string | null>(null);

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
      setGemId(gem.id);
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

  // ── Render: media step ────────────────────────────────────────────────────
  if (step === 'media') {
    const primaryItem = composer.primaryItem;

    if (!imageEnabled && !videoEnabled) {
      return (
        <View style={[styles.centeredState, { paddingBottom: insets.bottom + 16 }]}>
          <Gem size={40} color={color.mute} />
          <Text style={styles.centeredTitle}>Media uploads disabled</Text>
          <Text style={styles.centeredBody}>
            Media uploads are currently unavailable. Check back later.
          </Text>
          <Pressable accessibilityRole="button" style={styles.closeTextBtn} onPress={onClose}>
            <Text style={styles.closeTextBtnLabel}>Close</Text>
          </Pressable>
        </View>
      );
    }

    return (
      <View style={[styles.step, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <StepHeader
          title="Add a Gem"
          subtitle="Step 1 of 2 — Select media"
          onClose={onClose}
        />

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.stepBody}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.stepDescription}>
            Add a photo or video that actually shows the place you're sharing.
            This media must depict the location — illustrative images are not allowed.
          </Text>

          {/* Media preview / picker */}
          {primaryItem ? (
            <View style={styles.mediaPreviewWrap}>
              {primaryItem.type === 'video' && !isLoadablePlaybackUri(primaryItem.uri) ? null : primaryItem.type === 'video' ? (
                <Video
                  source={{ uri: primaryItem.uri }}
                  style={styles.mediaPreview}
                  resizeMode={ResizeMode.COVER}
                  shouldPlay
                  isLooping
                  isMuted
                  useNativeControls={false}
                />
              ) : (
                <Image
                  source={{ uri: primaryItem.uri }}
                  style={styles.mediaPreview}
                  resizeMode="cover"
                />
              )}
              <Pressable
                style={styles.mediaRemoveBtn}
                onPress={() => { setGlobalError(null); composer.removeItem(primaryItem.id); }}
                hitSlop={8} accessibilityRole="button" accessibilityLabel={primaryItem.type === 'video' ? 'Remove video' : 'Remove photo'}
              >
                <X size={14} color="#fff" />
              </Pressable>
              {primaryItem.type === 'video' && primaryItem.duration != null && (
                <View style={styles.durationBadge}>
                  <Text style={styles.durationText}>
                    {primaryItem.duration.toFixed(1)}s
                  </Text>
                </View>
              )}
            </View>
          ) : (
            <Pressable accessibilityRole="button" style={styles.mediaPickerBtn} onPress={handlePickGemMedia}>
              <View style={styles.mediaPickerBtnIcons}>
                <Camera size={20} color={color.mute} />
                <ImageIcon size={20} color={color.mute} />
              </View>
              <Text style={styles.mediaPickerBtnText}>Take Photo · Choose from Library</Text>
            </Pressable>
          )}

          {errors.media ? (
            <Text style={styles.fieldError}>{errors.media}</Text>
          ) : (
            <Text style={styles.hint}>
              {imageEnabled && videoEnabled
                ? 'Photos or videos (up to 60 s) — must show the actual place'
                : imageEnabled
                ? 'Photos only — must show the actual place'
                : 'Videos only (up to 60 s) — must show the actual place'}
            </Text>
          )}
        </ScrollView>

        <View style={styles.footer}>
          <Pressable accessibilityRole="button"
            style={[styles.primaryBtn, composer.items.length === 0 && styles.btnDisabled]}
            onPress={handleNextFromMedia}
            disabled={composer.items.length === 0}
          >
            <Text style={styles.primaryBtnText}>Next — Add place details</Text>
          </Pressable>
        </View>

      </View>
    );
  }

  // ── Render: processing state ──────────────────────────────────────────────
  if (step === 'processing' || step === 'done') {
    return (
      <View style={[styles.centeredState, { paddingBottom: insets.bottom + 16 }]}>
        {step === 'processing' ? (
          <>
            <ActivityIndicator size="large" color={color.signal} />
            <Text style={styles.centeredTitle}>Your gem is being prepared</Text>
            <Text style={styles.centeredBody}>
              Sit tight — we're processing your media and registering the location.
            </Text>
          </>
        ) : (
          <>
            <Gem size={48} color="#10B981" />
            <Text style={styles.centeredTitle}>Gem submitted!</Text>
            <Text style={styles.centeredBody}>
              Your gem is now pending review. Once approved, it will appear in the Gems feed.
            </Text>
            <Pressable accessibilityRole="button" style={styles.primaryBtn} onPress={onClose}>
              <Text style={styles.primaryBtnText}>Done</Text>
            </Pressable>
          </>
        )}
      </View>
    );
  }

  // ── Render: details step ──────────────────────────────────────────────────
  const linkedPlaceLabel = selectedPlace
    ? `${selectedPlace.name}${selectedPlace.city ? `, ${selectedPlace.city}` : ''}` : null;
  return (
    <View style={[styles.step, { paddingBottom: Math.max(insets.bottom, 16) }]}>
      <StepHeader
        title="Add a Gem"
        subtitle="Step 2 of 2 — Place details"
        onClose={onClose}
        onBack={submitting ? undefined : () => setStep('media')}
      />

      <FormScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.stepBody}
        keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        {/* ── Required fields ─────────────────────────────────────────── */}

        {/* Place picker — optional canonical link */}
        <View style={styles.field}>
          <Text style={styles.label}>
            Link a known place{' '}
            <Text style={styles.optionalBadge}>(optional)</Text>
          </Text>
          <View style={[styles.placeBtn, selectedPlace && styles.placeBtnActive]}>
            <Pressable
              style={[styles.placeChoose, selectedPlace && styles.placeChooseBesideClear]}
              onPress={() => setPlacePickerOpen(true)}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={linkedPlaceLabel ? `Change linked place, ${linkedPlaceLabel}` : 'Search for a place to link'}
            >
              <MapPin size={14} color={selectedPlace ? '#10B981' : color.mute} />
              <Text style={[styles.placeBtnText, !selectedPlace && styles.placeBtnPlaceholder]} numberOfLines={1}>
                {linkedPlaceLabel ?? 'Search for a place…'}
              </Text>
              {!selectedPlace && <ChevronDown size={14} color={color.mute} />}
            </Pressable>
            {selectedPlace && (
              <Pressable
                style={styles.placeClear}
                disabled={submitting}
                hitSlop={8}
                onPress={() => { setSelectedPlace(null); setCanonicalPlaceId(null); }}
                accessibilityRole="button"
                accessibilityLabel="Clear linked place"
              >
                <X size={14} color={color.mute} />
              </Pressable>
            )}
          </View>
          <Text style={styles.hint}>
            {selectedPlace
              ? 'Linked — contact info, hours, and enriched details will appear on the gem.'
              : "Can't find it? Skip this — you can still publish your gem without a link."}
          </Text>
        </View>

        {/* Place name */}
        <View style={styles.field}>
          <Text style={styles.label}>
            Place name <Text style={styles.required}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, errors.placeName && styles.inputError]}
            value={placeName}
            onChangeText={setPlaceName}
            placeholder="e.g. Warung Nasi Campur Bu Oka" accessibilityLabel="Place name"
            placeholderTextColor={color.mute}
            editable={!submitting}
          />
          {errors.placeName && (
            <Text style={styles.fieldError}>{errors.placeName}</Text>
          )}
          <CreationAssist
            duplicates={gemAssist.duplicates}
            validation={gemAssist.validation}
            onPickExisting={pickExistingGem} quietColor={color.mute}
          />
        </View>

        {/* Category */}
        <View style={styles.field}>
          <Text style={styles.label}>
            Category <Text style={styles.required}>*</Text>
          </Text>
          <View style={styles.chipRow}>
            {CATEGORIES.map(({ value, label }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(category === value) }}
                key={value}
                style={[styles.chip, category === value && styles.chipActive]}
                onPress={() => setCategory(value)}
              >
                <Text style={[styles.chipText, category === value && styles.chipTextActive]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* City / area */}
        <View style={styles.field}>
          <Text style={styles.label}>
            City or area <Text style={styles.required}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, errors.cityArea && styles.inputError]}
            value={cityArea}
            onChangeText={setCityArea}
            placeholder="e.g. Ubud, Bali" accessibilityLabel="City or area"
            placeholderTextColor={color.mute}
            editable={!submitting}
          />
          {errors.cityArea && (
            <Text style={styles.fieldError}>{errors.cityArea}</Text>
          )}
        </View>

        {/* Caption */}
        <View style={styles.field}>
          <Text style={styles.label}>
            Caption <Text style={styles.required}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, styles.multiline, errors.caption && styles.inputError]}
            value={caption}
            onChangeText={setCaption}
            placeholder="Describe what makes this place special…" accessibilityLabel="Caption"
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
            maxLength={2000}
            editable={!submitting}
          />
          {errors.caption && (
            <Text style={styles.fieldError}>{errors.caption}</Text>
          )}
        </View>

        {/* Visibility */}
        <View style={styles.field}>
          <Text style={styles.label}>
            Visibility <Text style={styles.required}>*</Text>
          </Text>
          <View style={styles.chipRow}>
            {VISIBILITIES.map(({ value, label }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(visibility === value) }}
                key={value}
                style={[styles.chip, visibility === value && styles.chipActive]}
                onPress={() => setVisibility(value)}
              >
                <Text
                  style={[styles.chipText, visibility === value && styles.chipTextActive]}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View><Text style={styles.hint}>{VISIBILITIES.find((v) => v.value === visibility)?.hint}</Text>
        </View>

        {/* Depicts confirmation checkbox */}
        <Pressable
          style={[
            styles.checkboxRow,
            errors.confirms && styles.checkboxRowError,
          ]}
          onPress={() => {
            setConfirmedDepicts((v) => !v);
            if (errors.confirms) {
              setErrors((prev) => { const n = { ...prev }; delete n.confirms; return n; });
            }
          }}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: confirmedDepicts }}
        >
          {confirmedDepicts ? (
            <CheckSquare size={20} color="#0C875E" strokeWidth={2} />
          ) : (
            <Square size={20} color={errors.confirms ? color.signal : color.mute} strokeWidth={1.8} />
          )}
          <Text style={[styles.checkboxText, errors.confirms && styles.checkboxTextError]}>
            This media actually depicts the selected place — not a stock photo or unrelated location.
          </Text>
        </Pressable>
        {errors.confirms && (
          <Text style={[styles.fieldError, { marginTop: -8 }]}>{errors.confirms}</Text>
        )}

        {/* ── Optional fields ─────────────────────────────────────────── */}

        <View style={styles.divider} />
        <Text style={styles.optionalSection}>Optional details</Text>

        {/* Best time to visit */}
        <View style={styles.field}>
          <Text style={styles.label}>Best time to visit</Text>
          <TextInput
            style={styles.input}
            value={bestTimeToVisit}
            onChangeText={setBestTimeToVisit}
            placeholder="e.g. Early morning on weekdays" accessibilityLabel="Best time to visit"
            placeholderTextColor={color.mute}
            editable={!submitting}
          />
        </View>

        {/* Price level */}
        <View style={styles.field}>
          <Text style={styles.label}>Price level</Text>
          <View style={styles.chipRow}>
            {PRICE_LEVELS.map(({ value, label }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(priceLevel === value) }}
                key={value}
                style={[styles.chip, priceLevel === value && styles.chipActive]}
                onPress={() => setPriceLevel(priceLevel === value ? null : value)}
              >
                <Text
                  style={[styles.chipText, priceLevel === value && styles.chipTextActive]}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Crowd level */}
        <View style={styles.field}>
          <Text style={styles.label}>Crowd level</Text>
          <View style={styles.chipRow}>
            {CROWD_LEVELS.map(({ value, label }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(crowdLevel === value) }}
                key={value}
                style={[styles.chip, crowdLevel === value && styles.chipActive]}
                onPress={() => setCrowdLevel(crowdLevel === value ? null : value)}
              >
                <Text
                  style={[styles.chipText, crowdLevel === value && styles.chipTextActive]}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Accessibility */}
        <View style={styles.field}>
          <Text style={styles.label}>Accessibility notes</Text>
          <TextInput
            style={styles.input}
            value={accessibility}
            onChangeText={setAccessibility}
            placeholder="e.g. Wheelchair accessible, stairs required…" accessibilityLabel="Accessibility notes"
            placeholderTextColor={color.mute}
            editable={!submitting}
          />
        </View>

        {/* Tips */}
        <View style={styles.field}>
          <Text style={styles.label}>Insider tips</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            value={tips}
            onChangeText={setTips}
            placeholder="Share what you wish you knew before going…" accessibilityLabel="Insider tips"
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            maxLength={1000}
            editable={!submitting}
          />
        </View>

        {/* Add to trip */}
        <View style={styles.field}>
          <Text style={styles.label}>Add to a trip</Text>
          {tripsLoading ? (
            <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: 4 }} />
          ) : tripsError ? (
            <Text style={styles.hint}>{tripsError} You can still post this gem without one.</Text>
          ) : activeTrips.length === 0 ? (
            <Text style={styles.hint}>No active or upcoming trips found.</Text>
          ) : (
            <View style={styles.chipRow}>
              {activeTrips.map((trip) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(selectedTripId === trip.id) }}
                  key={trip.id}
                  style={[styles.chip, selectedTripId === trip.id && styles.chipActive]}
                  onPress={() => setSelectedTripId(selectedTripId === trip.id ? null : trip.id)}
                >
                  <Text
                    style={[styles.chipText, selectedTripId === trip.id && styles.chipTextActive]}
                    numberOfLines={1}
                  >
                    {trip.title}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          <Text style={styles.hint}>
            Attach this gem to one of your active trips — optional.
          </Text>
        </View>

        {/* Global error — prefer the item's own upload error over the fallback set by handleSubmit. */}
        {(() => {
          const failedItem = composer.primaryItem?.uploadState === 'error' ? composer.primaryItem : null;
          const displayedError = failedItem?.uploadError ?? globalError;
          return displayedError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{displayedError}</Text>
              {!submitting && failedItem?.uploadErrorKind !== 'format_unsupported' && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry"
                  onPress={handleSubmit}
                  style={{ alignSelf: 'flex-start', minHeight: 44, minWidth: 44, justifyContent: 'center' }}
                >
                  <Text style={[styles.errorText, { textDecorationLine: 'underline' }]}>Retry</Text>
                </Pressable>
              )}
            </View>
          ) : null;
        })()}
      </FormScrollView>

      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Publish Gem"
          accessibilityState={{ busy: Boolean(submitting) }}
          style={[styles.primaryBtn, submitting && styles.btnDisabled]}
          onPress={handleSubmit}
          disabled={submitting}
        >
          {submitting ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.primaryBtnText}>Publish Gem</Text>
          )}
        </Pressable>
      </View>

      {/* Place picker */}
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Select a place"
        usedFor="gem_place"
        onSelect={handlePlaceSelect}
        onClose={() => setPlacePickerOpen(false)}
      />
    </View>
  );
}

// ── StepHeader ────────────────────────────────────────────────────────────────

interface StepHeaderProps {
  title: string;
  subtitle: string;
  onClose: () => void;
  onBack?: () => void;
}

function StepHeader({ title, subtitle, onClose, onBack }: StepHeaderProps) {
  return (
    <View style={styles.stepHeader}>
      <View style={styles.stepHeaderLeft}>
        {onBack && (
          <Pressable accessibilityRole="button" onPress={onBack} style={styles.backBtn} hitSlop={8}>
            <Text style={styles.backBtnText}>← Back</Text>
          </Pressable>
        )}
        <Text style={styles.stepTitle}>{title}</Text>
        <Text style={styles.stepSubtitle}>{subtitle}</Text>
      </View>
      <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="Close Add a Gem">
        <X size={18} color={color.ink} />
      </Pressable>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  step: {
    flex: 1,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.sm,
  },
  stepHeaderLeft: {
    flex: 1,
    gap: 2,
  },
  stepTitle: {
    ...t.heading,
    color: color.ink,
  },
  stepSubtitle: {
    ...t.small,
    color: color.mute,
  },
  closeBtn: {
    width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  backBtn: {
    marginBottom: 2,
  },
  backBtnText: {
    ...t.small,
    color: '#C43B23', // census-media §31.12: `signal` x 0.77 (4.99:1 on paper; `signal` is 3.14)
    fontWeight: '600',
  },
  stepBody: {
    paddingHorizontal: space.lg,
    paddingVertical: space.lg,
    gap: space.md,
  },
  stepDescription: {
    ...t.body,
    color: color.mute,
    lineHeight: 20,
  },

  // Media picker button (empty state)
  mediaPickerBtn: {
    borderWidth: 1.5,
    borderColor: color.haze,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    paddingVertical: space.xl,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: space.sm,
    backgroundColor: color.paperRaised,
  },
  mediaPickerBtnIcons: {
    flexDirection: 'row' as const,
    gap: space.sm,
  },
  mediaPickerBtnText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600' as const,
  },

  // Media preview
  mediaPreviewWrap: {
    position: 'relative',
  },
  mediaPreview: {
    width: '100%',
    height: 240,
    borderRadius: radius.md,
    backgroundColor: color.haze,
  },
  mediaRemoveBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: avatar.s28, height: avatar.s28,
    borderRadius: avatar.s28 / 2,
    backgroundColor: 'rgba(17,17,15,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  durationBadge: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    backgroundColor: 'rgba(17,17,15,0.65)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.sm,
  },
  durationText: {
    fontFamily: 'Courier',
    fontSize: 11,
    color: '#fff',
    fontWeight: '700',
  },
  hint: {
    ...t.small,
    color: color.mute, // census-media §31.12: `faint` is 2.73:1 on paper
    fontSize: 11,
  },

  // Form fields
  field: {
    gap: 6,
  },
  label: {
    fontFamily: 'Courier',
    fontSize: 10,
    fontWeight: '700',
    color: color.mute,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  required: {
    color: '#C43B23', // census-media §31.12: `signal` x 0.77
  },
  input: {
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 10,
  },
  multiline: {
    minHeight: 80,
    paddingTop: 10,
  },
  inputError: {
    borderColor: color.signal,
  },
  fieldError: {
    ...t.small,
    color: '#C43B23', // census-media §31.12: `signal` x 0.77
    fontWeight: '600',
  },

  // Place picker button
  placeBtn: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    backgroundColor: color.paperRaised,
  },
  // The field's padding lives in its two actions, so all of it stays pressable and nothing in it moves.
  placeChoose: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: space.md, paddingVertical: 12 },
  placeChooseBesideClear: { paddingRight: 0 },
  placeClear: { justifyContent: 'center', paddingLeft: 8, paddingRight: space.md },
  placeBtnActive: {
    borderColor: '#10B981',
  },
  placeBtnText: {
    flex: 1,
    ...t.body,
    color: color.ink,
  },
  placeBtnPlaceholder: {
    color: color.mute, // census-media §31.12: `faint` is 2.88:1 on paperRaised
  },

  // Chips
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    paddingHorizontal: space.sm + 2,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  chipActive: {
    backgroundColor: '#0C875E', // census-media §31.12: #10B981 x 0.73, the lightest same-hue fill under which white text reads 4.5:1
    borderColor: '#0C875E',
  },
  chipText: {
    ...t.small,
    color: color.ink,
    fontWeight: '600',
    fontSize: 12,
  },
  chipTextActive: {
    color: '#fff',
  },

  // Confirmation checkbox
  checkboxRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
  },
  checkboxRowError: {
    borderColor: color.signal,
    backgroundColor: '#FEF2F2',
  },
  checkboxText: {
    ...t.body,
    color: color.ink,
    flex: 1,
    lineHeight: 20,
  },
  checkboxTextError: {
    color: '#C43B23', // census-media §31.12: `signal` x 0.77 (4.80:1 on the error tint)
  },

  // Optional section divider
  divider: {
    height: 1,
    backgroundColor: color.haze,
    marginVertical: space.sm,
  },
  optionalSection: {
    ...t.small,
    color: color.mute,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  optionalBadge: {
    ...t.small,
    color: color.mute, // census-media §31.12: `faint` is 2.73:1 on paper
    fontWeight: '400',
    textTransform: 'none',
    letterSpacing: 0,
  },

  // Error box
  errorBox: {
    backgroundColor: '#FEF2F2',
    borderRadius: radius.md,
    padding: space.md,
  },
  errorText: {
    ...t.small,
    color: '#C43B23', // census-media §31.12: `signal` x 0.77 (4.80:1 on the error tint)
    fontWeight: '600',
  },

  // Footer
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  primaryBtn: {
    backgroundColor: '#0C875E', // census-media §31.12: #10B981 x 0.73 (white on it, 4.52:1)
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnDisabled: {
    opacity: 0.4,
  },
  primaryBtnText: {
    ...t.bodyStrong,
    color: '#fff',
  },

  // Centered state (processing / done / disabled)
  centeredState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
    gap: space.md,
  },
  centeredTitle: {
    ...t.heading,
    color: color.ink,
    textAlign: 'center',
  },
  centeredBody: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
    lineHeight: 22,
  },
  closeTextBtn: {
    marginTop: space.sm,
    paddingVertical: 10,
    paddingHorizontal: space.lg,
  },
  closeTextBtnLabel: {
    ...t.bodyStrong,
    color: '#C43B23', // census-media §31.12: `signal` x 0.77
  },
});
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts'; // 2026-10-24 video playback: the one playback rule
