/**
 * memoryCover — which picture stands for the first item of a memory, and whether it is a video.
 *
 * Run: node --import tsx/esm --test src/lib/media/__tests__/memoryCover.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { memoryCoverStill } from '../memoryCover.ts';
import { POST_REFERENCE_MEDIA_TYPE } from '../../../constants/postReference.ts';

describe('memoryCoverStill', () => {
  it('a photo is its own picture', () => {
    for (const type of ['image/jpeg', 'image', null, undefined]) {
      assert.deepEqual(memoryCoverStill('post-media/u/a.jpg', type), { uri: 'post-media/u/a.jpg', isVideo: false });
    }
  });
  it('a video is its poster, whatever the row calls it', () => {
    for (const type of ['video/quicktime', 'video/mp4', 'video', 'VIDEO/MP4', 'image/jpeg', null, undefined]) {
      assert.deepEqual(memoryCoverStill('post-media/u/a.mov', type), { uri: 'post-media/u/a.mov.poster.jpg', isVideo: true });
    }
  });
  it('a signed video address loses its token: it belongs to the video, not to the poster', () => {
    assert.deepEqual(memoryCoverStill('https://x/sign/post-media/u/a.mp4?token=t', 'video/mp4'), { uri: 'https://x/sign/post-media/u/a.mp4.poster.jpg', isVideo: true });
  });
  it('a video whose address names no file type has no known poster, and is still a video', () => {
    assert.deepEqual(memoryCoverStill('https://cdn.test/v/42', 'video/mp4'), { uri: null, isVideo: true });
  });
  it('a video entry that already holds a still draws that still', () => {
    assert.deepEqual(memoryCoverStill('post-media/u/a.jpg', 'video'), { uri: 'post-media/u/a.jpg', isVideo: true });
  });
  it('a shared post and an empty cover have no picture of their own', () => {
    assert.deepEqual(memoryCoverStill('portava-post-reference:11111111-1111-4111-8111-111111111111', POST_REFERENCE_MEDIA_TYPE), { uri: null, isVideo: false });
    for (const ref of [null, undefined, '']) assert.deepEqual(memoryCoverStill(ref, 'image/jpeg'), { uri: null, isVideo: false });
  });
});
