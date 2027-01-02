/**
 * SharedExperienceInvitations — the invitee's half of "Remember this together"
 * (§5 participant consent; census-highlights-memories H53), at the top of the
 * person's own timeline.
 *
 * Each invitation names who asked. It names the Memory only when the person may
 * already read it. Accepting is the consent that creates the shared experience;
 * the person may link ONE of their own Memories to it, or none. Declining is
 * final for that Memory. Nothing here edits anyone else's Memory.
 *
 * HONEST STATES. Not deployed / switched off → nothing is shown, EXCEPT the
 * ways out (H53, "never trap a person"): when remembering together is switched
 * off, the person's own pending invitations, the experiences they joined and
 * their own Memories that host one are still listed, by the flag-off exits
 * read, each with its one exit — Decline, Leave, End. No invitations and
 * nothing to leave → nothing is shown. A read that FAILED → "Could not check"
 * with Try again.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import { useSharedDecision } from './useSharedDecision.ts';
import { brand } from '../../theme/brand.ts';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { album } from './albumLook.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { getUserMemories, type Memory } from '../../services/memories.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  acceptSharedInvitation, declineSharedInvitation, endSharedExperience, leaveSharedExperience, listMySharedExits, listSharedInvitations,
  personLabel, type SharedExits, type SharedInvitation,
} from '../../services/memorySharedExperiences.ts';

type State = { s: 'loading' } | { s: 'hidden' } | { s: 'error'; message: string } | { s: 'ok'; invitations: SharedInvitation[] }
  | { s: 'exits'; exits: SharedExits };
type Picker = { s: 'closed' } | { s: 'loading'; invitationId: string } | { s: 'error'; invitationId: string } | { s: 'open'; invitationId: string; memories: Memory[] };

/** The signed-in person's pending invitations; nothing when signed out. */
export function SharedExperienceInvitations({ access }: { access: MemoryDetailAccess }) {
  'use no memo'; const { userId } = useSession();
  return userId === access.viewerId && access.isCurrent() ? <InvitationsList access={access} /> : null;
}

function InvitationsList({ access }: { access: MemoryDetailAccess }) {
  const { viewerId } = access;
  const [state, setState] = useState<State>({ s: 'loading' });
  const [picker, setPicker] = useState<Picker>({ s: 'closed' });
  const pickerRead = useRef(0);

  const load = useCallback(async () => {
    if (!access.isCurrent()) return;
    pickerRead.current++;
    setPicker({ s: 'closed' });
    setState({ s: 'loading' });
    const r = await listSharedInvitations(access);
    if (!access.isCurrent()) return;
    if (!r.ok && r.kind === 'feature_disabled') {
      // Switched off: the ways in are gone, the ways out are not (H53).
      const x = await listMySharedExits(access);
      if (!access.isCurrent()) return;
      if (!x.ok) { setState(x.kind === 'feature_disabled' ? { s: 'hidden' } : { s: 'error', message: errorCopy(x.message, 'Your invitations could not be loaded right now. Please try again.') }); return; }
      const e = x.exits;
      setState(e.invitations.length + e.memberships.length + e.hosting.length === 0 ? { s: 'hidden' } : { s: 'exits', exits: e });
      return;
    }
    if (!r.ok) { setState({ s: 'error', message: errorCopy(r.message, 'Your invitations could not be loaded right now. Please try again.') }); return; }
    setState(r.invitations.length === 0 ? { s: 'hidden' } : { s: 'ok', invitations: r.invitations });
  }, [access]);

  useEffect(() => { void load(); }, [load]);

  const decision = useSharedDecision(access, load);
  const { pending, notice, run } = decision;
  const answer = (invitationId: string, accept: boolean, memoryId: string | null) => {
    if (!access.isCurrent() || pending) return;
    pickerRead.current++;
    setPicker({ s: 'closed' });
    return accept
      ? run(() => acceptSharedInvitation(invitationId, memoryId, access), 'You are remembering this together. Your own Memory stays yours.')
      : run(() => declineSharedInvitation(invitationId, access), 'Declined. You will not be asked again for this Memory.');
  };

  const openPicker = useCallback(async (invitationId: string) => {
    if (!access.isCurrent() || pending) return;
    const read = ++pickerRead.current;
    setPicker({ s: 'loading', invitationId });
    const mine = await getUserMemories(viewerId, null, access);
    if (!access.isCurrent() || read !== pickerRead.current) return;
    if (!mine.ok) { setPicker({ s: 'error', invitationId }); return; }
    setPicker({ s: 'open', invitationId, memories: mine.memories.filter((m) => m.ownerId === viewerId).slice(0, 20) });
  }, [viewerId, access, pending]);

  if (state.s === 'hidden') return notice ? <Text style={album.quiet} accessibilityLiveRegion="polite">{notice}</Text> : null;
  if (state.s === 'exits') return <SharedExitsList exits={state.exits} decision={decision} access={access} />;
  if (state.s === 'loading') return <View style={[album.panel, s.loading]} testID="shared-invitations-loading"><ActivityIndicator color={brand.ink} /></View>;
  if (state.s === 'error') {
    return (
      <View style={album.panel} testID="shared-invitations-error">
        <Text style={album.text}>{state.message}</Text>
        <Pressable testID="shared-invitations-retry" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]} accessibilityRole="button" onPress={() => void load()}>
          <Text style={[album.buttonText, album.onInk]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={album.ask} testID="shared-invitations">
      {pending ? <ActivityIndicator accessible color={brand.ink} accessibilityLabel="Saving decision" testID="shared-invitations-pending" /> : null}
      <Text accessibilityRole="header" style={album.title}>Remember together</Text>
      {state.invitations.map((inv) => (
        <View key={inv.invitationId} style={s.item} testID={`shared-invitation-${inv.invitationId}`}>
          <View style={s.from}>
            <Avatar uri={inv.host.avatarUrl} name={personLabel(inv.host)} size={52} />
            <Text style={s.asked}>{inv.memoryTitle
              ? `${personLabel(inv.host)} invited you to remember “${inv.memoryTitle}” together.`
              : `${personLabel(inv.host)} invited you to remember a Memory together.`}</Text>
          </View>
          <View style={album.buttons}>
            <Pressable disabled={pending} testID={`shared-invitation-accept-${inv.invitationId}`} style={({ pressed }) => [album.button, album.main, s.accept, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
              onPress={() => void answer(inv.invitationId, true, null)}>
              <Text style={album.buttonText}>Accept</Text>
            </Pressable>
            <Pressable disabled={pending} testID={`shared-invitation-link-${inv.invitationId}`} style={({ pressed }) => [album.button, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
              onPress={() => void openPicker(inv.invitationId)}>
              <Text style={album.buttonText}>Accept and link my Memory</Text>
            </Pressable>
            <Pressable disabled={pending} testID={`shared-invitation-decline-${inv.invitationId}`} style={({ pressed }) => [album.button, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
              onPress={() => void answer(inv.invitationId, false, null)}>
              <Text style={album.buttonText}>Decline</Text>
            </Pressable>
          </View>
          {picker.s !== 'closed' && picker.invitationId === inv.invitationId ? (
            picker.s === 'loading' ? <ActivityIndicator color={brand.ink} />
              : picker.s === 'error' ? <Text style={album.text} testID="shared-invitation-picker-error">Your Memories could not be loaded. Try again, or accept without linking one.</Text>
                : picker.memories.length === 0 ? <Text style={album.text}>You have no Memory to link yet. You can accept without one.</Text>
                  : (
                    <View testID={`shared-invitation-picker-${inv.invitationId}`}>
                      {picker.memories.map((m) => (
                        <Pressable disabled={pending} key={m.id} testID={`shared-invitation-pick-${m.id}`} style={({ pressed }) => [album.row, pressed && album.pressed]} accessibilityRole="button"
                          onPress={() => void answer(inv.invitationId, true, m.id)}>
                          <Text style={[album.strong, s.asked]}>{m.title?.trim() || 'Untitled memory'}</Text>
                        </Pressable>
                      ))}
                    </View>
                  )
          ) : null}
        </View>
      ))}
      {notice ? <Text style={album.quiet} accessibilityLiveRegion="polite" testID="shared-invitations-notice">{notice}</Text> : null}
    </View>
  );
}

/**
 * The ways out while remembering together is switched off. Ids only: the
 * server sends nothing about anyone else, so nothing about anyone else is shown.
 * Leave and End confirm first, as on the Memory screen; Decline is final for
 * that Memory, as it always is.
 */
function SharedExitsList({ exits, decision, access }: {
  exits: SharedExits; decision: ReturnType<typeof useSharedDecision>; access: MemoryDetailAccess;
}) {
  const { pending, notice, run } = decision;
  const confirmThen = (title: string, message: string, action: string, work: () => void) =>
    Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: work }]);

  return (
    <View style={album.panel} testID="shared-exits">
      {pending ? <ActivityIndicator accessible color={brand.ink} accessibilityLabel="Saving decision" testID="shared-exits-pending" /> : null}
      <Text accessibilityRole="header" style={album.title}>Remember together</Text>
      <Text style={album.text}>Remembering together is switched off right now. You can still step out of anything you are part of.</Text>
      {exits.invitations.map((i) => (
        <View key={i.invitationId} style={s.item}>
          <Text style={album.text}>An invitation to remember a Memory together is waiting for your answer.</Text>
          <Pressable disabled={pending} testID={`shared-exit-decline-${i.invitationId}`} style={({ pressed }) => [album.button, album.own, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
            onPress={() => void run(() => declineSharedInvitation(i.invitationId, access), 'Declined. You will not be asked again for this Memory.')}>
            <Text style={album.buttonText}>Decline</Text>
          </Pressable>
        </View>
      ))}
      {exits.memberships.map((m) => (
        <View key={m.experienceId} style={s.item}>
          <Text style={album.text}>You are remembering a Memory together with others.</Text>
          <Pressable disabled={pending} testID={`shared-exit-leave-${m.experienceId}`} style={({ pressed }) => [album.button, album.own, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
            onPress={() => confirmThen('Leave this shared memory?', 'Your own Memory stays yours. You will no longer be part of it.', 'Leave',
              () => void run(() => leaveSharedExperience(m.experienceId, access), 'You left. Your own Memory stays yours.'))}>
            <Text style={album.buttonText}>Leave</Text>
          </Pressable>
        </View>
      ))}
      {exits.hosting.map((h) => (
        <View key={h.hostMemoryId} style={s.item}>
          <Text style={album.text}>One of your Memories is being remembered together, or has an invitation waiting.</Text>
          <Pressable disabled={pending} testID={`shared-exit-end-${h.hostMemoryId}`} style={({ pressed }) => [album.button, album.own, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
            onPress={() => confirmThen('End this for everyone?', 'Everyone keeps their own Memory. The shared link and any waiting invitations are removed.', 'End',
              () => void run(() => endSharedExperience(h.hostMemoryId, access), 'Ended. Everyone keeps their own Memory.'))}>
            <Text style={album.buttonText}>End for everyone</Text>
          </Pressable>
        </View>
      ))}
      {notice ? <Text style={album.quiet} accessibilityLiveRegion="polite" testID="shared-exits-notice">{notice}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  loading: { minHeight: 72, alignItems: 'center', justifyContent: 'center' },
  item: { gap: 12, marginTop: 4 },
  from: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  asked: { flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.45, color: brand.ink },
  accept: { flexBasis: '100%', minHeight: 54, borderRadius: 27 },
});
