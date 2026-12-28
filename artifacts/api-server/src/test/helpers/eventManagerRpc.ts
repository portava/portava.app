/**
 * Bridge existing row-based test clients to 4358's service call. Keep their
 * filters, injected failures, row changes and write logs. PostgreSQL tests
 * exercise serialization and authority, which these single-request fakes cannot.
 */
import assert from "node:assert/strict";

export function installEventManagerRpc(client: any, actor: string) {
  const other = client.rpc?.bind(client);
  client.rpc = async (name: string, args: Record<string, string | null>) => {
    if (name === "event_remove_cohost") {
      assert.equal(args.p_actor_id, actor);
      const scoped = (table: string) => client.from(table).delete().eq("event_id", args.p_event_id).eq("user_id", args.p_user_id);
      const rights = await scoped("event_cohosts");
      if (rights.error) return { data: null, error: rights.error };
      const role = await scoped("event_roles").eq("role", "co_host");
      return { data: role.error ? null : true, error: role.error };
    }
    // These clients have the tables only, as a store before 4470: the server then writes by itself.
    if (["leave_event", "seat_approved_guest", "queue_approved_guest"].includes(name)) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
    if (name !== "event_manage_rsvp") {
      if (other) return other(name, args);
      throw new Error("Unhandled RPC: " + name);
    }
    assert.equal(args.p_actor_id, actor);
    const { p_action: action, p_user_id: user_id, p_event_id: event_id, p_status: status } = args;
    assert.ok(user_id && event_id);
    const rsvps = () => client.from("event_rsvps");
    if (action === "status") {
      assert.ok(status);
      const { error } = await rsvps().upsert({ event_id, user_id, status, updated_at: new Date().toISOString() }, { onConflict: "event_id,user_id" });
      return { data: error ? null : { action, status }, error };
    }
    assert.equal(action, "remove");
    assert.equal(status, null);
    const prior = await rsvps().select("status").eq("event_id", event_id).eq("user_id", user_id).maybeSingle();
    if (prior.error) return { data: null, error: { code: "55P03", message: "status unavailable" } };
    const { error } = await rsvps().delete().eq("event_id", event_id).eq("user_id", user_id);
    return { data: error ? null : { action, removed: !!prior.data, prior_status: prior.data?.status ?? null }, error };
  };
  return client;
}
