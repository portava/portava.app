/**
 * Stands in for the parts of a phone that sharing a file uses. The files are real ones in a folder of this machine, so
 * a test can look at what lies there. The rest does what the native code of Expo does, also where that is unkind:
 *
 *  - A full Android phone can stop in the middle of a file and report no error.
 *  - The share sheet settles when it closes, and may still be leaving then. An iPhone says nothing when an app was
 *    chosen and then left again.
 *  - A second sheet is refused as long as the first one has not reported back.
 *
 *   jest.mock('expo-file-system/legacy', () => require('<this file>').legacyFiles);
 *   jest.mock('expo-file-system', () => require('<this file>').files);
 *   jest.mock('expo-image-manipulator', () => require('<this file>').pictures);
 *   jest.mock('expo-sharing', () => require('<this file>').sharing);
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = `file://${mkdtempSync(join(tmpdir(), 'share-phone-'))}/`;
const path = (uri: string) => { if (!uri.startsWith(root)) throw new Error(`not in the cache: ${uri}`); return uri.slice('file://'.length); };

interface Sheet { uri: string; options: unknown; content: Buffer; close: () => void; /** An iPhone: an app was chosen and left again. The sheet is gone and nobody hears of it. */ vanish: () => void }
export const sharePhone = {
  /** Every share sheet that was opened, with what was in its file at that moment. */
  sheets: [] as Sheet[],
  /** Bytes that still fit into a file. */
  room: 1e9,
  /** What the phone says about its room, when that is something else. */
  says: null as null | number,
  /** Whether there is a share sheet at all. */
  available: true,
  /** Runs before a picture is written anew. What it gives back is written instead. */
  pictures: null as null | (() => Promise<Buffer | void>),
  /** Pictures that the native side still holds in its memory. */
  held: 0,
  /** What the next share sheet does instead of opening. */
  sheet: null as null | (() => Promise<void>),
  /** Hears when a share sheet comes up and when it is gone. */
  above: null as null | ((up: boolean) => void),
  waiting: false,
  /** Everything in the cache, folders with a slash. The names of the share folders are times, so they are shortened. */
  left(): string[] {
    const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
      ? [`${entry.name}/`, ...walk(join(folder, entry.name)).map((name) => `${entry.name}/${name}`)] : [entry.name]));
    return walk(path(root)).sort().map((name) => name.replace(/highlight-share-\d+-\d+/, 'highlight-share'));
  },
  /** The system may empty the cache at any time. */
  systemClears() { for (const name of readdirSync(path(root))) if (name.startsWith('highlight-share')) rmSync(path(root + name), { recursive: true }); },
  put(name: string, content = 'x') { const file = path(root + name); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, content); },
  root,
  reset() {
    rmSync(path(root), { recursive: true, force: true });
    mkdirSync(path(root));
    Object.assign(sharePhone, { sheets: [], room: 1e9, says: null, available: true, pictures: null, held: 0, sheet: null, above: null, waiting: false });
  },
};

export const legacyFiles = {
  cacheDirectory: root,
  makeDirectoryAsync: async (uri: string) => { mkdirSync(path(uri)); },
  deleteAsync: async (uri: string) => { rmSync(path(uri), { recursive: true, force: true }); },
  readDirectoryAsync: async (uri: string) => readdirSync(path(uri)),
  getInfoAsync: async (uri: string) => (existsSync(path(uri)) ? { exists: true, uri, isDirectory: false, size: statSync(path(uri)).size } : { exists: false }),
  moveAsync: async ({ from, to }: { from: string; to: string }) => { renameSync(path(from), path(to)); },
  getFreeDiskStorageAsync: async () => sharePhone.says ?? sharePhone.room,
};

export const files = {
  File: class {
    uri: string;
    constructor(uri: string) { this.uri = uri; }
    write(bytes: Uint8Array) { writeFileSync(path(this.uri), bytes.subarray(0, Math.min(bytes.length, sharePhone.room))); }
  },
};

const START = { jpeg: '\xff\xd8\xff', png: '\x89PNG\r\n\x1a\n' };
/** A picture that was written anew: its start, and what is to be seen. Nothing else of the old file. */
export const anew = (format: keyof typeof START, seen: string) => Buffer.from(`${START[format]}[anew: ${seen}]`, 'latin1');
/** A made-up picture with a place in it. */
export const pictureOf = (seen: string, format: keyof typeof START = 'jpeg') => Buffer.from(`${START[format]}\xe1Exif GPSLatitude 48.8577 <${seen}>`, 'latin1');

let written = 0;
const held = () => { sharePhone.held++; return { release() { sharePhone.held--; } }; };
export const pictures = {
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
  ImageManipulator: { manipulate: (uri: string) => ({ ...held(), renderAsync: async () => {
    const seen = /<(.*)>$/.exec(readFileSync(path(uri), 'latin1'))?.[1];
    if (!seen) throw new Error('Could not load the image');
    return { ...held(), async saveAsync({ format }: { format: keyof typeof START }) {
      const instead = await sharePhone.pictures?.();
      const to = `ImageManipulator/${(written += 1)}.${format === 'jpeg' ? 'jpg' : format}`;
      sharePhone.put(to, '');
      writeFileSync(path(root + to), instead ?? anew(format, seen));
      return { uri: root + to, width: 1, height: 1 };
    } };
  } }) },
};

export const sharing = {
  isAvailableAsync: async () => sharePhone.available,
  async shareAsync(uri: string, options: unknown) {
    if (!uri.startsWith('file://')) throw new Error(`Only local file URLs are supported (${uri})`);
    if (sharePhone.waiting) throw new Error('Another share request is being processed now.');
    const instead = sharePhone.sheet;
    if (instead) { sharePhone.sheet = null; return instead(); }
    await new Promise<void>((resolve) => {
      let up = sharePhone.waiting = true;
      const leaves = (gone: () => void) => { if (up) { up = sharePhone.waiting = false; gone(); } };
      const { above } = sharePhone;
      sharePhone.sheets.push({
        uri, options, content: readFileSync(path(uri)), vanish: () => leaves(() => above?.(false)),
        close: () => { leaves(() => { if (above) setTimeout(() => above(false), 500); }); resolve(); },
      });
      above?.(true);
    });
  },
};
