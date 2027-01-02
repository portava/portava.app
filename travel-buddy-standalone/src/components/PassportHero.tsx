/**
 * PassportHero: the passport of a person as it is handed over. The cover carries their name, the last word hanging; the
 * identity page lies over its lower edge, with their photograph, where they live, how they put it themselves, and what
 * the viewer can do. Beside /passport/[username], this is the first page of the social profile (/u/[username]).
 */
import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Camera, Check, Clock, MoreHorizontal, ShieldCheck, UserCheck, UserPlus } from 'lucide-react-native';
import type { OwnProfile, PublicProfile } from '../types/models.ts';
import type { TravelerStateView } from '../services/passportProjection.ts';
import { isTravelBuddyVerified, getVerificationOwnerPrompt, checkedIdentity } from '../lib/verification.ts';
import { truncateDisplayName } from '../utils/identity.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { spokenValue } from '../lib/spokenValue.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { avatar } from '../theme/tokens.ts';
import { OfficialBadge } from './OfficialBadge.tsx';
import { TranslatedContent } from './TranslatedContent.tsx';
import { COVER_LAP, PassportCover } from './passport/PassportCover.tsx';
import { PassportPortrait } from './passport/PassportPortrait.tsx';
import { PassportSecurityPattern } from './passport/PassportSecurityPattern.tsx';
import { TravelerStateChip } from './passport/TravelerStateChip.tsx';
import { machineReadable } from './passport/machineReadable.ts';
import { hangLast } from './profile/hangLast.ts';
import { interestWord } from './profile/interestLabels.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';

/** Every advance of a monospaced face is about this share of its size. */
const MONO_ADVANCE = 0.602;
const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' });

function fmtMemberSince(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
}

/** One line of the identity page: what it is, and under it what it says. */
function Field({ label, small, children }: { label: string; /** On a narrow phone, where "Photography," is wider than the column. */ small?: boolean; children: React.ReactNode }) {
  return (
    <View>
      <Text style={s.fieldLabel}>{label}</Text>
      {typeof children === 'string' ? <Text style={[s.fieldValue, small && s.fieldValueSmall]}>{children}</Text> : children}
    </View>
  );
}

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
  travelerState,
  children,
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
   * in the non-interactive status badge.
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
  /** Where they are now, as the server projects it for this viewer. */
  travelerState?: TravelerStateView | null;
  /** The other actions, beside and under "Follow". */
  children?: React.ReactNode;
}) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [pageWidth, setPageWidth] = useState(Math.min(windowWidth, 720) - 32);
  const username = 'username' in profile ? profile.username : null;
  const identity = {
    displayName: 'displayName' in profile ? profile.displayName : null,
    name: 'name' in profile ? profile.name : null,
    username,
  };
  const resolvedName = truncateDisplayName(primaryIdentityText(identity));
  const handleSubline = secondaryIdentityText(identity);
  const bio = profile.bio;
  const home = [profile.homeCity, profile.homeCountry].filter(Boolean).join(', ');
  const interests = profile.interests ?? [];
  const shown = interests.slice(0, 3).map(interestWord);
  const extra = interests.length - 3;
  const isVerified = isTravelBuddyVerified(profile);
  const isOfficial = (profile as { isOfficial?: boolean }).isOfficial === true;
  const verificationStatus = 'verificationStatus' in profile ? profile.verificationStatus : undefined;
  const ownerPrompt = isOwner && !checkedIdentity(profile) ? getVerificationOwnerPrompt(verificationStatus) : null;

  // When rendering the locked minimal view, suppress all private fields.
  const hidePrivateFields = isPrivateView && !isOwner;

  const inner = pageWidth - PAGE_PAD * 2;
  // With large letters the fields go under the photograph instead of beside it.
  const stacked = fontScale > 1.3 || inner / fontScale < 230;
  const small = !stacked && inner / fontScale < 280;
  const portrait = Math.round(Math.max(112, Math.min(196, inner * 0.45)));
  // What is printed at the foot. Only what the page above already says.
  const printSize = Math.max(10.5, Math.min(16, inner / (36 * MONO_ADVANCE)));
  const machineLines = hidePrivateFields ? [] : machineReadable({ name: resolvedName, username, place: profile.homeCountry ?? profile.homeCity }, Math.floor(inner / (printSize * MONO_ADVANCE)));
  const heldBack = Boolean(followLoading);

  return (
    <View>
      <PassportCover {...hangLast(resolvedName)} overlap={COVER_LAP + 14}>
        {handleSubline || isOfficial || isVerified || onMenuPress ? (
          <View style={s.underName}>
            {handleSubline ? <Text style={s.handle}>{handleSubline}</Text> : null}
            {isOfficial ? <OfficialBadge size="md" /> : !hidePrivateFields && isVerified ? (
              <View style={s.seal}><VerifiedStamp size="md" dark /><Text style={s.sealWords}>Verified</Text></View>
            ) : null}
            {isOwner && onMenuPress ? (
              <Pressable onPress={onMenuPress} hitSlop={6} style={({ pressed }) => [s.menu, pressed && s.pressed]} accessibilityLabel="Profile menu" accessibilityRole="button">
                <MoreHorizontal size={24} strokeWidth={2.3} color={brand.paper} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </PassportCover>

      <View style={s.page} onLayout={event => setPageWidth(event.nativeEvent.layout.width)}>
        <PassportSecurityPattern opacity={0.2} size={pageWidth * 1.05} style={s.weave} />
        <View style={[s.identity, stacked && s.identityStacked]}>
          <View style={s.portrait}>
            <PassportPortrait
              profile={profile}
              width={portrait}
              height={Math.round(portrait * 1.26)}
              hasActive={hasHighlights ?? false}
              allViewed={allHighlightsViewed ?? false}
              onRingPress={onHighlightRingPress ?? (isOwner ? onAvatarPress : undefined)}
              ringLabel={isOwner ? (hasHighlights ? 'Open your highlights' : 'Profile photo') : `Open highlights for ${resolvedName}`}
            />
            {isOwner && onNewHighlightPress ? (
              <Pressable accessibilityRole="button"
                style={({ pressed }) => [s.camera, pressed && s.pressed]}
                onPress={onNewHighlightPress}
                accessibilityLabel="Edit profile photo or highlight"
                accessibilityHint="Opens a menu to change your display photo or add a new highlight"
              >
                <Camera size={20} strokeWidth={2.2} color={brand.ink} />
              </Pressable>
            ) : null}
          </View>

          <View style={[s.fields, stacked && s.fieldsStacked]}>
            {!hidePrivateFields && home ? <Field small={small} label="Home">{home}</Field> : null}
            {!hidePrivateFields && shown.length > 0 ? (
              <Field small={small} label="Travels for">{`${shown.join(', ')}${extra > 0 ? ` +${extra}` : ''}`}</Field>
            ) : null}
            {!hidePrivateFields && trustScore != null ? (
              <Pressable
                style={({ pressed }) => pressed && s.pressed}
                onPress={onTrustInfo}
                accessibilityRole="button"
                accessibilityLabel={`Trust Score ${Math.round(trustScore)} out of 100, ${trustLabel ?? 'Trusted Traveler'}`}
                hitSlop={10}
              >
                <View style={s.trust}>
                  <ShieldCheck size={18} color={brand.ink} strokeWidth={2.3} />
                  <Text style={s.fieldValue}>{`Trust ${Math.round(trustScore)} / 100`}</Text>
                </View>
                <Text style={s.fieldLabel}>{trustLabel ?? 'Trusted Traveler'}</Text>
              </Pressable>
            ) : null}
            {!hidePrivateFields && profile.createdAt ? <Field small={small} label="Member since">{fmtMemberSince(profile.createdAt)}</Field> : null}
            {hidePrivateFields ? (
              // Tappable when a handler is wired and no request is pending yet.
              // Flips to a static "Pending" label once the request has been sent.
              onFollowPress && !privatePendingRequest ? (
                <Pressable
                  onPress={onFollowPress}
                  hitSlop={8}
                  disabled={followLoading}
                  style={({ pressed }) => [s.pill, s.pillPaper, pressed && s.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Send follow request" accessibilityState={{ disabled: heldBack, busy: heldBack }}
                >
                  {followLoading ? <ActivityIndicator size="small" color={brand.ink} /> : (
                    <><UserPlus size={19} strokeWidth={2.2} color={brand.ink} /><Text style={s.pillWords}>Follow</Text></>
                  )}
                </Pressable>
              ) : (
                <View style={[s.pill, s.pillStill]}>
                  {privatePendingRequest ? <Clock size={19} strokeWidth={2.2} color={brand.ink} /> : <UserPlus size={19} strokeWidth={2.2} color={brand.ink} />}
                  <Text style={s.pillWords}>{privatePendingRequest ? 'Pending' : 'Follow'}</Text>
                </View>
              )
            ) : null}
          </View>
        </View>

        {travelerState && !hidePrivateFields ? <View style={s.now}><TravelerStateChip state={travelerState} /></View> : null}

        {!hidePrivateFields && bio ? (
          <View style={s.bioBox}>
            <TranslatedContent entityType="bio" entityId={profile.id} field="bio" original={bio} style={s.bio} numberOfLines={3}><Text style={s.bio} numberOfLines={3}>{bio}</Text></TranslatedContent>
          </View>
        ) : null}

        {/* Owner-only verification prompt (unverified / pending / rejected / expired) */}
        {!isVerified && ownerPrompt && !hidePrivateFields ? (
          <View style={s.prompt}>
            <ShieldCheck size={20} strokeWidth={2.2} color={brand.ink} />
            <Text style={s.promptWords}>{ownerPrompt}</Text>
          </View>
        ) : null}

        {!isOwner && !hidePrivateFields && (onFollowPress !== undefined || children) ? (
          <View style={s.actions}>
            {followContext ? (
              <View style={s.context}>
                <Check size={18} strokeWidth={2.4} color={brand.ink} />
                <Text style={s.contextWords}>{followContext}</Text>
              </View>
            ) : null}
            {onFollowPress !== undefined ? (
              <Pressable
                onPress={onFollowPress}
                disabled={followLoading}
                style={({ pressed }) => [s.pill, s.beside, isFollowing ? s.pillInk : s.pillOrange, pressed && s.pressed]}
                accessibilityRole="button"
                accessibilityLabel={isFollowing ? 'Following. Unfollow traveler' : 'Follow traveler'} accessibilityState={{ disabled: heldBack, busy: heldBack }}
                accessibilityValue={spokenValue(followContext)}
              >
                {followLoading ? <ActivityIndicator size="small" color={isFollowing ? brand.paper : brand.ink} />
                  : isFollowing ? <><UserCheck size={20} strokeWidth={2.2} color={brand.paper} /><Text style={[s.pillWords, s.onInk]}>Following</Text></>
                  : <><UserPlus size={20} strokeWidth={2.2} color={brand.ink} /><Text style={s.pillWords}>Follow</Text></>}
              </Pressable>
            ) : null}
            {children}
          </View>
        ) : null}

        {machineLines.length > 0 ? (
          <View style={s.machine} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
            {machineLines.map((line, at) => (
              <Text key={at} style={[s.machineLine, { fontSize: printSize, lineHeight: printSize * 1.5 }]} allowFontScaling={false} numberOfLines={1} ellipsizeMode="clip">{line}</Text>
            ))}
          </View>
        ) : <View style={s.foot} />}
      </View>
    </View>
  );
}

const PAGE_PAD = 20;

const s = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  underName: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6, paddingHorizontal: 24, marginTop: 14 },
  handle: { fontSize: 18, lineHeight: 24, letterSpacing: -0.35, fontWeight: '600', color: brand.onInk },
  seal: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  sealWords: { ...voice.button, color: brand.paper },
  menu: { width: avatar.s44, height: avatar.s44, marginLeft: 'auto', marginRight: -10, alignItems: 'center', justifyContent: 'center' },

  page: { marginHorizontal: 16, marginTop: -COVER_LAP, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.tint, paddingHorizontal: PAGE_PAD, paddingTop: PAGE_PAD },
  weave: { right: '-34%', bottom: undefined, top: '-6%' },
  identity: { flexDirection: 'row', alignItems: 'stretch', gap: 20 },
  identityStacked: { flexDirection: 'column', alignItems: 'flex-start' },
  portrait: { alignSelf: 'flex-start' },
  camera: { position: 'absolute', right: -10, bottom: -10, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  fields: { flex: 1, minWidth: 0, gap: 14, justifyContent: 'flex-end', paddingBottom: 2 },
  fieldsStacked: { flex: 0, width: '100%' },
  fieldLabel: { fontSize: 14, lineHeight: 18, letterSpacing: -0.2, fontWeight: '500', color: brand.secondary },
  fieldValue: { fontSize: 19, lineHeight: 23, letterSpacing: -0.5, fontWeight: '800', color: brand.ink },
  fieldValueSmall: { fontSize: 16, lineHeight: 20 },
  trust: { flexDirection: 'row', alignItems: 'center', gap: 6 },

  now: { marginTop: 20 },
  bioBox: { marginTop: 20 },
  bio: { fontSize: 20, lineHeight: 26, letterSpacing: -0.45, fontWeight: '600', color: brand.ink },
  prompt: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 20 },
  promptWords: { ...voice.button, color: brand.ink, flexShrink: 1 },

  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 24 },
  context: { flexBasis: '100%', flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 4 },
  contextWords: { ...voice.button, color: brand.ink, flexShrink: 1 },
  pill: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 27, paddingHorizontal: 18, paddingVertical: 13 },
  beside: { flexGrow: 1, flexBasis: 132 },
  pillOrange: { backgroundColor: brand.orange },
  pillInk: { backgroundColor: brand.ink },
  pillPaper: { backgroundColor: brand.paper },
  pillStill: { paddingHorizontal: 0, justifyContent: 'flex-start' },
  pillWords: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink, flexShrink: 1 },
  onInk: { color: brand.paper },

  machine: { marginTop: 24, marginHorizontal: -PAGE_PAD, paddingHorizontal: PAGE_PAD, paddingTop: 12, paddingBottom: 16, backgroundColor: 'rgba(255,255,255,0.62)' },
  machineLine: { fontFamily: MONO, fontWeight: '500', color: brand.ink },
  foot: { height: PAGE_PAD },
});
