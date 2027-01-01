/**
 * PrivateProfileWall — lock section shown when the viewer cannot access a
 * private profile.  Renders a minimal identity header (avatar initials,
 * display name, @handle) followed by the private-account badge, lock
 * message, and friend-request CTA.
 *
 * Never renders bio, location, stats, or tab content.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Lock } from 'lucide-react-native';
import { PrivateRequestButton } from '../ui/PrivateRequestButton.tsx';
import { brand, voice } from '../../theme/brand.ts';
import { space, radius, avatar } from '../../theme/tokens.ts';

/** Minimal safe fields from the private sentinel DTO. */
export interface PrivateProfilePreview {
  id: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

interface Props {
  profile: PrivateProfilePreview;
  friendRequestPending?: boolean;
  isOwnProfile?: boolean;
  /** Called after a successful Send Request so the parent can update its own UI state. */
  onRequestSent?: () => void;
}

/** First character of displayName, falling back to handle, uppercased. */
function getInitial(displayName: string | null, handle: string | null): string {
  const primary = displayName ?? handle ?? '?';
  return primary.charAt(0).toUpperCase();
}

export function PrivateProfileWall({
  profile,
  friendRequestPending = false,
  isOwnProfile = false,
  onRequestSent,
}: Props) {
  const { handle, displayName, avatarUrl } = profile;

  // Derive initials for the avatar fallback: prefer first char of display name,
  // fall back to first char of handle.
  const initial = getInitial(displayName, handle);

  return (
    <View style={s.container}>
      {/* Avatar — initials placeholder when no image URL is available */}
      {!avatarUrl ? (
        <View style={s.avatarPlaceholder}>
          <Text style={s.avatarInitial}>{initial}</Text>
        </View>
      ) : null}

      {/* Identity */}
      {displayName ? <Text style={s.displayName}>{displayName}</Text> : null}
      {handle ? <Text style={s.handle}>@{handle}</Text> : null}

      {/* Private-account badge */}
      <View style={s.privateBadge}>
        <Lock size={16} color={brand.ink} strokeWidth={2.3} />
        <Text style={s.privateBadgeText}>Private account</Text>
      </View>

      {/* Lock message */}
      <Text style={s.wallMessage}>
        {friendRequestPending
          ? 'Your request is pending. The owner must accept before you can view their Passport.'
          : 'Send a friend request to view this Passport.'}
      </Text>

      {!isOwnProfile ? (
        <PrivateRequestButton
          userId={profile.id}
          initialPending={friendRequestPending}
          onRequestSent={onRequestSent}
          style={s.cta}
        />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    alignItems: 'center', paddingTop: space.xl, paddingBottom: space.xxxl, paddingHorizontal: space.xl, gap: space.md,
    width: '100%', maxWidth: 480, alignSelf: 'center',
  },
  avatarPlaceholder: {
    width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2, backgroundColor: brand.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarInitial: { fontSize: 30, lineHeight: 36, fontWeight: '800', color: brand.paper },
  displayName: { ...voice.section, color: brand.ink, textAlign: 'center' },
  handle: { fontSize: 16, lineHeight: 21, color: brand.secondary, textAlign: 'center' },
  privateBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: brand.soft, borderRadius: radius.pill,
    paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  privateBadgeText: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '700', color: brand.ink },
  wallMessage: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, textAlign: 'center', maxWidth: 320 },
  cta: { marginTop: space.sm, minWidth: 200 },
});
