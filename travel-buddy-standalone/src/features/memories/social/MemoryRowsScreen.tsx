/**
 * MemoryRowsScreen — one list shell for the owner's browse projections and the
 * saved shelf (HM-F11, HM-F13).
 *
 * Three honest states, never merged:
 *   loading — the shapes of the rows;
 *   error   — the server's own sentence and a retry (a projection the server
 *             could not build is refused with `degraded_unavailable`, and that
 *             is NOT "you have no memories" — DV-83);
 *   empty   — only when the read succeeded with zero rows.
 * A truncated projection says so rather than implying the list is complete.
 */
import { MemoryCollection } from './MemoryCollection.tsx';
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { BookImage, CloudOff } from 'lucide-react-native';
import { brand, voice } from '../../../theme/brand.ts';
import { BOOK_PAD, BookWaiting } from '../../passport/book.tsx';
import type { SceneName } from '../../../lib/visuals/cityPhotos.ts';
import { AlbumEmpty, AlbumList, AlbumRow } from '../album.tsx';
import { album } from '../albumLook.ts';

export interface MemoryRowView {
  memoryId: string;
  title: string;
  subtitle: string | null;
  meta: string | null;
  /** When it happened. The list then runs through the days, under its years. */
  date?: string | null;
  /** Its photo, where the server sends one with the row. */
  cover?: { mediaUrl: string; mediaType: string } | null;
}

export type MemoryRowsLoad = (access: MemoryDetailAccess) => Promise<
  { ok: true; rows: MemoryRowView[]; truncated?: boolean } | { ok: false; message: string }
>;

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; rows: MemoryRowView[]; truncated: boolean };

export function formatMemoryDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function placeLine(city: string | null | undefined, country: string | null | undefined): string | null {
  const s = [city, country].filter(Boolean).join(', ');
  return s || null;
}

type Props = {
  title: string;
  /** The statement on the cover. It names nobody and no place: those wait in `title` until the rows may be shown. */
  statement: readonly [lead: string, accent: string];
  intro?: string | null; /** Rendered above the list in every state (the §7 candidate inbox on the timeline). */ header?: (access: MemoryDetailAccess) => React.ReactNode;
  load: MemoryRowsLoad;
  emptyTitle: string;
  emptyBody: string;
  /** The photo of the page while it has no rows. */
  emptyScene?: SceneName;
  testID?: string;
};

export function MemoryRowsScreen(props: Props) {
  return <MemoryCollection page>{access => <Rows {...props} access={access} />}</MemoryCollection>;
}

const dayOf = (row: MemoryRowView | undefined): Date | null => {
  const day = row?.date ? new Date(row.date) : null;
  return day && !Number.isNaN(day.getTime()) ? day : null;
};

function Rows({ title, statement, intro, load, emptyTitle, emptyBody, emptyScene, testID, header, access }: Props & { access: MemoryDetailAccess }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const pending = useRef(false);
  const run = useCallback(async () => {
    if (pending.current || !access.isCurrent()) return;
    pending.current = true;
    setState({ kind: 'loading' });
    try {
      const res = await load(access);
      if (!access.isCurrent()) return;
      if (res.ok && new Set(res.rows.map(row => row.memoryId)).size !== res.rows.length) {
        throw new Error('Repeated Memory');
      }
      setState(res.ok ? { kind: 'ready', rows: res.rows, truncated: res.truncated === true } : { kind: 'error', message: res.message });
    } catch {
      if (access.isCurrent()) setState({ kind: 'error', message: 'Could not verify this list. Try again.' });
    } finally {
      pending.current = false;
    }
  }, [load, access]);

  useEffect(() => { void run(); }, [run]);

  const rows = state.kind === 'ready' ? state.rows : [];
  return (
    <AlbumList
      testID={testID}
      name={state.kind === 'ready' ? title : 'Memories'}
      lead={statement[0]} accent={statement[1]} note={intro}
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      above={header?.(access) ?? null}
      rows={rows}
      keyOf={(r) => r.memoryId}
      renderRow={(item, index) => {
        const day = dayOf(item);
        const year = day && day.getFullYear() !== dayOf(rows[index - 1])?.getFullYear() ? day.getFullYear() : null;
        return (
          <>
            {year ? <Text accessibilityRole="header" style={[s.year, index > 0 && s.nextYear]}>{year}</Text> : null}
            <AlbumRow
              title={item.title} sub={item.subtitle} meta={item.meta} date={day} cover={item.cover}
              onPress={() => { if (access.isCurrent()) router.push(`/memory/${item.memoryId}` as never); }}
              testID={`memory-row-${item.memoryId}`}
            />
          </>
        );
      }}
      instead={
        state.kind === 'loading' ? <BookWaiting label="Loading your memories" rows={4} tall={0} />
          : state.kind === 'error' ? <AlbumEmpty icon={CloudOff} title="Could not load this" body={state.message} failed testID="memory-rows-error" action={{ label: 'Try again', onPress: () => { void run(); }, testID: 'memory-rows-retry' }} />
            : rows.length === 0 ? <AlbumEmpty icon={BookImage} title={emptyTitle} body={emptyBody} scene={emptyScene} testID="memory-rows-empty" /> : null
      }
      below={state.kind === 'ready' && state.truncated ? <Text style={[album.quiet, s.part]}>Showing the most recent part of this list.</Text> : null}
    />
  );
}

const s = StyleSheet.create({
  year: { ...voice.code, color: brand.ink, paddingHorizontal: BOOK_PAD, marginTop: 14, marginBottom: 4, fontVariant: ['tabular-nums'] },
  nextYear: { marginTop: 26 },
  part: { paddingHorizontal: BOOK_PAD, paddingTop: 16 },
});
