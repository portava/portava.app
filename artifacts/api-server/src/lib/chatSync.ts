/**
 * Chat membership sync — the single source of truth for group thread membership.
 *
 * syncTripChatMembers(tripId, sc)
 *   • Ensures a 'trip' thread exists for the trip (create if absent, idempotent).
 *   • Reads currently-accepted members from trip_members (every role but `invited`).
 *   • Adds missing members and updates roles only on active rows.
 *   • Sets left_at = now() for any thread members no longer in the accepted set.
 *
 * syncCircleChatMembers(circleOwnerId, sc, openedBy?)
 *   • Ensures a 'circle' thread exists for the circle owner (create if absent).
 *   • Reads accepted members from circle_memberships (user_id = circle owner, other_id = member).
 *   • Adds who is missing (owner + accepted members, all with role member). A closed row stays closed: settleCircleSeats.
 *   • Sets left_at = now() for members no longer in the accepted set.
 *
 * Both functions return the resolved threadId.
 *
 * Privacy: these functions read ONLY trip_members / circle_memberships and
 * message_thread_members. They never read live location, private posts, or GPS.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
// Telegraph §13.2 `member.joined` — census T185 measured both sync paths as
// silent to open clients.
import { errorText } from './logger.js'; import { publishToThread, publishToUsers } from './telegraphEvents.js'; import { erasureStarted } from './accountErasureGate.js';

export async function syncTripChatMembers(
  tripId: string,
  sc: SupabaseClient,
): Promise<string | null> {
  const now = new Date().toISOString();

  // 1. Resolve or create the trip thread (idempotent).
  //
  // The read must be checked: supabase-js resolves a failed read as
  // `{ data: null }`, which is indistinguishable here from "no thread yet". Read
  // that way, the else-branch INSERTs a second 'trip' thread for a trip that
  // already has one — and this function then upserts every accepted member into
  // the new row, so the crew's chat history stays on the orphaned thread. Fail
  // closed with the null this function already uses for "could not sync".
  const { data: existing, error: existingErr } = await sc
    .from('message_threads')
    .select('id, title')
    .eq('trip_id', tripId)
    .eq('thread_type', 'trip')
    .maybeSingle();

  if (existingErr) {
    console.error(`syncTripChatMembers: thread lookup failed for trip ${tripId}: ${errorText(existingErr)}`);
    return null;
  }

  let threadId: string;

  if (existing) {
    threadId = (existing as any).id;
  } else {
    // ── A DURABLE TITLE MUST NOT COME FROM A READ THAT NEVER HAPPENED ────────
    // census T344/T363, §17.8 item 2, §18.4. supabase-js RESOLVES on a database
    // failure, so a dropped error arrived here as `data: null` — which this
    // branch read as "the trip has no title" and wrote `'Trip Chat'` onto a row
    // it is about to INSERT. That is the worst consequence in this class and
    // §18.4 says why: unlike a 404, it does not go away when the outage does.
    // The thread keeps the generic title for the life of the trip, nothing
    // logs, and no later healthy sync revisits it — the create branch runs
    // once.
    //
    // Refuse with the `null` this function already uses for "could not sync",
    // which every caller already handles. A trip row that is genuinely absent
    // is a different world and still gets the generic title below.
    const { data: trip, error: tripErr } = await sc
      .from('trips')
      .select('title, destination_city')
      .eq('id', tripId)
      .maybeSingle();

    if (tripErr) {
      console.error(
        `syncTripChatMembers: trip read failed for trip ${tripId}: ${errorText(tripErr)} ` +
          `— refusing to create a thread whose DURABLE title would be a generic guess`,
      );
      return null;
    }

    const title = trip
      ? `${(trip as any).title}${(trip as any).destination_city ? ` · ${(trip as any).destination_city}` : ''}`
      : 'Trip Chat';

    const { data: created, error: cErr } = await sc
      .from('message_threads')
      .insert({
        thread_type: 'trip',
        trip_id: tripId,
        title,
        created_at: now,
        updated_at: now,
      })
      .select('id')
      .single();

    if (cErr || !created) return null;
    threadId = (created as any).id;
  }

  // 2. Read current thread members (including those who already left), before the crew: a chat that a returning
  // traveler's acceptance opens in between was read as closed here, so step 5 cannot close it again (D17-2).
  // Dropped, this read fails in BOTH directions at once: an unreadable roster
  // looks like a thread with no members, so step 4 re-INSERTS every accepted
  // member (a duplicate row, or a unique-violation for the whole sync) and step
  // 5 removes nobody, so a member the trip really removed keeps thread access
  // with nothing said. Same refusal as above.
  const { data: currentMembers, error: currentErr } = await sc
    .from('message_thread_members')
    .select('user_id, left_at, role, joined_at')
    .eq('thread_id', threadId);

  if (currentErr) {
    console.error(
      `syncTripChatMembers: thread roster read failed for trip ${tripId}: ${errorText(currentErr)} ` +
        `— refusing to reconcile against a roster this read could not see`,
    );
    return null;
  }

  // 3. Read currently-accepted trip members.
  //
  // ── AN UNREADABLE ROSTER IS NOT AN EMPTY ROSTER ────────────────────────────
  // census T344/T363. This read is the INPUT to step 5, which sets
  // `left_at = now()` for every thread member not in the accepted set. With the
  // error dropped, supabase-js resolved an unreadable `trip_members` as
  // `data: null`, `?? []` made it "this trip has no accepted members", and step
  // 5 evicted THE ENTIRE CREW — owner included — from their own chat. That is
  // not a plausible empty read; it is a destructive write driven by a read that
  // never happened.
  //
  // And it does not heal. Step 4 clears `left_at` only when the trip ROLE
  // CHANGED, deliberately (see its comment): a member with `left_at` set is
  // presumed to have left of their own accord. So every subsequent HEALTHY sync
  // reads an evicted crew and leaves it evicted, and each member is answered
  // 403 "Not a member of this thread" on a conversation they never left.
  //
  // Refusing with `null` — the value this function already uses for "could not
  // sync", which every caller already handles — is the only answer the evidence
  // supports: we do not know who belongs in this thread, so we change nothing.
  const { data: acceptedRows, error: acceptedErr } = await sc
    .from('trip_members')
    .select('user_id, role, status')
    .eq('trip_id', tripId)
    .in('role', ['owner', 'co_host', 'member', 'viewer']); // every role but `invited`, as lib/http.ts requireTripMember

  if (acceptedErr) {
    console.error(
      `syncTripChatMembers: accepted-member read failed for trip ${tripId}: ${errorText(acceptedErr)} ` +
        `— refusing to reconcile rather than evicting a crew this read could not see`,
    );
    return null;
  }

  const { data: ownerRow, error: ownerErr } = await sc.from('trips').select('owner_id').eq('id', tripId).maybeSingle(); if (ownerErr) { console.error(`syncTripChatMembers: trip owner read failed for trip ${tripId}: ${errorText(ownerErr)} — refusing to reconcile without the owner`); return null; } /* fix to #803 (verifier finding 4): the OWNER is crew with or without a trip_members row (see withTripOwner at the foot); an unreadable owner is refused like an unreadable roster, since reconciling without it could evict the owner from their own chat */ const accepted = withTripOwner(((acceptedRows ?? []) as Array<{ user_id: string; role: string; status?: string | null }>).filter(isAcceptedTripRow).map((r) => ({ user_id: r.user_id, role: tripChatThreadRole(r.role) })), (ownerRow as any)?.owner_id ?? null); // follow-up hotfix 2026-10-24: an invited, declined, removed or left row is not crew, and the owner is the thread's admin (the CHECK allows member | admin)
  const acceptedIds = new Set(accepted.map((r) => r.user_id));

  const currentById = new Map(
    ((currentMembers ?? []) as any[]).map((m) => [m.user_id, m]),
  );

  // 4. A closed chat row stays closed. Only a reviewed return can resume it (4329).
  //
  // Telegraph §13.2 `member.joined` (census T185): this loop already KNOWS who
  // is new — `currentById` is the roster as it was before any write — so the
  // event is emitted exactly where the newcomer is created, and only for a row
  // whose insert SUCCEEDED. There are two sync implementations in this tree
  // (this one and `services/groupChatSync.ts`, reached from different routes),
  // and both emit, because an event that fires on one of two paths is worse
  // than one that fires on neither: a client would learn to trust it.
  for (const { user_id, role } of accepted) {
    const existing = currentById.get(user_id);
    if (!existing) {
      const { data: added, error: insErr } = await sc.from('message_thread_members').upsert({ // another sync may have added them since
        thread_id: threadId,
        user_id,
        role,
        joined_at: now,
        left_at: null,
      }, { onConflict: 'thread_id,user_id', ignoreDuplicates: true }).select('user_id'); // its row stays as it is
      if (insErr && !seatRefused(insErr, tripId)) {
        console.error(`syncTripChatMembers: member insert failed for trip ${tripId}: ${errorText(insErr)}`);
        return null;
      }
      if ((added ?? []).some((row) => row.user_id === user_id)) void publishToThread(sc, threadId, {
        type: 'member.joined',
        payload: { userId: user_id, source: 'trip_sync', tripId, joinedAt: now },
      });
    } else if (existing.left_at === null && existing.role !== role) {
      // A concurrent voluntary exit takes precedence over a role change.
      const { error: updErr } = await sc
        .from('message_thread_members')
        .update({ role })
        .eq('thread_id', threadId)
        .eq('user_id', user_id)
        .is('left_at', null);
      if (updErr && !seatRefused(updErr, tripId)) {
        console.error(`syncTripChatMembers: role update failed for trip ${tripId}: ${errorText(updErr)}`);
        return null;
      }
    }
  }

  // 5. Set left_at for members no longer accepted, on the row that was read: a return since then has a new joined_at.
  for (const [user_id, m] of currentById.entries()) {
    if (!acceptedIds.has(user_id) && m.left_at === null) {
      const { error: leaveErr } = await sc
        .from('message_thread_members')
        .update({ left_at: now })
        .eq('thread_id', threadId)
        .eq('user_id', user_id).eq('joined_at', m.joined_at)
        .is('left_at', null);
      if (leaveErr) {
        console.error(`syncTripChatMembers: member removal failed for trip ${tripId}: ${errorText(leaveErr)}`);
        return null;
      }
    }
  }

  return threadId;
}

export async function syncCircleChatMembers(
  circleOwnerId: string,
  sc: SupabaseClient, openedBy: string | null = null, // who is opening the chat right now, if anybody
): Promise<string | null> {
  const now = new Date().toISOString();

  // 1. Resolve or create the circle thread.
  // Same failure mode as the trip branch above — an unreadable message_threads
  // must not be mistaken for "this circle has no thread yet".
  const { data: existing, error: existingErr } = await sc
    .from('message_threads')
    .select('id')
    .eq('circle_owner_id', circleOwnerId)
    .eq('thread_type', 'circle')
    .maybeSingle();

  if (existingErr) {
    console.error(`syncCircleChatMembers: thread lookup failed for circle ${circleOwnerId}: ${errorText(existingErr)}`);
    return null;
  }

  let threadId: string;

  if (existing) {
    threadId = (existing as any).id;
  } else {
    // Same rule as the trip branch, same reason: this title is INSERTed and
    // never revisited, so an unreadable `profiles` would name the owner's own
    // circle `'Trusted Circle'` permanently. §17.8 item 2 named the two `trips`
    // reads; these two `profiles` reads are the same defect in the circle half
    // of the same two functions, and closing one group without the other would
    // leave the class open by exactly the shape it was closed for.
    const { data: ownerProfile, error: ownerProfileErr } = await sc
      .from('profiles')
      .select('name, handle, account_status')
      .eq('id', circleOwnerId)
      .maybeSingle();

    if (ownerProfileErr) {
      console.error(
        `syncCircleChatMembers: owner profile read failed for circle ${circleOwnerId}: ` +
          `${errorText(ownerProfileErr)} — refusing to create a thread whose DURABLE title would be a generic guess`,
      );
      return null;
    }
    if (await erasureStarted(sc, circleOwnerId, (ownerProfile as any)?.account_status)) { console.warn(`syncCircleChatMembers: no chat for circle ${circleOwnerId}: its owner is being deleted, or that could not be read`); return null; } // opening the chat would create the one record that stops a deletion which has already started (erasureHolds.ts, circle_chat)
    const title = ownerProfile
      ? `${(ownerProfile as any).name ?? (ownerProfile as any).handle ?? 'Circle'}'s Trusted Circle`
      : 'Trusted Circle';

    const { data: created, error: cErr } = await sc
      .from('message_threads')
      .insert({
        thread_type: 'circle',
        circle_owner_id: circleOwnerId,
        title,
        created_at: now,
        updated_at: now,
      })
      .select('id')
      .single();

    if (cErr || !created) { console.error(`syncCircleChatMembers: thread create failed for circle ${circleOwnerId}: ${cErr ? errorText(cErr) : 'no row'}`); return null; }
    threadId = (created as any).id;
  }

  // 2. Read accepted circle members (owner + members of owner's circle).
  //
  // Same rule as the trip branch: this is the input to step 5, and an
  // unreadable `circle_memberships` read as an empty circle evicts every member
  // but the owner, and a closed row is not opened again by a later sync.
  // Refusing changes nothing and leaves the reconciling to a sync that can see
  // the circle: an eviction by mistake would tell every member that they are
  // not in a circle chat they never left.
  const { data: memberRows, error: memberErr } = await sc
    .from('circle_memberships')
    .select('other_id')
    .eq('user_id', circleOwnerId);

  if (memberErr) {
    console.error(
      `syncCircleChatMembers: circle member read failed for circle ${circleOwnerId}: ${errorText(memberErr)} ` +
        `— refusing to reconcile rather than evicting members this read could not see`,
    );
    return null;
  }

  // 3-5. The rows of the chat.
  const settled = await settleCircleSeats(sc, circleOwnerId, threadId, ((memberRows ?? []) as any[]).map((r) => r.other_id), openedBy);
  if (!settled.ok) { console.error(`syncCircleChatMembers: ${settled.message} (circle ${circleOwnerId})`); return null; }
  return threadId;
}

/**
 * The rows of a circle's chat, for both circle syncs (this file and services/groupChatSync.ts).
 *
 * A closed row stays closed: its owner left the chat, or was removed. It opens again only for `openedBy`, who is opening
 * the chat now, and for somebody who accepted a NEW invitation after the row was closed. A return is a new interval: it
 * starts a new `joined_at`, and the database moves `visible_from_at` (2400, 2966). Open rows keep both.
 *
 * Nobody sits here across a block with the owner. A removal or a block can run between any two statements, so the circle
 * and the blocks are read again after the writes, and who no longer belongs is closed. A removal or a block that comes
 * after that read closes the row itself (closeCircleChatSeat; routes/friends.ts, lib/circleStanding.ts).
 */
export async function settleCircleSeats(
  sc: SupabaseClient, circleOwnerId: string, threadId: string, memberIds: readonly string[], openedBy: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const failed = (what: string, error: { message: string }) => ({ ok: false as const, message: `${what} failed: ${errorText(error)}` });
  const seats = () => sc.from('message_thread_members');

  const { data: rows, error: rowsErr } = await seats().select('user_id, left_at, role, joined_at').eq('thread_id', threadId);
  if (rowsErr) return failed('thread roster read from message_thread_members', rowsErr);
  const rowOf = new Map(((rows ?? []) as any[]).map((m) => [m.user_id as string, m]));
  const open = new Set([...rowOf.values()].filter((m) => m.left_at === null).map((m) => m.user_id as string));
  const may = await maySitInCircleChat(sc, circleOwnerId, [circleOwnerId, ...memberIds], open); // a newcomer must have accepted (lib/circleConsent.ts)
  if (!may.ok) return failed('invitation read', may);

  const now = new Date().toISOString();
  const seated: string[] = [];
  const missing = [...may.ids].filter((id) => !rowOf.has(id));
  if (missing.length > 0) {
    const { data, error } = await seats().upsert( // another sync may have added them since: its row stays as it is
      missing.map((user_id) => ({ thread_id: threadId, user_id, role: 'member', joined_at: now, left_at: null })),
      { onConflict: 'thread_id,user_id', ignoreDuplicates: true },
    ).select('user_id');
    if (error) return failed('member insert', error);
    seated.push(...((data ?? []) as any[]).map((r) => r.user_id as string));
  }
  const closed = [...may.ids].filter((id) => rowOf.has(id) && !open.has(id));
  if (closed.length > 0) {
    const { data: invites, error: invitesErr } = await sc.from('circle_invites').select('recipient_id, responded_at')
      .eq('owner_id', circleOwnerId).eq('status', 'accepted').in('recipient_id', closed);
    if (invitesErr) return failed('invitation read', invitesErr);
    const acceptedAt = new Map(((invites ?? []) as any[]).map((i) => [i.recipient_id as string, Date.parse(i.responded_at)]));
    for (const id of closed) {
      const { left_at } = rowOf.get(id);
      if (id !== openedBy && !(acceptedAt.get(id)! > Date.parse(left_at))) continue;
      const { data, error } = await seats().update({ left_at: null, role: 'member', joined_at: now })
        .eq('thread_id', threadId).eq('user_id', id).eq('left_at', left_at).select('user_id'); // a later exit wins
      if (error) return failed('member restore', error);
      if ((data ?? []).length > 0) seated.push(id);
    }
  }
  const { error: roleErr } = [...open].some((id) => may.ids.has(id) && rowOf.get(id).role !== 'member') // the CHECK refuses 'owner'; the host is circle_owner_id, not a role
    ? await seats().update({ role: 'member' }).eq('thread_id', threadId).in('user_id', [...may.ids]).is('left_at', null) : { error: null };
  if (roleErr) return failed('role update', roleErr);

  // The chat first, then the circle: whoever is closed was in the chat before, and a return since has a new joined_at.
  const { data: inChat, error: inChatErr } = await seats().select('user_id, joined_at').eq('thread_id', threadId).is('left_at', null);
  if (inChatErr) return failed('active-member read from message_thread_members', inChatErr);
  const { data: circle, error: circleErr } = await sc.from('circle_memberships').select('other_id').eq('user_id', circleOwnerId);
  const inCircle = circleErr ? null : await notAcrossABlock(sc, circleOwnerId, [circleOwnerId, ...((circle ?? []) as any[]).map((r) => r.other_id as string)]);
  if (!inCircle?.ok) return failed('second member read from circle_memberships', circleErr ?? { message: inCircle!.message }); const belongs = new Set(inCircle!.ids);
  for (const m of ((inChat ?? []) as any[]).filter((r) => !belongs.has(r.user_id))) {
    const { error } = await seats().update({ left_at: new Date().toISOString() })
      .eq('thread_id', threadId).eq('user_id', m.user_id).eq('joined_at', m.joined_at).is('left_at', null);
    if (error) return failed('member removal', error);
  }

  for (const userId of seated.filter((id) => belongs.has(id))) void publishToThread(sc, threadId, { // Telegraph §13.2, as in the trip branch
    type: 'member.joined', payload: { userId, source: 'circle_sync', circleOwnerId, joinedAt: now },
  });
  return { ok: true };
}

/**
 * Follow-up hotfix (2026-10-24, verifier finding on #797). `message_thread_members.role` is CHECKed to member | admin
 * (production carries the same constraint), and this sync inserted the TRIP role, so a trip's owner ('owner') was
 * refused by the database and every new trip's chat was created without its owner. Telegraph's own rule for a
 * thread's host is `admin` (services/telegraph/groupFormation.ts: "The actor is the group's first admin (its host);
 * everyone else a member"), so a trip owner is the trip thread's admin and every other crew member a member. No new
 * role is invented.
 */
export function tripChatThreadRole(tripRole: string): "admin" | "member" {
  return tripRole === "owner" ? "admin" : "member";
}

/**
 * The same acceptance rule as lib/http.ts requireTripMember: a row with an explicit status other than 'accepted'
 * (invited, declined, removed, left) is not crew. This sync used to select by ROLE alone, so a pending invitee (role
 * 'member', status 'invited') was put into the crew chat before accepting, and a member who left kept access.
 */
export function isAcceptedTripRow(row: { status?: string | null }): boolean {
  return row.status == null || row.status === "accepted";
}

/**
 * fix to #803 (verifier finding 4): the accepted roster with the trip's owner (trips.owner_id) in it as the thread's
 * admin, whether or not the owner has a trip_members row — the same rule as lib/http.ts requireTripMember, which admits
 * the owner by trips.owner_id. Migration 2337 found owners with no membership row; without this they were left out of
 * (or, on a later sync, evicted from) their own trip's chat.
 */
export function withTripOwner<T extends { user_id: string; role: "admin" | "member" }>(accepted: T[], ownerId: string | null): Array<T | { user_id: string; role: "admin" }> {
  if (!ownerId) return accepted;
  const rest = accepted.filter((r) => r.user_id !== ownerId);
  return [{ user_id: ownerId, role: "admin" as const }, ...rest];
}
import { maySitInCircleChat, notAcrossABlock } from './circleConsent.js';

/** For a caller that does not wait: a sync that did not happen rejects, so that `.catch` sees it as well. */
export async function requireCircleChatSync(circleOwnerId: string, sc: SupabaseClient): Promise<string> {
  const threadId = await syncCircleChatMembers(circleOwnerId, sc);
  if (!threadId) throw new Error(`circle chat ${circleOwnerId} was not synced`);
  return threadId;
}

/** The waits before the second, third and fourth attempt. */
const CIRCLE_SYNC_WAITS_MS = [500, 2_000, 8_000];

/**
 * After an acceptance: the sync, repeated a few times when it fails. Nobody else would repeat it, and without it the new
 * member has no chat. Never rejects, and the answer to the person does not wait for it. Each failure is logged.
 */
export async function syncCircleChatSoon(
  circleOwnerId: string, sc: SupabaseClient, log: { error: (fields: object, message: string) => void }, waits: readonly number[] = CIRCLE_SYNC_WAITS_MS,
): Promise<void> {
  await repeatUntilDone(() => requireCircleChatSync(circleOwnerId, sc), waits,
    (err, attempt, attempts) => log.error({ err, circleOwnerId, attempt, attempts }, "syncCircleChatMembers failed"));
}

/** Runs `work` until it does not throw, with these waits between the attempts; `waitFirst`: also before the first one. */
export async function repeatUntilDone(
  work: () => Promise<unknown>, waits: readonly number[], failed: (err: unknown, attempt: number, attempts: number) => void, waitFirst = false,
): Promise<void> {
  const pauses = waitFirst ? [...waits] : [0, ...waits];
  for (const [i, ms] of pauses.entries()) {
    if (ms > 0) await new Promise<void>((done) => { setTimeout(done, ms).unref(); }); // a waiting attempt does not hold a stopping server
    try { await work(); return; } catch (err) { failed(err, i + 1, pauses.length); }
  }
}

/**
 * Closes one person's row in the circle's chat. Reading by thread id asks only for an open row, so a removal must close
 * it itself: a whole sync can fail on somebody else. `closedIn`: the chat in which this call closed an open row.
 */
export async function closeCircleChatSeat(
  sc: SupabaseClient, circleOwnerId: string, userId: string,
): Promise<{ ok: true; closedIn?: string } | { ok: false; error: { message: string } }> {
  const { data: thread, error: threadErr } = await sc.from('message_threads').select('id')
    .eq('circle_owner_id', circleOwnerId).eq('thread_type', 'circle').maybeSingle();
  if (threadErr) return { ok: false, error: threadErr };
  if (!thread) return { ok: true };
  const { data: closed, error } = await sc.from('message_thread_members').update({ left_at: new Date().toISOString() })
    .eq('thread_id', (thread as { id: string }).id).eq('user_id', userId).is('left_at', null).select('user_id'); // an earlier exit keeps its time
  return error ? { ok: false, error } : { ok: true, ...(closed?.length ? { closedIn: (thread as { id: string }).id } : {}) };
}

/**
 * Tells the open phones that somebody is no longer in a chat, as leaving it does (POST /threads/:threadId/leave): the
 * person's own, which still show the chat, and those of the people who are in it. Best effort, and never rejects.
 */
export async function announceDeparture(sc: SupabaseClient, threadId: string, userId: string): Promise<void> {
  publishToUsers([userId], { type: 'member.left', threadId, payload: { userId } });
  await publishToThread(sc, threadId, { type: 'member.left', payload: { userId } }, { excludeUserId: userId });
}

/**
 * The trip's chat in which this person has an open place, asked before they are removed from the trip: the database closes
 * the place together with the membership, so nobody can say afterwards who closed it. Null: there is none, or it could
 * not be read, which is logged and never stops the removal.
 */
export async function openTripChatSeat(sc: SupabaseClient, tripId: string, userId: string): Promise<string | null> {
  try {
    const { data: thread, error: threadErr } = await sc.from('message_threads').select('id').eq('trip_id', tripId).eq('thread_type', 'trip').maybeSingle();
    if (threadErr) throw threadErr;
    return thread && (await hasOpenSeat(sc, (thread as { id: string }).id, userId)) ? (thread as { id: string }).id : null;
  } catch (err) { console.error(`openTripChatSeat: trip ${tripId}: ${errorText(err)} — open phones will not be told`); return null; }
}

/** After the removal and its sync: tells the open phones (announceDeparture) if the place that was open is closed now. Never rejects. */
export async function announceClosedSeat(sc: SupabaseClient, threadId: string | null, userId: string): Promise<void> {
  try { if (threadId && !(await hasOpenSeat(sc, threadId, userId))) await announceDeparture(sc, threadId, userId); }
  catch (err) { console.error(`announceClosedSeat: thread ${threadId}: ${errorText(err)} — open phones were not told`); }
}

async function hasOpenSeat(sc: SupabaseClient, threadId: string, userId: string): Promise<boolean> {
  const { data, error } = await sc.from('message_thread_members').select('user_id').eq('thread_id', threadId).eq('user_id', userId).is('left_at', null).maybeSingle();
  if (error) throw error;
  return !!data;
}

/**
 * The database said no to this one person (guard_trip_chat_access): their place on the trip changed since the crew was
 * read, or, until 4443 is installed, they are a co-host or a viewer. That is no failure of the sync: the others still
 * get their seats, and an open seat stays as it is. Any other error still ends the sync.
 */
export function seatRefused(error: { code?: string; message?: string }, tripId: string): boolean {
  const refused = error.code === 'P0001' && /^Trip chat (membership|organizer) changed/.test(error.message ?? '');
  if (refused) console.warn(`syncTripChatMembers: one seat refused for trip ${tripId}: ${errorText(error)} — going on with the others`);
  return refused;
}

/** One write for several people. The database refuses it as a whole when it refuses one of them; then each person alone. */
export async function writeSeats<T, R, E extends { code?: string; message: string }>(
  tripId: string, people: T[], write: (people: T[]) => PromiseLike<{ data: R[] | null; error: E | null }>,
): Promise<{ data: R[]; error: E | null }> {
  const { data, error } = await write(people);
  if (!error || !seatRefused(error, tripId)) return { data: data ?? [], error };
  const done: R[] = [];
  for (const one of people.length > 1 ? people : []) {
    const alone = await write([one]);
    if (alone.error && !seatRefused(alone.error, tripId)) return { data: done, error: alone.error };
    done.push(...(alone.data ?? []));
  }
  return { data: done, error: null };
}
