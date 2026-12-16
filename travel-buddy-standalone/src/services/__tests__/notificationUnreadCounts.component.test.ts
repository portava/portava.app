import { getUnreadNotificationCount } from '../notifications.ts';

// NOTE: The count client needs no native Supabase session; a fixed token is supplied below.
jest.mock('../../lib/supabase.ts', () => ({ supabase: {} }));
// NOTE: Supply the count request's only auth dependency without opening a real session.
jest.mock('../apiToken.ts', () => ({ freshToken: async () => 'test-token' }));

it('preserves the old numeric response and accepts split counts only when scoped and internally consistent', async () => {
  const fetchBefore = global.fetch;
  const baseBefore = process.env.EXPO_PUBLIC_API_BASE_URL;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  let payload: unknown = { unreadCount: 5 };
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => payload })) as unknown as typeof fetch;
  try {
    expect(await getUnreadNotificationCount()).toBe(5);
    expect(await getUnreadNotificationCount(true)).toBeNull();
    const valid = { viewerId: 'recipient', tagDisplayGrant: 'a'.repeat(64), ordinaryUnreadCount: 3, memoryTagUnreadCount: 2 };
    payload = { ...valid, unreadCount: 5 };
    expect(await getUnreadNotificationCount(true)).toEqual(valid);
    payload = { ...valid, unreadCount: 6 };
    expect(await getUnreadNotificationCount(true)).toBeNull();
    payload = { ...valid, unreadCount: 5, viewerId: '' };
    expect(await getUnreadNotificationCount(true)).toBeNull();
  } finally {
    global.fetch = fetchBefore;
    if (baseBefore === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = baseBefore;
  }
});
