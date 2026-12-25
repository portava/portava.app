/**
 * TripInviteLinksSheet
 *
 * Owner-only bottom sheet that lists all invite links created for a trip.
 * Each row shows:
 *   • Status badge (Active / Revoked / Expired / Exhausted)
 *   • Use count and optional max-uses cap
 *   • Avatars of everyone who joined via that link
 *   • Revoke button for active links (with confirmation)
 */
import React, { useEffect, useState, useCallback } from 'react'; import { showAlert } from '../lib/showAlert.ts';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
  Image, Modal, Alert, ScrollView,
} from 'react-native'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { Avatar as SharedAvatar } from './ui/Avatar.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { X, Link2, Trash2, Users } from 'lucide-react-native';
import {
  getInviteLinks, revokeInviteLink,
  type InviteLinkUsage, type InviteLinkJoiner,
} from '../services/trips.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { appLocale, formatDate as dateText, isRTL, tr } from '../i18n/index.ts';

interface Props {
  tripId: string;
  visible: boolean;
  onDismiss: () => void;
}

function Avatar({ user, size = 30, onPress }: { user: InviteLinkJoiner; size?: number; onPress?: () => void }) {
  const inner = (
    <SharedAvatar
      uri={user.avatarUrl}
      name={user.name ?? user.handle}
      size={size}
      style={{ opacity: user.removed ? 0.4 : 1 }}
    />
  );
  if (onPress) {
    return <Pressable onPress={onPress} hitSlop={4}>{inner}</Pressable>;
  }
  return inner;
}

type StatusKind = 'active' | 'revoked' | 'expired' | 'exhausted';

function statusOf(link: InviteLinkUsage): StatusKind {
  if (link.isRevoked) return 'revoked';
  if (link.isExpired) return 'expired';
  if (link.isExhausted) return 'exhausted';
  return 'active';
}

const STATUS_LABEL: Record<StatusKind, string> = {
  active:    tr('trips.linkActive'),
  revoked:   tr('trips.linkRevoked'),
  expired:   tr('trips.linkExpired'),
  exhausted: tr('trips.limitReached'),
};

const STATUS_COLOR: Record<StatusKind, string> = {
  active:    color.success,
  revoked:   color.faint,
  expired:   color.faint,
  exhausted: color.warn,
};

function formatDate(iso: string): string {
  return dateText(iso, { month: 'short', day: 'numeric', year: 'numeric' });
}

function useCount(link: InviteLinkUsage): string {
  if (link.maxUses !== null) return tr('trips.accepted', { useCount: link.useCount, maxUses: link.maxUses });
  return tr('trips.acceptedAllTime', { count: link.useCount });
}

interface LinkRowProps {
  link: InviteLinkUsage;
  onRevoke: (link: InviteLinkUsage) => void;
  onPressJoiner: (joiner: InviteLinkJoiner) => void;
  revoking: boolean;
}

function LinkRow({ link, onRevoke, onPressJoiner, revoking }: LinkRowProps) {
  const status = statusOf(link);
  const visible = link.joiners.slice(0, 5);
  const overflow = link.joiners.length - visible.length;

  return (
    <View style={s.linkCard}>
      <View style={s.linkHeader}>
        <Link2 size={14} color={color.mute} />
        <Text style={s.linkToken} numberOfLines={1}>
          {link.token.slice(0, 8)}…
        </Text>
        <View style={[s.badge, { backgroundColor: STATUS_COLOR[status] + '22' }]}>
          <Text style={[s.badgeText, { color: STATUS_COLOR[status] }]}>
            {STATUS_LABEL[status]}
          </Text>
        </View>
        {status === 'active' && (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('trips.revokeInviteLink')}
            style={s.revokeBtn}
            hitSlop={8}
            disabled={revoking}
            onPress={() => onRevoke(link)}
          >
            {revoking
              ? <ActivityIndicator size={12} color={color.signal} />
              : <Trash2 size={14} color={color.signal} />}
          </Pressable>
        )}
      </View>

      <View style={s.linkMeta}>
        <Text style={s.metaText}>{useCount(link)}</Text>
        <Text style={s.metaDot}>·</Text>
        <Text style={s.metaText}>{tr('trips.created', { date: formatDate(link.createdAt) })}</Text>
        {link.expiresAt && (
          <>
            <Text style={s.metaDot}>·</Text>
            <Text style={s.metaText}>
              {status === 'expired' ? tr('trips.expired', { date: formatDate(link.expiresAt) }) : tr('trips.expires', { date: formatDate(link.expiresAt) })}
            </Text>
          </>
        )}
      </View>

      {link.joiners.length > 0 ? (
        <View style={s.joinersRow}>
          <Users size={13} color={color.faint} />
          <View style={s.avatarStack}>
            {visible.map((j, i) => (
              <View key={j.id} style={[s.avatarStackItem, { zIndex: visible.length - i, marginStart: i === 0 ? 0 : -8 }]}>
                <Avatar
                  user={j}
                  size={26}
                  onPress={j.handle ? () => onPressJoiner(j) : undefined}
                />
              </View>
            ))}
          </View>
          <View style={s.joinersLabelWrap}>
            {visible.map((j, i) => (
              <React.Fragment key={j.id}>
                {i > 0 && <Text style={s.joinersLabel}>{isRTL() ? '، ' : appLocale() === 'zh' ? '、' : ', '}</Text>}
                <Pressable
                  onPress={j.handle ? () => onPressJoiner(j) : undefined}
                  disabled={!j.handle}
                >
                  <Text style={[s.joinersLabel, j.handle ? s.joinersLabelTappable : null, j.removed ? s.joinersLabelRemoved : null]}>
                    {j.name ?? j.handle ?? tr('common.someone')}
                  </Text>
                </Pressable>
                {j.removed && (
                  <View style={s.removedBadge}>
                    <Text style={s.removedBadgeText}>{tr('trips.removed')}</Text>
                  </View>
                )}
              </React.Fragment>
            ))}
            {overflow > 0 && <Text style={s.joinersLabel}> {tr('trips.more', { count: overflow })}</Text>}
          </View>
        </View>
      ) : (
        <Text style={s.noJoinersText}>{tr('trips.noOneHasJoinedViaLinkYet')}</Text>
      )}
    </View>
  );
}

export function TripInviteLinksSheet({ tripId, visible, onDismiss }: Props) {
  const [loading, setLoading] = useState(false);
  const [links, setLinks] = useState<InviteLinkUsage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    // getInviteLinks THROWS when the read fails. It used to return [], which
    // made the `!Array.isArray` branch below unreachable and showed a trip
    // owner an empty, clean list of live invite links for a read that never
    // answered. The empty state here means "no live links"; only an answered
    // read is allowed to produce it.
    let data: InviteLinkUsage[];
    try {
      data = await getInviteLinks(tripId);
    } catch {
      setLoading(false);
      setLoadError(tr('trips.couldNotLoadInviteLinksTapRetry'));
      return;
    }
    setLoading(false);
    if (!Array.isArray(data)) {
      setLoadError(tr('trips.couldNotLoadInviteLinksTapRetry'));
      return;
    }
    setLinks(data);
  }, [tripId]);

  useEffect(() => {
    if (visible) {
      load();
    } else {
      setLinks([]);
      setLoadError(null);
      setRevokingId(null);
    }
  }, [visible, load]);

  function handlePressJoiner(joiner: InviteLinkJoiner) {
    if (joiner.handle) {
      closeThenNavigate(onDismiss, `/profile/${encodeURIComponent(joiner.handle)}`);
    }
  }

  function handleRevoke(link: InviteLinkUsage) {
    Alert.alert(
      tr('trips.revokeInviteLink2'),
      tr('trips.anyoneWhoHasntJoinedYetWontAble'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('trips.revoke'),
          style: 'destructive',
          onPress: async () => {
            setRevokingId(link.id);
            const ok = await revokeInviteLink(tripId, link.id);
            setRevokingId(null);
            if (ok) {
              setLinks((prev) =>
                prev.map((l) =>
                  l.id === link.id
                    ? { ...l, isActive: false, isRevoked: true, revokedAt: new Date().toISOString() }
                    : l,
                ),
              );
            } else {
              showAlert(tr('trips.couldNotRevoke'), tr('common.somethingWentWrongPleaseTryAgain'));
            }
          },
        },
      ],
    );
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onDismiss}><ClockRoom sheet />
      <View style={s.root}>
        <View style={s.header}>
          <Text style={s.title}>{tr('trips.inviteLinks')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('trips.closeInviteLinks')} hitSlop={10} onPress={onDismiss} style={s.closeBtn}>
            <X size={20} color={color.ink} />
          </Pressable>
        </View>

        {loading && (
          <View style={s.center}>
            <ActivityIndicator size="large" color={color.signal} />
          </View>
        )}

        {!loading && loadError && (
          <Pressable style={s.center} onPress={load}>
            <Text style={s.errorText}>{loadError}</Text>
          </Pressable>
        )}

        {!loading && !loadError && links.length === 0 && (
          <View style={s.center}>
            <Link2 size={36} color={color.haze} />
            <Text style={s.emptyTitle}>{tr('trips.noInviteLinksYet')}</Text>
            <Text style={s.emptyBody}>
              {tr('trips.tapShareTripTripPageCreateInvite')}
            </Text>
          </View>
        )}

        {!loading && !loadError && links.length > 0 && (
          <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
            <Text style={s.subtitle}>
              {tr('trips.activeTotal', { count: links.filter((l) => l.isActive).length, count2: links.length })
}
            </Text>
            {links.map((link) => (
              <LinkRow
                key={link.id}
                link={link}
                onRevoke={handleRevoke}
                onPressJoiner={handlePressJoiner}
                revoking={revokingId === link.id}
              />
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.xl,
    paddingTop: space.xl,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: {
    ...(t.heading as object),
    color: color.ink,
  },
  closeBtn: {
    padding: space.xs,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    paddingHorizontal: space.xl,
  },
  errorText: {
    ...(t.body as object),
    color: color.signal,
    textAlign: 'center',
  },
  emptyTitle: {
    ...(t.heading as object),
    color: color.ink,
    textAlign: 'center',
  },
  emptyBody: {
    ...(t.body as object),
    color: color.mute,
    textAlign: 'center',
  },
  subtitle: {
    ...(t.small as object),
    color: color.faint,
    marginBottom: space.sm,
  },
  list: {
    padding: space.xl,
    gap: space.md,
  },
  linkCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    padding: space.lg,
    gap: space.sm,
    borderWidth: 1,
    borderColor: color.haze,
  },
  linkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  linkToken: {
    ...(t.small as object),
    color: color.mute,
    fontFamily: 'Courier',
    flex: 1,
  },
  badge: {
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
  },
  badgeText: {
    ...(t.stamp as object),
  },
  revokeBtn: {
    padding: space.xs,
  },
  linkMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.xs,
  },
  metaText: {
    ...(t.small as object),
    color: color.mute,
  },
  metaDot: {
    ...(t.small as object),
    color: color.faint,
  },
  joinersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.xs,
  },
  avatarStack: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarStackItem: {
    borderWidth: 2,
    borderColor: color.paperRaised,
    borderRadius: 999,
  },
  joinersLabelWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    flex: 1,
  },
  joinersLabel: {
    ...(t.small as object),
    color: color.mute,
  },
  joinersLabelTappable: {
    color: color.ink,
    textDecorationLine: 'underline' as const,
  },
  joinersLabelRemoved: {
    color: color.faint,
    textDecorationLine: 'line-through' as const,
  },
  removedBadge: {
    backgroundColor: color.signal + '18',
    borderRadius: radius.pill,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginStart: 3,
  },
  removedBadgeText: {
    ...(t.stamp as object),
    color: color.signal,
  },
  noJoinersText: {
    ...(t.small as object),
    color: color.faint,
    fontStyle: 'italic',
    marginTop: space.xs,
  },
});
