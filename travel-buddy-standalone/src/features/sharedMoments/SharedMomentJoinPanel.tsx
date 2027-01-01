/**
 * SharedMomentJoinPanel — what a NON-member sees on a Shared Moment (HM-F17).
 *
 * Driven entirely by `GET /shared-moments/:id/preview`, which answers only an
 * invitee, a requester, a member, the holder of an offered suggestion, or —
 * for an active approval-required Moment — anyone not blocked. Its `myStatus`
 * decides the one action offered:
 *
 *   invited            → Accept / Decline   (POST /:id/respond)
 *   requested          → "waiting for the organiser"
 *   approval_required  → Ask to join        (POST /:id/request)
 *   otherwise          → invitation only; nothing to press.
 *
 * Nobody is joined or added by opening this screen: every change is a press.
 */
import React, { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { layout } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts';
import { choice, sheet } from '../../components/ui/formKit.tsx'; import { TiltName } from '../../components/SavedListHead.tsx';
import {
  requestToJoinSharedMoment, respondToSharedMomentInvite, type SharedMomentPreview,
} from '../../services/sharedMoments.ts';

export function SharedMomentJoinPanel({ preview, onJoined }: { preview: SharedMomentPreview; onJoined: () => void }) {
  const [status, setStatus] = useState<string | null>(preview.myStatus);
  const [busy, setBusy] = useState<'accept' | 'decline' | 'request' | null>(null);
  const { moment } = preview;
  const open = moment.status === 'active';

  const respond = async (response: 'accept' | 'decline') => {
    if (busy) return;
    setBusy(response);
    const ok = await respondToSharedMomentInvite(moment.id, response);
    setBusy(null);
    if (!ok) { Alert.alert(response === 'accept' ? 'Couldn’t join this Moment' : 'Couldn’t decline', 'The invitation may have changed. Please try again.'); return; }
    if (response === 'accept') onJoined(); else setStatus('declined');
  };

  const request = async () => {
    if (busy) return;
    setBusy('request');
    const now = await requestToJoinSharedMoment(moment.id);
    setBusy(null);
    if (!now) { Alert.alert('Couldn’t send your request', 'Please try again.'); return; }
    if (now === 'accepted') onJoined(); else setStatus(now); // an invitation may have come first
  };

  return (
    <View style={s.wrap} testID="moment-join-panel">
      <TiltName name={moment.title} />
      {moment.description ? <Text style={s.body}>{moment.description}</Text> : null}
      {!open ? (
        <Text style={s.standing}>This Moment has been archived.</Text>
      ) : status === 'invited' ? (
        <View style={s.card}>
          <Text style={s.title}>You were invited to this Moment</Text>
          <Text style={s.cardBody}>Joining lets you see what members shared and add your own. Nothing of yours is added unless you choose it.</Text>
          <View style={s.row}>
            <Pressable
              accessibilityLabel="Accept"
              accessibilityState={{ busy: Boolean(busy === 'accept') }}
              testID="moment-invite-accept" onPress={() => respond('accept')} disabled={busy !== null} style={({ pressed }) => [sheet.main, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
              {busy === 'accept' ? <ActivityIndicator color={brand.ink} /> : <Text style={sheet.mainText}>Accept</Text>}
            </Pressable>
            <Pressable
              accessibilityLabel="Decline"
              accessibilityState={{ busy: Boolean(busy === 'decline') }}
              testID="moment-invite-decline" onPress={() => respond('decline')} disabled={busy !== null} style={({ pressed }) => [sheet.main, s.other, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
              {busy === 'decline' ? <ActivityIndicator color={brand.paper} /> : <Text style={[sheet.mainText, s.otherText]}>Decline</Text>}
            </Pressable>
          </View>
        </View>
      ) : status === 'declined' ? (
        <Text style={s.standing}>You declined this invitation.</Text>
      ) : status === 'requested' ? (
        <Text style={s.standing}>Your request is waiting for the organizer.</Text>
      ) : moment.joinPolicy === 'approval_required' ? (
        <View style={s.card}>
          <Text style={s.title}>The organizer approves who joins.</Text>
          <Pressable
            accessibilityLabel="Ask to join"
            accessibilityState={{ busy: Boolean(busy === 'request') }}
            testID="moment-request-join" onPress={request} disabled={busy !== null} style={({ pressed }) => [sheet.main, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
            {busy === 'request' ? <ActivityIndicator color={brand.ink} /> : <Text style={sheet.mainText}>Ask to join</Text>}
          </Pressable>
        </View>
      ) : (
        <Text style={s.standing}>This Moment accepts invitations only.</Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 16, paddingBottom: 20, gap: 18 },
  body: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.secondary },
  title: { ...voice.section, color: brand.paper },
  cardBody: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.onInk },
  card: { borderRadius: corner.card, backgroundColor: brand.ink, padding: 22, gap: 12 },
  /** Where nothing is left to press. */
  standing: { ...voice.card, fontWeight: '700', color: brand.ink, backgroundColor: brand.soft, borderRadius: corner.tile, padding: 20, overflow: 'hidden' },
  row: { gap: 10, marginTop: 8 },
  other: { backgroundColor: brand.inkLine },
  otherText: { color: brand.paper },
  dim: { opacity: 0.5 },
});
