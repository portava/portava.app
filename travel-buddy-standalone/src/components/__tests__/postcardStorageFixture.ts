import { jest, beforeEach } from '@jest/globals';
// NOTE: intentionally exhaustive — the native keychain is outside the renderer.
jest.mock('expo-secure-store', () => {
  const values = new Map<string, string>();
  return {
    values,
    getItemAsync: jest.fn(async (key: string) => values.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => { values.set(key, value); }),
    deleteItemAsync: jest.fn(async (key: string) => { values.delete(key); }),
  };
});
export const keychain = jest.requireMock('expo-secure-store') as {
  values: Map<string, string>; getItemAsync: jest.Mock<() => Promise<string | null>>; setItemAsync: jest.Mock<() => Promise<void>>;
};
beforeEach(() => { keychain.values.clear(); });
