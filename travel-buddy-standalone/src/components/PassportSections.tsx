import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { router } from 'expo-router';
import { ShieldCheck, Lock } from 'lucide-react-native'; import { ChevronRight } from './icons/directional.tsx';
import type { TrustValue, TravelStats, Plan, Perk, User } from '../types/models.ts';
import { Stamp } from './ui.tsx';
import { color, space, radius, type as t, avatar, dot } from '../theme/tokens.ts';
import { MediaCard } from './cards/MediaCard.tsx'; import { codeText, formatCompact, tr } from '../i18n/index.ts';

const TIER_LABEL: Record<TrustValue['tier'], string> = {
  new: tr('passport.newTraveler'), rising: tr('passport.risingLabel'), trusted: tr('passport.trustedLabel'), pillar: tr('passport.communityPillar'),
};

/* Small Trust credibility chip — sits beside the name in the header. */
export function TrustChip({ score }: { score: number }) {
  return (
    <View style={styles.trustChip}>
      <ShieldCheck size={12} color={color.success} />
      <Text style={styles.trustChipText}>{tr('passport.trust4', { score })}</Text>
    </View>
  );
}

/* Compact 4-stat row for the header area. */
export function CompactStats({ stats }: { stats: TravelStats }) {
  const items = [
    { n: stats.citiesVisited, label: tr('passport.cities') },
    { n: stats.plansJoined, label: tr('passport.plans') },
    { n: stats.buddies, label: tr('passport.buddiesLabel') },
    { n: stats.stamps, label: tr('passport.stampsLabel') },
  ];
  return (
    <View style={styles.compactWrap}>
      {items.map((it, i) => (
        <React.Fragment key={it.label}>
          {i > 0 && <View style={styles.compactDivider} />}
          <View style={styles.compactCell}>
            <Text style={styles.compactN}>{it.n >= 1000 ? formatCompact((it.n / 1000).toFixed(1), 'k') : it.n}</Text>
            <Text style={styles.compactL}>{it.label}</Text>
          </View>
        </React.Fragment>
      ))}
    </View>
  );
}

/* Compact one-line trust row — denser than the full card. */
export function TrustRow({ trust }: { trust: TrustValue }) {
  return (
    <View style={styles.trustRow}>
      <ShieldCheck size={16} color={color.success} />
      <Text style={styles.trustRowTier}>{TIER_LABEL[trust.tier]}</Text>
      <View style={styles.trustRowBar}>
        <View style={[styles.trustRowFill, { width: `${trust.score}%` }]} />
      </View>
      <Text style={styles.trustRowScore}>{trust.score}</Text>
    </View>
  );
}

/* Compact buddy preview — avatars + count, "View Circle". */
export function BuddyPreview({ buddies }: { buddies: User[] }) {
  const shown = buddies.slice(0, 5);
  return (
    <View style={styles.buddyPrev}>
      <View style={styles.buddyStack}>
        {shown.map((u, i) => (
          <Pressable
            key={u.id}
            onPress={() => router.push(`/profile/${u.handle}`)}
            style={[styles.buddyStackAvatar, { marginStart: i === 0 ? 0 : -12, zIndex: shown.length - i }]}
          >
            <AvatarImage uri={u.avatarUrl} size={34} user={{ name: u.name }} style={styles.buddyStackImg} />
          </Pressable>
        ))}
      </View>
      <Text style={styles.buddyPrevText}>{tr('passport.buddies', { count: buddies.length })}</Text>
      <View style={{ flex: 1 }} />
      <Pressable style={styles.findBtn} onPress={() => router.push('/(tabs)/discovery')}>
        <Text style={styles.findBtnText}>{tr('passport.findBuddies')}</Text>
      </Pressable>
    </View>
  );
}

/* Postcards/Posts tab — user's posted content with media, caption, location, date. */
export function PostcardList({ posts }: { posts: import('../types/models').Post[] }) {
  // Collect all first-media URLs so signed-URL hydration can be batched in one
  // hook call — keeps the SEC-02 private-buckets gate working when it's toggled ON.
  const mediaUrls = posts.map((p) => p.media[0]?.url).filter((u): u is string => !!u);
  const { resolved } = useHydratedMedia(mediaUrls);

  if (posts.length === 0) {
    return (
      <View style={styles.pcEmpty}>
        <Text style={styles.pcEmptyTitle}>{tr('passport.noPostcardsYet')}</Text>
        <Text style={styles.pcEmptySub}>{tr('passport.shareMomentFromTravelsItllShowUp')}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: space.md }}>
      {posts.map((p) => {
        const rawUrl = p.media[0]?.url ?? null;
        const thumbnailUrl = rawUrl ? (resolved[rawUrl] ?? rawUrl) : null;
        return (
          <MediaCard
            key={p.id}
            id={p.id}
            thumbnailUrl={thumbnailUrl}
            mediaType={p.media[0]?.kind ?? null}
            title={p.title ?? p.caption ?? null}
            onPress={() => router.push(`/post/${p.id}`)}
          />
        );
      })}
    </View>
  );
}

/* Section wrapper — consistent header + optional action, used by all below. */
export function PassportSection({
  title, action, onAction, children,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {action ? (
          <Pressable onPress={onAction} hitSlop={8} style={styles.sectionAction}>
            <Text style={styles.sectionActionText}>{action}</Text>
            <ChevronRight size={14} color={color.mute} />
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/* Travel stats — extends the original 3-stat row to the full six. */
export function StatsRow({ stats, trustScore }: { stats: TravelStats; trustScore: number }) {
  const items = [
    { n: stats.citiesVisited, label: tr('passport.cities').toLowerCase() },
    { n: stats.plansJoined, label: tr('passport.plans').toLowerCase() },
    { n: stats.buddies, label: tr('passport.buddiesLabel').toLowerCase() },
    { n: stats.stamps, label: tr('passport.stampsLabel').toLowerCase() },
    { n: trustScore, label: tr('passport.trust').toLowerCase() },
    { n: stats.hostedPlans, label: tr('passport.hosted').toLowerCase() },
  ];
  return (
    <View style={styles.statsWrap}>
      {items.map((it) => (
        <View key={it.label} style={styles.statCell}>
          <Text style={styles.statN}>{it.n >= 1000 ? formatCompact((it.n / 1000).toFixed(1), 'k') : it.n}</Text>
          <Text style={styles.statL}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function TrustValueCard({ trust }: { trust: TrustValue }) {
  return (
    <View style={styles.trust}>
      <View style={styles.trustTop}>
        <ShieldCheck size={20} color={color.success} />
        <Text style={styles.trustTier}>{TIER_LABEL[trust.tier]}</Text>
        <View style={{ flex: 1 }} />
        <Text style={styles.trustScore}>{trust.score}</Text>
        <Text style={styles.trustOf}>/100</Text>
      </View>
      <View style={styles.barTrack}>
        <View style={[styles.barFill, { width: `${trust.score}%` }]} />
      </View>
      <View style={styles.trustMeta}>
        {trust.verifiedId && <Stamp label={tr('passport.idVerified')} tone="deep" />}
        <Stamp label={tr('passport.plansDone', { count: trust.completedPlans })} rotate={2} />
        <Stamp label={tr('passport.safeMeetups', { count: trust.safeMeetups })} tone="signal" rotate={-2} />
      </View>
    </View>
  );
}

export function PlanRow({ plans }: { plans: Plan[] }) {
  return (
    <View style={{ gap: space.sm }}>
      {plans.map((p) => (
        <Pressable key={p.id} style={styles.planRow} onPress={() => router.push('/(tabs)/trips')}>
          <View style={styles.planDot} />
          <View style={{ flex: 1 }}>
            <Text style={styles.planTitle} numberOfLines={1}>{p.title}</Text>
            <Text style={styles.planMeta}>{tr('passport.going', { city: p.destination.city, attendeeCount: p.attendeeCount, capacity: p.capacity })}</Text>
          </View>
          <Stamp label={codeText(p.status)} tone={p.status === 'joined' ? 'signal' : 'deep'} rotate={0} />
        </Pressable>
      ))}
    </View>
  );
}

export function BuddyRow({ buddies }: { buddies: User[] }) {
  return (
    <View style={styles.buddyRow}>
      {buddies.slice(0, 6).map((u) => (
        <Pressable key={u.id} onPress={() => router.push(`/profile/${u.handle}`)} style={styles.buddy}>
          <AvatarImage uri={u.avatarUrl} size={52} user={{ name: u.name }} style={styles.buddyAvatar} />
          <Text style={styles.buddyName} numberOfLines={1}>{u.name.split(' ')[0]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function PerksRow({ perks }: { perks: Perk[] }) {
  return (
    <View style={{ gap: space.sm }}>
      {perks.map((pk) => (
        <View key={pk.id} style={[styles.perk, !pk.unlocked && styles.perkLocked]}>
          {pk.unlocked ? <Ticket /> : <Lock size={16} color={color.faint} />}
          <View style={{ flex: 1 }}>
            <Text style={[styles.perkTitle, !pk.unlocked && { color: color.faint }]}>{pk.title}</Text>
            <Text style={styles.perkDetail}>{pk.unlocked ? pk.detail : pk.requirement}</Text>
          </View>
          {pk.unlocked ? <Stamp label={tr('passport.ready')} tone="signal" /> : <Stamp label={tr('passport.locked')} />}
        </View>
      ))}
    </View>
  );
}

function Ticket() {
  return <View style={styles.ticketDot} />;
}

const styles = StyleSheet.create({
  pcEmpty: { padding: space.xl, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: color.haze, alignItems: 'center', gap: 4 },
  pcEmptyTitle: { ...t.bodyStrong, color: color.ink },
  pcEmptySub: { ...t.small, color: color.mute, textAlign: 'center' },
  trustChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill,
  },
  trustChipText: { ...t.stamp, fontFamily: 'Courier', color: color.success },

  compactWrap: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    paddingVertical: space.md, marginTop: space.md,
  },
  compactCell: { flex: 1, alignItems: 'center' },
  compactDivider: { width: 1, height: 24, backgroundColor: color.haze },
  compactN: { ...t.heading, color: color.ink },
  compactL: { ...t.small, color: color.mute, fontFamily: 'Courier', fontSize: 11 },

  trustRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: space.md,
  },
  trustRowTier: { ...t.bodyStrong, color: color.ink },
  trustRowBar: { flex: 1, height: 6, borderRadius: 3, backgroundColor: color.haze, overflow: 'hidden' },
  trustRowFill: { height: 6, borderRadius: 3, backgroundColor: color.success },
  trustRowScore: { ...t.bodyStrong, color: color.success },

  buddyPrev: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  buddyStack: { flexDirection: 'row' },
  buddyStackAvatar: { borderRadius: 18, borderWidth: 2, borderColor: color.paperRaised },
  buddyStackImg: { width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, backgroundColor: color.haze },
  buddyPrevText: { ...t.small, color: color.mute, fontWeight: '600' },
  findBtn: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.ink },
  findBtnText: { ...t.small, fontWeight: '700', color: color.onInk },

  section: { marginHorizontal: space.lg, marginTop: space.lg },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: space.sm },
  sectionTitle: { ...t.heading, color: color.ink },
  sectionAction: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  sectionActionText: { ...t.small, color: color.mute, fontWeight: '600' },

  statsWrap: {
    flexDirection: 'row', flexWrap: 'wrap',
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze,
    paddingVertical: space.lg,
  },
  statCell: { width: '33.33%', alignItems: 'center', paddingVertical: space.sm },
  statN: { ...t.title, color: color.ink },
  statL: { ...t.small, color: color.mute, fontFamily: 'Courier' },

  trust: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.md,
  },
  trustTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  trustTier: { ...t.bodyStrong, color: color.ink },
  trustScore: { ...t.title, color: color.success },
  trustOf: { ...t.small, color: color.mute },
  barTrack: { height: 8, borderRadius: 4, backgroundColor: color.haze, overflow: 'hidden' },
  barFill: { height: 8, borderRadius: 4, backgroundColor: color.success },
  trustMeta: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },

  planRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  planDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.signal },
  planTitle: { ...t.bodyStrong, color: color.ink },
  planMeta: { ...t.small, color: color.mute, marginTop: 2 },

  buddyRow: { flexDirection: 'row', gap: space.md },
  buddy: { alignItems: 'center', width: 56 },
  buddyAvatar: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, backgroundColor: color.haze },
  buddyName: { ...t.small, color: color.ink, marginTop: 4 },

  perk: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  perkLocked: { backgroundColor: color.paper },
  perkTitle: { ...t.bodyStrong, color: color.ink },
  perkDetail: { ...t.small, color: color.mute, marginTop: 2 },
  ticketDot: { width: 16, height: 16, borderRadius: 4, backgroundColor: color.signal },
});
