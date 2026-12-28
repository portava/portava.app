import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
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
import { icon } from '../../../src/theme/tokens'; import { errorCopy } from '../../../src/lib/errorCopy';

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
        <TouchableOpacity
          key={star}
          onPress={() => onChange(star)}
          disabled={disabled}
          style={s.starBtn}
          accessibilityRole="radio"
          accessibilityLabel={STAR_NAMES[star - 1]}
          accessibilityState={{ checked: star === value, disabled }}
        >
          <Text style={[s.star, star <= value && s.starFilled]}>{star <= value ? '★' : '☆'}</Text>
        </TouchableOpacity>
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
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(selected) }}
      style={[s.chip, selected && s.chipSelected]}
      onPress={onPress}
    >
      <Text style={[s.chipText, selected && s.chipTextSelected]}>{label}</Text>
    </TouchableOpacity>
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
      Alert.alert('Error', 'Invalid review target. Please go back and try again.');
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
          Alert.alert('Error', errorCopy(e, 'Could not submit review. Please try again.'));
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
  const header = <AppHeader variant="detail" title={isEditing ? 'Edit Your Review' : 'Leave a Review'} onBack={() => returnToPreviousScreen('/')} />;

  if (loading) {
    return (
      <View style={s.container}>
        {header}
        <View style={s.loadingContainer}>
          <ActivityIndicator size="large" color="#11110F" />
        </View>
      </View>
    );
  }

  return (
    <View style={s.container}>
    {header}
    <KeyboardSafeView scrollViewProps={{ style: s.container, onScroll: navBarScrollHandler, scrollEventThrottle: 16 }} contentContainerStyle={s.content}>

      <View style={s.header}>
        <Text style={s.subtitle} numberOfLines={2}>
          {entityLabel}: {displayName}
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
            Saved as draft — tap Submit to retry
          </Text>
        </View>
      )}

      {/* Star rating */}
      <View style={s.section}>
        <Text style={s.label}>Overall Rating *</Text>
        <StarRating value={rating} onChange={setRating} disabled={saving} />
        {rating > 0 && (
          <Text style={s.ratingHint}>
            {['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'][rating]}
          </Text>
        )}
      </View>

      {/* Written review */}
      <View style={s.section}>
        <Text style={s.label}>Your Review (optional)</Text>
        <TextInput
          style={s.textArea}
          value={body}
          onChangeText={setBody}
          multiline
          numberOfLines={5}
          maxLength={2000}
          placeholder="Share what made this experience memorable…" accessibilityLabel="Your Review (optional)"
          placeholderTextColor="#9CA3AF"
          textAlignVertical="top"
        />
        <Text style={s.charCount}>{body.length}/2000</Text>
      </View>

      {/* Tags (not shown for events) */}
      {entityType !== 'event' && (
        <View style={s.section}>
          <Text style={s.label}>Tags (optional)</Text>
          <View style={s.chipRow}>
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
          <Text style={s.label}>Photos (optional, up to 3)</Text>
          <Text style={s.photoNote}>Everyone who can read your review can see its photos.</Text>
          {mediaComposer.items.length > 0 && (
            <MediaAttachmentTray composer={mediaComposer} />
          )}
          {mediaComposer.canAddMore && (
            <View style={s.photoPickerBtn}>
              <MediaPickerButton composer={mediaComposer} />
            </View>
          )}
        </View>
      )}

      {/* Anonymous toggle */}
      <View style={s.section}>
        <Pressable accessibilityRole="switch" accessibilityLabel="Post anonymously" accessibilityHint={anonymous && entityType !== 'event' ? "Your name won't appear on the review or its photos. What a photo shows can still give you away." : "Your name won't appear on the review"} accessibilityState={{ checked: anonymous }} style={s.toggleRow} onPress={() => setAnonymous((v) => !v)}>
          <View style={[s.toggle, anonymous && s.toggleOn]}>
            <View style={[s.toggleThumb, anonymous && s.toggleThumbOn]} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.toggleLabel}>Post anonymously</Text>
            <Text style={s.toggleSub}>
              {anonymous && entityType !== 'event'
                ? "Your name won't appear on the review or its photos. What a photo shows can still give you away."
                : "Your name won't appear on the review"}
            </Text>
          </View>
        </Pressable>
      </View>

      {/* Submit */}
      <TouchableOpacity
        style={[s.submitBtn, (saving || rating === 0) && s.submitBtnDisabled]}
        onPress={submit}
        disabled={saving || rating === 0}
        accessibilityRole="button"
        accessibilityLabel={isEditing ? 'Update Review' : 'Submit Review'}
        accessibilityState={{ disabled: saving || rating === 0, busy: saving }}
      >
        {saving ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={s.submitBtnText}>
            {isEditing ? 'Update Review' : 'Submit Review'}
          </Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity accessibilityRole="button" style={s.cancelBtn} onPress={() => returnToPreviousScreen('/')}>
        <Text style={s.cancelBtnText}>Go back</Text>
      </TouchableOpacity>

      <NavBarFiller />

    </KeyboardSafeView>
    </View>
  );
}

const s = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FAF9F6',
  },

  container:    { flex: 1, backgroundColor: '#FAF9F6' },
  content:      { padding: 20, paddingBottom: 48 },

  header:   { marginBottom: 16 },
  subtitle: { fontSize: 14, color: '#6B7280' },
  editNote: {
    fontSize: 13,
    color: '#1D4ED8',
    backgroundColor: '#EFF6FF',
    borderRadius: 8,
    padding: 10,
    marginTop: 10,
    lineHeight: 18,
  },

  draftBanner: {
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 16,
  },
  draftBannerText: {
    fontSize: 13,
    fontWeight: '500',
    color: '#92400E',
  },

  section:  { marginBottom: 20 },
  label:    { fontSize: 14, fontWeight: '600', color: '#374151', marginBottom: 8 },

  stars:      { flexDirection: 'row', gap: 6 },
  starBtn:    { padding: 4 },
  star:       { fontSize: 36, color: '#6B6862' },
  starFilled: { color: '#F59E0B' },
  ratingHint: { fontSize: 13, color: '#6B7280', marginTop: 6 },

  textArea: {
    borderWidth: 1,
    borderColor: '#E8E5DE',
    borderRadius: 10,
    padding: 12,
    fontSize: 14,
    color: '#11110F',
    minHeight: 120,
    backgroundColor: '#fff',
  },
  charCount: { fontSize: 11, color: '#9CA3AF', textAlign: 'right', marginTop: 4 },

  chipRow:          { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:             {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E8E5DE',
    backgroundColor: '#fff',
  },
  chipSelected:     { borderColor: '#11110F', backgroundColor: '#11110F' },
  chipText:         { fontSize: 13, color: '#374151' },
  chipTextSelected: { color: '#fff', fontWeight: '600' },

  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  toggle:    {
    width: 44,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#E8E5DE',
    justifyContent: 'center',
    padding: 2,
  },
  toggleOn:      { backgroundColor: '#11110F' },
  toggleThumb:   {
    width: icon.s20, height: icon.s20,
    borderRadius: icon.s20 / 2,
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  toggleThumbOn:  { alignSelf: 'flex-end' },
  toggleLabel:    { fontSize: 14, color: '#11110F', fontWeight: '600' },
  toggleSub:      { fontSize: 12, color: '#6B7280', marginTop: 1 },

  submitBtn:         {
    backgroundColor: '#11110F',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginBottom: 12,
  },
  submitBtnDisabled: { opacity: 0.4 },
  submitBtnText:     { color: '#FAF9F6', fontSize: 16, fontWeight: '700' },

  cancelBtn:     { alignItems: 'center', paddingVertical: 10 },
  cancelBtnText: { fontSize: 15, color: '#6B7280' },

  photoPickerBtn: { marginTop: 8 },
  photoNote: { fontSize: 13, color: '#6B7280', marginBottom: 8 },
});
