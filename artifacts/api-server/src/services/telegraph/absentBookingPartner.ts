/**
 * A message in a booking chat whose other person has used 'Delete for me'.
 *
 * That person is out of the chat, so the ordinary notice reaches nobody and the
 * inbox shows them no row: the message would be lost without a sign. They still
 * have a booking with the sender, so they are told, with the same words as for
 * any message, and the link leads to the booking, where 'Message your Buddy'
 * brings them back into the chat (rab_open_booking_chat, migration 4405).
 *
 * This finds the person. Nobody is found when the booking is over, when somebody
 * else took the person out of the chat, or when either of the two blocked the other.
 * Their own choice for the chat (a mute, a temporary mute, 'mentions only') is asked
 * afterwards, by the reader and the rule of every other member (messageNotifications.ts,
 * and pushRetrySafety.ts for a late push). "unreadable" tells nobody.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isExcluded, readPairExclusion } from "../../lib/exclusionSet.js";

/**
 * The person can still need the chat, and left it himself: every function that
 * takes a Buddy out of a chat (release, withdrawal, replacement, handoff, the end
 * of a plan segment) moves the booking out of these three states as well.
 */
const LIVE_STATUSES = ["scheduled", "confirmed", "in_progress"];

/** In the notice's `metadata`: it went to somebody who is out of the chat, so a late push does not stop at that (pushRetrySafety.ts). */
export const ABSENT_PARTNER = "absent_booking_partner";

export async function absentBookingPartner(
  sc: SupabaseClient, threadId: string, senderId: string,
): Promise<{ userId: string; bookingId: string } | "unreadable" | null> {
  const { data: booking, error } = await sc.from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id")
    .eq("telegraph_thread_id", threadId).in("status", LIVE_STATUSES).maybeSingle();
  if (error) return "unreadable";
  if (!booking) return null;
  const { data: buddy, error: buddyError } = await sc.from("rent_buddy_profiles").select("user_id").eq("id", booking.buddy_id).maybeSingle();
  if (buddyError) return "unreadable";
  if (!buddy?.user_id) return null;
  const other = senderId === booking.traveler_id ? buddy.user_id : senderId === buddy.user_id ? booking.traveler_id : null;
  if (!other) return null;
  const { data: member, error: memberError } = await sc.from("message_thread_members")
    .select("left_at, removed_at").eq("thread_id", threadId).eq("user_id", other).maybeSingle();
  if (memberError) return "unreadable";
  if (!member || member.left_at === null || member.removed_at !== null) return null;
  const pair = await readPairExclusion(sc, senderId, other);
  return !pair.ok ? "unreadable" : isExcluded(pair, other) ? null : { userId: other, bookingId: booking.id };
}
