/** Open passport, with a slim binding, tilted wordmark and paper identity page. */
import React, { useState, useEffect } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Path, Text as SvgText } from 'react-native-svg';
import {
  ShieldCheck, Globe, MapPin, Camera,
  UserPlus, UserCheck, MoreHorizontal,
  Briefcase, Users, Stamp, PenLine, MessageCircle, CalendarPlus,
} from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { resolveAvatarUrl, truncateDisplayName } from '../../utils/identity.ts';
import { primaryIdentityText, secondaryIdentityText } from '../../lib/displayIdentity.ts';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';
import { isTravelBuddyVerified } from '../../lib/verification.ts';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { VerifiedBadge } from '../trust/VerifiedBadge.tsx'; // census-trust TV-2c
import { UserIdentityLink } from '../interaction/UserIdentityLink.tsx';
import { OfficialBadge } from '../OfficialBadge.tsx';
import { HighlightRing } from '../HighlightRing.tsx';
import { getPassportStats } from '../../services/passportStamps.ts';
import type { PassportStats } from '../../services/passportStamps.ts';
import { PP } from '../../theme/passportTokens.ts';
import { RumaziMark } from '../ui/RumaziMark.tsx';
import { brand } from '../../theme/brand.ts';
import { TiltWord } from '../ui/TiltWord.tsx';
import { AvailabilityChip } from './AvailabilityChip.tsx';
import type { AvailabilityChipState } from '../../lib/availabilityChip.ts';
import { TravelerStateChip } from './TravelerStateChip.tsx';
import type { TravelerStateView } from '../../services/passportProjection.ts';
import { avatar, icon, maxTextScale } from '../../theme/tokens.ts';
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

const AVATAR_SIZE = 76;
const MUTED = brand.secondary;

type StatConfig = { color: string; bg: string; Icon: React.ComponentType<any> };
const statInk = { color: brand.ink, bg: brand.tint };
export const STAT_CFG: Record<string, StatConfig> = {
  Trips:     { ...statInk, Icon: Briefcase },
  Followers: { ...statInk, Icon: Users },
  Following: { ...statInk, Icon: UserPlus },
  Countries: { ...statInk, Icon: Globe },
  Stamps:    { ...statInk, Icon: Stamp },
};
const STAT_FALLBACK: StatConfig = { ...statInk, Icon: Globe };

// ─── Trust Score bar ──────────────────────────────────────────────────────────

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
  // pill (honest empty state) so the trust system is always visible on the
  // owner's passport.
  const pct = score != null ? Math.min(100, Math.max(0, score)) : 0;
  return (
    <Pressable
      style={({ pressed }) => [s.trustCard, pressed && s.pressed]}
      onPress={onPress}
      disabled={!onPress}
      hitSlop={8}
      testID="passport-trust-bar"
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={
        score != null ? `Trust score ${Math.round(score)} of 100` : label ? `Trust: ${label}` : 'Trust score not yet rated'
      }
    >
      <View style={s.trustCardRow}>
        <ShieldCheck size={14} color={brand.ink} strokeWidth={2.5} />
        <Text style={s.trustCardLabel}>{score != null ? 'TRUST SCORE' : 'TRUST'}</Text>
        {score != null ? (
          <>
            <Text style={s.trustCardScore}>{Math.round(score)}</Text>
            <Text style={s.trustCardTotal}>/100</Text>
          </>
        ) : label ? (
          <Text style={[s.trustCardScore, { flexShrink: 1 }]} testID="passport-trust-label">{label}</Text>
        ) : (
          <Text style={s.trustCardTotal}>Not yet rated</Text>
        )}
      </View>
      {score != null ? (
        <View style={s.trustBarBg}>
          <View style={[s.trustBarFill, { width: `${pct}%` as any }]} />
        </View>
      ) : null}
    </Pressable>
  );
}

// ─── World Traveler achievement stamp ─────────────────────────────────────────
// The earned ink stamp sits under the portrait, clear of the profile details.

export const WORLD_TRAVELER_MIN_COUNTRIES = 5;

function WorldTravelerStamp() {
  return (
    <View style={s.worldStamp} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel="World Traveler stamp — 5 or more countries visited">
      <Svg width={58} height={58} viewBox="0 0 80 80">
        <Circle cx={40} cy={40} r={37} stroke={PP.seal} strokeWidth={2.5} strokeDasharray="4 2" fill="none" />
        <Circle cx={40} cy={40} r={29.5} stroke={PP.seal} strokeWidth={1} fill="none" opacity={0.7} />
        <SvgText x="40" y="27" textAnchor="middle" fill={PP.seal} fontSize="8" fontWeight="800" letterSpacing="1">★ WORLD ★</SvgText>
        <Circle cx={40} cy={39} r={8} stroke={PP.seal} strokeWidth={1.4} fill="none" />
        <Path d="M32 39 H48" stroke={PP.seal} strokeWidth={1.1} />
        <Path d="M40 31 C36.5 34.5 36.5 43.5 40 47 C43.5 43.5 43.5 34.5 40 31 Z" stroke={PP.seal} strokeWidth={1.1} fill="none" />
        <SvgText x="40" y="59" textAnchor="middle" fill={PP.seal} fontSize="8" fontWeight="800" letterSpacing="1">TRAVELER</SvgText>
        <SvgText x="40" y="68" textAnchor="middle" fill={PP.seal} fontSize="5.5" fontWeight="700" letterSpacing="0.5">5+ COUNTRIES</SvgText>
      </Svg>
    </View>
  );
}

// ─── Stat ticket ──────────────────────────────────────────────────────────────
// iconOnly=true  → icon bg + number, no label text  (scrolled / compact)
// iconOnly=false → label text + number, no icon bg  (expanded, default)

export function StatTicket({ n, label, onPress, iconOnly, loading }: StatItem & { iconOnly?: boolean; loading?: boolean }) {
  const cfg = STAT_CFG[label] ?? STAT_FALLBACK;
  const { Icon, color, bg } = cfg;
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={loading ? label : `${n} ${countWord(n, label)}`} style={({ pressed }) => [st.statTicket, pressed && s.pressed]} onPress={onPress} disabled={!onPress} hitSlop={6}>
      {iconOnly ? (
        <View style={[st.statIconBg, { backgroundColor: bg }]}>
          <Icon size={18} color={color} strokeWidth={1.8} />
        </View>
      ) : null}
      {loading ? (
        <View testID={`passport-stat-skeleton-${label}`} style={st.statSkeleton} />
      ) : (
        <Text style={[st.statN, { color }]} maxFontSizeMultiplier={maxTextScale.control} testID={`passport-stat-n-${label}`}>{n}</Text>
      )}
      {!iconOnly ? (
        <Text style={st.statL} maxFontSizeMultiplier={maxTextScale.control}>{loading ? label : countWord(n, label)}</Text>
      ) : null}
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
  iconOnly?: boolean;
  /** Reports loaded owner stats up to the screen (e.g. for the World
      Traveler stamp) — avoids a duplicate getPassportStats call. */
  onStatsLoaded?: (stats: PassportStats) => void;
}

export function PassportStatsRow({ profile, isOwner, overrideStats, onStatPress, iconOnly, onStatsLoaded }: StatsRowProps) {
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
  // (/api/me/profile) until it resolves or when the flag is off. Countries/Stamps exist ONLY in the stats
  // read, so a failed or `readFailed` read shows "—" there, never a confident 0.
  const ownStats: StatItem[] = [
    { n: formatStatN(liveStats?.tripCount      ?? ('tripCount'      in profile ? (profile.tripCount      ?? 0) : 0)), label: 'Trips',     onPress: () => onStatPress?.('Trips')     },
    { n: formatStatN(liveStats?.followersCount ?? ('followersCount' in profile ? (profile.followersCount ?? 0) : 0)), label: 'Followers', onPress: () => onStatPress?.('Followers') },
    { n: formatStatN(liveStats?.followingCount ?? ('followingCount' in profile ? (profile.followingCount ?? 0) : 0)), label: 'Following', onPress: () => onStatPress?.('Following') },
    { n: statsFailed ? '—' : (liveStats?.countries   ?? 0),                                                          label: 'Countries', onPress: () => onStatPress?.('Countries') },
    { n: statsFailed ? '—' : (liveStats?.totalStamps ?? 0),                                                          label: 'Stamps',    onPress: () => onStatPress?.('Stamps')    },
  ];
  const stats = overrideStats ?? ownStats;
  const { width, fontScale } = useWindowDimensions();
  const wrapStats = fontScale > 1.3 || width < 32 + stats.length * 56 * Math.min(fontScale, 1.3);
  const showStatsLoading = isOwner && !overrideStats && statsLoading;

  return (
    <View style={st.section}>
      <View style={[st.statsRow, wrapStats && st.statsWrap]}>
        {stats.map((item) => (
          <StatTicket key={item.label} {...item} iconOnly={iconOnly} loading={showStatsLoading} />
        ))}
      </View>
    </View>
  );
}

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
  const largeText = fontScale > 1.3;
  const handleSubline = secondaryIdentityText(identity);
  const avatarUrl     = resolveAvatarUrl(profile.avatarUrl);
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

  return (
    <View style={s.card}>
      <View style={s.cardInner}>

        <View style={s.spine} />
        <View style={s.body}>
          <View style={s.masthead}>
            <View style={s.wordmark}>
              <RumaziMark size={25} />
              <Text style={s.brandName} maxFontSizeMultiplier={maxTextScale.tight}>Rumazi</Text>
              <TiltWord style={s.travelerLabel}>Traveler</TiltWord>
            </View>
            {onMenuPress ? (
              <Pressable
                ref={menuButtonRef}
                style={({ pressed }) => [s.menuBtn, pressed && s.pressed]}
                onPress={onMenuPress}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={isOwner ? 'Passport menu' : 'More options'}
              >
                <MoreHorizontal size={22} color={brand.ink} strokeWidth={2} />
              </Pressable>
            ) : null}
          </View>

          <View style={s.columns}>
            {/* Portrait and earned stamp */}
            <View style={s.leftCol}>
              <View style={s.avatarOuter}>
                <View style={[s.portraitRing, hasHighlights && s.activeRing]}>
                  <HighlightRing
                    hasActive={hasHighlights ?? false}
                    allViewed={allHighlightsViewed ?? false}
                    size={AVATAR_SIZE}
                    ringWidth={2}
                    gap={2}
                    onPress={onHighlightRingPress} accessibilityLabel={!isOwner ? `Open highlights for ${resolvedName}` : hasHighlights ? 'Open your highlights' : 'Add a highlight'}
                  >
                    <Pressable accessibilityRole={onAvatarPress ? "button" : "image"} accessibilityLabel="Profile photo"
                      style={s.avatarPressable}
                      onPress={onAvatarPress}
                      disabled={!onAvatarPress}
                    >
                      <AvatarImage
                        uri={avatarUrl}
                        user={profile}
                        size={AVATAR_SIZE}
                        bg={brand.dark}
                        style={s.avatarImg}
                      />
                    </Pressable>
                  </HighlightRing>
                </View>

                {/* Camera button — owner only */}
                {isOwner && onChangeAvatar ? (
                  <Pressable accessibilityRole="button"
                    style={s.cameraBtn}
                    onPress={onChangeAvatar}
                    hitSlop={12}
                    accessibilityLabel="Change profile photo"
                  >
                    <Camera size={15} color="#fff" strokeWidth={2} />
                  </Pressable>
                ) : null}
              </View>
              {(countriesVisited ?? 0) >= WORLD_TRAVELER_MIN_COUNTRIES ? <WorldTravelerStamp /> : null}
            </View>

            {/* RIGHT COLUMN — identity info */}
            <View style={s.rightCol}>
              {/* Name row — verified stamp replaces CheckCircle2.
                  Mixed case per the approved identity design. */}
              <UserIdentityLink groupIdentityText
                userId={profile.id}
                handle={username}
                currentUserId={isOwner ? profile.id : undefined}
                style={s.nameRow}
              >
                <Text style={s.displayName} numberOfLines={largeText ? 2 : 1} maxFontSizeMultiplier={maxTextScale.title}>
                  {resolvedName}
                </Text>
                {isOfficial ? <OfficialBadge size="md" /> : isVerified ? <VerifiedStamp size="md" /> : null}
                <VerifiedBadge badge={(profile as PublicProfile).identityBadge} size={18} />
              </UserIdentityLink>

              {handleSubline ? (
                <Text style={s.handle}>{handleSubline}</Text>
              ) : null}

              {/* §5 Current traveler state — below handle, above trust/tags/actions.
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

              {/* Trust — compact, inside identity area (§3 "concise score/label
                  with drill-down"). Always visible for the owner (honest "Not
                  yet rated" state); for a viewer it renders whatever the server
                  projected: the number where permitted, else the label. */}
              {trustScore != null || !!trustLabel || isOwner ? (
                <TrustScoreBar score={trustScore ?? null} label={trustLabel ?? null} onPress={onTrustInfo} />
              ) : null}

              {/* Interests tags */}
              {interests.length > 0 ? (
                <View style={s.tagsRow}>
                  <Globe size={14} color={MUTED} strokeWidth={1.8} />
                  <Text style={s.tagsText} numberOfLines={1}>
                    {interests.join(' · ')}
                  </Text>
                </View>
              ) : null}

              {/* Location */}
              {locationLine ? (
                <View style={s.locationRow}>
                  <MapPin size={14} color={MUTED} strokeWidth={1.8} />
                  <Text style={s.locationText} numberOfLines={1}>{locationLine}</Text>
                </View>
              ) : null}
            </View>
          </View>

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
                  style={[s.followPill, isFollowing && s.followPillActive]}
                  onPress={onFollowPress}
                  disabled={followLoading}
                  hitSlop={8}
                  testID="passport-follow-pill"
                >
                  {followLoading ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : isFollowing ? (
                    <>
                      <UserCheck size={14} color="#fff" strokeWidth={2} />
                      <Text style={s.followPillText}>Following</Text>
                    </>
                  ) : (
                    <>
                      <UserPlus size={14} color="#fff" strokeWidth={2} />
                      <Text style={s.followPillText}>Follow</Text>
                    </>
                  )}
                </Pressable>
              ) : null}
              {onMessagePress ? (
                <Pressable accessibilityRole="button"
                  style={s.messagePill}
                  onPress={onMessagePress}
                  hitSlop={8}
                  accessibilityLabel="Message"
                  testID="passport-message-pill"
                >
                  <MessageCircle size={14} color={PP.ink} strokeWidth={2} />
                  <Text style={s.messagePillText}>Message</Text>
                </Pressable>
              ) : null}
              {onInviteTripPress ? (
                <Pressable
                  style={s.messagePill}
                  onPress={onInviteTripPress}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Invite to trip"
                  testID="passport-invite-trip-pill"
                >
                  <CalendarPlus size={14} color={PP.ink} strokeWidth={2} />
                  <Text style={s.messagePillText}>Invite to trip</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {(bio || isOwner) ? (
            <View style={s.bioSection}>
              {bio ? (
                <Text style={s.bioText} numberOfLines={3}>{bio}</Text>
              ) : (
                <Pressable accessibilityRole="button"
                  style={({ pressed }) => [s.addBioBtn, pressed && s.pressed]}
                  onPress={onEditBio}
                  disabled={!onEditBio}
                  accessibilityLabel="Add a bio"
                >
                  <PenLine size={14} color={brand.strong} strokeWidth={1.8} />
                  <Text style={s.addBioText}>Add a bio</Text>
                </Pressable>
              )}
              {isOwner && onEditProfile ? (
                <Pressable
                  style={({ pressed }) => [
                    s.editProfileBtn,
                    (largeText || (bio && width < 350)) ? s.wideEdit : null,
                    pressed && s.pressed,
                  ]}
                  onPress={onEditProfile}
                  accessibilityRole="button"
                  accessibilityLabel="Edit Profile"
                >
                  <Text style={s.editProfileText}>Edit Profile</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

// ─── Card styles ──────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  card: {
    marginHorizontal: 20, marginTop: 6, marginBottom: 8,
    borderRadius: 20, backgroundColor: PP.paper,
    shadowColor: brand.dark, shadowOpacity: 0.055,
    shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3,
  },
  cardInner: {
    flexDirection: 'row', borderRadius: 20, overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth, borderColor: PP.border,
  },
  spine: { width: 5, backgroundColor: brand.orange },
  body: { flex: 1, minWidth: 0 },
  masthead: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    minHeight: 58, paddingLeft: 16, paddingRight: 6, paddingVertical: 6,
    borderBottomColor: brand.line, borderBottomWidth: 1,
  },
  wordmark: { flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 6 },
  brandName: { color: brand.ink, fontSize: 19, fontWeight: '700', letterSpacing: -0.6 },
  travelerLabel: { maxWidth: '100%', color: brand.strong, fontSize: 19, fontWeight: '700', letterSpacing: -0.6 },
  menuBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.65 },
  columns: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 18,
  },
  leftCol: { alignItems: 'center', gap: 8 },
  avatarOuter: { alignItems: 'center', justifyContent: 'center', position: 'relative' },
  portraitRing: {
    borderRadius: 999, borderWidth: 1.5, borderColor: brand.line, padding: 3,
  },
  activeRing: { borderColor: 'transparent', padding: 0 },
  avatarPressable: {
    width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2,
    overflow: 'hidden', backgroundColor: brand.tint,
  },
  avatarImg: { width: '100%', height: '100%' },
  cameraBtn: {
    position: 'absolute', bottom: -2, right: -2, width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2, backgroundColor: brand.dark,
    alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: PP.paper,
  },
  worldStamp: { opacity: 0.76, transform: [{ rotate: '-12deg' }] },
  rightCol: { flex: 1, minWidth: 0, gap: 5 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  displayName: {
    fontSize: 24, fontWeight: '700', color: PP.ink, letterSpacing: -0.75, flexShrink: 1,
  },
  handle: { fontSize: 14, color: MUTED, fontWeight: '500', marginTop: -3 },

  trustCard: { gap: 5, paddingVertical: 5 },
  trustCardRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  trustCardLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 0.7, color: brand.ink },
  trustCardScore: { fontSize: 13, fontWeight: '800', color: brand.ink },
  trustCardTotal: { fontSize: 12, color: MUTED, flexShrink: 1 },
  trustBarBg: { height: 3, backgroundColor: brand.line, borderRadius: 2 },
  trustBarFill: { height: 3, backgroundColor: brand.orange, borderRadius: 2 },
  tagsRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tagsText: { fontSize: 13, color: MUTED, flex: 1 },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  locationText: { fontSize: 13, color: MUTED, flex: 1 },

  publicActions: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 14,
  },
  followPill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 44,
    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 24, backgroundColor: brand.dark,
  },
  followPillActive: { backgroundColor: brand.strong },
  messagePill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 44,
    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 24, backgroundColor: PP.paper,
    borderWidth: 1, borderColor: brand.line,
  },
  messagePillText: { fontSize: 13, fontWeight: '600', color: PP.ink, flexShrink: 1 },
  followPillText: { fontSize: 13, fontWeight: '600', color: PP.paper, flexShrink: 1 },

  bioSection: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8,
    paddingVertical: 10, marginHorizontal: 14, borderTopWidth: 1, borderTopColor: brand.line,
  },
  bioText: { flexGrow: 1, flexBasis: 142, fontSize: 14, lineHeight: 20, color: PP.ink, paddingVertical: 4 },
  addBioBtn: { flexDirection: 'row', minHeight: 44, alignItems: 'center', gap: 6 },
  addBioText: { fontSize: 14, color: brand.strong, fontWeight: '600', flexShrink: 1 },
  editProfileBtn: {
    minHeight: 44, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 16, marginLeft: 'auto', borderRadius: 24, backgroundColor: brand.dark,
  },
  wideEdit: { width: '100%' },
  editProfileText: { fontSize: 14, fontWeight: '700', color: brand.paper },
});

const st = StyleSheet.create({
  section: { marginHorizontal: 16 },
  statsRow: {
    flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 14,
  },
  statsWrap: { flexWrap: 'wrap', gap: 12 },
  statTicket: { alignItems: 'center', justifyContent: 'center', gap: 3, minWidth: 44, minHeight: 48 },
  statIconBg: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, alignItems: 'center', justifyContent: 'center',
  },
  statN: { fontSize: 21, fontWeight: '800', letterSpacing: -0.7, fontVariant: ['tabular-nums'] },
  statSkeleton: { width: 30, height: 20, borderRadius: 5, backgroundColor: '#E7E6DF' },
  statL: { fontSize: 12, color: MUTED, fontWeight: '500' },
});
