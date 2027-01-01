/**
 * TagPreviewSheet — bottom-sheet entity preview for @mention and #hashtag spans.
 *
 * Entity types:
 *   user    — fetches /api/users/by-handle/:handle; shows avatar, name, bio, followers, View CTA
 *   hashtag — fetches /api/hashtags/:slug; shows usage count, Follow/Unfollow, View feed CTA
 *   trip    — minimal card (no fetch); shows Plane icon + label + View trip CTA
 *   circle  — minimal card (no fetch); shows the circle label without a destination
 *   event   — minimal card (no fetch); shows Calendar icon + label + View event CTA
 *   place   — minimal card (no fetch); shows MapPin icon + label + View place CTA
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Alert, useWindowDimensions,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { notDone } from '../lib/notDone.ts';
import {
  Hash, Plane, Users, Calendar, MapPin, Flag, WifiOff, type LucideIcon,
} from 'lucide-react-native';
import { space } from '../theme/tokens.ts';
import { brand, displayText } from '../theme/brand.ts';
import { PersonPassport } from './interaction/PersonPassport.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, SheetSkeleton, sheetLook, sizeThatFits } from './ui/SheetParts.tsx';
import { TicketShape } from './ui/Ticket.tsx';
import {
  getHashtag, getUserByHandle, followHashtag, unfollowHashtag, reportHashtag, savedHashtagTarget,
  type HashtagMeta, type UserPreview,
} from '../services/hashtag.ts';
import type { RichTextEntityType } from './RichText.tsx';
import { errorCopy } from '../lib/errorCopy.ts'; import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts'; import { countWord } from '../lib/countWord.ts'; import { forThisAccount } from '../services/forThisAccount.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

/** Entity types that can be previewed in this sheet (superset of RichTextEntityType). */
export type PreviewEntityType = RichTextEntityType | 'hashtag';

// ── Props ──────────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  type: PreviewEntityType;
  /** entity id — handle for users, slug for hashtags, UUID for everything else */
  id: string;
  /** The original mention must still belong to the returned handle. */
  userId?: string;
  /** display text from the span (used as fallback label for minimal cards) */
  label?: string;
  onClose: () => void;
  /** called when the user wants to navigate to the entity's full screen */
  onNavigate: (hashtagId?: string) => void;
}

// ── What was tagged, on a ticket, over its name ────────────────────────────────

function Named({ icon: Icon, name, sub }: { icon: LucideIcon; name: string; sub?: string }) {
  const [width, setWidth] = useState(320);
  const { fontScale } = useWindowDimensions();
  const size = Math.floor(sizeThatFits(name, width, fontScale, 44, 24));
  return (
    <View style={s.named} onLayout={event => setWidth(event.nativeEvent.layout.width - SHEET_PAD * 2)}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={76} height={54} tilted /></View>
        <View><Icon size={28} color={brand.ink} strokeWidth={2.2} /></View>
      </View>
      <Text style={[displayText(size), s.name]} numberOfLines={3}>{name}</Text>
      {sub ? <Text style={s.sub}>{sub}</Text> : null}
    </View>
  );
}

// ── Minimal entity card (for types without a quick-preview API) ────────────────

function MinimalCard({
  icon, title, ctaLabel, onNavigate, onClose,
}: {
  icon: LucideIcon;
  title: string;
  ctaLabel?: string;
  onNavigate?: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <Named icon={icon} name={title} />
      <SheetFoot>
        {ctaLabel && onNavigate
          ? <SheetButton label={ctaLabel} onPress={onNavigate} />
          : <SheetButton tone="quiet" label="Close" onPress={onClose} />}
      </SheetFoot>
    </>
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
  const active = React.useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function handleReport() {
    Alert.alert(
      'Report hashtag',
      `Why are you reporting #${data.slug}?`,
      [
        {
          text: 'Spam',
          onPress: forThisAccount(() => submitReport('spam')),
        },
        {
          text: 'Misleading',
          onPress: forThisAccount(() => submitReport('misleading')),
        },
        {
          text: 'Abusive',
          onPress: forThisAccount(() => submitReport('abusive')),
        },
        { text: 'Cancel', style: 'cancel' },
      ],
      { cancelable: true },
    );
  }

  async function submitReport(reason: 'spam' | 'misleading' | 'abusive') {
    const target = savedHashtagTarget(data.slug, data.id);
    if (!active.current || !target) return;
    setReportBusy(true);
    const res = await reportHashtag(target, reason);
    if (!active.current) return;
    setReportBusy(false);
    if (res.ok && res.data?.ok === true) {
      Alert.alert('Report submitted', 'Thanks for helping keep Rumazi safe.');
    } else {
      Alert.alert('Could not submit report', errorCopy(res.error, 'Please try again.'));
    }
  }

  return (
    <>
      <Named
        icon={Hash}
        name={`#${data.slug}`}
        sub={`${data.usageCount.toLocaleString()} ${data.usageCount === 1 ? 'post' : 'posts'}${data.topCity ? `. Top city: ${data.topCity}` : ''}`}
      />
      <SheetFoot>
        <SheetButton label="View feed" onPress={onNavigate} />
        <SheetButton
          tone={following ? 'quiet' : 'ink'}
          label={following ? 'Following' : 'Follow'}
          onPress={onFollow}
          busy={followBusy}
          disabled={followBusy}
        />
      </SheetFoot>
      <SheetRow
        icon={Flag} label="Report hashtag" accessibilityLabel="Report hashtag" style={s.report}
        accessibilityState={{ busy: Boolean(reportBusy) }} onPress={handleReport} busy={reportBusy} disabled={reportBusy}
      />
    </>
  );
}

// ── User card ─────────────────────────────────────────────────────────────────

function UserCard({ data, onNavigate }: { data: UserPreview; onNavigate: () => void }) {
  return (
    <>
      <View style={s.passport}>
        <PersonPassport
          name={primaryIdentityText(data)}
          handle={handleUnderName(data)}
          username={data.handle}
          avatarUrl={data.avatarUrl}
          bio={data.bio}
          counts={data.followersCount != null ? [{ n: data.followersCount.toLocaleString(), label: countWord(data.followersCount, 'Followers') }] : []}
        />
      </View>
      <SheetFoot><SheetButton label="View profile" onPress={onNavigate} /></SheetFoot>
    </>
  );
}

// ── Root sheet ────────────────────────────────────────────────────────────────

function PreviewContent({ type, id, userId, label, onClose, onNavigate }: Props) {
  const active = React.useRef(false);
  const changing = React.useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [hashtagData, setHashtagData] = useState<HashtagMeta | null>(null);
  const [userData, setUserData] = useState<UserPreview | null>(null);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);

  useEffect(() => {
    let current = true;
    setError(null);
    setHashtagData(null);
    setUserData(null);

    if (type === 'hashtag') {
      setLoading(true);
      getHashtag(id).then((res) => {
        if (!current) return;
        setLoading(false);
        if (res.ok && res.data && res.data.slug === id.toLowerCase()
            && savedHashtagTarget(res.data.slug, res.data.id) && typeof res.data.isFollowing === 'boolean'
            && Number.isSafeInteger(res.data.usageCount) && res.data.usageCount >= 0) {
          setHashtagData(res.data);
          setFollowing(res.data.isFollowing);
        } else {
          setError(errorCopy(res.error, 'This hashtag could not be loaded.'));
        }
      });
    } else if (type === 'user') {
      setLoading(true);
      getUserByHandle(id).then((res) => {
        if (!current) return;
        setLoading(false);
        if (res.ok && res.data && userId && res.data.id === userId && typeof res.data.handle === 'string'
            && res.data.handle.toLowerCase() === id.toLowerCase()) {
          setUserData(res.data);
          setFollowing(res.data.isFollowing ?? false);
        } else {
          setError(errorCopy(res.error, 'This profile could not be loaded.'));
        }
      });
    }
    return () => { current = false; };
  }, [type, id, userId, attempt]);

  async function handleFollow() {
    if (!active.current || changing.current || !hashtagData) return;
    const target = savedHashtagTarget(hashtagData.slug, hashtagData.id);
    if (!target) return;
    changing.current = true;
    setFollowBusy(true);
    try {
      const res = following ? await unfollowHashtag(target) : await followHashtag(target);
      if (!active.current) return;
      if (res.ok && res.data?.ok === true && typeof res.data.following === 'boolean') {
        setFollowing(res.data.following);
      } else {
        notDone(following ? 'unfollow this tag' : 'follow this tag', res.error);
      }
    } finally {
      changing.current = false;
      if (active.current) setFollowBusy(false);
    }
  }

  /** Strip the @ prefix from a displayText label for plain entity names. */
  function stripPrefix(raw: string | undefined) {
    if (!raw) return '';
    return raw.replace(/^[@#]/, '').trim();
  }

  function renderContent() {
    if (loading) {
      return <SheetSkeleton rows={1} face={type === 'user' ? 116 : 64} round={false} />;
    }
    if (error) {
      return <SheetMessage icon={WifiOff} failed title={error} action={{ label: 'Try again', onPress: () => setAttempt((n) => n + 1) }} />;
    }

    switch (type) {
      case 'hashtag':
        return hashtagData ? (
          <HashtagCard
            data={hashtagData}
            following={following}
            followBusy={followBusy}
            onFollow={handleFollow}
            onNavigate={() => onNavigate(hashtagData.id)}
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
            title={stripPrefix(label) || 'Trip'}
            ctaLabel="View trip"
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      case 'circle':
        return (
          <MinimalCard
            icon={Users}
            title={stripPrefix(label) || 'Circle'}
            onClose={onClose}
          />
        );

      case 'event':
        return (
          <MinimalCard
            icon={Calendar}
            title={stripPrefix(label) || 'Event'}
            ctaLabel="View event"
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      case 'place':
        return (
          <MinimalCard
            icon={MapPin}
            title={stripPrefix(label) || 'Place'}
            ctaLabel="View place"
            onNavigate={onNavigate}
            onClose={onClose}
          />
        );

      default:
        return null;
    }
  }

  return renderContent();
}

// Keep the native modal stable while retiring reads and mutations with the
// selected annotation, including a close and reopen of the same tag.
export function TagPreviewSheet(props: Props) {
  const { visible, type, id, userId, onClose } = props;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot]}>
        <SheetHandle />
        <SheetHeader
          title={type === 'hashtag' ? 'Hashtag' :
             type === 'user'    ? 'Passport' :
             type === 'trip'    ? 'Trip' :
             type === 'circle'  ? 'Circle' :
             type === 'event'   ? 'Event' : 'Place'}
          onClose={onClose} closeLabel="Close tag preview"
        />
        {visible && id ? <PreviewContent key={JSON.stringify([type, id, userId])} {...props} /> : null}
        <SheetEnd />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  named: { paddingHorizontal: SHEET_PAD, paddingTop: space.md, paddingBottom: space.md },
  mark: { width: 76, height: 54, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  name: { color: brand.ink },
  sub: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, marginTop: 6, fontVariant: ['tabular-nums'] },
  report: { marginTop: space.sm },
  passport: { paddingHorizontal: SHEET_PAD, paddingBottom: space.xs },
});
