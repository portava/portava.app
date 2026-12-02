import { scopedSchemaQuery } from "../../lib/capability/scopedSchemaQuery.js";
import { publicTagRecipientIds } from "../tagging/tagDisplayEligibility.js";

interface NoticeClient {
  from(table: string): any;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** Migration 4046 dismisses removed tags and guards both new and historical
 * notices. A null Memory cannot authorize a notice, even for an eligible viewer. */
export async function canReadMemoryTagNotices(sc: NoticeClient, viewerId: string): Promise<boolean> {
  if (!(await publicTagRecipientIds(sc, [viewerId])).has(viewerId)) return false;
  const { data, error } = await scopedSchemaQuery("memoryTagInvites", () =>
    sc.rpc("memory_tag_notice_allowed", { p_recipient: viewerId, p_memory_id: null }));
  return !error && data === false;
}
