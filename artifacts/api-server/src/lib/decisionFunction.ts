/**
 * One decision that the database holds in one function (migration 4484). A database without the function, or a schema cache
 * that does not know it yet, answers `null`: the caller then stores its steps one after another, as before 4484.
 */
export async function callDecision(sc: any, name: string, args: Record<string, unknown>): Promise<{ data: any; error: any } | null> {
  if (typeof sc?.rpc !== "function") return null;
  const { data, error } = (await sc.rpc(name, args)) ?? {};
  if (error) return error.code === "PGRST202" || error.code === "42883" ? null : { data: null, error };
  return data === null || data === undefined ? null : { data, error: null };
}
