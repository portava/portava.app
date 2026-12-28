/** Two differences between databases that the suite about table fates knows by name.
 *
 * The measured fates hold for the schema of this repository, and some databases carry an
 * earlier design or one more. Each of these two is accepted only when it is there exactly
 * as written here. Everything else that differs stays a difference. */
import { readFileSync } from 'node:fs';
import type { KnownFate } from '../../lib/deletion/tableFates.js';
import { KEYS_CHECK_PATH, keysCheck, linkOf } from './tableFatesSnapshot.js';
import { personLinks } from './tableFates.js';
import { readSchema } from './syntheticRows.js';

export interface Db { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }> }

/** 2481 is for one of two settings only, and adds the person to a sensing session. Without it the column does not exist. */
export const ISSUER = 'sensing_contribution_sessions.issued_to_profile_id';
const ISSUER_KEY = "  ('sensing_contribution_sessions','issued_to_profile_id','profiles','c')";
/** The design of an awarded stamp, with a few words of its owner (4463). It has no column with a person: it hangs on the stamp. */
export const STYLES: KnownFate = { table: 'passport_stamp_styles', column: 'user_stamp_id', link: 'attached', to: 'user_stamps', outcome: 'gone' };
/** The one key that takes a design along with its stamp. Any other rule, and any other key of the table, is a difference. */
const STYLES_KEY = "  ('passport_stamp_styles','user_stamp_id','user_stamps','c')";

export interface OtherDesigns { withoutIssuer: boolean; styles: boolean }
export async function otherDesigns(db: Db): Promise<OtherDesigns> {
  // Never applied, and not a column that somebody took away: nothing else that 2481 makes is there either, and no ledger names it.
  const { rows: [found] } = await db.query(`SELECT to_regclass('public.passport_stamp_styles') IS NOT NULL AS styles,
    to_regclass('public.sensing_contribution_sessions') IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.sensing_contribution_sessions') AND attname='issued_to_profile_id' AND NOT attisdropped)
    AND NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname IN ('sensing_contribution_sessions_issuer_fk','sensing_contribution_sessions_option_a_check'))
    AND to_regclass('public.sensing_contribution_sessions_issuer_idx') IS NULL
    AND NOT EXISTS(SELECT 1 FROM pg_proc WHERE proname='revoke_sensing_sessions_for_profile')
    AND NOT EXISTS(SELECT 1 FROM public.schema_migration_ledger WHERE filename='2481_sensing_sessions_option_a_issuer.sql') AS "withoutIssuer"`);
  return found;
}
/** What the file says, as far as it can be true here. */
export const fatesHere = (file: readonly KnownFate[], { withoutIssuer }: OtherDesigns) => file.filter(fate => !(withoutIssuer && fate.link === 'own' && linkOf(fate) === ISSUER));

/** Columns that can name a person: here and not in the file, or in the file and not here. */
export async function columnsThatDiffer(db: Db, file: readonly KnownFate[]): Promise<{ live: string[]; more: string[]; gone: string[] }> {
  const live = personLinks(await readSchema(db as any)).map(({ table, column }) => `${table.replace(/^public\./, '')}.${column}`);
  const own = fatesHere(file, await otherDesigns(db)).filter(({ link }) => link === 'own').map(linkOf);
  return { live, more: live.filter(column => !own.includes(column)), gone: own.filter(column => !live.includes(column)) };
}

const OPENS = 'WITH measured(child,columns,parent,rule) AS (VALUES\n', CLOSES = '\n), live AS (';
const keysOf = (text: string) => text.slice(text.indexOf(OPENS) + OPENS.length, text.indexOf(CLOSES)).split(',\n');
/** Keys that a deletion follows: + here and not in the file, - in the file and not here. Empty only when both texts are the same to the letter. */
export async function keysThatDiffer(db: Db): Promise<string[]> {
  const file = readFileSync(KEYS_CHECK_PATH, 'utf8'), { withoutIssuer, styles } = await otherDesigns(db);
  const keys = [...keysOf(file).filter(key => !(withoutIssuer && key === ISSUER_KEY)), ...(styles ? [STYLES_KEY] : [])];
  const wanted = withoutIssuer || styles ? file.replace(keysOf(file).join(',\n'), () => keys.sort((a, b) => (a < b ? -1 : 1)).join(',\n')) : file;
  const here = await keysCheck(db); if (here === wanted) return [];
  const now = keysOf(here), differs = [...now.filter(key => !keys.includes(key)).map(key => `+${key.trim()}`), ...keys.filter(key => !now.includes(key)).map(key => `-${key.trim()}`)];
  return differs.length > 0 ? differs : ['the text around the keys, or their order'];
}
