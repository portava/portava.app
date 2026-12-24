import React from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { CachedImage } from './CachedImage.tsx';
import Svg, { Path, Defs, Pattern, Rect, Circle } from 'react-native-svg';
import { Plane, MapPin, MoreHorizontal, Camera, ShieldCheck, Calendar } from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../types/models.ts';
import { PassportMonogramWatermark, PassportInkStamp, PassportHeroBackdrop } from './PassportMarks.tsx';
import { isTravelBuddyVerified, getVerificationOwnerPrompt } from '../lib/verification.ts';
import { resolveAvatarUrl, fallbackInitials } from '../utils/identity.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import { HighlightRing } from './HighlightRing.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { OfficialBadge } from './OfficialBadge.tsx';
import { TranslatedContent } from './TranslatedContent.tsx'; import { formatDate, placeWithCountry, tr, ltrText } from '../i18n/index.ts'; import { interestLabel, interestText } from '../lib/profile/interestOptions.ts';

const INTEREST_LABEL: Record<string, string> = {
  nightlife: interestLabel('nightlife'), food: interestLabel('food'), beach: interestLabel('beach'), luxury: interestLabel('luxury'),
  culture: interestLabel('culture'), adventure: interestLabel('adventure'), wellness: interestLabel('wellness'),
  photography: interestLabel('photography'), backpacking: interestLabel('backpacking'), shopping: interestLabel('shopping'),
  business: interestLabel('business'), dating: interestLabel('dating'), events: interestLabel('events'),
};

const STAMP_NAVY = '#1A3A5C';

function PhotoBackdrop() {
  return (
    <Svg style={StyleSheet.absoluteFill} viewBox="0 0 120 120" pointerEvents="none">
      <Defs>
        <Pattern id="wave2" width="20" height="20" patternUnits="userSpaceOnUse">
          <Path d="M0,10 Q5,2 10,10 T20,10" stroke={color.deep} strokeWidth="0.4" fill="none" opacity="0.18" />
        </Pattern>
      </Defs>
      <Rect x="0" y="0" width="120" height="120" fill="url(#wave2)" />
      {[28, 22, 16].map((r) => (
        <Circle key={r} cx="60" cy="60" r={r} stroke={color.deep} strokeWidth="0.5" fill="none" opacity="0.16" />
      ))}
    </Svg>
  );
}

function fmtMemberSince(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return formatDate(iso, { month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
}

/** Clean passport hero card — avatar, display name, username, bio (2 lines), home, up to 3 interests. */
export function PassportHero({
  profile,
  isOwner,
  isPrivateView,
  onMenuPress,
  onAvatarPress,
  isFollowing,
  followLoading,
  followContext,
  onFollowPress,
  hasHighlights,
  allHighlightsViewed,
  onHighlightRingPress,
  onNewHighlightPress,
  trustScore,
  trustLabel,
  onTrustInfo,
  privatePendingRequest,
}: {
  profile: OwnProfile | PublicProfile;
  isOwner: boolean;
  /**
   * When true (private profile viewed by a non-friend), the hero shows only
   * avatar, display name, and @handle — no bio, location, interests, or badges.
   * Prevents leaking any private information to outsiders.
   */
  isPrivateView?: boolean;
  /**
   * When true (private profile view), shows "Pending" instead of "Follow"
   * in the non-interactive top-right status badge.
   */
  privatePendingRequest?: boolean;
  onMenuPress?: () => void;
  onAvatarPress?: () => void;
  isFollowing?: boolean;
  followLoading?: boolean;
  followContext?: string;
  onFollowPress?: () => void;
  hasHighlights?: boolean;
  allHighlightsViewed?: boolean;
  onHighlightRingPress?: () => void;
  onNewHighlightPress?: () => void;
  trustScore?: number | null;
  trustLabel?: string | null;
  onTrustInfo?: () => void;
}) {
  const largeText = useWindowDimensions().fontScale > 1.3;
  const username = 'username' in profile ? profile.username : null;
  const identity = {
    displayName: 'displayName' in profile ? profile.displayName : null,
    name: 'name' in profile ? profile.name : null,
    username,
  };
  const resolvedName = primaryIdentityText(identity);
  const handleSubline = secondaryIdentityText(identity);
  const bio = profile.bio;
  const homeCity = profile.homeCity;
  const homeCountry = profile.homeCountry;
  const interests = profile.interests ?? [];
  const shown = interests.slice(0, 3);
  const extra = interests.length - 3;
  const avatarUrl = resolveAvatarUrl(profile.avatarUrl);
  const initials = fallbackInitials(profile);
  const isVerified = isTravelBuddyVerified(profile);
  const isOfficial = (profile as { isOfficial?: boolean }).isOfficial === true;
  const verificationStatus = 'verificationStatus' in profile ? profile.verificationStatus : undefined;
  const ownerPrompt = isOwner ? getVerificationOwnerPrompt(verificationStatus) : null;

  // When rendering the locked minimal view, suppress all private fields.
  const hidePrivateFields = isPrivateView && !isOwner;

  return (
    <View style={styles.card}>
      <PassportHeroBackdrop />
      {!hidePrivateFields && isVerified && <View style={styles.inkStamp}><PassportInkStamp rotate={-8} /></View>}

      {/* Top label */}
      <View style={styles.topRow}>
        <View style={styles.brandRow}>
          <Plane size={16} color={color.ink} />
          <Text style={styles.brand}>{tr('passport.portavaPassport')}</Text>
        </View>
        {isOwner && onMenuPress ? (
          <Pressable
            onPress={onMenuPress}
            hitSlop={8}
            style={styles.menuBtn}
            accessibilityLabel={tr('passport.profileMenu')}
            accessibilityRole="button"
          >
            <MoreHorizontal size={20} color={color.ink} />
          </Pressable>
        ) : isPrivateView && !isOwner ? (
          // Tappable "+" badge when a handler is wired and no request is pending yet.
          // Flips to a static "Pending" label once the request has been sent.
          onFollowPress && !privatePendingRequest ? (
            <Pressable
              onPress={onFollowPress}
              hitSlop={8}
              disabled={followLoading}
              style={styles.followStatusBadge}
              accessibilityRole="button"
              accessibilityLabel={tr('passport.sendFollowRequest')}
            >
              <Text style={styles.followStatusText}>
                {followLoading ? '…' : tr('passport.follow')}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.followStatusBadge}>
              <Text style={styles.followStatusText}>
                {privatePendingRequest ? tr('passport.pending') : tr('passport.follow')}
              </Text>
            </View>
          )
        ) : !isOwner && onFollowPress !== undefined ? (
          <View style={styles.followGroup}>
            <Pressable
              onPress={onFollowPress}
              hitSlop={8}
              disabled={followLoading}
              style={[styles.followBtn, isFollowing && styles.followBtnActive]}
              accessibilityRole="button"
              accessibilityLabel={isFollowing ? tr('passport.followingUnfollowTraveler') : tr('passport.followTraveler')}
            >
              <Text style={[styles.followText, isFollowing && styles.followTextActive]}>
                {followLoading ? '…' : isFollowing ? tr('common.following') : tr('passport.follow')}
              </Text>
            </Pressable>
            {followContext ? (
              <Text style={styles.followContextLabel}>{followContext}</Text>
            ) : null}
          </View>
        ) : null}
      </View>
      <View style={styles.topDivider} />

      {/* Identity row */}
      <View style={[styles.identityRow, largeText && styles.identityStacked]}>
        {/* Avatar wrapped with HighlightRing */}
        <View style={styles.photoBox}>
          <PassportMonogramWatermark size={130} />
          <PhotoBackdrop />
          <HighlightRing
            hasActive={hasHighlights ?? false}
            allViewed={allHighlightsViewed ?? false}
            size={72}
            ringWidth={3}
            gap={3}
            onPress={onHighlightRingPress ?? (isOwner && onAvatarPress ? onAvatarPress : undefined)}
          >
            <View style={styles.photoFrame}>
              {avatarUrl ? (
                <CachedImage source={{ uri: avatarUrl }} style={styles.photo} />
              ) : (
                <View style={[styles.photo, styles.photoEmpty]}>
                  <Text style={styles.initials}>{initials}</Text>
                </View>
              )}
            </View>
          </HighlightRing>
          {isOwner && onNewHighlightPress && (
            <Pressable
              style={styles.cameraOverlay}
              onPress={onNewHighlightPress}
              accessibilityLabel={tr('passport.editProfilePhotoHighlight')}
              accessibilityHint={tr('passport.opensMenuChangeDisplayPhotoAddNew')}
            >
              <Camera size={14} color={color.onInk} />
            </Pressable>
          )}
        </View>

        {/* Details */}
        <View style={styles.details}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={2}>{resolvedName}</Text>
            {isOfficial ? <OfficialBadge size="md" /> : isVerified ? <VerifiedStamp size="md" /> : null}
          </View>
          {handleSubline ? <Text style={styles.handle}>{handleSubline}</Text> : null}
          {!hidePrivateFields && bio ? <TranslatedContent entityType="bio" entityId={profile.id} field="bio" original={bio} style={styles.bio} numberOfLines={2}><Text style={styles.bio} numberOfLines={2}>{bio}</Text></TranslatedContent> : null}
          {!hidePrivateFields && (homeCity || homeCountry) ? (
            <View style={styles.locRow}>
              <MapPin size={12} color={color.deep} />
              <Text style={styles.loc} numberOfLines={largeText ? 2 : 1}>
                {placeWithCountry(homeCity, homeCountry)}
              </Text>
            </View>
          ) : null}
          {!hidePrivateFields && shown.length > 0 && (
            <View style={styles.interests}>
              {shown.map((i) => (
                <View key={i} style={styles.chip}>
                  <Text style={styles.chipText}>{INTEREST_LABEL[i] ?? interestText(i)}</Text>
                </View>
              ))}
              {extra > 0 && (
                <View style={styles.chip}>
                  <Text style={styles.chipText}>{ltrText(`+${extra}`)}</Text>
                </View>
              )}
            </View>
          )}

          {/* Compact badges row: Member since + Trust Score — hidden for private view */}
          {!hidePrivateFields && (
            <View style={styles.badgesRow}>
              {profile.createdAt ? (
                <View style={styles.memberBadge}>
                  <Calendar size={11} color={color.mute} />
                  <Text style={styles.memberText}>
                    {tr('passport.memberSince', { memberSince: fmtMemberSince(profile.createdAt) })}
                  </Text>
                </View>
              ) : null}
              {trustScore != null ? (
                <Pressable
                  style={styles.trustBadge}
                  onPress={onTrustInfo}
                  accessibilityRole="button"
                  accessibilityLabel={tr('passport.trustScoreOut100', { trustScore: Math.round(trustScore), trustLabel: trustLabel ?? tr('passport.trustedTraveler') })}
                  hitSlop={6}
                >
                  <ShieldCheck size={12} color="#0D9B6F" strokeWidth={2.5} />
                  <Text style={styles.trustText}>
                    {tr('passport.trust100', { trustScore: Math.round(trustScore), trustLabel: trustLabel ?? tr('passport.trustedTraveler') })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>
      </View>

      {/* Owner-only verification prompt (unverified / pending / rejected / expired) */}
      {!isVerified && ownerPrompt && !hidePrivateFields && (
        <View style={styles.verifyPrompt}>
          <Text style={styles.verifyPromptText}>{ownerPrompt}</Text>
        </View>
      )}

      {/* MRZ strip — hidden for private view */}
      {!hidePrivateFields && (
        <View style={styles.mrzRow}>
          <Text style={styles.mrzChevron}>‹‹‹‹‹</Text>
          <Text style={styles.mrz} numberOfLines={1}>
            {isVerified
              ? tr('passport.portavaVerifiedTravelIdSocialPassport')
              : tr('passport.portavaSocialPassport')}
          </Text>
          <Text style={styles.mrzChevron}>›››››</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    margin: space.lg,
    borderRadius: radius.lg,
    backgroundColor: '#FBFAF6',
    borderWidth: 1.5,
    borderColor: color.haze,
    padding: space.lg,
    overflow: 'hidden',
    ...shadow.card,
  },
  inkStamp: { position: 'absolute', top: 50, end: 12, zIndex: 1 },
  topRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexShrink: 1, minWidth: 0 },
  brand: { ...t.bodyStrong, color: color.ink, letterSpacing: 0.5, fontSize: 13, flexShrink: 1 },
  topDivider: { height: 1, backgroundColor: color.haze, marginVertical: space.md },

  menuBtn: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.card,
  },
  followBtn: {
    borderWidth: 1, borderColor: color.ink, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 5,
  },
  followBtnActive: { backgroundColor: color.ink },
  followGroup: { alignItems: 'flex-end', gap: 4, marginStart: 'auto', maxWidth: '100%' },
  followText: { ...t.small, color: color.ink, fontWeight: '700' },
  followTextActive: { color: color.onInk },
  followContextLabel: { fontSize: 11, color: color.signal, fontWeight: '600' },
  followStatusBadge: {
    borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 5,
    backgroundColor: color.paperRaised,
  },
  followStatusText: { ...t.small, color: color.mute, fontWeight: '700' as const, fontSize: 11 },

  identityRow: { flexDirection: 'row', gap: space.md },
  identityStacked: { flexDirection: 'column' },

  photoBox: { width: 110, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 4 },
  photoFrame: {
    width: 96, height: 110,
    borderRadius: 8, borderWidth: 2, borderColor: color.paper,
    backgroundColor: color.haze, overflow: 'hidden', ...shadow.card,
  },
  photo: { width: '100%', height: '100%' },
  photoEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#F0EDE8' },
  initials: { fontSize: 26, fontWeight: '700', color: color.mute, letterSpacing: 1 },
  cameraOverlay: {
    position: 'absolute', bottom: 4, end: 4,
    backgroundColor: color.ink, borderRadius: 12, padding: 5,
    borderWidth: 1.5, borderColor: color.paper,
  },

  details: { flex: 1, minWidth: 0, gap: 6 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { ...t.heading, color: color.ink, fontSize: 22, lineHeight: 28, flexShrink: 1 },
  handle: { ...t.small, color: color.mute, fontFamily: 'Courier', fontSize: 12 },
  bio: { ...t.body, color: color.ink, fontSize: 13, lineHeight: 18 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  loc: { ...t.small, color: color.deep, fontWeight: '600', flex: 1, fontSize: 12 },
  interests: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 2 },
  chip: {
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    paddingHorizontal: 8, paddingVertical: 3,
    borderWidth: 1, borderColor: color.haze,
  },
  chipText: { fontSize: 11, color: color.ink, fontWeight: '600' },

  mrzRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, marginTop: space.md, paddingTop: space.md,
    borderTopWidth: 1, borderTopColor: color.haze,
  },
  mrz: { fontFamily: 'Courier', fontSize: 9, color: color.deep, letterSpacing: 1, fontWeight: '700', flex: 1, textAlign: 'center' },
  mrzChevron: { fontFamily: 'Courier', fontSize: 9, color: color.faint },
  verifyPrompt: {
    marginTop: space.sm, alignSelf: 'flex-start',
    backgroundColor: color.paperRaised, borderRadius: radius.pill,
    paddingHorizontal: space.md, paddingVertical: 4,
    borderWidth: 1, borderColor: color.haze,
  },
  verifyPromptText: { ...t.small, color: color.mute, fontWeight: '600', fontSize: 11 },

  badgesRow: {
    flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: 6,
  },
  memberBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: color.haze, borderRadius: radius.pill,
    paddingHorizontal: 8, paddingVertical: 4,
    maxWidth: '100%', flexShrink: 1,
  },
  memberText: { fontSize: 10, color: color.mute, fontWeight: '600', flexShrink: 1 },
  trustBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: 'rgba(13,155,111,0.10)', borderRadius: radius.pill,
    paddingHorizontal: 8, paddingVertical: 4,
    borderWidth: 1, borderColor: 'rgba(13,155,111,0.30)',
    maxWidth: '100%', flexShrink: 1,
  },
  trustText: { fontSize: 10, color: '#0D9B6F', fontWeight: '700', flexShrink: 1 },
});
