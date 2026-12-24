import { matchesSealedUpload, type CameraRecording } from '../../features/capture-stamps/recordingStamp.ts';
import { isNative } from '../../lib/secureStore.ts';
import { newClientEventId } from '../discoveryDwell.ts';
import type { MessagingOwnerRequest } from '../observedOwnerSnapshot.ts';
import { storyUploadRef, type CreateStoryInput } from '../stories.ts';
import { identifier, publicationCheckpoint } from './publicationCheckpoint.ts';
import { storyCheckStore } from './storyCheckStore.ts'; import { tr } from '../../i18n/index.ts';

export type StoryCheck = {
  /** Also the operation ID the server uses to publish this share at most once. */
  id: string;
  input: CreateStoryInput;
  wantsStamp: boolean;
  seal?: string;
} & ({ stage: 'publication' } | { stage: 'stamp'; storyId: string });

export function prepareStoryCheck(input: CreateStoryInput, recording: CameraRecording | null): StoryCheck {
  const item: StoryCheck = { id: newClientEventId(), input, stage: 'publication', wantsStamp: !!recording };
  if (isNative() && recording && matchesSealedUpload(recording.session.owner, input.mediaUrl, recording.session.captureToken)) {
    item.seal = recording.session.captureToken;
  }
  return item;
}

export function storyForeground(owner: MessagingOwnerRequest, trip: string | null) {
  if (!identifier(owner.ownerId) || !identifier(owner.sessionId) || (trip !== null && !identifier(trip))) return null;
  const key = ['story', 'v1', owner.ownerId, owner.sessionId, trip ?? ''].join('.');
  const validate = (item: StoryCheck) => {
    const input = item.input;
    if (!input || !storyUploadRef(input, owner) || typeof input.mediaType !== 'string' ||
        !/^(image|video)\//.test(input.mediaType) || (input.caption !== null && typeof input.caption !== 'string') ||
        !['public', 'friends_only', 'close_friends', 'trip_crew', 'circle_only'].includes(input.visibility ?? '') ||
        input.closeFriendsOnly !== (input.visibility === 'close_friends') || typeof input.hideViewerList !== 'boolean' ||
        (input.visibility === 'trip_crew' ? (!identifier(input.tripId) || (trip && trip !== input.tripId)) : input.tripId !== null) ||
        typeof item.wantsStamp !== 'boolean' || (item.wantsStamp && !input.mediaType.startsWith('video/')) ||
        (item.stage !== 'publication' && (item.stage !== 'stamp' || !item.wantsStamp || !identifier(item.storyId))) ||
        (item.seal !== undefined && (!item.wantsStamp || !isNative() || typeof item.seal !== 'string' ||
          !matchesSealedUpload(owner, input.mediaUrl, item.seal)))) {
      throw new Error(tr('stories.couldNotVerifySavedStoryProgress'));
    }
  };
  // The web preview has no encrypted store. Its check stays in the tab, for this login only.
  return isNative() ? storyCheckStore<StoryCheck>(owner, trip ?? '', key, validate)
    : publicationCheckpoint<StoryCheck>(owner, key, 'publication', validate);
}
