/**
 * The share button of the highlight viewer in a browser, with the real react-native-web and the app's own dialog.
 * A browser shares a File, some only shortly after a press, and some not at all.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';
import { installWebAlert } from '../../lib/webAlert.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import type { Highlight } from '../../services/highlights.ts';
import { observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { HighlightViewer } from '../HighlightViewer.tsx';
import { WebAlertHost } from '../WebAlertHost.tsx';

// NOTE: intentionally exhaustive — react-native-safe-area-context needs a provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — a video is no part of this.
jest.mock('expo-av', () => ({ ResizeMode: { COVER: 'cover' }, Video: () => null }));
// NOTE: intentionally exhaustive — draws with a canvas, which this browser does not have.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentionally exhaustive — writes with a canvas as well. As in the real one, what was drawn is a blob, and the new picture another.
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg', PNG: 'png' },
  ImageManipulator: { manipulate: (uri: string) => ({
    renderAsync: async () => ({ uri: mockAnew(uri, 'png'), saveAsync: async ({ format }: { format: string }) => ({ uri: mockAnew(uri, format) }), release() {} }), release() {},
  }) },
}));
// NOTE: intentionally exhaustive — pictures come over the network.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: () => null, AvatarImage: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../../features/highlights/actions/HighlightActionChips.tsx', () => ({ HighlightActionChips: () => null }));
jest.mock('../../services/highlights.ts', () => ({ ...jest.requireActual('../../services/highlights.ts'), markHighlightViewed: async () => {} }));
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), markHighlightsViewed: async () => {} }));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockLogin, isCurrentSessionToken: async () => true }));

const ME = '10000000-0000-4000-a000-000000000001', ANA = '20000000-0000-4000-a000-000000000002';
const mockLogin = observedOwnerAccessToken(ME, 'browser');
const picture = { id: 'h-1', ownerId: ANA, mediaUrl: `post-media/${ANA}/1.jpg`, mediaType: 'image/jpeg', caption: 'Caption', visibility: 'public', expiresAt: null, author: null, viewCount: 0, likeCount: 0 } as unknown as Highlight;
const JPEG = '\xff\xd8\xff\xe0Exif GPSLatitude 48.8577';
const blobs = new Map<string, Blob>();
let made = 0;
const keep = (blob: Blob) => { const url = `blob:${(made += 1)}`; blobs.set(url, blob); return url; };
function mockAnew(uri: string, format: string) { expect(blobs.has(uri)).toBe(true); return keep(new Blob([`anew as ${format}`], { type: `image/${format}` })); }

let root: Root, container: HTMLDivElement, downloads: Array<[string, unknown]>, shared: Array<{ files: File[]; press: boolean }>;
/** What the browser does with a share: nothing special, or this error. */
let refuses: string[];
/** The file comes only after this. */
let hold: Promise<void> | undefined;
/** What the server sends. */
let content: string;
/** This browser of the tests has no Response of its own. */
const answer = (json: unknown) => ({ ok: true, status: 200, redirected: false, url: '', headers: new Map(), json: async () => json });
const file = (bytes: Uint8Array) => {
  const parts = [bytes.subarray(0, 5), bytes.subarray(5)];
  return { ...answer(null), body: { getReader: () => ({ read: async () => ({ done: !parts.length, value: parts.shift() }), cancel: async () => {} }) } };
};
const refusal = (name: string) => Object.assign(new Error(name), { name });
const saved = { fetch: globalThis.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
const has = (what: object) => Object.defineProperties(navigator, Object.fromEntries(['share', 'canShare'].map((name) => [name, { configurable: true, value: what[name as never] }])));
const can = {
  canShare: ({ files }: { files: File[] }) => files.every((file) => file instanceof File && file.size > 0 && /^(image\/(jpeg|png)|video\/mp4)$/.test(file.type)),
  share: async (data: { files: File[] }) => { shared.push({ ...data, press: window.event?.type === 'click' }); const name = refuses.shift(); if (name) throw refusal(name); },
};
const dialog = () => document.querySelector<HTMLElement>('[data-testid="web-alert"]');
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
const press = async (label: string) => {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]')).find((one) => (one.getAttribute('aria-label') ?? one.textContent) === label);
  await act(async () => { found!.click(); });
  await settle();
};
const show = (open: boolean, highlight = picture) => act(async () => { root.render(<><WebAlertHost /><HighlightViewer visible={open} highlights={[highlight]} currentUserId={ME} onClose={() => {}} /></>); });

beforeAll(installWebAlert);
beforeEach(async () => {
  downloads = []; shared = []; refuses = []; hold = undefined; content = JPEG;
  process.env.EXPO_PUBLIC_API_BASE_URL = window.location.origin;
  URL.createObjectURL = keep as never; URL.revokeObjectURL = (url) => { blobs.delete(url); };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url.startsWith('blob:')) return { blob: async () => blobs.get(url) };
    if (url.endsWith('/api/media/sign')) return answer({ signed: { [picture.mediaUrl]: `/api/media/file/${picture.mediaUrl}?viewer=${ME}` }, ttlSeconds: 3600 });
    if (url.endsWith('/session')) return answer({ viewerId: ME, ttlSeconds: 90 });
    downloads.push([url, init.headers]);
    await hold;
    return file(Uint8Array.from(content, (letter) => letter.charCodeAt(0)));
  }) as never;
  setDiscoveryViewerFromSession(ME); _setTestSignTokenProvider(async () => mockLogin);
  has(can);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await show(true);
});
afterEach(async () => {
  while (dialog()) await act(async () => { dialog()!.querySelector<HTMLElement>('[role="button"]')!.click(); });
  await act(async () => { root.unmount(); });
  container.remove(); has({}); blobs.clear();
  setDiscoveryViewerFromSession(null); _setTestSignTokenProvider(null); _resetBatchSignCache();
  Object.assign(URL, { createObjectURL: saved.create, revokeObjectURL: saved.revoke });
  globalThis.fetch = saved.fetch;
  if (saved.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = saved.base;
});
const busy = () => document.querySelector('[aria-label="Share this highlight"]')!.getAttribute('aria-busy');
const names = () => shared.map(({ files }) => files.map((file) => [file instanceof File, file.name, file.type]));

it('gives the browser a real file: a new picture with a neutral name', async () => {
  await press('Share this highlight');
  expect(downloads).toEqual([[`${window.location.origin}/api/media/file/${picture.mediaUrl}?viewer=${ME}`, { Authorization: `Bearer ${mockLogin}` }]]);
  expect(names()).toEqual([[[true, 'highlight.jpg', 'image/jpeg']]]);
  expect([shared[0].files[0].size, blobs.size, dialog()]).toEqual(['anew as jpeg'.length, 0, null]);
});

it('a picture of another kind is a JPEG for the browser as well', async () => {
  content = 'RIFF\0\0\0\0WEBPVP8X Exif GPSLatitude 48.8577';
  await press('Share this highlight');
  expect([names(), shared[0].files[0].size, blobs.size]).toEqual([[[[true, 'highlight.jpg', 'image/jpeg']]], 'anew as jpeg'.length, 0]);
});

describe('a browser that does not take every file', () => {
  const only = (type: string) => ({ ...can, canShare: ({ files }: { files: File[] }) => files.every((file) => file.type === type) });
  const film = { ...picture, id: 'film', mediaType: 'video' }; // as some rows say
  it('is asked about a picture or a video, whichever it is, before anything is loaded', async () => {
    has(only('image/jpeg'));
    await show(true, film);
    await press('Share this highlight');
    expect([dialog()!.textContent, downloads]).toEqual([expect.stringContaining('This browser cannot share this photo or video.'), []]);
    await press('OK');
    has(only('video/mp4'));
    await press('Share this highlight');
    expect([downloads.length, dialog()?.textContent]).toEqual([1, expect.stringContaining('This browser cannot share this photo or video.')]); // the file is a picture after all
    expect([shared, blobs.size]).toEqual([[], 0]);
  });
});

it('the button is busy for a screen reader until the file is there', async () => {
  let come!: () => void;
  hold = new Promise((resolve) => { come = resolve; });
  expect(busy()).toBe('false');
  await press('Share this highlight');
  expect([busy(), shared.length]).toEqual(['true', 0]);
  come();
  await settle();
  expect([busy(), shared.length]).toEqual(['false', 1]);
});

it.each<[string, object]>([
  ['that cannot share', {}], ['that can only share addresses', { share: can.share }], ['that refuses files', { share: can.share, canShare: () => false }],
])('a browser %s says so at once, and nothing is loaded', async (_name, what) => {
  has(what);
  await press('Share this highlight');
  expect(dialog()!.textContent).toContain('This browser cannot share this photo or video.');
  expect([downloads, shared]).toEqual([[], []]);
});

it('a browser that wants a new press asks for one, and gets the same file in it', async () => {
  refuses = ['NotAllowedError'];
  await press('Share this highlight');
  expect(dialog()!.textContent).toBe('Ready to sharePress Share once more to choose where to send it.CancelShare');
  await press('Share');
  expect(shared.map(({ press }) => press)).toEqual([false, true]); // inside the press, or it would be refused again
  expect([shared[1].files[0] === shared[0].files[0], downloads.length, dialog()]).toEqual([true, 1, null]);
});

it('a browser that refuses even then cannot share, and is not asked for ever', async () => {
  refuses = ['NotAllowedError', 'NotAllowedError'];
  await press('Share this highlight');
  await press('Share');
  expect(dialog()!.textContent).toContain('This browser cannot share this photo or video.');
  await press('OK');
  expect([shared.length, dialog()]).toEqual([2, null]);
});

it('a share sheet that is closed without a choice is no error', async () => {
  refuses = ['AbortError'];
  await press('Share this highlight');
  expect([shared.length, dialog()]).toEqual([1, null]);
});

it('"Cancel" lets the file go, and the button works again', async () => {
  refuses = ['NotAllowedError'];
  await press('Share this highlight');
  await press('Cancel');
  expect([shared.length, dialog()]).toEqual([1, null]);
  await press('Share this highlight');
  expect([shared.length, downloads.length]).toEqual([2, 2]);
});

it.each<[string, () => Promise<unknown>]>([
  ['the viewer has closed', () => show(false)],
  ['another highlight is shown', () => show(true, { ...picture, id: 'h-2' })],
])('a file that waits for the press is not shared any more when %s', async (_name, happens) => {
  refuses = ['NotAllowedError'];
  await press('Share this highlight');
  await happens();
  await press('Share');
  expect([shared.length, dialog()]).toEqual([1, null]);
});

it('nor by somebody else who has signed in: the question goes', async () => {
  refuses = ['NotAllowedError'];
  await press('Share this highlight');
  await act(async () => { setDiscoveryViewerFromSession('30000000-0000-4000-a000-000000000003'); });
  expect([shared.length, dialog(), busy()]).toEqual([1, null, 'false']);
});

it('a reply that is not sent yet does not stop the last video', async () => {
  const play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined), pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const closes = jest.fn(), both = [picture, { ...picture, id: 'film', mediaType: 'video/mp4' }];
  await act(async () => { root.render(<><WebAlertHost /><HighlightViewer visible highlights={both} currentUserId={ME} onClose={closes} /></>); });
  await press('Reply to this highlight');
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Send a reply…"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Only for Ana');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('Next highlight');
  const video = document.querySelector('video')!;
  play.mockClear(); pause.mockClear();
  await act(async () => { video.dispatchEvent(new Event('canplay')); });
  expect([play.mock.calls.length, pause.mock.calls.length]).toEqual([1, 0]);
  await act(async () => { video.dispatchEvent(new Event('ended')); });
  await settle();
  expect([closes.mock.calls.length, document.querySelector('video') === video]).toEqual([0, true]);
  play.mockRestore(); pause.mockRestore();
});

it('after Pause the next highlight, a video, waits for Resume as well', async () => {
  const play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined), pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  await act(async () => { root.render(<><WebAlertHost /><HighlightViewer visible highlights={[picture, { ...picture, id: 'film', mediaType: 'video/mp4' }]} currentUserId={ME} onClose={() => {}} /></>); });
  await press('Pause highlight');
  play.mockClear();
  await press('Next highlight');
  const video = document.querySelector('video')!;
  await act(async () => { video.dispatchEvent(new Event('canplay')); });
  expect([video.hasAttribute('autoplay'), play.mock.calls.length]).toEqual([false, 0]);
  await press('Resume highlight');
  expect(play).toHaveBeenCalledTimes(1);
  play.mockRestore(); pause.mockRestore();
});

it('Pause has a place of its own below Close, whatever the name of the person needs', async () => {
  const play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const film = { ...picture, id: 'film', mediaType: 'video/mp4', ownerId: ME, author: { id: ME, name: 'Konstantina Papadopoulou-Anagnostopoulos', handle: 'konstantina', avatarUrl: null } };
  await act(async () => { root.render(<><WebAlertHost /><HighlightViewer visible highlights={[film as never]} currentUserId={ME} onClose={() => {}} onAddHighlight={() => {}} /></>); });
  await settle();
  const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  // Beside Close they left the name one letter per line on a small phone, and Pause went down with it, under the row at the bottom.
  const head = named('Close highlights').parentElement!;
  expect(head.textContent).toContain('Konstantina');
  expect(Array.from(head.querySelectorAll('[role="button"]')).map(b => b.getAttribute('aria-label'))).toEqual(['Add a highlight', 'Close highlights']);
  const column = named('Pause highlight').parentElement!;
  expect([column.contains(named('Mute video')), column.style.top]).toEqual([true, '74px']);
  play.mockRestore();
});
