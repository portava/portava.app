import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Star } from 'lucide-react-native';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView'; import { AppHeader } from '../../../src/components/ui/AppHeader.tsx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Redirect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import {
  createReview,
  createEventReview,
  updateReview,
  getMyReview,
  REVIEW_TAGS,
  type ReviewEntityType,
} from '../../../src/services/reviews';
import {
  loadReviewDraft,
  saveReviewDraft,
  clearReviewDraft,
  isNetworkError,
} from '../../../src/services/reviewDraftStorage';
import { useSession } from '../../../src/context/SessionContext';
import { useNavBarScrollHandler } from '../../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../../src/hooks/useNavBarCollapse';
import { useMediaComposer } from '../../../src/hooks/useMediaComposer';
import { MediaPickerButton } from '../../../src/components/ui/MediaPickerButton';
import { MediaAttachmentTray } from '../../../src/components/ui/MediaAttachmentTray';
import { FieldInput, SwitchMark, choice, field, sheet } from '../../../src/components/ui/formKit';
import { maxTextScale, space } from '../../../src/theme/tokens';
import { brand, displayText, voice } from '../../../src/theme/brand'; import { errorCopy } from '../../../src/lib/errorCopy'; import { webState } from '../../../src/lib/spokenOnWeb';

// ── Star rating ───────────────────────────────────────────────────────────────

const STAR_NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];

// Required: each value is its own radio (named, checked or not). Choosing the
// checked value again keeps it — a required rating has no clear. The group is
// not one accessibility element, so every star stays separately reachable.
function StarRating({
  value,
  onChange,
  disabled = false,
}: {
  value: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <View style={s.stars} accessibilityRole="radiogroup" accessibilityLabel="Overall rating, required">
      {[1, 2, 3, 4, 5].map((star) => (
        <Pressable
          key={star}
          onPress={() => onChange(star)}
          disabled={disabled}
          style={({ pressed }) => [s.starBtn, pressed && s.starPressed]}
          accessibilityRole="radio"
          accessibilityLabel={STAR_NAMES[star - 1]}
          accessibilityState={{ checked: star === value, disabled }} {...webState({ checked: star === value }, 'radio')}
        >
          <Star size={46} strokeWidth={2} color={star <= value ? brand.orange : brand.secondary} fill={star <= value ? brand.orange : 'transparent'} />
        </Pressable>
      ))}
    </View>
  );
}

// ── Tag chip ──────────────────────────────────────────────────────────────────

function TagChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(selected) }} {...webState({ selected: Boolean(selected) })}
      style={({ pressed }) => [choice.chip, selected && choice.on, pressed && choice.pressed]}
      onPress={onPress}
    >
      <Text style={[choice.text, selected && choice.textOn]}>{label}</Text>
    </Pressable>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function ReviewComposerScreen() {
  const { entityType, entityId, entityName } = useLocalSearchParams<{
    entityType: string;
    entityId: string;
    entityName?: string;
  }>();
  const { isAuthed } = useSession();

  const [rating, setRating]           = useState(0);
  const [body, setBody]               = useState('');
  const [tags, setTags]               = useState<string[]>([]);
  const [anonymous, setAnonymous]     = useState(false);
  const [saving, setSaving]           = useState(false);
  const [loading, setLoading]         = useState(false);
  const [hasDraft, setHasDraft]       = useState(false);

  // Photo attachments — only for non-event entity types (events have no photos column)
  const mediaComposer = useMediaComposer('review');
  /** The photos the review has now. Null: not known, or a new review. */
  const [savedPhotos, setSavedPhotos] = useState<string[] | null>(null);

  const navBarScrollHandler = useNavBarScrollHandler();

  // Edit-mode state
  const [existingReviewId, setExistingReviewId] = useState<string | null>(null);
  const isEditing = existingReviewId !== null;

  // On mount for non-event types: check if the user already reviewed this
  // entity (edit mode) and, if not, load any saved offline draft.
  useEffect(() => {
    if (!isAuthed || !entityId || entityType === 'event') return;
    const validType = ['trip', 'place'].includes(entityType ?? '');
    if (!validType) return;

    setLoading(true);
    getMyReview(entityType as ReviewEntityType, entityId)
      .then((result) => {
        if (result.exists && result.reviewId) {
          setExistingReviewId(result.reviewId);
          if (result.photos) { setSavedPhotos(result.photos); mediaComposer.preSeedFromUrls(result.photos); }
          // Even in edit mode, check for a draft saved after an offline
          // updateReview failure — the draft represents unsaved edits and
          // takes precedence over the server's last-saved values.
          return loadReviewDraft(AsyncStorage, entityType!, entityId).then((draft) => {
            if (draft) {
              setRating(draft.rating);
              setBody(draft.body);
              setTags(draft.tags);
              setAnonymous(draft.anonymous);
              setHasDraft(true);
            } else {
              // No draft — restore from the server's existing review.
              if (result.rating)                    setRating(result.rating);
              if (result.body)                      setBody(result.body);
              if (result.tags)                      setTags(result.tags);
              if (result.anonymous !== undefined)   setAnonymous(result.anonymous);
            }
          });
        } else {
          // Not editing an existing review — restore a saved offline draft if one exists.
          return loadReviewDraft(AsyncStorage, entityType!, entityId).then((draft) => {
            if (!draft) return;
            setRating(draft.rating);
            setBody(draft.body);
            setTags(draft.tags);
            setAnonymous(draft.anonymous);
            setHasDraft(true);
          });
        }
      })
      .catch(() => {
        // getMyReview failed (e.g. offline) — still try to restore a saved draft
        // so the user can retry from where they left off.
        return loadReviewDraft(AsyncStorage, entityType!, entityId!).then((draft) => {
          if (!draft) return;
          setRating(draft.rating);
          setBody(draft.body);
          setTags(draft.tags);
          setAnonymous(draft.anonymous);
          setHasDraft(true);
        });
      })
      .finally(() => setLoading(false));
  }, [isAuthed, entityType, entityId]);

  // On mount for events: restore any saved offline draft.
  useEffect(() => {
    if (!entityId || entityType !== 'event') return;
    loadReviewDraft(AsyncStorage, entityType, entityId).then((draft) => {
      if (!draft) return;
      setRating(draft.rating);
      setBody(draft.body);
      setTags(draft.tags);
      setAnonymous(draft.anonymous);
      setHasDraft(true);
    });
  }, [entityType, entityId]);

  const toggleTag = (value: string) => {
    setTags((prev) =>
      prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value],
    );
  };

  const submit = async () => {
    if (rating === 0) {
      Alert.alert('Rating required', 'Please select a star rating before submitting.');
      return;
    }

    const validType = ['event', 'trip', 'place'].includes(entityType ?? '');
    if (!validType || !entityId) {
      Alert.alert('There was a problem', 'Invalid review target. Please go back and try again.');
      return;
    }

    setSaving(true);
    try {
      // Upload any pending photos before submitting (non-event only).
      // Only sent when they differ from what the review has, so an edit that
      // touches only rating/body/tags never changes its photos.
      //
      // uploadAll() only processes `idle` items — it skips `done` and `error` ones.
      // We snapshot items BEFORE the upload to:
      //   1. Block immediately if any item is already in `error` (won't be retried)
      //   2. Send already-done URLs (stable, won't change) and the new ones from
      //      the result map (avoids stale React state), in the order of the tray
      let photosPayload: string[] | undefined;
      if (entityType !== 'event' && mediaComposer.items.length > 0) {
        const itemsBefore = mediaComposer.items;

        // Block if any item is already errored — uploadAll() won't retry them.
        const preExistingErrors = itemsBefore.filter((i) => i.uploadState === 'error');
        if (preExistingErrors.length > 0) {
          const n = preExistingErrors.length;
          Alert.alert(
            'Photo upload failed',
            `${n} photo${n > 1 ? 's' : ''} could not be uploaded. Remove ${n > 1 ? 'them' : 'it'} or retry before submitting.`,
          );
          setSaving(false);
          return;
        }

        // Upload idle items; result map is keyed by item id.
        const uploadResults = await mediaComposer.uploadAll();

        // Gate on failures in newly uploaded items.
        const failCount = [...uploadResults.values()].filter(
          (r) => r === null || !r.ok,
        ).length;
        if (failCount > 0) {
          Alert.alert(
            'Photo upload failed',
            `${failCount} photo${failCount > 1 ? 's' : ''} could not be uploaded. Remove ${failCount > 1 ? 'them' : 'it'} or retry before submitting.`,
          );
          setSaving(false);
          return;
        }

        photosPayload = itemsBefore
          .map((i) => uploadResults.get(i.id)?.url ?? i.uploadedUrl)
          .filter((url): url is string => !!url);
      } else if (savedPhotos) {
        photosPayload = []; // every photo it had was taken out
      }
      if (savedPhotos && JSON.stringify(photosPayload) === JSON.stringify(savedPhotos)) photosPayload = undefined;

      if (isEditing && existingReviewId) {
        await updateReview(existingReviewId, {
          rating,
          body:      body.trim() || null,
          tags,
          anonymous,
          ...(photosPayload !== undefined ? { photos: photosPayload } : {}),
        });
        clearReviewDraft(AsyncStorage, entityType!, entityId);
        Alert.alert('Review updated', 'Your review has been updated.', [
          { text: 'OK', onPress: () => returnToPreviousScreen('/') },
        ]);
      } else if (entityType === 'event') {
        await createEventReview({
          eventId:   entityId,
          rating,
          body:      body.trim() || undefined,
          anonymous,
        });
        clearReviewDraft(AsyncStorage, entityType!, entityId);
        Alert.alert('Review submitted', 'Thank you for your review!', [
          { text: 'OK', onPress: () => returnToPreviousScreen('/') },
        ]);
      } else {
        await createReview({
          entityType: entityType as 'trip' | 'place',
          entityId,
          rating,
          body:      body.trim() || undefined,
          tags,
          anonymous,
          ...(photosPayload !== undefined ? { photos: photosPayload } : {}),
        });
        clearReviewDraft(AsyncStorage, entityType!, entityId);
        Alert.alert('Review submitted', 'Thank you for your review!', [
          { text: 'OK', onPress: () => returnToPreviousScreen('/') },
        ]);
      }
    } catch (e: any) {
      if (isNetworkError(e)) {
        saveReviewDraft(AsyncStorage, entityType!, entityId, {
          rating,
          body: body.trim(),
          tags,
          anonymous,
        });
        setHasDraft(true);
        // Stay on screen — the draft banner prompts the user to retry.
      } else {
        const code = (e as any).code;
        if (code === 'duplicate_review') {
          Alert.alert('Already reviewed', 'You have already submitted a review for this.');
        } else if (code === 'review_not_eligible') {
          Alert.alert('Not eligible', entityType === 'trip' ? 'You can review a trip once it is over, if you are on it. A cancelled or archived trip cannot be reviewed.' : 'You need confirmed attendance to leave a review.');
        } else {
          Alert.alert('There was a problem', errorCopy(e, 'Could not submit review. Please try again.'));
        }
      }
    } finally {
      setSaving(false);
    }
  };

  // A Buddy booking is reviewed on its own page, which knows whether it can be reviewed. The server takes no such review here.
  if (entityType === 'rent_buddy_booking') return <Redirect href={{ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: entityId } }} />;

  const displayName = entityName ?? 'this experience';
  const entityLabel =
    entityType === 'event'
      ? 'Event'
      : entityType === 'trip'
      ? 'Trip'
      : entityType === 'place'
      ? 'Place'
      : 'Booking';

  // The bar stands clear of the clock and leads back, also while the review is read.
  const header = <View style={s.head}><AppHeader variant="detail" title={isEditing ? 'Edit Your Review' : 'Leave a Review'} onBack={() => returnToPreviousScreen('/')} /></View>;

  if (loading) {
    return (
      <View style={s.container}>
        {header}
        <View style={s.loadingContainer}>
          <ActivityIndicator size="large" color={brand.ink} />
        </View>
      </View>
    );
  }

  return (
    <View style={s.container}>
    {header}
    <KeyboardSafeView scrollViewProps={{ style: s.container, onScroll: navBarScrollHandler, scrollEventThrottle: 16 }} contentContainerStyle={s.content}>

      <View style={s.header}>
        <Text style={s.subject} numberOfLines={3} maxFontSizeMultiplier={maxTextScale.title}>
          <Text style={s.subjectKind}>{entityLabel}: </Text>{displayName}
        </Text>
        {isEditing && (
          <Text style={s.editNote}>
            Your previous rating and comments are pre-filled below. Make any changes and tap "Update Review".
          </Text>
        )}
      </View>

      {/* Draft banner — shown when a draft was loaded from storage or just saved after a network error */}
      {hasDraft && (
        <View style={s.draftBanner}>
          <Text style={s.draftBannerText}>
            Saved as draft. Tap Submit to retry.
          </Text>
        </View>
      )}

      {/* Star rating */}
      <View style={s.section}>
        <Text style={field.label}>Overall Rating *</Text>
        <StarRating value={rating} onChange={setRating} disabled={saving} />
        {rating > 0 ? (
          <Text style={s.ratingWord} maxFontSizeMultiplier={maxTextScale.tight} accessibilityLiveRegion="polite">
            {['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'][rating]}
          </Text>
        ) : null}
      </View>

      {/* Written review */}
      <View style={s.section}>
        <Text style={field.label}>Your Review (optional)</Text>
        <FieldInput
          style={s.textArea}
          value={body}
          onChangeText={setBody}
          multiline
          numberOfLines={5}
          maxLength={2000}
          placeholder="Share what made this experience memorable…" accessibilityLabel="Your Review (optional)"
        />
        <Text style={s.charCount}>{body.length}/2000</Text>
      </View>

      {/* Tags (not shown for events) */}
      {entityType !== 'event' && (
        <View style={s.section}>
          <Text style={field.label}>Tags (optional)</Text>
          <View style={choice.row}>
            {REVIEW_TAGS.map((tag) => (
              <TagChip
                key={tag.value}
                label={tag.label}
                selected={tags.includes(tag.value)}
                onPress={() => toggleTag(tag.value)}
              />
            ))}
          </View>
        </View>
      )}

      {/* Photo attachments (not shown for events) */}
      {entityType !== 'event' && (
        <View style={s.section}>
          <Text style={field.label}>Photos (optional, up to 3)</Text>
          <Text style={field.hint}>Everyone who can read your review can see its photos.</Text>
          {mediaComposer.items.length > 0 && (
            <MediaAttachmentTray composer={mediaComposer} />
          )}
          {mediaComposer.canAddMore && (
            <MediaPickerButton composer={mediaComposer} label="Add photo" />
          )}
        </View>
      )}

      {/* Anonymous toggle */}
      <View style={s.section}>
        <Pressable accessibilityRole="switch" accessibilityLabel="Post anonymously" accessibilityHint={anonymous && entityType !== 'event' ? "Your name won't appear on the review or its photos. What a photo shows can still give you away." : "Your name won't appear on the review"} accessibilityState={{ checked: anonymous }} {...webState({ checked: anonymous }, 'switch')} style={({ pressed }) => [choice.tile, s.toggleRow, pressed && choice.pressed]} onPress={() => setAnonymous((v) => !v)}>
          <View style={{ flex: 1 }}>
            <Text style={s.toggleLabel}>Post anonymously</Text>
            <Text style={field.hint}>
              {anonymous && entityType !== 'event'
                ? "Your name won't appear on the review or its photos. What a photo shows can still give you away."
                : "Your name won't appear on the review"}
            </Text>
          </View>
          <SwitchMark on={anonymous} />
        </Pressable>
      </View>

      {/* Submit */}
      <Pressable
        style={({ pressed }) => [sheet.main, rating === 0 && sheet.mainOff, pressed && choice.pressed]}
        onPress={submit}
        disabled={saving || rating === 0}
        accessibilityRole="button"
        accessibilityLabel={isEditing ? 'Update Review' : 'Submit Review'}
        accessibilityState={{ disabled: saving || rating === 0, busy: saving }}
      >
        {saving ? (
          <ActivityIndicator color={brand.ink} />
        ) : (
          <Text style={[sheet.mainText, rating === 0 && sheet.mainTextOff]}>
            {isEditing ? 'Update Review' : 'Submit Review'}
          </Text>
        )}
      </Pressable>

      <Pressable accessibilityRole="button" style={({ pressed }) => [s.cancelBtn, pressed && choice.pressed]} onPress={() => returnToPreviousScreen('/')}>
        <Text style={choice.text}>Go back</Text>
      </Pressable>

      <NavBarFiller />

    </KeyboardSafeView>
    </View>
  );
}

const s = StyleSheet.create({
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: brand.paper },

  container: { flex: 1, backgroundColor: brand.paper },
  // On a wide screen the form keeps the width of a page.
  /** On a wide screen the headline stands over the column it names, not in the far corner. */
  head: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: space.md, paddingBottom: space.xxxl },

  header: { marginBottom: space.xl, gap: space.md },
  subject: { ...voice.section, fontSize: 29, lineHeight: 33, color: brand.ink },
  subjectKind: { color: brand.secondary },
  editNote: { ...field.hint, fontSize: 15, lineHeight: 21 },

  draftBanner: { backgroundColor: brand.tint, borderRadius: 18, paddingHorizontal: space.lg, paddingVertical: 14, marginBottom: space.xl },
  draftBannerText: { ...field.label, fontSize: 16, lineHeight: 21 },

  section: { marginBottom: 30, gap: 10 },

  // Five equal fields for the thumb, from edge to edge of a phone, and no further than one hand reaches.
  stars: { flexDirection: 'row', maxWidth: 380, marginHorizontal: -6 },
  starBtn: { flex: 1, minHeight: 60, alignItems: 'center', justifyContent: 'center' },
  starPressed: { transform: [{ scale: 0.92 }] },
  ratingWord: { ...displayText(52), color: brand.ink },

  textArea: { minHeight: 156 },
  charCount: { ...field.hint, fontSize: 13, textAlign: 'right', fontVariant: ['tabular-nums'] },

  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  toggleLabel: { ...field.label, fontSize: 17, lineHeight: 22, marginBottom: 2 },

  cancelBtn: { alignItems: 'center', justifyContent: 'center', minHeight: 48, marginTop: space.sm },
});
