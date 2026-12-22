/** Real SQLite semantics for the Story recovery store, with SQLCipher's key rule:
 * a database with content opens only with the key that wrote it. This does not
 * encrypt anything or exercise the device binding. */
import { DatabaseSync } from 'node:sqlite';

export type StoryDisk = {
  files: Map<string, { db: DatabaseSync; key: string }>;
  cipher: boolean;
  /** Statements that contain this text fail, as a full or damaged disk would. */
  failSql: string;
  opened: string[];
};
export const storyDisk = (): StoryDisk => ({ files: new Map(), cipher: true, failSql: '', opened: [] });

export const sqliteOn = (disk: StoryDisk) => ({
  open({ name, encryptionKey }: { name: string; encryptionKey: string }) {
    disk.opened.push(name);
    let file = disk.files.get(name);
    if (!file) { file = { db: new DatabaseSync(':memory:'), key: encryptionKey }; disk.files.set(name, file); }
    const { db } = file;
    const empty = () => db.prepare('SELECT count(*) AS n FROM sqlite_master').get()!.n === 0;
    // An empty file has no key yet.
    if (empty()) file.key = encryptionKey;
    let closed = false;
    return {
      close() { closed = true; },
      executeSync(sql: string, args: string[] = []) {
        if (closed) throw new Error('database is closed');
        if (sql === 'PRAGMA cipher_version') return { rows: disk.cipher ? [{ cipher_version: 'synthetic-fixture' }] : [] };
        if (file!.key !== encryptionKey) throw new Error('file is not a database');
        if (disk.failSql && sql.includes(disk.failSql)) throw new Error('disk I/O error');
        const statement = db.prepare(sql);
        return /^(SELECT|PRAGMA)/i.test(sql) ? { rows: statement.all(...args) as any[] } : (statement.run(...args), { rows: [] });
      },
    };
  },
});
/** Every saved check on the disk, for all accounts. */
export function savedChecks(disk: StoryDisk): any[] {
  return [...disk.files.values()].flatMap(({ db }) =>
    db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'story_checks'").get()!.n
      ? db.prepare('SELECT value FROM story_checks').all().map(row => JSON.parse(String(row.value))) : []);
}
let keys = 0;
export const newKeyPair = async () => ({ privKeyB64: 'synthetic-database-key-'.padEnd(40, '0') + ++keys, pubKeyB64: 'unused' });
