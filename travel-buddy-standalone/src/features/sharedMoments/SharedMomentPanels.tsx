/**
 * Shared Moment member panels (HM-F17): join requests, pending contributions,
 * contributing one of your own posts, and the approved feed.
 *
 * Every list has its own loading / error-with-retry / empty state: an
 * unreadable list is never shown as an empty one (DV-83). Every write reloads
 * the lists it changes, so what is shown is the server's state, not a guess.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { ContentMedia } from '../../components/ui/ContentMedia.tsx';
import { color, radius, space, type as t, typography } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  addSharedMomentContribution, approveSharedMomentContribution, listContributablePosts,
  listPendingSharedMomentContributions, listSharedMomentJoinRequests, loadSharedMomentFeed,
  removeSharedMomentContribution, respondToSharedMomentJoinRequest,
  type ContributablePost, type MomentRead, type PendingSharedMomentContribution,
  type SharedMomentFeedItem, type SharedMomentJoinRequest,
} from '../../services/sharedMoments.ts'; import { tr } from '../../i18n/index.ts';

type ListState<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; items: T[] };

function useList<T>(read: () => Promise<MomentRead<T[]>>, deps: unknown[]) {
  const [state, setState] = useState<ListState<T>>({ kind: 'loading' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const res = await read();
    setState(res.ok ? { kind: 'ready', items: res.data } : { kind: 'error', message: errorCopy(res.message, tr('buddyHost.thisCouldNotBeLoadedPleaseTryAgain')) });
  }, deps);
  useEffect(() => { void load(); }, [load]);
  return { state, load };
}

function ListStatus({ state, onRetry, empty, testIDPrefix }: { state: ListState<unknown>; onRetry: () => void; empty: string; testIDPrefix: string }) {
  if (state.kind === 'loading') return <ActivityIndicator color={color.signal} style={s.pad} />;
  if (state.kind === 'error') {
    return (
      <View style={s.pad} testID={`${testIDPrefix}-error`}>
        <Text style={s.body}>{state.message}</Text>
        <Pressable onPress={onRetry} accessibilityRole="button" style={s.link}><Text style={s.linkText}>{tr('common.tryAgain')}</Text></Pressable>
      </View>
    );
  }
  if (state.items.length === 0) return <Text style={s.body} testID={`${testIDPrefix}-empty`}>{empty}</Text>;
  return null;
}

// ── Join requests (organiser) ────────────────────────────────────────────────
export function JoinRequestsPanel({ momentId, onMembersChanged }: { momentId: string; onMembersChanged: () => void }) {
  const { state, load } = useList<SharedMomentJoinRequest>(() => listSharedMomentJoinRequests(momentId), [momentId]);
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (userId: string, response: 'accept' | 'decline') => {
    if (busy) return;
    setBusy(`${userId}:${response}`);
    const ok = await respondToSharedMomentJoinRequest(momentId, userId, response);
    setBusy(null);
    if (!ok) { Alert.alert(tr('memories.couldntAnswerTheRequest'), tr('memories.itMayAlreadyHaveBeenAnsweredPlease')); }
    void load();
    if (ok && response === 'accept') onMembersChanged();
  };
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{tr('memories.requestsToJoin')}</Text>
      <ListStatus state={state} onRetry={load} empty={tr('memories.noOneWaitingJoin')} testIDPrefix="moment-requests" />
      {state.kind === 'ready' ? state.items.map((r) => (
        <View key={r.userId} style={s.row}>
          <Text style={[s.title, s.flex]} numberOfLines={1}>{r.name || (r.handle ? `@${r.handle}` : tr('common.someone'))}</Text>
          <Pressable testID={`moment-request-accept-${r.userId}`} onPress={() => answer(r.userId, 'accept')} disabled={busy !== null} style={s.smallPrimary} accessibilityRole="button">
            <Text style={s.smallPrimaryText}>{tr('common.accept')}</Text>
          </Pressable>
          <Pressable testID={`moment-request-decline-${r.userId}`} onPress={() => answer(r.userId, 'decline')} disabled={busy !== null} style={s.smallSecondary} accessibilityRole="button">
            <Text style={s.smallSecondaryText}>{tr('common.decline')}</Text>
          </Pressable>
        </View>
      )) : null}
    </View>
  );
}

// ── Pending contributions ─────────────────────────────────────────────────────
export function PendingContributionsPanel({ momentId, canManage, reloadKey, onApproved }: { momentId: string; canManage: boolean; reloadKey: number; onApproved: () => void }) {
  const { state, load } = useList<PendingSharedMomentContribution>(() => listPendingSharedMomentContributions(momentId), [momentId, reloadKey]);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (c: PendingSharedMomentContribution, action: 'approve' | 'remove') => {
    if (busy) return;
    setBusy(`${c.id}:${action}`);
    const ok = action === 'approve'
      ? await approveSharedMomentContribution(momentId, c.id)
      : await removeSharedMomentContribution(momentId, c.id);
    setBusy(null);
    if (!ok) Alert.alert(action === 'approve' ? tr('memories.couldntApprove') : tr('memories.couldntRemove'), tr('memories.itMayAlreadyHaveBeenReviewedPlease'));
    void load();
    if (ok && action === 'approve') onApproved();
  };
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{canManage ? tr('memories.waitingForYourApproval') : tr('memories.yourContributionsAwaitingApproval')}</Text>
      <ListStatus state={state} onRetry={load} empty={canManage ? tr('memories.nothingToReview') : tr('memories.nothingWaiting')} testIDPrefix="moment-pending" />
      {state.kind === 'ready' ? state.items.map((c) => (
        <View key={c.id} style={s.card}>
          <ContentMedia uri={c.mediaUrl} thumbnailUri={c.thumbnailUrl} style={s.image} alt={c.caption ?? tr('memories.contributionPhoto')} />
          <Text style={s.body}>{c.caption ?? (c.mine ? tr('memories.yourContribution') : tr('memories.aContribution'))}</Text>
          {canManage ? (
            <View style={s.row}>
              <Pressable testID={`moment-contribution-approve-${c.id}`} onPress={() => act(c, 'approve')} disabled={busy !== null} style={s.smallPrimary} accessibilityRole="button">
                <Text style={s.smallPrimaryText}>{tr('common.approve')}</Text>
              </Pressable>
              <Pressable testID={`moment-contribution-reject-${c.id}`} onPress={() => act(c, 'remove')} disabled={busy !== null} style={s.smallSecondary} accessibilityRole="button">
                <Text style={s.smallSecondaryText}>{tr('common.remove')}</Text>
              </Pressable>
            </View>
          ) : <Text style={s.meta}>{tr('memories.awaitingApproval')}</Text>}
        </View>
      )) : null}
    </View>
  );
}

// ── Contribute one of your own posts ─────────────────────────────────────────
export function ContributePanel({ momentId, onContributed }: { momentId: string; onContributed: () => void }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { state, load } = useList<ContributablePost>(() => (open ? listContributablePosts(momentId) : Promise.resolve({ ok: true as const, data: [] })), [momentId, open]);
  const add = async (post: ContributablePost) => {
    if (busy) return;
    setBusy(post.id);
    const ok = await addSharedMomentContribution(momentId, { postId: post.id });
    setBusy(null);
    if (!ok) { Alert.alert(tr('memories.couldntAddYourPost'), tr('common.pleaseTryAgain')); return; }
    setSent((m) => ({ ...m, [post.id]: true }));
    setNotice(tr('memories.sentForApproval'));
    onContributed();
  };
  if (!open) {
    return (
      <Pressable testID="moment-contribute-open" onPress={() => setOpen(true)} style={s.secondary} accessibilityRole="button">
        <Text style={s.secondaryText}>{tr('memories.addOnePosts')}</Text>
      </Pressable>
    );
  }
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{tr('memories.yourPostsFromHere')}</Text>
      <Text style={s.meta}>{tr('memories.onlyCanAddPostsOrganiserApprovesWhat')}</Text>
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
      <ListStatus state={state} onRetry={load} empty={tr('memories.youHaveNoPostsFromPlaceTrip')} testIDPrefix="moment-contributable" />
      {state.kind === 'ready' ? state.items.map((p) => {
        const done = p.contributed || sent[p.id];
        return (
          <View key={p.id} style={s.row}>
            <Text style={[s.body, s.flex]} numberOfLines={2}>{p.caption || tr('memories.yourPost')}</Text>
            {done ? <Text style={s.meta}>{tr('memories.added')}</Text> : (
              <Pressable
                accessibilityLabel={tr('common.add')}
                accessibilityState={{ busy: Boolean(busy === p.id) }}
                testID={`moment-contribute-${p.id}`} onPress={() => add(p)} disabled={busy !== null} style={s.smallPrimary} accessibilityRole="button">
                {busy === p.id ? <ActivityIndicator size="small" color={color.paper} /> : <Text style={s.smallPrimaryText}>{tr('common.add')}</Text>}
              </Pressable>
            )}
          </View>
        );
      }) : null}
    </View>
  );
}

// ── Approved feed ─────────────────────────────────────────────────────────────
export function MomentFeedPanel({ momentId, canManage, reloadKey }: { momentId: string; canManage: boolean; reloadKey: number }) {
  const { state, load } = useList<SharedMomentFeedItem>(async () => {
    const res = await loadSharedMomentFeed(momentId);
    return res.ok ? { ok: true, data: res.data.items } : res;
  }, [momentId, reloadKey]);
  const remove = (item: SharedMomentFeedItem) => Alert.alert(tr('memories.removeThisContribution'), tr('memories.itWillNoLongerAppearMomentOriginal'), [
    { text: tr('common.cancel'), style: 'cancel' },
    {
      text: tr('common.remove'), style: 'destructive',
      onPress: () => { void (async () => {
        const ok = await removeSharedMomentContribution(momentId, item.id);
        if (!ok) Alert.alert(tr('memories.couldntRemove'), tr('common.pleaseTryAgain'));
        void load();
      })(); },
    },
  ]);
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{tr('memories.approvedContributions')}</Text>
      {state.kind === 'error' ? (
        <View style={s.pad} testID="moment-feed-error">
          <Text style={s.body}>{state.message}</Text>
          <Pressable onPress={load} accessibilityRole="button" style={s.link}><Text style={s.linkText}>{tr('common.tryAgain')}</Text></Pressable>
        </View>
      ) : state.kind === 'loading' ? <ActivityIndicator color={color.signal} style={s.pad} />
        : state.items.length === 0 ? (
          <Text style={s.body} testID="moment-feed-empty">{tr('memories.approvedContributionsWillAppearHere')}</Text>
        ) : state.items.map((item) => (
          <View key={item.id} style={s.card}>
            <ContentMedia uri={item.mediaUrl} thumbnailUri={item.thumbnailUrl} style={s.image} alt={item.caption ?? tr('memories.contributionPhoto')} />
            <Text style={s.body}>{item.caption ?? tr('memories.sharedAContribution')}</Text>
            {canManage ? (
              <Pressable testID={`moment-contribution-remove-${item.id}`} onPress={() => remove(item)} accessibilityRole="button" style={s.link}>
                <Text style={s.linkText}>{tr('memories.removeFromMoment')}</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
    </View>
  );
}

const s = StyleSheet.create({
  section: { gap: space.sm, marginTop: space.md },
  sectionTitle: { ...t.bodyStrong, color: color.ink },
  title: { ...t.bodyStrong, color: color.ink },
  body: { ...typography.body, color: color.mute },
  meta: { ...typography.caption, color: color.mute },
  notice: { ...typography.caption, color: color.success },
  pad: { paddingVertical: space.sm },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  card: { backgroundColor: color.paperRaised, borderColor: color.haze, borderWidth: 1, borderRadius: radius.md, overflow: 'hidden', padding: space.md, gap: space.sm },
  image: { width: '100%', height: 200, borderRadius: radius.sm },
  smallPrimary: { backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.xs, paddingHorizontal: space.md },
  smallPrimaryText: { ...t.bodyStrong, color: color.paper },
  smallSecondary: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingVertical: space.xs, paddingHorizontal: space.md },
  smallSecondaryText: { ...t.bodyStrong, color: color.ink },
  secondary: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, alignItems: 'center', marginTop: space.md },
  secondaryText: { ...t.bodyStrong, color: color.deep },
  link: { paddingVertical: space.xs },
  linkText: { ...t.bodyStrong, color: color.deep },
});
