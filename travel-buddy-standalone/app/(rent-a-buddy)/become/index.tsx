import React, { useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, LayoutAnimation,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { DarkTop } from '../../../src/components/ui/DarkPage.tsx';
import { Shield, Star, ChevronDown, ChevronUp } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { TravelButton, TravelCard } from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { color, space, radius, type as t, shadow, avatar } from '../../../src/theme/tokens'; import { formatUsd, tr } from '../../../src/i18n/index.ts';

const CATEGORIES = [
  { icon: '✈️', label: tr('buddyHost.arrivalSupport'), desc: tr('buddyHost.airportPickupSimCardFirstDayOrientation') },
  { icon: '🗺️', label: tr('buddyHost.cityTours'), desc: tr('buddyHost.neighbourhoodsHistoryHiddenSpots') },
  { icon: '🌙', label: tr('buddyHost.nightlife'), desc: tr('buddyHost.venuesSafeExitsLocalInsiderAccess') },
  { icon: '🍜', label: tr('buddyHost.foodMarkets'), desc: tr('buddyHost.streetFoodLocalMarketsRestaurantPicks') },
  { icon: '📸', label: tr('buddyHost.contentPhoto'), desc: tr('buddyHost.filmingSpotsPhotographyGuidance') },
  { icon: '🌿', label: tr('buddyHost.natureAdventure'), desc: tr('buddyHost.hikesBeachesOutdoorExcursions') },
  { icon: '🎭', label: tr('buddyHost.cultureArts'), desc: tr('buddyHost.museumsFestivalsLocalCulture') },
  { icon: '🛍️', label: tr('buddyHost.shopping'), desc: tr('buddyHost.localFindsBargainingSouvenirs') },
];

const FAQS = [
  {
    q: tr('buddyHost.isRentBuddyDatingEscortService'),
    a: tr('buddyHost.noStrictlyLocalGuideCompanionshipService'),
  },
  {
    q: tr('buddyHost.howMuchCanIEarn'),
    a: tr('buddyHost.earningsVaryCityCategoryExperienceEstimates'),
  },
  {
    q: tr('buddyHost.howDoesPaymentWork'),
    a: tr('buddyHost.payoutsDevelopmentNowSetRatesTrackEstimates'),
  },
  {
    q: tr('buddyHost.howDoesVerificationWork'),
    a: tr('buddyHost.applicationsReviewedOurTeamWithin35'),
  },
  {
    q: tr('buddyHost.whatSafetyToolsAvailable'),
    a: tr('buddyHost.everyActiveBookingHasSafetyScreenReport'),
  },
];

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      onPress={() => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setOpen((v) => !v);
      }}
      style={faq.row}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
    >
      <View style={faq.header}>
        <Text style={faq.q}>{q}</Text>
        {open
          ? <ChevronUp size={16} color={color.mute} />
          : <ChevronDown size={16} color={color.mute} />}
      </View>
      {open && <Text style={faq.a}>{a}</Text>}
    </Pressable>
  );
}

export default function BecomeABuddy() {
  const insets = useSafeAreaInsets();

  return (<View style={{ flex: 1 }}>
    <ScrollView
      style={s.scroll}
      contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      showsVerticalScrollIndicator={false}
    >
      {/* Hero */}
      <View style={[s.hero, { paddingTop: insets.top + space.md }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')}
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)}
          style={s.back}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Stamp label={tr('buddyHost.rentABuddy')} tone="onInk" rotate={-1} style={{ marginBottom: space.md }} />
        <Text style={s.heroTitle}>{tr('buddyHost.becomeABuddy')}</Text>
        <Text style={s.heroSub}>
          {tr('buddyHost.shareCityTravellersSetOwnScheduleEarn')}
        </Text>
      </View>

      {/* Earnings estimate */}
      <View style={s.section}>
        <TravelCard style={{ padding: space.xl }}>
          <Text style={s.kicker}>{tr('buddyHost.estimatedEarnings')}</Text>
          <Text style={s.earnAmt}>{tr('buddyHost.n2080Hour', { from: formatUsd(20), to: formatUsd(80) })}</Text>
          <Text style={s.earnNote}>
            {tr('buddyHost.basedActiveBuddiesPopularCitiesActual')
}
          </Text>
        </TravelCard>
      </View>

      {/* What Buddies offer */}
      <View style={s.section}>
        <Text style={s.secTitle}>{tr('buddyHost.whatYouCanOffer')}</Text>
        <View style={s.grid}>
          {CATEGORIES.map((c) => (
            <View key={c.label} style={s.catCard}>
              <Text style={s.catIcon}>{c.icon}</Text>
              <Text style={s.catLabel}>{c.label}</Text>
              <Text style={s.catDesc}>{c.desc}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* Safety pillars */}
      <View style={s.section}>
        <Text style={s.secTitle}>{tr('buddyHost.safetyFirstPlatform')}</Text>
        <View style={s.pillars}>
          {[
            {
              icon: '🚫',
              title: tr('buddyHost.strictNonDatingPolicy'),
              body: tr('buddyHost.noRomanticSexualAdultServiceActivities'),
            },
            {
              icon: '⭐',
              title: tr('buddyHost.trustScoresVisible'),
              body: tr('buddyHost.everyTravellerHasTrustScoreCanSee'),
            },
            {
              icon: '🛡️',
              title: tr('buddyHost.safetyToolsEveryBooking'),
              body: tr('buddyHost.endBookingEarlyReportTravellerEmergency'),
            },
          ].map(({ icon, title, body }) => (
            <View key={title} style={s.pillarRow}>
              <Text style={s.pillarEmoji}>{icon}</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.pillarTitle}>{title}</Text>
                <Text style={s.pillarBody}>{body}</Text>
              </View>
            </View>
          ))}
        </View>
      </View>

      {/* How it works */}
      <View style={s.section}>
        <Text style={s.secTitle}>{tr('buddyHost.howItWorks')}</Text>
        {[
          { n: '1', title: tr('buddyHost.apply'), body: tr('buddyHost.fillOutShortFormCityLanguagesCategories') },
          { n: '2', title: tr('buddyHost.review35Days'), body: tr('buddyHost.ourTeamReviewsApplicationActivatesProfile') },
          { n: '3', title: tr('buddyHost.getBookings'), body: tr('buddyHost.travellersFindViaSearchAcceptRequests') },
          { n: '4', title: tr('buddyHost.trackEarnings'), body: tr('buddyHost.monitorEstimatedEarningsDashboardCash') },
        ].map((step) => (
          <View key={step.n} style={s.stepRow}>
            <View style={s.stepBadge}>
              <Text style={s.stepN}>{step.n}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.stepTitle}>{step.title}</Text>
              <Text style={s.stepBody}>{step.body}</Text>
            </View>
          </View>
        ))}
      </View>

      {/* FAQ */}
      <View style={s.section}>
        <Text style={s.secTitle}>{tr('buddyHost.frequentlyAsked')}</Text>
        <TravelCard padded={false}>
          {FAQS.map((f, i) => (
            <View
              key={i}
              style={i < FAQS.length - 1 ? { borderBottomWidth: 1, borderBottomColor: color.haze } : undefined}
            >
              <FaqItem q={f.q} a={f.a} />
            </View>
          ))}
        </TravelCard>
      </View>

      {/* CTA */}
      <View style={s.ctaSection}>
        <TravelButton
          label={tr('buddyHost.applyBecomeBuddy')}
          onPress={() => router.push('/(rent-a-buddy)/become/apply' as any)}
          variant="primary"
          full
        />
        <Text style={s.policyNote}>
          {tr('buddyHost.byApplyingConfirmServicesWillStrictly')}
        </Text>
        <Pressable accessibilityRole="link" onPress={() => router.push('/settings/community-guidelines')}>
          <Text style={s.policyNote}>{tr('buddyHost.readCommunityGuidelines')}</Text>
        </Pressable>
      </View>
    </ScrollView><DarkTop /></View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: color.paper },
  hero: {
    backgroundColor: color.ink,
    paddingHorizontal: space.xl,
    paddingBottom: space.xxl,
  },
  back: { marginBottom: space.xl },
  heroTitle: { ...t.hero, color: color.onInk, marginBottom: space.sm },
  heroSub: { ...t.body, color: color.onInkMute, lineHeight: 22 },
  section: { paddingHorizontal: space.lg, marginTop: space.xxl },
  secTitle: { ...t.heading, color: color.ink, marginBottom: space.lg },
  kicker: {
    fontFamily: 'Courier', fontSize: 10, fontWeight: '700',
    color: color.deep, letterSpacing: 2, marginBottom: space.sm,
  },
  earnAmt: { ...t.hero, color: color.ink, marginBottom: space.xs },
  earnNote: { ...t.small, color: color.mute, lineHeight: 18 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  catCard: {
    width: '47%',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: 4,
    ...shadow.card,
  },
  catIcon: { fontSize: 20 },
  catLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  catDesc: { ...t.small, color: color.mute, lineHeight: 16 },
  pillars: { gap: space.lg },
  pillarRow: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  pillarEmoji: { fontSize: 22, width: 32, textAlign: 'center', marginTop: 1 },
  pillarTitle: { ...t.bodyStrong, color: color.ink, marginBottom: 2 },
  pillarBody: { ...t.small, color: color.mute, lineHeight: 17 },
  stepRow: {
    flexDirection: 'row', gap: space.md,
    alignItems: 'flex-start', marginBottom: space.lg,
  },
  stepBadge: {
    width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2,
    backgroundColor: color.signal,
    alignItems: 'center', justifyContent: 'center',
  },
  stepN: { fontFamily: 'Courier', fontSize: 13, fontWeight: '700', color: color.onInk },
  stepTitle: { ...t.bodyStrong, color: color.ink },
  stepBody: { ...t.small, color: color.mute, lineHeight: 17, marginTop: 2 },
  ctaSection: { paddingHorizontal: space.lg, marginTop: space.xxl, gap: space.md },
  policyNote: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 17 },
});

const faq = StyleSheet.create({
  row: { paddingHorizontal: space.lg, paddingVertical: space.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  q: { ...t.bodyStrong, color: color.ink, flex: 1, flexShrink: 1 },
  a: { ...t.small, color: color.mute, lineHeight: 18, marginTop: space.sm },
});
