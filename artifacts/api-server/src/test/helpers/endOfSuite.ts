/** How a database suite ends. Not a test file. */

export interface OpenSession { application_name: string; state: string }

/** Every step runs, also after one that failed, and the hook fails with what went wrong. */
export async function everyStep(...steps: Array<() => unknown>): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) try { await step(); } catch (error) { errors.push(error); }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, `${errors.length} steps of the clean-up failed: ${errors.map(error => (error as Error)?.message ?? String(error)).join('; ')}`);
}

/** A pool says it has ended before the server has let its sessions go. Waits for those of this suite, on the database of
 * the asking connection only. One that stays fails the suite here: a forced drop of the database would end it unseen. */
export async function sessionsEnded(ask: (sql: string) => Promise<OpenSession[]>, prefix: string, within = 5_000): Promise<void> {
  if (!/^[\w-]+$/.test(prefix)) throw new Error(`Not a session name: ${prefix}`);
  for (const end = Date.now() + within; ;) {
    const open = await ask(`SELECT application_name, coalesce(state,'unknown') AS state FROM pg_stat_activity WHERE datname=current_database() AND starts_with(application_name,'${prefix}') ORDER BY pid`);
    if (!open.length) return;
    if (Date.now() >= end) throw new Error(`${open.length} database session(s) still connected after ${within} ms: ${open.map(({ application_name, state }) => `${application_name} (${state})`).join(', ')}`);
    await new Promise(done => setTimeout(done, 100));
  }
}
