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
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { getUserMemories, type Memory } from '../../services/memories.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  acceptSharedInvitation, declineSharedInvitation, endSharedExperience, leaveSharedExperience, listMySharedExits, listSharedInvitations,
  personLabel, type SharedExits, type SharedInvitation,
} from '../../services/memorySharedExperiences.ts'; import { tr } from '../../i18n/index.ts';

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
      if (!x.ok) { setState(x.kind === 'feature_disabled' ? { s: 'hidden' } : { s: 'error', message: errorCopy(x.message, tr('memories.yourInvitationsCouldNotLoadedRight')) }); return; }
      const e = x.exits;
      setState(e.invitations.length + e.memberships.length + e.hosting.length === 0 ? { s: 'hidden' } : { s: 'exits', exits: e });
      return;
    }
    if (!r.ok) { setState({ s: 'error', message: errorCopy(r.message, tr('memories.yourInvitationsCouldNotLoadedRight')) }); return; }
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
      ? run(() => acceptSharedInvitation(invitationId, memoryId, access), tr('memories.youRememberingTogetherOwnMemoryStays'))
      : run(() => declineSharedInvitation(invitationId, access), tr('memories.declinedWillNotAskedAgainMemory'));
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

  if (state.s === 'hidden') return notice ? <Text style={s.notice} accessibilityLiveRegion="polite">{notice}</Text> : null;
  if (state.s === 'exits') return <SharedExitsList exits={state.exits} decision={decision} access={access} />;
  if (state.s === 'loading') return <View style={s.box} testID="shared-invitations-loading"><ActivityIndicator color={color.deep} /></View>;
  if (state.s === 'error') {
    return (
      <View style={s.box} testID="shared-invitations-error">
        <Text style={s.body}>{state.message}</Text>
        <Pressable testID="shared-invitations-retry" style={s.button} accessibilityRole="button" onPress={() => void load()}>
          <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={s.box} testID="shared-invitations">
      {pending ? <ActivityIndicator accessibilityLabel={tr('memories.savingDecision')} testID="shared-invitations-pending" /> : null}
      <Text style={s.title}>{tr('memories.rememberTogether')}</Text>
      {state.invitations.map((inv) => (
        <View key={inv.invitationId} style={s.item} testID={`shared-invitation-${inv.invitationId}`}>
          <Text style={s.body}>{inv.memoryTitle
            ? tr('memories.invitedRememberTogether', { personLabel: personLabel(inv.host), memoryTitle: inv.memoryTitle })
            : tr('memories.invitedRememberMemoryTogether', { personLabel: personLabel(inv.host) })}</Text>
          <View style={s.actions}>
            <Pressable disabled={pending} testID={`shared-invitation-accept-${inv.invitationId}`} style={s.button} accessibilityRole="button"
              onPress={() => void answer(inv.invitationId, true, null)}>
              <Text style={s.buttonText}>{tr('common.accept')}</Text>
            </Pressable>
            <Pressable disabled={pending} testID={`shared-invitation-link-${inv.invitationId}`} style={s.secondary} accessibilityRole="button"
              onPress={() => void openPicker(inv.invitationId)}>
              <Text style={s.link}>{tr('memories.acceptLinkMyMemory')}</Text>
            </Pressable>
            <Pressable disabled={pending} testID={`shared-invitation-decline-${inv.invitationId}`} style={s.secondary} accessibilityRole="button"
              onPress={() => void answer(inv.invitationId, false, null)}>
              <Text style={s.link}>{tr('common.decline')}</Text>
            </Pressable>
          </View>
          {picker.s !== 'closed' && picker.invitationId === inv.invitationId ? (
            picker.s === 'loading' ? <ActivityIndicator color={color.deep} />
              : picker.s === 'error' ? <Text style={s.body} testID="shared-invitation-picker-error">{tr('memories.yourMemoriesCouldNotLoadedTryAgain')}</Text>
                : picker.memories.length === 0 ? <Text style={s.body}>{tr('memories.youHaveNoMemoryLinkYetCan')}</Text>
                  : (
                    <View testID={`shared-invitation-picker-${inv.invitationId}`}>
                      {picker.memories.map((m) => (
                        <Pressable disabled={pending} key={m.id} testID={`shared-invitation-pick-${m.id}`} style={s.secondary} accessibilityRole="button"
                          onPress={() => void answer(inv.invitationId, true, m.id)}>
                          <Text style={s.link}>{m.title?.trim() || tr('memories.untitledMemory')}</Text>
                        </Pressable>
                      ))}
                    </View>
                  )
          ) : null}
        </View>
      ))}
      {notice ? <Text style={s.notice} accessibilityLiveRegion="polite" testID="shared-invitations-notice">{notice}</Text> : null}
    </View>
  );
}

/**
 * The ways out while remembering together is switched off. Ids only — the
 * server sends nothing about anyone else, so nothing about anyone else is shown.
 * Leave and End confirm first, as on the Memory screen; Decline is final for
 * that Memory, as it always is.
 */
function SharedExitsList({ exits, decision, access }: {
  exits: SharedExits; decision: ReturnType<typeof useSharedDecision>; access: MemoryDetailAccess;
}) {
  const { pending, notice, run } = decision;
  const confirmThen = (title: string, message: string, action: string, work: () => void) =>
    Alert.alert(title, message, [{ text: tr('common.cancel'), style: 'cancel' }, { text: action, style: 'destructive', onPress: work }]);

  return (
    <View style={s.box} testID="shared-exits">
      {pending ? <ActivityIndicator accessibilityLabel={tr('memories.savingDecision')} testID="shared-exits-pending" /> : null}
      <Text style={s.title}>{tr('memories.rememberTogether')}</Text>
      <Text style={s.body}>{tr('memories.rememberingTogetherSwitchedOffRight')}</Text>
      {exits.invitations.map((i) => (
        <View key={i.invitationId} style={s.item}>
          <Text style={s.body}>{tr('memories.anInvitationRememberMemoryTogetherWaiting')}</Text>
          <Pressable disabled={pending} testID={`shared-exit-decline-${i.invitationId}`} style={s.secondary} accessibilityRole="button"
            onPress={() => void run(() => declineSharedInvitation(i.invitationId, access), tr('memories.declinedWillNotAskedAgainMemory'))}>
            <Text style={s.link}>{tr('common.decline')}</Text>
          </Pressable>
        </View>
      ))}
      {exits.memberships.map((m) => (
        <View key={m.experienceId} style={s.item}>
          <Text style={s.body}>{tr('memories.youRememberingMemoryTogetherOthers')}</Text>
          <Pressable disabled={pending} testID={`shared-exit-leave-${m.experienceId}`} style={s.secondary} accessibilityRole="button"
            onPress={() => confirmThen(tr('memories.leaveThisSharedMemory'), tr('memories.yourOwnMemoryStaysYoursWillNo'), tr('common.leave'),
              () => void run(() => leaveSharedExperience(m.experienceId, access), tr('memories.youLeftOwnMemoryStaysYours')))}>
            <Text style={s.link}>{tr('common.leave')}</Text>
          </Pressable>
        </View>
      ))}
      {exits.hosting.map((h) => (
        <View key={h.hostMemoryId} style={s.item}>
          <Text style={s.body}>{tr('memories.oneMemoriesBeingRememberedTogetherHas')}</Text>
          <Pressable disabled={pending} testID={`shared-exit-end-${h.hostMemoryId}`} style={s.secondary} accessibilityRole="button"
            onPress={() => confirmThen(tr('memories.endThisForEveryone'), tr('memories.everyoneKeepsTheirOwnMemorySharedLink2'), tr('memories.endShared'),
              () => void run(() => endSharedExperience(h.hostMemoryId, access), tr('memories.endedEveryoneKeepsTheirOwnMemory')))}>
            <Text style={s.link}>{tr('memories.endForEveryone2')}</Text>
          </Pressable>
        </View>
      ))}
      {notice ? <Text style={s.notice} accessibilityLiveRegion="polite" testID="shared-exits-notice">{notice}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: { margin: space.lg, padding: space.lg, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, gap: space.sm },
  title: { ...(t.bodyStrong as object), color: color.ink },
  item: { gap: space.xs },
  body: { ...(t.small as object), color: color.ink },
  notice: { ...(t.small as object), color: color.mute },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' },
  button: { minHeight: 44, paddingHorizontal: space.lg, justifyContent: 'center', backgroundColor: color.deep, borderRadius: radius.sm },
  buttonText: { ...(t.bodyStrong as object), color: color.onInk },
  secondary: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  link: { ...(t.small as object), color: color.deep, fontWeight: '600' },
});
