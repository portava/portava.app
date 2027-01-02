import { listGems } from '../hiddenGems.ts';
import { freshToken } from '../apiToken.ts';
import { invalidateDiscoveryCaches, noteDiscoveryViewer, viewerKeyForToken } from '../discoveryViewerScope.ts';

jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
const realFetch = globalThis.fetch;
beforeEach(() => {
  noteDiscoveryViewer(viewerKeyForToken('account-a'));
  jest.mocked(freshToken).mockResolvedValue('account-a');
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify({ gems: [{ id: 'g1', name: 'Hill' }] })));
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

it('preserves the permitted gem and rejects a token from a different account', async () => {
  expect((await listGems())[0]?.name).toBe('Hill');
  jest.mocked(freshToken).mockResolvedValueOnce('account-b');
  await expect(listGems()).rejects.toThrow();
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it('knows only what the server says about sharing: an older server says nothing', async () => {
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify({ gems: [{ id: 'g1' }, { id: 'g2', canShare: false, canReact: false }, { id: 'g3', canShare: true, canReact: true }] })));
  expect((await listGems()).map(gem => [gem.canShare, gem.canReact])).toEqual([[undefined, undefined], [false, false], [true, true]]);
});

it('drops a gem response on a mid-read permission change', async () => {
  globalThis.fetch = jest.fn(async () => {
    invalidateDiscoveryCaches();
    return new Response(JSON.stringify({ gems: [{ id: 'g1', name: 'Old' }] }));
  });
  await expect(listGems()).rejects.toThrow();
});
