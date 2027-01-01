import React, { useState, useRef } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Lock, Star } from 'lucide-react-native';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { TextField } from '../../src/components/settings/SettingsUI.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { Line } from '../../src/components/rentabuddy/BookingKit.tsx';
import { DoneScene, DoneWords, FootButton, FormPage, Question } from '../../src/components/rentabuddy/BookingForm.tsx';
import { submitReview, getReviewRight, bookingErrorCopy } from '../../src/services/rentABuddy';
import { noReply } from '../../src/services/rentABuddyBookingErrors';
import { webState } from '../../src/lib/spokenOnWeb.ts';

const CATEGORY_RATINGS = [
  { id: 'onTime', label: 'On time' },
  { id: 'respectful', label: 'Respectful' },
  { id: 'helpful', label: 'Helpful' },
  { id: 'localKnowledge', label: 'Local knowledge' },
  { id: 'communication', label: 'Communication' },
  { id: 'safety', label: 'Safety-conscious' },
  { id: 'matchedProfile', label: 'Matched their profile' },
  { id: 'worthPrice', label: 'Worth the price' },
  { id: 'wouldBook', label: 'Would book again' },
];

/** Every star is as high and as wide as a finger. */
function StarPicker({ value, onChange, size = 27, on = brand.orange, off = '#8A8A92' }: { value: number; onChange: (v: number) => void; size?: number; on?: string; off?: string }) {
  return (
    <View style={[styles.stars, size <= 40 && styles.starsSmall]}>
      {[1, 2, 3, 4, 5].map(i => (
        <Pressable accessibilityRole="button" accessibilityLabel={`${i} ${i === 1 ? 'star' : 'stars'}`} accessibilityState={{ selected: i === value }} {...webState({ selected: i === value })} key={i} onPress={() => onChange(i)}
          style={({ pressed }) => [styles.star, size > 40 && styles.starLarge, pressed && styles.starPressed]}>
          <Star size={size} strokeWidth={2} color={i <= value ? on : off} fill={i <= value ? on : 'none'} />
        </Pressable>
      ))}
    </View>
  );
}

const SAYS = ['Tap to rate', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];

export default function RentABuddyReview() {
  const params = useLocalSearchParams<{ bookingId?: string }>();
  const bookingId = params.bookingId ?? '';

  const [overallRating, setOverallRating] = useState(0);
  const [categoryRatings, setCategoryRatings] = useState<Record<string, number>>({});
  const [publicBody, setPublicBody] = useState('');
  const [privateNote, setPrivateNote] = useState('');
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
        Alert.alert('No reply yet', 'Rumazi did not answer, so your review may or may not have been received. You can submit it again: a booking takes one review from you.');
        return;
      }
      if (!res.ok && !(unanswered.current && res.error === 'already_reviewed')) {
        Alert.alert('There was a problem', bookingErrorCopy(res.error));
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
      <DoneScene scene="friends" mark="Review submitted" headline="Thank you for your review!" action="Back to Rent a Buddy" onAction={() => router.push('/(rent-a-buddy)/' as any)}>
        <DoneWords>
          Your feedback helps build a safer, better community for all travelers. Reviews stay private until the disclosure and moderation conditions are met.
        </DoneWords>
      </DoneScene>
    );
  }

  return (
    <FormPage
      header={<BuddyPageHeader inColumn title="Leave a Review" onBack={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)} />}
      foot={<FootButton label={submitting ? 'Submitting…' : overallRating === 0 ? 'Select a rating to continue' : 'Submit review'} busy={submitting} ready={canSubmit} onPress={handleSubmit} />}
    >
      <View style={styles.start}>
        <View style={styles.overall}>
          <Text style={styles.overallTitle}>Overall rating</Text>
          <StarPicker value={overallRating} onChange={setOverallRating} size={46} on={brand.accent} off={brand.onInk} />
          <View style={styles.says}>
            {overallRating === 0 ? <Text style={styles.saysNothing}>{SAYS[0]}</Text> : <TiltHeading accent={SAYS[overallRating]!} size={52} color={brand.paper} />}
          </View>
        </View>
        <Line icon={Lock} words={styles.blind}>Reviews are double-blind. Publication requires moderation and the disclosure policy for this service.</Line>
      </View>

      <Question title="Detailed ratings">
        <View>
          {CATEGORY_RATINGS.map(cat => (
            <View key={cat.id} style={styles.detail}>
              <Text style={styles.detailName}>{cat.label}</Text>
              <StarPicker value={categoryRatings[cat.id] ?? 0} onChange={v => setCategoryRating(cat.id, v)} />
            </View>
          ))}
        </View>
      </Question>

      <Question title="Public review" hint="Share your experience. Other travelers can see it once it has been checked and both reviews are approved, or the waiting time is over. The other person on the booking can see that it is from you.">
        <TextField style={styles.many} value={publicBody} onChangeText={setPublicBody} maxLength={2000} multiline numberOfLines={4} textAlignVertical="top"
          placeholder="What was your meetup like? What made your Buddy stand out?" accessibilityLabel="Public review" />
      </Question>

      <Question title="Private note" right={<Lock size={20} strokeWidth={2.4} color={brand.ink} />} hint="Admin-only, never shared with your Buddy. Use this to flag safety concerns or provide additional context.">
        <TextField style={styles.many} value={privateNote} onChangeText={setPrivateNote} multiline numberOfLines={3} textAlignVertical="top"
          placeholder="Any concerns or feedback for the Rumazi team only…" accessibilityLabel="Private note" />
      </Question>
    </FormPage>
  );
}

const styles = StyleSheet.create({
  start: { gap: 18 },
  overall: { borderRadius: corner.card, paddingHorizontal: 18, paddingTop: 24, paddingBottom: 20, gap: 14, backgroundColor: brand.ink },
  overallTitle: { ...voice.section, color: brand.paper, paddingHorizontal: 4 },
  says: { minHeight: 92, justifyContent: 'center', paddingHorizontal: 4 },
  saysNothing: { fontSize: 19, lineHeight: 26, fontWeight: '600', letterSpacing: -0.4, color: brand.onInk },
  stars: { flexDirection: 'row' },
  // The drawings, not the room for the finger, end at the margin of the page.
  starsSmall: { marginHorizontal: -8 },
  star: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  // Five of them share the width of a small phone, and stand close together on a large one.
  starLarge: { width: undefined, flex: 1, maxWidth: 66, height: 60 },
  starPressed: { transform: [{ scale: 0.88 }] },
  blind: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25 },
  detail: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', minHeight: 60 },
  detailName: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexGrow: 1, flexBasis: 104, flexShrink: 1 },
  many: { minHeight: 124 },
});
