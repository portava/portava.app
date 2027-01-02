/**
 * Shared Moment member panels (HM-F17): join requests, pending contributions,
 * contributing one of your own posts, and the approved feed.
 *
 * Every list has its own loading / error-with-retry / empty state: an
 * unreadable list is never shown as an empty one (DV-83). Every write reloads
 * the lists it changes, so what is shown is the server's state, not a guess.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { ContentMedia } from '../../components/ui/ContentMedia.tsx';
import { avatar } from '../../theme/tokens.ts'; import { brand, corner, voice } from '../../theme/brand.ts'; import { choice, sheet } from '../../components/ui/formKit.tsx'; import { Avatar } from '../../components/ui/Avatar.tsx'; import { primaryIdentityText } from '../../lib/displayIdentity.ts'; import { ShimmerBox } from '../../components/ui/ShimmerBox.tsx'; import { MediaTile } from '../../components/photoPage.tsx'; import { isVideoRef } from '../../lib/media/videoPosterRef.ts'; import { Images } from 'lucide-react-native'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  addSharedMomentContribution, approveSharedMomentContribution, listContributablePosts,
  listPendingSharedMomentContributions, listSharedMomentJoinRequests, loadSharedMomentFeed,
  removeSharedMomentContribution, respondToSharedMomentJoinRequest,
  type ContributablePost, type MomentRead, type PendingSharedMomentContribution,
  type SharedMomentFeedItem, type SharedMomentJoinRequest,
} from '../../services/sharedMoments.ts';

type ListState<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; items: T[] };

function useList<T>(read: () => Promise<MomentRead<T[]>>, deps: unknown[]) {
  const [state, setState] = useState<ListState<T>>({ kind: 'loading' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const res = await read();
    setState(res.ok ? { kind: 'ready', items: res.data } : { kind: 'error', message: errorCopy(res.message, 'This could not be loaded. Please try again.') });
  }, deps);
  useEffect(() => { void load(); }, [load]);
  return { state, load };
}

/** The shape of what is coming, and said as what it is. */
const Waiting = () => <View accessible accessibilityLabel="Loading" accessibilityState={{ busy: true }}><ShimmerBox height={64} borderRadius={20} /></View>;

function ListStatus({ state, onRetry, empty, testIDPrefix }: { state: ListState<unknown>; onRetry: () => void; empty: string; testIDPrefix: string }) {
  if (state.kind === 'loading') return <Waiting />;
  if (state.kind === 'error') {
    return (
      <View style={s.pad} testID={`${testIDPrefix}-error`}>
        <Text style={s.body}>{state.message}</Text>
        <Pressable onPress={onRetry} accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.dim]}><Text style={s.linkText}>Try again</Text></Pressable>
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
    if (!ok) { Alert.alert('Couldn’t answer the request', 'It may already have been answered. Please try again.'); }
    void load();
    if (ok && response === 'accept') onMembersChanged();
  };
  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.sectionTitle}>Requests to join</Text>
      <ListStatus state={state} onRetry={load} empty="No one is waiting to join." testIDPrefix="moment-requests" />
      {state.kind === 'ready' ? state.items.map((r) => (
        <View key={r.userId} style={s.request}>
          <Avatar uri={r.avatarUrl} name={primaryIdentityText(r)} size={avatar.s48} />
          <Text style={[s.title, s.who]} numberOfLines={2}>{r.name || (r.handle ? `@${r.handle}` : 'Someone')}</Text>
          <View style={s.row}>
            <Pressable testID={`moment-request-accept-${r.userId}`} onPress={() => answer(r.userId, 'accept')} disabled={busy !== null} style={({ pressed }) => [choice.chip, choice.on, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
              <Text style={[choice.text, choice.textOn]}>Accept</Text>
            </Pressable>
            <Pressable testID={`moment-request-decline-${r.userId}`} onPress={() => answer(r.userId, 'decline')} disabled={busy !== null} style={({ pressed }) => [choice.chip, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
              <Text style={choice.text}>Decline</Text>
            </Pressable>
          </View>
        </View>
      )) : null}
    </View>
  );
}

// ── Pending contributions ─────────────────────────────────────────────────────
export function PendingContributionsPanel({ momentId, canManage, reloadKey, onApproved, onTakenBack }: { momentId: string; canManage: boolean; reloadKey: number; onApproved: () => void; onTakenBack?: () => void }) {
  const { state, load } = useList<PendingSharedMomentContribution>(() => listPendingSharedMomentContributions(momentId), [momentId, reloadKey]);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (c: PendingSharedMomentContribution, action: 'approve' | 'remove') => {
    if (busy) return;
    setBusy(`${c.id}:${action}`);
    const ok = action === 'approve'
      ? await approveSharedMomentContribution(momentId, c.id)
      : await removeSharedMomentContribution(momentId, c.id);
    setBusy(null);
    if (!ok) Alert.alert(action === 'approve' ? 'Couldn’t approve' : 'Couldn’t remove', 'It may already have been reviewed. Please try again.');
    void load();
    if (ok) { if (action === 'approve') onApproved(); else onTakenBack?.(); }
  };
  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.sectionTitle}>{canManage ? 'Waiting for your approval' : 'Your contributions awaiting approval'}</Text>
      <ListStatus state={state} onRetry={load} empty={canManage ? 'Nothing to review.' : 'Nothing waiting.'} testIDPrefix="moment-pending" />
      {state.kind === 'ready' ? state.items.map((c) => (
        <View key={c.id} style={s.card}>
          {c.mediaUrl || c.thumbnailUrl ? <View style={s.picture}><ContentMedia uri={c.mediaUrl} thumbnailUri={c.thumbnailUrl} style={s.image} alt={c.caption ?? 'Contribution photo'} /></View> : null}
          <Text style={s.caption}>{c.caption ?? (c.mine ? 'Your contribution' : 'A contribution')}</Text>
          {canManage ? (
            <View style={s.row}>
              <Pressable testID={`moment-contribution-approve-${c.id}`} onPress={() => act(c, 'approve')} disabled={busy !== null} style={({ pressed }) => [choice.chip, choice.on, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
                <Text style={[choice.text, choice.textOn]}>Approve</Text>
              </Pressable>
              <Pressable testID={`moment-contribution-reject-${c.id}`} onPress={() => act(c, 'remove')} disabled={busy !== null} style={({ pressed }) => [choice.chip, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
                <Text style={choice.text}>Remove</Text>
              </Pressable>
            </View>
          ) : (
            <View style={s.row}>
              <Text style={[s.meta, s.flex]}>Awaiting approval</Text>
              {c.mine ? (
                <Pressable testID={`moment-contribution-withdraw-${c.id}`} onPress={() => act(c, 'remove')} disabled={busy !== null} style={({ pressed }) => [choice.chip, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
                  <Text style={choice.text}>Take back</Text>
                </Pressable>
              ) : null}
            </View>
          )}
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
    if (!ok) { Alert.alert('Couldn’t add your post', 'Please try again.'); return; }
    setSent((m) => ({ ...m, [post.id]: true }));
    setNotice('Sent for approval.');
    onContributed();
  };
  if (!open) {
    return (
      <Pressable testID="moment-contribute-open" onPress={() => setOpen(true)} style={({ pressed }) => [sheet.main, s.add, pressed && choice.pressed]} accessibilityRole="button">
        <Images size={20} strokeWidth={2.3} color={brand.ink} /><Text style={sheet.mainText}>Add one of your posts</Text>
      </Pressable>
    );
  }
  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.sectionTitle}>Your posts from here</Text>
      <Text style={s.meta}>Only you can add your posts. The organizer approves what appears, and your post keeps its own privacy.</Text>
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
      <ListStatus state={state} onRetry={load} empty="You have no posts from this place or trip yet." testIDPrefix="moment-contributable" />
      {state.kind === 'ready' ? state.items.map((p) => {
        const done = p.contributed || sent[p.id];
        return (
          <View key={p.id} style={s.row}>
            <MediaTile bare uri={p.thumbnailUrl ?? (isVideoRef(p.mediaUrl) ? null : p.mediaUrl)} shade="none" pixels={200} alt="" style={s.thumb} />
            <Text style={[s.title, s.flex]} numberOfLines={2}>{p.caption || 'Your post'}</Text>
            {done ? <Text style={s.meta}>Added</Text> : (
              <Pressable
                accessibilityLabel="Add"
                accessibilityState={{ busy: Boolean(busy === p.id) }}
                testID={`moment-contribute-${p.id}`} onPress={() => add(p)} disabled={busy !== null} style={({ pressed }) => [choice.chip, choice.on, busy !== null && s.dim, pressed && choice.pressed]} accessibilityRole="button">
                {busy === p.id ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={[choice.text, choice.textOn]}>Add</Text>}
              </Pressable>
            )}
          </View>
        );
      }) : null}
    </View>
  );
}

// ── Approved feed ─────────────────────────────────────────────────────────────
export function MomentFeedPanel({ momentId, canManage, reloadKey, ownId = null, onRemoved }: { momentId: string; canManage: boolean; reloadKey: number; ownId?: string | null; onRemoved?: () => void }) { // what one added oneself (`ownId`) one can take back without managing it
  const [older, setOlder] = useState<{ items: SharedMomentFeedItem[]; next: string | null }>({ items: [], next: null }), busy = useRef(false);
  const { state, load } = useList<SharedMomentFeedItem>(async () => {
    const res = await loadSharedMomentFeed(momentId);
    setOlder({ items: [], next: res.ok ? res.data.nextCursor : null });
    return res.ok ? { ok: true, data: res.data.items } : res;
  }, [momentId, reloadKey]);
  /** One press at a time: a second one would be told that it failed. */
  const once = async (work: () => Promise<void>) => { if (busy.current) return; busy.current = true; await work(); busy.current = false; };
  const showMore = (cursor: string) => once(async () => {
    const res = await loadSharedMomentFeed(momentId, cursor);
    if (!res.ok) { Alert.alert('Couldn’t load more', errorCopy(res.message, 'Please try again.')); return; }
    setOlder((was) => (was.next === cursor ? { items: [...was.items, ...res.data.items], next: res.data.nextCursor } : was)); // else the list was read again meanwhile
  });
  const remove = (item: SharedMomentFeedItem) => Alert.alert('Remove this contribution?', 'It will no longer appear in this Moment. The original post is not changed.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Remove', style: 'destructive',
      onPress: () => { void once(async () => {
        const ok = await removeSharedMomentContribution(momentId, item.id);
        if (!ok) Alert.alert('Couldn’t remove', 'Please try again.'); else onRemoved?.();
        void load();
      }); },
    },
  ]);
  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.sectionTitle}>Approved contributions</Text>
      {state.kind === 'error' ? (
        <View style={s.pad} testID="moment-feed-error">
          <Text style={s.body}>{state.message}</Text>
          <Pressable onPress={load} accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.dim]}><Text style={s.linkText}>Try again</Text></Pressable>
        </View>
      ) : state.kind === 'loading' ? <Waiting />
        : state.items.length === 0 ? (
          <Text style={s.body} testID="moment-feed-empty">Approved contributions will appear here. Source posts remain private unless they are already safe for you to view.</Text>
        ) : [...state.items, ...older.items].map((item) => (
          <View key={item.id} style={s.card}>
            {item.mediaUrl || item.thumbnailUrl ? <View style={s.picture}><ContentMedia uri={item.mediaUrl} thumbnailUri={item.thumbnailUrl} style={s.image} alt={item.caption ?? 'Contribution photo'} /></View> : null}
            <Text style={s.caption}>{item.caption ?? 'Shared a contribution'}</Text>
            {canManage || (ownId !== null && item.contributorId === ownId) ? (
              <Pressable testID={`moment-contribution-remove-${item.id}`} onPress={() => remove(item)} accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.dim]}>
                <Text style={s.linkText}>Remove from Moment</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
      {state.kind === 'ready' && older.next ? (
        <Pressable testID="moment-feed-more" onPress={() => showMore(older.next!)} accessibilityRole="button" style={({ pressed }) => [s.link, pressed && s.dim]}><Text style={s.linkText}>Show more</Text></Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  section: { gap: 14, marginTop: 18 },
  sectionTitle: { ...voice.section, color: brand.ink },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  caption: { ...voice.card, fontWeight: '700', color: brand.ink },
  meta: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  notice: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, backgroundColor: brand.tint, borderRadius: 18, padding: 14, overflow: 'hidden' },
  pad: { gap: 6 },
  flex: { flexGrow: 1, flexShrink: 1, flexBasis: 100 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // Both answers stand beside the name where there is room, and together under it on a phone.
  who: { flexGrow: 1, flexShrink: 1, flexBasis: 140 },
  request: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  thumb: { width: 72, height: 72, borderRadius: 18 },
  card: { gap: 12, marginBottom: 8 },
  picture: { borderRadius: corner.tile, overflow: 'hidden' },
  image: { width: '100%', height: 280 },
  dim: { opacity: 0.55 },
  add: { flexDirection: 'row', gap: 9 },
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },
});
