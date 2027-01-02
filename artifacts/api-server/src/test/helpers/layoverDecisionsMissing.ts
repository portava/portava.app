/**
 * What a database without 4477 and 4490 answers when the server asks one of its functions: there is no such function. The server then
 * looks and writes by itself, which is what the doubles model. db/layoverDecisions.db.test.ts runs both ways on PostgreSQL.
 */
const FUNCTIONS = ["layover_session_start", "layover_plan_stop_write", "layover_disruption_record", "layover_disruption_move", "layover_safe_return_link_next"];
export function withoutLayoverDecisions(fn: string): Promise<{ data: null; error: { code: string; message: string } }> | null {
  return FUNCTIONS.includes(fn) ? Promise.resolve({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` } }) : null;
}
