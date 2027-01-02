/**
 * Whose highlights, stories and memories are closed to other people because of
 * the owner's account.
 *
 * What somebody published who is now banned, suspended, deactivated or on the
 * way out is shown to nobody else, at any door: the lists, the page, the
 * actions, the picture, the preview in a collection, the card in a chat. It is
 * the state of NOW, read each time and written nowhere, so everything is back
 * by itself when the restriction ends.
 *
 * The rule is the one of `resolveAccountRestriction` (lib/accountStateGate.ts),
 * over the same select, for all owners of a page in one read. Posts ask the
 * same in lib/postAuthorAudience.ts and add the private-profile rule there;
 * highlights, stories and memories have an audience of their own and do not
 * take that rule.
 *
 * AN ACCOUNT THAT CANNOT BE READ closes what it decides, and only that, and is
 * logged: "not read" is never "no ban". On the real database that includes an
 * owner without a profile: `owner_id` of a story or a memory names the sign-in
 * account, not the profile. Only an injected test double, which
 * lib/supabase.ts never records, may leave the profile or its restrictions out.
 *
 * The caller is never asked about: an owner keeps seeing their own. `null` is a
 * reader who is not signed in.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACCOUNT_STATE_GATE_SELECT, pickRestriction } from "./accountStateGate.js";
import { BLOCK_AMONG_CHUNK } from "./exclusionSet.js";
import { logger } from "./logger.js";
import { isPostgrestBackedClient } from "./supabase.js";

export type OwnerRefusal =
  | "owner_unreadable" // the account could not be read — withheld
  | "owner_inactive";  // banned, suspended, deactivated, or being deleted

type Log = { error: (obj: unknown, msg: string) => void };
type AccountRow = { id: string; account_status?: string | null; user_account_states?: unknown };

/** The accounts of up to BLOCK_AMONG_CHUNK owners, or why there is no answer. Never rejects. */
async function readAccounts(
  sc: SupabaseClient, ids: string[],
): Promise<{ ok: true; byId: Map<string, AccountRow> } | { ok: false; reason: unknown }> {
  try {
    const { data, error } = await sc.from("profiles").select(`id, ${ACCOUNT_STATE_GATE_SELECT}`).in("id", ids);
    if (error) return { ok: false, reason: error };
    if (!Array.isArray(data)) return { ok: false, reason: "profiles read answered something other than a row list" };
    return { ok: true, byId: new Map((data as unknown as AccountRow[]).map((row) => [row.id, row])) };
  } catch (err) {
    return { ok: false, reason: err };
  }
}

function refusalOf(account: AccountRow | undefined, realDatabase: boolean, nowMs: number): OwnerRefusal | null {
  if (!account) return realDatabase ? "owner_unreadable" : null;
  if ((account.account_status ?? "active") !== "active") return "owner_inactive";
  const states = account.user_account_states;
  if (states === undefined && !realDatabase) return null;
  if (!Array.isArray(states)) return "owner_unreadable";
  return pickRestriction(states, nowMs).kind === "none" ? null : "owner_inactive";
}

/**
 * The owners among `ownerIds` whose content `viewerId` may not see, and why.
 * An owner who is not in the answer is fine.
 *
 * One read for a page. Past BLOCK_AMONG_CHUNK owners it is one per that many, so
 * that no list outgrows a URL and no answer is cut at the server's row limit.
 */
export async function refusedOwners(
  sc: SupabaseClient | null, viewerId: string | null, ownerIds: readonly string[], log: Log | undefined, where: string,
): Promise<ReadonlyMap<string, OwnerRefusal>> {
  return (await judgeOwners(sc, viewerId, ownerIds, log, where)).refused;
}

/** `readFailed`: a read gave no answer at all. One account that came back broken is refused alone and does not set it. */
async function judgeOwners(
  sc: SupabaseClient | null, viewerId: string | null, ownerIds: readonly string[], log: Log | undefined, where: string,
): Promise<{ refused: ReadonlyMap<string, OwnerRefusal>; readFailed: boolean }> {
  const refused = new Map<string, OwnerRefusal>();
  let readFailed = false;
  const owners = [...new Set(ownerIds)].filter((id) => id !== viewerId);
  const parts: string[][] = [];
  for (let i = 0; i < owners.length; i += BLOCK_AMONG_CHUNK) parts.push(owners.slice(i, i + BLOCK_AMONG_CHUNK));

  const nowMs = Date.now();
  const realDatabase = isPostgrestBackedClient(sc);
  let reason: unknown = "an account came back without its restrictions, or not at all";
  await Promise.all(parts.map(async (ids) => {
    const read = sc ? await readAccounts(sc, ids) : { ok: false as const, reason: "no service client" };
    if (!read.ok) { reason = read.reason; readFailed = true; }
    for (const id of ids) {
      const refusal = read.ok ? refusalOf(read.byId.get(id), realDatabase, nowMs) : "owner_unreadable";
      if (refusal) refused.set(id, refusal);
    }
  }));

  const unreadable = [...refused.values()].filter((r) => r === "owner_unreadable").length;
  if (unreadable > 0) {
    (log ?? logger).error({ err: reason, owners: unreadable, where }, "the account of an owner could not be read — what they published is withheld");
  }
  return { refused, readFailed };
}

/** The rows of a list whose owner's account does not close them, in the order they came. */
export async function withoutRefusedOwners<T extends { owner_id: string }>(
  sc: SupabaseClient | null, viewerId: string, rows: T[], log: Log | undefined, where: string,
): Promise<T[]> {
  const refused = await refusedOwners(sc, viewerId, rows.map((r) => r.owner_id), log, where);
  return refused.size === 0 ? rows : rows.filter((r) => !refused.has(r.owner_id));
}

/**
 * One page's owners, asked together, for a rule that judges row by row.
 *
 * `isOpen` is true for the caller and for an owner who was asked about and is
 * not refused. An owner nobody asked about is closed, so a page that forgets
 * one shows too little and never too much.
 */
export interface AskedOwners {
  readonly refused: ReadonlyMap<string, OwnerRefusal>;
  /** The accounts could not be read: the page cannot say "there is nothing". One broken account closes only itself. */
  readonly unreadable: boolean;
  isOpen(ownerId: string): boolean;
}

export async function askOwners(
  sc: SupabaseClient | null, viewerId: string | null, ownerIds: readonly string[], log: Log | undefined, where: string,
): Promise<AskedOwners> {
  const { refused, readFailed } = await judgeOwners(sc, viewerId, ownerIds, log, where);
  const asked = new Set(ownerIds);
  return {
    refused,
    unreadable: readFailed,
    isOpen: (ownerId) => ownerId === viewerId || (asked.has(ownerId) && !refused.has(ownerId)),
  };
}
