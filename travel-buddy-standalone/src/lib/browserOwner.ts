import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';

export type Context = { ownerId: string; current: () => boolean };
export function signedIn(ctx: Context) {
  const owner = captureMessagingOwnerRequest();
  if (!ctx.current() || !owner?.isCurrent() || owner.ownerId !== ctx.ownerId) throw Error('Sign in again.');
  return owner;
}
