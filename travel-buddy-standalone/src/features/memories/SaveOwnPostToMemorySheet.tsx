/**
 * SaveOwnPostToMemorySheet — "Save to a Memory" from the viewer's OWN post
 * (census-media MD385, lead ruling D-26j). The entry is the post detail's
 * overflow sheet, shown only on the viewer's own post with media and only while
 * `memory_from_own_media_enabled` is on (seeded FALSE: nothing shows).
 *
 * The person picks one of their own Memories, or makes a new private one from
 * the post. Every media item of the post is copied server-side by INDEX — the
 * client never sends a URL — through `POST /memories/:id/items/from-post`,
 * which refuses anyone else's post.
 *
 * HONEST STATES
 *   - the Memories list could not be read → said so, with Try again; the
 *     "new Memory" path still works;
 *   - the switch is off on the server, the post is gone or not theirs, the
 *     Memory is not theirs → the refusal, in words, and no Try again;
 *   - unavailable / offline / failed → "nothing was saved" with Try again;
 *   - a copy that stopped part-way → "2 of 3 saved", never "saved";
 *   - saved → where it went.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal } from '../../components/ui/Modal.tsx';
import { BookHeart, Plus } from 'lucide-react-native';
import { SHEET_PAD, SheetButton, SheetEnd, SheetHandle, SheetHeader, SheetRow, SheetSkeleton, sheetLook } from '../../components/ui/SheetParts.tsx';
import { brand } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { createMemory, getUserMemories, type Memory } from '../../services/memories.ts';
import {
  describeSavePostReport, isRetryable, saveOwnPostToMemory, MEMORY_FROM_OWN_MEDIA_FLAG, MAX_POST_MEDIA,
  type SavePostReport,
} from '../../services/memoryFromPost.ts';

export { MEMORY_FROM_OWN_MEDIA_FLAG };

/** The fields of a post this action needs. */
export interface OwnPostForMemory {
  id: string;
  authorId?: string | null;
  author?: { id?: string | null } | null;
  mediaUrls?: string[] | null;
  content?: string | null;
}

/** True when the post is the viewer's own and carries media. The SERVER is the guard; this only decides what to offer. */
export function canOfferSaveToMemory(post: OwnPostForMemory | null | undefined, viewerId: string | null | undefined): boolean {
  if (!post || !viewerId) return false;
  const author = post.author?.id ?? post.authorId ?? null;
  return author === viewerId && Array.isArray(post.mediaUrls) && post.mediaUrls.length > 0;
}

/** A short title for a new Memory made from a post: its first line, or nothing. */
export function titleFromPost(content: string | null | undefined): string | null {
  const first = (content ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  if (!first) return null;
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}

type ListState = { s: 'loading' } | { s: 'error' } | { s: 'ok'; memories: Memory[] };
type SaveState =
  | { s: 'idle' }
  | { s: 'saving'; target: string }
  | { s: 'done'; report: SavePostReport; title: string | null; retry: (() => void) | null };

export function SaveOwnPostToMemorySheet({
  visible, post, viewerId, onClose,
}: { visible: boolean; post: OwnPostForMemory; viewerId: string; onClose: () => void }) {
  const [list, setList] = useState<ListState>({ s: 'loading' });
  const [save, setSave] = useState<SaveState>({ s: 'idle' });
  const inFlight = useRef(false);
  const mediaCount = Math.min(MAX_POST_MEDIA, post.mediaUrls?.length ?? 0);

  const load = useCallback(async () => {
    setList({ s: 'loading' });
    const r = await getUserMemories(viewerId);
    if (!r.ok) { setList({ s: 'error' }); return; }
    setList({ s: 'ok', memories: r.memories.filter((m) => m.ownerId === viewerId) });
  }, [viewerId]);

  useEffect(() => {
    if (!visible) return;
    setSave({ s: 'idle' });
    void load();
  }, [visible, load]);

  const copyInto = useCallback(async (memoryId: string, title: string | null) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSave({ s: 'saving', target: memoryId });
    try {
      const report = await saveOwnPostToMemory({ memoryId, postId: post.id, mediaCount });
      const retry = report.refusal && isRetryable(report.refusal) ? () => { void copyInto(memoryId, title); } : null;
      setSave({ s: 'done', report, title, retry });
    } finally {
      inFlight.current = false;
    }
  }, [post.id, mediaCount]);

  const makeNew = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSave({ s: 'saving', target: 'new' });
    const title = titleFromPost(post.content);
    let created: Awaited<ReturnType<typeof createMemory>>;
    try {
      created = await createMemory({ title, visibility: 'only_me' });
    } finally {
      inFlight.current = false;
    }
    if (!created.ok) {
      const kind = created.kind === 'network_unreachable' ? 'network' : created.kind === 'degraded_unavailable' ? 'unavailable' : 'failed';
      setSave({ s: 'done', report: { saved: 0, alreadyThere: 0, total: mediaCount, refusal: kind }, title, retry: () => { void makeNew(); } });
      return;
    }
    await copyInto(created.memory.id, created.memory.title ?? title);
  }, [post.content, mediaCount, copyInto]);

  const busy = save.s === 'saving';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={busy ? undefined : onClose} />
        <View style={[sheetLook.page, s.sheet]} testID="save-to-memory-sheet">
          <SheetHandle />
          <SheetHeader
            title="Save to a Memory" onClose={onClose} closeDisabled={busy}
            subtitle={`${mediaCount === 1 ? 'This post’s photo' : `This post’s ${mediaCount} photos and videos`} will be copied into the Memory you pick. The post stays as it is.`}
          />

          {save.s === 'done' ? (
            <View style={s.result} testID="save-to-memory-result">
              <Text style={s.resultText} testID="save-to-memory-message">{describeSavePostReport(save.report, save.title)}</Text>
              <View style={s.resultActions}>
                {save.retry && <SheetButton label="Try again" accessibilityState={{}} onPress={save.retry} testID="save-to-memory-retry" />}
                <SheetButton tone="ink" label="Done" accessibilityState={{}} onPress={onClose} testID="save-to-memory-done" />
              </View>
            </View>
          ) : (
            <ScrollView style={s.body} showsVerticalScrollIndicator={false}>
              <SheetRow icon={Plus} label="New private Memory from this post" onPress={makeNew} disabled={busy} busy={busy && save.target === 'new'} testID="save-to-memory-new" accessibilityLabel="New private Memory from this post" accessibilityState={{ busy: busy && save.target === 'new' }} />
              {list.s === 'loading' && <View testID="save-to-memory-loading"><SheetSkeleton rows={3} face={28} round={false} label="Loading your Memories" /></View>}
              {list.s === 'error' && (
                <View style={s.inline} testID="save-to-memory-list-error">
                  <Text style={s.mute}>Couldn’t load your Memories.</Text>
                  <SheetButton small tone="ink" label="Try again" accessibilityState={{}} onPress={load} testID="save-to-memory-list-retry" />
                </View>
              )}
              {list.s === 'ok' && list.memories.length === 0 && <Text style={[s.mute, s.none]}>You have no Memories yet.</Text>}
              {list.s === 'ok' && list.memories.map((m) => (
                <SheetRow key={m.id} icon={BookHeart} label={m.title || 'Untitled Memory'} labelLines={1} onPress={() => copyInto(m.id, m.title)} disabled={busy} busy={busy && save.target === m.id} testID={`save-to-memory-pick-${m.id}`} accessibilityLabel={m.title || 'Untitled Memory'} accessibilityState={{ busy: busy && save.target === m.id }} />
              ))}
            </ScrollView>
          )}
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '85%' },
  body: { flexGrow: 0, flexShrink: 1 },
  inline: { gap: space.md, paddingHorizontal: SHEET_PAD, paddingVertical: space.md },
  mute: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  none: { paddingHorizontal: SHEET_PAD, paddingVertical: space.md },
  result: { gap: space.lg, paddingHorizontal: SHEET_PAD },
  resultText: { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.35, color: brand.ink },
  resultActions: { gap: 10 },
});
