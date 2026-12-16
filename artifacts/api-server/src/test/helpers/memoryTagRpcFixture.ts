/** These route fixtures use recipients with the default tagging policy. The
 * relation and privacy cases run against PostgreSQL in memoryKernelParticipants. */
export function memoryTagRpcFixture(from: (table: string) => any) {
  return async (name: string, args: Record<string, any>) => {
    if (name === "memory_tag_approval_allowed" || name === "memory_tag_notice_allowed") return { data: true, error: null };
    if (name === "memory_tag_recipients") return { data: args.p_candidates, error: null };
    if (name === "memory_invite_participants") {
      const invited = args.p_candidates as string[];
      const rows = invited.map(tagged_user_id => ({ memory_id: args.p_memory_id, tagged_user_id, status: "pending" }));
      const { error } = await from("memory_tags").insert(rows);
      return { data: error ? null : invited, error };
    }
    return { data: null, error: { message: "Unknown RPC in Memory fixture" } };
  };
}
