import React, { useCallback } from 'react';
import { useSession } from '../../../context/SessionContext.tsx';
import { detailSession } from '../../../services/memoryOwnerRequest.ts';
import { listPostDestinationMemories } from '../../../services/postDestinations.ts';
import { ProfileMemoryAlbums, type MemoryAlbumReader } from './ProfileMemoryAlbums.tsx'; import { tr } from '../../../i18n/index.ts';

/** Reads canonical albums directly whenever the Passport tab becomes visible. */
export function OwnMemoryAlbums() {
  const { userId } = useSession();
  return userId ? <OwnerAlbums key={userId} ownerId={userId} /> : null;
}
function OwnerAlbums({ ownerId }: { ownerId: string }) {
  // ProfileMemoryAlbums now owns the same focus and return checks for both readers.
  const readPage = useCallback<MemoryAlbumReader>(async (cursor, access) => {
    if (!access.isCurrent() || access.viewerId !== ownerId) return { ok: false, message: tr('memories.reopenMemories') };
    try {
      const result = await listPostDestinationMemories(detailSession(access), cursor, access.signal);
      if (!access.isCurrent()) return { ok: false, message: tr('memories.yourSignedSessionChanged') };
      return result.ok ? { ok: true, memories: result.data.memories, nextCursor: result.data.nextCursor } : result;
    } catch {
      return { ok: false, message: tr('memories.signAgainViewMemories') };
    }
  }, [ownerId]);
  return <ProfileMemoryAlbums userId={ownerId} readPage={readPage} />;
}
