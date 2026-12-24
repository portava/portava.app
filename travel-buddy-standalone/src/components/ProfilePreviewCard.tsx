import React, { useState, useEffect } from 'react';
import {
  View, Text, Pressable, Modal, ActivityIndicator, StyleSheet,
} from 'react-native';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { getPublicProfile, type PublicProfileCard } from '../services/profile.ts';
import { color, space, radius, type as t, shadow } from '../theme/tokens.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { AvatarImage } from './ui/DisplayMediaImage.tsx'; import { tr } from '../i18n/index.ts';

interface Props {
  username: string | null;
  visible: boolean;
  onClose: () => void;
}

export function ProfilePreviewCard(props: Props) {
  // A preview opened from a different comment must never render the previous
  // person's card or send its navigation action to the newly selected handle.
  return <Preview key={JSON.stringify([props.visible, props.username])} {...props} />;
}

function Preview({ username, visible, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const [profile, setProfile] = useState<PublicProfileCard | null>(null);
  const [state, setState] = useState<'loading' | 'loaded' | 'missing' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!visible || !username) return;
    let current = true;
    setState('loading');
    getPublicProfile(username)
      .then(res => {
        if (!current) return;
        if (res.ok && res.data) {
          setProfile(res.data);
          setState('loaded');
        } else setState(res.errorKind === 'not_found' ? 'missing' : 'failed');
      })
      .catch(() => { if (current) setState('failed'); });
    return () => { current = false; };
  }, [visible, username, attempt]);

  function handleViewProfile() {
    if (!username) return;
    // BUG CC/CD fix: defer navigation until after the sheet close animation.
    closeThenNavigate(onClose, `/u/${username}`);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessible={false} style={s.backdrop} onPress={onClose}>
        <Pressable accessible={false} style={[s.sheet, { paddingBottom: insets.bottom + space.lg }]} onPress={() => {}}>
          <View style={s.handle} />
          <Pressable accessibilityRole="button" accessibilityLabel={tr('profile.closeProfilePreview')} style={s.closeBtn} onPress={onClose} hitSlop={8}>
            <X size={20} color={color.mute} />
          </Pressable>

          {state === 'loading' && (
            <View style={s.center}>
              <ActivityIndicator size="large" color={color.mute} />
            </View>
          )}

          {state === 'missing' && (
            <View style={s.center}>
              <Text style={s.emptyText}>{tr('profile.userNotFound')}</Text>
            </View>
          )}

          {state === 'failed' && (
            <View style={s.center}>
              <Text accessibilityRole="alert" style={s.emptyText}>{tr('profile.couldNotLoadProfile')}</Text>
              <Pressable accessibilityRole="button" style={s.viewBtn} onPress={() => setAttempt(n => n + 1)}>
                <Text style={s.viewBtnText}>{tr('profile.retryProfile')}</Text>
              </Pressable>
            </View>
          )}

          {profile && state === 'loaded' && (
            <View style={s.content}>
              <AvatarImage
                uri={profile.avatarUrl}
                user={{ displayName: profile.displayName, username: profile.username }}
                size={AVATAR_SIZE}
                style={s.avatar}
              />

              <Text style={s.name} numberOfLines={1}>
                {primaryIdentityText({ displayName: profile.displayName, username: profile.username })}
              </Text>
              {secondaryIdentityText({ displayName: profile.displayName, username: profile.username }) && (
                <Text style={s.handleText} numberOfLines={1}>{secondaryIdentityText({ displayName: profile.displayName, username: profile.username })}</Text>
              )}

              {!!profile.bio && (
                <Text style={s.bio} numberOfLines={3}>{profile.bio}</Text>
              )}

              <View style={s.statsRow}>
                <View style={s.stat}>
                  <Text style={s.statNum}>{profile.tripCount ?? 0}</Text>
                  <Text style={s.statLabel}>{tr('profile.trips')}</Text>
                </View>
                <View style={s.statDivider} />
                <View style={s.stat}>
                  <Text style={s.statNum}>{profile.stampCount ?? 0}</Text>
                  <Text style={s.statLabel}>{tr('profile.stamps')}</Text>
                </View>
              </View>

              {!profile.private && (
                <Pressable
                  style={({ pressed }) => [s.viewBtn, pressed && { opacity: 0.8 }]}
                  accessibilityRole="button" onPress={handleViewProfile}
                >
                  <Text style={s.viewBtnText}>{tr('profile.viewFullProfile')}</Text>
                </Pressable>
              )}
            </View>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const AVATAR_SIZE = 80;

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: space.sm,
    paddingHorizontal: space.lg,
    minHeight: 260,
    ...shadow.card,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    alignSelf: 'center',
    marginBottom: space.lg,
  },
  closeBtn: {
    position: 'absolute',
    top: space.lg,
    end: space.lg,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
  emptyText: { ...t.body, color: color.mute },
  content: {
    alignItems: 'center',
    gap: space.sm,
    paddingTop: space.sm,
    paddingBottom: space.md,
  },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    backgroundColor: color.deep, // AvatarImage's own ground: its white initials read 1.2:1 on haze (census-media §33.13)
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: { ...t.heading, color: color.mute, fontWeight: '700' },
  name: { ...t.bodyStrong, color: color.ink, fontWeight: '700', marginTop: space.xs, fontSize: 17 },
  handleText: { ...t.small, color: color.mute },
  bio: {
    ...t.body,
    color: color.ink,
    textAlign: 'center',
    marginTop: space.xs,
    paddingHorizontal: space.md,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xl,
    marginTop: space.sm,
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.haze,
    width: '100%',
    justifyContent: 'center',
  },
  stat: { alignItems: 'center', gap: 2 },
  statNum: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  statLabel: { ...t.small, color: color.mute, fontSize: 11 },
  statDivider: { width: 1, height: 24, backgroundColor: color.haze },
  viewBtn: {
    backgroundColor: color.ink,
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    paddingVertical: 12,
    marginTop: space.sm,
    width: '100%',
    alignItems: 'center',
  },
  viewBtnText: { ...t.bodyStrong, color: color.onInk, fontWeight: '700' },
});
