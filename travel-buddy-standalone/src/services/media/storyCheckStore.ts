/**
 * Unconfirmed Story shares, kept until the server gives a final answer.
 *
 * Each account has its own SQLCipher database, apart from Telegraph's. Only its key
 * is in the keychain, so a caption of any length and script fits. Records belong to
 * the account, not to one login: signing out keeps them and only the same account
 * can open them again.
 *
 * No failure removes or replaces a record. A lost key, a damaged file or a locked
 * device is an error the composer shows, never an empty result. There is no plaintext
 * or in-memory fallback.
 */
import { deleteSecure, getSecure, setSecure } from '../../lib/secureStore.ts';
import type { MessagingOwnerRequest } from '../observedOwnerSnapshot.ts';
import { identifier } from './publicationCheckpoint.ts'; import { tr } from '../../i18n/index.ts';

interface Database {
  executeSync(sql: string, params?: string[]): { rows: Array<Record<string, unknown>> };
  close(): void;
}
type Item = { id: string; stage: string };

const active = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = chain.then(operation);
  chain = result.catch(() => {});
  return result;
}
const failure = () => new Error(tr('stories.couldNotVerifySavedStoryProgress'));

/** `legacyKey` is where versions before this one kept the check of the current login. */
export function storyCheckStore<T extends Item>(
  owner: MessagingOwnerRequest, trip: string, legacyKey: string, validate: (item: T) => void,
) {
  const slot = JSON.stringify([owner.ownerId, trip]);
  const keyName = `story.recovery.v2.${owner.ownerId}.key`;
  const check = () => { if (!owner.isCurrent()) throw failure(); };

  function open(key: string): Database {
    const sqlite = require('@op-engineering/op-sqlite') as { open(options: { name: string; encryptionKey: string }): Database };
    const db = sqlite.open({ name: `story_recovery_v2_${owner.ownerId}.db`, encryptionKey: key });
    try {
      const cipher = db.executeSync('PRAGMA cipher_version').rows[0]; // i18n-ignore: SQL
      if (!cipher || !Object.values(cipher).some(value => typeof value === 'string' && value)) throw failure();
      // The first read proves the key. It fails if an existing file has another key.
      db.executeSync('SELECT count(*) AS n FROM sqlite_master'); // i18n-ignore: SQL
      return db;
    } catch (error) { db.close(); throw error; }
  }

  async function newKey(): Promise<string> {
    // Fresh native random bytes, used only as this database's secret.
    const native = require('expo-openmls') as { generateIdentityKeyPair(): Promise<{ privKeyB64: string }> };
    const key = (await native.generateIdentityKeyPair()).privKeyB64;
    check();
    if (typeof key !== 'string' || key.length < 32) throw failure();
    await setSecure(keyName, key);
    if (await getSecure(keyName) !== key) throw failure();
    check();
    return key;
  }

  /** The database is open only for this one synchronous step, never across a login change.
   * Null when nothing was ever saved here, unless `create` starts the database. */
  async function withDatabase<R>(step: (db: Database) => R, create = false): Promise<R | null> {
    check();
    let key = await getSecure(keyName);
    check();
    if (key === null) {
      // No key means no records only if no database has content. An existing one refuses
      // this placeholder. Then nothing is written, and a key that the keychain merely
      // failed to return is not replaced.
      open('no key saved').close();
      if (!create) return null;
      key = await newKey();
    }
    const db = open(key);
    try {
      db.executeSync('PRAGMA secure_delete = ON'); // i18n-ignore: SQL
      db.executeSync('CREATE TABLE IF NOT EXISTS story_checks (trip TEXT PRIMARY KEY, value TEXT NOT NULL)'); // i18n-ignore: SQL
      return step(db);
    } finally { db.close(); }
  }

  const parse = (raw: unknown, matches: (saved: any) => boolean): T => {
    const saved = JSON.parse(String(raw));
    if (!saved || !matches(saved) || !identifier(saved.item?.id)) throw failure();
    validate(saved.item);
    return saved.item;
  };
  const select = (db: Database) => {
    const row = db.executeSync('SELECT value FROM story_checks WHERE trip = ?', [trip]).rows[0]; // i18n-ignore: SQL
    return row ? parse(row.value, saved => saved.owner === owner.ownerId && saved.trip === trip) : null;
  };
  const insert = (db: Database, item: T) => {
    const value = JSON.stringify({ owner: owner.ownerId, trip, item });
    db.executeSync('INSERT OR REPLACE INTO story_checks (trip, value) VALUES (?, ?)', [trip, value]); // i18n-ignore: SQL
    if (db.executeSync('SELECT value FROM story_checks WHERE trip = ?', [trip]).rows[0]?.value !== value) throw failure(); // i18n-ignore: SQL
  };
  const parseLegacy = (raw: string) => parse(raw, saved => saved.key === legacyKey);

  /** The older copy goes only after this database holds the same check. */
  async function removeLegacy(id: string) {
    const raw = await getSecure(legacyKey);
    if (raw === null) return;
    // A different or unreadable record is not ours to remove here. It is read, or
    // reported, once this one is settled.
    try { if (parseLegacy(raw).id !== id) return; } catch { return; }
    await deleteSecure(legacyKey);
    if (await getSecure(legacyKey) !== null) throw failure();
  }

  async function load(): Promise<T | null> {
    let item = await withDatabase(select);
    if (!item) {
      const raw = await getSecure(legacyKey);
      check();
      if (raw === null) return null;
      const moved = parseLegacy(raw);
      await withDatabase(db => insert(db, moved), true);
      item = moved;
    }
    // The check is safe in the database. A copy that stays is removed before it is cleared.
    await removeLegacy(item.id).catch(() => {});
    check();
    return item;
  }

  return {
    owner,
    claim() {
      if (!owner.isCurrent() || active.has(slot)) return null;
      active.add(slot);
      return () => { active.delete(slot); };
    },
    load: () => serialize(load),
    save: (item: T) => serialize(async () => {
      const prior = await load();
      if (prior ? prior.id !== item.id || prior.stage !== 'publication' : item.stage !== 'publication') throw failure();
      if (!identifier(item.id)) throw failure();
      validate(item);
      await withDatabase(db => insert(db, item), true);
      check();
    }),
    clear: (item: T) => serialize(async () => {
      const prior = await load();
      if (!prior || prior.id !== item.id || prior.stage !== item.stage) return;
      // First, or the older copy would bring a settled check back.
      await removeLegacy(item.id);
      await withDatabase(db => {
        db.executeSync('DELETE FROM story_checks WHERE trip = ?', [trip]); // i18n-ignore: SQL
        if (db.executeSync('SELECT value FROM story_checks WHERE trip = ?', [trip]).rows.length) throw failure(); // i18n-ignore: SQL
      });
    }),
  };
}
