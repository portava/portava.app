/** One try of a share: the id every repetition carries, and what is known about it. */
export interface ShareAttempt {
  readonly clientId: string;
  /** An earlier answer was lost, so the message may be there. */
  unconfirmed: boolean;
  /** The server said that the message is there. */
  confirmed?: boolean;
  /** The number of a save, whose server wants one of its own form. */
  operationId?: string;
  /** On its way; kept by a caller that has no lock of its own. */
  sending?: boolean;
}

/**
 * The tries of ONE opening of a share sheet, or of one open chat. The same chat,
 * item and note keep their id until the server confirms the message, so a server
 * that knows the id answers a repetition with the message the first try wrote.
 * A share after that, or from another opening, is another share, and so is one
 * half an hour after the first try (like typedAttempts.ts).
 */
export interface ShareAttempts {
  of(threadId: string, objectType: string, objectId: string, note: string | null): ShareAttempt;
  confirm(attempt: ShareAttempt): void;
  /** This share is over without a message in the chat: the next one is a new share. */
  end(attempt: ShareAttempt): void;
}

const SAME_TRY_MS = 30 * 60_000;

export function newShareAttempts(): ShareAttempts {
  const tries = new Map<string, { attempt: ShareAttempt; at: number }>();
  const end = (attempt: ShareAttempt) => { for (const [key, known] of tries) if (known.attempt === attempt) tries.delete(key); };
  return {
    of(...share) {
      const key = JSON.stringify(share);
      const now = Date.now();
      const known = tries.get(key);
      if (known && now - known.at < SAME_TRY_MS) return known.attempt;
      const attempt = { clientId: `s_${now}_${Math.random().toString(36).slice(2)}`, unconfirmed: false };
      tries.set(key, { attempt, at: now });
      return attempt;
    },
    confirm(attempt) {
      attempt.confirmed = true;
      end(attempt);
    },
    end,
  };
}

let kept: { account: string | undefined; attempts: ShareAttempts } | null = null;

/**
 * For a sheet that disappears with its screen after a mute or in the background:
 * the tries outlive it, until another account shares.
 */
export function accountShareAttempts(account: string | undefined): ShareAttempts {
  if (kept?.account !== account || !kept) kept = { account, attempts: newShareAttempts() };
  return kept.attempts;
}
