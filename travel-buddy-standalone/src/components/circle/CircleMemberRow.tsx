import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator } from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { Clock, MessageCircle, MoreHorizontal } from 'lucide-react-native';
import { VerifiedStamp } from '../ui/VerifiedStamp.tsx';
import { router } from 'expo-router';
import type { CircleMember } from '../../services/circle.ts';
import { blockUser } from '../../services/blocks.ts';
import { reportContent } from '../../services/reports.ts'; import { forThisAccount } from '../../services/forThisAccount.ts';
import { openDirectThread } from '../../services/messaging.ts'; import { chatNotOpened } from '../../features/telegraph/sharing/chatNotOpened.ts';
import { color, dot } from '../../theme/tokens.ts'; import { brand } from '../../theme/brand.ts'; import { circle, EDGE } from './circleLook.ts';
import { errorCopy } from '../../lib/errorCopy.ts'; import { handleUnderName, primaryIdentityText } from '../../lib/displayIdentity.ts';

/** Teal: they are there now. Ink: they said so, and are on the way out. Quiet: nobody can see them, or it is old news. */
const HERE = color.deep, OUT = brand.ink, QUIET = brand.secondary;
const STATUS_CONFIG: Record<string, { label: string; tone: string }> = {
  active:     { label: 'Available',   tone: HERE },
  arrived:    { label: 'Checked in',  tone: HERE },
  with_group: { label: 'With group',  tone: HERE },
  leaving:    { label: 'Leaving',     tone: OUT },
  safe:       { label: 'Safe',        tone: HERE },
  paused:     { label: 'Paused',      tone: QUIET },
  offline:    { label: 'Offline',     tone: QUIET },
  unknown:    { label: 'Not sharing', tone: QUIET },
};

const STALE_CHIP = { label: 'Stale', tone: QUIET };

interface Props {
  member: CircleMember;
  isViewerRow?: boolean;
}

export function CircleMemberRow({ member, isViewerRow = false }: Props) {
  const [hidden, setHidden] = useState(false);
  const [messaging, setMessaging] = useState(false);

  if (hidden) return null;
  const who = primaryIdentityText(member);
  // Stale overrides the status with a quiet "Stale"
  const statusCfg = member.isStale
    ? STALE_CHIP
    : member.presenceAbsent
    ? STATUS_CONFIG['unknown']
    : STATUS_CONFIG[member.status ?? ''] ?? null; // a call for help comes without a status: no chip

  // Visibility-aware location label
  let locationLabel: string | null = null;
  if (member.venueLabel) {
    locationLabel = `At ${member.venueLabel}`;
  } else if (member.approximateLabel) {
    locationLabel = member.approximateLabel;
  }

  function handleProfile() {
    if (!member.canViewProfile && !isViewerRow) return;
    router.push(`/u/${encodeURIComponent(member.username)}` as any);
  }

  async function handleMessage() {
    if (messaging) return;
    setMessaging(true);
    try {
      const res = await openDirectThread(member.userId);
      if (res.ok && res.data) {
        const params = new URLSearchParams({
          threadType: 'direct',
          title: who,
          otherUserId: member.userId,
        });
        router.push(`/messages/${res.data.threadId}?${params.toString()}` as any);
      } else {
        showAlert('Cannot open chat', chatNotOpened(res));
      }
    } catch {
      showAlert('Cannot open chat', 'Network error. Please try again.');
    } finally {
      setMessaging(false);
    }
  }

  function handleBlock() {
    Alert.alert(
      `Block ${who}?`,
      'They won\'t be able to message you or see your content.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const fallback = 'Check your blocked accounts before trying again.';
            try {
              const result = await blockUser(member.userId);
              if (result.ok) setHidden(true);
              else showAlert('Block not confirmed', errorCopy(result.error, fallback));
            } catch {
              showAlert('Block not confirmed', fallback);
            }
          }),
        },
      ],
    );
  }

  async function submitUserReport(reason: 'harassment' | 'spam' | 'other') {
    const res = await reportContent({
      target_type: 'user',
      target_id: member.userId,
      reason_code: reason,
    });
    if (res.ok) {
      showAlert('Report sent', 'Thanks. Our safety team will review it.');
    } else {
      showAlert('Could not send report', errorCopy(res.error, 'Please try again.'));
    }
  }

  function handleOverflow() {
    Alert.alert(who, undefined, [
      { text: 'View profile', onPress: handleProfile },
      { text: 'Hide from my Circle', onPress: () => setHidden(true) },
      {
        text: 'Report',
        onPress: forThisAccount(() => {
          // Inline reason picker → real moderation report (no /report route exists).
          Alert.alert('Report this traveler', 'Why are you reporting them?', [
            { text: 'Harassment', onPress: forThisAccount(() => submitUserReport('harassment')) },
            { text: 'Spam', onPress: forThisAccount(() => submitUserReport('spam')) },
            { text: 'Something else', onPress: forThisAccount(() => submitUserReport('other')) },
            { text: 'Cancel', style: 'cancel' },
          ]);
        }),
      },
      { text: 'Block', style: 'destructive', onPress: forThisAccount(handleBlock) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const handle = handleUnderName(member);
  return (
    <View style={[s.row, isViewerRow && s.viewerRow]}>
      <Pressable accessibilityRole={member.canViewProfile || isViewerRow ? 'button' : undefined} onPress={handleProfile} style={({ pressed }) => pressed && (member.canViewProfile || isViewerRow) && circle.pressed}>
        <View style={s.avatarWrap}>
          <Avatar uri={member.avatarUrl} name={who} size={56} />
          {member.isStale && <View style={[s.staleDot, isViewerRow && { borderColor: brand.soft }]} />}
        </View>
      </Pressable>

      <View style={s.info}>
        <View style={s.nameRow}>
          <Text style={circle.name} numberOfLines={1}>
            {who}
          </Text>
          {member.verified ? <VerifiedStamp size="sm" /> : null}
          {isViewerRow && <Text style={s.youBadge}> (you)</Text>}
        </View>

        {statusCfg || locationLabel ? (
          <View style={s.where}>
            {statusCfg && (
              <View style={circle.state}>
                <View style={[circle.stateMark, { backgroundColor: statusCfg.tone }]} />
                <Text style={[circle.stateText, { color: statusCfg.tone }]}>{statusCfg.label}</Text>
              </View>
            )}
            {locationLabel ? (
              <Text style={s.locationLabel} numberOfLines={1}>{locationLabel}</Text>
            ) : null}
          </View>
        ) : null}

        {handle || !member.presenceAbsent ? (
          <View style={s.under}>
            {handle ? (
              <Text style={circle.handle} numberOfLines={1}>{handle}</Text>
            ) : null}
            {!member.presenceAbsent && (
              <View style={s.fresh}>
                {member.isStale ? <Clock size={14} strokeWidth={2.3} color={brand.ink} aria-hidden /> : null}
                <Text style={[circle.handle, member.isStale && s.freshStale]}>{member.freshnessLabel}</Text>
              </View>
            )}
          </View>
        ) : null}
      </View>

      {!isViewerRow && (
        <View style={s.actions}>
          {member.canMessage && (
            <Pressable style={({ pressed }) => [circle.round, pressed && circle.pressed]} accessibilityRole="button" accessibilityLabel={`Message ${who}`} accessibilityState={{ busy: messaging }} onPress={handleMessage} disabled={messaging}>
              {messaging
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} />}
            </Pressable>
          )}
          <Pressable style={({ pressed }) => [s.more, pressed && circle.pressed]} accessibilityRole="button" accessibilityLabel={`More actions for ${who}`} onPress={handleOverflow} hitSlop={{ top: 0, bottom: 0, left: 2, right: 8 }}>
            <MoreHorizontal size={22} strokeWidth={2.2} color={brand.secondary} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, paddingLeft: EDGE, paddingRight: 12 },
  viewerRow: { paddingVertical: 0, paddingLeft: 0, paddingRight: 0 },
  avatarWrap: { position: 'relative' },
  staleDot: {
    position: 'absolute',
    bottom: 1,
    right: 1,
    width: dot.s12,
    height: dot.s12,
    borderRadius: dot.s12 / 2,
    backgroundColor: '#9A9BA3',
    borderWidth: 2,
    borderColor: brand.paper,
  },
  info: { flex: 1, minWidth: 0, gap: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  youBadge: circle.small,
  where: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8 },
  locationLabel: { ...circle.small, color: brand.ink, flexShrink: 1 },
  under: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10 },
  fresh: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  freshStale: { color: brand.ink, fontWeight: '600' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  more: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
});
