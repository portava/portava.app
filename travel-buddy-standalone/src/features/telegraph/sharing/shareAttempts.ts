/** One try of a share: the id every repetition carries, and whether an earlier answer was lost. */
export interface ShareAttempt { readonly clientId: string; unconfirmed: boolean }

/**
 * The tries of ONE opening of a share sheet. The same chat, item and note keep
 * their id, so a server that knows it answers a repetition with the message the
 * first try wrote. Another opening is another share, also of the same item.
 */
export interface ShareAttempts {
  of(threadId: string, objectType: string, objectId: string, note: string | null): ShareAttempt;
}

export function newShareAttempts(): ShareAttempts {
  const tries = new Map<string, ShareAttempt>();
  return {
    of(...share) {
      const key = JSON.stringify(share);
      const known = tries.get(key);
      if (known) return known;
      const attempt = { clientId: `s_${Date.now()}_${Math.random().toString(36).slice(2)}`, unconfirmed: false };
      tries.set(key, attempt);
      return attempt;
    },
  };
}
