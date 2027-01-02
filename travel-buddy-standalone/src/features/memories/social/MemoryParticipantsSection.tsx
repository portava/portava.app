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
import { ChevronRight } from 'lucide-react-native';
import { brand } from '../../../theme/brand.ts';
import { avatar } from '../../../theme/tokens.ts';
import { initialsFor } from '../../../components/ui/Avatar.tsx';
import { album } from '../albumLook.ts';
import { getMemoryTags, respondToMemoryTag, type MemoryParticipant } from '../../../services/memorySocial.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts'; import { spokenValue } from '../../../lib/spokenValue.ts';

function displayName(p: MemoryParticipant): string {
  return p.name || (p.handle ? `@${p.handle}` : 'Someone');
}

function statusLabel(status: string | null): string {
  if (status === 'approved') return 'Approved';
  if (status === 'pending') return 'Waiting for them';
  return status ?? '';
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
    if (!res.ok) { Alert.alert(action === 'approve' ? 'Could not approve the tag' : 'Could not remove the tag', errorCopy(res.message, 'Please try again.', UNCONFIRMED_CHANGE)); return; }
    onDone();
  }, [access, memoryId, onDone]);
  return { busy, decide };
}

function ConsentControls({ memoryId, me, onDone, access }: { memoryId: string; me: MemoryParticipant; onDone: () => void; access: MemoryDetailAccess }) {
  const { busy, decide } = useTagDecision(memoryId, onDone, access);
  const confirmRemove = () => Alert.alert('Remove your tag?', 'You will no longer be shown as being in this memory.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => { void decide(me.userId, 'remove'); } },
  ]);
  return (
    <View style={album.ask} testID="memory-tag-consent">
      <Text style={album.strong}>{me.status === 'pending' ? 'You were tagged in this memory' : 'You are tagged in this memory'}</Text>
      <Text style={album.text}>{me.status === 'pending' ? 'Approve to be shown in it, or remove the tag. Only you can approve it.' : 'You can remove your tag at any time.'}</Text>
      <View style={[album.buttons, s.answers]}>
        {me.status === 'pending' ? (
          <Pressable
            accessibilityLabel="Approve"
            accessibilityState={{ busy: Boolean(busy === `${me.userId}:approve`) }}
            testID="memory-tag-approve" onPress={() => decide(me.userId, 'approve')} disabled={busy !== null} style={({ pressed }) => [album.button, album.main, busy !== null && album.off, pressed && album.pressed]} accessibilityRole="button">
            {busy === `${me.userId}:approve` ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={album.buttonText}>Approve</Text>}
          </Pressable>
        ) : null}
        <Pressable
          accessibilityLabel="Remove my tag"
          accessibilityState={{ busy: Boolean(busy === `${me.userId}:remove`) }}
          testID="memory-tag-remove-self" onPress={confirmRemove} disabled={busy !== null} style={({ pressed }) => [album.button, album.paper, busy !== null && album.off, pressed && album.pressed]} accessibilityRole="button">
          {busy === `${me.userId}:remove` ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={album.buttonText}>Remove my tag</Text>}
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

  const confirmOwnerRemove = (p: MemoryParticipant) => Alert.alert(`Remove ${displayName(p)}?`, 'They will no longer be tagged in this memory.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => { void decide(p.userId, 'remove'); } },
  ]);

  return (
    <View style={s.wrap} testID="memory-participants">
      <Text accessibilityRole="header" style={[album.title, s.head]}>People in this memory</Text>
      {me ? <ConsentControls memoryId={memoryId} me={me} onDone={onChanged} access={access} /> : null}
      {shown.filter((p) => p.userId !== viewerId).map((p) => (
        <View key={p.userId} style={s.row} testID={`memory-participant-${p.userId}`}>
          <Pressable
            style={({ pressed }) => [s.person, pressed && album.pressed]}
            disabled={!(isOwner && p.status === 'approved')}
            onPress={() => router.push({ pathname: '/memory/people-history' as never, params: { personId: p.userId, name: displayName(p) } } as never)}
            accessibilityRole={isOwner && p.status === 'approved' ? 'button' : undefined}
            accessibilityLabel={isOwner && p.status === 'approved' ? `Your memories with ${displayName(p)}` : undefined} accessibilityValue={spokenValue(isOwner && p.status === 'approved' && statusLabel(p.status))}
          >
            {/* Their photo is not part of what the server tells about a tag, so the letters of the name stand for them. */}
            <View style={[s.letter, p.status !== 'approved' && s.letterWaiting]} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Text style={[s.letterText, p.status !== 'approved' && s.letterTextWaiting]} maxFontSizeMultiplier={1.2}>{initialsFor(displayName(p))}</Text>
            </View>
            <View style={album.grow}>
              <Text style={album.strong} numberOfLines={1}>{displayName(p)}</Text>
              {statusLabel(p.status) ? <Text style={album.quiet}>{statusLabel(p.status)}</Text> : null}
            </View>
            {isOwner && p.status === 'approved' ? <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} /> : null}
          </Pressable>
          {isOwner ? (
            <Pressable testID={`memory-participant-remove-${p.userId}`} onPress={() => confirmOwnerRemove(p)} disabled={busy !== null} hitSlop={6} style={({ pressed }) => [album.button, album.small, album.soft, pressed && album.pressed]} accessibilityRole="button" accessibilityLabel={`Remove ${displayName(p)}`} accessibilityState={{ busy: busy === `${p.userId}:remove` }}>
              {busy === `${p.userId}:remove` ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={[album.buttonText, s.remove]}>Remove</Text>}
            </Pressable>
          ) : null}
        </View>
      ))}
      {anonymousCount > 0 ? (
        <Text style={album.quiet}>{anonymousCount === 1 ? '1 more person' : `${anonymousCount} more people`}</Text>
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

  if (done) return <Text style={[album.quiet, s.center]} testID="memory-tag-consent-done">{done}</Text>;
  if (!me) return null;
  return (
    <View style={s.fallback}>
      <Text style={[album.text, s.center]}>You cannot view this memory, but you were tagged in it.</Text>
      <ConsentControls
        memoryId={memoryId}
        me={me}
        access={access}
        onDone={() => { setDone(me.status === 'pending' ? 'Your answer was saved.' : 'Your tag was removed.'); }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 8 },
  head: { marginBottom: 2 },
  answers: { marginTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68 },
  person: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60 },
  letter: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  letterWaiting: { backgroundColor: brand.soft },
  letterText: { fontSize: 19, lineHeight: 24, fontWeight: '900', letterSpacing: -0.6, color: brand.accent },
  letterTextWaiting: { color: brand.secondary },
  remove: { fontSize: 15, lineHeight: 20 },
  fallback: { alignSelf: 'stretch', gap: 14 },
  center: { textAlign: 'center' },
});
