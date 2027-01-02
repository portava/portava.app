/**
 * The other timed locations of one person that still run in one chat.
 *
 * A share whose answer was lost can be in the chat without its sender knowing,
 * and the next one is then a second share beside it. Every running share is a
 * message of its own, and it ends with its time or when the message is deleted.
 * So the answer to a timed location names the others, and the app offers to end them.
 */
import { endOf } from "./messageIdentity.js";
import { MAX_LOCATION_SHARE_HOURS, parseKindEnvelope } from "./messageKinds.js";

export interface RunningShare {
  id: string;
  label: string;
  expiresAt: string;
}

const SCAN_LIMIT = 100;

/** The sender's own running shares except `exceptId`, newest first. Null: they could not be read, which is not "none". */
export async function otherRunningShares(
  sc: any,
  of: { threadId: string; senderId: string; exceptId: string; nowMs: number },
  onError: (err: unknown) => void,
): Promise<RunningShare[] | null> {
  try {
    const { data, error } = await sc
      .from("messages")
      .select("id, msg_type, body, created_at")
      .eq("thread_id", of.threadId)
      .eq("sender_id", of.senderId)
      .eq("msg_type", "location")
      .is("deleted_at", null)
      .gte("created_at", new Date(of.nowMs - MAX_LOCATION_SHARE_HOURS * 3600_000).toISOString()) // none can run longer
      .order("created_at", { ascending: false })
      .limit(SCAN_LIMIT);
    if (error) { onError(error); return null; }
    return ((data as Array<{ id: string; msg_type: string; body: string | null }> | null) ?? []).flatMap((row) => {
      const payload = parseKindEnvelope(row.msg_type, row.body)?.payload as { label?: unknown; expiresAt?: string } | undefined;
      const ends = endOf(payload);
      return ends !== null && ends > of.nowMs && String(row.id) !== of.exceptId
        ? [{ id: String(row.id), label: String(payload!.label ?? ""), expiresAt: payload!.expiresAt! }] : [];
    });
  } catch (err) {
    onError(err);
    return null;
  }
}
