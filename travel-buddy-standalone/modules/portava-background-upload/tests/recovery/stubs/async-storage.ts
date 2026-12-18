// AsyncStorage (Android: RKStorage SQLite, durable when the promise resolves): one file per key, tmp+fsync+rename.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_DIR } from './bridge.ts';
const DIR = join(APP_DIR, 'databases', 'RKStorage');
mkdirSync(DIR, { recursive: true });
const file = (key: string) => join(DIR, encodeURIComponent(key));
const AsyncStorage = {
  async getItem(key: string): Promise<string | null> { const f = file(key); return existsSync(f) ? readFileSync(f, 'utf8') : null; },
  async setItem(key: string, value: string): Promise<void> {
    const f = file(key); const tmp = `${f}.tmp`;
    writeFileSync(tmp, value); const fd = openSync(tmp, 'r'); fsyncSync(fd); closeSync(fd); renameSync(tmp, f);
  },
  async removeItem(key: string): Promise<void> { rmSync(file(key), { force: true }); },
  async getAllKeys(): Promise<string[]> { return readdirSync(DIR).filter((n) => !n.endsWith('.tmp')).map(decodeURIComponent); },
};
export default AsyncStorage;
