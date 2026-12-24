/**
 * Saved memories — /memory/saved (HM-F13).
 *
 * `GET /me/saved-memories`: the shelf `POST /memories/:id/save` fills. The
 * server re-judges every row at read time (§23 canReadMemory + block), so a
 * Memory whose owner narrowed its audience, or who blocked the viewer, drops
 * out rather than lingering here.
 */
import React, { useCallback } from 'react';
import { MemoryRowsScreen, formatMemoryDate, placeLine, type MemoryRowsLoad } from '../../src/features/memories/social/MemoryRowsScreen.tsx';
import { getSavedMemories } from '../../src/services/memorySocial.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { isolate, tr } from '../../src/i18n/index.ts';

export default function SavedMemoriesRoute() {
  const load = useCallback<MemoryRowsLoad>(async access => {
    const res = await getSavedMemories(access);
    if (!res.ok) return { ok: false, message: errorCopy(res.message, tr('memories.yourSavedMemoriesCouldNotLoaded')) };
    return {
      ok: true,
      truncated: res.truncated,
      rows: res.memories.map((m) => ({
        memoryId: m.id,
        title: m.title || tr('memories.untitledMemory'),
        subtitle: placeLine(m.locationCity, m.locationCountry),
        meta: [m.owner ? isolate(m.owner.name || (m.owner.handle ? `@${m.owner.handle}` : '')) : null, formatMemoryDate(m.startsAt ?? m.createdAt)].filter(Boolean).join(' · ') || null,
      })),
    };
  }, []);
  return (
    <MemoryRowsScreen
      testID="memory-saved-screen"
      title={tr('memories.savedMemories')}
      load={load}
      emptyTitle={tr('memories.nothingSavedYet')}
      emptyBody={tr('memories.tapSaveMemoryKeepHere')}
    />
  );
}
