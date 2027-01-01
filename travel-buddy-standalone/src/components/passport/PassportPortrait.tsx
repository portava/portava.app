/**
 * PassportPortrait: the photograph of an identity page. A passport photo is a standing rectangle, so the highlight
 * ring that is a circle around every other avatar is a frame here. It says and does what HighlightRing does.
 */
import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { fallbackInitials, resolveAvatarUrl } from '../../utils/identity.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { useMediaScopeKey } from '../../hooks/useMediaScopeKey.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { ImagePressable } from '../ui/ImagePressable.tsx';

const RADIUS = 18;
const FRAME = 3;
const GAP = 3;

interface PassportPortraitProps {
  profile: OwnProfile | PublicProfile;
  width: number;
  height: number;
  /** The person has a highlight that is still open. */
  hasActive: boolean;
  allViewed: boolean;
  /** Opens the highlights, or the composer for an owner without one. */
  onRingPress?: () => void;
  ringLabel: string;
  onPress?: () => void;
}

export function PassportPortrait({ profile, width, height, hasActive, allViewed, onRingPress, ringLabel, onPress }: PassportPortraitProps) {
  const avatarUrl = resolveAvatarUrl(profile.avatarUrl);
  // A photo this viewer cannot load gives way to the initials, as in every other avatar. Its "Retry" would lie half
  // under the stamp and the camera, and to somebody without an account it would promise what cannot come.
  const [failed, setFailed] = useState<string | null>(null);
  const source = `${useMediaScopeKey()} ${avatarUrl}`;
  const photo = (
    <DisplayMediaImage
      uri={failed === source ? null : avatarUrl}
      onError={() => setFailed(source)}
      thumbnailWidth={450}
      width={width}
      height={height}
      style={s.photo}
      fallback={
        <View style={[StyleSheet.absoluteFill, s.initialsBox]}>
          <Text style={[s.initials, { fontSize: width * 0.42, lineHeight: width * 0.5 }]} allowFontScaling={false}>{fallbackInitials(profile)}</Text>
        </View>
      }
    />
  );
  const portrait = onPress ? (
    <ImagePressable accessibilityRole="button" accessibilityLabel="Profile photo" onPress={onPress}
      style={({ pressed }) => pressed && s.pressed}>
      {photo}
    </ImagePressable>
  ) : (
    <View accessible accessibilityRole="image" accessibilityLabel="Profile photo">{photo}</View>
  );

  const frame = hasActive ? [s.frame, allViewed ? s.frameViewed : s.frameNew] : undefined;
  if (!onRingPress) return <View style={frame}>{portrait}</View>;
  return (
    // The photograph has a press of its own, so the frame gets its own stop for a screen reader instead of grouping it.
    // A browser would still stop at the frame itself, without a name to say.
    <Pressable accessible={false} {...(Platform.OS === 'web' ? { tabIndex: -1 as const } : null)} onPress={onRingPress} hitSlop={4} style={frame}>
      <View
        style={StyleSheet.absoluteFill}
        accessible
        accessibilityRole="button"
        accessibilityLabel={ringLabel}
        accessibilityValue={spokenValue(hasActive && (allViewed ? 'All viewed' : 'New highlights'))}
        accessibilityActions={[{ name: 'activate' }]} onAccessibilityTap={onRingPress /* VoiceOver: the photograph lies over the middle */}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'activate') onRingPress();
        }}
      />
      {portrait}
    </Pressable>
  );
}

const s = StyleSheet.create({
  photo: { borderRadius: RADIUS, backgroundColor: brand.ink },
  initialsBox: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  initials: { color: brand.paper, fontWeight: '900', letterSpacing: -3 },
  frame: { padding: GAP, borderWidth: FRAME, borderRadius: RADIUS + GAP + FRAME, margin: -(GAP + FRAME) },
  frameNew: { borderColor: brand.orange },
  frameViewed: { borderColor: brand.secondary },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
});
