/**
 * PassportHomePreviews — the §3 "high-priority previews" band for Passport Home
 * (TABLE 4: "YOU TWO → Shared context … RECENT STAMPS · FEATURED JOURNEY ·
 * NEXT TRIP · MEMORIES").
 *
 * One component serves both Passport Home contexts:
 *  - OWNER  (app/(tabs)/passport.tsx): the four travel previews near the top.
 *  - VIEWER (app/passport/[username].tsx): the same previews PLUS the two
 *    viewer-relationship affordances the spec puts first — a primary
 *    "Make a Plan" action (§18, gated on capabilities.actions.can_make_plan —
 *    the SERVER owns eligibility, the client only renders the flag, §30) and a
 *    "YOU TWO" Shared-Context entry that opens SharedContextScreen (§17).
 *
 * Everything is read from the single /passport/:userId/projection aggregate
 * (§4/§21/§30): the server has already privacy-filtered every array before it
 * reaches here, so the client never re-derives visibility. The band FAILS SOFT
 * — if the projection can't load it renders nothing rather than disrupting the
 * page. Media uses CachedImage (never a bare <Image source={{uri}}>).
 */
import React from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { router } from 'expo-router';
import {
  ArrowUpRight,
  CalendarClock,
  Camera, CloudOff,
  Compass as CompassIcon,
  Users,
} from 'lucide-react-native';
import { CachedImage } from '../CachedImage.tsx'; import { MemoryCover } from '../ui/MemoryCover.tsx'; import { SharedVideoPlayer } from '../ui/SharedVideoPlayer.tsx'; import { memoryCoverStill } from '../../lib/media/memoryCover.ts';
import { LinearGradient } from 'expo-linear-gradient';
import { fmtMonthYear } from '../../theme/passportTokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { aspect } from '../../theme/tokens.ts';
import { cityCode } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto, SHADES } from '../ui/CityPhoto.tsx';
import { TicketShape, TicketTear } from '../ui/Ticket.tsx';
import { StruckStamp, useStampArt } from './PassportStampCollection.tsx';
import { visitorStamp } from './visitorStory.ts';
import { usePassportProjection, type UsePassportProjectionResult } from '../../hooks/usePassportProjection.ts';
import type {
  PassportStampView,
  PassportFeaturedJourneyView,
  PassportMemoryView,
  PlanProjection,
} from '../../services/passportProjection.ts';

import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import { offerPassportPlan } from '../../features/passport/passportPlanHandoff.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webName } from '../../lib/spokenOnWeb.ts'; import { PassportEmpty } from './PassportEmpty.tsx';
const COMPASS_ROUTE = '/(tabs)/ai';

// ── Small helpers ─────────────────────────────────────────────────────────────

function placeLabel(city: string | null, country: string | null): string | null {
  const parts = [city, country].filter((x): x is string => !!x && x.length > 0);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function planDates(plan: PlanProjection): string | null {
  const s = fmtMonthYear(plan.startDate);
  const e = fmtMonthYear(plan.endDate);
  if (s && e && s !== e) return `${s} to ${e}`;
  return s || e || null;
}

// ── Section shell ─────────────────────────────────────────────────────────────

function SectionHeader({ label }: { label: string }) {
  return <Text style={s.sectionLabel} accessibilityRole="header">{label}</Text>;
}

// ── Recent stamps (§3 · §12 verification-aware) ───────────────────────────────

function StampChip({ stamp }: { stamp: PassportStampView }) {
  const place = placeLabel(stamp.city, stamp.country);
  const name = stamp.name ?? place ?? 'Stamp';
  // A stamp named after its city needs only the country under it, and one without a picture has its name on it.
  const under = stamp.name && stamp.name === stamp.city ? stamp.country : place;
  // §12: only a server-confirmed 'verified' stamp gets the verified mark (StruckStamp draws it); a
  // decorative/reported stamp must never visually impersonate a verified one.
  const verified = stamp.verification === 'verified';
  const art = useStampArt({ ...visitorStamp(stamp, 0), earnedAt: stamp.earnedAt ?? '' });
  return (
    <View style={s.stampChip} accessibilityRole="image" accessibilityLabel={`${stamp.name ?? 'Stamp'}${place ? `, ${place}` : ''}`} accessibilityValue={spokenValue(verified && 'Verified')}>
      <StruckStamp art={art} size={124} />
      <Text style={s.stampName} numberOfLines={2}>{art.picture ? name : under ?? name}</Text>
      {art.picture && under && under !== name ? <Text style={s.stampPlace} numberOfLines={2}>{under}</Text> : null}
    </View>
  );
}

// ── Featured journey (§14) ────────────────────────────────────────────────────

function FeaturedJourneyCard({
  journey,
  isOwner,
}: {
  journey: PassportFeaturedJourneyView;
  isOwner: boolean;
}) {
  const place = placeLabel(journey.city, journey.country);
  // Journeys is an owner-only surface today; a viewer's card is display-only.
  const onPress = isOwner ? () => router.push('/passport/journeys' as never) : undefined;
  const Wrapper: any = onPress ? Pressable : View;
  return (
    <Wrapper
      style={onPress ? ({ pressed }: { pressed: boolean }) => pressed && s.pressed : undefined}
      onPress={onPress}
      testID="passport-preview-featured-journey"
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`Featured journey: ${journey.title}`} accessibilityValue={spokenValue([place, journey.durationLabel].filter(Boolean).join(', '))}
    >
      <CityPhoto city={journey.city} width={900} height={640} style={s.journey}>
        <Text style={s.journeyTitle} numberOfLines={3}>{journey.title}</Text>
        <Text style={s.journeySub} numberOfLines={2}>
          {[place, journey.durationLabel].filter(Boolean).join(' · ') || 'Featured journey'}
        </Text>
      </CityPhoto>
    </Wrapper>
  );
}

// ── Next trip (§16) ───────────────────────────────────────────────────────────

/** A trip that is still ahead, as the boarding pass it will be. */
function TripPass({ plan, tall }: { plan: PlanProjection; tall?: boolean }) {
  const place = placeLabel(plan.destinationCity, plan.destinationCountry);
  const dates = planDates(plan);
  const airport = cityCode(plan.destinationCity ?? plan.destinationCountry);
  return (
    <>
      {tall ? (
        <CityPhoto city={plan.destinationCity} width={900} height={560} style={s.passPhoto}>
          <Text style={s.journeyTitle} numberOfLines={2}>{plan.title}</Text>
          {place ? <Text style={s.journeySub} numberOfLines={2}>{place}</Text> : null}
        </CityPhoto>
      ) : (
        <View style={s.passBody}>
          <Text style={s.passTitle} numberOfLines={2}>{plan.title}</Text>
          {place ? <Text style={s.passSub} numberOfLines={2}>{place}</Text> : null}
        </View>
      )}
      <TicketTear ground={brand.paper} line={brand.onInk} />
      <View style={s.stub}>
        {airport ? <Text style={s.stubCode} maxFontSizeMultiplier={1.3}>{airport}</Text> : null}
        <Text style={s.stubDates}>{dates ?? 'Upcoming trip'}</Text>
        <ArrowUpRight size={24} strokeWidth={2.2} color={brand.paper} />
      </View>
    </>
  );
}

function NextTripCard({ plan }: { plan: PlanProjection }) {
  const place = placeLabel(plan.destinationCity, plan.destinationCountry);
  const dates = planDates(plan);
  return (
    <Pressable
      style={({ pressed }) => [s.pass, pressed && s.pressed]}
      onPress={() => router.push(`/trip/${plan.tripId}` as never)}
      testID="passport-preview-next-trip"
      accessibilityRole="button"
      accessibilityLabel={`Next trip: ${plan.title}${place ? `, ${place}` : ''}`} accessibilityValue={spokenValue(dates)}
    >
      <TripPass plan={plan} tall />
    </Pressable>
  );
}

// ── Memory thumb (§15) ────────────────────────────────────────────────────────

/** What a card and the opened memory call it, and where and when it was. */
function memoryWords(memory: PassportMemoryView) {
  const place = placeLabel(memory.city, memory.country);
  const title = memory.title || place || 'Memory';
  return { title, subtitle: [place !== title && place, fmtMonthYear(memory.earnedAt)].filter(Boolean).join(' · ') };
}

/** One permitted memory, opened. The previews, the visitor's Memories tab and the travel story all open this one. */
export function MemoryDetail({ memory, onClose: close }: { memory: PassportMemoryView; onClose: () => void }) {
  const { title, subtitle } = memoryWords(memory);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={s.memoryBackdrop} accessibilityViewIsModal onAccessibilityEscape={close}>
        <ScrollView keyboardShouldPersistTaps="handled" style={s.memoryCard} testID="passport-memory-detail">
          <Pressable accessibilityLabel="Close memory" accessibilityRole="button" onPress={close} style={({ pressed }) => [s.memoryClose, pressed && s.pressed]}>
            <Text style={s.memoryCloseText}>Close</Text>
          </Pressable>
          {memory.photoUrl && memoryCoverStill(memory.photoUrl).isVideo ? <SharedVideoPlayer uri={memory.photoUrl} style={s.memoryPhoto} /> : memory.photoUrl ? (
            <CachedImage source={{ uri: memory.photoUrl }} style={s.memoryPhoto} resizeMode="contain" fallbackLabel={title} />
          ) : null}
          <View style={s.memoryCaption}>
            <Text accessibilityRole="header" style={s.memoryHeading}>{title}</Text>
            {subtitle ? <Text style={s.memoryMeta}>{subtitle}</Text> : null}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function MemoryThumb({ memory }: { memory: PassportMemoryView }) {
  // Passport entries and journal memories have separate IDs and access rules.
  // Keep the detail tied to this permitted row so removing it closes the modal.
  const [open, setOpen] = React.useState(false);
  const { title } = memoryWords(memory);
  return (
    <>
      <Pressable style={({ pressed }) => [s.memoryThumb, pressed && s.pressed]} onPress={() => setOpen(true)}
        accessibilityRole="button" accessibilityLabel={`Memory: ${title}`}>
          {memory.photoUrl ? (
            <MemoryCover uri={memory.photoUrl} style={s.memoryImg}><CachedImage source={{ uri: memory.photoUrl }} style={s.memoryImg} fallbackLabel="" /></MemoryCover>
          ) : (
            <View style={[s.memoryImg, s.memoryImgEmpty]}><Camera size={36} strokeWidth={1.8} color={brand.orange} /></View>
          )}
          <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={s.memoryFoot} pointerEvents="none">
            <Text style={s.memoryTitle} numberOfLines={3}>{title}</Text>
          </LinearGradient>
      </Pressable>
      {open && <MemoryDetail memory={memory} onClose={() => setOpen(false)} />}
    </>
  );
}

// ── Main band ─────────────────────────────────────────────────────────────────

export interface PassportHomePreviewsProps {
  /** The traveler whose Passport Home this is (owner id, or the viewed id). */
  userId: string | null | undefined;
  isOwner: boolean;
  /** Legacy input ignored. Only the current projection can supply a name. */
  otherName?: string | null;
  /**
   * Shared/injected projection. When provided, the internal fetch is skipped
   * (pass this from a parent that already loaded the aggregate, or from a test).
   */
  hookOverride?: UsePassportProjectionResult;
  /**
   * The page tells the travel story too. Its stamps, next trip and memories are the same ones, so the band leaves them
   * to the story and keeps what only it has: the plan, what the two share, and the featured journey.
   */
  besideStory?: boolean;
}

export function PassportHomePreviews({
  userId,
  isOwner,
  hookOverride,
  besideStory = false,
}: PassportHomePreviewsProps) {
  'use no memo'; // Only self-fetch when no projection was handed in (avoids a double request in
  // the viewer screen, and keeps injected-data tests off the network).
  const internal = usePassportProjection(hookOverride ? null : userId);
  const hook = hookOverride ?? internal;
  const data = hook.data;

  // Fail soft: nothing to preview → render nothing (never disrupts the page).
  if (!data || data.restricted || data.userId !== userId || data.identity.userId !== data.userId) return null;

  const stamps = besideStory ? [] : data.recentStamps.slice(0, 8);
  const memories = besideStory ? [] : data.memories.slice(0, 8);
  const nextTrip = besideStory ? null : data.upcomingPlans[0] ?? null;
  const featured = data.featuredJourney;
  const canMakePlan = !isOwner && data.actions.can_make_plan === true;
  const showSharedContext = !isOwner;
  const sc = data.sharedContext; const together = sc && sc.factCount > 0 ? sc.summaryLabel : 'See what you could do', shares = sc?.facts[0]?.label || 'What you share, and things to do together';

  // Owner with no previewable content yet → render nothing rather than an empty
  // shell (the owner's full sections/tabs live below).
  const hasAnyContent =
    stamps.length > 0 || memories.length > 0 || !!nextTrip || !!featured;
  if (isOwner && !hasAnyContent) return null;

  const operator = captureObservedOwnerSnapshot();

  function openMakeAPlan(): void {
    if (!canMakePlan || !operator?.isCurrent()) return;
    const passportPlan = offerPassportPlan(operator, data!.userId, data!.identity.name);
    if (passportPlan) router.push({ pathname: COMPASS_ROUTE, params: { passportPlan } } as never);
  }

  function openSharedContext(): void {
    if (!operator?.isCurrent()) return;
    router.push(`/passport/shared-context?userId=${encodeURIComponent(data!.userId)}` as never);
  }

  return (
    <View style={s.root} testID="passport-home-previews">
      {/* ── Viewer primary action: Make a Plan (§18) ── */}
      {canMakePlan ? (
        <Pressable
          style={({ pressed }) => [s.makePlanBtn, pressed && s.pressed]}
          onPress={openMakeAPlan}
          testID="passport-make-a-plan"
          accessibilityRole="button"
          accessibilityLabel="Make a plan"
        >
          <CompassIcon size={20} strokeWidth={2.2} color={brand.paper} />
          <Text style={s.makePlanText}>Make a Plan</Text>
        </Pressable>
      ) : null}

      {/* ── YOU TWO — Shared Context entry (§17) ── */}
      {showSharedContext ? (
        <Pressable
          style={({ pressed }) => [s.youTwoCard, pressed && s.pressed]}
          onPress={openSharedContext}
          testID="passport-shared-context-entry"
          accessibilityRole="button"
          accessibilityLabel={`You two, ${together}`} accessibilityValue={spokenValue(shares)} {...webName(`You two, ${together}`, shares)}
        >
          <View style={s.youTwoIcon}>
            <View style={StyleSheet.absoluteFill}><TicketShape width={58} height={42} tilted /></View>
            <View style={s.overTicket}><Users size={23} strokeWidth={2.2} color={brand.ink} /></View>
          </View>
          <View style={s.youTwoText}>
            <Text style={s.youTwoLabel}>You two</Text>
            <Text style={s.youTwoTitle}>
              {together}
            </Text>
            <Text style={s.youTwoSub}>
              {shares}
            </Text>
          </View>
          <ArrowUpRight size={22} strokeWidth={2.2} color={brand.onInk} />
        </Pressable>
      ) : null}

      {/* ── Recent stamps (§3) ── */}
      {stamps.length > 0 ? (
        <View testID="passport-preview-stamps" style={s.section}>
          <SectionHeader label="Recent stamps" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.bleed} contentContainerStyle={s.hstrip}>
            {stamps.map((st, i) => (
              <StampChip key={`${st.name ?? 'stamp'}-${i}`} stamp={st} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* ── Featured journey (§14) ── */}
      {featured ? (
        <View style={s.section}>
          <SectionHeader label="Featured journey" />
          <FeaturedJourneyCard journey={featured} isOwner={isOwner} />
        </View>
      ) : null}

      {/* ── Next trip (§16) ── */}
      {nextTrip ? (
        <View style={s.section}>
          <SectionHeader label="Next trip" />
          <NextTripCard plan={nextTrip} />
        </View>
      ) : null}

      {/* ── Memories (§15) ── */}
      {memories.length > 0 ? (
        <View testID="passport-preview-memories" style={s.section}>
          <SectionHeader label="Memories" />
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={s.bleed} contentContainerStyle={s.hstrip}>
            {memories.map((m) => (
              <MemoryThumb key={m.id} memory={m} />
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

// ── Viewer Memories/Plans lists (F3) ──────────────────────────────────────────
//
// The public-passport tabs previously hardcoded empty Memories/Plans. That is a
// GAP, not privacy-correctness: the /projection aggregate already returns the
// items THIS viewer is permitted to see (per-item memory visibility §15;
// per-plan visibility §16 / TABLE 24, which defaults Plans to private/followers).
// These read-only lists render exactly those permitted items — so a permitted
// viewer (follower/crew) sees content, and an unpermitted/public viewer gets a
// clear empty state because the server returned nothing, not because the client
// dropped it.

export function PassportViewerMemoriesList({
  memories,
  loading, onRetry,
}: {
  memories: PassportMemoryView[];
  loading?: boolean; /** Given when they could not be read: that is not "none". */ onRetry?: () => void;
}) {
  if (loading && memories.length === 0) {
    return <View style={s.listCenter}><ActivityIndicator accessible accessibilityLabel="Loading memories" color={brand.ink} /></View>;
  }
  if (onRetry && memories.length === 0) return <ListUnread title="Memories didn't load" onRetry={onRetry} />;
  if (memories.length === 0) {
    return (
      <View style={s.listEmpty} testID="viewer-memories-empty">
        <View style={s.listEmptyMark}><TicketShape width={68} height={50} tilted /><View style={s.listEmptyIcon}><Camera size={26} strokeWidth={2.1} color={brand.ink} /></View></View>
        <Text style={s.listEmptyTitle}>No memories to show</Text>
        <Text style={s.listEmptySub}>
          Only memories this traveler has shared with you appear here.
        </Text>
      </View>
    );
  }
  return (
    <View style={s.memoryGrid} testID="viewer-memories-list">
      {memories.map((m) => (
        <View key={m.id} style={s.memoryGridItem}>
          <MemoryThumb memory={m} />
        </View>
      ))}
    </View>
  );
}

export function PassportViewerPlansList({
  plans,
  loading, onRetry,
}: {
  plans: PlanProjection[];
  loading?: boolean; /** Given when they could not be read: that is not "none". */ onRetry?: () => void;
}) {
  if (loading && plans.length === 0) {
    return <View style={s.listCenter}><ActivityIndicator accessible accessibilityLabel="Loading plans" color={brand.ink} /></View>;
  }
  if (onRetry && plans.length === 0) return <ListUnread title="Plans didn't load" onRetry={onRetry} />;
  if (plans.length === 0) {
    return (
      <View style={s.listEmpty} testID="viewer-plans-empty">
        <View style={s.listEmptyMark}><TicketShape width={68} height={50} tilted /><View style={s.listEmptyIcon}><CalendarClock size={26} strokeWidth={2.1} color={brand.ink} /></View></View>
        <Text style={s.listEmptyTitle}>No upcoming plans to show</Text>
        <Text style={s.listEmptySub}>
          Plans are private by default. You&apos;ll see the ones this traveler shares with you.
        </Text>
      </View>
    );
  }
  return (
    <View style={s.planList} testID="viewer-plans-list">
      {plans.map((plan) => {
        const place = placeLabel(plan.destinationCity, plan.destinationCountry);
        const dates = planDates(plan);
        return (
          <Pressable
            key={plan.tripId}
            style={({ pressed }) => [s.pass, pressed && s.pressed]}
            onPress={() => router.push(`/trip/${plan.tripId}` as never)}
            accessibilityRole="button"
            accessibilityLabel={`Plan: ${plan.title}${place ? `, ${place}` : ''}`} accessibilityValue={spokenValue(dates)}
          >
            <TripPass plan={plan} />
          </Pressable>
        );
      })}
    </View>
  );
}

function ListUnread({ title, onRetry }: { title: string; onRetry: () => void }) {
  return <PassportEmpty icon={CloudOff} title={title} body="Check your connection and try again." action={{ label: 'Try again', onPress: onRetry }} testID="viewer-list-unread" />;
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { paddingHorizontal: 16, paddingTop: 12, gap: 12 },
  section: { gap: 14, marginTop: 20 },
  sectionLabel: { ...voice.section, color: brand.ink, marginHorizontal: 4 },
  // A rail runs to both edges of the page and starts in line with the heading.
  bleed: { marginHorizontal: -16 },
  hstrip: { gap: 10, paddingHorizontal: 16 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },

  // Make a Plan
  makePlanBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 9, minHeight: 54, paddingVertical: 14, paddingHorizontal: 20, borderRadius: 27,
    backgroundColor: brand.ink,
  },
  makePlanText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },

  // You two
  youTwoCard: {
    flexDirection: 'row', alignItems: 'center', gap: 18,
    backgroundColor: brand.ink, borderRadius: corner.card, padding: 22,
  },
  youTwoIcon: { width: 58, height: 42, alignItems: 'center', justifyContent: 'center' },
  overTicket: { zIndex: 1 },
  youTwoText: { flex: 1, gap: 2 },
  youTwoLabel: { ...voice.print, fontSize: 13, color: brand.accent },
  youTwoTitle: { ...voice.card, color: brand.paper },
  youTwoSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },

  // Featured journey
  journey: { minHeight: 230, borderRadius: corner.card, justifyContent: 'flex-end', padding: 20, gap: 3 },
  journeyTitle: { ...voice.section, color: brand.paper },
  journeySub: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },

  // A trip as a boarding pass
  pass: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  passPhoto: { minHeight: 170, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8, gap: 2 },
  passBody: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 4, gap: 3 },
  passTitle: { ...voice.card, color: brand.paper },
  passSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
  stub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingTop: 2, paddingBottom: 18 },
  stubCode: { ...voice.code, color: brand.orange },
  stubDates: { ...voice.button, color: brand.paper, flex: 1, minWidth: 100 },

  // Stamps
  stampChip: { width: 124, gap: 2, paddingTop: 8 },
  stampName: { ...voice.button, fontSize: 15, lineHeight: 18, color: brand.ink, marginTop: 6, marginLeft: 4 },
  stampPlace: { ...voice.print, color: brand.secondary, marginLeft: 4 },

  // A memory is its photograph, with its name on it
  memoryThumb: { width: 156, height: 204, borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.ink },
  memoryImg: { width: '100%', height: '100%' },
  memoryImgEmpty: { backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center', paddingBottom: 40 },
  memoryFoot: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: 14 },
  memoryTitle: { ...voice.button, lineHeight: 19, color: brand.paper },

  memoryBackdrop: {
    flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16,
    backgroundColor: 'rgba(20,20,22,0.78)',
  },
  memoryCard: {
    width: '100%', maxWidth: 480, maxHeight: '88%', flexGrow: 0,
    borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.paper,
  },
  memoryClose: { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, margin: 12, borderRadius: 22, backgroundColor: brand.ink },
  memoryCloseText: { ...voice.button, fontSize: 15, color: brand.paper },
  memoryPhoto: { width: '100%', aspectRatio: aspect.square, backgroundColor: brand.ink },
  memoryCaption: { padding: 22, gap: 4 },
  memoryHeading: { ...voice.section, color: brand.ink },
  memoryMeta: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },

  // Viewer lists
  listCenter: { paddingVertical: 48, alignItems: 'center' },
  listEmpty: { marginHorizontal: 16, padding: 24, paddingTop: 30, gap: 4, borderRadius: corner.card, backgroundColor: brand.ink, alignItems: 'flex-start' },
  listEmptyMark: { width: 68, height: 50, marginBottom: 18 },
  listEmptyIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  listEmptyTitle: { ...voice.card, color: brand.paper },
  listEmptySub: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.onInk },
  memoryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingTop: 8 },
  memoryGridItem: {},
  planList: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
});
