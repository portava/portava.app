import React, { useState, useEffect, useCallback, useRef } from 'react'; import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import {
  View, Text, Pressable, StyleSheet, Alert, useWindowDimensions,
} from 'react-native';
import { PhotoScroll } from '../../../src/components/ui/DarkPage.tsx';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, ArrowRight, BadgeCheck, Bookmark, CalendarClock, Check, ChevronDown, ChevronUp, Flag, MapPin, Minus, ShieldCheck, Star,
} from 'lucide-react-native';
import { StampButton } from '../../../src/components/stamps/StampButton';
import { avatar, dot } from '../../../src/theme/tokens';
import { brand, corner, displayText, voice } from '../../../src/theme/brand.ts';
import { ErrorState } from '../../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { TicketTear } from '../../../src/components/ui/Ticket.tsx';
import { TiltHeading } from '../../../src/components/ui/TiltHeading.tsx';
import { BuddyPortrait, groundOf, nameOf, ratingOf } from '../../../src/components/rentBuddy/BuddyPortrait.tsx';
import { PhotoShade } from '../../../src/components/events/PhotoShade.tsx';
import { widthOf } from '../../../src/components/rentBuddy/widthOf.ts';
import { Big, DayBlock, PAD, Section, Words, aboveBar, column, lastWord, lineSize, roomFor } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import {
  getBuddyProfile, saveBuddy, unsaveBuddy, getBuddyReviews, getBuddyBlockedDates,
  type BuddyProfile as BuddyProfileType,
  type BuddyPackage, type BuddyAddon, type BuddyReview, type BuddyAvailability,
  type BuddyBlockedRange,
} from '../../../src/services/rentABuddy';
import { READ_ANSWER_MS } from '../../../src/lib/answerWithin.ts';
import { bookingErrorCopy, changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { ReportSheet } from '../../../src/components/ReportSheet';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStickyBarInset } from '../../../src/hooks/useBottomInset';
import { useSession } from '../../../src/context/SessionContext';
import { UserOverflowMenu } from '../../../src/components/interaction/UserOverflowMenu';
import { MeetupAreaPreview } from '../../../src/components/location/MeetupAreaPreview';
import { formatAwayRange, upcomingAwayRanges } from '../../../src/lib/awayDates';
import { formatISODay } from '../../../src/lib/dateTime/formatters';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';
import { webState } from '../../../src/lib/spokenOnWeb.ts';

const firstName = (name: string) => name.trim().split(/\s+/)[0]!;

function Stars({ rating, size }: { rating: number; size: number }) {
  return (
    <View accessible accessibilityLabel={`${rating} out of 5 stars`} style={{ flexDirection: 'row', gap: 3 }}>
      {[1, 2, 3, 4, 5].map(i => (
        <Star key={i} size={size} strokeWidth={2.2} color={i <= rating ? brand.orange : '#A9A9B1'} fill={i <= rating ? brand.orange : 'none'} />
      ))}
    </View>
  );
}

function ReviewSection({ buddyId, initialReviews, total, avgRating }: {
  buddyId: string;
  initialReviews: BuddyReview[];
  total: number;
  avgRating: number;
}) {
  const [reviews, setReviews] = useState(initialReviews);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(initialReviews.length < total);
  const [failed, setFailed] = useState(false);

  const loadMore = async () => {
    setLoading(true);
    const next = page + 1;
    const res = await getBuddyReviews(buddyId, next);
    setLoading(false);
    setFailed(!res.ok);
    if (!res.ok) return;
    setReviews(prev => [...prev, ...res.data.reviews]);
    setPage(next);
    setHasMore(reviews.length + res.data.reviews.length < res.data.total);
  };

  return (
    <Section title="Reviews" style={styles.farther} right={
      <Text style={styles.reviewsAvg}>
        {avgRating > 0 ? `${avgRating.toFixed(1)} from ` : ''}{total} {total === 1 ? 'review' : 'reviews'}
      </Text>
    }>
      {reviews.map((r, i) => (
        <View key={r.id} style={[styles.review, i === 0 && !!r.body && styles.reviewFirst]}>
          {r.body ? <Text style={[styles.reviewBody, i === 0 && styles.reviewBodyFirst]}>{r.body}</Text> : null}
          <View style={styles.reviewFoot}>
            <Stars rating={r.rating} size={16} />
            <Text style={styles.reviewDate}>{new Date(r.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
          </View>
        </View>
      ))}
      {failed && <Words as="danger" accessibilityRole="alert">More reviews could not be loaded. Please try again.</Words>}
      {hasMore && (
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [styles.button, styles.quiet, loading && { opacity: 0.5 }, pressed && styles.pressed]}
          onPress={loadMore}
          disabled={loading}
        >
          <Text style={styles.buttonText}>{loading ? 'Loading…' : `Load more reviews (${total - reviews.length} remaining)`}</Text>
        </Pressable>
      )}
    </Section>
  );
}

/** A plan of the Buddy as a ticket: what it is called, how long, for how many and the price. Open, it shows the way through the day. */
function PackageCard({ pkg, open, onBook }: { pkg: BuddyPackage; /** The first one shows right away what a day could look like. */ open: boolean; onBook: () => void }) {
  const [expanded, setExpanded] = useState(open);
  const stops = pkg.stops ?? [];
  const Turn = expanded ? ChevronUp : ChevronDown;
  return (
    <View style={styles.ticket}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} {...webState({ expanded })} onPress={() => setExpanded(e => !e)} style={({ pressed }) => [styles.pkgHeader, pressed && { opacity: 0.85 }]}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={styles.pkgTitle}>{pkg.title}</Text>
          <Text style={styles.pkgMeta}>{pkg.durationH}h · Up to {pkg.maxGroup} people</Text>
        </View>
        <View style={styles.pkgTurn}><Turn size={21} strokeWidth={2.4} color={brand.paper} /></View>
      </Pressable>
      {expanded && (pkg.description || stops.length > 0) ? (
        <View style={styles.pkgBody}>
          {pkg.description ? <Text style={styles.pkgDesc}>{pkg.description}</Text> : null}
          {stops.length > 0 && (
            <View style={styles.stops}>
              {stops.map((stop, i) => (
                <View key={i} style={styles.stop}>
                  <View style={styles.stopRail}>
                    <View style={styles.stopDot} />
                    {i < stops.length - 1 && <View style={styles.stopLine} />}
                  </View>
                  <Text style={styles.stopText}>{stop}</Text>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}
      <TicketTear ground={brand.paper} line="#6B6B73" />
      <View style={styles.pkgStub}>
        <Big most={36} inset={4 * PAD} style={styles.pkgPrice}>{dollarsText(pkg.priceUsd)}</Big>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.button, styles.pkgBook, pressed && styles.pressed]} onPress={onBook}>
          <Text style={styles.buttonText}>Book This Package</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function BuddyProfileScreen() {
  const { userId } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  return <BuddyDetails key={JSON.stringify([id, userId])} id={id} userId={userId} />;
}

function BuddyDetails({ id, userId }: { id: string; userId: string | null }) {
  'use no memo';
  const insets = useSafeAreaInsets();
  const { inset: barInset, onBarLayout } = useStickyBarInset(88);
  const { height: windowHeight, width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const [wordsHeight, setWordsHeight] = useState(260);
  const [data, setData] = useState<{
    buddy: BuddyProfileType | null;
    packages: BuddyPackage[];
    addons: BuddyAddon[];
    availability: BuddyAvailability[];
    reviews: BuddyReview[];
    savedByMe: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [savingToggle, setSavingToggle] = useState(false);
  const [blockedRanges, setBlockedRanges] = useState<BuddyBlockedRange[]>([]);
  const [reportSheetVisible, setReportSheetVisible] = useState(false);

  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    setBlockedRanges([]);
    // Vacation dates are supplementary. A slow calendar should not hide the profile.
    void getBuddyBlockedDates(id).then(result => {
      if (request.current === current && result.ok) setBlockedRanges(result.data.blocked);
    }).catch(() => { /* Calendar unavailable. Booking still checks dates on the server. */ });
    try {
      const deadline = Date.now() + READ_ANSWER_MS;
      let res = await getBuddyProfile(id);
      if (request.current !== current) return;
      // A fast network failure may retry once, within the original read deadline.
      const remaining = deadline - Date.now();
      if (!res.ok && noReply(res) && remaining > 0) res = await getBuddyProfile(id, remaining);
      if (request.current !== current) return;
      if (!res.ok) { setError(bookingErrorCopy(res.error, 'Please try again.')); return; }
      setData(res.data);
      setSaved(res.data.savedByMe);
    } catch {
      if (request.current === current) setError('Please try again.');
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  // A slow block can finish after the traveler has moved on. Replacing the route then would
  // take them off whatever screen they are using, so wait until they come back here.
  const inFront = useRef(false);
  const blockedWhileAway = useRef(false);
  const leaveAfterBlock = useCallback(() => {
    if (inFront.current) router.replace({ pathname: '/(rent-a-buddy)/' as any, params: { afterBlock: '1' } });
    else blockedWhileAway.current = true;
  }, []);
  useFocusEffect(useCallback(() => {
    inFront.current = true;
    if (blockedWhileAway.current) leaveAfterBlock();
    return () => { inFront.current = false; };
  }, [leaveAfterBlock]));

  const toggleSave = async () => {
    if (savingToggle) return;
    setSavingToggle(true);
    const fn = saved ? unsaveBuddy : saveBuddy;
    const res = await fn(id);
    if (res.ok) setSaved(s => !s);
    else {
      // Without an answer the button shows what the server holds, where that can be read.
      const now = noReply(res) ? await getBuddyProfile(id) : null;
      if (now?.ok) setSaved(now.data.savedByMe);
      else Alert.alert(...changeNotice(res, 'Could not save', 'Please try again.', REPEAT_IS_SAFE));
    }
    setSavingToggle(false);
  };

  if (loading) return (
    <View style={styles.page}>
      <BuddyPageHeader quiet title="Buddy profile" />
      <View style={[column, { flex: 1, paddingHorizontal: PAD, paddingTop: 12, gap: 18 }]}>
        <ShimmerBox width="100%" height={Math.round(windowHeight * 0.42)} borderRadius={corner.card} />
        <ShimmerBox width="72%" height={46} borderRadius={16} />
        <ShimmerBox width="44%" height={46} borderRadius={16} />
        <Words as="quiet" accessibilityRole="progressbar">Loading Buddy profile…</Words>
      </View>
    </View>
  );
  if (error || !data?.buddy) return (
    <View style={styles.page}>
      <BuddyPageHeader quiet title="Buddy profile" />
      <ErrorState message={`Couldn't load profile. ${error ?? 'Profile not found'}`} onRetry={load} />
    </View>
  );

  const buddy = data.buddy;
  const mine = !!userId && buddy.userId === userId;
  const avgRating = buddy.averageRating ?? 0;
  const upcomingAway = upcomingAwayRanges(blockedRanges);
  const hourly = buddy.hourlyRateUsd != null ? `${dollarsText(buddy.hourlyRateUsd)}/hr` : null;
  const name = nameOf(buddy), called = lastWord(name), rating = ratingOf(buddy), look = groundOf(buddy.id);
  // Without a photograph the ground is a colour, and the words on it take the ones that are read there.
  const photo = !!buddy.coverPhotoUrl, words = photo ? brand.paper : look.words;
  const hanging = photo || look.ground === brand.ink ? brand.accent : look.ground === brand.orange ? brand.ink : brand.strong;
  const nameSize = lineSize([called.lead ?? '', called.accent], width - 2 * PAD - 4, fontScale, 88, 32);
  const heroHeight = Math.max(420, Math.min(620, Math.round(windowHeight * 0.64)));
  const trust = buddy.trustScore ?? null; // only the server's score, never one worked out here

  return (
    <View style={styles.page}>
      <PhotoScroll photoHeight={heroHeight} style={aboveBar(barInset)} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: barInset }}>
        <View style={column} onLayout={widthOf(setWidth)}>
        {/* Hero */}
        <View style={[styles.hero, { minHeight: heroHeight }]}>
          {/* Their letter, where there is no photograph, stands between the buttons and the name and never under either */}
          <BuddyPortrait buddy={buddy} letter={Math.round(Math.max(70, Math.min(width * 0.6, heroHeight - insets.top - 64 - wordsHeight) * 0.96))} below={wordsHeight - insets.top - 64} />
          {photo && <PhotoShade shade="hero" />}
          {/* Nav overlay */}
          <View style={[styles.heroNav, { paddingTop: insets.top + 10 }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]} hitSlop={6}
              onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}
            >
              <ArrowLeft size={22} strokeWidth={2.4} color={brand.paper} />
            </Pressable>
            <View style={{ flex: 1 }} />
            <StampButton
              entityType="buddy_profile"
              entityId={buddy.userId}
              // The page's own answer has no stamp state, so the button
              // reads the count and the viewer's stamp itself.
              iconSize={20}
              tone="onDark"
              style={styles.navBtn}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={saved ? 'Remove saved Buddy' : 'Save Buddy'}
              style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]} hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
              onPress={toggleSave}
            >
              <Bookmark size={21} strokeWidth={2.3} color={saved ? brand.orange : brand.paper} fill={saved ? brand.orange : 'none'} />
            </Pressable>
            <View style={styles.navBtn}>
              <UserOverflowMenu
                userId={buddy.userId}
                displayName={buddy.displayName ?? 'Local Buddy'}
                onBlockSuccess={leaveAfterBlock}
                iconColor={brand.paper}
              />
            </View>
          </View>

          {/* Hero info */}
          <View style={styles.heroInfo} onLayout={e => { if (e.nativeEvent.layout.height > 0) setWordsHeight(e.nativeEvent.layout.height); }}>
            <TiltHeading lead={called.lead} accent={called.accent} size={nameSize} label={name} color={words} accentColor={hanging} />
            {buddy.tagline ? <Text style={[styles.tagline, { color: words }]}>“{buddy.tagline}”</Text> : null}
            <View style={styles.heroPlace}>
              <MapPin size={18} strokeWidth={2.4} color={words} />
              <Text style={[styles.heroCity, { color: words }]}>{buddy.city}{buddy.country ? `, ${buddy.country}` : ''}</Text>
            </View>
          </View>
        </View>

        {/* What decides: how others rate them, how fast they answer, whether they were checked, what they speak */}
        <View style={styles.facts}>
          <View style={[styles.fact, { flexBasis: 130 * Math.max(1, fontScale) }]} accessible accessibilityLabel={rating ? `Rated ${rating.stars} from ${buddy.reviewCount} ${buddy.reviewCount === 1 ? 'review' : 'reviews'}` : 'No rating yet'}>
            {rating && (
              <View style={styles.factTop}>
                <Text style={styles.factNumber}>{rating.stars}</Text>
                <Star size={25} strokeWidth={2.2} color={brand.orange} fill={brand.orange} />
              </View>
            )}
            <Text style={rating ? styles.factWord : styles.factLine}>{buddy.reviewCount > 0 ? `${buddy.reviewCount} ${buddy.reviewCount === 1 ? 'review' : 'reviews'}` : 'No reviews yet'}</Text>
          </View>
          <View style={[styles.fact, { flexBasis: 130 * Math.max(1, fontScale) }]}>
            {buddy.responseTimeH != null ? (
              <><Text style={styles.factNumber}>~{buddy.responseTimeH}h</Text><Text style={styles.factWord}>reply</Text></>
            ) : <Text style={styles.factLine}>Response varies</Text>}
          </View>
        </View>
        <View style={styles.plain}>
          <View style={styles.plainRow}>
            {buddy.verified ? <BadgeCheck size={27} strokeWidth={2.2} color={brand.paper} fill={brand.ink} /> : <Minus size={25} strokeWidth={2.6} color={brand.secondary} />}
            <Text style={[styles.factLine, !buddy.verified && { color: brand.secondary }]}>{buddy.verified ? 'Verified' : 'Unverified'}</Text>
          </View>
          {buddy.languages.length > 0 && <Text style={styles.factLine}>Speaks {buddy.languages.join(', ')}</Text>}
          {buddy.categories.length > 0 && (
            <View style={styles.services}>
              {buddy.categories.map(cat => (
                <View key={cat} style={styles.service}><Text style={styles.serviceText}>{buddyServiceName(cat)}</Text></View>
              ))}
            </View>
          )}
        </View>

        {/* Bio */}
        {buddy.bio ? <Section style={{ marginTop: 28 }}><Words as="lead">{buddy.bio}</Words></Section> : null}

        {/* Packages */}
        {data.packages.length > 0 && (
          <Section style={styles.farther}>
            <TiltHeading lead="A plan with" accent={firstName(name)} size={lineSize(['A plan with', firstName(name)], width - 2 * PAD, fontScale, 50, 30)} accentColor={brand.strong} label={`Packages of ${name}`} />
            <View style={{ gap: 14 }}>
              {data.packages.map((pkg, i) => (
                <PackageCard
                  key={pkg.id}
                  pkg={pkg}
                  open={i === 0}
                  onBook={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: buddy.id, packageId: pkg.id } })}
                />
              ))}
            </View>
          </Section>
        )}

        {/* Add-ons */}
        {data.addons.length > 0 && (
          <Section title="Add-ons">
            {data.addons.map(addon => (
              <View key={addon.id} style={styles.addon}>
                <View style={{ flex: 1 }}>
                  <Words as="strong">{addon.title}</Words>
                  {addon.description ? <Words as="quiet">{addon.description}</Words> : null}
                </View>
                <Text style={styles.addonPrice}>+{dollarsText(addon.priceUsd)}</Text>
              </View>
            ))}
          </Section>
        )}

        {/* Availability calendar */}
        {(data.availability.length > 0 || upcomingAway.length > 0) && (
          <Section title="Availability">
            {data.availability.length > 0 && (
              <View style={styles.days}>
                {data.availability.slice(0, 14).map(av => {
                  const hour = av.isAvailable && av.timeSlots.length > 0 ? av.timeSlots[0] : null;
                  return (
                    <View key={av.id} accessible accessibilityLabel={[formatISODay(av.date, 'en', { weekday: 'long', month: 'long', day: 'numeric' }), av.isAvailable ? 'available' : 'not available', hour && `from ${hour}`].filter(Boolean).join(', ')}
                      style={!av.isAvailable && styles.dayOff}>
                      <DayBlock date={av.date} tone={av.isAvailable ? 'ink' : 'soft'} below={hour} />
                    </View>
                  );
                })}
              </View>
            )}
            {upcomingAway.map(r => (
              <Words key={r.id} as="strong" style={{ color: '#5E5E65' }}>Away {formatAwayRange(r)}</Words>
            ))}
          </Section>
        )}

        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.compare, pressed && styles.pressed]} onPress={() => router.push({
          pathname: '/(rent-a-buddy)/appointments' as any, params: { market: buddy.city, buddyId: buddy.id },
        })}>
          <CalendarClock size={25} strokeWidth={2.2} color={brand.ink} />
          <Text style={styles.compareText}>Compare appointment times for this Buddy</Text>
          <ArrowRight size={21} strokeWidth={2.3} color={brand.ink} />
        </Pressable>

        {/* Reviews */}
        {data.reviews.length > 0 && (
          <ReviewSection
            buddyId={buddy.id}
            initialReviews={data.reviews}
            total={buddy.reviewCount}
            avgRating={avgRating}
          />
        )}

        {/* Trust Score */}
        <View style={styles.trust}>
          <View style={styles.trustTop}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 78 * Math.max(1, fontScale) }}>
              <Text accessibilityRole="header" style={styles.trustTitle}>Trust Score</Text>
              {buddy.trustLabel ? <Text style={styles.trustLabel}>{buddy.trustLabel}</Text> : null}
            </View>
            {trust == null ? <Text style={styles.trustNone}>There is no score to show for {name} here.</Text> : <View style={styles.trustNumbers} accessible accessibilityLabel={`${trust} out of 100`}>
              <Big most={76} inset={4 * PAD + 70} style={styles.trustNumber}>{String(trust)}</Big>
              <Text style={styles.trustOf}>/ 100</Text>
            </View>}
          </View>
          <View style={styles.trustFactors}>
            {buddy.trustScoreBreakdown?.factors.map(f => {
              const positive = f.maxPoints > 0;
              const earned = positive ? f.points > 0 : f.points < 0;
              return (
                <View key={f.key} style={{ gap: 7 }}>
                  <View style={styles.trustFactor}>
                    <Text style={[styles.trustFactorText, !earned && positive && { color: brand.onInk }]}>{f.label}</Text>
                    {f.points !== 0 ? (
                      <Text style={[styles.trustFactorPts, !positive && { color: brand.accent }]}>
                        {f.points > 0 ? `+${f.points}` : `${f.points}`}
                      </Text>
                    ) : null}
                  </View>
                  {positive && (
                    <View style={styles.bar} aria-hidden importantForAccessibility="no-hide-descendants">
                      <View style={[styles.barDone, { width: `${Math.max(0, Math.min(100, (f.points / f.maxPoints) * 100))}%` }]} />
                    </View>
                  )}
                </View>
              );
            }) ?? (
              // Fallback when breakdown is absent (API didn't return it yet)
              [
                { label: buddy.verified ? 'ID verified' : 'ID not verified', ok: buddy.verified },
                { label: `${buddy.reviewCount} ${buddy.reviewCount === 1 ? 'review' : 'reviews'}`, ok: buddy.reviewCount > 0 },
                { label: avgRating > 0 ? `${avgRating.toFixed(1)} average rating` : 'No average rating yet', ok: avgRating >= 4.0 },
              ].map(f => (
                <View key={f.label} style={styles.trustFactor}>
                  {f.ok ? <Check size={20} strokeWidth={2.8} color={brand.accent} /> : <Minus size={20} strokeWidth={2.4} color={brand.onInk} />}
                  <Text style={[styles.trustFactorText, !f.ok && { color: brand.onInk }]}>{f.label}</Text>
                </View>
              ))
            )}
          </View>
        </View>

        {/* Meetup guidance */}
        <Section title="Public meetup locations" style={styles.farther}>
          {buddy.meetupBaseLat != null && buddy.meetupBaseLng != null && (
            <MeetupAreaPreview lat={buddy.meetupBaseLat} lng={buddy.meetupBaseLng} />
          )}
          <Words>
            All first meetups must take place in a busy, well-lit public space of your choosing: a hotel lobby, busy café, or transit hub. Never agree to a private location for your first meeting.
          </Words>
        </Section>

        {/* Safety notice */}
        <View style={styles.safety}>
          <ShieldCheck size={27} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.safetyTitle}>Safety-first meetups</Text>
            <Words>
              Every meetup has to start in a public place. You set the boundaries.
            </Words>
          </View>
        </View>

        {/* Report listing */}
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [styles.reportRow, pressed && styles.pressed]}
          onPress={() => setReportSheetVisible(true)}
        >
          <Flag size={17} strokeWidth={2.2} color={brand.secondary} />
          <Text style={styles.reportText}>Report this listing</Text>
        </Pressable>
        </View>
      </PhotoScroll>

      {/* Report listing sheet */}
      <ReportSheet
        visible={reportSheetVisible}
        onClose={() => setReportSheetVisible(false)}
        subjectType="buddy_listing"
        subjectId={buddy.id}
        subjectUserId={buddy.userId}
        subjectName={buddy.displayName ?? 'Local Buddy'}
      />

      {/* Sticky Book */}
      <View style={[styles.foot, { paddingBottom: insets.bottom + 12 }]} onLayout={onBarLayout}>
        <View style={[column, styles.footRow]}>
          <View style={[styles.footPrice, fontScale > 1.3 ? styles.footPriceWide : hourly != null && { minWidth: roomFor(hourly, 28, fontScale) }]}>
            <Text style={styles.priceLabel}>Starting from</Text>
            <Text style={[styles.priceValue, hourly == null ? styles.priceWords : displayText(lineSize([hourly], width - 2 * PAD, fontScale, 28, 14))]}>
              {hourly ?? 'Price on request'}
            </Text>
          </View>
          <Pressable
            style={({ pressed }) => [styles.button, styles.book, pressed && styles.pressed]}
            accessibilityRole="button"
            onPress={() => router.push(mine ? '/(rent-a-buddy)/buddy-dashboard' as any : { pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: buddy.id } })}
          >
            <Text style={styles.bookText}>{mine ? 'Your dashboard' : 'Book Now'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  farther: { marginTop: 52 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },

  hero: { overflow: 'hidden', justifyContent: 'space-between', borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card, backgroundColor: brand.ink },
  heroNav: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: PAD },
  navBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.82)' }, // dark enough for the orange marks (saved, stamped) on the tint too
  heroInfo: { paddingHorizontal: PAD, paddingTop: 60, paddingBottom: 26, gap: 10 },
  tagline: { fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: -0.5 },
  heroPlace: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroCity: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, flexShrink: 1 },

  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 10, paddingHorizontal: PAD, marginTop: 26 },
  fact: { flexGrow: 1 },
  factTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  factNumber: { ...displayText(52), letterSpacing: -2.4, color: brand.ink },
  factWord: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary },
  factLine: { ...voice.card, color: brand.ink, flexShrink: 1 },
  plain: { paddingHorizontal: PAD, marginTop: 24, gap: 12 },
  plainRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  services: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  service: { minHeight: 42, justifyContent: 'center', borderRadius: 21, paddingHorizontal: 17, paddingVertical: 9, backgroundColor: brand.tint },
  serviceText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  button: { minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 28, paddingHorizontal: 22, paddingVertical: 13 },
  quiet: { backgroundColor: brand.soft },
  buttonText: { ...voice.button, color: brand.ink, textAlign: 'center' },

  ticket: { borderRadius: corner.ticket + 4, overflow: 'hidden', backgroundColor: brand.ink },
  pkgHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: PAD, paddingBottom: 12 },
  pkgTitle: { ...voice.section, color: brand.paper },
  pkgMeta: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  pkgTurn: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  pkgBody: { paddingHorizontal: PAD, paddingBottom: 8, gap: 18 },
  pkgDesc: { fontSize: 16, lineHeight: 24, letterSpacing: -0.2, color: '#E4E4E8' },
  stops: { paddingBottom: 4 },
  stop: { flexDirection: 'row', gap: 14 },
  stopRail: { width: 12, alignItems: 'center' },
  stopDot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, marginTop: 6, backgroundColor: brand.orange },
  stopLine: { flex: 1, width: 2, minHeight: 12, marginTop: 3, marginBottom: -3, backgroundColor: '#55555D' },
  stopText: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, flex: 1, paddingBottom: 12 },
  pkgStub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: PAD, paddingTop: 4, paddingBottom: PAD },
  pkgPrice: { color: brand.paper, fontVariant: ['tabular-nums'] },
  pkgBook: { flexShrink: 1, backgroundColor: brand.paper },

  addon: { flexDirection: 'row', alignItems: 'baseline', gap: 16 },
  addonPrice: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },

  days: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dayOff: { opacity: 0.55 },
  compare: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 70, marginHorizontal: PAD, marginTop: 28, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: brand.tint },
  compareText: { ...voice.card, fontSize: 18, lineHeight: 23, color: brand.ink, flex: 1 },

  reviewsAvg: { fontSize: 16, lineHeight: 24, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  review: { gap: 10, marginTop: 14 },
  reviewFirst: { marginTop: 0, borderRadius: corner.card, padding: 22, gap: 18, backgroundColor: brand.soft },
  reviewBody: { fontSize: 18, lineHeight: 26, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  reviewBodyFirst: { fontSize: 23, lineHeight: 30, fontWeight: '800', letterSpacing: -0.75 },
  reviewFoot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 },
  reviewDate: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: '#5E5E65' },

  trust: { marginHorizontal: PAD, marginTop: 52, borderRadius: corner.card, padding: 24, gap: 24, backgroundColor: brand.ink },
  trustTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 14 },
  trustTitle: { ...voice.section, color: brand.paper }, trustNone: { fontSize: 17, lineHeight: 23, letterSpacing: -0.3, color: brand.onInk, flexShrink: 1 },
  trustLabel: { ...voice.card, color: brand.accent, marginTop: 2 },
  trustNumbers: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 6 },
  trustNumber: { color: brand.paper },
  trustOf: { fontSize: 17, lineHeight: 22, fontWeight: '700', color: brand.onInk },
  trustFactors: { gap: 17 },
  trustFactor: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  trustFactorText: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, flex: 1 },
  trustFactorPts: { fontSize: 17, lineHeight: 23, fontWeight: '800', letterSpacing: -0.35, color: brand.paper, fontVariant: ['tabular-nums'] },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: '#3A3A41' },
  barDone: { height: 6, borderRadius: 3, backgroundColor: brand.orange },

  safety: { flexDirection: 'row', gap: 14, marginHorizontal: PAD, marginTop: 26, borderRadius: corner.tile, padding: 20, backgroundColor: brand.tint },
  safetyTitle: { ...voice.card, color: brand.ink },
  reportRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 9, minHeight: 48, paddingHorizontal: PAD, marginTop: 24 },
  reportText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.secondary },

  foot: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 12, backgroundColor: brand.paper, shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14 },
  footRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: PAD },
  /** In large print the price stands above the button, on a line of its own. */
  footPriceWide: { flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12 },
  footPrice: { flexGrow: 1, flexShrink: 1, flexBasis: 100 },
  priceLabel: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  priceValue: { color: brand.ink },
  priceWords: { fontSize: 19, lineHeight: 24, fontWeight: '900', letterSpacing: -0.5 },
  book: { minHeight: 58, borderRadius: 29, flexGrow: 1, flexBasis: 160, backgroundColor: brand.orange },
  bookText: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, textAlign: 'center' },
});
