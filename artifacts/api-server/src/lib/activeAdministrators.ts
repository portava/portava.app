/**
 * The administrator accounts that can do something about a report today.
 *
 * The role alone is not enough: `profiles.role` stays 'admin' when an account is
 * deleted, deactivated, banned or suspended. The role and the account's state
 * come from ONE read, so they cannot be from two different moments.
 *
 * Throws when the state cannot be read: an unknown state is neither "active"
 * nor "nobody", and the caller has to try again.
 */
import { ACCOUNT_STATE_GATE_SELECT, isRestrictionRowInForce } from "./accountStateGate.js";

export async function activeAdministrators(sc: any, nowMs: number = Date.now()): Promise<{ active: string[]; withRole: number }> {
  const { data, error } = await sc.from("profiles").select(`id, ${ACCOUNT_STATE_GATE_SELECT}`).eq("role", "admin");
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("the administrators: not a row list");
  const active = data.filter((a: any) => {
    if (!Array.isArray(a.user_account_states)) throw new Error("the administrators: the state of an account is missing");
    return (a.account_status ?? "active") === "active"
      && !a.user_account_states.some((s: any) => s.state !== "active" && isRestrictionRowInForce(s.expires_at, nowMs));
  });
  return { active: active.map((a: any) => a.id as string), withRole: data.length };
}
