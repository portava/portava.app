import { PostReferenceCover } from '../../../components/PostReferenceCard.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../../services/postDestinations.ts';
/**
 * ProfileMemoryAlbums — a user's `memories` albums on their profile (HM-F14).
 *
 * `GET /users/:userId/memories` decides what this viewer may see: §23
 * canReadMemory on the "profile" surface (a stranger sees public albums, a
 * mutual follow also sees friends-only ones), the block check, published only
 * for anyone but the owner, and location protection at the owner's chosen
 * precision (enrichMemories). This component adds no filtering of its own and
 * shows only the place fields the server returned.
 *
 * It sits UNDER the Passport's `passport_memories` list on the Memories tab:
 * those are passport entries, these are Memory albums — different tables with
 * different ids — and each opens its own screen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { BookImage } from 'lucide-react-native';
import { CachedImage } from '../../../components/CachedImage.tsx'; import { MemoryCover } from '../../../components/ui/MemoryCover.tsx';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { getUserMemories, type Memory } from '../../../services/memories.ts';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { MemoryCollection } from './MemoryCollection.tsx'; import { placeWithCountry, tr } from '../../../i18n/index.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; memories: Memory[]; nextCursor: string | null; loadingMore: boolean };

export type MemoryAlbumReader = (cursor: string | null, access: MemoryDetailAccess) => ReturnType<typeof getUserMemories>;
type Props = { userId: string; readPage?: MemoryAlbumReader };

export function ProfileMemoryAlbums(props: Props) {
  return <MemoryCollection>{access => <AlbumList key={props.userId} {...props} access={access} />}</MemoryCollection>;
}

function AlbumList({ userId, readPage, access }: Props & { access: MemoryDetailAccess }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const revision = useRef(0);
  const pending = useRef(false);
  const used = useRef(new Set<string>());
  const fetchPage = useCallback((cursor: string | null) =>
    readPage ? readPage(cursor, access) : getUserMemories(userId, cursor, access), [userId, readPage, access]);

  const load = useCallback(async () => {
    if (!access.isCurrent()) return;
    const epoch = ++revision.current;
    used.current.clear();
    pending.current = false;
    setState({ kind: 'loading' });
    const res = await fetchPage(null);
    if (revision.current !== epoch || !access.isCurrent()) return;
    setState(res.ok && new Set(res.memories.map(m => m.id)).size === res.memories.length
      ? { kind: 'ready', memories: res.memories, nextCursor: res.nextCursor, loadingMore: false }
      : { kind: 'error', message: tr('memories.memoriesCouldNotLoadedRightNow') });
  }, [access, fetchPage]);

  useEffect(() => { void load(); return () => { revision.current++; }; }, [load]);

  const more = useCallback(async () => {
    if (state.kind !== 'ready' || !state.nextCursor || pending.current || !access.isCurrent()) return;
    pending.current = true;
    const cursor = state.nextCursor;
    const epoch = revision.current;
    used.current.add(cursor);
    setState({ ...state, loadingMore: true });
    const res = await fetchPage(cursor);
    if (revision.current !== epoch || !access.isCurrent()) return;
    pending.current = false;
    const combined = res.ok ? [...state.memories, ...res.memories] : [];
    if (!res.ok || (res.nextCursor && used.current.has(res.nextCursor))
      || new Set(combined.map(m => m.id)).size !== combined.length) {
      // Access may have been withdrawn. Do not retain an earlier page behind an error.
      setState({ kind: 'error', message: tr('memories.albumsChangedCouldNotVerifiedReload') });
      return;
    }
    setState({ kind: 'ready', memories: combined, nextCursor: res.nextCursor, loadingMore: false });
  }, [state, access, fetchPage]);

  return (
    <View style={s.wrap} testID="profile-memory-albums">
      <Text style={s.head}>{tr('memories.memoryAlbums')}</Text>
      {state.kind === 'loading' ? (
        <ActivityIndicator color={color.signal} style={s.pad} />
      ) : state.kind === 'error' ? (
        <View style={s.pad} testID="profile-memories-error" accessibilityRole="alert">
          <Text style={s.body}>{state.message}</Text>
          <Pressable onPress={load} style={s.retry} accessibilityRole="button" testID="profile-memories-retry">
            <Text style={s.retryText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : state.memories.length === 0 ? (
        <Text style={[s.body, s.pad]} testID="profile-memories-empty">{tr('memories.noMemoryAlbumsShow')}</Text>
      ) : (
        <View style={s.grid}>
          {state.memories.map((m) => {
            const place = placeWithCountry(m.locationCity, m.locationCountry);
            const cover = m.cover?.mediaUrl ?? m.items?.[0]?.mediaUrl ?? null; const coverType = m.cover?.mediaType ?? m.items?.[0]?.mediaType;
            return (
              <Pressable key={m.id} style={s.card} onPress={() => access.isCurrent() && router.push(`/memory/${m.id}` as never)} accessibilityRole="button" testID={`profile-memory-${m.id}`}>
                {coverType === POST_REFERENCE_MEDIA_TYPE ? <View style={s.cover}><PostReferenceCover uri={cover} /></View> : cover ? <MemoryCover uri={cover} mediaType={coverType} style={s.cover}><CachedImage source={{ uri: cover }} style={s.cover} /></MemoryCover> : (
                  <View style={[s.cover, s.coverEmpty]}><BookImage size={22} color={color.mute} /></View>
                )}
                <Text style={s.title} numberOfLines={1}>{m.title || tr('memories.untitledMemory')}</Text>
                {place ? <Text style={s.caption} numberOfLines={1}>{place}</Text> : null}
              </Pressable>
            );
          })}
          {state.nextCursor ? (
            <Pressable
              accessibilityLabel={tr('common.showMore')}
              accessibilityState={{ busy: Boolean(state.loadingMore) }}
              onPress={more} disabled={state.loadingMore} style={s.more} accessibilityRole="button" testID="profile-memories-more">
              {state.loadingMore ? <ActivityIndicator size="small" color={color.signal} /> : <Text style={s.retryText}>{tr('common.showMore')}</Text>}
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginTop: space.lg, gap: space.sm },
  head: { ...(t.small as object), color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  pad: { paddingVertical: space.md },
  body: { ...(t.body as object), color: color.mute },
  caption: { ...(t.small as object), color: color.mute },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { width: '48%', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, overflow: 'hidden', paddingBottom: space.sm },
  cover: { width: '100%', height: 110 },
  coverEmpty: { backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  title: { ...(t.bodyStrong as object), color: color.ink, paddingHorizontal: space.sm, paddingTop: space.xs },
  more: { width: '100%', alignItems: 'center', paddingVertical: space.md },
  retry: { alignSelf: 'flex-start', paddingVertical: space.sm },
  retryText: { ...(t.bodyStrong as object), color: color.deep },
});
