import React, { useCallback } from 'react';
import { useSession } from '../../../context/SessionContext.tsx';
import { detailSession } from '../../../services/memoryOwnerRequest.ts';
import { listPostDestinationMemories } from '../../../services/postDestinations.ts';
import { ProfileMemoryAlbums, type MemoryAlbumReader } from './ProfileMemoryAlbums.tsx';

/** Reads canonical albums directly whenever the Passport tab becomes visible. */
export function OwnMemoryAlbums() {
  const { userId } = useSession();
  return userId ? <OwnerAlbums key={userId} ownerId={userId} /> : null;
}
function OwnerAlbums({ ownerId }: { ownerId: string }) {
  // ProfileMemoryAlbums now owns the same focus and return checks for both readers.
  const readPage = useCallback<MemoryAlbumReader>(async (cursor, access) => {
    if (!access.isCurrent() || access.viewerId !== ownerId) return { ok: false, message: 'Reopen Memories.' };
    try {
      const result = await listPostDestinationMemories(detailSession(access), cursor, access.signal);
      if (!access.isCurrent()) return { ok: false, message: 'Your signed-in session changed.' };
      return result.ok ? { ok: true, memories: result.data.memories, nextCursor: result.data.nextCursor } : result;
    } catch {
      return { ok: false, message: 'Sign in again to view your Memories.' };
    }
  }, [ownerId]);
  return <ProfileMemoryAlbums userId={ownerId} readPage={readPage} />;
}
