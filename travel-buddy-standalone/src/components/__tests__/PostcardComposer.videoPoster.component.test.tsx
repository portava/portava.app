import { replyToPublish } from './composerDraftTestRuntime.ts';
/**
 * PostcardComposer — §37 "Thumbnail generation" on the production upload path.
 *
 * Before this, no video postcard had a thumbnail: the composer never sent
 * `thumbnailPath` to /complete (PostcardsTab.tsx says so in its own comment),
 * and the server has no decoder to make one. The composer now extracts a frame
 * on the device and uploads it for the reserved slot BEFORE completing, and
 * hands /complete the path the server derived.
 *
 * Drives the real composer through pick → Post with the transport flag at its
 * shipped default (off), i.e. the path production takes today.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';
import type * as ImagePickerNS from 'expo-image-picker';

let resolvePick: ((assets: ImagePickerNS.ImagePickerAsset[] | null) => void) | null = null;
const mockPickMedia = jest.fn(() =>
  new Promise<ImagePickerNS.ImagePickerAsset[] | null>((resolve) => {
    resolvePick = resolve;
  }),
);

// NOTE: intentionally exhaustive — useMediaPicker is the only export used.
jest.mock('../../hooks/useMediaPicker', () => ({
  useMediaPicker: () => ({ pickMedia: mockPickMedia }),
}));

// NOTE: intentionally exhaustive — useSafeAreaInsets is the only export used.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — a pass-through scroll wrapper.
jest.mock('../ui/KeyboardSafeView', () => ({
  KeyboardSafeView: ({ children }: any) => children,
}));

const mockCompleteUpload = jest.fn(async (..._args: unknown[]) => ({ ok: true, data: { ok: true, mediaCount: 1, hasVideo: true } }));
const mockDiscard = jest.fn(async (..._args: unknown[]) => undefined);
// NOTE: intentionally exhaustive — every postcards export the composer calls
// is stubbed so the upload path runs with no network.
jest.mock('../../services/postcards.ts', () => ({
  validatePostcardMedia: jest.fn(() => ({ ok: true })),
  createPostcard: jest.fn(async () => ({ ok: true, data: { id: 'post-1' } })),
  discardPostcardShell: (...args: unknown[]) => mockDiscard(...args),
  getUploadUrl: jest.fn(async () => ({ ok: true, data: { mediaId: 'media-1', uploadUrl: 'https://storage.test/u', path: 'u/post-1/media-1.mp4' } })),
  uploadToSignedUrl: jest.fn(async () => ({ ok: true })),
  completeUpload: (...args: unknown[]) => mockCompleteUpload(...args),
}));

const mockUploadVideoPoster = jest.fn(async (..._args: unknown[]) => 'u/post-1/media-1.mp4.poster.jpg');
// NOTE: intentionally exhaustive — the two uploadHttp exports the composer uses.
jest.mock('../../services/media/uploadHttp.ts', () => ({
  uploadVideoPoster: (...args: unknown[]) => mockUploadVideoPoster(...args),
  readFileBlob: async () => ({ size: 3_300_000 }),
}));

type Prepared = { ok: true; resized: boolean; asset: Record<string, unknown> } | { ok: false; message: string };
const mockPrepare = jest.fn(async (a: Record<string, unknown>): Promise<Prepared> => ({ ok: true, resized: false, asset: a }));
jest.mock('../../services/media/mediaProcessing.ts', () => ({
  ...jest.requireActual('../../services/media/mediaProcessing.ts'),
  prepareImageForUpload: (a: Record<string, unknown>) => mockPrepare(a),
}));

// NOTE: intentionally exhaustive — validateMedia gates video duration at pick time.
jest.mock('../../services/media.ts', () => ({
  validateMedia: jest.fn(() => ({ ok: true })),
}));

// NOTE: intentionally exhaustive — the place picker is a full modal.
jest.mock('../selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: () => null,
}));

// NOTE: intentionally exhaustive — the stamp sheet queries stamps.
jest.mock('../StampPickerSheet', () => ({
  StampPickerSheet: () => null,
}));

// NOTE: intentionally exhaustive — SVG overlay never shown for a video.
jest.mock('../StampOverlayBadge', () => ({
  StampOverlayBadge: () => null,
}));

// NOTE: intentionally exhaustive — layout math and constants only.
jest.mock('../../lib/stampOverlay.ts', () => ({
  clamp: jest.fn((v: number, min: number, max: number) => Math.min(Math.max(v, min), max)),
  clampOverlayPosition: jest.fn((x: number, y: number) => ({ x, y })),
  completePayloadFromDraft: jest.fn(() => ({})),
  draftFromOption: jest.fn((opt: any) => ({ ...opt, x: 0.5, y: 0.5, scale: 1, style: 'default' })),
  draftToRenderData: jest.fn(() => ({ label: '', x: 0.5, y: 0.5, scale: 1, style: 'default' })),
  overlayLayout: jest.fn(() => ({ left: 0, top: 0, size: 40 })),
  STAMP_OVERLAY_CORNERS: [],
  STAMP_OVERLAY_MAX_SCALE: 2,
  STAMP_OVERLAY_MIN_SCALE: 0.5,
  STAMP_OVERLAY_SCALE_STEP: 0.1,
  STAMP_OVERLAY_STYLES: [],
}));

// NOTE: intentionally exhaustive — no location is exercised here.
jest.mock('../../lib/location/locationPayload.ts', () => ({
  placeToLocationFields: jest.fn(() => ({})),
}));

import { PostcardComposer } from '../PostcardComposer.tsx';
import { getPostcardUploadQueue } from '../../services/media/postcardUploadQueue.ts';
import { createPostcard } from '../../services/postcards.ts';
import { emitObservedAuthEvent, observedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

function asset(kind: 'video' | 'image', size: { width: number; height: number } = { width: 1080, height: 1920 }): ImagePickerNS.ImagePickerAsset {
  return {
    uri: kind === 'video' ? 'file:///clip.mp4' : 'file:///photo.jpg',
    type: kind,
    mimeType: kind === 'video' ? 'video/mp4' : 'image/jpeg',
    width: size.width,
    height: size.height,
    fileName: kind === 'video' ? 'clip.mp4' : 'photo.jpg',
    fileSize: 2_000_000,
    duration: kind === 'video' ? 12_000 : null,
    assetId: null,
    base64: null,
    exif: null,
    pairedVideoAsset: undefined,
  } as ImagePickerNS.ImagePickerAsset;
}

async function pickAndPost(kind: 'video' | 'image', size?: { width: number; height: number }, expectComplete = true) {
  const onSuccess = jest.fn();
  const view = await render(<PostcardComposer visible={true} onClose={jest.fn()} onSuccess={onSuccess} />);
  await act(async () => {
    fireEvent.press(view.getByText('Library'));
  });
  await waitFor(() => expect(resolvePick).not.toBeNull());
  await act(async () => {
    resolvePick!([asset(kind, size)]);
  });
  await waitFor(() => expect(view.getByText('Post')).toBeTruthy());
  await act(async () => {
    fireEvent.press(view.getByText('Post'));
  });
  if (expectComplete) await waitFor(() => expect(mockCompleteUpload).toHaveBeenCalledTimes(1));
  return { onSuccess, view };
}

describe('PostcardComposer — a video postcard gets a real poster (§37)', () => {
  beforeEach(() => {
    resolvePick = null;
    mockPickMedia.mockClear();
    mockCompleteUpload.mockClear();
    mockUploadVideoPoster.mockClear();
    mockDiscard.mockClear();
    mockPrepare.mockClear();
  });

  it('extracts and uploads a frame for the reserved slot, and hands /complete the server-derived path', async () => {
    const { onSuccess } = await pickAndPost('video');
    expect(mockUploadVideoPoster).toHaveBeenCalledWith('post-1', 'media-1', 'file:///clip.mp4');
    expect(mockCompleteUpload).toHaveBeenCalledWith(
      'post-1',
      'media-1',
      expect.objectContaining({ thumbnailPath: 'u/post-1/media-1.mp4.poster.jpg' }),
    );
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it('a photo never asks for a poster', async () => {
    await pickAndPost('image');
    expect(mockUploadVideoPoster).not.toHaveBeenCalled();
    expect((mockCompleteUpload.mock.calls[0]![2] as { thumbnailPath?: string }).thumbnailPath).toBeUndefined();
  });

  it('a failed poster never blocks the post — the video completes without one', async () => {
    mockUploadVideoPoster.mockImplementationOnce(async () => null as unknown as string);
    const { onSuccess } = await pickAndPost('video');
    expect((mockCompleteUpload.mock.calls[0]![2] as { thumbnailPath?: string }).thumbnailPath).toBeUndefined();
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });
});

describe('PostcardComposer — a postcard that the server holds', () => {
  beforeEach(() => { resolvePick = null; mockCompleteUpload.mockClear(); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each([
    ['pending_location_exit', undefined, 'Posted, not live yet', /once you've left this spot\.$/],
    ['pending_delay', false, 'Posted, not live yet', /Pending posts shows when\.\n\nPosted without stamp/],
    ['published', false, 'Posted without stamp', /./],
  ] as const)('%s (stamp applied: %s) is told once, as "%3$s"', async (postStatus, stampOverlayApplied, title, words) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    replyToPublish({ postStatus });
    mockCompleteUpload.mockResolvedValueOnce({ ok: true, data: { ok: true, mediaCount: 1, hasVideo: false, stampOverlayApplied } as never });
    const { onSuccess } = await pickAndPost('image');
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls.map((call) => call[0])).toEqual([title]);
    expect(alert.mock.calls[0]![1]).toMatch(words);
  });

  it.each([
    ['published', 'Posted', /^The exact place is not shown to others because it is near your stay\.$/],
    ['pending_delay', 'Posted, not live yet', /Pending posts shows when\.\n\nThe exact place is not shown/],
  ])('near a stay (%s) it says that others do not see the exact place', async (postStatus, title, words) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    replyToPublish({ postStatus });
    (jest.requireMock('../../services/postcards.ts') as Record<string, jest.Mock>).createPostcard.mockResolvedValueOnce({ ok: true, data: { id: 'post-1', exactPlaceHidden: 'near_stay' } });
    const { onSuccess } = await pickAndPost('image');
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls.map((call) => call[0])).toEqual([title]);
    expect(alert.mock.calls[0]![1]).toMatch(words);
  });

  it('one that is out closes without a word', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    replyToPublish({ postStatus: 'published' });
    const { onSuccess } = await pickAndPost('image');
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('PostcardComposer — the server envelope is enforced on the device (§40 mediaProcessing)', () => {
  beforeEach(() => {
    resolvePick = null;
    mockCompleteUpload.mockClear();
    mockPrepare.mockClear();
  });

  it('a photo larger than the server keeps is RESIZED before it travels — the resized file is what uploads', async () => {
    mockPrepare.mockImplementationOnce(async (a) => ({
      ok: true, resized: true,
      asset: { ...a, uri: 'file:///photo.resized.jpg', mimeType: 'image/jpeg', fileName: 'photo.jpg', width: 4096, height: 3072 },
    }));
    const { uploadToSignedUrl, getUploadUrl } = jest.requireMock('../../services/postcards.ts') as Record<string, jest.Mock>;
    uploadToSignedUrl.mockClear();
    getUploadUrl.mockClear();
    await pickAndPost('image', { width: 8000, height: 6000 });
    expect(mockPrepare).toHaveBeenCalledWith(expect.objectContaining({ width: 8000, height: 6000, isVideo: false }));
    expect(uploadToSignedUrl.mock.calls[0]![1]).toBe('file:///photo.resized.jpg');
    expect(getUploadUrl.mock.calls[0]![1]).toEqual({ mimeType: 'image/jpeg', fileSizeBytes: 3_300_000, operationId: expect.stringMatching(/^fixture-job-\d+$/) });
  });

  it('a required resize that FAILS stops the post — the oversized original is never sent', async () => {
    mockPrepare.mockImplementationOnce(async () => ({ ok: false, message: 'This photo is too large and could not be resized on your device. Try a smaller photo.' }));
    const { createPostcard } = jest.requireMock('../../services/postcards.ts') as Record<string, jest.Mock>;
    createPostcard.mockClear();
    const { view } = await pickAndPost('image', { width: 8000, height: 6000 }, false);
    await waitFor(() => expect(view.getByText(/could not be resized/)).toBeTruthy());
    expect(createPostcard).not.toHaveBeenCalled();
  });

  it('a video is never passed through the image envelope', async () => {
    await pickAndPost('video');
    expect(mockPrepare).not.toHaveBeenCalled();
  });
});

// ── census-media §37, MD282: the device compression seam on the composer's path ──
// The native module is a TEST DOUBLE supplied through the seam's lookup; no
// encoder runs here. What is proved: with no module (every build today) or the
// switch off (the shipped default), the ORIGINAL file is reserved, uploaded and
// completed; with a module and the switch on, the COMPRESSED file is — its size
// is what the slot is reserved for, and its dimensions are what /complete gets.
import { _setTestVideoCompressionFlag, _setTestVideoCompressorLookup } from '../../services/media/videoCompression.ts';

describe('PostcardComposer — MD282 device video compression, through its seam', () => {
  const postcards = () => jest.requireMock('../../services/postcards.ts') as Record<string, jest.Mock>;
  beforeEach(() => {
    resolvePick = null;
    mockCompleteUpload.mockClear();
    postcards().uploadToSignedUrl.mockClear();
    postcards().getUploadUrl.mockClear();
  });
  afterEach(() => {
    _setTestVideoCompressionFlag(null);
    _setTestVideoCompressorLookup(null);
  });

  it('shipped default (switch off): the picked file travels untouched', async () => {
    _setTestVideoCompressorLookup(() => ({ compressAsync: async () => ({ uri: 'file:///clip.small.mp4', sizeBytes: 900_000, width: 720, height: 1280 }) }));
    await pickAndPost('video');
    expect(postcards().uploadToSignedUrl.mock.calls[0]![1]).toBe('file:///clip.mp4');
    expect(postcards().getUploadUrl.mock.calls[0]![1]).toEqual(expect.objectContaining({ fileSizeBytes: 2_000_000 }));
  });

  it('switch on but NO module in the binary: the picked file travels untouched', async () => {
    _setTestVideoCompressionFlag(true);
    _setTestVideoCompressorLookup(() => null);
    await pickAndPost('video');
    expect(postcards().uploadToSignedUrl.mock.calls[0]![1]).toBe('file:///clip.mp4');
  });

  it('switch on and a module present: the COMPRESSED file is reserved, uploaded and completed with its own size and dimensions', async () => {
    _setTestVideoCompressionFlag(true);
    _setTestVideoCompressorLookup(() => ({ compressAsync: async () => ({ uri: 'file:///clip.small.mp4', sizeBytes: 900_000, width: 720, height: 1280 }) }));
    await pickAndPost('video');
    expect(postcards().getUploadUrl.mock.calls[0]![1]).toEqual(expect.objectContaining({ fileSizeBytes: 900_000 }));
    expect(postcards().uploadToSignedUrl.mock.calls[0]![1]).toBe('file:///clip.small.mp4');
    expect(mockCompleteUpload.mock.calls[0]![2]).toEqual(expect.objectContaining({ fileSizeBytes: 900_000, width: 720, height: 1280 }));
  });
});

describe('Postcard publication while the composer and queue overlap', () => {
  beforeEach(() => {
    resolvePick = null;
    mockCompleteUpload.mockClear();
    jest.mocked(createPostcard).mockClear();
  });

  async function leaveQueued() {
    const queue = await getPostcardUploadQueue();
    const start = jest.spyOn(queue, 'resumePending').mockResolvedValueOnce(undefined);
    const { view } = await pickAndPost('image', undefined, false);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    start.mockRestore();
    expect((await queue.list())[0]?.stage).toBe('queued');
    await view.unmount();
    return queue;
  }

  it('settles once when the same success arrives by subscription and snapshot', async () => {
    const queue = await getPostcardUploadQueue();
    const list = queue.list.bind(queue);
    jest.spyOn(queue, 'list').mockImplementationOnce(async () => {
      await queue.resumePending();
      return list();
    });
    const { onSuccess } = await pickAndPost('image');
    await act(async () => { await queue.resumePending(); });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(createPostcard).toHaveBeenCalledTimes(1);
  });

  it('keeps a success received while reopening ahead of a stale queue snapshot', async () => {
    const queue = await leaveQueued();
    const list = queue.list.bind(queue);
    jest.spyOn(queue, 'list').mockImplementationOnce(async () => {
      const earlier = await list();
      await queue.resumePending();
      return earlier;
    });
    const onSuccess = jest.fn();
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    await waitFor(() => expect(mockCompleteUpload).toHaveBeenCalledTimes(1));
    await act(async () => { await queue.resumePending(); });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(view.queryByText('Cancel')).toBeNull();
    expect(view.queryByText('Post')).toBeNull();
    expect(createPostcard).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved job intact through a read failure and retries only the status check', async () => {
    const queue = await leaveQueued();
    jest.spyOn(queue, 'list').mockRejectedValueOnce(new Error('Storage unavailable'));
    const onSuccess = jest.fn();
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    await view.findByText(/Saved upload could not be read/);
    expect(view.queryByText('Change')).toBeNull();
    expect(view.queryByText('Discard draft')).toBeNull();
    expect(createPostcard).not.toHaveBeenCalled();
    await fireEvent.press(view.getByRole('button', { name: 'Check saved upload again' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(createPostcard).toHaveBeenCalledTimes(1);
    expect((await queue.list()).map(job => job.stage)).toEqual(['done']);
  });

  it('clears an already acknowledged job on reopen without a second callback or upload', async () => {
    const queue = await leaveQueued();
    await queue.resumePending();
    const onSuccess = jest.fn();
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    await view.findByText('Library');
    expect(view.queryByText('Post')).toBeNull();
    expect(view.queryByText('Checking saved upload…')).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(createPostcard).toHaveBeenCalledTimes(1);
  });

  it('ignores a delayed status read after leaving without resuming the job', async () => {
    const queue = await leaveQueued();
    const list = queue.list.bind(queue);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const read = jest.spyOn(queue, 'list').mockImplementationOnce(async () => { await waiting; return list(); });
    const onSuccess = jest.fn();
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(view.queryByText('Change')).toBeNull();
    await view.unmount();
    await act(async () => { release(); });
    expect((await list())[0]?.stage).toBe('queued');
    expect(createPostcard).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('lets only the fresh session resume a stored job after its own status read', async () => {
    const queue = await leaveQueued();
    const list = queue.list.bind(queue);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const read = jest.spyOn(queue, 'list')
      .mockImplementationOnce(async () => {
        const jobs = await list();
        emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('draft-owner', 'next-session'));
        return jobs;
      })
      .mockImplementationOnce(async () => { await waiting; return list(); });
    const onSuccess = jest.fn();
    await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    // The private surface remounts for the new login. Hold that read open
    // to separate the retiring callback from account-scoped queue recovery.
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect((await list())[0]?.stage).toBe('queued');
    expect(createPostcard).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(createPostcard).toHaveBeenCalledTimes(1);
    expect((await list()).map(job => job.stage)).toEqual(['done']);
  });

  it('does not revive a cancelled preparation after a new tap on the same photo', async () => {
    let finish!: () => void;
    mockPrepare.mockImplementationOnce(a => new Promise<Prepared>(resolve => {
      finish = () => resolve({ ok: true, resized: false, asset: a });
    }));
    const { view, onSuccess } = await pickAndPost('image', undefined, false);
    await fireEvent.press(view.getByText('Cancel'));
    await act(async () => { fireEvent.press(view.getByText('Post')); finish(); });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    const queue = await getPostcardUploadQueue();
    await act(async () => { await queue.resumePending(); });
    expect(createPostcard).toHaveBeenCalledTimes(1);
    expect((await queue.list()).map(job => job.stage)).toEqual(['done']);
  });

  it('does not reattach a departed screen when enqueue returns late', async () => {
    const queue = await getPostcardUploadQueue();
    const enqueue = queue.enqueue.bind(queue);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    jest.spyOn(queue, 'enqueue').mockImplementationOnce(async (input, options) => {
      const job = await enqueue(input, options);
      await waiting;
      return job;
    });
    const { view, onSuccess } = await pickAndPost('image', undefined, false);
    await waitFor(() => expect(queue.enqueue).toHaveBeenCalledTimes(1));
    await view.unmount();
    await act(async () => { release(); });
    await queue.resumePending();
    expect(createPostcard).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('accepts two publish taps in one render as one request', async () => {
    const onSuccess = jest.fn();
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={onSuccess} />);
    await act(async () => { fireEvent.press(view.getByText('Library')); });
    await act(async () => { resolvePick!([asset('image')]); });
    const post = await view.findByRole('button', { name: 'Publish postcard' });
    await act(async () => { fireEvent.press(post); fireEvent.press(post); });
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    await act(async () => { await (await getPostcardUploadQueue()).resumePending(); });
    expect(createPostcard).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
