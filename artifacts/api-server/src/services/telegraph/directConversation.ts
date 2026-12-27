import type { getServiceClient } from '../../lib/supabase.js';

/**
 * Hard cap on the thread-membership scans that find an EXISTING direct thread
 * between two people. Same PostgREST row cap as above (Supabase ships
 * db-max-rows = 1000): an unbounded scan is truncated server-side, the existing
 * DM falls off the end, and the caller then CREATES A SECOND one — permanently
 * splitting a conversation. The cap is ours and hitting it is reported.
 */
const DM_THREAD_SCAN_CAP = 1000;

export interface DedupeLogger { error: (obj: unknown, msg: string) => void; warn: (obj: unknown, msg: string) => void }

/**
 * Find an existing 1:1 direct thread shared by two people.
 *
 * Returns `{ threadId }` on a decided answer (a thread, or a proven absence) and
 * `{ undecided: true }` when a read failed. The distinction is the whole point:
 * all three reads used to drop their `.error`, so a single unreadable table
 * produced "no existing thread" — and both callers respond to that by CREATING
 * one. A transient database blip therefore left two people with two DM threads
 * and their history split across both, which no user action undoes. Absence of
 * evidence was being spent as evidence of absence, irreversibly.
 */
export async function findDirectThreadBetween(
  sc: any,
  userA: string,
  userB: string,
  log: DedupeLogger,
): Promise<{ threadId: string | null } | { undecided: true }> {
  const { data: aMemberships, error: aErr } = await sc
    .from('message_thread_members')
    .select('thread_id')
    .eq('user_id', userA)
    .limit(DM_THREAD_SCAN_CAP);
  if (aErr) {
    log.error({ err: aErr, userA }, 'direct-thread lookup: membership read failed — cannot rule out a duplicate DM thread');
    return { undecided: true };
  }

  const aThreadIds = ((aMemberships ?? []) as any[]).map((m) => m.thread_id as string);
  if (aThreadIds.length === 0) return { threadId: null };
  if (aThreadIds.length >= DM_THREAD_SCAN_CAP) {
    // Beyond the cap the scan can no longer prove absence, and the caller's
    // response to "absent" is to create a duplicate. Refuse instead.
    log.error({ userA, cap: DM_THREAD_SCAN_CAP },
      'direct-thread lookup: membership scan hit the cap — cannot prove no thread exists, refusing rather than creating a duplicate');
    return TOO_MANY_CONVERSATIONS;
  }

  // B's rows inside A's threads, not those threads' whole rosters. A roster can
  // run to thousands of rows and PostgREST cuts an answer at db-max-rows without
  // saying so, which hid the very thread being looked for and let the caller
  // create a second one. This answer is never longer than the list above.
  const { data: shared, error: mErr } = await sc
    .from('message_thread_members')
    .select('thread_id, user_id')
    .eq('user_id', userB)
    .in('thread_id', aThreadIds);
  if (mErr) {
    log.error({ err: mErr, userA, userB }, 'direct-thread lookup: roster read failed — cannot prove no thread exists');
    return { undecided: true };
  }
  const sharedIds = ((shared ?? []) as any[]).map((m) => m.thread_id as string);
  if (sharedIds.length === 0) return { threadId: null };

  // Only reuse true DM threads. Trip/circle group threads can also have exactly
  // two members — matching those would hijack a group chat as the DM. The create
  // paths rely on the DB default thread_type='direct', so accept 'direct' (or
  // NULL for legacy rows).
  const { data: sharedThreads, error: tErr } = await sc
    .from('message_threads')
    .select('id, thread_type, created_at, status')
    .in('id', sharedIds);
  if (tErr) {
    log.error({ err: tErr, userA, userB }, 'direct-thread lookup: thread-type read failed — cannot prove no thread exists');
    return { undecided: true };
  }
  const direct = ((sharedThreads ?? []) as any[]).filter(
    (t) => (t.thread_type === 'direct' || t.thread_type == null) && (t.status == null || t.status === 'active'),
  );
  if (direct.length === 0) return { threadId: null };

  // pickDirectThread leaves out event chats, which are stored under the same type, checks that the
  // roster is exactly these two, and decides which one is THE conversation when
  // several exist. It answers in this function's own terms, undecided included,
  // so both callers refuse on it exactly as they do on the reads above.
  return pickDirectThread(sc, log, direct, userA, userB);
}

/**
 * Which of the direct threads two people share is the conversation between them.
 *
 * An event's chat is stored as thread_type 'direct' too (routes/events.ts
 * createEventChatThread) and with two people in it looks exactly like one, but
 * the next attendee to join reads what was written there. The event names the
 * thread before the thread exists, so it can always be recognised.
 *
 * Oldest first, so the answer does not depend on which row was written last.
 */
async function pickDirectThread(
  sc: any, log: DedupeLogger, threads: Array<{ id: string; created_at?: string | null }>, userA: string, userB: string,
): Promise<{ threadId: string | null } | { undecided: true }> {
  const { data: chats, error: eventErr } = await sc.from('events').select('chat_thread_id').in('chat_thread_id', threads.map((t) => t.id));
  if (eventErr) {
    log.error({ err: eventErr, userA, userB }, 'direct-thread lookup: event-chat read failed — cannot tell a direct conversation from an event chat');
    return { undecided: true };
  }
  const eventChats = new Set(((chats ?? []) as any[]).map((e) => e.chat_thread_id));
  const age = (t: { created_at?: string | null }) => Date.parse(t.created_at ?? '') || 0;
  const candidates = threads.filter((t) => !eventChats.has(t.id)).sort((x, y) => age(x) - age(y) || (x.id < y.id ? -1 : 1));
  for (const { id } of candidates) {
    const { data: roster, error: rosterErr } = await sc.from('message_thread_members').select('thread_id, user_id').eq('thread_id', id).limit(3);
    if (rosterErr) {
      log.error({ err: rosterErr, userA, userB }, 'direct-thread lookup: roster read failed — cannot prove no thread exists');
      return { undecided: true };
    }
    const people = ((roster ?? []) as any[]).map((m) => m.user_id);
    if (people.length === 2 && people.includes(userA) && people.includes(userB)) return { threadId: id };
  }
  return { threadId: null };
}

/** Both direct entry points need the same proof of an active pair. Re-read
 * an uncertain write by thread and both participants before naming a thread.
 * A confirmed SQL rejection of the two-row insert is the only safe cleanup.
 * With `leftBy`, only a strictly earlier departure can be undone. */
export async function ensureDirectPair(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, log: DedupeLogger,
  threadId: string, first: string, second: string, createdAt?: string, leftBy?: string,
): Promise<'ready' | 'rejected' | 'unknown' | 'departed' | 'blocked' | 'taken'> {
  const ids = [first, second];
  const columns = 'thread_id,user_id,joined_at,left_at';
  const active = (rows: {thread_id: string; user_id: string; joined_at: string; left_at: string | null}[]) =>
    first !== second && rows.length === 2 && ids.every(id => rows.some(row =>
      row.thread_id === threadId && row.user_id === id && row.left_at == null &&
      (!createdAt || Date.parse(row.joined_at) === Date.parse(createdAt))));
  const rejoin = () => {
    const rows = sc.from('message_thread_members').update({left_at:null}).eq('thread_id', threadId).in('user_id', ids);
    return (leftBy ? rows.or(`left_at.is.null,left_at.lt.${leftBy}`) : rows).select(columns);
  };
  const result = createdAt
    ? await sc.from('message_thread_members').insert(ids.map(user_id => ({thread_id:threadId, user_id, joined_at:createdAt})))
    : await rejoin();
  if (!result.error && (createdAt || (result.data && active(result.data)))) return 'ready';
  if (createdAt && (provenRejection(result.error) || directPairRefusal(result.error))) {
    const cleanup = await sc.from('message_threads').delete().eq('id', threadId);
    if (cleanup.error) log.error({threadId}, 'direct thread: orphan cleanup unconfirmed');
    return directPairRefusal(result.error) ?? 'rejected';
  }
  const check = await sc.from('message_thread_members').select(columns).eq('thread_id', threadId).limit(3);
  if (!check.error && check.data) {
    if (active(check.data)) return 'ready';
    if (leftBy && !createdAt && check.data.some(row => row.left_at != null && Date.parse(row.left_at) >= Date.parse(leftBy))) return 'departed';
    if (!createdAt && check.data.length === 2 && ids.every(id => check.data.some(row => row.user_id === id))
        && check.data.some(row => row.left_at != null)) return 'rejected';
  }
  log.warn({threadId}, 'direct thread: pair unconfirmed');
  return 'unknown';
}

/** PostgreSQL itself refused the statement, so nothing of it was stored. Any other
 * error (no code, a timeout, a lost connection) leaves that open. */
export function provenRejection(error: { code?: string } | null | undefined): boolean {
  return /^(22|23|40|42|P0|XX)[0-9A-Z]{3}$/.test(error?.code ?? '');
}

/**
 * The database refused to make a second direct conversation for two people
 * (migration 4352). Recognised by the token the guard
 * puts in its message, under v2's 55000 or v1's 23505. Nothing of the insert
 * was stored.
 *   taken     the two already have a conversation, both in it: use that one
 *   departed  a newer decision stands: one of them left a conversation of the
 *             two, or a request between them was refused, after this decision
 */
function directPairRefusal(error: { code?: string; message?: string } | null | undefined): 'taken' | 'departed' | 'blocked' | null {
  if (!error || (error.code !== '55000' && error.code !== '23505')) return null;
  if (error.code === '55000' && error.message === 'direct_conversation_blocked') return 'blocked';
  if (/\bdirect_conversation_(departure|refusal)_stands\b/.test(error.message ?? '')) return 'departed';
  if (/\bone_direct_conversation_per_pair\b/.test(error.message ?? '')) return 'taken';
  return null;
}

/**
 * The conversation two people already have, when only the other person's
 * direct-message setting stands in the way. That setting is about new chats: the
 * send route does not ask about it, so both can still write in the old one.
 *
 * Null keeps the refusal: for a block, a restriction on the caller, an ended
 * account or a private profile, when somebody has left the chat, and when any of
 * it cannot be read. Reads only. Nothing is created and nobody is put back.
 *
 * One rule for every door that opens a chat with a person: open-thread and the
 * reply to a Highlight.
 */
export async function chatDespiteMessageSetting(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, log: DedupeLogger,
  perms: Awaited<ReturnType<typeof import('../interactionPermissions.js').resolveInteractionPermissions>>, viewerId: string, otherId: string,
): Promise<string | null> {
  // The engine answers a block, an ended account and a private profile before it
  // reads the setting, with canViewProfile false. canMention is false only for a suspended caller.
  if (!perms.canViewProfile || !perms.canMention || perms.safetyWarnings.includes('viewer_messaging_restricted')) return null;
  try {
    const found = await findDirectThreadBetween(sc, viewerId, otherId, log);
    if ('undecided' in found || !found.threadId) return null;
    const { data, error } = await sc.from('message_thread_members').select('user_id, left_at').eq('thread_id', found.threadId).limit(3);
    if (error) {
      log.error({ err: error, threadId: found.threadId }, 'existing chat: cannot read who is still in it; the refusal stands');
      return null;
    }
    const present = (id: string) => (data ?? []).some((row) => row.user_id === id && row.left_at == null);
    return present(viewerId) && present(otherId) ? found.threadId : null;
  } catch (err) {
    log.error({ err }, 'existing chat: the lookup failed; the refusal stands');
    return null;
  }
}

/** findDirectThreadBetween at its cap: undecided although no read failed, so asking again gives the same answer. Compare by identity. */
export const TOO_MANY_CONVERSATIONS: { undecided: true } = { undecided: true };
