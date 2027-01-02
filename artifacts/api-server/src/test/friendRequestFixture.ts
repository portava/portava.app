/** Small transport double of friend_request_decide (4469) for clients that keep their rows in arrays. Locks, grants,
 * the triggers and what is stored together are exercised against PostgreSQL in db/friendRequestDecisions.db.test.ts. */
import { randomUUID } from "node:crypto";

type Row = Record<string, any>;
type Tables = Record<string, any>;
interface Args { p_actor: string; p_other: string; p_action: string; p_request: string | null; p_seen_status: string | null; p_seen_at: string | null }
interface Options {
  /** The error with which writing to this table fails, or nothing. As in one transaction, nothing is stored then. */
  failWrite?: (table: string) => unknown;
}

/** `rpc` of such a client; other functions go to `next`. The rows are read from `tables` at the time of the call. */
export function friendRequestFixture(tables: Tables, { failWrite }: Options = {}, next?: (name: string, args: any) => any) {
  return async (name: string, args: any): Promise<{ data: any; error: any }> => {
    if (name !== "friend_request_decide") return next ? next(name, args) : { data: null, error: { code: "PGRST202", message: `no function ${name}` } };
    const { p_actor: actor, p_other: other, p_action: action, p_request: request, p_seen_status, p_seen_at } = args as Args;
    const of = (table: string): Row[] => (tables[table] ??= []);
    const between = (r: Row, x: string, y: string) => (r[x] === actor && r[y] === other) || (r[x] === other && r[y] === actor);
    const now = new Date().toISOString();
    const say = (result: string, changed: boolean, more: Row = {}) => ({ data: { result, changed, ...more }, error: null });
    const failed = (...written: string[]) => { for (const t of written) { const error = failWrite?.(t); if (error) return { data: null, error }; } return null; };

    if (of("blocks").some((r) => between(r, "blocker_id", "blocked_id"))) return say("blocked", false);
    const friends = of("user_friendships").some((r) => between(r, "user_a", "user_b"));
    const mine = of("friend_requests").find((r) => r.requester_id === actor && r.recipient_id === other);
    const theirs = of("friend_requests").find((r) => r.requester_id === other && r.recipient_id === actor);
    let row: Row | undefined;
    if (action === "ask") {
      if (friends) return say("friends", false, { request: (mine ?? theirs)?.id });
      if (theirs?.status === "pending") row = theirs;
      else if (mine?.status === "pending") return say("pending", false, { request: mine.id });
      else if (mine && (mine.status !== p_seen_status || (mine.updated_at ?? null) !== p_seen_at)) return say("answered", false, { request: mine.id, status: mine.status });
      else if (of("user_interaction_cooldowns").some((r) => r.user_id === actor && r.target_user_id === other && r.cooldown_type === "friend_request" && (!r.expires_at || r.expires_at > now))) return say("paused", false);
      else {
        const error = failed("friend_requests");
        if (error) return error;
        if (!mine) {
          const id = randomUUID();
          of("friend_requests").push({ id, requester_id: actor, recipient_id: other, status: "pending", created_at: now, responded_at: null, updated_at: null });
          return say("pending", true, { request: id, how: "created" });
        }
        const how = mine.status === "accepted" || (mine.status === "cancelled" && mine.responded_at < mine.updated_at) ? "anew" : "again";
        Object.assign(mine, { status: "pending", responded_at: null, updated_at: now }, how === "anew" ? { created_at: now } : {});
        return say("pending", true, { request: mine.id, how });
      }
    } else {
      row = action === "cancel" ? mine : theirs;
      if (!row || row.id !== request) return say("not_found", false);
      if (row.status !== "pending") return say("answered", false, { request: row.id, status: row.status });
    }
    const error = action === "cancel" || action === "decline" ? failed("friend_requests") : failed("friend_requests", "user_friendships");
    if (error) return error;
    const answered = { responded_at: now, updated_at: now };
    if (action === "cancel" || action === "decline") {
      const status = action === "cancel" ? "cancelled" : "declined";
      Object.assign(row, { status, ...answered });
      if (action === "cancel") return say(status, true, { request: row.id });
      const paused = !failWrite?.("user_interaction_cooldowns");
      if (paused) of("user_interaction_cooldowns").push({ user_id: other, target_user_id: actor, cooldown_type: "friend_request", expires_at: new Date(Date.now() + 24 * 3600_000).toISOString() });
      return say(status, true, { request: row.id, paused });
    }
    if (!friends) of("user_friendships").push({ user_a: actor < other ? actor : other, user_b: actor < other ? other : actor, accepted_request_id: row.id, created_at: now });
    for (const r of of("friend_requests")) if (between(r, "requester_id", "recipient_id") && r.status === "pending") Object.assign(r, { status: "accepted", ...answered });
    return say("friends", !friends, { request: row.id });
  };
}
