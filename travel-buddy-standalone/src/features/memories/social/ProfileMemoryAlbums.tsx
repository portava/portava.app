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
import { brand } from '../../../theme/brand.ts';
import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx';
import { AlbumCard } from '../album.tsx';
import { album } from '../albumLook.ts';
import { getUserMemories, type Memory } from '../../../services/memories.ts';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { MemoryCollection } from './MemoryCollection.tsx';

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
      : { kind: 'error', message: 'Memories could not be loaded right now.' });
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
      setState({ kind: 'error', message: 'Albums changed or could not be verified. Reload to continue.' });
      return;
    }
    setState({ kind: 'ready', memories: combined, nextCursor: res.nextCursor, loadingMore: false });
  }, [state, access, fetchPage]);

  return (
    <View style={s.wrap} testID="profile-memory-albums">
      <Text accessibilityRole="header" style={[album.title, s.title]}>Memory albums</Text>
      {state.kind === 'loading' ? (
        <View style={s.grid} accessible accessibilityRole="progressbar" accessibilityLabel="Loading memory albums" accessibilityState={{ busy: true }}>
          {[0, 1].map((i) => <View key={i} style={s.cell}><ShimmerBox height={CARD} borderRadius={24} /></View>)}
        </View>
      ) : state.kind === 'error' ? (
        <View style={album.panel} testID="profile-memories-error" accessibilityRole="alert">
          <Text style={album.text}>{state.message}</Text>
          <Pressable onPress={load} style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]} accessibilityRole="button" testID="profile-memories-retry">
            <Text style={[album.buttonText, album.onInk]}>Try again</Text>
          </Pressable>
        </View>
      ) : state.memories.length === 0 ? (
        <Text style={album.quiet} testID="profile-memories-empty">No memory albums to show.</Text>
      ) : (
        <View style={s.grid}>
          {state.memories.map((m, i) => {
            const place = [m.locationCity, m.locationCountry].filter(Boolean).join(', ');
            const cover = m.cover?.mediaUrl ?? m.items?.[0]?.mediaUrl ?? null; const coverType = m.cover?.mediaType ?? m.items?.[0]?.mediaType;
            // The first of an odd number lies across the page, so that no album stands beside a gap.
            const wide = i === 0 && state.memories.length % 2 === 1;
            return (
              <View key={m.id} style={wide ? s.wide : s.cell}>
                <AlbumCard title={m.title || 'Untitled memory'} lines={[place]} cover={{ mediaUrl: cover, mediaType: coverType }} height={wide ? 240 : CARD} small={!wide}
                  onPress={() => { if (access.isCurrent()) router.push(`/memory/${m.id}` as never); }} testID={`profile-memory-${m.id}`} />
              </View>
            );
          })}
          {state.nextCursor ? (
            <Pressable
              accessibilityLabel="Show more"
              accessibilityState={{ busy: Boolean(state.loadingMore) }}
              onPress={more} disabled={state.loadingMore} style={({ pressed }) => [album.button, album.soft, s.more, pressed && album.pressed]} accessibilityRole="button" testID="profile-memories-more">
              {state.loadingMore ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={album.buttonText}>Show more</Text>}
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const CARD = 208;
const s = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginTop: 30, gap: 14 },
  title: { marginHorizontal: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5, rowGap: 10 },
  cell: { width: '50%', paddingHorizontal: 5 },
  wide: { width: '100%', paddingHorizontal: 5 },
  more: { flexGrow: 1, marginHorizontal: 5 },
});
