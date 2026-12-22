import { keychain } from '../../../components/__tests__/postcardStorageFixture.ts';
import type { CreateStoryInput } from '../../stories.ts';
import type { CameraRecording } from '../../../features/capture-stamps/recordingStamp.ts';

const owner = { ownerId: 'person', sessionId: 'login', isCurrent: () => true, invalidate: jest.fn() };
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

// Reset the entire module graph, including in-flight locks. Only the simulated
// device keychain and the same account/session identity survive.
function fresh() {
  let service!: typeof import('../storyForeground.ts');
  jest.isolateModules(() => { service = require('../storyForeground.ts'); });
  return service;
}

it('recovers the same crew and sealed recording in fresh modules without copying a camera asset', async () => {
  const first = fresh();
  const journal = first.storyForeground(owner, 'trip')!;
  const item = first.prepareStoryCheck(input, recording);
  expect(journal.claim()).toBeTruthy();
  await journal.save(item);
  expect(keychain.values.size).toBe(1);
  expect([...keychain.values.values()][0]).not.toContain('file:');
  const second = fresh();
  expect(await second.storyForeground(owner, 'another')!.load()).toBeNull();
  expect(await second.storyForeground({...owner, ownerId:'other'}, 'trip')!.load()).toBeNull();
  const resumed = second.storyForeground(owner, 'trip')!;
  expect(resumed.claim()).toBeTruthy();
  expect(await resumed.load()).toEqual(item);
  expect(item.seal === recording.session.captureToken).toBe(true);
  const stamp = { ...item, stage:'stamp' as const, storyId:'story' };
  await resumed.save(stamp);
  await journal.clear(item);
  expect(await fresh().storyForeground(owner,'trip')!.load()).toEqual(stamp);
  await resumed.clear(stamp);
  expect(keychain.values.size).toBe(0);
});

it('refuses an unrelated upload, crew, or changed owner key without discarding stored data', async () => {
  const service = fresh();
  const journal = service.storyForeground(owner, 'trip')!;
  const item = service.prepareStoryCheck(input, recording);
  await expect(journal.save({...item, input:{...input,tripId:'other'}})).rejects.toThrow();
  await expect(journal.save({...item, input:{...input,mediaUrl:'post-media/other/clip.mov'}})).rejects.toThrow();
  await expect(journal.save({...item, input:{...input,mediaUrl:'post-media/person/clip.mov'}})).rejects.toThrow();
  await journal.save(item);
  const [key, value] = Array.from(keychain.values.entries())[0]!;
  keychain.values.set(key, JSON.stringify({...JSON.parse(value), key:'wrong'}));
  await expect(fresh().storyForeground(owner,'trip')!.load()).rejects.toThrow();
  expect(keychain.values.size).toBe(1);
});

it('never includes the recording proof in a web tab or for an unrelated file', () => {
  const service = fresh();
  expect(service.prepareStoryCheck({...input, mediaUrl:'post-media/person/clip.mp4'},recording).seal).toBeUndefined();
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
