/** The functions that may be called this way. */
export type Decision = "answer_intel_claim"
  | "copy_profile_visibility"
  | "create_event_passport_share"
  | "rab_decide_application"
  | "replace_stamp_showcase"
  | "settle_push_token"
  | "stop_event_passport_share";

/**
 * One decision that the database holds in one function (migrations 4484 and 4485). A database without the function, or a
 * schema cache that does not know it yet, answers `null`: the caller then stores its steps one after another, as before.
 */
export async function callDecision(sc: any, name: Decision, args: Record<string, unknown>): Promise<{ data: any; error: any } | null> {
  if (typeof sc?.rpc !== "function") return null;
  // Written out, so that this list is closed and the checks of the source can read every name that is asked for here.
  const fn = name === "answer_intel_claim" ? "answer_intel_claim"
    : name === "copy_profile_visibility" ? "copy_profile_visibility"
    : name === "create_event_passport_share" ? "create_event_passport_share"
    : name === "rab_decide_application" ? "rab_decide_application"
    : name === "replace_stamp_showcase" ? "replace_stamp_showcase"
    : name === "settle_push_token" ? "settle_push_token"
    : "stop_event_passport_share";
  const { data, error } = (await sc.rpc(fn, args)) ?? {};
  if (error) return error.code === "PGRST202" || error.code === "42883" ? null : { data: null, error };
  return data === null || data === undefined ? null : { data, error: null };
}
