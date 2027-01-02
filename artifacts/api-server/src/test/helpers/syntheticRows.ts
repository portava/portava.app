/** Makes one made-up row in any table of the live schema, with every row it needs.
 *
 * For measuring what a deletion leaves (tableFates.ts). The catalog says which
 * columns must be filled, which row a key points at, and what a CHECK allows. The
 * values are tried against the CHECKs themselves until all of them hold. Nothing here
 * knows a table by name, so a new table is measured without anybody writing a fixture.
 *
 * Rows are written with user triggers off, because a trigger may refuse a row that
 * only a certain route can write. Unique keys, NOT NULL and CHECK still hold, and
 * `danglingReferences` proves that every foreign key does too. Local databases only. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';

export type Json = Record<string, any>;
interface Column { name: string; type: string; category: string; kind: string; length: number | null; notNull: boolean; default: string | null; values: string[] | null; element: { type: string; category: string; values: string[] | null } | null }
interface Key { name: string; columns: string[]; table: string; refers: string[]; onDelete: string; deferred: boolean }
interface Check { name: string; columns: string[]; expression: string }
export interface Table { name: string; columns: Map<string, Column>; keys: Key[]; checks: Check[]; unique: string[][]; primary: string[] }

/** A person is a row of these two, and one id names both. */
export const PEOPLE = ['auth.users', 'public.profiles'];
export const isPerson = (table: string) => PEOPLE.includes(table);
const quoted = (name: string) => `"${name}"`;
export const qualified = (table: string) => table.split('.').map(quoted).join('.');

export async function readSchema(db: pg.Pool): Promise<Map<string, Table>> {
  const rows = async (sql: string) => (await db.query(sql)).rows as Json[];
  const tables = new Map<string, Table>(), IN = `n.nspname IN ('public','auth')`;
  for (const row of await rows(`SELECT n.nspname||'.'||r.relname AS name FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace WHERE ${IN} AND r.relkind IN ('r','p') ORDER BY 1`))
    tables.set(row.name, { name: row.name, columns: new Map(), keys: [], checks: [], unique: [], primary: [] });
  for (const row of await rows(`SELECT n.nspname||'.'||r.relname AS table, a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type, t.typcategory AS category, t.typtype AS kind,
      CASE WHEN a.atttypmod>4 AND t.typname IN ('bpchar','varchar') THEN a.atttypmod-4 END AS length, a.attnotnull AS "notNull", a.attgenerated<>'' OR a.attidentity='a' AS generated,
      CASE WHEN a.attgenerated='' THEN pg_get_expr(d.adbin,d.adrelid) END AS default, (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid) AS values,
      CASE WHEN t.typcategory='A' THEN (SELECT jsonb_build_object('type',format_type(i.oid,NULL),'category',i.typcategory,'values',(SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=i.oid)) FROM pg_type i WHERE i.oid=t.typelem) END AS element
      FROM pg_attribute a JOIN pg_class r ON r.oid=a.attrelid JOIN pg_namespace n ON n.oid=r.relnamespace JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      WHERE ${IN} AND r.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1,a.attnum`)) if (!row.generated) tables.get(row.table)!.columns.set(row.name, row as unknown as Column);
  const names = (list: string, relation: string) => `(SELECT array_agg(a.attname::text ORDER BY k.at) FROM unnest(${list}) WITH ORDINALITY k(num,at) JOIN pg_attribute a ON a.attrelid=${relation} AND a.attnum=k.num)`;
  for (const row of await rows(`SELECT n.nspname||'.'||r.relname AS table, c.conname AS name, c.contype AS type, ${names('c.conkey', 'c.conrelid')} AS columns, c.confdeltype AS "onDelete", c.condeferrable AS deferred,
      CASE WHEN c.contype='f' THEN (SELECT m.nspname||'.'||p.relname FROM pg_class p JOIN pg_namespace m ON m.oid=p.relnamespace WHERE p.oid=c.confrelid) END AS parent,
      CASE WHEN c.contype='f' THEN ${names('c.confkey', 'c.confrelid')} END AS refers, CASE WHEN c.contype='c' THEN pg_get_expr(c.conbin,c.conrelid) END AS expression
      FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE ${IN} ORDER BY 1,2`)) {
    const table = tables.get(row.table); if (!table) continue;
    if (row.type === 'f') table.keys.push({ name: row.name, columns: row.columns, table: row.parent, refers: row.refers, onDelete: row.onDelete, deferred: row.deferred });
    if (row.type === 'c') table.checks.push({ name: row.name, columns: row.columns ?? [], expression: row.expression });
    if (row.type === 'p') table.primary = row.columns;
  }
  for (const row of await rows(`SELECT n.nspname||'.'||r.relname AS table, ${names('i.indkey::int2[]', 'r.oid')} AS columns FROM pg_index i JOIN pg_class r ON r.oid=i.indrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE ${IN} AND i.indisunique ORDER BY 1`))
    tables.get(row.table)?.unique.push(row.columns ?? []);
  return tables;
}

/** The same throws for the same table every time, so that a run can be repeated. */
function dice(seed: string): (sides: number) => number {
  let state = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return sides => { state = (state + 0x6D2B79F5) | 0; let next = Math.imul(state ^ (state >>> 15), 1 | state); next = (next + Math.imul(next ^ (next >>> 7), 61 | next)) ^ next; return ((next ^ (next >>> 14)) >>> 0) % sides; };
}
const letters = (length: number) => randomBytes(length).toString('hex').slice(0, length);
const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();
const POINT = 'SRID=4326;POINT(2.35 48.85)';
const isText = (column: { category: string; type: string }) => column.category === 'S' || column.type === 'name';
/** A first value that most columns accept, different every time. */
function plain(column: Pick<Column, 'type' | 'category' | 'values' | 'length'> & { element?: Column['element'] }): any {
  const { type, category } = column;
  if (column.values) return column.values[0];
  if (type === 'uuid') return randomUUID();
  if (type === 'bytea') return `\\x${letters(64)}`;
  if (/^(?:jsonb?)$/.test(type)) return {};
  if (category === 'A') return [];
  if (category === 'B') return false;
  if (category === 'N') return 1;
  if (type === 'date') return hours(0).slice(0, 10);
  if (/^time /.test(type)) return '10:00:00';
  if (category === 'D') return hours(0);
  if (category === 'T') return '1 hour';
  if (/^(?:geography|geometry)/.test(type)) return POINT;
  if (type === 'inet') return '192.0.2.1';
  if (/range$/.test(type)) return 'empty';
  return column.length ? letters(column.length) : `x${letters(11)}`;
}

/** Texts and numbers a CHECK mentions, for the columns it speaks about. */
function mentioned(expression: string): { texts: string[]; numbers: number[] } {
  const texts = [...expression.matchAll(/'((?:[^']|'')*)'/g)].map(found => found[1]!.replace(/''/g, "'")).flatMap(text => (/^\{.*\}$/.test(text) ? [text, ...text.slice(1, -1).split(',')] : [text]));
  const numbers = [...expression.replace(/'(?:[^']|'')*'/g, ' ').matchAll(/(?<![\w.])-?\d+(?:\.\d+)?/g)].map(found => Number(found[0]));
  return { texts: [...new Set(texts)], numbers: [...new Set(numbers)] };
}
const TEXTS = () => ['x', letters(64), letters(40), letters(32), letters(22), letters(128), letters(16), randomUUID(), 'https://example.invalid/x', 'EUR', 'eur', 'FR', 'fr', 'en', 'en-GB', 'UTC', '+15550100', '1', '123456', 'someone@example.invalid', '2026-12-24', `sha256:${letters(64)}`, '', ' x ', 'Aa1-_'.repeat(9), 'post-media/x.jpg', `v1:${letters(24)}`];
const TIMES = () => [0, 1, -1, 2, -2, 12, 24, -24, 25, 48, 24 * 7, 24 * 14, 24 * 29, 24 * 30, 24 * 31, 24 * 90, 24 * 365, -24 * 30].map(hours);
/** What to try in a column when a CHECK does not hold. */
function candidates(column: Column, { checks, primary }: Table, row: Json): any[] {
  const about = checks.filter(check => check.columns.includes(column.name)), { texts, numbers } = mentioned(about.map(check => check.expression).join(' ; ')), out: any[] = [];
  if (!column.notNull) out.push(null);
  if (column.values) out.push(...column.values);
  else if (isText(column)) out.push(...texts, ...TEXTS().map(text => (column.length ? text.slice(0, column.length) : text)));
  // The same person twice, where a rule asks for it. Never as the id of the row: that would look like a trace of them.
  else if (column.type === 'uuid') out.push(randomUUID(), ...(primary.includes(column.name) ? [] : about.flatMap(check => check.columns)).filter(name => name !== column.name && !primary.includes(name)).map(name => row[name]).filter(value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)));
  else if (column.type === 'bytea') out.push(...[16, 32, 33, 64, 65, 12, 1, 100].map(size => `\\x${letters(size * 2)}`));
  else if (/^jsonb?$/.test(column.type)) out.push({}, [], [{}], { x: 1 }, ...texts.map(text => ({ [text]: 'x' })), ['x'], 1, 'x', true);
  else if (column.category === 'A') {
    const each = column.element!, one = (value: any) => [value];
    out.push([], ...(each.values ?? []).map(one), ...(isText(each) ? [...texts, 'x', letters(64)] : []).map(one), one(plain({ ...each, length: null })), [plain({ ...each, length: null }), plain({ ...each, length: null })], isText(each) ? texts : []);
  }
  else if (column.category === 'B') out.push(true, false);
  else if (column.category === 'N') out.push(...numbers.flatMap(value => [value, value + 1, value - 1]), 0, 1, 2, 10, 100, 0.5, ...Object.values(row).filter(value => typeof value === 'number').flatMap(value => [value, value + 1, value - 1]));
  else if (column.type === 'date') out.push(...TIMES().map(time => time.slice(0, 10)), ...Object.values(row).filter(value => typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value)).map(value => value.slice(0, 10)));
  else if (/^time /.test(column.type)) out.push('10:00:00', '12:00:00', '09:00:00', '23:00:00');
  else if (column.category === 'D') out.push(...TIMES(), ...Object.values(row).filter(value => typeof value === 'string' && /^\d{4}-\d\d-\d\d[T ]/.test(value)).flatMap(value => [0, 1, -1, 24, 24 * 90].map(more => new Date(Date.parse(value) + more * 3_600_000).toISOString())));
  else if (column.category === 'T') out.push('1 hour', '1 day', '1 minute', '30 days');
  else out.push(plain(column));
  return out;
}

export interface Made { table: string; row: Json }
/** Rows of one person that others may hang on, one for each table, and `child>parent` where they must not. */
export interface Theirs { rows: Map<string, Json>; except: Set<string> }
/** Values the search does not find by itself, or a state that matters. Per table, without the schema. */
export type Hints = Record<string, (given: Json) => Json>;
export class CannotMake extends Error { constructor(readonly table: string, reason: string) { super(`${table}: ${reason}`); } }

export function rowMaker(db: pg.Pool, schema: Map<string, Table>, hints: Hints = {}) {
  let people = 0;
  /** What the CHECKs of a table wanted the last time. Most tables are needed many times. */
  const learned = new Map<string, Json>();
  /** Somebody else: a person of their own for every row that needs one. One with this id is only made once. */
  async function person(label = 'filler', id: string = randomUUID()): Promise<string> {
    const name = `${label}_${++people}_${id.slice(0, 8)}`;
    await db.query(`INSERT INTO auth.users(id,email,created_at) VALUES($1,$2,now()) ON CONFLICT(id) DO NOTHING`, [id, `${name}@example.invalid`]);
    await db.query(`INSERT INTO public.profiles(id,handle,name) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING`, [id, name, `${label} name`]);
    return id;
  }
  /** One list per candidate: does each of these CHECKs hold? */
  async function holds(table: Table, rows: Json[], checks = table.checks): Promise<boolean[][]> {
    if (checks.length === 0) return rows.map(() => []);
    const ask = (tests: string[], batch: Json[]) => db.query(`SELECT ARRAY[${tests.join(',')}]::boolean[] AS ok FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY u(j,at), LATERAL jsonb_populate_record(NULL::${qualified(table.name)},u.j) r ORDER BY u.at`, [JSON.stringify(batch)]);
    const tests = checks.map(check => `(${check.expression}) IS NOT FALSE`);
    try { return (await ask(tests, rows)).rows.map(row => row.ok); }
    catch {
      if (rows.length > 1) { const half = rows.length >> 1; return [...await holds(table, rows.slice(0, half), checks), ...await holds(table, rows.slice(half), checks)]; }
      const each: boolean[] = [];
      for (const test of tests) each.push(await ask([test], rows).then(({ rows: [row] }) => row.ok[0], () => false));
      return [each];
    }
  }
  const failing = (ok: boolean[]) => ok.filter(held => !held).length;

  /** Changes the free columns until every CHECK holds. */
  async function satisfy(table: Table, start: Json, fixed: Set<string>): Promise<Json> {
    const throwDice = dice(table.name); let row = start, ok = (await holds(table, [row]))[0]!;
    for (let round = 0; failing(ok) > 0 && round < 40; round++) {
      let best: { row: Json; ok: boolean[] } | undefined;
      /** Asks the CHECKs that are broken first, and the others only about the rows that mend one. */
      const improve = async (rows: Json[]) => {
        if (rows.length === 0) return;
        const mends = (await holds(table, rows, broken)).map((held, at) => ({ row: rows[at]!, left: failing(held) })).filter(({ left }) => left < broken.length).sort((a, b) => a.left - b.left).slice(0, 60).map(({ row: found }) => found);
        for (const [at, each] of (await holds(table, mends)).entries()) if (failing(each) < failing(best?.ok ?? ok)) best = { row: mends[at]!, ok: each };
      };
      const broken = table.checks.filter((_, at) => !ok[at]), open = (columns: string[]) => columns.filter(name => !fixed.has(name) && table.columns.has(name));
      const options = (name: string) => candidates(table.columns.get(name)!, table, row);
      for (const check of broken) {
        await improve(open(check.columns).flatMap(name => options(name).map(value => ({ ...row, [name]: value }))));
        if (best && failing(best.ok) === 0) break;
      }
      for (const check of best ? [] : broken) {
        // Several columns at once, a random sample: a rule about several columns has no single step towards it. First
        // the columns of this CHECK, then those of every CHECK that speaks about one of them as well.
        const near = open(check.columns), wide = [...new Set([...near, ...table.checks.filter(each => each.columns.some(name => near.includes(name))).flatMap(each => open(each.columns))])];
        for (let tries = 0; tries < 12 && !best; tries++) {
          const free = tries % 2 ? wide : near, from = new Map(free.map(name => [name, options(name)])); if (free.length < 2) continue;
          await improve(Array.from({ length: 700 }, () => { const next = { ...row }; for (const name of free) if (throwDice(4) > tries % 3) { const values = from.get(name)!; next[name] = values[throwDice(values.length)] ?? null; } return next; }));
        }
        if (best) break;
      }
      if (!best) throw new CannotMake(table.name, `no values found for ${broken.map(check => `${check.name}: ${check.expression.slice(0, 400)}`).join(' || ')}`);
      ({ row, ok } = best);
    }
    if (failing(ok) > 0) throw new CannotMake(table.name, 'the CHECKs were not all met');
    return row;
  }

  async function reference(key: Key, known: Json, above: Made[], theirs?: Theirs): Promise<Json> {
    const wanted = Object.fromEntries(key.columns.map((column, at) => [key.refers[at]!, known[column]]).filter(([, value]) => value !== undefined && value !== null));
    if (isPerson(key.table)) return { id: await person('filler', wanted.id) };
    const near = theirs && !theirs.except.has(`${above.at(-1)!.table}>${key.table}`) ? theirs.rows.get(key.table) : undefined;
    if (near && Object.entries(wanted).every(([column, value]) => near[column] === value) && key.refers.every(column => near[column] != null)) return near;
    const complete = key.refers.every(column => column in wanted);
    if (complete) {
      const there = await db.query(`SELECT to_jsonb(t) AS row FROM ${qualified(key.table)} t WHERE to_jsonb(t) @> $1::jsonb LIMIT 1`, [JSON.stringify(wanted)]);
      if (there.rows[0]) return there.rows[0].row;
    } else {
      const open = above.find(each => each.table === key.table && Object.entries(wanted).every(([column, value]) => each.row[column] === value) && key.refers.every(column => each.row[column] != null));
      if (open) return open.row;
      // A catalog that a migration fills, such as the definitions of stamps: take what is there.
      const parent = schema.get(key.table)!;
      if (parent.keys.every(each => !isPerson(each.table)) && Object.keys(wanted).length === 0) {
        const there = await db.query(`SELECT to_jsonb(t) AS row FROM ${qualified(key.table)} t LIMIT 1`);
        if (there.rows[0] && parent.keys.length === 0) return there.rows[0].row;
      }
    }
    return (await make(key.table, wanted, above, theirs)).row;
  }

  /** A row with these values, and somebody else's in every other place. With `theirs`, it hangs on these rows where it can. */
  async function make(name: string, given: Json = {}, above: Made[] = [], theirs?: Theirs): Promise<Made> {
    const table = schema.get(name); if (!table) throw new CannotMake(name, 'no such table');
    for (const column of Object.keys(given)) if (!table.columns.has(column)) throw new CannotMake(name, `generated_column ${column} cannot be chosen`);
    if (above.length > 14) throw new CannotMake(name, `the rows it needs do not end: ${above.map(each => each.table).join(' > ')}`);
    const row: Json = { ...hints[name.replace(/^public\./, '')]?.(given), ...given }, fixed = new Set([...Object.keys(row)]);
    const defaults = [...table.columns.values()].filter(column => column.default !== null && !(column.name in row));
    if (defaults.length) {
      const { rows: [values] } = await db.query(`SELECT to_jsonb(d) AS d FROM (SELECT ${defaults.map(column => `(${column.default})::${column.type.replace(/^name$/, 'text')} AS ${quoted(column.name)}`).join(',')}) d`);
      Object.assign(row, values.d);
    }
    for (const column of table.primary) if (row[column] === undefined && table.columns.has(column) && !table.keys.some(key => key.columns.includes(column))) row[column] = plain(table.columns.get(column)!);
    const self: Made = { table: name, row }, chain = [...above, self];
    const point = async (needed: (key: Key) => boolean) => {
      for (const key of [...table.keys].sort((a, b) => b.columns.length - a.columns.length)) {
        if (!needed(key)) continue;
        const parent = await reference(key, row, chain, theirs);
        key.columns.forEach((column, at) => { row[column] = parent[key.refers[at]!]; fixed.add(column); });
      }
    };
    const set = (column: string) => row[column] !== undefined && row[column] !== null;
    // A key over several columns counts only once all of them are filled.
    await point(key => key.columns.every(column => set(column) || table.columns.get(column)?.notNull));
    for (const column of table.columns.values()) if (column.notNull && !set(column.name)) row[column.name] = column.type === 'jsonb' && table.unique.flat().includes(column.name) ? { x: letters(8) } : plain(column);
    for (const [column, value] of Object.entries(learned.get(name) ?? {})) if (!fixed.has(column)) row[column] = value;
    const solved = await satisfy(table, row, fixed), once = new Set([...table.unique.flat(), ...table.keys.flatMap(key => key.columns)]);
    learned.set(name, Object.fromEntries(Object.entries(solved).filter(([column, value]) => !fixed.has(column) && !once.has(column) && table.columns.get(column)?.type !== 'uuid' && JSON.stringify(value) !== JSON.stringify(row[column]) || column in (learned.get(name) ?? {}))));
    Object.assign(row, solved);
    const before = new Set(fixed);
    await point(key => key.columns.every(set) && key.columns.some(column => !before.has(column)));
    await remark(table, row, fixed);
    const columns = Object.keys(row).filter(column => table.columns.has(column) && row[column] !== undefined);
    try {
      const inserted = await insert(table, row, columns); self.row = inserted;
      // A column that the database fills by itself can point at a row as well, known only now.
      for (const key of table.keys) if (key.columns.some(column => !table.columns.has(column)) && key.columns.every(column => inserted[column] != null)) await reference(key, inserted, chain, theirs);
      return { table: name, row: inserted };
    } catch (error: any) {
      // A table of one row, or of one for each kind, is full from the start: take that row.
      const kept = error.code === '23505' && table.primary.length > 0 && !table.primary.some(column => column in given) ? await adopt(table, row, given) : null;
      if (kept) { self.row = kept; return { table: name, row: kept }; }
      throw new CannotMake(name, `${error.message}${error.detail ? ` (${error.detail})` : ''}`);
    }
  }
  async function adopt(table: Table, row: Json, given: Json): Promise<Json | null> {
    const at = Object.fromEntries(table.primary.map(column => [column, row[column]]));
    const { rows: [there] } = await db.query(`SELECT to_jsonb(t) AS row FROM ${qualified(table.name)} t WHERE to_jsonb(t) @> $1::jsonb`, [JSON.stringify(at)]);
    if (!there) return null;
    const next = await satisfy(table, { ...there.row, ...given }, new Set([...table.primary, ...Object.keys(given)])), columns = Object.keys(next).filter(column => table.columns.has(column) && !table.primary.includes(column));
    if (columns.length === 0) return there.row;
    return write(`UPDATE ${qualified(table.name)} t SET (${columns.map(quoted).join(',')})=(SELECT ${columns.map(quoted).join(',')} FROM jsonb_populate_record(NULL::${qualified(table.name)},$1::jsonb)) WHERE to_jsonb(t) @> $2::jsonb RETURNING to_jsonb(t) AS row`, [JSON.stringify(next), JSON.stringify(at)]);
  }
  /** Fills the empty texts, so that what a person wrote can be seen afterwards. */
  async function remark(table: Table, row: Json, fixed: Set<string>): Promise<void> {
    const keyed = new Set([...table.keys.flatMap(key => key.columns), ...table.unique.flat()]);
    for (const column of table.columns.values()) {
      if (!isText(column) || column.values || column.length || row[column.name] != null || fixed.has(column.name) || keyed.has(column.name)) continue;
      const next = { ...row, [column.name]: `written ${column.name}` };
      if ((await holds(table, [next]))[0]!.every(Boolean)) row[column.name] = next[column.name];
    }
  }
  const insert = (table: Table, row: Json, columns: string[]): Promise<Json> => {
    const list = columns.map(quoted).join(',');
    return write(`INSERT INTO ${qualified(table.name)} AS t (${list}) SELECT ${list} FROM jsonb_populate_record(NULL::${qualified(table.name)},$1::jsonb) RETURNING to_jsonb(t) AS row`, [JSON.stringify(row)]);
  };
  async function write(sql: string, values: string[]): Promise<Json> {
    const client = await db.connect();
    try {
      await client.query(`BEGIN; SET LOCAL session_replication_role = replica`);
      const { rows } = await client.query(sql, values);
      await client.query('COMMIT'); return rows[0].row;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  }
  return { make, person };
}

/** Rows whose foreign key leads nowhere. Rows are made with the triggers of foreign keys
 * off, so this is what shows that the measured rows are ones the database would take. */
export async function danglingReferences(db: pg.Pool, schema: Map<string, Table>): Promise<string[]> {
  const found: string[] = [];
  for (const table of schema.values()) for (const key of table.keys) {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${qualified(table.name)} c WHERE ${key.columns.map(column => `c.${quoted(column)} IS NOT NULL`).join(' AND ')}
      AND NOT EXISTS(SELECT 1 FROM ${qualified(key.table)} p WHERE ${key.columns.map((column, at) => `p.${quoted(key.refers[at]!)}=c.${quoted(column)}`).join(' AND ')})`);
    if (rows[0].n > 0) found.push(`${table.name}.${key.name}: ${rows[0].n}`);
  }
  return found;
}
