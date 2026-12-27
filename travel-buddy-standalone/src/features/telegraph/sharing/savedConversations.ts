/**
 * When the copies of conversations that this phone keeps for offline reading go away.
 *
 * hooks/useSnapshotCache.ts writes them, unencrypted, one for each conversation that was opened and one for the inbox.
 * Offline there is nobody to ask whether the person may still read a conversation, so its copy must go as soon as it is
 * known that they may not, and all of them must go with the account.
 *
 * An answer that was asked for before a copy was erased may still arrive afterwards. It must not write the copy back:
 * whoever saves takes `savedCopyGuard` before asking, and saves only while it still holds.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { _rewriteSnapshot, _snapshotWrites } from '../../../hooks/snapshotCacheUtils.ts';

const EVERY_COPY = 'snap:v1:messages';
const THREAD_COPY = 'snap:v1:messages:thread:';

/**
 * The server reads the inbox without pages, and the database cuts a read at 1,000 rows without saying so. Conversations
 * may be taken out after the cut, so a list is no proof of anything well before that length.
 */
const LIST_MAY_BE_CUT = 500;

const erased = new Map<string, number>();
const erase = (key: string) => { erased.set(key, (erased.get(key) ?? 0) + 1); };
const threadKey = (ownerId: string, threadId: string) => `${ownerId}:${threadId}`;

/** Take it before asking the server. False once this account's copies, or that of this conversation, have been erased. */
export function savedCopyGuard(ownerId: string | null, threadId?: string | null): () => boolean {
  if (!ownerId) return () => false;
  const now = () => `${erased.get(ownerId) ?? 0}/${threadId ? erased.get(threadKey(ownerId, threadId)) ?? 0 : 0}`;
  const then = now();
  return () => now() === then;
}

async function copiesOf(ownerId: string, prefix: string): Promise<string[]> {
  return (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix) && key.endsWith(`:${ownerId}`));
}

/** `snap:v1:messages:thread:<version>:<thread>:<owner>`; older versions named none. */
const threadOf = (key: string, ownerId: string) => key.slice(THREAD_COPY.length, -ownerId.length - 1).split(':').pop() ?? '';

let losses = 0;
const lostAt = new Map<string, number>();

/** Take it before asking for the inbox: it takes the conversations that were lost since out of the answer. */
export function withoutLostSince(ownerId: string | null): <T extends { id: string }>(threads: T[]) => T[] {
  const then = losses;
  return threads => threads.filter(thread => (lostAt.get(threadKey(ownerId ?? '', thread.id)) ?? 0) <= then);
}

/** The person has lost this conversation, or has left it. A failure is not reported: a later inbox erases it as well. */
export async function forgetSavedThread(ownerId: string, threadId: string): Promise<void> {
  erase(threadKey(ownerId, threadId)); lostAt.set(threadKey(ownerId, threadId), ++losses);
  try {
    await AsyncStorage.multiRemove((await copiesOf(ownerId, THREAD_COPY)).filter(key => threadOf(key, ownerId) === threadId));
  } catch { /* storage can be unavailable */ }
  try {
    for (const key of await copiesOf(ownerId, EVERY_COPY)) if (!key.startsWith(THREAD_COPY)) await takeOutOfInbox(key, ownerId, threadId);
  } catch { /* storage can be unavailable */ }
}

/** The saved inbox holds the title, the people and the last words of each conversation. The others keep theirs, and the copy its age. */
async function takeOutOfInbox(key: string, ownerId: string, threadId: string): Promise<void> {
  for (;;) {
    const writes = _snapshotWrites(), signedIn = savedCopyGuard(ownerId);
    const raw = await AsyncStorage.getItem(key);
    if (raw === null || !signedIn()) return;
    if (writes !== _snapshotWrites()) continue; // a newer inbox was saved meanwhile, or the copy was dropped
    let copy: { data?: unknown } | null = null;
    try { copy = JSON.parse(raw); } catch { /* damaged */ }
    if (!Array.isArray(copy?.data)) return AsyncStorage.removeItem(key);
    const others = copy.data.filter(thread => thread?.id !== threadId);
    if (others.length === copy.data.length) return;
    return _rewriteSnapshot(AsyncStorage, key, JSON.stringify({ ...copy, data: others }));
  }
}

/** For live events: a departure of this person, told by another of their devices or by the server. */
export function forgetThreadLeft(ownerId: string | null, event: { type: string; threadId?: string | null; payload?: Record<string, unknown> }): void {
  if (ownerId && event.type === 'member.left' && event.threadId && event.payload?.userId === ownerId) void forgetSavedThread(ownerId, event.threadId);
}

/**
 * The server's list of this person's conversations, archived ones included, asked for at `askedAt`. What it does not
 * name is lost, unless it was opened after the question. Never call this with a list that says that some are missing.
 */
export async function forgetUnlistedThreads(ownerId: string, threads: ReadonlyArray<{ id: string }> | undefined, askedAt: number): Promise<void> {
  if (!Array.isArray(threads) || threads.length >= LIST_MAY_BE_CUT) return;
  const listed = new Set(threads.map(thread => thread.id));
  try {
    const now = Date.now();
    for (const key of await copiesOf(ownerId, THREAD_COPY)) {
      const threadId = threadOf(key, ownerId);
      if (listed.has(threadId)) continue;
      let savedAt: unknown;
      try { savedAt = JSON.parse(await AsyncStorage.getItem(key) ?? 'null')?.savedAt; } catch { /* a damaged copy goes */ }
      if (typeof savedAt === 'number' && savedAt >= askedAt && savedAt <= now) continue;
      erase(threadKey(ownerId, threadId));
      await AsyncStorage.removeItem(key);
    }
  } catch { /* storage can be unavailable; the next list tries again */ }
}

/** The account's login has ended: its inbox and every conversation. Never rejects, for no failure may hold up a sign-out; false when they may still be there. */
export async function forgetSavedConversations(ownerId: string): Promise<boolean> {
  erase(ownerId);
  try { await AsyncStorage.multiRemove(await copiesOf(ownerId, EVERY_COPY)); return true; } catch { return false; }
}
