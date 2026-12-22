import { useCallback } from 'react';
import { avatarImageUri } from '../../../lib/avatarImageUri.ts';

/** The page and faces change together. Never reuse a photo across conversations. */
export function useReaderAvatars(faces: ReadonlyMap<string, string>): (userId: string) => string | null {
  return useCallback((userId: string) => {
    const readerFace = (id: string) => faces.get(id) ?? null;
    return avatarImageUri(readerFace(userId));
  }, [faces]);
}
