import { checks, disk, keychain } from './storyStorageFixture.ts';
import type { CreateStoryInput } from '../../stories.ts';
import type { CameraRecording } from '../../../features/capture-stamps/recordingStamp.ts';

const login = (ownerId: string, sessionId: string) => ({ ownerId, sessionId, isCurrent: () => true, invalidate: jest.fn() });
const owner = login('person', 'login');
const id = 'c52da031-10c9-445d-866c-e5daa4d38ae0';
const input: CreateStoryInput = {
  mediaUrl: 'post-media/person/capture-stamps/' + id + '.mp4',
  mediaType: 'video/mp4', caption: 'trip', visibility: 'trip_crew', tripId: 'trip',
  closeFriendsOnly: false, hideViewerList: true,
};
const recording: CameraRecording = {
  uri: 'file:///not-stored.mp4',
  session: { owner, captureToken: id + '.' + 'x'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString() },
};
const KEY = 'story.recovery.v2.person.key';
const V1 = 'story.v1.person.login.trip';
const v1 = (item: unknown) => JSON.stringify({ key: V1, item });

// Reset the entire module graph, including in-flight locks. Only the simulated
// device keychain and database survive.
function fresh() {
  let service!: typeof import('../storyForeground.ts');
  jest.isolateModules(() => { service = require('../storyForeground.ts'); });
  return service;
}
const open = (who = owner, trip: string | null = 'trip') => fresh().storyForeground(who, trip)!;
const make = () => fresh().prepareStoryCheck(input, recording);

it('recovers the same crew and sealed recording in fresh modules without copying a camera asset', async () => {
  const first = fresh();
  const journal = first.storyForeground(owner, 'trip')!;
  const item = first.prepareStoryCheck(input, recording);
  expect(journal.claim()).toBeTruthy();
  await journal.save(item);
  expect(checks()).toHaveLength(1);
  expect(JSON.stringify(checks())).not.toContain('file:');
  const second = fresh();
  expect(await second.storyForeground(owner, 'another')!.load()).toBeNull();
  const resumed = second.storyForeground(owner, 'trip')!;
  expect(resumed.claim()).toBeTruthy();
  expect(await resumed.load()).toEqual(item);
  expect(item.seal === recording.session.captureToken).toBe(true);
  const stamp = { ...item, stage: 'stamp' as const, storyId: 'story' };
  await resumed.save(stamp);
  await journal.clear(item);
  expect(await open().load()).toEqual(stamp);
  await resumed.clear(stamp);
  expect(checks()).toHaveLength(0);
});

it('keeps only the database key in the keychain, and does not make one to look for a check', async () => {
  expect(await open().load()).toBeNull();
  expect(keychain.values.size).toBe(0);
  await open().save(make());
  expect([...keychain.values.keys()]).toEqual([KEY]);
  expect(keychain.values.get(KEY)).toMatch(/^synthetic-database-key/);
});

it('refuses an unrelated upload or crew, and reports a record filed under another account', async () => {
  const journal = open();
  const item = make();
  await expect(journal.save({ ...item, input: { ...input, tripId: 'other' } })).rejects.toThrow();
  await expect(journal.save({ ...item, input: { ...input, mediaUrl: 'post-media/other/clip.mov' } })).rejects.toThrow();
  await expect(journal.save({ ...item, input: { ...input, mediaUrl: 'post-media/person/clip.mov' } })).rejects.toThrow();
  await journal.save(item);
  await expect(journal.save(make())).rejects.toThrow();
  const { db } = [...disk.files.values()][0]!;
  db.prepare('UPDATE story_checks SET value = ?').run(JSON.stringify({ ...checks()[0], owner: 'other' }));
  await expect(open().load()).rejects.toThrow();
  expect(checks()).toHaveLength(1);
});

describe('accounts and logins', () => {
  it('returns the check to the same account after another account used the device', async () => {
    const item = make();
    await open().save(item);
    const other = login('other', 'other-login');
    expect(await open(other).load()).toBeNull();
    const theirs = { ...item, id: 'theirs', wantsStamp: false, seal: undefined, input: { ...input, mediaUrl: 'post-media/other/clip.mp4' } };
    await open(other).save(theirs);
    expect(new Set(disk.opened).size).toBe(2);
    expect(await open(login('person', 'a-later-login')).load()).toEqual(item);
    expect((await open(other).load())!.id).toBe('theirs');
  });

  it.each(['load', 'save', 'clear'] as const)('stops %s when the login ends while the keychain is answering', async step => {
    const item = make();
    if (step !== 'save') await open().save(item);
    let current = true;
    const leaving = { ...owner, isCurrent: () => current };
    const journal = open(leaving);
    disk.opened.length = 0;
    keychain.getItemAsync.mockImplementationOnce(async () => { current = false; return keychain.values.get(KEY) ?? null; });
    await expect(step === 'load' ? journal.load() : journal[step](item)).rejects.toThrow();
    expect(disk.opened).toHaveLength(0);
    expect(checks()).toHaveLength(step === 'save' ? 0 : 1);
    expect(journal.claim()).toBeNull();
  });
});

describe('failures never look like an empty device', () => {
  const failures: Array<[string, () => void, () => void]> = [
    ['a locked keychain', () => { keychain.getItemAsync.mockImplementation(async () => { throw new Error('locked'); }); }, () => { keychain.getItemAsync.mockImplementation(async (key?: any) => keychain.values.get(key) ?? null); }],
    ['a build without encryption', () => { disk.cipher = false; }, () => { disk.cipher = true; }],
    ['a database that cannot be read', () => { disk.failSql = 'SELECT'; }, () => { disk.failSql = ''; }],
    ['a keychain that returns no key', () => { key = keychain.values.get(KEY)!; keychain.values.delete(KEY); }, () => { keychain.values.set(KEY, key); }],
    ['a different key', () => { key = keychain.values.get(KEY)!; keychain.values.set(KEY, 'another'); }, () => { keychain.values.set(KEY, key); }],
  ];
  let key: string;
  it.each(failures)('%s is an error, changes nothing, and recovers', async (_name, fail, repair) => {
    const item = make();
    await open().save(item);
    fail();
    const keys = [...keychain.values];
    await expect(open().load()).rejects.toThrow();
    await expect(open().save(item)).rejects.toThrow();
    await expect(open().clear(item)).rejects.toThrow();
    expect([...keychain.values]).toEqual(keys);
    expect(checks()).toHaveLength(1);
    repair();
    expect(await open().load()).toEqual(item);
  });
  it('a failed write or removal is reported and keeps what was there', async () => {
    const item = make();
    disk.failSql = 'INSERT';
    await expect(open().save(item)).rejects.toThrow();
    disk.failSql = '';
    await open().save(item);
    disk.failSql = 'DELETE';
    await expect(open().clear(item)).rejects.toThrow();
    disk.failSql = '';
    expect(await open().load()).toEqual(item);
  });
});

describe('the check an older version kept in the keychain', () => {
  it('moves once, for this login, and is gone from the keychain afterwards', async () => {
    const item = make();
    keychain.values.set(V1, v1(item));
    expect(await open().load()).toEqual(item);
    expect([...keychain.values.keys()]).toEqual([KEY]);
    expect(await open(login('person', 'later')).load()).toEqual(item);
    await open().clear(item);
    expect(await open().load()).toBeNull();
  });
  it('stays where it is until the database holds it', async () => {
    keychain.values.set(V1, v1(make()));
    disk.failSql = 'INSERT';
    await expect(open().load()).rejects.toThrow();
    expect(keychain.values.has(V1)).toBe(true);
    disk.failSql = '';
    expect(await open().load()).not.toBeNull();
    expect(keychain.values.has(V1)).toBe(false);
  });
  it('cannot bring a settled check back when its removal failed', async () => {
    const item = make();
    keychain.values.set(V1, v1(item));
    const remove = (keychain as any).deleteItemAsync as jest.Mock;
    const real = remove.getMockImplementation()!;
    remove.mockImplementation(async () => { throw new Error('locked'); });
    expect(await open().load()).toEqual(item);
    await expect(open().clear(item)).rejects.toThrow();
    expect(checks()).toHaveLength(1);
    remove.mockImplementation(real);
    await open().clear(item);
    expect(await open().load()).toBeNull();
    expect(keychain.values.has(V1)).toBe(false);
  });
  it('is reported and kept when it cannot be understood', async () => {
    keychain.values.set(V1, v1({ ...make(), input: { ...input, mediaUrl: 'post-media/other/clip.mp4' } }));
    await expect(open().load()).rejects.toThrow();
    expect(keychain.values.has(V1)).toBe(true);
  });
});

it('never includes the recording proof in a web tab or for an unrelated file', () => {
  const service = fresh();
  expect(service.prepareStoryCheck({ ...input, mediaUrl: 'post-media/person/clip.mp4' }, recording).seal).toBeUndefined();
  jest.isolateModules(() => {
    const storage = require('../../../lib/secureStore.ts');
    const web = jest.spyOn(storage, 'isNative').mockReturnValue(false);
    try {
      const tab = require('../storyForeground.ts') as typeof service;
      const item = tab.prepareStoryCheck(input, recording);
      expect(item.wantsStamp).toBe(true);
      expect(item.seal).toBeUndefined();
    } finally { web.mockRestore(); }
  });
});
