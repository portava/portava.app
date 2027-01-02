/**
 * What the phone does when a highlight is shared: where the file is read from, what is written into the cache, and
 * what goes from there again. The way of the app to a private file is the real one, down to the requests.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppState } from 'react-native';
import { anew, pictureOf, sharePhone } from './sharePhone.ts';
import { video } from '../../lib/media/__tests__/handMadeVideo.ts';
import { mediaKindOf } from '../../lib/media/mediaBytes.ts';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { highlightShareDevice, sweepHighlightShares } from '../highlightShareDevice.ts';
import { _setMediaCache } from '../media/mediaCache.ts';
import { observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';

jest.mock('expo-file-system/legacy', () => require('./sharePhone.ts').legacyFiles);
jest.mock('expo-file-system', () => require('./sharePhone.ts').files);
jest.mock('expo-image-manipulator', () => require('./sharePhone.ts').pictures);
jest.mock('expo-sharing', () => require('./sharePhone.ts').sharing);
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn(), isCurrentSessionToken: jest.fn() }));
import { freshToken, isCurrentSessionToken } from '../apiToken.ts';

const ME = '10000000-0000-4000-a000-000000000001', AUTHOR = '20000000-0000-4000-a000-000000000002';
const REF = `post-media/${AUTHOR}/1785413296467.jpg`;
const ADDRESS = `https://api.test/api/media/file/${REF}?viewer=${ME}`;
const device = highlightShareDevice();
const save = (bytes: Buffer) => { const file = new Uint8Array(bytes); return device.save(file, mediaKindOf(file)!); };
const saved = { fetch: globalThis.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };

beforeEach(() => sharePhone.reset());
afterAll(() => sharePhone.reset());

describe('the file in the cache', () => {
  it('a picture is written anew, and only that lies in the cache, under a name that says nothing', async () => {
    const file = await save(pictureOf('a beach'));
    expect(sharePhone.left()).toEqual(['ImageManipulator/', 'highlight-share/', 'highlight-share/highlight.jpg']);
    void file.open();
    const [sheet] = sharePhone.sheets;
    expect([sheet.content, sheet.options]).toEqual([anew('jpeg', 'a beach'), { mimeType: 'image/jpeg', UTI: 'public.jpeg' }]);
    expect(sheet.uri).toMatch(/^file:\/\/.*\/highlight-share-\d+-\d+\/highlight\.jpg$/);
    expect(sheet.uri.includes(AUTHOR)).toBe(false);
  });

  it.each([
    ['a PNG stays one', pictureOf('a map', 'png'), 'highlight.png', { mimeType: 'image/png', UTI: 'public.png' }],
    ['a WebP becomes a JPEG', Buffer.from('RIFF\0\0\0\0WEBPVP8X Exif <a dish>', 'latin1'), 'highlight.jpg', { mimeType: 'image/jpeg', UTI: 'public.jpeg' }],
    ['a HEIC becomes a JPEG', Buffer.from('\0\0\0\x18ftypheic <a dog>', 'latin1'), 'highlight.jpg', { mimeType: 'image/jpeg', UTI: 'public.jpeg' }],
    ['a recording stays as it was cleaned', video().file, 'highlight.mp4', { mimeType: 'video/mp4', UTI: 'public.mpeg-4' }],
    ['so does one of an iPhone', video({ brand: 'qt  ' }).file, 'highlight.mov', { mimeType: 'video/quicktime', UTI: 'com.apple.quicktime-movie' }],
  ])('%s', async (_name, bytes, name, options) => {
    void (await save(bytes)).open();
    expect(sharePhone.sheets.map((sheet) => [sheet.uri.split('/').at(-1), sheet.options])).toEqual([[name, options]]);
    expect(sharePhone.left().filter((left) => left.startsWith('highlight'))).toEqual(['highlight-share/', `highlight-share/${name}`]);
    expect(sharePhone.held).toBe(0);
    if (name.endsWith('.jpg') || name.endsWith('.png')) expect(sharePhone.sheets[0].content.toString('latin1')).not.toContain('Exif');
    else expect(sharePhone.sheets[0].content.equals(bytes)).toBe(true);
  });

  it('two shares do not touch each other', async () => {
    const [one, two] = [await save(pictureOf('one')), await save(pictureOf('two'))];
    await one.remove();
    void two.open();
    expect(sharePhone.sheets[0].content).toEqual(anew('jpeg', 'two'));
  });

  it.each<[string, () => void, Buffer, string]>([
    // It is needed twice, and the new one can be larger.
    ['there is not enough room for a picture', () => { sharePhone.room = 20_000_000; }, pictureOf('x'.repeat(3_000_000)), 'not_saved'],
    ['there is not enough room for a video', () => { sharePhone.room = 10_000_000; }, video().file, 'not_saved'],
    // It has less room than it says, and then stops in the middle of the file without a word.
    ['the phone stops in the middle of a video', () => { sharePhone.says = 1e9; sharePhone.room = 100; }, video().file, 'not_saved'],
    ['the phone stops in the middle of a picture', () => { sharePhone.says = 1e9; sharePhone.room = 20; }, pictureOf('x'), 'not_saved'],
    ['nothing of the new picture was written', () => { sharePhone.pictures = async () => Buffer.alloc(0); }, pictureOf('x'), 'not_saved'],
    ['the picture cannot be read', () => { sharePhone.pictures = async () => { throw new Error('Could not load the image'); }; }, pictureOf('x'), 'unusable'],
    ['the new picture cannot be put into its place', () => { sharePhone.pictures = async () => { sharePhone.systemClears(); }; }, pictureOf('x'), 'not_saved'],
  ])('%s: nothing stays behind', async (_name, happens, bytes, problem) => {
    happens();
    await expect(save(bytes)).rejects.toMatchObject({ problem });
    expect(sharePhone.left().filter((name) => !name.endsWith('/'))).toEqual([]);
  });
});

describe('earlier shares', () => {
  const HOUR = 60 * 60 * 1000;
  it('go after an hour, and nothing else goes', async () => {
    const now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const folder = (at: number, n = 1) => `highlight-share-${at}-${n}/`;
    const keep = [folder(now - HOUR + 1), folder(now), folder(now + 5000, 2), 'highlight-share-x/', 'export-1-1/', 'highlight-share-1-1.jpg'];
    // One from the future is from before somebody set the clock back.
    for (const name of [folder(now - HOUR - 1), folder(1, 2), folder(now + 2 * HOUR), ...keep]) sharePhone.put(name.endsWith('/') ? `${name}highlight.jpg` : name);
    await sweepHighlightShares();
    const names = readdirSync(sharePhone.root.slice('file://'.length)).sort();
    jest.restoreAllMocks();
    expect(names).toEqual(keep.map((name) => name.replace('/', '')).sort());
  });

  // A component test cannot mount the root layout (rootLayout.sheetPresentation.component.test.ts), so this reads it.
  it('are also looked for once at every start of the app', () => {
    const layout = readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8');
    expect(/function PlaybackAudioModeSetup\(\) \{\n\s*useEffect\(\(\) => \{(.*?)\}, \[\]\);/.exec(layout)?.[1]).toContain('void sweepHighlightShares();');
    expect(layout).toContain('<PlaybackAudioModeSetup />');
  });
});

describe('the app in the background', () => {
  it('waits with the share sheet until it is in front again, or until the share ends', async () => {
    let change!: () => void;
    const remove = jest.fn(), state = AppState as { currentState: unknown }, before = state.currentState;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => { change = listener as () => void; return { remove }; });
    const wait = async (signal = new AbortController().signal) => {
      let over = false;
      void device.inFront(signal).then(() => { over = true; });
      await Promise.resolve();
      return () => over;
    };
    const become = async (next: string) => { state.currentState = next; change(); await Promise.resolve(); };
    state.currentState = 'background';
    const over = await wait();
    await become('inactive');
    expect(over()).toBe(false);
    await become('active');
    expect([over(), remove.mock.calls.length]).toEqual([true, 1]);
    expect((await wait())()).toBe(true); // in front already
    state.currentState = 'background';
    const stop = new AbortController();
    const ended = await wait(stop.signal);
    stop.abort();
    await Promise.resolve();
    expect([ended(), remove.mock.calls.length]).toEqual([true, 2]);
    state.currentState = before;
    jest.restoreAllMocks();
  });
});

describe('the address of the file', () => {
  let asked: string[], signs: Array<() => Response>;
  const signed = (answer: Record<string, string | null>) => () => new Response(JSON.stringify({ signed: answer, ttlSeconds: 3600 }));
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    asked = []; signs = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => { asked.push(`${url} ${String(init.body)}`); return signs.shift()!(); }) as typeof fetch;
    setDiscoveryViewerFromSession(ME);
    const login = observedOwnerAccessToken(ME, 'phone');
    _setTestSignTokenProvider(async () => login);
    jest.mocked(freshToken).mockResolvedValue(login);
    jest.mocked(isCurrentSessionToken).mockResolvedValue(true);
  });
  afterEach(() => {
    globalThis.fetch = saved.fetch;
    if (saved.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = saved.base;
    setDiscoveryViewerFromSession(null); _setTestSignTokenProvider(null); _resetBatchSignCache(); _setMediaCache(null);
  });
  const Authorization = `Bearer ${observedOwnerAccessToken(ME, 'phone')}`;

  it('of a private file is the one of our server, with the login beside it; after a refusal the server is asked anew', async () => {
    signs = [signed({ [REF]: ADDRESS.slice('https://api.test'.length) }), signed({ [REF]: ADDRESS })];
    expect(await device.source(REF, false)).toEqual({ uri: ADDRESS, headers: { Authorization } });
    expect(await device.source(REF, false)).toEqual({ uri: ADDRESS, headers: { Authorization } });
    expect(asked).toHaveLength(1); // the same address is good for an hour
    expect(await device.source(REF, true)).toEqual({ uri: ADDRESS, headers: { Authorization } });
    expect(asked).toHaveLength(2);
  });

  it.each([
    ['another host', 'https://pictures.test/a.jpg'], ['a signed address of the storage', `https://storage.test/storage/v1/object/sign/${REF}?token=t`],
  ])('of %s gets no login', async (_name, url) => {
    signs = [signed({ [REF]: url })];
    expect(await device.source(url.startsWith('https://pictures') ? url : REF, false)).toEqual({ uri: url });
  });

  it.each<[string, () => void, string, string]>([
    ['the server refuses', () => { signs = [signed({ [REF]: null })]; }, REF, 'gone'],
    ['the server cannot be reached', () => { globalThis.fetch = async () => { throw new TypeError('Network request failed'); }; }, REF, 'offline'],
    ['the server names a relay of somebody else', () => { signs = [signed({ [REF]: ADDRESS.replace('api.test', 'evil.test') })]; }, REF, 'unusable'],
    ['nobody is signed in', () => { _setTestSignTokenProvider(async () => null); }, REF, 'unusable'],
    ['a file of this phone is named', () => {}, 'file:///data/user/0/app/files/private.jpg', 'unusable'],
    ['it is named in the way that Expo reads on Android', () => {}, 'http://filesystem.local/data/user/0/app/files/private.jpg', 'unusable'],
    ['a foreign address has no encryption', () => {}, 'http://pictures.test/a.jpg', 'unusable'],
    ['the highlight has no address', () => {}, '', 'unusable'],
  ])('is not given when %s', async (_name, happens, url, problem) => {
    happens();
    await expect(device.source(url, false)).rejects.toMatchObject({ problem });
  });

  it('is not the copy that the phone keeps for offline use: nobody asked whether it may still be seen', async () => {
    _setMediaCache({ localFileFor: async () => 'file:///data/media-offline/me/1.img' } as never);
    globalThis.fetch = async () => { throw new TypeError('Network request failed'); };
    await expect(device.source(REF, false)).rejects.toMatchObject({ problem: 'offline' });
  });
});
