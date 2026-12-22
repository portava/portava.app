/** Which columns hold a person's id without a key that ends with the person.
 *
 * Deleting an account ends with the Auth identity, and the database then follows
 * every foreign key to it. A column without one keeps the id for good, unless the
 * deletion clears it by hand. schemaFacts reads the baseline dump only, so a table
 * from a later migration was seen when somebody registered it, and not otherwise.
 * This one replays the migrations over the dump as well, as far as tables, columns
 * and keys go. DDL inside a DO block or an EXECUTE counts as if it always ran.
 *
 * test/db/accountDeletionInterruption.db.test.ts compares the result with the live
 * schema, so a form of DDL that is not read here fails there. An id inside jsonb,
 * or in a column with another kind of name, is not seen by either. */
import { readdirSync, readFileSync } from 'node:fs';
import { splitStatements, stripSqlComments } from '../../scripts/lib/canonicalSchema.js';

/** The first migration the baseline dump lacks (scripts/local-db/up.sh says the same). */
export const FIRST_AFTER_BASELINE = '2093';

/** Words that stand for a person in the name of a column. */
export const PERSON_COLUMN = /(^|_)(user|users|actor|owner|author|admin|moderator|reviewer|requester|recipient|sender|host|cohosts|buddy|buddies|traveler|traveller|viewer|profile|follower|following|blocker|blocked|reporter|creator|member|members|assignee|guest|participant|invitee|inviter|payer|payers|person|people|organizer|coordinator|sponsor|candidate|publisher|issuer|forwarder|editor|appellant|attendees|principal|subject|consented|seen|hidden|leaver|staff|operator|successor)(_|$)|_by$/;
const ID = /^uuid\b/i, TEXT = /^(?:text|character varying|varchar)\b/i, TEXT_ID = /_(?:ids?|key)$/;
/** 3002 and 3003 look up the key of these and drop it by the name they found. */
const DROPPED_BY_LOOKUP = ['observations', 'confirmations', 'evidence', 'presence_verifications', 'attributions', 'scoped_trust'].map(table => `intel_${table}`);

interface Table { columns: Map<string, string>; keys: Map<string, { columns: string[] }> }
export interface PersonColumn { table: string; column: string; type: string }

const name = (text: string) => text.replace(/"/g, '').replace(/^public\./i, '');
/** The parts of a list at its own level: commas inside brackets or quotes stay. */
function parts(body: string): string[] {
  const out: string[] = []; let depth = 0, quoted = false, from = 0;
  for (let at = 0; at < body.length; at++) {
    const char = body[at];
    if (char === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) { out.push(body.slice(from, at)); from = at + 1; }
  }
  return [...out, body.slice(from)].map(part => part.trim()).filter(Boolean);
}
/** What stands between a bracket and the one that closes it. */
function inside(text: string, open: number): string | null {
  let depth = 0, quoted = false;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "'") quoted = !quoted;
    if (quoted) continue;
    if (text[at] === '(') depth++;
    else if (text[at] === ')' && --depth === 0) return text.slice(open + 1, at);
  }
  return null;
}

const NAME = '((?:"?\\w+"?\\.)?"?\\w+"?)';
const CREATE = new RegExp(`^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s*\\(`, 'i');
const ALTER = new RegExp(`^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${NAME}\\s+([\\s\\S]*)$`, 'i');
const DROP = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?\s*$/i;
const REFERENCES = /\bREFERENCES\s/i;
const TABLE_KEY = new RegExp(`^(?:CONSTRAINT\\s+"?(\\w+)"?\\s+)?FOREIGN\\s+KEY\\s*\\(([^)]*)\\)\\s*REFERENCES\\b`, 'i');
const NOT_A_COLUMN = /^(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE|LIKE|PARTITION)\b/i;

/** Every statement that can change a table, in order, also from DO blocks and EXECUTE. */
function* statementsOf(sql: string): Generator<string> {
  for (const statement of splitStatements(stripSqlComments(sql))) {
    const text = statement.trim(), block = /^DO\s+(?:LANGUAGE\s+\w+\s+)?(\$\w*\$)([\s\S]*)\1/i.exec(text);
    if (!block) { yield text; continue; }
    // A block holds its statements after BEGIN, THEN, LOOP or ELSE, or as text it executes.
    for (const inner of splitStatements(block[2]!)) for (const found of inner.matchAll(/(?:CREATE\s+(?:UNLOGGED\s+)?TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b[\s\S]*/gi)) yield found[0].replace(/''/g, "'").replace(/'\s*(?:USING[\s\S]*|,[^']*|\))?$/, '').trim();
  }
}

/** Table, columns and keys after the dump and the given migrations, in this order. */
export function replayTables(sources: readonly string[]): Map<string, Table> {
  const tables = new Map<string, Table>();
  const key = (table: Table, columns: string[], label?: string) => table.keys.set(label ?? `(${columns.join()})#${table.keys.size}`, { columns });
  const column = (table: Table, owner: string, part: string) => {
    const [, title, type] = /^"?(\w+)"?\s+([\s\S]+)$/.exec(part) ?? []; if (!title) return;
    if (table.columns.has(title)) return;
    table.columns.set(title, type!); if (REFERENCES.test(type!)) key(table, [title], /\bCONSTRAINT\s+"?(\w+)"?\s+REFERENCES/i.exec(type!)?.[1] ?? `${owner}_${title}_fkey`);
  };
  for (const source of sources) for (const statement of statementsOf(source)) {
    const created = CREATE.exec(statement);
    if (created) {
      if (/^\w+\./.test(created[1]!.replace(/"/g, '')) && !/^"?public"?\./i.test(created[1]!)) continue;
      const owner = name(created[1]!), body = inside(statement, created[0].length - 1); if (body === null || tables.has(owner)) continue;
      const table: Table = { columns: new Map(), keys: new Map() }; tables.set(owner, table);
      for (const part of parts(body)) { const own = TABLE_KEY.exec(part); if (own) key(table, own[2]!.split(',').map(text => name(text.trim())), own[1]); else if (!NOT_A_COLUMN.test(part)) column(table, owner, part); }
      continue;
    }
    const dropped = DROP.exec(statement); if (dropped) { for (const each of dropped[1]!.split(',')) tables.delete(name(each.trim())); continue; }
    const altered = ALTER.exec(statement); if (!altered) continue;
    const owner = name(altered[1]!), table = tables.get(owner); if (!table) continue;
    const renamed = /^RENAME\s+TO\s+"?(\w+)"?/i.exec(altered[2]!); if (renamed) { tables.delete(owner); tables.set(renamed[1]!, table); continue; }
    const moved = /^RENAME\s+(?:COLUMN\s+)?"?(\w+)"?\s+TO\s+"?(\w+)"?/i.exec(altered[2]!);
    if (moved) { const type = table.columns.get(moved[1]!); if (type) { table.columns.delete(moved[1]!); table.columns.set(moved[2]!, type); for (const each of table.keys.values()) each.columns = each.columns.map(title => title === moved[1] ? moved[2]! : title); } continue; }
    for (const part of parts(altered[2]!)) {
      const own = TABLE_KEY.exec(part.replace(/^ADD\s+/i, '')), gone = /^DROP\s+(COLUMN|CONSTRAINT)\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?/i.exec(part), typed = /^ALTER\s+(?:COLUMN\s+)?"?(\w+)"?\s+(?:SET\s+DATA\s+)?TYPE\s+([\s\S]+)$/i.exec(part);
      if (/^ADD\b/i.test(part) && own) key(table, own[2]!.split(',').map(text => name(text.trim())), own[1]);
      else if (gone?.[1]!.toUpperCase() === 'COLUMN') { table.columns.delete(gone[2]!); for (const [label, each] of table.keys) if (each.columns.includes(gone[2]!)) table.keys.delete(label); }
      else if (gone) table.keys.delete(gone[2]!);
      else if (typed && table.columns.has(typed[1]!)) table.columns.set(typed[1]!, typed[2]!);
      else if (/^ADD\b/i.test(part) && !NOT_A_COLUMN.test(part.replace(/^ADD\s+/i, ''))) column(table, owner, part.replace(/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?/i, ''));
    }
  }
  for (const table of DROPPED_BY_LOOKUP) for (const [label, each] of tables.get(table)?.keys ?? []) if (each.columns.includes('actor_id')) tables.get(table)!.keys.delete(label);
  return tables;
}

/** The columns named after a person that no key to the person or to another row covers. */
export function unkeyedPersonColumns(tables: Map<string, Table>): PersonColumn[] {
  return [...tables].flatMap(([table, { columns, keys }]) => {
    const keyed = new Set([...keys.values()].flatMap(each => each.columns));
    return [...columns].filter(([column, type]) => (ID.test(type) || TEXT.test(type) && TEXT_ID.test(column)) && PERSON_COLUMN.test(column) && !keyed.has(column))
      .map(([column, type]) => ({ table, column, type: `${ID.test(type) ? 'uuid' : 'text'}${/^[\w\s]*?(?:\[|\bARRAY\b)/i.test(type) ? '[]' : ''}` }));
  }).sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
}

/** The dump, and every migration it lacks in the order of their numbers. */
export function schemaSources(baseline: string, migrations: string): string[] {
  const later = readdirSync(migrations).filter(file => /^\d{4}.*\.sql$/.test(file) && file >= FIRST_AFTER_BASELINE).sort();
  return [baseline, ...later.map(file => `${migrations}/${file}`)].map(file => readFileSync(file, 'utf8'));
}
