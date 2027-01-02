/**
 * A 401 to a request that had no token to send. While somebody is signed in, it means only that the sign-in service did
 * not renew the token for a moment: no answer about this account. After signing out there is no token either, and then
 * the 401 is a refusal, so everything goes.
 */
import { currentAccountKey } from './observedOwnerSnapshot.ts';

/** The account that is signed in, or null. Take it before the token is asked for. */
export function signedInAccount(): string | null {
  const key = currentAccountKey();
  return key?.startsWith('u:') ? key : null;
}

export function lackedToken(status: number, sent: object, account: string | null): boolean {
  return status === 401 && !('Authorization' in sent) && account !== null && signedInAccount() === account;
}
