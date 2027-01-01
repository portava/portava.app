/** Shared profile identity for the owner and public Passport. */
import React, { useState, useEffect } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, Platform, useWindowDimensions,
} from 'react-native';
import {
  ArrowUpRight, Camera,
  UserPlus, UserCheck, MoreHorizontal,
  PenLine, MessageCircle, CalendarPlus,
} from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { truncateDisplayName } from '../../utils/identity.ts';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';
import { isTravelBuddyVerified } from '../../lib/verification.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { VerifiedBadge } from '../trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { UserIdentityLink } from '../interaction/UserIdentityLink.tsx';
import { OfficialBadge } from '../OfficialBadge.tsx';
import { RumaziMark } from '../ui/RumaziMark.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { getPassportStats } from '../../services/passportStamps.ts';
import type { PassportStats } from '../../services/passportStamps.ts';
import { PassportEditButton } from './PassportDisclosure.tsx';
import { PassportPortrait } from './PassportPortrait.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';
import { WorldTravelerStamp } from './WorldTravelerStamp.tsx';
import { machineReadable } from './machineReadable.ts';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { AvailabilityChip } from './AvailabilityChip.tsx';
import type { AvailabilityChipState } from '../../lib/availabilityChip.ts';
import { TravelerStateChip } from './TravelerStateChip.tsx';
import type { TravelerStateView } from '../../services/passportProjection.ts';
import { avatar, maxTextScale } from '../../theme/tokens.ts';
import { countWord } from '../../lib/countWord.ts';

type AnyProfile = OwnProfile | PublicProfile;

export interface StatItem { n: number | string; label: string; onPress?: () => void }

interface Props {
  profile: AnyProfile;
  isOwner: boolean;
  onMenuPress?: () => void; /** The menu button, so a dismissed menu can return focus to it. */ menuButtonRef?: React.Ref<View>;
  onAvatarPress?: () => void;
  /** Owner: change profile photo */
  onChangeAvatar?: () => void;
  hasHighlights?: boolean;
  allHighlightsViewed?: boolean;
  onHighlightRingPress?: () => void;
  trustScore?: number | null;
  trustLabel?: string | null;
  onTrustInfo?: () => void;
  isFollowing?: boolean;
  followLoading?: boolean;
  onFollowPress?: () => void;
  /** Public profile: opens/starts a Telegraph DM with this user. Hidden when not provided. */
  onMessagePress?: () => void;
  /** Owner: tap "Add a bio" empty state → navigate to edit profile */
  onEditBio?: () => void;
  /** Owner: primary Edit Profile button at the bottom of the card */
  onEditProfile?: () => void;
  /** Deprecated: Saved moved to the ⋯ menu; prop kept optional for
      backward compatibility with existing call sites. */
  onSavedPress?: () => void;
  /** Distinct countries visited — powers the faded WORLD TRAVELER stamp
      (shown at 5+). Owner: passport stats; public: derived from postcards. */
  countriesVisited?: number | null;
  /**
   * LEGACY chip state from resolveAvailabilityChip(); null = hide chip.
   * Ignored whenever `travelerState` is supplied (see below).
   */
  availabilityChip?: AvailabilityChipState | null;
  /** Called when the legacy chip is pressed. */
  onAvailabilityChipPress?: () => void;
  /**
   * §5 Current Traveler State from the SERVER projection
   * (`projection.travelerState`). When this prop is present — even as null —
   * the card renders the TravelerStateChip and never the legacy
   * AvailabilityStore-derived chip, so a screen that has the projection cannot
   * accidentally show both or fall back to client-derived policy (§4/§30).
   * `undefined` (prop omitted) keeps the legacy chip for callers without a
   * projection.
   */
  travelerState?: TravelerStateView | null;
  /** Owner: opens the ONE availability editor (F6). Viewer: read-only status. */
  onTravelerStatePress?: () => void;
  /**
   * Viewer: "Invite to trip" (§3 / TABLE 29 `can_invite_trip`). Rendered only
   * when provided — the screen resolves the capability from the projection and
   * omits the handler when the server says no (§30).
   */
  onInviteTripPress?: () => void;
}

const MUTED = brand.secondary;
/** Every advance of a monospaced face is about this share of its size. */
const MONO_ADVANCE = 0.602;
const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' });

/** What a passport counts: printed large on the ticket. The other counters follow under it. */
const LEAD_STATS = new Set(['Countries', 'Cities', 'Stamps']);

// ─── One field of the identity page ───────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={s.field}>
      <Text style={s.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

// ─── Trust score ──────────────────────────────────────────────────────────────

function TrustScoreBar({
  score,
  label,
  onPress,
}: {
  score: number | null;
  /**
   * Server-projected qualitative label (§9/§10 — "Strong", "New Traveler ·
   * Verified"). A viewer's projection carries the label but usually NOT the
   * number (the score is exposed only where the server chose to, §9), so the
   * label is what is rendered when `score` is null. Verbatim: the client
   * never re-derives a standing from a number (§11).
   */
  label?: string | null;
  onPress?: () => void;
}) {
  // null score + no label = account has no trust score yet — still show the
  // link (honest empty state) so the trust system is always visible on the
  // owner's passport.
  return (
    <Pressable
      style={({ pressed }) => [s.trust, pressed && s.pressed]}
      onPress={onPress}
      disabled={!onPress}
      hitSlop={8}
      testID="passport-trust-bar"
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={
        score != null ? `Trust score ${Math.round(score)} of 100` : label ? `Trust: ${label}` : 'Trust score not yet rated'
      }
    >
      <View style={s.trustHead}>
        <Text style={s.fieldLabel}>Trust score</Text>
        {onPress ? <ArrowUpRight size={14} color={brand.ink} strokeWidth={2.3} /> : null}
      </View>
      {score != null ? (
        <Text style={s.trustScore} maxFontSizeMultiplier={maxTextScale.control}>
          {Math.round(score)}<Text style={s.trustOf}>/100</Text>
        </Text>
      ) : label ? (
        <Text style={s.fieldValue} testID="passport-trust-label">{label}</Text>
      ) : <Text style={s.fieldValue}>Not yet rated</Text>}
    </Pressable>
  );
}

export const WORLD_TRAVELER_MIN_COUNTRIES = 5;

// ─── One counter ──────────────────────────────────────────────────────────────
// The word always stands under its number: an icon alone does not say what is counted.

export function StatTicket({ n, label, onPress, loading, figure }: StatItem & {
  loading?: boolean;
  /** The size of the figure on the ticket. Absent for the counters under it. */
  figure?: number;
}) {
  const lead = figure != null;
  // A counter is never narrower than its longest word, or large text would break "Followers" in the middle.
  const minWidth = LONGEST_LEAD_LABEL * Math.min(useWindowDimensions().fontScale, maxTextScale.control);
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={loading ? label : n === '—' ? `${label} not known` : `${n} ${countWord(n, label)}`} style={({ pressed }) => [lead ? st.leadStat : [st.stat, { minWidth }], pressed && s.pressed]} onPress={onPress} disabled={!onPress} hitSlop={lead ? 0 : 6}>
      {loading ? (
        <View testID={`passport-stat-skeleton-${label}`} style={[st.skeleton, lead && { height: figure * 0.72, marginVertical: figure * 0.15, width: '62%' }, lead && st.leadSkeleton]} />
      ) : (
        <Text style={lead ? [displayText(figure), st.leadN, n === '—' && st.unknown] : st.statN} maxFontSizeMultiplier={maxTextScale.control} testID={`passport-stat-n-${label}`}>{n}</Text>
      )}
      <Text style={[st.statL, lead && st.leadL]} maxFontSizeMultiplier={maxTextScale.control}>{loading ? label : countWord(n, label)}</Text>
    </Pressable>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function formatStatN(n: number | string): string {
  if (typeof n === 'string') return n;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`;
  return String(n);
}

// ─── Separate stats/counter row (rendered below the card by the screen) ───────

interface StatsRowProps {
  profile: AnyProfile;
  isOwner: boolean;
  overrideStats?: StatItem[];
  onStatPress?: (label: string) => void;
  /** When true: show icon + count, hide label. When false/undefined: show label + count, hide icon. */
  /** Reports loaded owner stats up to the screen (e.g. for the World
      Traveler stamp) — avoids a duplicate getPassportStats call. */
  onStatsLoaded?: (stats: PassportStats) => void;
}

export function PassportStatsRow({ profile, isOwner, overrideStats, onStatPress, onStatsLoaded }: StatsRowProps) {
  const onStatsLoadedRef = React.useRef(onStatsLoaded);
  onStatsLoadedRef.current = onStatsLoaded;
  const [liveStats, setLiveStats] = useState<PassportStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(isOwner);
  const [statsFailed, setStatsFailed] = useState(false); // stats unreadable → "—", never 0

  useEffect(() => {
    if (!isOwner) {
      setStatsLoading(false);
      return;
    }
    setStatsLoading(true);
    getPassportStats()
      .then((res) => {
        setStatsFailed(!res.ok || res.data.readFailed === true);
        if (res.ok) {
          setLiveStats(res.data);
          onStatsLoadedRef.current?.(res.data);
        }
      })
      .catch(() => setStatsFailed(true))
      .finally(() => setStatsLoading(false));
  }, [isOwner]);

  // liveStats (getPassportStats) is authoritative when isOwner (trips/followers too); else the profile prop
  // (/api/me/profile) until it resolves or when the flag is off. Countries/Cities/Stamps exist ONLY in the stats
  // read, so a failed or `readFailed` read shows "—" there, never a confident 0.
  const ownStats: StatItem[] = [
    { n: formatStatN(liveStats?.tripCount      ?? ('tripCount'      in profile ? (profile.tripCount      ?? 0) : 0)), label: 'Trips',     onPress: () => onStatPress?.('Trips')     },
    { n: formatStatN(liveStats?.followersCount ?? ('followersCount' in profile ? (profile.followersCount ?? 0) : 0)), label: 'Followers', onPress: () => onStatPress?.('Followers') },
    { n: formatStatN(liveStats?.followingCount ?? ('followingCount' in profile ? (profile.followingCount ?? 0) : 0)), label: 'Following', onPress: () => onStatPress?.('Following') },
    { n: statsFailed ? '—' : (liveStats?.countries   ?? 0),                                                          label: 'Countries', onPress: () => onStatPress?.('Countries') },
    { n: statsFailed ? '—' : (liveStats?.cities      ?? 0),                                                          label: 'Cities',    onPress: () => onStatPress?.('Cities')    },
    { n: statsFailed ? '—' : (liveStats?.totalStamps ?? 0),                                                          label: 'Stamps',    onPress: () => onStatPress?.('Stamps')    },
  ];
  const stats = overrideStats ?? ownStats;
  const lead = stats.filter(item => LEAD_STATS.has(item.label));
  const rest = stats.filter(item => !LEAD_STATS.has(item.label));
  const { width, fontScale } = useWindowDimensions();
  const [ticketWidth, setTicketWidth] = useState(Math.min(width, 720) - 32);
  const across = (ticketWidth - STAT_EDGE - (lead.length - 1) * TEAR) / Math.max(1, lead.length) - STAT_PAD * 2;
  // The words under the figures stay whole: where they no longer fit side by side, the ticket stands up.
  const wrapStats = fontScale > 1.3 || width < 32 + rest.length * 56 * Math.min(fontScale, 1.3) || across < LONGEST_LEAD_LABEL * fontScale;
  // Where there is room for it, the counters stand under the columns of the ticket.
  const inColumns = !wrapStats && rest.length === lead.length && across >= LONGEST_LEAD_LABEL;
  const showStatsLoading = isOwner && !overrideStats && statsLoading;
  // The longest figure sets the size of all of them, so that 3 and 1.2K stand on one line at one height.
  const column = wrapStats ? ticketWidth - STAT_EDGE - STAT_PAD * 2 : across;
  const digits = Math.max(2, ...lead.map(item => String(item.n).length));
  // A heavy figure is about three quarters of its size wide, which is more than a letter.
  const figure = Math.round(Math.max(20, Math.min(68, column / (digits * 0.74))) / Math.min(fontScale, 1.3));

  return (
    <View style={st.section}>
      {lead.length > 0 ? (
        <View style={[st.ticket, wrapStats && st.ticketTall]} onLayout={event => setTicketWidth(event.nativeEvent.layout.width)}>
          {lead.map((item, at) => (
            <React.Fragment key={item.label}>
              {at > 0 ? <TicketTear vertical={!wrapStats} size={TEAR} ground={brand.paper} line="rgba(20,20,22,0.55)" /> : null}
              <StatTicket {...item} figure={figure} loading={showStatsLoading} />
            </React.Fragment>
          ))}
        </View>
      ) : null}
      {rest.length > 0 ? (
        <View style={[st.statsRow, inColumns && st.statsColumns, wrapStats && st.statsWrap]}>
          {rest.map((item) => (
            <StatTicket key={item.label} {...item} loading={showStatsLoading} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const TEAR = 20;
const STAT_PAD = 8;
const STAT_EDGE = 8;
/** "Countries" at the size of its label. */
const LONGEST_LEAD_LABEL = 64;

// ─── Main component ───────────────────────────────────────────────────────────

export function PassportIdentityCard({
  profile, isOwner,
  onMenuPress, menuButtonRef, onAvatarPress, onChangeAvatar,
  hasHighlights, allHighlightsViewed, onHighlightRingPress,
  trustScore, trustLabel, onTrustInfo,
  isFollowing, followLoading, onFollowPress, onMessagePress,
  onEditBio, onEditProfile, countriesVisited,
  availabilityChip, onAvailabilityChipPress,
  travelerState, onTravelerStatePress, onInviteTripPress,
}: Props) {
  const username      = 'username' in profile ? profile.username : null;
  const identity      = {
    displayName: 'displayName' in profile ? profile.displayName : null,
    name:        'name'        in profile ? profile.name        : null,
    username,
  };
  // Cap at the 30-char display-name limit — legacy accounts created before
  // the limit may still have longer names stored in the DB.
  const resolvedName  = truncateDisplayName(primaryIdentityText(identity));
  const { width, fontScale } = useWindowDimensions();
  const [pageWidth, setPageWidth] = useState(Math.min(width, 720) - 32);
  const inner = pageWidth - PAGE_PAD * 2;
  const largeText = fontScale > 1.3;
  const stackIdentity = largeText || inner / fontScale < 230;
  const portraitWidth = Math.round(Math.max(104, Math.min(176, inner * 0.41)));
  const handleSubline = secondaryIdentityText(identity);
  // A username has no space to break at, so it gives way a little before it breaks. Its letters are measured: an "m" is as wide as three of an "i".
  const fieldWidth = stackIdentity ? inner : inner - portraitWidth - 33;
  const handleSize = Math.max(13, Math.min(16, fieldWidth / (displayWidth(handleSubline || 'm') * fontScale)));
  const isVerified    = isTravelBuddyVerified(profile);
  const isOfficial    = (profile as { isOfficial?: boolean }).isOfficial === true;

  // Location: prefer currentCity, then homeCity + homeCountry
  const homeCity    = 'homeCity'    in profile ? (profile.homeCity    ?? null) : null;
  const homeCountry = 'homeCountry' in profile ? (profile.homeCountry ?? null) : null;
  const currentCity = 'currentCity' in profile ? (profile.currentCity ?? null) : null;
  const locationLine = currentCity ?? (homeCity && homeCountry ? `${homeCity}, ${homeCountry}` : homeCity ?? homeCountry ?? null);

  // The identity page shows up to three interests.
  const interests: string[] = 'interests' in profile && Array.isArray(profile.interests)
    ? (profile.interests as string[]).slice(0, 3)
    : [];

  // Bio — real backend value, not placeholder
  const bio = 'bio' in profile ? (profile.bio ?? null) : null;

  // The name is as large as the page lets it be: a short one fills the line, a long one takes two.
  const words = resolvedName.trim().split(/\s+/);
  const wholeName = displayWidth(resolvedName);
  const oneLine = words.length === 1 || resolvedName.length <= 13 || wholeName * NAME_SIZE <= inner - 34;
  const inTwo = Math.min(...words.slice(1).map((_, at) =>
    Math.max(displayWidth(words.slice(0, at + 1).join(' ')), displayWidth(words.slice(at + 1).join(' ')))), wholeName);
  const nameLines = largeText || !oneLine ? 2 : 1;
  const sealed = isOfficial || isVerified, checked = !!(profile as PublicProfile).identityBadge;
  const badges = nameLines === 1 ? (sealed ? 34 : 0) + (checked ? 28 : 0) : 0;
  const fitting = Math.floor((inner - badges) / (nameLines === 1 ? wholeName : inTwo));
  const nameSize = Math.round(Math.max(26, Math.min(NAME_SIZE, fitting)) / Math.min(fontScale, maxTextScale.title));

  // What is printed at the foot. Only what the page above already says.
  const printSize = Math.max(10.5, Math.min(16, inner / (36 * MONO_ADVANCE)));
  const machineLines = machineReadable({ name: resolvedName, username, place: currentCity ?? homeCountry ?? homeCity }, Math.floor(inner / (printSize * MONO_ADVANCE)));

  return (
    <View style={s.page} onLayout={event => setPageWidth(event.nativeEvent.layout.width)}>
      <PassportSecurityPattern opacity={0.2} size={pageWidth * 1.05} style={s.weave} />
      <View style={s.pageHead}>
        <RumaziMark size={26} />
        <Text style={s.issuer}>Rumazi passport</Text>
        {onMenuPress ? (
          <Pressable
            ref={menuButtonRef}
            style={({ pressed }) => [s.menuBtn, pressed && s.pressed]}
            onPress={onMenuPress}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={isOwner ? 'Passport menu' : 'More options'}
          >
            <MoreHorizontal size={24} color={brand.ink} strokeWidth={2.3} />
          </Pressable>
        ) : null}
      </View>

      <View style={[s.identity, stackIdentity && s.stackedIdentity]}>
        <View style={s.leftCol}>
          <PassportPortrait
            profile={profile}
            width={portraitWidth}
            height={Math.round(portraitWidth * 1.26)}
            hasActive={hasHighlights ?? false}
            allViewed={allHighlightsViewed ?? false}
            onRingPress={onHighlightRingPress}
            ringLabel={!isOwner ? `Open highlights for ${resolvedName}` : hasHighlights ? 'Open your highlights' : 'Add a highlight'}
            onPress={onAvatarPress}
          />
          {(countriesVisited ?? 0) >= WORLD_TRAVELER_MIN_COUNTRIES ? <WorldTravelerStamp style={s.worldStamp} /> : null}
          {/* Camera button — owner only */}
          {isOwner && onChangeAvatar ? (
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [s.cameraBtn, pressed && s.pressed]}
              onPress={onChangeAvatar}
              hitSlop={8}
              accessibilityLabel="Change profile photo"
            >
              <Camera size={18} color={brand.ink} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
        {!stackIdentity ? <View style={s.spine} /> : null}
        <View style={[s.details, stackIdentity && s.stackedDetails]}>
          {handleSubline ? (
            <Field label="Username"><Text style={[s.fieldValue, { fontSize: handleSize }]}>{handleSubline}</Text></Field>
          ) : null}
          {locationLine ? (
            <Field label={currentCity ? 'Now in' : 'Home'}><Text style={s.fieldValue}>{locationLine}</Text></Field>
          ) : null}

          {/* Trust — compact, inside identity area (§3 "concise score/label
              with drill-down"). Always visible for the owner (honest "Not
              yet rated" state); for a viewer it renders whatever the server
              projected: the number where permitted, else the label. */}
          {trustScore != null || !!trustLabel || isOwner ? (
            <TrustScoreBar score={trustScore ?? null} label={trustLabel ?? null} onPress={onTrustInfo} />
          ) : null}
        </View>
      </View>

      <View style={s.nameBlock}>
        <UserIdentityLink groupIdentityText
          userId={profile.id}
          handle={username}
          currentUserId={isOwner ? profile.id : undefined}
          style={nameLines === 1 ? s.nameRow : s.nameStack}
        >
          <Text style={[displayText(nameSize), s.displayName, nameLines === 2 && s.nameLine]} numberOfLines={nameLines} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={maxTextScale.title}>
            {resolvedName}
          </Text>
          {isOfficial ? <OfficialBadge size="md" /> : isVerified ? <VerifiedStamp size="md" /> : null}
          <VerifiedBadge badge={(profile as PublicProfile).identityBadge} size={18} />
        </UserIdentityLink>

        {/* §5 Current traveler state — below the name, above bio/actions.
            When the screen has the server projection it passes
            `travelerState` (possibly null) and ONLY the projection chip
            renders; the legacy AvailabilityStore-derived chip is reserved
            for callers with no projection at all. */}
        {travelerState !== undefined ? (
          <TravelerStateChip state={travelerState} onPress={onTravelerStatePress} />
        ) : (
          <AvailabilityChip
            chipState={availabilityChip ?? null}
            onPress={onAvailabilityChipPress}
          />
        )}
        {bio ? (
          <Text style={s.bioText} numberOfLines={3}>{bio}</Text>
        ) : isOwner ? (
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [s.addBioBtn, pressed && s.pressed]}
            onPress={onEditBio}
            disabled={!onEditBio}
            accessibilityLabel="Add a bio"
          >
            <PenLine size={16} color={brand.paper} strokeWidth={2.2} />
            <Text style={s.addBioText}>Add a bio</Text>
          </Pressable>
        ) : null}
        {interests.length > 0 ? (
          <Field label="Travels for"><Text style={s.fieldValue}>{interests.join(' · ')}</Text></Field>
        ) : null}
      </View>

      {isOwner && onEditProfile ? <PassportEditButton onPress={onEditProfile} /> : null}

      {/* Viewer actions (§3 "Follow, Make a Plan, Message, More"). Each
          pill is INDEPENDENTLY gated on its own handler, and the screen
          supplies a handler only when the server projection's
          capabilities.actions permits it (F7 / §30). A private profile's
          PrivateProfileWall owns the CTA, so it passes none of these. */}
      {!isOwner && (onFollowPress !== undefined || !!onMessagePress || !!onInviteTripPress) ? (
        <View style={s.publicActions}>
          {onFollowPress !== undefined ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isFollowing ? 'Following' : 'Follow'}
              accessibilityState={{ busy: Boolean(followLoading) }}
              style={({ pressed }) => [s.pill, s.followPill, isFollowing && s.followPillActive, pressed && s.pressed]}
              onPress={onFollowPress}
              disabled={followLoading}
              hitSlop={8}
              testID="passport-follow-pill"
            >
              {followLoading ? (
                <ActivityIndicator size="small" color={isFollowing ? brand.paper : brand.ink} />
              ) : isFollowing ? (
                <>
                  <UserCheck size={18} color={brand.paper} strokeWidth={2.2} />
                  <Text style={[s.pillText, s.pillTextOnInk]}>Following</Text>
                </>
              ) : (
                <>
                  <UserPlus size={18} color={brand.ink} strokeWidth={2.2} />
                  <Text style={s.pillText}>Follow</Text>
                </>
              )}
            </Pressable>
          ) : null}
          {onMessagePress ? (
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [s.pill, pressed && s.pressed]}
              onPress={onMessagePress}
              hitSlop={8}
              accessibilityLabel="Message"
              testID="passport-message-pill"
            >
              <MessageCircle size={18} color={brand.ink} strokeWidth={2.2} />
              <Text style={s.pillText}>Message</Text>
            </Pressable>
          ) : null}
          {onInviteTripPress ? (
            <Pressable
              style={({ pressed }) => [s.pill, pressed && s.pressed]}
              onPress={onInviteTripPress}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Invite to trip"
              testID="passport-invite-trip-pill"
            >
              <CalendarPlus size={18} color={brand.ink} strokeWidth={2.2} />
              <Text style={s.pillText}>Invite to trip</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={s.machine} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        {machineLines.map((line, at) => (
          <Text key={at} style={[s.machineLine, { fontSize: printSize, lineHeight: printSize * 1.5 }]} allowFontScaling={false} numberOfLines={1} ellipsizeMode="clip">{line}</Text>
        ))}
      </View>
    </View>
  );
}

const PAGE_PAD = 20;
const NAME_SIZE = 62;

const s = StyleSheet.create({
  page: { marginHorizontal: 16, marginTop: 16, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.tint, paddingHorizontal: PAGE_PAD },
  weave: { right: '-34%', bottom: undefined, top: '-6%' },
  pageHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, marginTop: 8, marginBottom: 6 },
  issuer: { ...voice.button, color: brand.ink, flex: 1 },
  menuBtn: { width: avatar.s44, height: avatar.s44, marginRight: -10, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  identity: { flexDirection: 'row', alignItems: 'stretch', gap: 16 },
  stackedIdentity: { flexDirection: 'column', alignItems: 'flex-start', gap: 20 },
  leftCol: { alignSelf: 'flex-start' },
  spine: { width: 1, backgroundColor: 'rgba(20,20,22,0.18)' },
  details: { flex: 1, minWidth: 0, gap: 12, justifyContent: 'space-between' },
  stackedDetails: { flex: 0, width: '100%' },
  cameraBtn: {
    position: 'absolute', bottom: -10, right: -8, width: avatar.s40, height: avatar.s40,
    borderRadius: avatar.s40 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center',
  },
  worldStamp: { position: 'absolute', left: -12, bottom: -18 },

  field: { gap: 1 },
  fieldLabel: { ...voice.print, color: MUTED },
  fieldValue: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  trust: { gap: 1 },
  trustHead: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  trustScore: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  trustOf: { fontSize: 15, fontWeight: '700', letterSpacing: -0.4, color: MUTED },

  nameBlock: { marginTop: 24, gap: 12, alignItems: 'flex-start' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  // A name on two lines fills the page, so its seals go under it: beside it, they would hang at the far edge.
  nameStack: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 8, maxWidth: '100%' },
  nameLine: { width: '100%' },
  displayName: { color: brand.ink, flexShrink: 1 },
  bioText: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
  addBioBtn: {
    flexDirection: 'row', minHeight: 44, alignItems: 'center', gap: 8, paddingHorizontal: 18, paddingVertical: 10,
    borderRadius: 22, backgroundColor: brand.ink,
  },
  addBioText: { ...voice.button, fontSize: 15, color: brand.paper, flexShrink: 1 },

  publicActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 20 },
  pill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 50, flexGrow: 1,
    paddingHorizontal: 18, paddingVertical: 12, borderRadius: 25, backgroundColor: brand.paper,
  },
  followPill: { flexBasis: '100%', backgroundColor: brand.orange },
  followPillActive: { flexBasis: 'auto', backgroundColor: brand.ink },
  pillText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  pillTextOnInk: { color: brand.paper },

  machine: { marginTop: 22, marginHorizontal: -PAGE_PAD, paddingHorizontal: PAGE_PAD, paddingTop: 12, paddingBottom: 16, backgroundColor: 'rgba(255,255,255,0.62)' },
  machineLine: { fontFamily: MONO, fontWeight: '500', color: brand.ink },
});

const st = StyleSheet.create({
  section: { marginHorizontal: 16, marginTop: 12 },
  ticket: { flexDirection: 'row', paddingLeft: STAT_EDGE, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  ticketTall: { flexDirection: 'column' },
  leadStat: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 118, justifyContent: 'flex-end', paddingHorizontal: STAT_PAD, paddingTop: 16, paddingBottom: 14 },
  leadN: { color: brand.ink, fontVariant: ['tabular-nums'] },
  // A dash as heavy as the figures would be a bar across the ticket.
  unknown: { fontSize: 30, fontWeight: '500' },
  leadL: { color: brand.ink, fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.4 },
  leadSkeleton: { backgroundColor: 'rgba(20,20,22,0.18)' },
  statsRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 14, paddingTop: 18, paddingBottom: 4 },
  statsColumns: { gap: TEAR + STAT_PAD * 2, paddingLeft: STAT_EDGE + STAT_PAD, paddingRight: STAT_PAD },
  statsWrap: { flexWrap: 'wrap' },
  stat: { flexGrow: 1, flexBasis: 0, minHeight: 48 },
  statN: { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  skeleton: { width: 44, height: 22, marginVertical: 4.5, borderRadius: 7, backgroundColor: brand.soft },
  statL: { fontSize: 14, lineHeight: 18, color: MUTED, letterSpacing: -0.2, fontWeight: '600' },
});
