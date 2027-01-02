import React, { useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, LayoutAnimation, useWindowDimensions,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Ban, ChevronDown, ChevronUp, ShieldCheck, UserCheck } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../../src/theme/brand.ts';
import { BuddyCover } from '../../../src/components/rentBuddy/BuddyCover.tsx'; import { PhotoScroll } from '../../../src/components/ui/DarkPage.tsx';
import { SettingsButton } from '../../../src/components/settings/SettingsUI.tsx';
import { Heading, PAD, Words, column, lineSize } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { Slab, QUIET, RoundBack } from '../../../src/components/buddyWork/WorkKit.tsx';
import { ServiceTile } from '../../../src/components/buddyWork/WorkForm.tsx';
import { webState } from '../../../src/lib/spokenOnWeb.ts';

const CATEGORIES = [
  { service: 'city', label: 'City Tours', desc: 'Neighborhoods, history, hidden spots' },
  { service: 'food', label: 'Food & Markets', desc: 'Street food, local markets, restaurant picks' },
  { service: 'nightlife', label: 'Nightlife', desc: 'Venues, safe exits, local insider access' },
  { service: 'arrival', label: 'Arrival Support', desc: 'Airport pickup, SIM card, first-day orientation' },
  { service: 'nature', label: 'Nature & Adventure', desc: 'Hikes, beaches, outdoor excursions' },
  { service: 'content', label: 'Content & Photo', desc: 'Filming spots, photography guidance' },
  { service: 'culture', label: 'Culture & Arts', desc: 'Museums, festivals, local culture' },
  { service: 'shopping', label: 'Shopping', desc: 'Local finds, bargaining, souvenirs' },
];

const FAQS = [
  {
    q: 'Is Rent a Buddy a dating or escort service?',
    a: 'No. This is strictly a local guide and companionship service for travelers. All activities must be non-romantic, non-sexual, and non-adult in nature. Violation of this policy results in immediate removal.',
  },
  {
    q: 'How much can I earn?',
    a: 'Earnings vary by city, category, and experience. Estimates shown are based on active Buddies in popular cities. Actual earnings depend on bookings you receive. Figures are estimates only. Payouts are not yet connected.',
  },
  {
    q: 'How does payment work?',
    a: 'Payouts are in development. For now, you set your rates and track estimates. Cash bookings are tracked in the app. Full payout infrastructure is coming soon.',
  },
  {
    q: 'How does verification work?',
    a: 'Applications are reviewed by our team within 3 to 5 business days. We review your profile, languages, and categories. Being approved does not make you verified: the verified badge is separate, and only our team can add it.',
  },
  {
    q: 'What safety tools are available?',
    a: 'Every active booking has a safety screen: Report Traveler, End Booking Early, Flag Unpaid Cash, and an Emergency Button. Every traveler has to pass an identity check before they can book you.',
  },
];

/** An hour as a Buddy, as an estimate. */
const RANGE = '$20 to $80';

const PILLARS = [
  {
    icon: Ban,
    title: 'Strict non-dating policy',
    body: 'No romantic, sexual, or adult-service activities, ever. Violations are removed immediately and permanently.',
  },
  {
    icon: UserCheck,
    title: 'Travelers are checked',
    body: 'Every traveler has to pass an identity check, and be an adult, before they can book you.',
  },
  {
    icon: ShieldCheck,
    title: 'Safety tools in every booking',
    body: 'End Booking Early, Report Traveler, and an Emergency Button available during every active booking.',
  },
];

const STEPS = [
  { n: '1', title: 'Apply', body: 'Fill out a short form: your city, languages, categories, and rates.' },
  { n: '2', title: 'Review (3 to 5 days)', body: 'Our team reviews your application and activates your profile.' },
  { n: '3', title: 'Get bookings', body: 'Travelers find you via search. Accept requests from your dashboard.' },
  { n: '4', title: 'Track earnings', body: 'Monitor estimated earnings in your dashboard. Cash payout tools coming soon.' },
];

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      onPress={() => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setOpen((v) => !v);
      }}
      style={({ pressed }) => [s.faq, pressed && { opacity: 0.8 }]}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }} {...webState({ expanded: open })}
    >
      <View style={s.faqHead}>
        <Text style={s.faqQ}>{q}</Text>
        {open
          ? <ChevronUp size={23} strokeWidth={2.4} color={brand.ink} />
          : <ChevronDown size={23} strokeWidth={2.4} color={brand.ink} />}
      </View>
      {open && <Words>{a}</Words>}
    </Pressable>
  );
}

export default function BecomeABuddy() {
  const insets = useSafeAreaInsets(), { height, width, fontScale } = useWindowDimensions();

  return (<View style={s.page}>
    <PhotoScroll
      style={s.page}
      contentContainerStyle={{ paddingBottom: 40 }}
      showsVerticalScrollIndicator={false}
    >
      {/* The invitation */}
      <BuddyCover scene="friends" lead="Show your" accent="city" foot={34} style={[{ minHeight: Math.max(480, Math.min(760, height * 0.74)) }, width > 760 && s.coverWide]}
        top={<View style={[s.top, { paddingTop: insets.top + 10 }]}>
          <RoundBack onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any)} />
          <Text style={s.topText}>Become a Buddy</Text>
        </View>}>
        <Text style={s.heroSub}>
          Share your city with travelers. Set your own schedule, earn on your terms.
        </Text>
      </BuddyCover>

      <View style={column}>
      {/* Earnings estimate */}
      <View style={s.earn}>
        <Text style={s.earnLabel}>Estimated earnings</Text>
        <View>
          <Text style={[displayText(lineSize([RANGE], Math.min(width, 720) - 2 * (12 + PAD), fontScale, 84, 30)), s.earnAmount]}>{RANGE}</Text>
          <Text style={s.earnUnit}>per hour</Text>
        </View>
        <Text style={s.earnNote}>
          Based on active Buddies in popular cities. Actual earnings vary by city, category, and booking volume.
          Payouts are not yet connected. These are estimates only.
        </Text>
      </View>

      {/* What Buddies offer */}
      <View style={s.part}>
        <Heading>What you can offer</Heading>
        <View style={s.tiles}>
          {CATEGORIES.map((c) => <ServiceTile key={c.label} service={c.service} label={c.label} sub={c.desc} />)}
        </View>
      </View>

      {/* How it works */}
      <View style={s.part}>
        <Heading>How it works</Heading>
        <View style={{ gap: 26, marginTop: 4 }}>
          {STEPS.map((step) => (
            <View key={step.n} style={s.step}>
              <Text style={s.stepN}>{step.n}</Text>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={s.stepTitle}>{step.title}</Text>
                <Words>{step.body}</Words>
              </View>
            </View>
          ))}
        </View>
      </View>

      {/* Safety pillars */}
      <View style={s.part}>
        <Heading>Safety-first platform</Heading>
        <Slab style={{ gap: 24 }}>
          {PILLARS.map(({ icon: Icon, title, body }) => (
            <View key={title} style={s.pillar}>
              <Icon size={27} strokeWidth={2.2} color={brand.ink} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={s.pillarTitle}>{title}</Text>
                <Words>{body}</Words>
              </View>
            </View>
          ))}
        </Slab>
      </View>

      {/* FAQ */}
      <View style={s.part}>
        <Heading>Frequently asked</Heading>
        <View>{FAQS.map((f) => <FaqItem key={f.q} q={f.q} a={f.a} />)}</View>
        <Pressable accessibilityRole="link" onPress={() => router.push('/settings/community-guidelines')} style={({ pressed }) => [s.guidelines, pressed && { opacity: 0.8 }]}>
          <Text style={s.guidelinesText}>Read Community Guidelines</Text>
          <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      </View>
      </View>
    </PhotoScroll>

    {/* What applying confirms stands beside the button, wherever the page is */}
    <View style={[s.foot, { paddingBottom: insets.bottom + 12 }]}>
      <View style={[column, s.footIn]}>
        <SettingsButton
          tone="main"
          label="Apply to become a Buddy"
          onPress={() => router.push('/(rent-a-buddy)/become/apply' as any)}
        />
        <Text style={s.policyNote}>
          By applying you confirm your services will be strictly non-romantic and non-adult in nature.
        </Text>
      </View>
    </View>
  </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  top: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: PAD },
  topText: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  /** On a wide window the photograph keeps to the column of the page. */
  coverWide: { ...column, borderRadius: corner.card, marginTop: 12, overflow: 'hidden' },
  heroSub: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.45, color: brand.paper },
  part: { marginTop: 48, paddingHorizontal: PAD, gap: 16 },

  earn: { marginHorizontal: 12, marginTop: 12, borderRadius: corner.card, padding: PAD, gap: 16, backgroundColor: brand.orange },
  earnLabel: { ...voice.card, color: brand.ink },
  earnAmount: { color: brand.ink, fontVariant: ['tabular-nums'] },
  earnUnit: { ...voice.card, color: brand.ink },
  earnNote: { fontSize: 16, lineHeight: 23, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  step: { flexDirection: 'row', gap: 18 },
  stepN: { ...voice.code, fontSize: 46, lineHeight: 46, minWidth: 34, color: brand.ink },
  stepTitle: { ...voice.card, color: brand.ink },
  pillar: { flexDirection: 'row', gap: 15 },
  pillarTitle: { ...voice.card, color: brand.ink },

  faq: { paddingVertical: 15, gap: 10, minHeight: 60, justifyContent: 'center' },
  faqHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  faqQ: { flex: 1, fontSize: 19, lineHeight: 25, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  guidelines: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: brand.soft },
  guidelinesText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },

  foot: {
    paddingTop: 12, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footIn: { paddingHorizontal: PAD, gap: 9 },
  policyNote: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: QUIET, textAlign: 'center' },
});
