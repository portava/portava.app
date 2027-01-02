/** What a card's menu can hide comes with the item. Reading a section must hand it on, or the menu offers no topic at all. */
process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'https://test.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';
process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; });

it('a section keeps what the server says it could not read, and nothing that is no such list', async () => {
  const compass = require('../compass.ts') as typeof import('../compass.ts');
  compass._setTestAuthToken('test-token');
  const read = async (extra: object) => {
    globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({ sections: [{ name: 'for_you', items: [], total: 0 }], ...extra }), { status: 200 }))) as typeof fetch;
    return (await compass.fetchCompassSection('for_you', { city: 'Rome' })).data!.unreadSources;
  };
  expect(await read({ unreadSources: ['events', 'accounts'] })).toEqual(['events', 'accounts']);
  expect(await read({})).toBeUndefined();
  expect(await read({ unreadSources: 'events' })).toBeUndefined();
});

it('a pick keeps the category and the topics that the server sends with it', async () => {
  const feedback = { category: 'food', hashtags: ['foodie'] };
  const served = { item: { id: 'p', type: 'post', category: 'post', title: 'Pasta', feedback }, recommendationId: 'r' };
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({ sections: [{ name: 'for_you', items: [served], total: 1 }], safeItems: [served] }), { status: 200 }))) as typeof fetch;
  const compass = require('../compass.ts') as typeof import('../compass.ts');
  const { fromCompass } = require('../hiddenChoices.ts') as typeof import('../hiddenChoices.ts');
  compass._setTestAuthToken('test-token');
  const { data } = await compass.fetchCompassSection('for_you', { city: 'Rome' });
  expect(fromCompass(data!.sections[0].items[0])).toEqual({ category: 'food', topics: ['foodie'] });
  expect(fromCompass(data!.safeItems![0])).toEqual({ category: 'food', topics: ['foodie'] });
});
