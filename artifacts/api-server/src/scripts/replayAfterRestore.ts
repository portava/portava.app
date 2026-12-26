/** After a backup of the database was restored: does again what the log of the server says about the five planned countries.
 *
 *   node --import tsx/esm src/scripts/replayAfterRestore.ts <file with lines of the log>          says what it would do
 *   node --import tsx/esm src/scripts/replayAfterRestore.ts <file with lines of the log> --do-it  does it
 *
 * A case or a restriction that had ended ends again, and an accepted objection counts again. Records are taken out again only while
 * the retention is switched on, and the database asks everything once more for each of them. It switches nothing on.
 * Without --do-it no database is asked. */
import { readFileSync } from 'node:fs';
import type { RestoreLine } from '../services/retention/retentionPlan.js';

/** The lines among everything else that a log holds. Anything that is not complete is left out and counted. */
export function restoreLinesIn(text: string): { lines: RestoreLine[]; broken: number } {
  const lines: RestoreLine[] = []; let broken = 0;
  for (const row of text.split('\n')) {
    if (!row.includes('"restoreLine"')) continue;
    try { const { restoreLine: line } = JSON.parse(row.slice(row.indexOf('{'))); if ([line?.table, line?.id, line?.action, line?.at].every(part => typeof part === 'string' && part !== '')) lines.push({ table: line.table, id: line.id, action: line.action, at: line.at }); else broken++; } catch { broken++; }
  }
  return { lines, broken };
}
if (process.argv[1]?.endsWith('replayAfterRestore.ts')) {
  const file = process.argv[2]; if (!file) { console.error('Name the file with the lines of the log.'); process.exit(2); }
  const { lines, broken } = restoreLinesIn(readFileSync(file, 'utf8')), kinds: Record<string, number> = {}; for (const line of lines) kinds[`${line.table}.${line.action}`] = (kinds[`${line.table}.${line.action}`] ?? 0) + 1;
  console.log(JSON.stringify({ lines: lines.length, broken, kinds }, null, 2));
  if (!process.argv.includes('--do-it')) { console.log('Nothing was done. Add --do-it to do it on the restored database.'); process.exit(broken > 0 ? 1 : 0); }
  const { getServiceClient } = await import('../lib/supabase.js'), { replayAfterRestore } = await import('../services/retention/retentionPlan.js'), sc = getServiceClient(); if (!sc) { console.error('No database is configured.'); process.exit(2); }
  const done = await replayAfterRestore(sc, lines); console.log(JSON.stringify(done, null, 2)); process.exit(done.failed + done.unreadable.length + broken > 0 ? 1 : 0);
}
