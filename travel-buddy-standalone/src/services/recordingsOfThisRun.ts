/**
 * Whether a voice message is still being recorded or sent, or waits to be sent again (keptRecordings.ts). That is
 * known only in memory, and the next start deletes the sound files, so the app does not restart by itself meanwhile.
 * Every recording loses its file when it is done with (recordingFiles.ts): one of this run that is there is needed.
 */
const FOLDERS = ['AV/', 'Audio/'];
const startedAt = Math.floor(Date.now() / 1000);

export async function recordingsOfThisRun(): Promise<boolean> {
  const { cacheDirectory, getInfoAsync, readDirectoryAsync }: typeof import('expo-file-system/legacy') = require('expo-file-system/legacy');
  if (!cacheDirectory?.startsWith('file://')) return false; // a browser
  for (const folder of FOLDERS) {
    const names = await readDirectoryAsync(cacheDirectory + folder).catch(() => [] as string[]); // no folder: nothing was ever recorded
    for (const name of names) {
      if (!name.startsWith('recording-')) continue;
      const info = await getInfoAsync(cacheDirectory + folder + name);
      if (info.exists && info.modificationTime >= startedAt) return true;
    }
  }
  return false;
}
