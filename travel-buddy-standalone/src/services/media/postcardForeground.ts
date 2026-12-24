// Foreground single-PUT checkpoints. The optional background runner must never
// pick these up. Only an explicit action in the original login resumes them.
import { identifier, publicationCheckpoint } from './publicationCheckpoint.ts';
import { captureObservedOwnerSnapshot } from '../observedOwnerSnapshot.ts';
import type { CreatePostcardParams, CompleteUploadParams } from '../postcards.ts'; import { tr } from '../../i18n/index.ts';

export interface PreparedPostcardMedia {
  uri: string;
  mimeType: string;
  fileName: string;
  fileSizeBytes: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  isVideo: boolean;
}

export type ForegroundPostcard =
  | { stage: 'create'; id: string; draft: CreatePostcardParams; media: PreparedPostcardMedia; overlay?: CompleteUploadParams['stampOverlay'] }
  | { stage: 'confirm'; id: string; args: [string, string, CompleteUploadParams] };

const failure = () => new Error(tr('memories.couldNotVerifySavedPostcardProgress'));

export function foregroundPostcard(tripId: string | null, layoverId: string | null) {
  const owner = captureObservedOwnerSnapshot();
  if (!owner) return null;
  const parts = [owner.ownerId, owner.sessionId, tripId ?? '', layoverId ?? ''];
  if (parts.some(v => v !== '' && !identifier(v))) return null;
  const key = 'postcard.v1.' + parts.join('.');
  return publicationCheckpoint<ForegroundPostcard>(owner, key, 'create', item => {
    if (item.stage === 'confirm') {
      if (!Array.isArray(item.args) || item.args.length !== 3 || !identifier(item.args[0]) ||
          !identifier(item.args[1]) || typeof item.args[2]?.mimeType !== 'string' ||
          !(item.args[2].fileSizeBytes > 0)) throw failure();
    } else if (item.stage !== 'create' || !item.draft ||
        (item.draft.tripId ?? null) !== tripId || (item.draft.layoverSessionId ?? null) !== layoverId ||
        !['public','private','trip_only'].includes(item.draft.visibility ?? '') ||
        (item.draft.visibility === 'trip_only' && !tripId) ||
        typeof item.media?.uri !== 'string' || !item.media.uri ||
        typeof item.media.mimeType !== 'string' || typeof item.media.isVideo !== 'boolean' ||
        !Number.isFinite(item.media.fileSizeBytes)) throw failure();
  });
}
