/**
 * The sound files of voice messages. expo-av writes each one into the app's cache and never deletes it.
 *
 * A file goes when nobody holds it any more. It is held by the sheet that shows it, by a send for as
 * long as that runs, and by keptRecordings.ts while it waits there. So a recording that is being
 * uploaded or kept never loses its file. What a stopped app leaves behind goes at its next start.
 */
const holds = new Map<string, number>();

/** Where expo-av puts them: AV on an iPhone, Audio on Android. */
const FOLDERS = ['AV/', 'Audio/'];
const A_RECORDING = /^recording-[A-Za-z0-9-]+\.[A-Za-z0-9]+$/;

/** Null where there are no such files, as in a browser. */
function deviceCache() {
  const fs: typeof import('expo-file-system/legacy') = require('expo-file-system/legacy');
  const root = fs.cacheDirectory;
  return root?.startsWith('file://') ? { fs, root } : null;
}

async function remove(uri: string): Promise<void> {
  try {
    const cache = deviceCache();
    if (!cache || !FOLDERS.some((folder) => uri.startsWith(cache.root + folder) && A_RECORDING.test(uri.slice(cache.root.length + folder.length)))) return;
    await cache.fs.deleteAsync(uri, { idempotent: true });
  } catch { /* the next start of the app tries again */ }
}

/** Keeps the file until the function it returns is called. The last one to let go deletes it. */
export function holdRecording(uri: string): () => void {
  holds.set(uri, (holds.get(uri) ?? 0) + 1);
  let mine = true;
  return () => {
    if (!mine) return;
    mine = false;
    const others = holds.get(uri)! - 1;
    if (others > 0) { holds.set(uri, others); return; }
    holds.delete(uri);
    void remove(uri);
  };
}

/** Once, when the app starts: recordings from before `startedAt`. Nothing keeps them, because what is kept is only in memory. */
export async function sweepRecordings(startedAt: number): Promise<void> {
  try {
    const cache = deviceCache();
    if (!cache) return;
    for (const folder of FOLDERS) {
      const names = await cache.fs.readDirectoryAsync(cache.root + folder).catch(() => [] as string[]); // no folder: nothing was ever recorded
      for (const name of names) {
        const uri = cache.root + folder + name;
        if (!A_RECORDING.test(name)) continue;
        const info = await cache.fs.getInfoAsync(uri);
        if (info.exists && info.modificationTime * 1000 < startedAt && !holds.has(uri)) await remove(uri);
      }
    }
  } catch { /* the next start tries again */ }
}
