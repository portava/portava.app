/**
 * Gem submission screen
 * Route: /gems/submit
 *
 * Multi-step wizard: Photo → Location → Details → Privacy → Review & Submit.
 * The photo comes first: it is what a traveler has in hand, and it stays optional.
 */
import React, { useState, useCallback, useRef } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, StyleSheet, Text, View, type TextInput } from 'react-native';
import {
  Bookmark, Bus, Camera, CircleAlert, Compass, Globe, Heart, KeyRound, Landmark, LayoutGrid, Leaf, Lock, Moon, Mountain, Navigation, Search, Store, Users, Utensils, Wine, X,
  type LucideIcon,
} from 'lucide-react-native';
import { useRouter } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { submitGem, type GemCategory, type GemSensitivity } from '../../src/services/hiddenGems';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { Field, FormPage, GoOn, PickChip, PickRow, Picks } from '../../src/components/place/FormPage.tsx'; import { TicketCard } from '../../src/components/place/PhotoPage.tsx';
import { SettingsSwitch } from '../../src/components/settings/SettingsUI.tsx'; import { FieldInput } from '../../src/components/ui/formKit.tsx'; import { TicketShape } from '../../src/components/ui/Ticket.tsx'; import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx'; import { PhotoShade } from '../../src/components/events/PhotoShade.tsx';
import { GpsLocationCapture } from '../../src/components/location/GpsLocationCapture';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { resolvePickedPlace } from '../../src/lib/location/applyPickedPlace';
import type { Place } from '../../src/lib/location/placeTypes';
import { canNext as wizardCanNext, buildSubmitPayload } from '../../src/lib/gems/submitMachine'; import type { GemSubmissionKeys } from '../../src/lib/gems/submissionKey';
import { GemLocationPreview } from '../../src/components/gems/GemLocationPreview';
import { uploadMedia } from '../../src/services/media';
import { brand, corner, voice } from '../../src/theme/brand.ts'; import { avatar } from '../../src/theme/tokens';
import { codeWords } from '../../src/lib/codeWords.ts';
import { gemLayoverWords, gemPriceWords, gemSharingWords } from '../../src/lib/gemWords.ts';
// Global Input Intelligence — Phase 5 (Creation). Inline, NON-BLOCKING duplicate
// detection (§20/§55) + §23 validation on the gem name. Degrades to nothing when
// the (parallel-PR) endpoint is absent; never blocks or changes submit.
import { useCreationAssistance } from '../../src/hooks/useCreationAssistance.ts';
import {
  CreationAssist,
  CREATION_FIELD_IDS,
  type DuplicateCandidate,
} from '../../src/platform/input-assistance';
// Lead ruling PR-D2-9: the Gem location picker and the neighbourhood field are
// the registered `hidden_gem_location` / `neighborhood_picker` fields (G136, G66).
import { GEO_FIELD_IDS } from '../../src/platform/input-assistance/geographic/geoFields.ts';
import { SmartInput } from '../../src/platform/input-assistance/components/SmartInput.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';
import type { ApproximateAreaPick } from '../../src/platform/input-assistance/geographic/geoSuggestions.ts';
import type { InputSuggestion } from '../../src/platform/input-assistance/types/inputSuggestion.ts';

/**
 * G136 — "Use approximate area": the Gem is placed by its city, never a point.
 * Fills city and country from the area and chooses the Approximate privacy
 * level (exact location hidden). No coordinate is taken from the area.
 */
export function applyApproximateArea(
  area: ApproximateAreaPick,
  update: (k: 'city' | 'country' | 'sensitivityLevel', v: string) => void,
): void {
  update('city', area.city);
  if (area.country) update('country', area.country);
  update('sensitivityLevel', 'approximate');
}

/**
 * G66 — a neighbourhood pick fills the Neighbourhood field, and the City field
 * only when it is still empty (typed text is never overwritten). A city row in
 * this field fills an empty City and leaves the Neighbourhood as typed.
 */
export function applyNeighbourhoodPick(
  s: InputSuggestion,
  currentCity: string,
  update: (k: 'city' | 'neighborhood', v: string) => void,
): void {
  const v = (s.structuredValue ?? null) as { city?: unknown } | null;
  const city = v && typeof v.city === 'string' && v.city.trim() ? v.city.trim() : null;
  if (s.entityType === 'neighborhood') update('neighborhood', s.label);
  if (city && !currentCity.trim()) update('city', city);
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface FormState {
  name: string;
  category: GemCategory | '';
  city: string;
  country: string;
  neighborhood: string;
  description: string;
  gpsLat: number | undefined;
  gpsLng: number | undefined;
  gpsLabel: string | undefined;
  vibeTags: string;
  priceRange: string;
  safetyNotes: string;
  bestTimeToGo: string;
  layoverSafe: boolean;
  minimumLayoverMinutes: string;
  sensitivityLevel: GemSensitivity;
  imageUrl: string | undefined;
}

const INITIAL: FormState = {
  name: '',
  category: '',
  city: '',
  country: '',
  neighborhood: '',
  description: '',
  gpsLat: undefined,
  gpsLng: undefined,
  gpsLabel: undefined,
  vibeTags: '',
  priceRange: '',
  safetyNotes: '',
  bestTimeToGo: '',
  layoverSafe: false,
  minimumLayoverMinutes: '',
  sensitivityLevel: 'public',
  imageUrl: undefined,
};

const CATEGORIES: Array<{ key: GemCategory; label: string; icon: LucideIcon }> = [
  { key: 'food',         label: 'Food',        icon: Utensils },
  { key: 'drink',        label: 'Drink',       icon: Wine },
  { key: 'nature',       label: 'Nature',      icon: Leaf },
  { key: 'culture',      label: 'Culture',     icon: Landmark },
  { key: 'adventure',    label: 'Adventure',   icon: Compass },
  { key: 'nightlife',    label: 'Nightlife',   icon: Moon },
  { key: 'wellness',     label: 'Wellness',    icon: Heart },
  { key: 'local_secret', label: 'Local Secret',icon: KeyRound },
  { key: 'market',       label: 'Market',      icon: Store },
  { key: 'viewpoint',    label: 'Viewpoint',   icon: Mountain },
  { key: 'transport',    label: 'Transport',   icon: Bus },
  { key: 'other',        label: 'Other',       icon: LayoutGrid },
];

const SENSITIVITY_OPTIONS: Array<{ key: GemSensitivity; label: string; desc: string; icon: LucideIcon }> = [
  { key: 'public',               label: 'Public',              desc: 'Exact location visible to everyone',          icon: Globe },
  { key: 'approximate',          label: 'Approximate',         desc: 'Neighborhood area only, exact hidden',      icon: Navigation },
  { key: 'reveal_after_save',    label: 'Save to Reveal',      desc: 'Location revealed only after someone saves',  icon: Bookmark },
  { key: 'reveal_after_acceptance', label: 'Trip Members Only', desc: 'Exact location only in trips where you add it to the plan yourself', icon: Users },
  { key: 'protected',            label: 'Protected',           desc: 'Location never shared, name and city only',   icon: Lock },
];

const PRICE_OPTIONS = ['free', '$', '$$', '$$$', '$$$$'];

const STEPS = ['Photo', 'Location', 'Details', 'Privacy', 'Review'] as const;
/** The number of each step in submitMachine, whose rules (a city, a name and a category) count from Location. */
const RULES = [2, 0, 1, 3, 4];
/** What a step gets from the page around it: where Back leads and the button that goes on. */
type Frame = Pick<React.ComponentProps<typeof FormPage>, 'at' | 'of' | 'onBack' | 'backLabel' | 'backTestID' | 'foot'>;

// ── Step components ────────────────────────────────────────────────────────────

function LocationStep({ form, update, frame }: { form: FormState; update: (k: keyof FormState, v: any) => void; frame: Frame }) {
  const [placePickerOpen, setPlacePickerOpen] = useState(false); const [mapRequest, setMapRequest] = useState(0); const [addNewAsked, setAddNewAsked] = useState(false); const cityRef = useRef<TextInput>(null); // §14 G90

  const handleCapture = useCallback((place: Place | null) => {
    update('gpsLat', place?.lat ?? undefined);
    update('gpsLng', place?.lng ?? undefined);
    update('gpsLabel', place?.displayName ?? undefined);
  }, [update]);

  /**
   * Picking a canonical place fills city / country / neighbourhood.
   *
   * All three were free text with no autocomplete, persisted verbatim by
   * buildSubmitPayload, so the same town arrived at the server under as many
   * spellings as people typed. City is a REQUIRED field here, which makes it
   * the one most worth resolving.
   *
   * Preferred, not required: a gem in a village no global index carries must
   * still be submittable, so typed text is never rejected — and never
   * overwritten behind the user's back either. That second half is the defect
   * EventComposerSheet.tsx:604 and app/events/create/index.tsx:927 both carry a
   * "QA round 2, bug 6" comment about; resolvePickedPlace draws the line once
   * for every composer.
   *
   * Coordinates ride along when the place has them — submitGem already accepts
   * latitude/longitude, and a resolved place is a better source for them than
   * a typed city name the server would have to geocode.
   */
  const handlePlacePicked = useCallback((place: Place) => {
    setPlacePickerOpen(false);
    const { fill, conflict, coords, hasConflict } = resolvePickedPlace(place, {
      city: form.city, country: form.country, neighborhood: form.neighborhood,
    });
    if (fill.city) update('city', fill.city);
    if (fill.country) update('country', fill.country);
    if (fill.neighborhood) update('neighborhood', fill.neighborhood);
    if (coords && form.gpsLat == null && form.gpsLng == null) {
      update('gpsLat', coords.lat);
      update('gpsLng', coords.lng);
      update('gpsLabel', place.displayName);
    }
    if (!hasConflict) return;
    Alert.alert(
      'Replace what you typed?',
      `${place.displayName} is linked. Replace the location details you entered with its own?`,
      [
        { text: 'Keep mine', style: 'cancel' },
        {
          text: 'Use this place',
          onPress: () => {
            if (conflict.city) update('city', conflict.city);
            if (conflict.country) update('country', conflict.country);
            if (conflict.neighborhood) update('neighborhood', conflict.neighborhood);
          },
        },
      ],
    );
  }, [form.city, form.country, form.neighborhood, form.gpsLat, form.gpsLng, update]);

  return (
    <FormPage title="Where is this gem?" intro="Tell us where the gem is located" {...frame}>
      <View style={s.search}>
        <TicketCard icon={Search} title="Search for a place" note="City, area or venue" accessibilityLabel="Search for a place" testID="gem-pick-place" onPress={() => setPlacePickerOpen(true)} />
      </View>

      <Field label="City">
        <FieldInput ref={cityRef}
          value={form.city}
          onChangeText={(v) => update('city', v)}
          placeholder="e.g. Tokyo" accessibilityLabel="City"
        />
      </Field>

      <Field label="Country" note="optional">
        <FieldInput
          value={form.country}
          onChangeText={(v) => update('country', v)}
          placeholder="e.g. Japan" accessibilityLabel="Country"
        />
      </Field>

      <Field label="Neighborhood" note="optional">
        <SmartInput
          fieldId={GEO_FIELD_IDS.neighborhoodPicker}
          context="neighborhood_picker"
          value={form.neighborhood}
          onChangeText={(v) => update('neighborhood', v)}
          onSelectSuggestion={(sg: InputSuggestion) => {
            applyNeighbourhoodPick(sg, form.city, update);
            return false;
          }}
          placeholder="e.g. Shimokitazawa"
          placeholderTextColor={brand.secondary}
          label="Neighborhood"
          testID="gem-neighborhood-input"
        />
      </Field>

      <Field label="GPS location" note="optional" hint="Helps with GPS verification.">
        <GpsLocationCapture
          onLight onCapture={handleCapture} openMapRequest={mapRequest}
          initialLabel={form.gpsLabel}
        />
      </Field>
      {/* Mounted only while open: the picker reads safe-area insets and starts
          its own location work on mount, and neither is worth paying for while
          it is invisible. It also keeps this modal renderable without a
          SafeAreaProvider, which is how its existing tests render it. */}
      {placePickerOpen && (
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Where is this gem?"
        placeholder="City, area or venue…"
        allowGPS
        usedFor="gem_location"
        assistContext="hidden_gem_location"
        assistFieldId={GEO_FIELD_IDS.gemLocation}
        onApproximateArea={(area) => applyApproximateArea(area, update)} onDropPin={Platform.OS === 'web' ? undefined : () => setMapRequest((n) => n + 1)} onAddNew={() => { setAddNewAsked(true); cityRef.current?.focus(); }}
        onSelect={handlePlacePicked}
        onClose={() => setPlacePickerOpen(false)}
      />
      )}{addNewAsked && !form.city.trim() ? <Text style={s.hint} testID="gem-add-new-hint">Not listed yet? Type its City above (and Country), or pin it on the map.</Text> : null}
    </FormPage>
  );
}

function DetailsStep({ form, update, frame }: { form: FormState; update: (k: keyof FormState, v: any) => void; frame: Frame }) {
  const router = useRouter();

  // §20/§55 — as the gem is named, surface likely-existing Gems/Places so the
  // user can confirm the intended entity instead of minting a duplicate, plus any
  // §23 validation. NON-BLOCKING: advisory + dismissible; submit is unchanged.
  const assist = useCreationAssistance({
    context: 'hidden_gem_name',
    fieldId: CREATION_FIELD_IDS.gemName,
    text: form.name,
    sessionContext: { surface: 'gem_create' },
    // §23 G149 — the city and country the location step filled, for the server's city-country check.
    draft: { city: form.city, country: form.country },
  });

  const handlePickExisting = useCallback(
    (c: DuplicateCandidate) => {
      // §55 "user confirms intended entity": route to the existing record so they
      // can verify it. The half-filled form is theirs to return to — never blocks.
      if (c.route) router.push(c.route as any);
    },
    [router],
  );

  return (
    <FormPage title="What makes it special?" intro="The more detail, the more helpful it is for others" {...frame}>
      <Field label="Name">
        <FieldInput
          value={form.name}
          onChangeText={(v) => update('name', v)}
          placeholder="What locals call it" accessibilityLabel="Name"
          maxLength={200}
        />
        <CreationAssist
          duplicates={assist.duplicates}
          validation={assist.validation}
          onPickExisting={handlePickExisting}
        />
      </Field>

      <Field label="Category">
        <Picks>
          {CATEGORIES.map((c) => <PickChip key={c.key} icon={c.icon} label={c.label} accessibilityLabel={c.label} on={form.category === c.key} onPress={() => update('category', c.key)} />)}
        </Picks>
      </Field>

      <Field label="Description" note="optional">
        <FieldInput
          value={form.description}
          onChangeText={(v) => update('description', v)}
          placeholder="What makes this place special?" accessibilityLabel="Description"
          multiline
          maxLength={2000}
        />
      </Field>

      <Field label="Best time to go" note="optional">
        <FieldInput
          value={form.bestTimeToGo}
          onChangeText={(v) => update('bestTimeToGo', v)}
          placeholder="e.g. Sunday mornings, sunset" accessibilityLabel="Best Time to Go"
          maxLength={300}
        />
      </Field>

      <Field label="Safety notes" note="optional">
        <FieldInput
          value={form.safetyNotes}
          onChangeText={(v) => update('safetyNotes', v)}
          placeholder="Any safety tips, warnings, or local advice?" accessibilityLabel="Safety Notes"
          multiline
          maxLength={1000}
        />
      </Field>

      <Field label="Vibe tags" note="optional" hint="Separate them with commas.">
        <FieldInput
          value={form.vibeTags}
          onChangeText={(v) => update('vibeTags', v)}
          placeholder="e.g. chill, hidden, locals-only" accessibilityLabel="Vibe Tags (comma-separated)"
        />
      </Field>

      <Field label="Price range" note="optional">
        <Picks>
          {PRICE_OPTIONS.map((p) => <PickChip key={p} label={gemPriceWords(p)} on={form.priceRange === p} onPress={() => update('priceRange', form.priceRange === p ? '' : p)} />)}
        </Picks>
      </Field>

      <View style={s.layover}>
        <View style={s.layoverRow}>
          <Text style={s.layoverText}>Good for airport layovers</Text>
          <SettingsSwitch
            accessibilityLabel="Good for airport layovers"
            value={form.layoverSafe}
            onValueChange={(v) => update('layoverSafe', v)}
          />
        </View>
        {form.layoverSafe ? (
          <FieldInput
            value={form.minimumLayoverMinutes}
            onChangeText={(v) => update('minimumLayoverMinutes', v)}
            placeholder="Min layover time (minutes)" accessibilityLabel="Min layover time (minutes)"
            keyboardType="numeric"
          />
        ) : null}
      </View>
    </FormPage>
  );
}

function PhotoStep({
  form,
  update,
  uploadRun,
  frame,
}: {
  form: FormState;
  frame: Frame;
  update: (k: keyof FormState, v: any) => void;
  /** Which upload still counts. Owned by the screen, so it outlives this step. */
  uploadRun: { current: number };
}) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const { pickMedia } = useMediaPicker();

  const pickAndUpload = useCallback(async () => {
    setUploadError(null);
    const assets = await pickMedia({ title: 'Add gem photo', mediaTypes: ['images'], quality: 0.85 });
    if (!assets || !assets[0]) return;

    const asset = assets[0];
    const run = ++uploadRun.current;

    setUploading(true);
    try {
      const uploaded = await uploadMedia({
        uri: asset.uri,
        mimeType: asset.mimeType ?? 'image/jpeg',
        fileName: asset.fileName ?? undefined,
        fileSize: asset.fileSize ?? undefined,
        width: asset.width ?? undefined,
        height: asset.height ?? undefined,
        type: 'image',
      });

      if (run !== uploadRun.current) return; // removed or replaced while it was pending
      if (!uploaded.ok || !uploaded.url) {
        setUploadError(errorCopy(uploaded.message, 'Upload failed. Please try again.'));
      } else {
        update('imageUrl', uploaded.url);
      }
    } catch (e: any) {
      if (run === uploadRun.current) setUploadError(errorCopy(e, 'Upload failed. Please try again.'));
    } finally {
      if (run === uploadRun.current) setUploading(false);
    }
  }, [update, uploadRun]);

  const removePhoto = useCallback(() => {
    uploadRun.current += 1; // a replacement still uploading must not bring a photo back
    setUploading(false);
    update('imageUrl', undefined);
    setUploadError(null);
  }, [update, uploadRun]);

  return (
    <FormPage title="Add a photo" intro="A representative photo helps others recognise this gem. Optional, you can skip this step." {...frame}>
      {form.imageUrl ? (
        <View style={s.photo}>
          <Image source={{ uri: form.imageUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          <Pressable hitSlop={6} style={({ pressed }) => [s.remove, pressed && s.pressed]} onPress={removePhoto} accessibilityRole="button" accessibilityLabel="Remove photo">
            <X size={21} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose a photo, JPEG or PNG, up to 10 MB"
          accessibilityState={{ busy: uploading, disabled: uploading }}
          style={({ pressed }) => [s.photo, s.drop, pressed && s.pressed]}
          onPress={pickAndUpload}
          disabled={uploading}
        >
          <View style={s.mark}>
            <View style={StyleSheet.absoluteFill}><TicketShape width={112} height={78} tilted /></View>
            <View>{uploading ? <ActivityIndicator color={brand.ink} /> : <Camera size={38} strokeWidth={2.1} color={brand.ink} />}</View>
          </View>
          <Text style={s.dropTitle}>{uploading ? 'Adding your photo' : 'Choose a photo'}</Text>
          <Text style={s.dropNote}>JPEG or PNG, up to 10 MB</Text>
        </Pressable>
      )}

      {uploadError ? (
        <View style={s.wrong}>
          <CircleAlert size={20} strokeWidth={2.2} color={brand.strong} />
          <Text accessibilityRole="alert" style={s.wrongText}>{uploadError}</Text>
        </View>
      ) : null}

      {form.imageUrl ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Replace photo" accessibilityState={{ busy: uploading, disabled: uploading }} style={({ pressed }) => [s.replace, pressed && s.pressed]} onPress={pickAndUpload} disabled={uploading}>
          {uploading ? <ActivityIndicator size="small" color={brand.ink} /> : null}
          <Text style={s.replaceText}>Replace photo</Text>
        </Pressable>
      ) : null}
    </FormPage>
  );
}

function PrivacyStep({ form, update, frame }: { form: FormState; update: (k: keyof FormState, v: any) => void; frame: Frame }) {
  return (
    <FormPage title="Who can see the location?" intro="You can control exactly how much location detail is shared with others" {...frame}>
      <View style={s.options}>
        {SENSITIVITY_OPTIONS.map((opt) => (
          <PickRow key={opt.key} icon={opt.icon} label={opt.label} note={opt.desc} accessibilityLabel={`${opt.label}. ${opt.desc}`} on={form.sensitivityLevel === opt.key} onPress={() => update('sensitivityLevel', opt.key)} />
        ))}
      </View>
    </FormPage>
  );
}

/** The gem as others will meet it: its photograph with the name on it, and what was said about it. */
function ReviewStep({ form, frame }: { form: FormState; frame: Frame }) {
  const hasCoords = form.gpsLat != null && form.gpsLng != null, words = form.name.trim().split(/\s+/), last = words.pop() ?? '';
  const where = [form.neighborhood, form.city, form.country].filter(Boolean).join(', ');
  return (
    <FormPage title="Review your gem" intro="Double-check everything before submitting" {...frame}>
      <View style={[s.preview, !form.imageUrl && s.previewBare]}>
        {form.imageUrl ? <><Image source={{ uri: form.imageUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" /><PhotoShade shade="foot" /></> : null}
        <Text style={[s.previewSmall, !form.imageUrl && { color: brand.accent }]}>{codeWords(form.category)}</Text>
        <TiltHeading lead={words.join(' ') || undefined} accent={last} label={form.name} size={34} color={brand.paper} />
        <Text style={s.previewSmall}>{where}</Text>
      </View>

      {hasCoords ? (
        <Field label="Pinned location" hint={form.gpsLabel}>
          <GemLocationPreview lat={form.gpsLat as number} lng={form.gpsLng as number} />
        </Field>
      ) : null}

      <View style={s.rows}>
        {!hasCoords && form.gpsLabel ? <ReviewRow label="Location detected" value={form.gpsLabel} /> : null}
        <ReviewRow label="Description"  value={form.description} />
        <ReviewRow label="Best time"    value={form.bestTimeToGo} />
        <ReviewRow label="Safety notes" value={form.safetyNotes} />
        {form.priceRange     ? <ReviewRow label="Price range"  value={gemPriceWords(form.priceRange)} /> : null}
        <ReviewRow label="Vibe tags"    value={form.vibeTags} />
        {form.layoverSafe    ? <ReviewRow label="Layover safe" value={Number(form.minimumLayoverMinutes) > 0 ? `Yes, from ${gemLayoverWords(Number(form.minimumLayoverMinutes))}` : 'Yes'} /> : null}
        <ReviewRow label="Privacy"      value={gemSharingWords(form.sensitivityLevel)} />
      </View>

      <Text style={s.hint}>Your gem will be submitted for review. Once approved it'll appear for the community.</Text>
    </FormPage>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue} numberOfLines={3}>{value}</Text>
    </View>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────

export default function SubmitGemScreen() {
  const router = useRouter();
  const [step, setStep]       = useState(0);
  const [form, setForm]       = useState<FormState>(INITIAL);
  const [submitting, setSub]  = useState(false);
  const photoUploadRun = useRef(0); const submissionKeys = useRef<GemSubmissionKeys>(new Map()); // a retry of the same gem keeps its key

  const update = useCallback((key: keyof FormState, value: any) => {
    setForm((f) => ({ ...f, [key]: value }));
  }, []);

  const canNext = useCallback(() => wizardCanNext(RULES[step], form), [step, form]);

  const handleNext = useCallback(() => {
    if (step < STEPS.length - 1) { setStep((s) => s + 1); return; }
    // Submit
    void (async () => {
      const payload = buildSubmitPayload(form);
      if (!payload) {
        Alert.alert('Required', 'Name, category, and city are required.'); return;
      }
      setSub(true);
      try {
        await submitGem(payload, submissionKeys.current);

        Alert.alert(
          'Gem Submitted!',
          'Thanks for sharing! Your gem will appear once it is reviewed by the community.',
          [{ text: 'Back to Gems', onPress: () => router.dismissTo('/gems') }],
        );
      } catch (e: any) {
        Alert.alert('There was a problem', errorCopy(e, 'Failed to submit gem. Please try again.', UNCONFIRMED_CHANGE));
      } finally {
        setSub(false);
      }
    })();
  }, [step, form, router]);

  const last = step === STEPS.length - 1;
  const frame: Frame = {
    at: step + 1, of: STEPS.length,
    onBack: () => (step > 0 ? setStep((n) => n - 1) : returnToPreviousScreen('/(tabs)/discovery')), backLabel: step > 0 ? `Back to ${STEPS[step - 1]}` : 'Go back', backTestID: 'gem-wizard-back',
    foot: <GoOn label={last ? 'Submit Gem' : 'Next'} onPress={handleNext} busy={submitting} disabled={!canNext() || submitting} />,
  };

  switch (STEPS[step]) {
    case 'Location': return <LocationStep form={form} update={update} frame={frame} />;
    case 'Details': return <DetailsStep form={form} update={update} frame={frame} />;
    case 'Privacy': return <PrivacyStep form={form} update={update} frame={frame} />;
    case 'Review': return <ReviewStep form={form} frame={frame} />;
    default: return <PhotoStep form={form} update={update} uploadRun={photoUploadRun} frame={frame} />;
  }
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  search: { marginTop: 22 },
  hint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 16 },
  layover: { marginTop: 24, gap: 10 },
  layoverRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48 },
  layoverText: { flex: 1, ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink },
  photo: { marginTop: 22, width: '100%', aspectRatio: 0.92, maxHeight: 400, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  drop: { alignItems: 'flex-start', justifyContent: 'flex-end', padding: 26 },
  mark: { width: 112, height: 78, alignItems: 'center', justifyContent: 'center', marginBottom: 'auto' },
  dropTitle: { ...voice.section, color: brand.ink },
  dropNote: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, marginTop: 4 },
  remove: { position: 'absolute', top: 14, right: 14, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  replace: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 50, borderRadius: 25, paddingHorizontal: 22, marginTop: 14, backgroundColor: brand.soft },
  replaceText: { ...voice.button, color: brand.ink },
  wrong: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginTop: 14 },
  wrongText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.strong },
  options: { gap: 10, marginTop: 22 },
  preview: { marginTop: 22, minHeight: 320, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', padding: 22, gap: 6, backgroundColor: brand.ink },
  previewBare: { minHeight: 200 },
  previewSmall: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  rows: { marginTop: 24, gap: 16 },
  row: { gap: 2 },
  rowLabel: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  rowValue: { fontSize: 18, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
});
