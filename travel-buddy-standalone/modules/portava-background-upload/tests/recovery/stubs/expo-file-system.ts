// expo-file-system/legacy over the app's private directory (Android: /data/user/0/<pkg>/{cache,files}).
import { promises as fs, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_DIR } from './bridge.ts';
const dirUri = (p: string) => pathToFileURL(p).href.replace(/\/?$/, '/');
export const cacheDirectory = dirUri(`${APP_DIR}/cache`);
export const documentDirectory = dirUri(`${APP_DIR}/files`);
export const FileSystemSessionType = { BACKGROUND: 0, FOREGROUND: 1 } as const;
export const FileSystemUploadType = { BINARY_CONTENT: 0, MULTIPART: 1 } as const;
export const EncodingType = { UTF8: 'utf8', Base64: 'base64' } as const;
const path = (uri: string) => fileURLToPath(uri);
export async function getInfoAsync(uri: string) {
  try { const st = await fs.stat(path(uri)); return { exists: true, uri, size: st.size, isDirectory: st.isDirectory(), modificationTime: st.mtimeMs / 1000 }; }
  catch { return { exists: false, uri, isDirectory: false }; }
}
export async function readAsStringAsync(uri: string, o: { encoding?: string; position?: number; length?: number } = {}) {
  const fh = await fs.open(path(uri), 'r');
  try {
    if (o.position === undefined || o.length === undefined) return (await fh.readFile()).toString(o.encoding === 'base64' ? 'base64' : 'utf8');
    const buf = Buffer.alloc(o.length); const { bytesRead } = await fh.read(buf, 0, o.length, o.position);
    return buf.subarray(0, bytesRead).toString(o.encoding === 'base64' ? 'base64' : 'utf8');
  } finally { await fh.close(); }
}
export async function writeAsStringAsync(uri: string, contents: string, o: { encoding?: string } = {}) {
  await fs.mkdir(dirname(path(uri)), { recursive: true });
  await fs.writeFile(path(uri), Buffer.from(contents, o.encoding === 'base64' ? 'base64' : 'utf8'));
}
export async function deleteAsync(uri: string, o: { idempotent?: boolean } = {}) {
  if (!existsSync(path(uri))) { if (o.idempotent) return; throw new Error('File does not exist'); }
  await fs.rm(path(uri), { recursive: true, force: true });
}
export async function readDirectoryAsync(uri: string) { return fs.readdir(path(uri)); }
export function createUploadTask(): never { throw new Error('iOS URLSession path is not used on Android'); }
