/**
 * TagPreviewSheet — bottom-sheet entity preview for @mention and #hashtag spans.
 *
 * Entity types:
 *   user    — fetches /api/users/by-handle/:handle; shows avatar, name, bio, followers, View CTA
 *   hashtag — fetches /api/hashtags/:slug; shows usage count, Follow/Unfollow, View feed CTA
 *   trip    — minimal card (no fetch); shows Plane icon + label + View trip CTA
 *   circle  — minimal card (no fetch); shows Users icon + label + View circle CTA
 *   event   — minimal card (no fetch); shows Calendar icon + label + View event CTA
 *   place   — minimal card (no fetch); shows MapPin icon + label + View place CTA
 */
import React, { useEffect, useState } from 'react';
import {
  Modal, View, Text, Pressable, StyleSheet, ActivityIndicator, Image, Alert,
} from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { Avatar } from './ui/Avatar.tsx';
import {
  X, Hash, User, Plane, Users, Calendar, MapPin, Flag,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import {
  getHashtag, getUserByHandle, followHashtag, unfollowHashtag, reportHashtag,
  type HashtagMeta, type UserPreview,
} from '../services/hashtag.ts';
import type { RichTextEntityType } from './RichText.tsx';
import { errorCopy } from '../lib/errorCopy.ts'; import { TryAgain } from './ui/TryAgain.tsx'; import { forThisAccount } from '../services/forThisAccount.ts'; import { formatNumber, tr } from '../i18n/index.ts'; import { letterOf, nameWords } from '../lib/signNames.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

/** Entity types that can be previewed in this sheet (superset of RichTextEntityType). */
export type PreviewEntityType = RichTextEntityType | 'hashtag';

// ── Props ──────────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  type: PreviewEntityType;
  /** entity id — handle for users, slug for hashtags, UUID for everything else */
  id: string;
  /** display text from the span (used as fallback label for minimal cards) */
  label?: string;
  onClose: () => void;
  /** called when the user wants to navigate to the entity's full screen */
  onNavigate: () => void;
}

// ── Minimal entity card (for types without a quick-preview API) ────────────────

function MinimalCard({
  icon: Icon, iconBg, iconColor, title, subtitle, ctaLabel, onNavigate, onClose,
}: {
  icon: React.ComponentType<{ size: number; color: string }>;
  iconBg: string;
  iconColor: string;
  title: string;
  subtitle?: string;
  ctaLabel?: string;
  onNavigate?: () => void;
  onClose: () => void;
}) {
  return (
    <View style={s.card}>
      <View style={[s.typeIconWrap, { backgroundColor: iconBg }]}>
        <Icon size={28} color={iconColor} />
      </View>
      <Text style={s.entityTitle} numberOfLines={2}>{title}</Text>
      {subtitle && <Text style={s.entitySub}>{subtitle}</Text>}
      <View style={s.ctaRow}>
        {ctaLabel && onNavigate ? (
          <Pressable style={s.viewBtnFull} onPress={onNavigate} accessibilityRole="button" accessibilityLabel={ctaLabel}>
            <Text style={s.viewBtnFullText}>{ctaLabel}</Text>
          </Pressable>
        ) : (
          <Pressable style={s.dimBtnFull} onPress={onClose}>
            <Text style={s.dimBtnText}>{tr('common.close')}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// ── Hashtag card ──────────────────────────────────────────────────────────────

function HashtagCard({
  data, following, followBusy, onFollow, onNavigate,
}: {
  data: HashtagMeta;
  following: boolean;
  followBusy: boolean;
  onFollow: () => void;
  onNavigate: () => void;
}) {
  const [reportBusy, setReportBusy] = useState(false);

  function handleReport() {
    Alert.alert(
      tr('posts.reportHashtag'),
      tr('posts.whyAreYouReporting', { tag: `#${data.slug}` }),
      [
        {
          text: tr('posts.spam'),
          onPress: forThisAccount(() => submitReport('spam')),
        },
        {
          text: tr('posts.misleading'),
          onPress: forThisAccount(() => submitReport('misleading')),
        },
        {
          text: tr('posts.abusive'),
          onPress: forThisAccount(() => submitReport('abusive')),
        },
        { text: tr('common.cancel'), style: 'cancel' },
      ],
      { cancelable: true },
    );
  }

  async function submitReport(reason: 'spam' | 'misleading' | 'abusive') {
    setReportBusy(true);
    const res = await reportHashtag(data.slug, reason);
    setReportBusy(false);
    if (res.ok) {
      Alert.alert(tr('posts.reportSubmitted'), tr('posts.thanksHelpingKeepPortavaSafe'));
    } else {
      Alert.alert(tr('posts.couldNotSubmitReport'), errorCopy(res.error, tr('common.pleaseTryAgain')));
    }
  }

  return (
    <View style={s.card}>
      <View style={[s.typeIconWrap, { backgroundColor: color.deep + '15' }]}>
        <Hash size={28} color={color.deep} />
      </View>
      <Text style={s.hashtagSlug}>#{data.slug}</Text>
      <Text style={s.entitySub}>
        {tr('posts.numberOfPosts', { count: data.usageCount, number: formatNumber(data.usageCount) })}
        {data.topCity ? `  ·  ${tr('posts.topCity', { topCity: data.topCity })}` : ''}
      </Text>
      <View style={s.ctaRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={following ? tr('common.following') : tr('common.follow')}
          accessibilityState={{ busy: Boolean(followBusy) }}
          style={[s.followBtn, following && s.followBtnActive]}
          onPress={onFollow}
          disabled={followBusy}
        >
          {followBusy
            ? <ActivityIndicator size="small" color={following ? color.deep : color.onInk} />
            : <Text style={[s.followBtnText, following && s.followBtnTextActive]}>
                {following ? tr('common.following') : tr('common.follow')}
              </Text>
          }
        </Pressable>
        <Pressable style={s.viewBtn} onPress={onNavigate}>
          <Text style={s.viewBtnText}>{tr('posts.viewFeed')}</Text>
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tr('posts.reportHashtag')}
        accessibilityState={{ busy: Boolean(reportBusy) }}
        style={s.reportBtn} onPress={handleReport} disabled={reportBusy}>
        {reportBusy
          ? <ActivityIndicator size="small" color={color.mute} />
          : <>
              <Flag size={12} color={color.mute} />
              <Text style={s.reportBtnText}>{tr('posts.reportHashtag')}</Text>
            </>
        }
      </Pressable>
    </View>
  );
}

// ── User card ─────────────────────────────────────────────────────────────────

function UserCard({ data, onNavigate }: { data: UserPreview; onNavigate: () => void }) {
  const initials = nameWords(
    data.name ?? data.handle,
  )
    .slice(0, 2)
    .map(letterOf)
    .join('');
  return (
    <View style={s.card}>
      <View style={s.userRow}>
        <Avatar uri={data.avatarUrl} name={data.name ?? data.handle} size={56} />
        <View style={s.userInfo}>
          <Text style={s.userName}>{data.name ?? data.handle}</Text>
          <Text style={s.userHandle}>@{data.handle}</Text>
          {data.followersCount != null && (
            <Text style={s.entitySub}>{tr('posts.followers', { count: data.followersCount, number: formatNumber(data.followersCount) })}</Text>
          )}
        </View>
      </View>
      {!!data.bio && <Text style={s.userBio} numberOfLines={3}>{data.bio}</Text>}
      <Pressable style={s.viewBtnFull} onPress={onNavigate}>
        <Text style={s.viewBtnFullText}>{tr('common.viewProfile')}</Text>
      </Pressable>
    </View>
  );
}

// ── Root sheet ────────────────────────────────────────────────────────────────

export function TagPreviewSheet({ visible, type, id, label, onClose, onNavigate }: Props) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [hashtagData, setHashtagData] = useState<HashtagMeta | null>(null);
  const [userData, setUserData] = useState<UserPreview | null>(null);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);

  useEffect(() => {
    if (!visible || !id) return;
    setError(null);
    setHashtagData(null);
    setUserData(null);

    if (type === 'hashtag') {
      setLoading(true);
      getHashtag(id).then((res) => {
        setLoading(false);
        if (res.ok && res.data) {
          setHashtagData(res.data);
          setFollowing(res.data.isFollowing);
        } else {
          setError(errorCopy(res.error, tr('posts.couldNotLoadHashtag')));
        }
      });
    } else if (type === 'user') {
      setLoading(true);
      getUserByHandle(id).then((res) => {
        setLoading(false);
        if (res.ok && res.data) {
          setUserData(res.data);
          setFollowing(res.data.isFollowing ?? false);
        } else {
          setError(errorCopy(res.error, tr('posts.couldNotLoadUser')));
        }
      });
    }
    // other types use minimal cards — no fetch required
  }, [visible, type, id, attempt]);

  async function handleFollow() {
    if (followBusy || type !== 'hashtag') return;
    setFollowBusy(true);
    const res = following ? await unfollowHashtag(id) : await followHashtag(id);
    if (res.ok) setFollowing((v) => !v);
    else notDone(following ? 'unfollow this tag' : 'follow this tag', res.error);
    setFollowBusy(false);
  }

  /** Strip the @ prefix from a displayText label for plain entity names. */
  function stripPrefix(raw: string | undefined) {
    if (!raw) return '';
    return raw.replace(/^[@#]/, '').trim();
  }

  function renderContent() {
    if (loading) {
      return (
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      );
    }
    if (error) {
      return (
        <View style={s.center}>
          <Text style={s.errorText}>{error}</Text>
          <TryAgain onPress={() => setAttempt((n) => n + 1)} />
        </View>
      );
    }

    switch (type) {
      case 'hashtag':
        return hashtagData ? (
          <HashtagCard
            data={hashtagData}
            following={following}
            followBusy={followBusy}
            onFollow={handleFollow}
            onNavigate={onNavigate}
          />
        ) : null;

      case 'user':
        return userData ? (
          <UserCard data={userData} onNavigate={onNavigate} />
        ) : null;

      case 'trip':
        return (
          <MinimalCard
            icon={Plane}
            iconBg={color.deep + '18'}
            iconColor={color.deep}
            title={stripPrefix(label) || tr('posts.trip')}
            subtitle={tr('posts.trip')}
            ctaLabel={tr('posts.viewTrip')}
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      case 'circle':
        return (
          <MinimalCard
            icon={Users}
            iconBg={color.warn + '18'}
            iconColor={color.warn}
            title={stripPrefix(label) || tr('posts.circle')}
            subtitle={tr('posts.circle')}
            ctaLabel={tr('posts.viewCircle')}
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      case 'event':
        return (
          <MinimalCard
            icon={Calendar}
            iconBg={'#8B5CF6' + '18'}
            iconColor="#8B5CF6"
            title={stripPrefix(label) || tr('posts.event')}
            subtitle={tr('posts.event')}
            ctaLabel={tr('posts.viewEvent')}
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      case 'place':
        return (
          <MinimalCard
            icon={MapPin}
            iconBg={color.success + '18'}
            iconColor={color.success}
            title={stripPrefix(label) || tr('posts.place')}
            subtitle={tr('posts.place')}
            ctaLabel={tr('posts.viewPlace')}
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      default:
        return null;
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        <View style={s.grab} />
        <View style={s.header}>
          <Text style={s.headerLabel}>
            {type === 'hashtag' ? tr('posts.hashtag') :
             type === 'user'    ? tr('posts.user') :
             type === 'trip'    ? tr('posts.trip') :
             type === 'circle'  ? tr('posts.circle') :
             type === 'event'   ? tr('posts.event') : tr('posts.place')}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.closeTagPreview')} onPress={onClose} hitSlop={10}>
            <X size={18} color={color.ink} />
          </Pressable>
        </View>
        {renderContent()}
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(17,17,15,0.45)' },
  sheet: {
    backgroundColor: color.paperRaised, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    ...shadow.float,
  },
  grab: {
    width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze,
    alignSelf: 'center', marginTop: 10, marginBottom: 4,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  headerLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: space.xxxl },
  errorText: { ...t.small, color: color.mute, textAlign: 'center' },

  card: { paddingHorizontal: space.lg, paddingBottom: space.lg, alignItems: 'center', gap: space.md },

  typeIconWrap: {
    width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  hashtagSlug: { ...t.title, color: color.ink, textAlign: 'center' },
  entityTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center', fontWeight: '700' },
  entitySub: { ...t.small, color: color.mute },

  reportBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingVertical: space.xs, opacity: 1, // was 0.6, which drew its label at 1.8:1; it is an active control, so it keeps full contrast (census-media §33.13)
  },
  reportBtnText: { ...t.small, color: color.mute, flexShrink: 1 },

  ctaRow: { flexDirection: 'row', gap: space.sm, width: '100%', paddingTop: space.xs },
  followBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: 12, borderRadius: radius.pill,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  followBtnActive: {
    backgroundColor: color.deep + '18', borderWidth: 1.5, borderColor: color.deep,
  },
  followBtnText: { ...t.bodyStrong, textAlign: 'center', color: color.onInk, fontWeight: '700' },
  followBtnTextActive: { color: color.deep },
  viewBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: 12, borderRadius: radius.pill,
    backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  viewBtnText: { ...t.bodyStrong, textAlign: 'center', color: color.ink, fontWeight: '700' },

  viewBtnFull: {
    width: '100%', paddingHorizontal: space.xs, paddingVertical: 12, borderRadius: radius.pill,
    backgroundColor: color.ink, alignItems: 'center',
  },
  viewBtnFullText: { ...t.bodyStrong, textAlign: 'center', color: color.onInk, fontWeight: '700' },
  dimBtnFull: {
    width: '100%', paddingHorizontal: space.xs, paddingVertical: 12, borderRadius: radius.pill,
    backgroundColor: color.haze, alignItems: 'center',
  },
  dimBtnText: { ...t.bodyStrong, textAlign: 'center', color: color.muteStrong, fontWeight: '600' },

  userRow: { flexDirection: 'row', gap: space.md, alignItems: 'center', alignSelf: 'stretch' },
  avatar: { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, backgroundColor: color.haze },
  userInfo: { flex: 1, gap: 2 },
  userName: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  userHandle: { ...t.small, color: color.mute },
  userBio: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 20, alignSelf: 'stretch' },
});
