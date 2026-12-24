import React, { useState, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, TextInput, Alert,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { Star, Lock } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { color, space, radius, type as t, shadow, layout } from '../../src/theme/tokens';
import { Stamp } from '../../src/components/ui';
import { submitReview, getReviewRight, bookingErrorCopy } from '../../src/services/rentABuddy';
import { noReply } from '../../src/services/rentABuddyBookingErrors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView'; import { tr } from '../../src/i18n/index.ts';

const CATEGORY_RATINGS = [
  { id: 'onTime', label: tr('buddyBooking.onTime') },
  { id: 'respectful', label: tr('buddyBooking.respectful') },
  { id: 'helpful', label: tr('buddyBooking.helpful') },
  { id: 'localKnowledge', label: tr('buddyBooking.localKnowledge') },
  { id: 'communication', label: tr('buddyBooking.communication') },
  { id: 'safety', label: tr('buddyBooking.safetyConscious') },
  { id: 'matchedProfile', label: tr('buddyBooking.matchedTheirProfile') },
  { id: 'worthPrice', label: tr('buddyBooking.worthThePrice') },
  { id: 'wouldBook', label: tr('buddyBooking.wouldBookAgain') },
];

function StarPicker({ value, onChange, size = 22 }: { value: number; onChange: (v: number) => void; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {[1, 2, 3, 4, 5].map(i => (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.stars', { count: i })} accessibilityState={{ selected: i === value }} key={i} hitSlop={layout.hitSlop} onPress={() => onChange(i)}>
          <Star size={size} color={color.warn} fill={i <= value ? color.warn : 'none'} />
        </Pressable>
      ))}
    </View>
  );
}

export default function RentABuddyReview() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ bookingId?: string }>();
  const bookingId = params.bookingId ?? '';

  const [overallRating, setOverallRating] = useState(0);
  const [categoryRatings, setCategoryRatings] = useState<Record<string, number>>({});
  const [publicBody, setPublicBody] = useState('');
  const [privateNote, setPrivateNote] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const unanswered = useRef(false); // an earlier press got no reply
  const [submitted, setSubmitted] = useState(false);

  const setCategoryRating = (id: string, val: number) => {
    setCategoryRatings(prev => ({ ...prev, [id]: val }));
  };

  const canSubmit = overallRating > 0 && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      // Send everything the form collects — category stars, the private
      // safety note (admin-only), and the three server-native scores.
      const ratedCategories = Object.fromEntries(
        Object.entries(categoryRatings).filter(([, v]) => v > 0),
      );
      const res = await submitReview(bookingId, {
        rating: overallRating,
        body: publicBody || undefined,
        isPublic,
        categoryRatings: Object.keys(ratedCategories).length ? ratedCategories : undefined,
        privateNote: privateNote.trim() || undefined,
        safetyScore: categoryRatings.safety || undefined,
        communicationScore: categoryRatings.communication || undefined,
        punctualityScore: categoryRatings.onTime || undefined,
      });
      if (noReply(res)) {
        unanswered.current = true;
        const right = await getReviewRight(bookingId);
        if (right.ok && right.data.reviews?.some((r) => r.authored)) { setSubmitted(true); return; }
        Alert.alert(tr('buddyBooking.noReplyYet'), tr('buddyBooking.portavaDidNotAnswerSoReviewMay'));
        return;
      }
      if (!res.ok && !(unanswered.current && res.error === 'already_reviewed')) {
        Alert.alert(tr('common.error'), bookingErrorCopy(res.error));
        return;
      }
      setSubmitted(true);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <View style={[styles.page, styles.center]}>
        <View style={styles.successStamp}>
          <Stamp label={tr('buddyBooking.reviewSubmitted')} tone="signal" rotate={-2} />
        </View>
        <Text style={styles.successTitle}>{tr('buddyBooking.thankReview')}</Text>
        <Text style={styles.successSub}>
          {tr('buddyBooking.yourFeedbackHelpsBuildSaferBetterCommunity')}
        </Text>
        <Pressable
          style={styles.doneBtn}
          onPress={() => router.push('/(rent-a-buddy)/' as any)}
        >
          <Text style={styles.doneBtnText}>{tr('buddyBooking.backRentBuddy')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <KeyboardSafeScrollView style={styles.page}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}
        >
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('buddyBooking.leaveAReview')}</Text>
      </View>

      <FormScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Double-blind notice */}
        <View style={styles.blindNotice}>
          <Lock size={14} color={color.deep} />
          <Text style={styles.blindText}>
            {tr('buddyBooking.reviewsDoubleBlindPublicationRequires')}
          </Text>
        </View>

        {/* Overall rating */}
        <View style={styles.overallBlock}>
          <Text style={styles.overallLabel}>{tr('buddyBooking.overallRating')}</Text>
          <StarPicker value={overallRating} onChange={setOverallRating} size={36} />
          <Text style={styles.overallHint}>
            {overallRating === 0 ? tr('buddyBooking.tapToRate') :
              overallRating === 1 ? tr('buddyBooking.poor') :
                overallRating === 2 ? tr('buddyBooking.fair') :
                  overallRating === 3 ? tr('buddyBooking.good') :
                    overallRating === 4 ? tr('buddyBooking.great') : tr('buddyBooking.excellent')}
          </Text>
        </View>

        {/* Category ratings */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{tr('buddyBooking.detailedRatings')}</Text>
          {CATEGORY_RATINGS.map(cat => (
            <View key={cat.id} style={styles.catRatingRow}>
              <Text style={styles.catRatingLabel}>{cat.label}</Text>
              <StarPicker
                value={categoryRatings[cat.id] ?? 0}
                onChange={v => setCategoryRating(cat.id, v)}
                size={18}
              />
            </View>
          ))}
        </View>

        {/* Public review */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{tr('buddyBooking.publicReview')}</Text>
          <Text style={styles.sectionSub}>{tr('buddyBooking.shareExperienceVisibleOtherTravelers')}</Text>
          <TextInput
            style={styles.textArea}
            value={publicBody}
            onChangeText={setPublicBody}
            placeholder={tr('buddyBooking.whatMeetupLikeWhatMadeBuddyStand')}
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={4}
          />
          <View style={styles.visibilityRow}>
            <Pressable
              style={[styles.visPill, isPublic && styles.visPillActive]}
              onPress={() => setIsPublic(true)}
            >
              <Text style={[styles.visPillText, isPublic && styles.visPillTextActive]}>{tr('common.public')}</Text>
            </Pressable>
            <Pressable
              style={[styles.visPill, !isPublic && styles.visPillActive]}
              onPress={() => setIsPublic(false)}
            >
              <Text style={[styles.visPillText, !isPublic && styles.visPillTextActive]}>{tr('buddyBooking.anonymous')}</Text>
            </Pressable>
          </View>
        </View>

        {/* Private note */}
        <View style={styles.section}>
          <View style={styles.privateHeader}>
            <Lock size={13} color={color.deep} />
            <Text style={styles.sectionTitle}>{tr('buddyBooking.privateNote')}</Text>
          </View>
          <Text style={styles.sectionSub}>{tr('buddyBooking.adminOnlyNeverSharedBuddyUseFlag')}</Text>
          <TextInput
            style={[styles.textArea, { borderColor: color.deep, borderWidth: 1.5 }]}
            value={privateNote}
            onChangeText={setPrivateNote}
            placeholder={tr('buddyBooking.anyConcernsFeedbackPortavaTeamOnly')}
            placeholderTextColor={color.mute}
            multiline
            numberOfLines={3}
          />
        </View>

        <View style={{ height: 120 + insets.bottom }} />
      </FormScrollView>

      {/* Submit */}
      <View style={[styles.stickyBottom, { paddingBottom: insets.bottom + space.md }]}>
        <Pressable
          style={({ pressed }) => [
            styles.submitBtn,
            !canSubmit && styles.submitBtnDisabled,
            pressed && canSubmit && { opacity: layout.pressedOpacity },
          ]}
          onPress={handleSubmit}
          disabled={!canSubmit}
        >
          <Text style={[styles.submitBtnText, !canSubmit && { color: color.mute }]}>
            {submitting ? tr('common.submitting') : overallRating === 0 ? tr('buddyBooking.selectRatingContinue') : tr('buddyBooking.submitReview')}
          </Text>
        </Pressable>
      </View>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  center: { alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.lg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: color.paper, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...t.heading, color: color.ink },
  scroll: { paddingBottom: 20 },
  blindNotice: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    marginHorizontal: space.lg, marginTop: space.lg,
    backgroundColor: '#EAF2F5', borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: color.deep,
  },
  blindText: { ...t.small, color: color.deep, flex: 1, lineHeight: 18 },
  overallBlock: {
    alignItems: 'center', paddingVertical: space.xxl,
    borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.md,
  },
  overallLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 2 },
  overallHint: { ...t.body, color: color.mute, height: 22 },
  section: { paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm },
  sectionTitle: { ...t.bodyStrong, color: color.ink },
  sectionSub: { ...t.small, color: color.mute, lineHeight: 18 },
  catRatingRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  catRatingLabel: { ...t.body, color: color.ink, flex: 1 },
  textArea: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.md, ...t.body, color: color.ink,
    height: 100, textAlignVertical: 'top',
  },
  visibilityRow: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  visPill: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  visPillActive: { backgroundColor: color.ink, borderColor: color.ink },
  visPillText: { ...t.small, fontWeight: '600', color: color.ink },
  visPillTextActive: { color: color.onInk },
  privateHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  stickyBottom: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    paddingHorizontal: space.lg, paddingTop: space.md,
    ...shadow.float,
  },
  submitBtn: {
    backgroundColor: color.signal, borderRadius: radius.md,
    paddingVertical: space.md, alignItems: 'center',
  },
  submitBtnDisabled: { backgroundColor: color.haze },
  submitBtnText: { ...t.bodyStrong, color: color.onInk },
  successStamp: { marginBottom: space.sm },
  successTitle: { ...t.title, color: color.ink, textAlign: 'center' },
  successSub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
  doneBtn: { backgroundColor: color.ink, borderRadius: radius.md, paddingHorizontal: space.xl, paddingVertical: space.md },
  doneBtnText: { ...t.bodyStrong, color: color.onInk },
});
