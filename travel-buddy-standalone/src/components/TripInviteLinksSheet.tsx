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
import React, { useEffect, useState, useCallback } from 'react'; import { showAlert } from '../lib/showAlert.ts'; import { knownIdentityText } from '../lib/identityLine.ts';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
  Image, Alert, ScrollView,
} from 'react-native'; import { Modal } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { Avatar as SharedAvatar } from './ui/Avatar.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { Link2, RefreshCw, Trash2 } from 'lucide-react-native';
import {
  getInviteLinks, revokeInviteLink,
  type InviteLinkUsage, type InviteLinkJoiner,
} from '../services/trips.ts';
import { avatar, radius, space } from '../theme/tokens.ts';
import { brand, corner, displayText } from '../theme/brand.ts';
import { DANGER, SheetHead, choice, field, people } from './ui/formKit.tsx';

interface Props {
  tripId: string;
  visible: boolean;
  onDismiss: () => void;
}

function Avatar({ user, size = 30, onPress }: { user: InviteLinkJoiner; size?: number; onPress?: () => void }) {
  const inner = (
    <SharedAvatar
      uri={user.avatarUrl}
      name={knownIdentityText(user)}
      size={size}
      style={{ opacity: user.removed ? 0.4 : 1 }}
    />
  );
  if (onPress) {
    return <Pressable accessibilityRole="button" onPress={onPress} hitSlop={4}>{inner}</Pressable>;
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
  active:    'Active',
  revoked:   'Revoked',
  expired:   'Expired',
  exhausted: 'Limit reached',
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function useCount(link: InviteLinkUsage): string {
  if (link.maxUses !== null) return `${link.useCount} / ${link.maxUses} accepted`;
  return `${link.useCount} accepted all-time`;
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
        <Text style={s.linkUse}>{useCount(link)}</Text>
        <View style={[s.badge, status === 'active' && s.badgeLive]}>
          <Text style={[people.tagText, status !== 'active' && s.badgeOver]}>
            {STATUS_LABEL[status]}
          </Text>
        </View>
        {status === 'active' && (
          <Pressable accessibilityRole="button" accessibilityLabel="Revoke invite link" accessibilityState={{ busy: revoking, disabled: revoking }}
            style={({ pressed }) => [s.revokeBtn, pressed && choice.pressed]}
            hitSlop={4}
            disabled={revoking}
            onPress={() => onRevoke(link)}
          >
            {revoking
              ? <ActivityIndicator size="small" color={DANGER} />
              : <Trash2 size={20} strokeWidth={2.2} color={DANGER} />}
          </Pressable>
        )}
      </View>

      <View style={s.linkMeta}>
        <Text style={s.metaText} numberOfLines={1}>
          {link.token.slice(0, 8)}…
        </Text>
        <Text style={s.metaDot}>·</Text>
        <Text style={s.metaText}>Created {formatDate(link.createdAt)}</Text>
        {link.expiresAt && (
          <>
            <Text style={s.metaDot}>·</Text>
            <Text style={s.metaText}>
              {status === 'expired' ? 'Expired' : 'Expires'} {formatDate(link.expiresAt)}
            </Text>
          </>
        )}
      </View>

      {link.joiners.length > 0 ? (
        <View style={s.joinersRow}>
          <View style={s.avatarStack}>
            {visible.map((j, i) => (
              <View key={j.id} style={[s.avatarStackItem, { zIndex: visible.length - i, marginLeft: i === 0 ? 0 : -12 }]}>
                <Avatar
                  user={j}
                  size={avatar.s40}
                  onPress={j.handle ? () => onPressJoiner(j) : undefined}
                />
              </View>
            ))}
          </View>
          <View style={s.joinersLabelWrap}>
            {visible.map((j, i) => (
              <View key={j.id} style={s.joiner}>
                <Pressable accessibilityRole={j.handle ? 'button' : undefined}
                  onPress={j.handle ? () => onPressJoiner(j) : undefined}
                  disabled={!j.handle}
                >
                  <Text style={[s.joinersLabel, j.handle ? s.joinersLabelTappable : null, j.removed ? s.joinersLabelRemoved : null]}>
                    {knownIdentityText(j) ?? 'Someone'}
                  </Text>
                </Pressable>
                {j.removed && (
                  <View style={s.removedBadge}>
                    <Text style={s.removedBadgeText}>Removed</Text>
                  </View>
                )}
                {i < visible.length - 1 && <Text style={s.joinersLabel}>, </Text>}
              </View>
            ))}
            {overflow > 0 && <Text style={s.joinersLabel}> +{overflow} more</Text>}
          </View>
        </View>
      ) : (
        <Text style={s.noJoinersText}>No one has joined via this link yet.</Text>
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
      setLoadError('Could not load invite links. Tap to retry.');
      return;
    }
    setLoading(false);
    if (!Array.isArray(data)) {
      setLoadError('Could not load invite links. Tap to retry.');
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
      'Revoke invite link?',
      'Anyone who hasn\'t joined yet won\'t be able to use this link. People who already joined will stay on the trip.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke',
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
              showAlert('Could not revoke', 'Something went wrong. Please try again.');
            }
          },
        },
      ],
    );
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onDismiss}><ClockRoom sheet />
      <View style={s.root}>
        <SheetHead title="Invite Links" onClose={onDismiss} closeLabel="Close invite links" />

        {loading && (
          <View style={s.center}>
            <ActivityIndicator size="large" color={brand.ink} />
          </View>
        )}

        {!loading && loadError && (
          <Pressable accessibilityRole="button" style={s.center} onPress={load}>
            <RefreshCw size={40} strokeWidth={2.1} color={brand.orange} />
            <Text style={people.stateTitle}>{loadError}</Text>
          </Pressable>
        )}

        {!loading && !loadError && links.length === 0 && (
          <View style={s.center}>
            <Link2 size={44} strokeWidth={2} color={brand.orange} />
            <Text style={people.stateTitle}>No invite links yet</Text>
            <Text style={people.stateText}>
              Tap "Share Trip" on the trip page to create an invite link.
            </Text>
          </View>
        )}

        {!loading && !loadError && links.length > 0 && (
          <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
            <Text style={s.subtitle}>
              {links.filter((l) => l.isActive).length} active ·{' '}
              {links.length} total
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
  root: { flex: 1, backgroundColor: brand.paper, paddingTop: 20 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, paddingHorizontal: space.xl },
  subtitle: { ...field.hint, fontSize: 15, lineHeight: 21 },
  list: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: space.xxxl, gap: space.md },
  linkCard: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: 18, gap: space.md },
  linkHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  // How many came in is what the owner opens this list for; the letters of the link only tell it from the next.
  linkUse: { ...displayText(25), color: brand.ink, fontVariant: ['tabular-nums'], flex: 1 },
  badge: { borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: brand.paper },
  badgeLive: { backgroundColor: brand.orange },
  badgeOver: { color: brand.secondary },
  revokeBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  linkMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.xs },
  metaText: { ...field.hint, fontVariant: ['tabular-nums'] },
  metaDot: field.hint,
  joinersRow: { gap: space.sm },
  avatarStack: { flexDirection: 'row', alignItems: 'center' },
  avatarStackItem: { borderWidth: 2, borderColor: brand.soft, borderRadius: 999 },
  // A name and what follows it stay together, so that no line begins with a comma.
  joiner: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%' },
  joinersLabelWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  joinersLabel: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  joinersLabelTappable: { color: brand.ink, fontWeight: '700' },
  joinersLabelRemoved: { color: brand.secondary, textDecorationLine: 'line-through' },
  removedBadge: { backgroundColor: brand.paper, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3, marginLeft: 5 },
  removedBadgeText: { fontSize: 13, lineHeight: 17, fontWeight: '700', color: brand.ink },
  noJoinersText: field.hint,
});
