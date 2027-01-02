/**
 * memoryCover — the picture that stands for the first item of a memory (or a story) in a list, and whether it is a video.
 *
 * `cover.mediaUrl` and a passport entry's `photoUrl` name the FILE, and that file can be a video. An image view cannot
 * draw one, so a list never hands the address over as it is: it asks here. Pure, so node:test can load it.
 */
import { POST_REFERENCE_MEDIA_TYPE } from '../../constants/postReference.ts';
import { derivedVideoPosterRef, refPlaysAsVideo } from './videoPosterRef.ts';

export interface MemoryCoverStill {
  /** What an image may draw: the photo, or the poster stored beside the video. Null when there is no such picture. */
  uri: string | null;
  /** Mark the card as a video, also when `uri` is null. */
  isVideo: boolean;
}

/**
 * `mediaType` is what the row says: a MIME type, or `image` / `video`; the file name wins where it is clear. A shared
 * post is neither: its reference is no address, and `PostReferenceCover` draws it.
 */
export function memoryCoverStill(ref: string | null | undefined, mediaType?: string | null): MemoryCoverStill {
  if (!ref || mediaType === POST_REFERENCE_MEDIA_TYPE) return { uri: null, isVideo: false };
  const plays = refPlaysAsVideo(ref, { mediaType });
  return { uri: plays ? derivedVideoPosterRef(ref) : ref, isVideo: plays || !!mediaType?.toLowerCase().startsWith('video') };
}
