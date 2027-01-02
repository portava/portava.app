/**
 * What a phone and what a browser do when a highlight is shared (highlightShare.ts).
 *
 * How long the file stays on a phone: Android's share sheet reports back as soon as an app was chosen, and that app
 * reads the file only then, some of them when the message is sent. An iPhone reports when the app is done, and not at
 * all when the person left it again. So nobody can tell when the file has been read. It is kept for an hour, and goes
 * with the next share or the next start of the app after that.
 */
import { AppState, Platform } from 'react-native';
import { CAPTURE_QUALITY } from '../constants/mediaLimits.ts';
import { _evictBatchSignEntry, lastSignOutcome } from '../lib/batchSignMedia.ts';
import { JPEG, PNG, type MediaKind } from '../lib/media/mediaBytes.ts';
import { NotShared, type HighlightShareDevice, type ShareableFile } from './highlightShare.ts';
import { resolveMediaRequestSources, type MediaRequestSource } from './mediaRequestSource.ts';
import { hydrateMediaUrls } from './mediaUrl.ts';
import { mediaSigningReference } from './playbackUri.ts';

/** The receiver sees this name, so it says nothing about anybody. */
const NAME = 'highlight';
const FOLDER = /^highlight-share-(\d+)-\d+$/;
const KEPT_MS = 60 * 60 * 1000;
let shares = 0;

const files = () => require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');

async function source(mediaUrl: string, again: boolean): Promise<MediaRequestSource> {
  const ref = mediaSigningReference(mediaUrl);
  if (again) _evictBatchSignEntry(ref);
  const found = (await resolveMediaRequestSources(await hydrateMediaUrls([mediaUrl])))[mediaUrl];
  // Without a connection this can be a copy that is kept on the phone. It does not say whether the file may still be seen.
  // Nor is a foreign address without encryption taken: Expo's fetch reads http://filesystem.local from the phone itself.
  if (found && (found.headers || /^https:\/\//i.test(found.uri))) return found;
  const outcome = lastSignOutcome(ref);
  throw new NotShared(outcome === 'denied' ? 'gone' : outcome === 'unreachable' ? 'offline' : 'unusable');
}

/** A picture is written anew, and then holds nothing but what is to be seen. A video was cleaned before. */
const sharedAs = (kind: MediaKind): MediaKind => (kind.video || kind === PNG ? kind : JPEG);
async function pictureAnew(uri: string, kind: MediaKind): Promise<string> {
  const { ImageManipulator, SaveFormat } = require('expo-image-manipulator') as typeof import('expo-image-manipulator');
  const context = ImageManipulator.manipulate(uri);
  try {
    const picture = await context.renderAsync();
    try {
      return (await picture.saveAsync({ compress: CAPTURE_QUALITY, format: sharedAs(kind) === PNG ? SaveFormat.PNG : SaveFormat.JPEG })).uri;
    } finally {
      // A browser holds it under an address of its own, which would stay as long as the page.
      const { uri: held } = picture as { uri?: string };
      if (held) URL.revokeObjectURL(held);
      picture.release();
    }
  } catch { throw new NotShared('unusable'); } finally { context.release(); }
}

/** A phone that is full can stop in the middle of a file without an error. */
async function checkWritten(uri: string, size?: number): Promise<void> {
  const info = await files().getInfoAsync(uri);
  if (!info.exists || !info.size || (size !== undefined && info.size !== size)) throw new NotShared('not_saved');
}

async function saveOnPhone(bytes: Uint8Array, kind: MediaKind): Promise<ShareableFile> {
  const fs = files();
  // Every share has a folder of its own, so that the file in it can have a plain name.
  const folder = `${fs.cacheDirectory}highlight-share-${Date.now()}-${++shares}/`;
  const { ending, mimeType, UTI } = sharedAs(kind);
  const uri = `${folder}${NAME}.${ending}`;
  const loaded = kind.video ? uri : `${folder}loaded.${kind.ending}`;
  const remove = () => fs.deleteAsync(folder, { idempotent: true }).catch(() => {});
  try {
    // Room for the picture twice, and the new one can be larger than the old one.
    const needed = bytes.length * (kind.video ? 1 : 4) + 10_000_000, free = await fs.getFreeDiskStorageAsync().catch(() => 0);
    if (free > 0 && free < needed) throw new NotShared('not_saved');
    await fs.makeDirectoryAsync(folder);
    const { File } = require('expo-file-system') as typeof import('expo-file-system');
    new File(loaded).write(bytes);
    await checkWritten(loaded, bytes.length);
    if (!kind.video) {
      const anew = await pictureAnew(loaded, kind);
      await fs.moveAsync({ from: anew, to: uri }).catch(async () => {
        await fs.deleteAsync(anew, { idempotent: true });
        throw new NotShared('not_saved');
      });
      await fs.deleteAsync(loaded, { idempotent: true });
      await checkWritten(uri);
    }
  } catch (error) {
    await remove();
    throw error instanceof NotShared ? error : new NotShared('not_saved');
  }
  return {
    async open() {
      const Sharing = require('expo-sharing') as typeof import('expo-sharing');
      await Sharing.shareAsync(uri, { mimeType, UTI });
      return 'closed';
    },
    remove,
  };
}

/** Before every share and at every start of the app: what an earlier share left, once it is old enough. */
export async function sweepHighlightShares(): Promise<void> {
  try {
    const fs = files();
    if (!fs.cacheDirectory?.startsWith('file://')) return; // a browser
    for (const name of await fs.readDirectoryAsync(fs.cacheDirectory)) {
      const made = FOLDER.exec(name)?.[1];
      // Both ways, because somebody can set the clock back.
      if (made && Math.abs(Date.now() - Number(made)) > KEPT_MS) await fs.deleteAsync(fs.cacheDirectory + name, { idempotent: true });
    }
  } catch { /* the next time tries again */ }
}

const phone: HighlightShareDevice = {
  async ready() {
    const Sharing = require('expo-sharing') as typeof import('expo-sharing');
    if (!await Sharing.isAvailableAsync()) throw new NotShared('no_sharing');
  },
  source,
  // Expo's own fetch. The one of React Native follows every redirect, and gives out no file in parts.
  fetch: (uri, init) => (require('expo/fetch') as { fetch: typeof fetch }).fetch(uri, init),
  save: saveOnPhone,
  /** Android opens no sheet for an app in the background. expo-sharing then waits for ever, and refuses every later share. */
  inFront: (signal) => new Promise((resolve) => {
    const here = () => AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    if (here()) { resolve(); return; }
    const done = () => { listener.remove(); signal.removeEventListener('abort', done); resolve(); };
    const listener = AppState.addEventListener('change', () => { if (here()) done(); });
    signal.addEventListener('abort', done);
  }),
  sweep: sweepHighlightShares,
};

const takes = (file: File) => typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

const browser: HighlightShareDevice = {
  // Asked before anything is loaded. expo-sharing can only pass on an address here, no file.
  async ready(video) {
    if (typeof File !== 'function' || !takes(new File(['x'], video ? `${NAME}.mp4` : `${NAME}.jpg`, { type: video ? 'video/mp4' : 'image/jpeg' }))) {
      throw new NotShared('browser');
    }
  },
  source,
  fetch: (uri, init) => fetch(uri, init),
  async save(bytes, kind) {
    const { ending, mimeType } = sharedAs(kind);
    let content: Blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: kind.mimeType });
    if (!kind.video) {
      const loaded = URL.createObjectURL(content);
      const anew = await pictureAnew(loaded, kind).finally(() => { URL.revokeObjectURL(loaded); });
      try { content = await (await fetch(anew)).blob(); } finally { URL.revokeObjectURL(anew); }
    }
    const file = new File([content], `${NAME}.${ending}`, { type: mimeType });
    return {
      async open() {
        if (!takes(file)) throw new NotShared('browser');
        try { await navigator.share({ files: [file] }); }
        catch (error) {
          const name = (error as Error | undefined)?.name;
          if (name === 'NotAllowedError') return 'press_again';
          if (name !== 'AbortError') throw error; // AbortError: closed without a choice
        }
        return 'closed';
      },
      async remove() { /* only in memory */ },
    };
  },
  async inFront() { /* a browser asks for a press instead */ },
  async sweep() { /* nothing was stored */ },
};

export const highlightShareDevice = (): HighlightShareDevice => (Platform.OS === 'web' ? browser : phone);
