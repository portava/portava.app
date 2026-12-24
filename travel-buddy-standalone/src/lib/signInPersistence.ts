import type { SecureStoreAdapter } from './secureStore.ts'; import { tr } from '../i18n/index.ts';

// Only the credential exchange may choose how to store a new login. Keep the
// provider UI, profile work, signup and recovery outside this short scope.
let rememberLogin: boolean | undefined;

export async function duringLogin<T>(remember: boolean, exchange: () => Promise<T>): Promise<T> {
  if (rememberLogin !== undefined) throw new Error(tr('auth.aSignAlreadyProgress'));
  rememberLogin = remember;
  try {
    return await exchange();
  } finally {
    rememberLogin = undefined;
  }
}

// Keep the existing auth client, project key and refresh logic. Only the SDK's
// session value can be held in memory. Its PKCE helper keys are independent.
export function sessionStorageFor(durable: typeof SecureStoreAdapter): typeof SecureStoreAdapter {
  const temporary = new Map<string, string>();
  let tail = Promise.resolve();
  function ordered<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  return {
    getItem(key) {
      return ordered(async () => temporary.get(key) ?? durable.getItem(key));
    },
    setItem(key, value) {
      const remember = rememberLogin;
      return ordered(async () => {
        if (!key.endsWith('-auth-token')) return durable.setItem(key, value);
        if (remember === false || temporary.has(key)) {
          // Never briefly write an unchecked login to disk. Remove a previous
          // saved account only once the SDK has actually accepted this login.
          if (!temporary.has(key)) {
            await durable.removeItem(key);
            if (await durable.getItem(key) !== null) {
              throw new Error(tr('auth.couldNotClearPreviousSignPleaseSign'));
            }
          }
          temporary.set(key, value);
          return;
        }
        await durable.setItem(key, value);
      });
    },
    removeItem(key) {
      return ordered(async () => {
        temporary.delete(key);
        await durable.removeItem(key);
      });
    },
  };
}
