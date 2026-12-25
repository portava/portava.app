/**
 * MemoryParticipantsSection — who is tagged, and the tag decisions (HM-F12).
 *
 * §17 over `PATCH /memories/:id/tags/:userId`, and the kernel decides who may:
 *   - the TAGGED person approves their own tag (ADD_PERSON as consent — §5:
 *     "only after participant consent"); nobody can approve for them;
 *   - the tagged person or the Memory's OWNER removes a tag (REMOVE_PERSON);
 *   - being tagged makes nobody a co-owner (§10), so a participant sees no
 *     owner controls.
 *
 * The list is exactly what the server disclosed to THIS viewer (§10 rungs):
 * a participant this viewer may not identify is counted, not named. A removed
 * tag is not a participant and is not shown.
 *
 * The owner can open their shared history with an APPROVED participant
 * (PeopleMemoryProjection). A pending tag is not a shared experience yet.
 *
 * MemoryTagConsentFallback is for the tagged person who may not READ the
 * Memory (§23: "participant membership alone does not grant full Memory
 * access"): `GET /memories/:id/tags` still answers a tagged person, so they can
 * decide about their own tag without being shown the Memory itself.
 */
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Users } from 'lucide-react-native';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { getMemoryTags, respondToMemoryTag, type MemoryParticipant } from '../../../services/memorySocial.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts'; import { codeText, tr } from '../../../i18n/index.ts';

function displayName(p: MemoryParticipant): string {
  return p.name || (p.handle ? `@${p.handle}` : tr('memories.someone'));
}

function statusLabel(status: string | null): string {
  if (status === 'approved') return tr('memories.approved');
  if (status === 'pending') return tr('memories.waitingForThem');
  return status ? codeText(status) : '';
}

function useTagDecision(memoryId: string, onDone: () => void, access: MemoryDetailAccess) {
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const decide = useCallback(async (userId: string, action: 'approve' | 'remove') => {
    if (!mounted.current || pending.current || !access.isCurrent()) return;
    pending.current = true;
    setBusy(`${userId}:${action}`);
    const res = await respondToMemoryTag(memoryId, userId, action, { access });
    if (!mounted.current || !access.isCurrent()) return;
    pending.current = false;
    setBusy(null);
    if (!res.ok) { Alert.alert(action === 'approve' ? tr('memories.couldNotApproveTag') : tr('memories.couldNotRemoveTag'), errorCopy(res.message, tr('common.pleaseTryAgain'), UNCONFIRMED_CHANGE)); return; }
    onDone();
  }, [access, memoryId, onDone]);
  return { busy, decide };
}

function ConsentControls({ memoryId, me, onDone, access }: { memoryId: string; me: MemoryParticipant; onDone: () => void; access: MemoryDetailAccess }) {
  const { busy, decide } = useTagDecision(memoryId, onDone, access);
  const confirmRemove = () => Alert.alert(tr('memories.removeYourTag'), tr('memories.youWillNoLongerShownBeingMemory'), [
    { text: tr('common.cancel'), style: 'cancel' },
    { text: tr('common.remove'), style: 'destructive', onPress: () => { void decide(me.userId, 'remove'); } },
  ]);
  return (
    <View style={s.consent} testID="memory-tag-consent">
      <Text style={s.bodyStrong}>{me.status === 'pending' ? tr('memories.youWereTaggedMemory') : tr('memories.youTaggedMemory')}</Text>
      <Text style={s.caption}>{me.status === 'pending' ? tr('memories.approveShownRemoveTagOnlyCanApprove') : tr('memories.youCanRemoveTagAnyTime')}</Text>
      <View style={s.buttons}>
        {me.status === 'pending' ? (
          <Pressable
            accessibilityLabel={tr('common.approve')}
            accessibilityState={{ busy: Boolean(busy === `${me.userId}:approve`) }}
            testID="memory-tag-approve" onPress={() => decide(me.userId, 'approve')} disabled={busy !== null} style={[s.primary, busy !== null && s.dim]} accessibilityRole="button">
            {busy === `${me.userId}:approve` ? <ActivityIndicator size="small" color={color.onInk} /> : <Text style={s.primaryText}>{tr('common.approve')}</Text>}
          </Pressable>
        ) : null}
        <Pressable
          accessibilityLabel={tr('memories.removeMyTag')}
          accessibilityState={{ busy: Boolean(busy === `${me.userId}:remove`) }}
          testID="memory-tag-remove-self" onPress={confirmRemove} disabled={busy !== null} style={[s.secondary, busy !== null && s.dim]} accessibilityRole="button">
          {busy === `${me.userId}:remove` ? <ActivityIndicator size="small" color={color.ink} /> : <Text style={s.secondaryText}>{tr('memories.removeMyTag')}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

export function MemoryParticipantsSection({
  memoryId, participants, anonymousCount, viewerId, isOwner, onChanged, access,
}: {
  memoryId: string;
  participants: MemoryParticipant[];
  anonymousCount: number;
  viewerId: string | null;
  isOwner: boolean;
  onChanged: () => void;
  access: MemoryDetailAccess;
}) {
  const { busy, decide } = useTagDecision(memoryId, onChanged, access);
  const shown = participants.filter((p) => p.status !== 'removed');
  const me = viewerId ? shown.find((p) => p.userId === viewerId) ?? null : null;
  if (shown.length === 0 && anonymousCount === 0) return null;

  const confirmOwnerRemove = (p: MemoryParticipant) => Alert.alert(tr('memories.remove', { name: displayName(p) }), tr('memories.theyWillNoLongerTaggedMemory'), [
    { text: tr('common.cancel'), style: 'cancel' },
    { text: tr('common.remove'), style: 'destructive', onPress: () => { void decide(p.userId, 'remove'); } },
  ]);

  return (
    <View style={s.wrap} testID="memory-participants">
      <View style={s.headRow}>
        <Users size={14} color={color.mute} />
        <Text style={s.head}>{tr('memories.peopleInThisMemory')}</Text>
      </View>
      {me ? <ConsentControls memoryId={memoryId} me={me} onDone={onChanged} access={access} /> : null}
      {shown.filter((p) => p.userId !== viewerId).map((p) => (
        <View key={p.userId} style={s.row} testID={`memory-participant-${p.userId}`}>
          <Pressable
            style={s.nameCol}
            disabled={!(isOwner && p.status === 'approved')}
            onPress={() => router.push({ pathname: '/memory/people-history' as never, params: { personId: p.userId, name: displayName(p) } } as never)}
            accessibilityRole={isOwner && p.status === 'approved' ? 'button' : undefined}
            accessibilityLabel={isOwner && p.status === 'approved' ? tr('memories.yourMemoriesWith', { name: displayName(p) }) : undefined}
          >
            <Text style={[s.bodyStrong, isOwner && p.status === 'approved' && s.link]} numberOfLines={1}>{displayName(p)}</Text>
            <Text style={s.caption}>{statusLabel(p.status)}</Text>
          </Pressable>
          {isOwner ? (
            <Pressable testID={`memory-participant-remove-${p.userId}`} onPress={() => confirmOwnerRemove(p)} disabled={busy !== null} hitSlop={6} accessibilityRole="button" accessibilityLabel={tr('memories.remove2', { name: displayName(p) })}>
              {busy === `${p.userId}:remove` ? <ActivityIndicator size="small" color={color.mute} /> : <Text style={s.remove}>{tr('common.remove')}</Text>}
            </Pressable>
          ) : null}
        </View>
      ))}
      {anonymousCount > 0 ? (
        <Text style={s.caption}>{tr('memories.morePeople', { count: anonymousCount })}</Text>
      ) : null}
    </View>
  );
}

export function MemoryTagConsentFallback({ memoryId, viewerId, access }: { memoryId: string; viewerId: string | null; access: MemoryDetailAccess }) {
  const [me, setMe] = useState<MemoryParticipant | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!viewerId) return;
    const res = await getMemoryTags(memoryId, access);
    if (!access.isCurrent()) return;
    // Only a tagged person is answered at all; anyone else gets not_found, and
    // then there is nothing to decide and nothing is shown.
    if (!res.ok) { setMe(null); return; }
    setMe(res.tags.find((p) => p.userId === viewerId && p.status !== 'removed') ?? null);
  }, [memoryId, viewerId, access]);

  useEffect(() => { void load(); }, [load]);

  if (done) return <Text style={[s.caption, s.center]} testID="memory-tag-consent-done">{done}</Text>;
  if (!me) return null;
  return (
    <View style={s.fallback}>
      <Text style={[s.caption, s.center]}>{tr('memories.youCannotViewMemoryButWereTagged')}</Text>
      <ConsentControls
        memoryId={memoryId}
        me={me}
        access={access}
        onDone={() => { setDone(me.status === 'pending' ? tr('memories.yourAnswerWasSaved') : tr('memories.yourTagWasRemoved')); }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: space.md, gap: space.sm },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  head: { ...(t.small as object), color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingVertical: space.xs },
  nameCol: { flex: 1 },
  bodyStrong: { ...(t.bodyStrong as object), color: color.ink },
  link: { color: color.deep },
  caption: { ...(t.small as object), color: color.mute },
  remove: { ...(t.small as object), color: color.deep, fontWeight: '700' },
  consent: { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: space.xs },
  buttons: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  primary: { backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.sm, paddingHorizontal: space.lg, alignItems: 'center' },
  primaryText: { ...(t.bodyStrong as object), color: color.onInk },
  secondary: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingVertical: space.sm, paddingHorizontal: space.lg, alignItems: 'center' },
  secondaryText: { ...(t.bodyStrong as object), color: color.ink },
  dim: { opacity: 0.5 },
  fallback: { marginHorizontal: space.xl, gap: space.sm },
  center: { textAlign: 'center' },
});
